// Short share links: stores one encrypted chart per random ID.
// The decryption key stays in the link fragment (#s=<id>.<key>), which
// browsers never send to the server, so stored charts cannot be read here.
import { getStore } from '@netlify/blobs';

const MAX_BYTES = 1_000_000;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}

function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]).join('');
}

export default async (request) => {
  const store = getStore({ name: 'seating-chart-shares', consistency: 'strong' });

  if (request.method === 'POST') {
    const text = await request.text();
    if (text.length > MAX_BYTES) return json({ error: 'too large' }, 413);
    let payload;
    try { payload = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
    const valid = payload
      && payload.version === 1
      && typeof payload.iv === 'string' && payload.iv.length <= 64
      && typeof payload.data === 'string' && payload.data.length <= MAX_BYTES;
    if (!valid) return json({ error: 'bad payload' }, 400);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = randomId();
      const result = await store.setJSON(`chart/${id}`, payload, { onlyIfNew: true });
      // Some @netlify/blobs versions resolve setJSON to undefined instead
      // of { modified, etag }; verify the stored payload in that case.
      if (result?.modified) return json({ id });
      if (result === undefined) {
        const stored = await store.get(`chart/${id}`, { type: 'json' });
        if (stored && stored.data === payload.data && stored.iv === payload.iv) {
          return json({ id });
        }
      }
    }
    return json({ error: 'could not allocate id' }, 503);
  }

  if (request.method === 'GET') {
    const id = new URL(request.url).searchParams.get('id') || '';
    if (!/^[A-Za-z0-9]{10}$/.test(id)) return json({ error: 'bad id' }, 400);
    const payload = await store.get(`chart/${id}`, { type: 'json' });
    return payload ? json(payload) : json({ error: 'not found' }, 404);
  }

  return json({ error: 'method not allowed' }, 405);
};
