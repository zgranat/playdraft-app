// Runs after `npm run build` ("postbuild"): writes build/team/<id>.html for
// every team Handoff in public/handoff/bonus.json. Each is the game's own page
// with that matchup's title and link-preview picture. vercel.json serves it at
// /t/<id> (Reddit links), /<id> (printed on the finished card) and
// /f/<id>/<score> (friend links). Also build/daily-handoff/<number>.html, served
// at /ho/<number>, the link the daily Handoff shares.
//
// Why pages and not redirects: people copy the address out of the browser, and
// a redirect leaves the home page's address there, so Messages showed the home
// page's preview. Here the address stays /t/... or /f/..., and src/App.js
// opens the right puzzle from it. No canonical or og:url tag: apps would share
// that address instead and drop the friend's score.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://www.playdraft.app';
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const swap = (html, re, to) => {
  if (!re.test(html)) throw new Error(`team-pages: ${re} not found in build/index.html`);
  return html.replace(re, () => to);
};

const index = fs.readFileSync(path.join(ROOT, 'build/index.html'), 'utf8');
const teams = Object.entries(JSON.parse(fs.readFileSync(path.join(ROOT, 'public/handoff/bonus.json'), 'utf8'))).filter(([, p]) => p.team && p.from);
const page = (file, from, to, desc, pic) => {
  const title = `Can you get from ${from} to ${to}?`;
  const card = fs.existsSync(path.join(ROOT, 'public/handoff/og', pic)) ? `${SITE}/handoff/og/${pic}` : `${SITE}/og.png?v=3`;
  let h = index;
  h = swap(h, /<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  h = swap(h, /<meta name="description" content="[^"]*"\/?>/, `<meta name="description" content="${esc(desc)}"><meta name="robots" content="noindex">`);
  h = swap(h, /<link rel="canonical"[^>]*>/, '');
  h = swap(h, /<meta property="og:url"[^>]*>/, '');
  h = swap(h, /<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${esc(title)}">`);
  h = swap(h, /<meta property="og:description"[^>]*>/, `<meta property="og:description" content="${esc(desc)}">`);
  h = swap(h, /<meta property="og:image" [^>]*>/, `<meta property="og:image" content="${card}">`);
  fs.mkdirSync(path.dirname(path.join(ROOT, 'build', file)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'build', file), h);
};
for (const [id, p] of teams) page(`team/${id}.html`, p.from, p.to, `Name the ${p.pool ? `${p.team} ` : ''}teammates in between. Free, no signup.`, `${id}.jpg`);
// The daily's SHARE link, /ho/<puzzle number>: that day's pair. The number
// counts from the first puzzle, as on the board.
const days = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/handoff/puzzles.json'), 'utf8'));
const names = new Map(JSON.parse(fs.readFileSync(path.join(ROOT, 'public/handoff/players.json'), 'utf8')).players.map(p => [p.id, p.n]));
Object.keys(days).sort().forEach((d, i) => page(`daily-handoff/${i + 1}.html`, names.get(days[d].a), names.get(days[d].b), 'Connect them through teammates. Free, no signup.', `daily/${d}.jpg`));
// Teams with no puzzle yet: vercel.json sends /<team> here too, so give them the
// normal page (the game opens today's Handoff).
const { rewrites } = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const all = rewrites.map(r => r.source.match(/^\/:id\(([a-z|]+)\)$/)).find(Boolean)[1].split('|');
for (const [id] of teams) if (!all.includes(id)) throw new Error(`team-pages: add ${id} to the team list in vercel.json and src/App.js`);
for (const id of all) if (!teams.some(([t]) => t === id)) fs.writeFileSync(path.join(ROOT, `build/team/${id}.html`), index);
console.log(`team-pages: ${teams.length} pages in build/team/, ${Object.keys(days).length} in build/daily-handoff/`);
