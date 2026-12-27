// Optional same-origin proxy for Import bgreco URL on Netlify.
// It accepts only bgreco chart URLs and returns that page's HTML so the
// browser app can extract window.urlcode without a CORS block.

import { BGRECO_ID_PATTERN, rateLimited } from './lib/shared.mjs';

// Same deadline the client gives its own fetches, so a hung
// bgreco.net fails the import instead of hanging the tab.
const FETCH_TIMEOUT_MS = 10000;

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
  const response = await fetch(`https://www.bgreco.net${parsed.pathname}`, {
    headers: { 'user-agent': 'bgreco-style-seating-chart/3.0' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  return new Response(await response.text(), {
    status: response.status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
  });
};
