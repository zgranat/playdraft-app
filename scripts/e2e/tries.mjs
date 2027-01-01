// Who tried, their guesses, and who got stuck (src/tries.js, api/event.js, lib/metrics.js
// tryRows): plays each game as different kinds of visitor and checks the counts,
// the stats page and the stats email. Also checks the older counts still fire.
//
// Same setup as friend-links.mjs. Usage (after `npm run build`):
//   node scripts/e2e/tries.mjs [--shots <dir>]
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
  if (c === 'scan') { const re = new RegExp('^' + a[2].replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'); return ['0', [...db.keys()].filter(k => re.test(k))]; }
  if (c === 'exists') return db.has(a[0]) ? 1 : 0;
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
  if (/playdraft\.app|localhost/.test(u)) { // data files read by the link previews
    const f = path.join(root, 'public', new URL(u).pathname);
    return fs.existsSync(f) ? new Response(fs.readFileSync(f)) : new Response('', { status: 404 });
  }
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
    const m = u.pathname.match(new RegExp('^' + r.source.replace(/:(\w+)(\([^)]*\))?/g, (_, k, p) => `(?<${k}>${p ? p.slice(1, -1) : '[^/]+'})`) + '$'));
    if (m) { res.writeHead(307, { Location: r.destination.replace(/:(\w+)/g, (_, k) => m.groups[k]) }); return res.end(); }
  }
  const page = vercel.rewrites.filter(r => /^\/(team\/|v\.html)/.test(r.destination)).map(r => u.pathname.match(new RegExp('^' + r.source.replace(/:(\w+)(\([^)]*\))?/g, (_, k, p) => `(?<${k}>${p ? p.slice(1, -1) : '[^/]+'})`) + '$'))).find(Boolean);
  if (page) u.pathname = page.groups.id ? `/team/${page.groups.id}.html` : '/v.html'; // team pages; /t/<number> and /v/<number> are the vault
  const api = u.pathname.match(/^\/api\/([\w-]+)$/) || null;
  if (api && handlers[api[1]]) {
    let body = '';
    for await (const ch of req) body += ch;
    const query = Object.fromEntries(u.searchParams);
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
  if (u.pathname.startsWith('/_vercel/')) { res.writeHead(404); return res.end(); } // analytics script, Vercel only
  let f = path.join(root, 'build', decodeURIComponent(u.pathname));
  if (!f.startsWith(path.join(root, 'build')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, 'build', 'index.html');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(0, r));
PORT = server.address().port;
const BASE = `http://localhost:${PORT}`;

// ---- play as brand-new visitors ----
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const browser = await chromium.launch();
const visitor = async ({ desktop = false } = {}) => {
  const ctx = await browser.newContext(desktop ? { viewport: { width: 1200, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'], userAgent: UA.replace(/Linux; Android[^)]*/, 'Macintosh').replace('Mobile ', '') }
    : { userAgent: UA, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  // Real phones don't set navigator.webdriver; the app skips events when it's true.
  await ctx.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    try { localStorage.setItem('pd_onboarding_seen', '1'); } catch {}
    // The phone's share sheet: records the text, or is cancelled when window.__cancel is set.
    window.__shared = [];
    navigator.share = async d => { if (window.__cancel) throw new DOMException('cancelled', 'AbortError'); window.__shared.push(d.text); };
  });
  return ctx;
};
const settle = () => new Promise(r => setTimeout(r, 900));
const idOf = async page => page.evaluate(() => localStorage.getItem('pd_anon_id'));
const results = [];
const expect = (ok, what) => { results.push({ ok, what }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); };

const shotDir = (() => { const i = process.argv.indexOf('--shots'); return i > 0 ? process.argv[i + 1] : null; })();
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const J = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const bonus = J('public/handoff/bonus.json'), pz = J('public/handoff/puzzles.json')[today];
const pool = J('public/handoff/players.json').players, colts = J('public/handoff/pools/colts.json').players;
const name = (list, id) => list.find(p => p.id === id).n;

const tried = id => calls.filter(c => c.id === id && /^try_/.test(c.type || '')).map(c => c.type.slice(4));
const old = id => calls.filter(c => c.id === id && c.type && !/^try_/.test(c.type)).map(c => c.type);
const same = (id, want, what) => { const got = tried(id); expect(got.length === want.length && want.every(x => got.includes(x)), `${what}: ${got.join(' ') || 'nothing'}`); };
const steps = (b, ...s) => s.map(x => `${b}_${x}`);
const open = async (url, { fake = false } = {}) => {
  const ctx = await visitor(); const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e))); page.errs = errs;
  if (fake) await page.clock.install();
  await page.goto(BASE + url);
  if (fake) await page.clock.runFor(1500);
  await settle();
  return page;
};
const type = async (page, n) => { await page.getByLabel('Name the next player').fill(n); await page.getByRole('option').filter({ hasText: n }).first().click(); await page.waitForTimeout(250); };
const close = async page => { expect(!page.errs.length, `  no page errors${page.errs.length ? `: ${page.errs}` : ''}`); await page.context().close(); };

// 1. Opens the daily Handoff and leaves right away.
let page = await open('/ho'), id = await idOf(page);
same(id, steps('ho_type', 'open'), 'Daily, left right away');
expect(id && old(id).includes('handoff_open'), '  older count handoff_open still fires');
await close(page);

// 2. Stares at it for 20 seconds, enters nothing, refreshes.
page = await open('/ho', { fake: true }); id = await idOf(page);
await page.clock.runFor(10000); await settle();
same(id, steps('ho_type', 'open'), 'Daily, 10 seconds in');
await page.clock.runFor(8000); await settle();
same(id, steps('ho_type', 'open', 'look'), 'Daily, stuck without touching anything');
await page.getByRole('button', { name: 'RULES', exact: true }).click(); await settle();
same(id, steps('ho_type', 'open', 'look', 'on', 'wake'), 'Daily, then opened the rules');
await close(page);

// 2b. Only looks, then leaves.
page = await open('/ho', { fake: true }); id = await idOf(page);
await page.clock.runFor(18000); await settle();
same(id, steps('ho_type', 'open', 'look'), 'Daily, only looked');
await close(page);

// 3. Types but never picks a name, then switches to pick from four and quits.
page = await open('/ho'); id = await idOf(page);
await page.getByLabel('Name the next player').fill('zz'); await settle();
same(id, steps('ho_type', 'open', 'on'), 'Daily, typed without submitting');
await page.getByRole('radio').nth(1).click(); await settle();
same(id, steps('ho_type', 'open', 'on', 'sw', 'sw0'), 'Daily, changed to pick from four before guessing');
await page.reload(); await settle();
const real = await page.evaluate(() => [...document.querySelectorAll('button[aria-label]')].map(b => b.getAttribute('aria-label')));
await page.getByRole('button', { name: real.find(n => pool.some(p => p.n === n)), exact: true }).first().click(); await settle();
expect(tried(id).includes('ho_type_swg') && tried(id).includes('ho_type_g1') && !tried(id).some(t => t.startsWith('ho_pick')), 'After a refresh and a pick, still counted as opened on the blank box');
await close(page);

// 4. Solves the daily by typing. The older counts all still fire.
page = await open('/ho'); id = await idOf(page);
// Touch the board, then think for 3 seconds, so the clock has something to count.
await page.locator('input').first().click(); await page.waitForTimeout(3300);
for (const p of pz.route.slice(1, -1)) await type(page, name(pool, p));
await settle();
same(id, steps('ho_type', 'open', 'on', 'g1', 'w1'), 'Daily, solved on the first guess');
expect(['handoff_open', 'handoff_start', 'handoff_win'].every(t => old(id).includes(t)), '  older counts: opened, started, won');
const before = calls.length; await page.reload(); await settle();
expect(!calls.slice(before).some(c => /^try_/.test(c.type || '')), 'Reopening the finished board counts nothing new');
// A team board next opens fresh, and its replay counts nothing.
await page.goto(`${BASE}/t/colts`); await settle();
for (const p of bonus.colts.route.slice(1, -1)) await type(page, name(colts, p));
await settle();
const plays = bonus.colts.route.length - 2;
expect(tried(id).includes(`tm_type_g${plays}`) && tried(id).includes(`tm_type_w${plays}`) && !tried(id).includes(`tm_type_g${plays + 1}`), `Colts board, solved on guess ${plays}`);
expect(['bonus_open', 'bonus_start', 'bonus_win'].every(t => old(id).includes(t)), '  older counts: opened, started, won');
const n0 = tried(id).length;
await page.getByText('Run it back').click(); await settle();
await type(page, name(colts, bonus.colts.route[1])); await settle();
expect(tried(id).length === n0, 'Run it back counts nothing new');
await close(page);

// 4b. A team board: one link, Start over mid-game, then solves it. The guess before
// the Start over still counts, and so does the Start over.
page = await open('/t/colts'); id = await idOf(page);
await type(page, name(colts, bonus.colts.route[1])); await settle();
await page.getByText('↺ Start over').click(); await page.getByText('Clear the board?').click(); await settle();
for (const p of bonus.colts.route.slice(1, -1)) await type(page, name(colts, p));
await settle();
expect(tried(id).includes('tm_type_so') && tried(id).includes(`tm_type_w${plays + 1}`) && !tried(id).includes(`tm_type_w${plays}`), `Start over mid-game: counted, and the win is on guess ${plays + 1}: ${tried(id).join(',')}`);
await close(page);

// 5. Uses pick from four as the saved mode, and loses.
{
  const ctx = await visitor(); page = await ctx.newPage(); page.errs = []; page.on('pageerror', e => page.errs.push(String(e)));
  await ctx.addInitScript(k => localStorage.setItem(k, 'rookie'), (fs.readFileSync(path.join(root, 'src/Handoff.js'), 'utf8').match(/MODE_KEY = "([^"]+)"/) || [])[1]);
  await page.goto(`${BASE}/ho`); await settle(); id = await idOf(page);
  same(id, steps('ho_pick', 'open'), 'Daily, opened on pick from four');
  await close(page);
}

// 6. Four Downs: a tile tap, then four wrong guesses.
page = await open('/fd'); id = await idOf(page);
same(id, steps('fd', 'open'), 'Four Downs, left right away');
expect(['fd_open', 'start'].every(t => old(id).includes(t)), '  older counts: opened, started');
const tiles = () => page.evaluate(() => [...document.querySelectorAll('div')].filter(d => /repeat\(4/.test(d.style.gridTemplateColumns)).flatMap(g => [...g.children].map((_, i) => i)));
const grid = page.locator('div[style*="repeat(4"]').first().locator('> *');
await grid.nth(0).click(); await settle();
same(id, steps('fd', 'open', 'on'), 'Four Downs, tapped a player and left');
for (const i of [1, 2, 3]) await grid.nth(i).click();
await page.getByRole('button', { name: 'SUBMIT' }).click(); await settle();
same(id, steps('fd', 'open', 'on', 'g1'), 'Four Downs, one guess and left');
for (let last = 4; last < 9 && !old(id).includes('loss') && (await tiles()).length > 9; last++) {
  await page.getByRole('button', { name: 'CLEAR' }).click();
  for (const i of [0, 1, 2, last]) await grid.nth(i).click();
  await page.getByRole('button', { name: 'SUBMIT' }).click(); await page.waitForTimeout(700);
}
await settle();
expect(tried(id).includes('fd_l4') && tried(id).includes('fd_g4') && !tried(id).includes('fd_g5') && old(id).includes('loss'), `Four Downs, lost: ${tried(id).join(' ')}`);
await close(page);

// 7. Start/Sit: one pick is a move, even though the old count waits for the lineup.
page = await open('/#/start-sit'); id = await idOf(page);
same(id, steps('ss', 'open'), 'Start/Sit, left right away');
const card = () => page.getByRole('button', { name: /^Start / }).first();
await card().click(); await settle();
same(id, steps('ss', 'open', 'on', 'g1'), 'Start/Sit, one pick and left');
expect(!old(id).includes('lineup_start'), '  older count still waits for the locked lineup');
for (let i = 0; i < 5; i++) { await card().click(); await page.waitForTimeout(500); }
await page.getByRole('button', { name: /LOCK LINEUP/ }).click(); await page.waitForTimeout(6500);
expect(old(id).some(t => /^lineup_(win|loss|push)$/.test(t)) && tried(id).includes(old(id).includes('lineup_win') ? 'ss_w6' : 'ss_l6') && !tried(id).includes('ss_g7'), `Start/Sit, finished: ${tried(id).join(' ')}`);
await close(page);

// The server adds them up once per person per day, and the feed carries them.
{
  const hashNow = Object.fromEntries(db.get(`try:${today}`));
  for (const [f, v] of Object.entries(hashNow)) if (Number(v) !== db.get(`evt:try_${f}:${today}`).size) expect(false, `try:${f} is ${v}, people ${db.get(`evt:try_${f}:${today}`).size}`);
  expect(!Object.keys(hashNow).some(f => !/^(fd|ss|ho_type|ho_pick|tm_type|tm_pick)_/.test(f)), 'Server totals match the people behind them');
  expect([...db.keys()].filter(k => /^evt:try_/.test(k)).every(k => !db.get(k).has('unknown')), 'Every count has a player ID');
  const { tryRows } = await import(pathToFileURL(path.join(tmp, 'lib', 'metrics.mjs')).href);
  const r = tryRows([hashNow]);
  const d = r.games[0]; // six daily visitors; the one who switched picks at random, so may or may not solve it
  expect(d.opened === 6 && d.tried === 3 && d.looked === 1 && d.guessed === 2 && d.solved >= 1 && d.byGuess[0].quit === 1, `Handoff daily row: ${JSON.stringify({ ...d, byGuess: d.byGuess.slice(0, 2) })}`);
  expect(r.sw.all === 1 && r.sw.before === 1 && r.sw.guessed === 1, `Switched: ${JSON.stringify(r.sw)}`);
  expect([...r.games, ...r.modes].every(x => { const t = k => x.byGuess.reduce((a, b) => a + b[k], 0); return t('solved') === x.solved && t('lost') === x.lost && t('quit') === x.quit && x.solved + x.lost + x.quit === x.tried && x.byGuess.every(b => b.quit >= 0); }), 'Solved, lost and quit add up to everyone who tried');
  // Same counts as if they had happened yesterday, for the email.
  const y = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() - 864e5));
  db.set(`try:${y}`, new Map(db.get(`try:${today}`)));
  db.set(`visitors:${y}`, new Set(['someone'])); // the feed drops empty days at the start
}
const ask = async (q, headers = {}) => { let out; const shim = { setHeader() {}, status(c) { this.c = c; return this; }, json(o) { out = o; return this; }, send(o) { out = o; return this; } }; await handlers['daily-stats']({ method: 'GET', query: q, headers }, shim); return out; };
const { statsKey } = await import(pathToFileURL(path.join(tmp, 'lib', 'metrics.mjs')).href);
const feed = await ask({ feed: '1' }, { 'x-stats-key': statsKey() });
if (!feed || !feed.ok) console.log(feed);
expect(feed && feed.ok && feed.days.at(-1).tries && Number(feed.days.at(-1).tries.ho_type_w1) >= 1, 'Stats feed carries the new counts');
// Handoff solve times (src/tries.js clock, api/event.js saveTime, lib/times.js).
const timeLog = [...db.keys()].filter(k => k.startsWith('time:log:')).flatMap(k => db.get(k)).map(x => JSON.parse(x));
expect(timeLog.some(e => e.b === 'ho_type' && e.won && e.l.length >= 1 && e.s >= 2 && e.s <= e.w + 1), `Daily solve time recorded: ${JSON.stringify(timeLog.find(e => e.b === 'ho_type'))}`);
expect(timeLog.some(e => e.b === 'tm_type' && e.won && e.l.length === plays), `Team board: one time per link (${plays})`);
expect(!calls.some(c => c.type === 'time' && calls.filter(d => d.type === 'time' && d.id === c.id && d.board === c.board).length > 1), 'At most one time per player per board');
const tf = await ask({ feed: '1', times: '1' }, { 'x-stats-key': statsKey() });
expect(tf && tf.ok && tf.days.length && tf.days.at(-1).ho_type && tf.days.at(-1).ho_type.solve, 'Stats feed &times=1 summarizes them');
emails = []; await ask({}, { authorization: `Bearer ${process.env.CRON_SECRET || ''}` });
if (!emails.length) console.log('no email');
const mail = (emails[0] || {}).html || '';
expect(/Who tried, and who got stuck/.test(mail) && !/NaN|undefined/.test(mail), 'Stats email has the new table');
{
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 } }); page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e)));
  await ctx.addInitScript(k => localStorage.setItem('pd_stats_key', k), statsKey());
  await page.goto(`${BASE}/stats.html`); await page.waitForTimeout(2000);
  const t = await page.locator('#tryTable').innerText();
  expect(/Handoff daily\s+12\s/.test(t) && !errs.length, `Stats page table, two days added up: ${t.split('\n')[1]}${errs}`);
  if (shotDir) {
    await page.locator('#tryTable').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shotDir, 'stats-page.png') });
    await page.setContent(mail); await page.getByText('Who tried, and who got stuck').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shotDir, 'stats-email.png') });
  }
}
await browser.close();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter(r => !r.ok).length;
console.log(failed ? `\n${failed} check(s) FAILED` : `\nALL ${results.length} CHECKS PASS`);
process.exit(failed ? 1 : 0);
