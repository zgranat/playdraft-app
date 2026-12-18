// End-to-end check that a shared link is credited all the way into the stats
// email, and that a finished Four Downs daily is counted as finished and solved.
//
// What it runs: the production build (build/) behind a tiny local server that
// mounts the REAL api/challenge.js, api/event.js, api/track.js and
// api/daily-stats.js, with an in-memory stand-in for Upstash Redis and for the
// Resend email API. A real Chromium (Playwright) then plays as brand-new
// visitors:
//   1. opens a friend's Start/Sit challenge link (/c/<n>?s=..&h=..)
//   2. opens a shared Four Downs result link (/fd) and solves today's daily
//   3. opens playdraft.app directly (control: must NOT count as a share)
// Finally it moves today's keys to "yesterday" and runs the daily readout, and
// asserts on the numbers the email prints.
//
// Usage (after `npx react-scripts build`):
//   node scripts/e2e/attribution.mjs
// Needs the playwright package (preinstalled in agent containers; otherwise
// `npm i --no-save playwright && npx playwright install chromium`).
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

// ---- in-memory Upstash REST stand-in ----
const db = new Map(); // key -> Set | Map | string | array
const set = k => (db.get(k) instanceof Set ? db.get(k) : db.set(k, new Set()).get(k));
const hash = k => (db.get(k) instanceof Map ? db.get(k) : db.set(k, new Map()).get(k));
function redis([cmd, ...a]) {
  const c = cmd.toLowerCase();
  if (c === 'sadd') { const s = set(a[0]); const had = s.has(a[1]); s.add(a[1]); return had ? 0 : 1; }
  if (c === 'scard') return db.get(a[0]) instanceof Set ? db.get(a[0]).size : 0;
  if (c === 'smembers') return db.get(a[0]) instanceof Set ? [...db.get(a[0])] : [];
  if (c === 'sismember') return db.get(a[0]) instanceof Set && db.get(a[0]).has(a[1]) ? 1 : 0;
  if (c === 'sunion') return [...new Set(a.flatMap(k => (db.get(k) instanceof Set ? [...db.get(k)] : [])))];
  if (c === 'expire') return 1;
  if (c === 'hsetnx') { const h = hash(a[0]); if (h.has(a[1])) return 0; h.set(a[1], a[2]); return 1; }
  if (c === 'hget') return db.get(a[0]) instanceof Map ? db.get(a[0]).get(a[1]) ?? null : null;
  if (c === 'hincrby') { const h = hash(a[0]); const v = Number(h.get(a[1]) || 0) + Number(a[2]); h.set(a[1], String(v)); return v; }
  if (c === 'hgetall') return db.get(a[0]) instanceof Map ? [...db.get(a[0])].flat() : [];
  if (c === 'hlen') return db.get(a[0]) instanceof Map ? db.get(a[0]).size : 0;
  if (c === 'incrby' || c === 'incr') { const v = Number(db.get(a[0]) || 0) + Number(a[1] || 1); db.set(a[0], String(v)); return v; }
  if (c === 'get') return typeof db.get(a[0]) === 'string' ? db.get(a[0]) : null;
  if (c === 'set') { db.set(a[0], String(a[1])); return 'OK'; }
  if (c === 'lpush') { const l = db.get(a[0]) || []; l.unshift(...a.slice(1)); db.set(a[0], l); return l.length; }
  if (c === 'ltrim' || c === 'lrange') return c === 'ltrim' ? 'OK' : (db.get(a[0]) || []);
  if (c === 'keys') { const re = new RegExp('^' + a[0].replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'); return [...db.keys()].filter(k => re.test(k)); }
  if (c === 'mget') return a.map(k => (typeof db.get(k) === 'string' ? db.get(k) : null));
  return null;
}

// ---- load the real API handlers (ESM in a CommonJS package: copy as .mjs) ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-e2e-'));
for (const dir of ['api', 'lib']) {
  fs.mkdirSync(path.join(tmp, dir));
  for (const f of fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(root, dir, f), 'utf8').replace(/(from\s+'\.\.?\/[^']+)\.js'/g, "$1.mjs'");
    fs.writeFileSync(path.join(tmp, dir, f.replace(/\.js$/, '.mjs')), src);
  }
}
const load = async n => (await import(pathToFileURL(path.join(tmp, 'api', `${n}.mjs`)).href)).default;

let PORT = 0;
let emails = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('http://upstash.local')) {
    const p = new URL(u).pathname;
    if (p === '/pipeline') return Response.json(JSON.parse(opts.body).map(cmd => ({ result: redis(cmd) })));
    return Response.json({ result: redis(p.slice(1).split('/').map(decodeURIComponent)) });
  }
  if (u.startsWith('https://api.resend.com')) { emails.push(JSON.parse(opts.body)); return Response.json({ id: 'test' }); }
  if (/playdraft\.app|localhost/.test(u)) return new Response('', { status: 404 }); // feed.json for link previews
  return realFetch(url, opts);
};
Object.assign(process.env, {
  UPSTASH_REDIS_REST_URL: 'http://upstash.local', UPSTASH_REDIS_REST_TOKEN: 'test',
  RESEND_API_KEY: 'test', ALERT_EMAIL: 'test@example.com', VERCEL_ENV: 'production',
});
const handlers = Object.fromEntries(await Promise.all(['challenge', 'event', 'track', 'daily-stats'].map(async n => [n, await load(n)])));

// ---- the local "Vercel" ----
const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff' };
const calls = [];
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${PORT}`);
  for (const r of vercel.redirects || []) {
    const m = u.pathname.match(new RegExp('^' + r.source.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'));
    if (m) { res.writeHead(307, { Location: r.destination.replace(/:(\w+)/g, (_, k) => m.groups[k]) }); return res.end(); }
  }
  const api = u.pathname.match(/^\/api\/([\w-]+)$/) || (u.pathname.match(/^\/c\/(\d+)$/) && ['', 'challenge']);
  if (api && handlers[api[1]]) {
    let body = '';
    for await (const ch of req) body += ch;
    const query = Object.fromEntries(u.searchParams);
    if (api[1] === 'challenge') query.n = u.pathname.split('/')[2];
    const parsed = body ? JSON.parse(body) : undefined;
    if (api[1] === 'event' || api[1] === 'track') calls.push({ api: api[1], ...parsed });
    const shim = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
      json(o) { res.writeHead(this.statusCode, { ...this.headers, 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); return this; },
      send(s) { res.writeHead(this.statusCode, this.headers); res.end(s); return this; },
    };
    await handlers[api[1]]({ method: req.method, query, body: parsed, headers: req.headers, url: req.url }, shim);
    return;
  }
  let f = path.join(root, 'build', decodeURIComponent(u.pathname));
  if (!f.startsWith(path.join(root, 'build')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, 'build', 'index.html');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, r));
PORT = server.address().port;
const BASE = `http://localhost:${PORT}`;

// ---- play as brand-new visitors ----
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const browser = await chromium.launch();
const visitor = async () => {
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 414, height: 860 } });
  // Real phones don't set navigator.webdriver; the app skips events when it's true.
  await ctx.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    try { localStorage.setItem('pd_onboarding_seen', '1'); } catch {}
  });
  return ctx;
};
const settle = () => new Promise(r => setTimeout(r, 1500));
const idOf = async page => page.evaluate(() => localStorage.getItem('pd_anon_id'));
const results = [];
const expect = (ok, what) => { results.push({ ok, what }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); };

// 1. Friend's Start/Sit challenge link.
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(`${BASE}/c/5?s=512&h=4`);
  await page.waitForURL(/#\/start-sit/); await settle();
  const id = await idOf(page);
  const mine = calls.filter(c => c.id === id);
  const src = await page.evaluate(() => localStorage.getItem('pd_src'));
  expect(src === 'share', `challenge link: first-touch source saved as "share" (got "${src}")`);
  expect(mine.some(c => c.type === 'share_open'), 'challenge link: share_open event sent');
  expect(mine.some(c => c.type === 'lineup_challenge'), 'challenge link: lineup_challenge event sent');
  expect(mine.some(c => c.api === 'track' && c.src === 'share'), 'challenge link: visit tracked with src=share');
  expect(mine.filter(c => c.type).every(c => c.src === 'share'), 'challenge link: every game event carries src=share');
  expect(!/[?&]c=/.test(page.url()), `challenge link: challenge params cleared from the URL (${page.url().replace(BASE, '')})`);
  await ctx.close();
}

// 2. Shared Four Downs result (/fd), then solve today's daily.
let fdId;
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(`${BASE}/fd`);
  await page.waitForURL(/#\/four-downs/); await settle();
  fdId = await idOf(page);
  // Today's answer groups, read from the same bank the page uses.
  const app = fs.readFileSync(path.join(root, 'src/App.js'), 'utf8');
  const a = app.indexOf('const PUZZLES');
  const PUZZLES = eval(app.slice(app.indexOf('[', a), app.indexOf('\n];', a) + 2));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const idx = Math.max(0, Math.round((today - new Date(2026, 6, 3)) / 864e5)) % PUZZLES.length;
  for (const g of PUZZLES[idx].groups) {
    for (const n of g.players) await page.getByRole('button', { name: n, exact: true }).first().click();
    await page.getByRole('button', { name: 'SUBMIT', exact: true }).click();
    await page.waitForTimeout(400);
  }
  await settle();
  const mine = calls.filter(c => c.id === fdId);
  expect(mine.some(c => c.type === 'share_open'), '/fd link: share_open event sent');
  expect(mine.some(c => c.api === 'track' && c.src === 'share'), '/fd link: visit tracked with src=share');
  expect(['fd_open', 'start', 'win'].every(t => mine.some(c => c.type === t && c.src === 'share')), `Four Downs: fd_open, start and win sent with this visitor's id and src=share (${PUZZLES[idx].title})`);
  expect(!mine.some(c => c.type === 'loss'), 'Four Downs: no loss event on a solved board');
  await ctx.close();
}

// 3. Control: a direct visit must not count as a share.
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(`${BASE}/`); await settle();
  const id = await idOf(page);
  const mine = calls.filter(c => c.id === id);
  expect(!mine.some(c => c.type === 'share_open') && mine.some(c => c.api === 'track' && c.src === 'direct'), 'direct visit: tracked as "direct", no share_open');
  await ctx.close();
}
await browser.close();

// ---- run the real daily readout over these visits ----
const et = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
const todayK = et(new Date()), yestK = et(new Date(Date.now() - 864e5));
for (const k of [...db.keys()]) if (k.includes(todayK)) { db.set(k.replace(todayK, yestK), db.get(k)); db.delete(k); }
const firsts = db.get('visitors:first'); if (firsts) for (const [k, v] of firsts) if (v === todayK) firsts.set(k, yestK);
let out;
await handlers['daily-stats']({ method: 'GET', query: {}, headers: {} }, {
  statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; },
  json(o) { out = o; return this; }, send(s) { out = s; return this; },
});
const html = emails.length ? emails[emails.length - 1].html : '';
const row = label => { const m = html.match(new RegExp(label + '</td>\\s*<td[^>]*>([^<]*)<')); return m ? m[1].trim() : null; };
const w = (out && out.week) || {};
expect(w.fromShareNew === 2, `readout: "New players from shares" = ${w.fromShareNew} (want 2) [email row: ${row('New players from shares')}]`);
expect(row('Visits from shared links') === '2', `readout: "Visits from shared links" = ${row('Visits from shared links')} (want 2)`);
expect(w.games && w.games.fd.finished === 1 && w.games.fd.won === 1, `readout: Four Downs finished ${w.games && w.games.fd.finished}, won ${w.games && w.games.fd.won} (want 1 and 1)`);
expect(w.fromShareFin === 1, `readout: share arrivals who finished a game = ${w.fromShareFin} (want 1)`);

server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter(r => !r.ok).length;
console.log(failed ? `\n${failed} check(s) FAILED` : `\nALL ${results.length} CHECKS PASS`);
process.exit(failed ? 1 : 0);
