// Shared by the seating-chart functions. This file lives in a
// subdirectory whose name it does not match, so Netlify bundles it
// into each importing function instead of deploying it as one.

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]).join('');
}

// Per-instance fixed-window rate limits, keyed by a hash of the
// client IP. Serverless instances do not share memory, so these are
// abuse ceilings rather than exact quotas; limits are generous
// because a school NAT can put many teachers behind one address.
// Nothing is stored persistently and stored charts never expire.
const RATE_LIMITS = { create: 60, write: 300, read: 1200, proxy: 120 };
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
    if (rateWindows.size > 5000) {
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
