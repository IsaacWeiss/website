// Shared by the seating-chart functions. This file lives in a
// subdirectory whose name it does not match, so Netlify bundles it
// into each importing function instead of deploying it as one.

// The one Blobs store every seating-chart function uses;
// library, collaboration, and account objects live in it
// under kind-prefixed keys.
export const STORE_NAME = 'seating-chart-store';
export function seatingStore(getStore) {
  return getStore({ name: STORE_NAME, consistency: 'strong' });
}

// Link formats, mirroring Core.LINK_FORMAT in the client:
// a library code is 32 random bytes and a collaboration key
// 16 random bytes, each base64url without padding (43 and
// 22 characters); a collaboration ID is 10 characters from
// a 62-character alphabet, allocated by randomId below; the
// library ID is the first 16 bytes of the code's SHA-256 in
// hex (32 characters) and the owner hash a full SHA-256 in
// hex (64 characters). A bgreco chart ID is 32 hex chars.
export const LIBRARY_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const COLLAB_ID_PATTERN = /^[A-Za-z0-9]{10}$/;
export const COLLAB_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/;
export const LIBRARY_ID_PATTERN = /^[0-9a-f]{32}$/;
export const OWNER_HASH_PATTERN = /^[0-9a-f]{64}$/;
export const BGRECO_ID_PATTERN = /^[0-9a-f]{32}$/i;
export const COLLAB_ID_LENGTH = 10;

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(COLLAB_ID_LENGTH));
  return [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]).join('');
}

// Per-instance fixed-window rate limits, keyed by a hash of the
// client IP. Serverless instances do not share memory, so these are
// abuse ceilings rather than exact quotas; limits are generous
// because a school NAT can put many teachers behind one address.
// Nothing is stored persistently and stored charts never expire.
const RATE_LIMITS = { create: 60, write: 300, read: 1200, proxy: 120 };
// Stale rate windows are swept once this many accumulate,
// bounding memory on a long-lived instance.
const RATE_WINDOW_SWEEP_AT = 5000;
const rateWindows = new Map();
export function rateLimited(request, context, category) {
  const forwarded = request.headers.get('x-forwarded-for') || '';
  const ip = (context && context.ip)
    || request.headers.get('x-nf-client-connection-ip')
    || forwarded.split(',')[0].trim() || 'unknown';
  let hash = 2166136261;
  for (const ch of ip) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
  const now = Date.now();
  const windowStart = Math.floor(now / 3600000);
  const key = `${category}:${hash >>> 0}`;
  let entry = rateWindows.get(key);
  if (!entry || entry.windowStart !== windowStart) {
    entry = { windowStart, count: 0 };
    rateWindows.set(key, entry);
    if (rateWindows.size > RATE_WINDOW_SWEEP_AT) {
      for (const [k, v] of rateWindows) if (v.windowStart !== windowStart) rateWindows.delete(k);
    }
  }
  entry.count += 1;
  if (entry.count <= RATE_LIMITS[category]) return null;
  const retryAfter = Math.max(1, Math.ceil(((windowStart + 1) * 3600000 - now) / 1000));
  return new Response(JSON.stringify({ error: 'rate limited', retryAfter }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': String(retryAfter) }
  });
}
export function categoryFor(method) {
  return method === 'POST' ? 'create' : method === 'GET' ? 'read' : 'write';
}
