// Encrypted storage for library links and collaboration links.
// The browser encrypts everything (AES-GCM); keys stay in link
// fragments, which browsers never send to the server. Library IDs are
// hashes of the library code, so this function never sees a code, a
// key, or any chart contents. Stopping sharing proves ownership with
// a secret whose hash was stored when the collaboration link was made.
import { getStore } from '@netlify/blobs';
import { categoryFor, json, randomId, rateLimited } from './lib/shared.mjs';

const LIMITS = { library: 2_000_000, collab: 1_000_000 };
const ID_PATTERNS = { library: /^[0-9a-f]{32}$/, collab: /^[A-Za-z0-9]{10}$/ };

function validPayload(payload, limit) {
  return payload
    && payload.version === 1
    && typeof payload.updatedAt === 'string'
    && typeof payload.iv === 'string' && payload.iv.length <= 64
    && typeof payload.data === 'string' && payload.data.length <= limit;
}

async function sha256Hex(text) {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  );
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Some @netlify/blobs versions resolve setJSON to undefined instead of
// { modified, etag }; verify by reading back in that case. Returns
// true when the value was stored, false when onlyIfNew refused it.
async function setVerified(store, key, value, options) {
  const result = await store.setJSON(key, value, options);
  if (result && typeof result.modified === 'boolean') return result.modified;
  const stored = await store.get(key, { type: 'json' });
  return Boolean(stored && stored.data === value.data && stored.iv === value.iv
    && stored.updatedAt === value.updatedAt);
}

export default async (request, context) => {
  const limited = rateLimited(request, context, categoryFor(request.method));
  if (limited) return limited;
  const params = new URL(request.url).searchParams;
  const kind = params.get('kind') || '';
  if (!LIMITS[kind]) return json({ error: 'bad kind' }, 400);
  const limit = LIMITS[kind];
  const store = getStore({ name: 'seating-chart-store', consistency: 'strong' });

  // Creating a collaboration object allocates its ID here so the
  // owner secret hash is attached before anyone can write to it.
  if (request.method === 'POST') {
    if (kind !== 'collab') return json({ error: 'method not allowed' }, 405);
    const text = await request.text();
    if (text.length > limit) return json({ error: 'too large' }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
    if (!validPayload(body && body.payload, limit)
      || !/^[0-9a-f]{64}$/.test(body.ownerHash || '')) {
      return json({ error: 'bad payload' }, 400);
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = randomId();
      const stored = await setVerified(
        store, `collab/${id}`, { ...body.payload, ownerHash: body.ownerHash },
        { onlyIfNew: true }
      );
      if (stored) return json({ id });
    }
    return json({ error: 'could not allocate id' }, 503);
  }

  const id = params.get('id') || '';
  if (!ID_PATTERNS[kind].test(id)) return json({ error: 'bad id' }, 400);
  const key = `${kind}/${id}`;

  if (request.method === 'GET') {
    const payload = await store.get(key, { type: 'json' });
    if (!payload) return json({ error: 'not found' }, 404);
    const { ownerHash, ...rest } = payload;
    return json(rest);
  }

  if (request.method === 'PUT') {
    const text = await request.text();
    if (text.length > limit) return json({ error: 'too large' }, 413);
    let body;
    try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
    if (!validPayload(body && body.payload, limit)) {
      return json({ error: 'bad payload' }, 400);
    }
    const existing = await store.get(key, { type: 'json' });
    // A deleted library stays deleted: a stale tab saving over the
    // tombstone (even forced, after a conflict prompt) must not
    // resurrect the old link. Likewise a collaboration object is
    // created only by POST, so a collaborator saving after sharing
    // was stopped cannot recreate it without an owner hash. A new
    // library is the one creation PUT: forced, with no base.
    if (existing && existing.deleted) return json({ error: 'gone' }, 410);
    if (!existing && !(kind === 'library' && body.force && !body.baseUpdatedAt)) {
      return json({ error: 'not found' }, 404);
    }
    if (existing && !body.force && existing.updatedAt !== body.baseUpdatedAt) {
      return json({ error: 'conflict', updatedAt: existing.updatedAt }, 409);
    }
    // A collaboration write must not drop the owner hash: only the
    // owner may delete the object, whoever last edited the chart.
    const value = existing && existing.ownerHash
      ? { ...body.payload, ownerHash: existing.ownerHash }
      : body.payload;
    await setVerified(store, key, value);
    return json({ ok: true, updatedAt: body.payload.updatedAt });
  }

  if (request.method === 'DELETE') {
    if (kind === 'library') {
      // Tombstone, not a hard delete: other devices holding the old
      // link learn it was replaced instead of resurrecting it.
      await store.setJSON(key, { deleted: true, updatedAt: new Date().toISOString() });
      return json({ ok: true });
    }
    let body;
    try { body = JSON.parse(await request.text()); } catch { body = null; }
    const existing = await store.get(key, { type: 'json' });
    if (!existing) return json({ error: 'not found' }, 404);
    const secret = body && typeof body.ownerSecret === 'string' ? body.ownerSecret : '';
    if (!secret || await sha256Hex(secret) !== existing.ownerHash) {
      return json({ error: 'forbidden' }, 403);
    }
    await store.delete(key);
    return json({ ok: true });
  }

  return json({ error: 'method not allowed' }, 405);
};
