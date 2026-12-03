// /ads.txt: our AdSense line. (The Ezoic merge was removed after Ezoic declined the site on 2026-12-03;
// mergeAdsTxt stays so another network's lines can be merged the same way later.)
const OWN = ['google.com, pub-1028347766914752, DIRECT, f08c47fec0942fa0'];

export function mergeAdsTxt(otherText, own = OWN) {
  const lines = (otherText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const key = (l) => l.replace(/\s+/g, '').toLowerCase();
  const seen = new Set(lines.map(key));
  for (const l of own) if (!seen.has(key(l))) lines.unshift(l);
  return lines.join('\n') + '\n';
}

export const onRequestGet = async () =>
  new Response(mergeAdsTxt(''), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
