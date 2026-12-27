// Remembered library and sharing links for a signed-in user.
//
// The magic link stays the underlying mechanism: this function
// only stores, per Netlify Identity user, the library codes (and
// names) and other people's sharing links that signing in should
// remember, so a new device finds them after Google sign-in.
// That is deliberately server-trusted remembering — the codes
// and sharing keys are stored as given, not encrypted to a
// user-held key — while the library and shared-chart objects
// themselves stay encrypted in seating-store, addressed by hash.
// Anyone with a link can still open it signed out, and signing
// out never revokes a link. Removing a shared chart records a
// tombstone here so another device does not resurrect it; it
// never deletes or stops sharing the owner's chart.
//
// Identity itself is dashboard configuration (enable Identity,
// add Google as an external provider, register branded Google
// OAuth credentials so the consent screen shows the site's name
// instead of "Netlify Identity"); nothing here can do that part.
// Deleting the account also deletes the Identity user record,
// via the admin operations in @netlify/identity (which must be
// installed alongside @netlify/blobs); that runs last, after the
// remembering blob, and a failure there is reported as a
// partial deletion rather than success.
//
// The user is verified with the Identity service: the runtime's
// identity context when Netlify provides one, otherwise the
// bearer token / nf_jwt cookie checked against /.netlify/identity/user.
// Writes additionally require a same-origin Origin header, since
// the cookie alone would otherwise let another site spend it.
import { getStore } from '@netlify/blobs';
import {
  COLLAB_ID_PATTERN, COLLAB_KEY_PATTERN, LIBRARY_CODE_PATTERN,
  categoryFor, json, rateLimited, seatingStore
} from './lib/shared.mjs';

// The stored remembering payload's byte size is the sole
// capacity bound: entry counts are not capped, because an
// entry's size varies with its name or title and a count
// would refuse people well before any real limit. The
// request transport allowance is larger so a merge whose
// inputs overlap, or whose removal tombstones can be
// pruned to fit, can still be received and fitted. What is
// stored never exceeds MAX_REMEMBERED_BYTES, except that a
// removal-only write against an already-oversized legacy
// payload may store a smaller-but-still-oversized result,
// so removals always make progress back toward the bound
// instead of being refused for the size they are fixing.
const MAX_REMEMBERED_BYTES = 128_000;
const MAX_REQUEST_BYTES = 4 * MAX_REMEMBERED_BYTES;
const CODE_PATTERN = LIBRARY_CODE_PATTERN;
const SHARED_ID_PATTERN = COLLAB_ID_PATTERN;
const SHARED_KEY_PATTERN = COLLAB_KEY_PATTERN;
// Mirrors Core.LIMITS in the client: a remembered shared
// chart's title is the chart title, so it keeps the chart
// title limit; a library name has its own shorter limit.
const MAX_TITLE_LENGTH = 500;
const MAX_LIBRARY_NAME_LENGTH = 200;

async function sha256Hex(text) {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  );
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function cookieValue(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) {
      try { return decodeURIComponent(rest.join('=')); } catch { return rest.join('='); }
    }
  }
  return null;
}

async function verifiedUser(request) {
  // Netlify injects the verified identity context into v2
  // functions when Identity is enabled; trust its claims the
  // same way @netlify/identity's getUser() does.
  const context = globalThis.netlifyIdentityContext;
  if (context && context.user && context.user.sub) {
    return { id: String(context.user.sub), email: context.user.email || null };
  }
  const authorization = request.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length)
    : cookieValue(request, 'nf_jwt');
  if (!token) return null;
  const identityUrl = (context && context.url)
    || new URL('/.netlify/identity', request.url).href;
  let response;
  try {
    response = await fetch(`${identityUrl.replace(/\/$/, '')}/user`, {
      headers: { authorization: `Bearer ${token}` }
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const user = await response.json().catch(() => null);
  if (!user || !user.id) return null;
  return { id: String(user.id), email: user.email || null };
}

function cleanTimestamp(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
    ? value : null;
}

// Libraries and shared charts are both remembered-link
// lists: validate and de-duplicate them the same way, and
// merge incoming entries by key the same way. Only the
// entry shape and the shared tombstone rule differ.
function cleanList(value, keyOf, normalize) {
  if (!Array.isArray(value)) return null;
  const list = [];
  const seen = new Set();
  for (const entry of value) {
    const normalized = entry && normalize(entry);
    if (!normalized) return null;
    const key = keyOf(normalized);
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(normalized);
  }
  return list;
}
function mergeByKey(existing, incoming, keyOf, wins) {
  const byKey = new Map(existing.map((entry) => [keyOf(entry), entry]));
  for (const entry of incoming) {
    const current = byKey.get(keyOf(entry));
    if (!current || wins(entry, current)) byKey.set(keyOf(entry), entry);
  }
  return [...byKey.values()];
}
function cleanLibraries(value) {
  return cleanList(value, (entry) => entry.code, (entry) =>
    CODE_PATTERN.test(entry.code || '') ? {
      code: entry.code,
      name: String(entry.name || 'My charts')
        .slice(0, MAX_LIBRARY_NAME_LENGTH),
      updatedAt: new Date().toISOString()
    } : null);
}
function normalizeShared(entry, fallbackTime) {
  if (!SHARED_ID_PATTERN.test(entry.id || '')
    || !SHARED_KEY_PATTERN.test(entry.key || '')) return null;
  // A removal marker with an unreadable timestamp is still
  // a removal: keep it as a tombstone dated at the epoch,
  // so it holds against resurrection and prunes first under
  // storage pressure, instead of reviving as a live entry.
  const removedAt = entry.removedAt
    ? cleanTimestamp(entry.removedAt) || new Date(0).toISOString()
    : null;
  return {
    id: entry.id,
    key: entry.key,
    title: String(entry.title || 'Untitled chart')
      .slice(0, MAX_TITLE_LENGTH),
    updatedAt: cleanTimestamp(entry.updatedAt) || fallbackTime,
    ...(removedAt ? { removedAt } : {})
  };
}
function cleanShared(value) {
  return cleanList(value, (entry) => entry.id, (entry) =>
    normalizeShared(entry, new Date().toISOString()));
}
function storedShared(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => entry
      && normalizeShared(entry, new Date(0).toISOString()))
    .filter(Boolean);
}

// The later of an entry's update/removal is its state time:
// a removal tombstone beats an older live copy from another
// device, and re-adding after removal beats the tombstone.
function sharedStateTime(entry) {
  return [entry.updatedAt, entry.removedAt].filter(Boolean).sort().pop() || '';
}

const byteLength = (text) => new TextEncoder().encode(text).length;

// Fit the remembering payload inside its byte bound. The
// only entries ever dropped to fit are shared-removal
// tombstones, oldest first, and only under size pressure:
// live libraries and live shared charts are never pruned,
// so an over-capacity write that adds or renames entries is
// refused whole instead of silently losing remembered
// links. A removal-only write is the one exception: when
// even pruning every tombstone leaves a legacy payload over
// the bound, the smaller result is stored anyway, because
// refusing it would trap the user over capacity with no
// removal able to make progress. A pruned tombstone can no
// longer stop a very stale device from resurrecting that
// entry; pruning only when size demands it, oldest first,
// keeps that window as large as the bound allows. Returns
// the value to store, or null when the write cannot fit
// and is not a shrinking removal.
function fitRemembering(libraries, shared, updatedAt,
  { existingBytes = 0, removalOnly = false } = {}) {
  const value = { version: 1, updatedAt, libraries, shared };
  const size = byteLength(JSON.stringify(value));
  if (size <= MAX_REMEMBERED_BYTES) return value;
  const tombstoneAge = (entry) => {
    const time = Date.parse(entry.removedAt);
    return Number.isNaN(time) ? 0 : time;
  };
  const tombstones = shared
    .filter((entry) => entry.removedAt)
    .sort((a, b) => tombstoneAge(a) - tombstoneAge(b)
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const pruned = new Set();
  let prunedBytes = 0;
  for (const tombstone of tombstones) {
    pruned.add(tombstone.id);
    prunedBytes += byteLength(JSON.stringify(tombstone));
    // Removing entries also removes their separating
    // commas: one per entry while any entry remains, one
    // fewer when the list empties. That makes the fitted
    // size exact, so no tombstone is pruned past the need.
    const remaining = shared.length - pruned.size;
    const fittedSize = size - prunedBytes
      - (remaining > 0 ? pruned.size : pruned.size - 1);
    if (fittedSize <= MAX_REMEMBERED_BYTES) {
      return {
        version: 1, updatedAt, libraries,
        shared: shared.filter((entry) => !pruned.has(entry.id))
      };
    }
  }
  if (removalOnly) {
    const candidate = {
      version: 1, updatedAt, libraries,
      shared: shared.filter((entry) => !entry.removedAt)
    };
    if (byteLength(JSON.stringify(candidate)) <= existingBytes) {
      return candidate;
    }
  }
  return null;
}

export default async (request, context) => {
  const limited = rateLimited(request, context, categoryFor(request.method));
  if (limited) return limited;
  if (!['GET', 'POST', 'DELETE'].includes(request.method)) {
    return json({ error: 'method not allowed' }, 405);
  }
  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (!origin || origin !== new URL(request.url).origin) {
      return json({ error: 'cross-origin request refused' }, 403);
    }
  }
  const user = await verifiedUser(request);
  if (!user) return json({ error: 'sign in required' }, 401);

  const store = seatingStore(getStore);
  const key = `account/${await sha256Hex(user.id)}`;
  const existing = await store.get(key, { type: 'json' });
  let libraries = existing && Array.isArray(existing.libraries)
    ? existing.libraries.filter((entry) => entry && CODE_PATTERN.test(entry.code || ''))
    : [];
  let shared = storedShared(existing && existing.shared);

  if (request.method === 'GET') {
    return json({ user, libraries, shared });
  }

  const text = await request.text();
  if (byteLength(text) > MAX_REQUEST_BYTES) {
    return json({ error: 'remembering storage full' }, 413);
  }
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
  const existingBytes = byteLength(JSON.stringify({
    version: 1,
    updatedAt: (existing && existing.updatedAt) || '',
    libraries, shared
  }));
  let removalOnly = false;

  if (request.method === 'POST') {
    // Merge, never replace: two devices signing in must not
    // clobber each other's remembered libraries. An entry for a
    // known code updates its name (a rename on one device).
    const incoming = body && body.libraries === undefined
      ? [] : cleanLibraries(body && body.libraries);
    if (!incoming) return json({ error: 'bad libraries' }, 400);
    libraries = mergeByKey(
      libraries, incoming, (entry) => entry.code, () => true);
    const incomingShared = body && body.shared === undefined
      ? [] : cleanShared(body && body.shared);
    if (!incomingShared) return json({ error: 'bad shared' }, 400);
    removalOnly = incoming.length === 0
      && incomingShared.length > 0
      && incomingShared.every((entry) => entry.removedAt);
    shared = mergeByKey(shared, incomingShared, (entry) => entry.id,
      (entry, current) =>
        sharedStateTime(entry) >= sharedStateTime(current));
  } else if (body && body.account === true) {
    // Delete the account: the remembering blob first, then the
    // Identity user record itself. The libraries themselves
    // are untouched here; deleting those happens through
    // seating-store first, in the client. If the Identity
    // delete fails, say so plainly — the remembering is gone
    // but the account still exists, and a retry only has the
    // Identity step left to do.
    await store.delete(key);
    if (await store.get(key, { type: 'json' })) {
      return json({ error: 'could not store', rememberingDeleted: false }, 503);
    }
    try {
      const { admin } = await import('@netlify/identity');
      await admin.deleteUser(user.id);
    } catch (error) {
      console.warn('Identity user delete failed:', error);
      return json({
        error: 'identity delete failed',
        rememberingDeleted: true,
        deletedAccount: false
      }, 503);
    }
    return json({ user, libraries: [], shared: [], deletedAccount: true });
  } else {
    const codes = body && body.codes === undefined ? []
      : body && Array.isArray(body.codes) ? body.codes : null;
    if (!codes || codes.some((code) => !CODE_PATTERN.test(code || ''))) {
      return json({ error: 'bad codes' }, 400);
    }
    const sharedIds = body && body.sharedIds === undefined ? []
      : body && Array.isArray(body.sharedIds) ? body.sharedIds : null;
    if (!sharedIds
      || sharedIds.some((id) => !SHARED_ID_PATTERN.test(id || ''))) {
      return json({ error: 'bad shared ids' }, 400);
    }
    removalOnly = codes.length > 0 || sharedIds.length > 0;
    const remove = new Set(codes);
    libraries = libraries.filter((entry) => !remove.has(entry.code));
    if (sharedIds.length) {
      const removeShared = new Set(sharedIds);
      const now = new Date().toISOString();
      shared = shared.map((entry) => removeShared.has(entry.id)
        ? { ...entry, removedAt: now } : entry);
    }
  }

  // Fit before writing: an over-capacity payload is refused
  // with the stored remembering exactly as it was, unless
  // the write only removes entries and shrinks it.
  const value = fitRemembering(
    libraries, shared, new Date().toISOString(),
    { existingBytes, removalOnly });
  if (!value) {
    return json({ error: 'remembering storage full' }, 413);
  }
  libraries = value.libraries;
  shared = value.shared;
  // Verify the write landed, like seating-store: the client
  // tells the user Google remembers these links on a 200.
  const result = await store.setJSON(key, value);
  if (!(result && typeof result.modified === 'boolean' ? result.modified
    : await store.get(key, { type: 'json' }).then(
      (stored) => Boolean(stored
        && JSON.stringify(stored.libraries) === JSON.stringify(value.libraries)
        && JSON.stringify(storedShared(stored.shared)) === JSON.stringify(value.shared))))) {
    return json({ error: 'could not store' }, 503);
  }
  return json({ user, libraries, shared });
};
