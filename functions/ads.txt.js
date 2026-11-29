// /ads.txt = Ezoic's managed file (ads.txt manager) + our own AdSense line, which must never disappear.
// Ezoic's file changes over time, so it is fetched and cached at the edge for an hour; if it is unavailable
// (site not yet approved, network error) only our own lines are served, so AdSense keeps working.
const OWN = ['google.com, pub-1028347766914752, DIRECT, f08c47fec0942fa0'];
const EZOIC = 'https://srv.adstxtmanager.com/19390/nursehubegypt.com';

export function mergeAdsTxt(ezoicText, own = OWN) {
  const lines = (ezoicText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const key = (l) => l.replace(/\s+/g, '').toLowerCase();
  const seen = new Set(lines.map(key));
  for (const l of own) if (!seen.has(key(l))) lines.unshift(l);
  return lines.join('\n') + '\n';
}

export const onRequestGet = async (ctx) => {
  const cacheKey = new Request(new URL(ctx.request.url).origin + '/ads.txt');
  try { const hit = await caches.default.match(cacheKey); if (hit) return hit; } catch { /* no cache */ }
  let ezoic = '';
  try {
    const r = await fetch(EZOIC, { redirect: 'follow', cf: { cacheTtl: 3600 } });
    const type = r.headers.get('content-type') || '';
    if (r.ok && type.includes('text/plain')) ezoic = await r.text();
  } catch { /* fall back to our own lines */ }
  const res = new Response(mergeAdsTxt(ezoic), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': `public, max-age=${ezoic ? 3600 : 300}` },
  });
  try { ctx.waitUntil(caches.default.put(cacheKey, res.clone())); } catch { /* ignore */ }
  return res;
};
