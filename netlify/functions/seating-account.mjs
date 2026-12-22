// Remembered library links for a signed-in Google user.
//
// The magic link stays the underlying mechanism: this function
// only stores, per Netlify Identity user, the library codes (and
// names) that signing in should remember, so a new device finds
// them after Google sign-in. That is deliberately server-trusted
// remembering — the codes are stored as given, not encrypted to
// a user-held key — while the library objects themselves stay
// encrypted in seating-store, addressed by hash. Anyone with a
// library link can still open it signed out, and signing out
// never revokes a link.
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
const MAX_BODY = 64_000;
// A library code is 32 random bytes, base64url: 43 characters.
const CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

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

function cleanLibraries(value) {
  if (!Array.isArray(value)) return null;
  const libraries = [];
  const seen = new Set();
  for (const entry of value) {
    if (!entry || !CODE_PATTERN.test(entry.code || '')) return null;
    if (seen.has(entry.code)) continue;
    seen.add(entry.code);
    libraries.push({
      code: entry.code,
      name: String(entry.name || 'My charts').slice(0, 200),
      updatedAt: new Date().toISOString()
    });
  }
  return libraries;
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

  if (request.method === 'GET') {
    return json({ user, libraries });
  }

  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }

  if (request.method === 'POST') {
    // Merge, never replace: two devices signing in must not
    // clobber each other's remembered libraries. An entry for a
    // known code updates its name (a rename on one device).
    const incoming = cleanLibraries(body && body.libraries);
    if (!incoming) return json({ error: 'bad libraries' }, 400);
    const byCode = new Map(libraries.map((entry) => [entry.code, entry]));
    for (const entry of incoming) byCode.set(entry.code, entry);
    libraries = [...byCode.values()];
    if (libraries.length > MAX_LIBRARIES) {
      return json({ error: 'too many libraries' }, 413);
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
    return json({ user, libraries: [], deletedAccount: true });
  } else {
    const codes = body && Array.isArray(body.codes) ? body.codes : null;
    if (!codes || codes.some((code) => !CODE_PATTERN.test(code || ''))) {
      return json({ error: 'bad codes' }, 400);
    }
    const remove = new Set(codes);
    libraries = libraries.filter((entry) => !remove.has(entry.code));
  }

  // Verify the write landed, like seating-store: the client
  // tells the user Google remembers these links on a 200.
  const value = { version: 1, updatedAt: new Date().toISOString(), libraries };
  const result = await store.setJSON(key, value);
  if (!(result && typeof result.modified === 'boolean' ? result.modified
    : await store.get(key, { type: 'json' }).then(
      (stored) => Boolean(stored
        && JSON.stringify(stored.libraries) === JSON.stringify(value.libraries))))) {
    return json({ error: 'could not store' }, 503);
  }
  return json({ user, libraries });
};
