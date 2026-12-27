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

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json', 'cache-control': 'no-store',
      ...headers
    }
  });
}

export async function sha256Hex(text) {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  );
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const byteLength = (text) => new TextEncoder().encode(text).length;

// Read a JSON request body under a size cap. The cap's unit is
// the caller's: the encrypted-payload limits count characters
// (base64url text, where characters and bytes agree), while
// the remembering limit counts UTF-8 bytes, so measure names
// the unit instead of silently picking one. Returns { body },
// or { response } with the refusal to send. A caller that
// treats an unreadable body as a value of its own (the
// collaboration delete reads an optional owner secret) passes
// invalidBody; the size cap still applies when one is given.
export async function readJsonBody(request, {
  limit, measure = 'characters', tooLargeError = 'too large', ...rest
} = {}) {
  const text = await request.text();
  const size = measure === 'bytes' ? byteLength(text) : text.length;
  if (limit !== undefined && size > limit) {
    return { response: json({ error: tooLargeError }, 413) };
  }
  try {
    return { body: JSON.parse(text) };
  } catch {
    if (Object.hasOwn(rest, 'invalidBody')) return { body: rest.invalidBody };
    return { response: json({ error: 'bad json' }, 400) };
  }
}

// Some @netlify/blobs versions resolve setJSON to undefined
// instead of { modified, etag }; verify by reading back in
// that case. Returns true only when the value is known to be
// stored: false when onlyIfNew refused it, and false when the
// read-back does not match, so a silently lost write is never
// reported as success. The default match compares the
// encrypted-payload fields; a caller whose stored form is
// normalized on read passes its own comparison.
export async function setVerified(store, key, value, { options, matches } = {}) {
  const result = await store.setJSON(key, value, options);
  if (result && typeof result.modified === 'boolean') return result.modified;
  const stored = await store.get(key, { type: 'json' });
  if (!stored) return false;
  if (matches) return matches(stored, value);
  return stored.data === value.data && stored.iv === value.iv
    && stored.updatedAt === value.updatedAt
    && stored.deleted === value.deleted;
}

// delete resolves void whether or not the object went away,
// so read back (the store is strongly consistent): a lost
// delete reported as success would leave a link live after
// its owner was told it is gone.
export async function deleteVerified(store, key) {
  await store.delete(key);
  return !(await store.get(key, { type: 'json' }));
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
// Rejection sampling: 256 is not a multiple of 62, so a plain
// byte % 62 would favour the first eight characters. Bytes
// at or above the largest multiple of 62 that fits in a byte
// are discarded and redrawn, keeping every character equally
// likely.
const ID_BYTE_LIMIT = 256 - (256 % ALPHABET.length);
export function randomId() {
  let id = '';
  while (id.length < COLLAB_ID_LENGTH) {
    const bytes = crypto.getRandomValues(
      new Uint8Array(COLLAB_ID_LENGTH - id.length));
    for (const byte of bytes) {
      if (byte < ID_BYTE_LIMIT) id += ALPHABET[byte % ALPHABET.length];
    }
  }
  return id;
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
  return json({ error: 'rate limited', retryAfter }, 429,
    { 'retry-after': String(retryAfter) });
}
// The POST category is the caller's: seating-store POST
// allocates a collaboration object (create), while
// seating-account POST only merges remembered links into
// the caller's own record (write), so a signed-in user
// syncing from several devices is not held to the
// allocation ceiling.
export function categoryFor(method, postCategory = 'create') {
  return method === 'POST' ? postCategory
    : method === 'GET' ? 'read' : 'write';
}
