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

// Friend links: /f/<their team>/<sender's team>-<plays> (src/friend.js). Same
// idea: a preview with the matchup and the score to beat, then the game.
let teamCache = null;
async function teamPuzzles(host) {
  for (const h of [host, 'www.playdraft.app']) {
    if (teamCache) break;
    try { const r = await fetch(`https://${h}/handoff/bonus.json`); if (r.ok) teamCache = await r.json(); } catch {}
  }
  return teamCache || {};
}

async function friendPage(q, req, res, host) {
  const id = String(q.f).toLowerCase().replace(/[^a-z]/g, '').slice(0, 20);
  const m = String(q.score || '').toLowerCase().match(/^([a-z]{2,20})-(?:(\d{1,2})(r?)|x)$/);
  const all = await teamPuzzles(host);
  const has = k => Object.prototype.hasOwnProperty.call(all, k) && all[k].team;
  const to = has(id) ? all[id] : null, me = m && has(m[1]) ? all[m[1]] : null;
  const score = m ? `&f=${m[0]}` : '';
  const target = `/?utm_source=share&utm_content=friend-${id}#/handoff?g=${id}${score}`;
  // iMessage shows only the picture and the title, so for the same puzzle the
  // title carries the score to beat. On another team's puzzle the raw number
  // would mislead (each has its own perfect score), so it goes in the text.
  const same = m && id === m[1];
  let did = '', beat = '';
  if (me && m[2]) {
    const n = Number(m[2]), over = n - Math.max(1, me.par - 1);
    const how = me.pool ? `${n} plays` : `${['1st', '2nd', '3rd', '4th'][n - 1]} down`;
    if (over >= 0 && (me.pool || n <= 4)) {
      did = `Score to beat: ${how}${m[3] ? ' as a Rookie' : ''}${same ? '' : ` on the ${me.team} puzzle`}${over ? '' : ', a perfect score'}.`;
      if (same) beat = over ? ` Beat ${how}.` : ` Match ${how}.`;
    }
  } else if (me) {
    did = `The ${same ? 'last try' : `${me.team} puzzle`} ended in a turnover on downs.`;
    if (same) beat = ' Can you get there?';
  }
  const title = to && to.from ? (beat ? `${to.from} to ${to.to}.${beat}` : `${to.team} fans: ${to.from} to ${to.to}`)
    : 'Handoff: connect two NFL players through teammates';
  return sendPage(req, res, { title, desc: [did, `Name the ${to && to.pool ? `${to.team} ` : ''}teammates in between. Free, no signup.`].filter(Boolean).join(' '),
    target, cta: 'Play Handoff', image: to && to.card ? `${SITE}/handoff/og/${id}.jpg` : undefined });
}

function sendPage(req, res, { title, desc, target, cta, image = `${SITE}/og.png?v=3` }) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="PlayDraft">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(SITE + (req.url || '/'))}"><meta property="og:image" content="${esc(image)}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta http-equiv="refresh" content="0;url=${esc(target)}">
<script>location.replace(${JSON.stringify(target)});</script>
</head><body><a href="${esc(target)}">${esc(cta)}</a></body></html>`;

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=86400');
  return res.status(200).send(html);
}

export default async function handler(req, res) {
  const q = req.query || {};
  // Read data from this deployment (so previews work too), but only from our own hosts.
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const host = /^[a-z0-9.-]+\.(vercel\.app|playdraft\.app)$|^playdraft\.app$/.test(rawHost) ? rawHost : 'www.playdraft.app';
  if (q.f) return friendPage(q, req, res, host);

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

  return sendPage(req, res, { title, desc, target, cta: 'Play Start/Sit' });
}
