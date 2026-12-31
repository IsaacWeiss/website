// Optional same-origin proxy for Import bgreco URL on Netlify.
// It accepts only bgreco chart URLs and returns that page's HTML so the
// browser app can extract window.urlcode without a CORS block.

import { BGRECO_ID_PATTERN, rateLimited } from './lib/shared.mjs';

// Same deadline the client gives its own fetches, so a hung
// bgreco.net fails the import instead of hanging the tab.
const FETCH_TIMEOUT_MS = 10000;
// A bgreco chart page is tens of kilobytes; this ceiling
// (the same one the desktop fetch uses) only trips on
// something that is not a chart page, and the body is read
// as a stream so an oversized response is refused without
// first holding all of it in memory.
const MAX_PAGE_BYTES = 2_000_000;

async function readBounded(response) {
  if (!response.body) {
    const text = await response.text();
    return new TextEncoder().encode(text).length <= MAX_PAGE_BYTES
      ? text : null;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_PAGE_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(bytes);
}

export default async (request, context) => {
  const limited = rateLimited(request, context, 'proxy');
  if (limited) return limited;
  const target = new URL(request.url).searchParams.get('url');
  let parsed;
  try { parsed = new URL(target); } catch { return new Response('Bad URL', { status: 400 }); }
  const valid = parsed.protocol === 'https:'
    && ['bgreco.net', 'www.bgreco.net'].includes(parsed.hostname)
    && /^\/band\/[^/]+\/?$/.test(parsed.pathname)
    && BGRECO_ID_PATTERN.test(parsed.pathname.split('/')[2] || '');
  if (!valid) return new Response('Only bgreco chart URLs are allowed', { status: 400 });
  let response;
  let html;
  try {
    response = await fetch(`https://www.bgreco.net${parsed.pathname}`, {
      headers: { 'user-agent': 'bgreco-style-seating-chart/3.4.4' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    html = await readBounded(response);
  } catch {
    // A hung, refused, or reset upstream is a gateway
    // failure with a plain answer, not a function crash:
    // the client falls back to its generic import error.
    return new Response('Could not fetch the bgreco chart page',
      { status: 502 });
  }
  if (html === null) {
    return new Response('The bgreco page was unexpectedly large',
      { status: 502 });
  }
  return new Response(html, {
    status: response.status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
  });
};
