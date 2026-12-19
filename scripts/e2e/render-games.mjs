// Render check for the Puzzle Checker: open each game in a real browser on
// each upcoming day and confirm the page actually draws that day's puzzle.
// Data checks can pass while the page crashes (PR 57 shipped a Handoff page
// that went blank with "who is not defined"), so this loads the built app.
//
// For every day in the window it fakes the browser clock to noon ET, opens
// #/handoff, #/four-downs and #/start-sit, and fails on a page error, an empty
// page, or a page that doesn't show a name from that day's puzzle. /api calls
// are stubbed so the run never touches the stats.
//
// Usage:
//   node scripts/e2e/render-games.mjs [--url https://www.playdraft.app] [--days 1] [--date YYYY-MM-DD]
//   node scripts/e2e/render-games.mjs --build   (serves ./build locally; run `npx react-scripts build` first)
// Exit 1 on any failure.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const etToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const start = arg('--date', etToday);
const DAYS = Number(arg('--days', 1));
const useBuild = process.argv.includes('--build');
let base = arg('--url', 'https://www.playdraft.app');

const dayMs = 864e5;
const utc = k => Date.UTC(...k.split('-').map((n, i) => (i === 1 ? n - 1 : +n)));
const key = ms => new Date(ms).toISOString().slice(0, 10);

// Expected names per day, read from the repo's data (the same files the site serves).
const app = fs.readFileSync(path.join(root, 'src/App.js'), 'utf8');
const a0 = app.indexOf('const PUZZLES');
// eslint-disable-next-line no-eval
const P = eval(app.slice(app.indexOf('[', a0), app.indexOf('\n];', a0) + 2));
const H = JSON.parse(fs.readFileSync(path.join(root, 'public/handoff/players.json'), 'utf8'));
const HP = JSON.parse(fs.readFileSync(path.join(root, 'public/handoff/puzzles.json'), 'utf8'));
const byId = new Map(H.players.map(p => [p.id, p]));
const lb = fs.readFileSync(path.join(root, 'src/lineupBank.js'), 'utf8').split('\n').filter(l => l.startsWith('{"id":"ss2-')).map(l => JSON.parse(l.replace(/,\s*$/, '')));
const expect = k => {
  const r = P[Math.round((utc(k) - utc('2026-07-03')) / dayMs)];
  const h = HP[k];
  const w = lb[Math.round((utc(k) - utc('2026-09-07')) / dayMs) % lb.length];
  return {
    '#/four-downs': r ? r.players : [],
    '#/handoff': h ? [byId.get(h.a), byId.get(h.b)].filter(Boolean).map(p => p.n) : [],
    '#/start-sit': w ? w.tiles.map(t => t.name) : [],
  };
};

let server;
if (useBuild) {
  const dir = path.join(root, 'build');
  if (!fs.existsSync(path.join(dir, 'index.html'))) { console.error('No build/. Run: CI=true npx react-scripts build'); process.exit(1); }
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };
  server = http.createServer((req, res) => {
    let f = path.join(dir, decodeURIComponent(req.url.split('?')[0]));
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
      // Unknown files (e.g. /_vercel/insights/script.js, only served on Vercel) are a 404, not the app shell.
      if (path.extname(f)) { res.writeHead(404); return res.end(); }
      f = path.join(dir, 'index.html');
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise(r => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
}

const browser = await chromium.launch();
const fails = [];
let checks = 0;
for (let i = 0; i < DAYS; i++) {
  const k = key(utc(start) + i * dayMs);
  const want = expect(k);
  for (const route of ['#/handoff', '#/four-downs', '#/start-sit']) {
    const ctx = await browser.newContext({ viewport: { width: 414, height: 900 } });
    const page = await ctx.newPage();
    // Noon ET that day (17:00 UTC is noon EST; fine for Dec-Mar and within an hour otherwise).
    await page.clock.install({ time: new Date(`${k}T17:00:00Z`) });
    await page.route('**/api/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    const errs = [];
    page.on('pageerror', e => errs.push(String(e.message || e).slice(0, 160)));
    try {
      await page.goto(`${base}/?me=1${route}`, { waitUntil: 'load', timeout: 30000 });
      await page.waitForTimeout(2500);
      const text = await page.evaluate(() => document.body.innerText || '');
      const up = text.toUpperCase();
      const seen = want[route].filter(n => up.includes(String(n).toUpperCase()));
      const tag = `${k} ${route}`;
      if (errs.length) fails.push(`${tag}: page error: ${errs[0]}`);
      if (text.trim().length < 40) fails.push(`${tag}: page is blank.`);
      else if (!want[route].length) { /* past the bank's end: runway is content-health's job */ }
      // Handoff shows both ends, Four Downs a few tiles, Start/Sit its first call (the 2 QBs).
      else if (seen.length < ({ '#/handoff': want[route].length, '#/four-downs': 3, '#/start-sit': 2 })[route]) fails.push(`${tag}: page doesn't show this day's puzzle (found ${seen.length} of ${want[route].length} names).`);
      checks++;
    } catch (e) {
      fails.push(`${k} ${route}: did not load (${String(e.message || e).slice(0, 120)}).`);
    }
    await ctx.close();
  }
}
await browser.close();
if (server) server.close();
console.log(`Render check on ${useBuild ? 'local build' : base}, ${DAYS} day(s) from ${start}: ${checks} page loads.`);
console.log(fails.length ? `FAIL (${fails.length}):\n` + fails.map(f => `- ${f}`).join('\n') : 'ALL PAGES RENDER');
process.exit(fails.length ? 1 : 0);
