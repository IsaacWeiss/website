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
import { categoryFor, json, rateLimited } from './lib/shared.mjs';

const MAX_LIBRARIES = 100;
const MAX_SHARED = 100;
const MAX_BODY = 128_000;
// A library code is 32 random bytes, base64url: 43 characters.
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SHARED_ID_PATTERN = /^[A-Za-z0-9]{10}$/;
const SHARED_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/;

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
      name: String(entry.name || 'My charts').slice(0, 200),
      updatedAt: new Date().toISOString()
    } : null);
}
function normalizeShared(entry, fallbackTime) {
  if (!SHARED_ID_PATTERN.test(entry.id || '')
    || !SHARED_KEY_PATTERN.test(entry.key || '')) return null;
  const removedAt = cleanTimestamp(entry.removedAt);
  return {
    id: entry.id,
    key: entry.key,
    title: String(entry.title || 'Untitled chart').slice(0, 200),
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

  const store = getStore({ name: 'seating-chart-store', consistency: 'strong' });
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
  if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }

  if (request.method === 'POST') {
    // Merge, never replace: two devices signing in must not
    // clobber each other's remembered libraries. An entry for a
    // known code updates its name (a rename on one device).
    const incoming = body && body.libraries === undefined
      ? [] : cleanLibraries(body && body.libraries);
    if (!incoming) return json({ error: 'bad libraries' }, 400);
    libraries = mergeByKey(
      libraries, incoming, (entry) => entry.code, () => true);
    if (libraries.length > MAX_LIBRARIES) {
      return json({ error: 'too many libraries' }, 413);
    }
    const incomingShared = body && body.shared === undefined
      ? [] : cleanShared(body && body.shared);
    if (!incomingShared) return json({ error: 'bad shared' }, 400);
    shared = mergeByKey(shared, incomingShared, (entry) => entry.id,
      (entry, current) =>
        sharedStateTime(entry) >= sharedStateTime(current));
    if (shared.length > MAX_SHARED) {
      return json({ error: 'too many shared charts' }, 413);
    }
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
    const remove = new Set(codes);
    libraries = libraries.filter((entry) => !remove.has(entry.code));
    if (sharedIds.length) {
      const removeShared = new Set(sharedIds);
      const now = new Date().toISOString();
      shared = shared.map((entry) => removeShared.has(entry.id)
        ? { ...entry, removedAt: now } : entry);
    }
  }

  // Verify the write landed, like seating-store: the client
  // tells the user Google remembers these links on a 200.
  const value = { version: 1, updatedAt: new Date().toISOString(), libraries, shared };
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
