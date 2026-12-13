// Encrypted library sync storage.
// The browser encrypts the whole chart library with the user's sync code
// (AES-GCM) and sends only ciphertext. The storage ID is a hash of the
// code, so this function never sees the code or any chart contents.
import { getStore } from '@netlify/blobs';

const MAX_BYTES = 2_000_000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}

export default async (request) => {
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!/^[0-9a-f]{32}$/.test(id)) return json({ error: 'bad id' }, 400);
  const store = getStore({ name: 'seating-chart-sync', consistency: 'strong' });
  const key = `library/${id}`;

  if (request.method === 'GET') {
    const payload = await store.get(key, { type: 'json' });
    return payload ? json(payload) : json({ error: 'not found' }, 404);
  }

  if (request.method === 'PUT') {
    const text = await request.text();
    if (text.length > MAX_BYTES) return json({ error: 'too large' }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
    const payload = body && body.payload;
    const valid = payload
      && payload.version === 1
      && typeof payload.updatedAt === 'string'
      && typeof payload.iv === 'string' && payload.iv.length <= 64
      && typeof payload.data === 'string' && payload.data.length <= MAX_BYTES;
    if (!valid) return json({ error: 'bad payload' }, 400);
    const existing = await store.get(key, { type: 'json' });
    if (existing && !body.force && existing.updatedAt !== body.baseUpdatedAt) {
      return json({ error: 'conflict', updatedAt: existing.updatedAt }, 409);
    }
    await store.setJSON(key, payload);
    return json({ ok: true, updatedAt: payload.updatedAt });
  }

  if (request.method === 'DELETE') {
    // Tombstone, not a hard delete: other devices holding the code see
    // the deletion and stop syncing instead of resurrecting the copy.
    await store.setJSON(key, { deleted: true, updatedAt: new Date().toISOString() });
    return json({ ok: true });
  }

  return json({ error: 'method not allowed' }, 405);
};
