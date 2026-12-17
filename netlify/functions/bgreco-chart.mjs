// Optional same-origin proxy for Import bgreco URL on Netlify.
// It accepts only bgreco chart URLs and returns that page's HTML so the
// browser app can extract window.urlcode without a CORS block.

import { rateLimited } from './lib/shared.mjs';

export default async (request, context) => {
  const limited = rateLimited(request, context, 'proxy');
  if (limited) return limited;
  const target = new URL(request.url).searchParams.get('url');
  let parsed;
  try { parsed = new URL(target); } catch { return new Response('Bad URL', { status: 400 }); }
  const valid = parsed.protocol === 'https:'
    && ['bgreco.net', 'www.bgreco.net'].includes(parsed.hostname)
    && /^\/band\/[0-9a-f]{32}\/?$/i.test(parsed.pathname);
  if (!valid) return new Response('Only bgreco chart URLs are allowed', { status: 400 });
  const response = await fetch(`https://www.bgreco.net${parsed.pathname}`, {
    headers: { 'user-agent': 'bgreco-style-seating-chart/3.0' }
  });
  return new Response(await response.text(), {
    status: response.status,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
  });
};
