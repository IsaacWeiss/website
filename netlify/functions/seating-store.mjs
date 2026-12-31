// Encrypted storage for library links and collaboration links.
// The browser encrypts everything (AES-GCM); keys stay in link
// fragments, which browsers never send to the server. Library IDs are
// hashes of the library code, so this function never sees a code, a
// key, or any chart contents. Stopping sharing proves ownership with
// a secret whose hash was stored when the collaboration link was made.
import { getStore } from '@netlify/blobs';
import {
  COLLAB_ID_PATTERN, LIBRARY_ID_PATTERN, OWNER_HASH_PATTERN,
  categoryFor, deleteVerified, json, randomId, rateLimited,
  readJsonBody, seatingStore, setVerified, sha256Hex
} from './lib/shared.mjs';

// Encrypted-payload ceilings in base64url characters: a
// library holds many charts, a collaboration object one, and
// both caps sit far above real payloads while bounding what
// one link can make the store hold.
const LIMITS = { library: 2_000_000, collab: 1_000_000 };
const ID_PATTERNS = { library: LIBRARY_ID_PATTERN, collab: COLLAB_ID_PATTERN };
// The client sends a 12-byte AES-GCM IV (16 base64url
// characters); the cap leaves room for a longer IV without
// accepting arbitrary blobs in its place.
const MAX_IV_LENGTH = 64;
// ID allocation retries: a collision at 62^10 IDs is
// vanishingly unlikely, so a few attempts only ever cover a
// store hiccup, and failure is reported, not looped on.
const ID_ALLOCATION_ATTEMPTS = 5;

function validPayload(payload, limit) {
  return payload
    && payload.version === 1
    && typeof payload.updatedAt === 'string'
    && typeof payload.iv === 'string' && payload.iv.length <= MAX_IV_LENGTH
    && typeof payload.data === 'string' && payload.data.length <= limit;
}

export default async (request, context) => {
  const limited = rateLimited(request, context, categoryFor(request.method));
  if (limited) return limited;
  const params = new URL(request.url).searchParams;
  const kind = params.get('kind') || '';
  // hasOwn, not a plain lookup: LIMITS['constructor'] and friends
  // find Object.prototype members, which would slip a bogus kind
  // past this check and throw on the ID pattern lookup below.
  if (!Object.hasOwn(LIMITS, kind)) return json({ error: 'bad kind' }, 400);
  const limit = LIMITS[kind];
  const store = seatingStore(getStore);

  // Creating a collaboration object allocates its ID here so the
  // owner secret hash is attached before anyone can write to it.
  if (request.method === 'POST') {
    if (kind !== 'collab') return json({ error: 'method not allowed' }, 405);
    const { body, response } = await readJsonBody(request, { limit });
    if (response) return response;
    if (!validPayload(body && body.payload, limit)
      || !OWNER_HASH_PATTERN.test(body.ownerHash || '')) {
      return json({ error: 'bad payload' }, 400);
    }
    for (let attempt = 0; attempt < ID_ALLOCATION_ATTEMPTS; attempt += 1) {
      const id = randomId();
      const stored = await setVerified(
        store, `collab/${id}`, { ...body.payload, ownerHash: body.ownerHash },
        { options: { onlyIfNew: true } }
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
    const { body, response } = await readJsonBody(request, { limit });
    if (response) return response;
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
    // The client marks the chart saved on a 200, so a write that
    // did not land must say so instead of stranding the only copy
    // of the change in a tab that believes it saved.
    if (!await setVerified(store, key, value)) {
      return json({ error: 'could not store' }, 503);
    }
    return json({ ok: true, updatedAt: body.payload.updatedAt });
  }

  if (request.method === 'DELETE') {
    if (kind === 'library') {
      // Tombstone, not a hard delete: other devices holding the old
      // link learn it was replaced instead of resurrecting it.
      // Verified like a save: a tombstone that never landed would
      // leave the link live after its owner was told it is gone.
      const tombstone = { deleted: true, updatedAt: new Date().toISOString() };
      if (!await setVerified(store, key, tombstone)) {
        return json({ error: 'could not store' }, 503);
      }
      return json({ ok: true });
    }
    const { body } = await readJsonBody(request, { invalidBody: null });
    const existing = await store.get(key, { type: 'json' });
    if (!existing) return json({ error: 'not found' }, 404);
    const secret = body && typeof body.ownerSecret === 'string' ? body.ownerSecret : '';
    if (!secret || await sha256Hex(secret) !== existing.ownerHash) {
      return json({ error: 'forbidden' }, 403);
    }
    if (!await deleteVerified(store, key)) {
      return json({ error: 'could not delete' }, 503);
    }
    return json({ ok: true });
  }

  return json({ error: 'method not allowed' }, 405);
};
