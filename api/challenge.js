// Start/Sit challenge links: /c/<week>?s=<score*10>&h=<right calls>
// (vercel.json rewrites /c/:n here).
//
// Why a function and not a plain redirect: when a challenge is pasted into
// iMessage, WhatsApp or a group chat, the app fetches this URL to build the
// link preview, and crawlers don't run JavaScript. Serving real og: tags here
// turns a bare "PlayDraft: Free Daily NFL Puzzles" card into "4/6 on 2011
// Week 10. Eli Manning or Ryan Fitzpatrick? Beat it." People who tap still
// land in the game at once: the page redirects to the same challenge the app
// already understands (/?c=..&s=..&h=..#/start-sit), tagged utm_source=share.
//
// No Redis, no secrets. Season/week come from the build's public feed; if
// that fetch fails the preview just drops the week name.

const SITE = 'https://www.playdraft.app';
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const int = (v, lo, hi) => { const x = parseInt(v, 10); return Number.isInteger(x) && x >= lo && x <= hi ? x : null; };

let feedCache = null;
async function weekInfo(host, n) {
  try {
    // This deployment first; production as a fallback (preview deployments
    // sit behind Vercel login, which a server-side fetch can't pass).
    for (const h of [host, 'www.playdraft.app']) {
      if (feedCache) break;
      try { const r = await fetch(`https://${h}/daily/feed.json`); if (r.ok) feedCache = await r.json(); } catch {}
    }
    const list = (feedCache && feedCache.startSit) || [];
    return list.length ? list[(n - 1) % list.length] : null;
  } catch { return null; }
}

export default async function handler(req, res) {
  const q = req.query || {};
  const n = int(q.n, 1, 100000);
  const s = int(q.s, 0, 9999);
  const h = int(q.h, 0, 6);
  const src = String(q.utm_source || 'share').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 30) || 'share';

  const params = new URLSearchParams();
  if (n) params.set('c', String(n));
  if (n && s != null) params.set('s', String(s));
  if (n && h != null) params.set('h', String(h));
  params.set('utm_source', src);
  const target = `/?${params.toString()}#/start-sit`;

  // Read the feed from this deployment (so previews work too), but only from
  // our own hosts.
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const host = /^[a-z0-9.-]+\.(vercel\.app|playdraft\.app)$|^playdraft\.app$/.test(rawHost) ? rawHost : 'www.playdraft.app';
  const wk = n ? await weekInfo(host, n) : null;
  const wkName = wk ? `${wk.season} Week ${wk.week}` : 'a real NFL week';
  const qbs = wk && wk.qbs && wk.qbs.length === 2 ? `${wk.qbs[0]} or ${wk.qbs[1]}?` : '';

  const title = h != null
    ? `${h}/6 right calls on ${wkName}. Can you beat it?`
    : `Start/Sit: ${wkName}. Can you beat the House?`;
  const desc = [
    qbs,
    'Six start/sit calls from one real NFL week, scored with what actually happened.',
    s != null ? `Score to beat: ${(s / 10).toFixed(1)} pts.` : '',
    'Free, no signup.',
  ].filter(Boolean).join(' ');

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="PlayDraft">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(SITE + (req.url || '/'))}"><meta property="og:image" content="${SITE}/og.png?v=3">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta http-equiv="refresh" content="0;url=${esc(target)}">
<script>location.replace(${JSON.stringify(target)});</script>
</head><body><a href="${esc(target)}">Play Start/Sit</a></body></html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=86400');
  return res.status(200).send(html);
}
