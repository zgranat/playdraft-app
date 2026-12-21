// Runs before every build (npm "prebuild"). Generates, from the puzzle banks
// in src/, the files that let PlayDraft promote itself without anyone posting
// by hand:
//
//   public/daily/feed.json     what api/threads-post.js reads each morning.
//                              Shuffled names only, never a Four Downs answer.
//   public/puzzles/*.html      one static page per already-released Four Downs
//                              round (answers included), for Google.
//   public/puzzles/index.html  the archive, linking every round.
//   public/sitemap.xml, public/robots.txt
//
// Output is gitignored: every Vercel deploy rebuilds it, and the weekly
// puzzle task deploys at least once a week, so new rounds reach Google on
// their own. Only rounds released before the build date get a page.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://www.playdraft.app'; // apex redirects to www; canonicals must not point at a redirect
const FD_LAUNCH = '2026-07-03';   // App.js LAUNCH_DATE
const SS_LAUNCH = '2026-09-07';   // lineupMeta.js LINEUP_LAUNCH

// ---- read the banks out of the source without bundling React ----
const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.js'), 'utf8');
const arrayAfter = (src, marker) => {
  const start = src.indexOf(marker);
  if (start < 0) throw new Error(`build-seo: ${marker} not found`);
  const open = src.indexOf('[', start);
  let depth = 0, i = open, q = null;
  for (; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '[') depth++;
    else if (c === ']' && --depth === 0) break;
  }
  return new Function(`return ${src.slice(open, i + 1)};`)();
};
const PUZZLES = arrayAfter(appSrc, 'const PUZZLES = [');
const LINEUP_BANK = arrayAfter(fs.readFileSync(path.join(ROOT, 'src/lineupBank.js'), 'utf8'), 'export const LINEUP_BANK = [');

// ---- dates in ET, matching what players see ----
const etToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const today = etToday();
const released = Math.min(Math.max(0, daysBetween(FD_LAUNCH, today)), PUZZLES.length);

// Deterministic shuffle so a post's name order is stable across retries.
const seeded = (arr, seed) => {
  let t = (seed * 2654435761) >>> 0;
  const rnd = () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
const nice = s => String(s).toLowerCase().replace(/(^|[\s\-'.(\/])([a-z])/g, (m, p, c) => p + c.toUpperCase())
  .replace(/\bNfl\b/g, 'NFL').replace(/\bMlb\b/g, 'MLB').replace(/\bNba\b/g, 'NBA').replace(/\bAfc\b/g, 'AFC').replace(/\bNfc\b/g, 'NFC')
  .replace(/\bMvp\b/g, 'MVP').replace(/\bHof\b/g, 'HOF').replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, n, t) => n + t.toLowerCase())
  .replace(/\b(Ii|Iii|Iv|Jr|Sr)\b/g, m => (m === 'Jr' || m === 'Sr') ? m : m.toUpperCase())
  .replace(/\b(A|An|The|Of|And|In|On|For|By|To|At|With|Or)\b/g, (m, w, off) => off === 0 ? m : m.toLowerCase());
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---- daily feed for the auto-poster ----
const feed = {
  built: today,
  fdLaunch: FD_LAUNCH,
  ssLaunch: SS_LAUNCH,
  fourDowns: PUZZLES.map((p, i) => ({ n: i + 1, players: seeded(p.players, i + 1).map(nice) })),
  startSit: LINEUP_BANK.map(b => {
    const qbs = b.tiles.filter(t => t.pos === 'QB').map(t => t.name);
    const qbTeams = b.tiles.filter(t => t.pos === 'QB').map(t => t.team);
    const top = [...b.tiles].sort((x, y) => (y.avg || 0) - (x.avg || 0)).slice(0, 4).map(t => t.name);
    return { season: b.season, week: b.week, house: b.house, qbs, qbTeams, names: top };
  }),
};
// Vault cards (public/vault/<n>.jpg, rendered by scripts/social/post-kit.mjs
// --n N): one per Start/Sit week, the week's biggest fantasy line. Same
// caption logic as post-kit, ordered biggest line first.
const f1 = x => (Math.round(x * 10) / 10).toFixed(1);
const statParts = (st = {}) => {
  const parts = [];
  if (st.pass) { const [c, a, y, td, i] = st.pass; parts.push(`${c}/${a}, ${y} yds${td ? `, ${td} TD` : ''}${i ? `, ${i} INT` : ''}`); }
  if (st.rush && (st.rush[1] >= 20 || st.rush[2])) { const [c, y, td] = st.rush; parts.push(`${c} car, ${y} yds${td ? `, ${td} TD` : ''}`); }
  if (st.rec) { const [r, , y, td] = st.rec; parts.push(`${r} rec, ${y} yds${td ? `, ${td} TD` : ''}`); }
  return parts;
};
feed.vault = LINEUP_BANK.map((wk, i) => {
  const n = i + 1;
  if (!fs.existsSync(path.join(ROOT, `public/vault/${n}.jpg`))) return null;
  const hero = [...wk.tiles].sort((a, b) => b.pts - a.pts)[0];
  const caption = [
    `Week ${wk.week}, ${wk.season}. ${hero.name} ${hero.home ? 'vs' : 'at'} ${hero.opp}.`,
    `${statParts(hero.stats).join(' · ')}. ${f1(hero.pts)} fantasy points.`,
    '',
    'You know how this one ended. Can you call the other five?',
    '',
    `playdraft.app/t/${n}`,
  ].join('\n');
  return { n, pts: hero.pts, team: hero.team, caption };
}).filter(Boolean).sort((a, b) => b.pts - a.pts);

// Handoff (public/handoff/*.json, built by scripts/mine_handoff.py): one
// puzzle per ET date. The feed carries only the two names, par and the card
// image; the par route stays out of it (it is on the Google page once the day
// is over). A player is tagged only by a team he is on this season.
const HO_PUZZLES = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/handoff/puzzles.json'), 'utf8'));
const HO_DATA = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/handoff/players.json'), 'utf8'));
const hoById = new Map(HO_DATA.players.map(p => [p.id, p]));
const hoKeys = Object.keys(HO_PUZZLES).sort();
const hoTeams = p => {
  const out = [];
  for (const s of [...p.s].sort((a, b) => Number(a.slice(-2)) - Number(b.slice(-2)))) { const t = s.slice(0, -2); if (out[out.length - 1] !== t) out.push(t); }
  return out;
};
const hoSeason = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 3 ? 1 : 0);
const hoCurrent = p => {
  const last = [...p.s].sort((a, b) => Number(a.slice(-2)) - Number(b.slice(-2))).pop();
  return last && 2000 + Number(last.slice(-2)) >= hoSeason ? last.slice(0, -2) : null;
};
feed.handoff = hoKeys.map((date, i) => {
  const pz = HO_PUZZLES[date];
  const A = hoById.get(pz.a), B = hoById.get(pz.b);
  if (!A || !B) return null;
  return {
    date, n: i + 1, par: pz.par, a: A.n, b: B.n,
    aTeams: hoTeams(A), bTeams: hoTeams(B),
    tags: [hoCurrent(A), hoCurrent(B)].filter(Boolean),
    // Journeyman Sunday: how many franchises the end player has played for (0 = a regular day).
    jm: pz.theme === 'journeyman' ? pz.teams : 0,
    card: fs.existsSync(path.join(ROOT, `public/handoff/cards/${date}.jpg`)),
    // 9:16 "can you connect them?" video (scripts/social/handoff-reels.mjs).
    reel: fs.existsSync(path.join(ROOT, `public/handoff/reels/${date}.mp4`)),
  };
}).filter(Boolean);

// Screen-recorded "someone playing it" clips for the other two games
// (scripts/social/play-clips.mjs): public/social/reels/<date>-<game>.mp4,
// with TikTok photo-carousel slides in public/social/carousels/<date>/.
const SO_REELS = path.join(ROOT, 'public/social/reels');
const SO_CARDS = path.join(ROOT, 'public/social/carousels');
feed.reels = (fs.existsSync(SO_REELS) ? fs.readdirSync(SO_REELS) : [])
  .map(f => f.match(/^(\d{4}-\d{2}-\d{2})-(fourdowns|startsit)\.mp4$/)).filter(Boolean)
  .map(([f, date, game]) => ({ date, game, video: `/social/reels/${f}` }));
feed.carousels = (fs.existsSync(SO_CARDS) ? fs.readdirSync(SO_CARDS) : [])
  .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d))
  .map(date => ({ date, images: fs.readdirSync(path.join(SO_CARDS, date)).filter(f => /^\d+\.jpg$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b)).map(f => `/social/carousels/${date}/${f}`) }))
  .filter(c => c.images.length >= 2);

fs.mkdirSync(path.join(ROOT, 'public/daily'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'public/daily/feed.json'), JSON.stringify(feed));
// Tomorrow's Handoff teaser on Today's three (src/NextUp.js): just the two
// names per date from yesterday on, so the result screen never downloads the
// whole feed. The names are the prompt, never the route.
const yIso = new Date(Date.parse(`${today}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
fs.writeFileSync(path.join(ROOT, 'public/daily/handoff-pairs.json'),
  JSON.stringify(Object.fromEntries(feed.handoff.filter(h => h.date >= yIso).map(h => [h.date, [h.a, h.b]]))));

// ---- static puzzle pages ----
const outDir = path.join(ROOT, 'public/puzzles');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const CSS = `body{margin:0;background:#F7F5F0;color:#111;font:16px/1.55 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:640px;margin:0 auto;padding:24px 18px 48px}a{color:#B45309}
h1{font:800 30px/1.15 'Arial Narrow',system-ui,sans-serif;letter-spacing:.3px;margin:8px 0 6px}
.k{font-size:13px;color:#666;letter-spacing:1px;text-transform:uppercase}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin:16px 0}
.grid div{background:#fff;border:1px solid #ddd;border-radius:6px;padding:10px 4px;text-align:center;font-weight:700;font-size:12px}
.g{border-radius:8px;padding:12px 14px;margin:8px 0;color:#fff}.g b{display:block;font-size:15px}.g span{font-size:14px;opacity:.95}
.cta{display:block;text-align:center;background:#B45309;color:#fff;text-decoration:none;font-weight:700;padding:16px;border-radius:8px;margin:22px 0;letter-spacing:.5px}
details{margin:14px 0}summary{cursor:pointer;font-weight:700}nav{font-size:14px;margin-top:28px;display:flex;justify-content:space-between}
ul{padding-left:18px}li{margin:4px 0}`;
const page = ({ title, desc, canonical, body, jsonld }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="article"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${canonical}"><meta property="og:image" content="${SITE}/og.png?v=3"><meta name="twitter:card" content="summary_large_image">
${jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld)}</script>` : ''}
<style>${CSS}</style></head><body><main>${body}</main></body></html>`;

const cta = (src) => `<a class="cta" href="/?utm_source=google&utm_content=${src}#/four-downs">PLAY TODAY'S FOUR DOWNS FREE →</a>`;
const urls = [];
const listItems = [];
for (let i = 0; i < released; i++) {
  const p = PUZZLES[i];
  const n = i + 1;
  const slug = `four-downs-${n}`;
  const groups = [...p.groups].sort((a, b) => a.difficulty - b.difficulty);
  const labels = groups.map(g => nice(g.label));
  const date = new Date(Date.parse(`${FD_LAUNCH}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10);
  const title = `Four Downs #${n} Answers: ${labels[0]} & More | NFL Connections Puzzle`;
  const desc = `Football connections puzzle #${n} (${date}): ${labels.join('; ')}. 16 NFL names, 4 hidden groups. See every answer, then play today's free.`;
  const body = `<div class="k">PlayDraft · Four Downs #${n} · ${date}</div>
<h1>Four Downs #${n}: NFL connections answers</h1>
<p>Four Downs is a free daily football connections puzzle: 16 NFL names, four hidden groups of four. Here's round #${n}. Try it in your head before you open the answers.</p>
<div class="grid">${seeded(p.players, n).map(x => `<div>${esc(nice(x))}</div>`).join('')}</div>
${cta(slug)}
<details><summary>Show the four groups</summary>
${groups.map(g => `<div class="g" style="background:${esc(g.color)}"><b>${esc(nice(g.label))}</b><span>${g.players.map(x => esc(nice(x))).join(', ')}</span></div>`).join('')}
</details>
<h2 style="font-size:18px">The groups, in plain text</h2>
<ul>${groups.map(g => `<li><b>${esc(nice(g.label))}:</b> ${g.players.map(x => esc(nice(x))).join(', ')}</li>`).join('')}</ul>
${cta(slug)}
<nav>${n > 1 ? `<a href="/puzzles/four-downs-${n - 1}.html">← #${n - 1}</a>` : '<span></span>'}<a href="/puzzles/">All rounds</a>${n < released ? `<a href="/puzzles/four-downs-${n + 1}.html">#${n + 1} →</a>` : '<span></span>'}</nav>`;
  fs.writeFileSync(path.join(outDir, `${slug}.html`), page({
    title, desc, canonical: `${SITE}/puzzles/${slug}.html`, body,
    jsonld: { '@context': 'https://schema.org', '@type': 'Quiz', name: `Four Downs #${n}`, about: 'NFL trivia', datePublished: date,
      hasPart: groups.map(g => ({ '@type': 'Question', name: `Which four players share: ${nice(g.label)}?`, acceptedAnswer: { '@type': 'Answer', text: g.players.map(nice).join(', ') } })) },
  }));
  urls.push({ loc: `${SITE}/puzzles/${slug}.html`, lastmod: date });
  listItems.unshift(`<li><a href="/puzzles/${slug}.html">#${n} · ${date}</a> · ${esc(labels.join(' · '))}</li>`);
}

// ---- Handoff pages: one per finished day (never today's), with the par route ----
const hoList = [];
const hoDone = feed.handoff.filter(h => h.date < today);
hoDone.forEach((h, idx) => {
  const pz = HO_PUZZLES[h.date];
  const route = (pz.route || []).map(id => hoById.get(id)).filter(Boolean);
  const slug = `handoff-${h.n}`;
  const hcta = `<a class="cta" style="background:#16A34A" href="/?utm_source=google&utm_content=${slug}#/handoff">PLAY TODAY'S HANDOFF FREE →</a>`;
  const title = `Handoff #${h.n}: How to Connect ${h.a} to ${h.b} | NFL Teammates Puzzle`;
  const desc = `Handoff #${h.n} (${h.date}): link ${h.a} to ${h.b} through NFL teammates in ${h.par} links. See the par route, then play today's free daily puzzle.`;
  const prev = hoDone[idx - 1], next = hoDone[idx + 1];
  const body = `<div class="k">PlayDraft · Handoff #${h.n} · ${h.date}</div>
<h1>${esc(h.a)} to ${esc(h.b)} in ${h.par} links</h1>
<p>Handoff is a free daily NFL puzzle: connect two players who never shared a locker room, one real teammate at a time. Par for #${h.n} was ${h.par}.</p>
<ul><li><b>${esc(h.a)}</b>: ${esc(h.aTeams.join(', '))}</li><li><b>${esc(h.b)}</b>: ${esc(h.bTeams.join(', '))}</li></ul>
${hcta}
<details><summary>Show a par route</summary><p>${route.map(p => `<b>${esc(p.n)}</b>`).join(' → ')}</p></details>
${hcta}
<nav>${prev ? `<a href="/puzzles/handoff-${prev.n}.html">← #${prev.n}</a>` : '<span></span>'}<a href="/puzzles/">All puzzles</a>${next ? `<a href="/puzzles/handoff-${next.n}.html">#${next.n} →</a>` : '<span></span>'}</nav>`;
  fs.writeFileSync(path.join(outDir, `${slug}.html`), page({ title, desc, canonical: `${SITE}/puzzles/${slug}.html`, body }));
  urls.push({ loc: `${SITE}/puzzles/${slug}.html`, lastmod: h.date });
  hoList.unshift(`<li><a href="/puzzles/${slug}.html">Handoff #${h.n} · ${h.date}</a> · ${esc(h.a)} to ${esc(h.b)}</li>`);
});

fs.writeFileSync(path.join(outDir, 'index.html'), page({
  title: 'Four Downs Archive: Every NFL Connections Puzzle & Answer | PlayDraft',
  desc: `All ${released} Four Downs rounds so far: a free daily NFL connections puzzle. 16 football names, 4 hidden groups. Answers for every past round.`,
  canonical: `${SITE}/puzzles/`,
  body: `<div class="k">PlayDraft</div><h1>Four Downs archive</h1>
<p>Every past round of Four Downs, the free daily NFL connections puzzle, with all the answers. A new round drops every day.</p>
${cta('archive')}${hoList.length ? `<h2 style="font-size:20px">Handoff</h2><ul>${hoList.join('')}</ul><h2 style="font-size:20px">Four Downs</h2>` : ''}<ul>${listItems.join('')}</ul>`,
}));
urls.unshift({ loc: `${SITE}/puzzles/`, lastmod: today });
urls.unshift({ loc: `${SITE}/`, lastmod: today });

fs.writeFileSync(path.join(ROOT, 'public/sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `<url><loc>${u.loc}</loc><lastmod>${u.lastmod}</lastmod></url>`).join('\n')}\n</urlset>\n`);
fs.writeFileSync(path.join(ROOT, 'public/robots.txt'), `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${SITE}/sitemap.xml\n`);

console.log(`build-seo: ${released} puzzle pages + ${hoDone.length} Handoff pages, feed with ${feed.fourDowns.length} Four Downs + ${feed.startSit.length} Start/Sit rounds (ET ${today})`);
