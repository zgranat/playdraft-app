// End-to-end check of the finished Handoff card (src/RouteCard.js): the route,
// score and address fit one phone screen, and SHARE sends the same
// card as a picture. Same setup as friend-links.mjs.
//
// Usage (after `npx react-scripts build && node scripts/team-pages.mjs`):
//   node scripts/e2e/route-card.mjs [--shots <dir>]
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
  const page = vercel.rewrites.filter(r => r.destination.startsWith('/team/')).map(r => u.pathname.match(new RegExp('^' + r.source.replace(/:(\w+)(\([^)]*\))?/g, (_, k, p) => `(?<${k}>${p ? p.slice(1, -1) : '[^/]+'})`) + '$'))).find(Boolean);
  const ho = u.pathname.match(/^\/ho\/(\d{1,4})$/); if (ho) u.pathname = `/daily-handoff/${ho[1]}.html`; // vercel.json
  if (page) u.pathname = `/team/${page.groups.id}.html`; // /t/<team> and /f/<team>/<score>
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
const shot = async (page, name, locator) => {
  if (!shotDir) return;
  if (locator) await locator.screenshot({ path: path.join(shotDir, `${name}.png`) });
  else await page.screenshot({ path: path.join(shotDir, `${name}.png`), fullPage: false });
};
const evs = id => calls.filter(c => c.id === id && c.type).map(c => c.type);

const etNow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
// ---- the team puzzles ----
const read = f => JSON.parse(fs.readFileSync(path.join(root, 'public/handoff', f), 'utf8'));
const bonus = read('bonus.json');
const teams = Object.entries(bonus).filter(([, p]) => p.team);
const names = id => { const m = new Map(read(bonus[id].pool ? `pools/${bonus[id].pool}.json` : 'players.json').players.map(p => [p.id, p.n])); return bonus[id].route.map(x => m.get(x)); };
expect(teams.length >= 14 && teams.every(([id, p]) => p.from === names(id)[0] && p.to === names(id).at(-1)), `${teams.length} team puzzles, each with its first and last player's names`);

const guess = async (page, name) => {
  const input = page.getByLabel('Name the next player');
  await input.fill(name);
  await page.getByRole('option').filter({ hasText: name }).first().click({ timeout: 5000 });
  await page.waitForTimeout(350);
};
// misses: wrong guesses first (the end player never played with the first one).
async function play(page, id, { misses = 0 } = {}) {
  const r = names(id);
  for (let i = 0; i < misses; i++) await guess(page, r.at(-1));
  if (misses < 4) for (const n of r.slice(1, -1)) await guess(page, n);
  await settle();
}

const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const body2 = page => page.locator('#root').innerText();
const saveBtn = page => page.getByRole('button', { name: 'SHARE', exact: true });
const routeBtn = page => page.getByRole('button', { name: 'Send a picture of your route' });
const cardText = async page => (await page.locator('[data-route-card]').innerText()).replace(/\s+/g, ' ');
// Where the card ends, against the part of the screen the browser leaves visible.
const fits = page => page.evaluate(() => { const r = document.querySelector('[data-route-card]').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), screen: innerHeight, scroll: scrollY }; });
// The address is never cut off with dots, and no message covers the card.
const whole = page => page.evaluate(() => { const a = [...document.querySelectorAll('[data-route-card] span')].find(e => e.textContent.startsWith('playdraft.app')); return a.scrollWidth <= a.clientWidth + 1 && ![...document.querySelectorAll('[role=status]')].some(e => /Complete!/.test(e.textContent)); });
const withFiles = () => { navigator.canShare = d => !!d.files; navigator.share = async d => { if (window.__cancel) throw new DOMException('cancelled', 'AbortError'); if (d.files) { const b = new Uint8Array(await d.files[0].arrayBuffer()); let s = ''; b.forEach(x => { s += String.fromCharCode(x); }); window.__pic = { name: d.files[0].name, type: d.files[0].type, b64: btoa(s), text: d.text || '' }; } }; };
const keep = (name, b64) => { if (shotDir) fs.writeFileSync(path.join(shotDir, `${name}.png`), Buffer.from(b64, 'base64')); };

// Phone screens with the browser's own bars taken off.
const SCREENS = { 'small Android': [360, 620], 'iPhone SE': [375, 553], 'iPhone 15': [390, 664], 'Pixel 8': [412, 760] };
for (const [phone, [width, height]] of Object.entries(SCREENS)) for (const id2 of ['commanders', 'buccaneers', 'bears', 'daily']) {
  const ctx = await visitor(); const page = await ctx.newPage(); await page.setViewportSize({ width, height });
  await page.addInitScript(withFiles);
  const pz = read('puzzles.json')[etNow];
  await page.goto(id2 === 'daily' ? `${BASE}/#/handoff` : `${BASE}/t/${id2}`); await settle();
  if (id2 === 'daily') { await guess(page, read('players.json').players.find(p => p.id === pz.route[1]).n); await settle(); } else await play(page, id2, { misses: id2 === 'buccaneers' ? 1 : 0 });
  const f = await fits(page);
  expect(f.scroll === 0 && f.top >= 99 && f.bottom <= f.screen, `${phone}, ${id2}: card fits one screen (${f.top}-${f.bottom} of ${f.screen})`);
  expect(await noOverflow(page), `${phone}, ${id2}: nothing runs off the side`);
  const one = await saveBtn(page).boundingBox();
  const icon = await routeBtn(page).boundingBox();
  expect(one.width > width * .75 && await page.getByRole('button', { name: /share|threads|reddit|challenge/i }).count() === 1 && icon.width >= 40 && icon.height >= 44, `${phone}, ${id2}: one wide share button, and a small icon on the card`);
  await shot(page, `${phone.replace(/ /g, '-')}-${id2}`.toLowerCase());
  const t = await cardText(page);
  expect(/PLAYDRAFT/.test(t) && /HANDOFF/.test(t) && /TOUCHDOWN/.test(t) && t.includes(id2 === 'daily' ? 'playdraft.app/handoff' : `playdraft.app/${id2}`) && await whole(page), `${phone}, ${id2}: ${t.slice(0, 90)}`);
  expect(/★ PERFECT/.test(t) === (id2 !== 'buccaneers'), `${phone}, ${id2}: ${id2 === 'buccaneers' ? 'one over, no badge' : 'gold PERFECT badge'}`);
  await ctx.close();
}

// The icon: the share sheet with a picture; a cancelled sheet isn't counted.
{
  const ctx = await visitor(); const page = await ctx.newPage(); await page.addInitScript(withFiles);
  await page.goto(`${BASE}/t/commanders`); await settle(); const id = await idOf(page);
  await play(page, 'commanders'); await page.waitForTimeout(6000);
  await page.evaluate(() => { window.__cancel = true; }); await routeBtn(page).click(); await page.waitForTimeout(400);
  expect(!evs(id).includes('route_save'), 'Cancelled sheet: not counted as sent');
  await page.evaluate(() => { window.__cancel = false; }); await routeBtn(page).click(); await page.waitForTimeout(600);
  const p = await page.evaluate(() => window.__pic);
  expect(p && p.type === 'image/png' && p.name === 'handoff-commanders.png', `Picture goes to the share sheet (${p && p.name})`);
  expect(evs(id).filter(x => x === 'route_save').length === 1 && !evs(id).includes('bonus_share') && p.text === '', 'Only the picture, counted once as sent and not as a share');
  keep('picture-commanders', p.b64);
  const same = await page.evaluate(async b64 => { const i = new Image(); i.src = `data:image/png;base64,${b64}`; await i.decode(); const r = document.querySelector('[data-route-card]').getBoundingClientRect(); return [i.width / 3, i.height / 3, r.width, r.height]; }, p.b64);
  expect(Math.abs(same[1] - 44 - same[3]) <= 3, `Picture is the card plus 22px of space on every side (${same.map(Math.round)})`);
  // Run it back: only replay_share.
  await page.getByRole('button', { name: 'RUN IT BACK' }).click(); await settle(); await play(page, 'commanders', { misses: 2 }); await page.waitForTimeout(3000);
  expect(/Run it back/.test(await cardText(page)) && !/perfect/i.test(await cardText(page)), 'Replay: marked on the card, never called perfect');
  await routeBtn(page).click(); await page.waitForTimeout(600);
  expect(evs(id).filter(x => x === 'route_save').length === 1 && !evs(id).includes('replay_share'), 'Replay: picture sent, not counted again');
  keep('picture-replay', await page.evaluate(() => window.__pic.b64));
  await ctx.close();
}
// Browsers inside other apps: no share sheet for files, so press and hold.
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(`${BASE}/t/commanders`); await settle(); const id = await idOf(page);
  await play(page, 'commanders'); await routeBtn(page).click();
  await page.getByText('Press and hold the picture to share it').waitFor({ timeout: 9000 });
  expect(evs(id).includes('route_save'), 'No share sheet: the picture opens to press and hold');
  await page.waitForTimeout(300); await shot(page, 'press-and-hold');
  await page.getByRole('button', { name: 'CLOSE' }).click();
  await ctx.close();
}
// Desktop copies it.
{
  const ctx = await visitor({ desktop: true }); const page = await ctx.newPage();
  await page.goto(`${BASE}/t/commanders`); await settle(); await play(page, 'commanders');
  await page.waitForTimeout(3000); await routeBtn(page).click(); await page.waitForTimeout(600);
  expect((await page.evaluate(async () => [...(await navigator.clipboard.read())[0].types])).includes('image/png'), 'Desktop: copies the picture');
  await shot(page, 'desktop'); await ctx.close();
}
// Losses: with part of a route, and with none (nothing to save).
{
  const ctx = await visitor(); const page = await ctx.newPage(); await page.addInitScript(withFiles);
  await page.goto(`${BASE}/t/commanders`); await settle();
  const r = names('commanders'); await guess(page, r[1]); for (let i = 0; i < 4; i++) await guess(page, r[0] === r.at(-1) ? r[2] : r.at(-1));
  await settle();
  expect(/TURNOVER ON DOWNS/.test(await cardText(page)) && await saveBtn(page).isVisible(), 'Loss with a route: can be saved');
  await page.waitForTimeout(3000); await routeBtn(page).click(); await page.waitForTimeout(500); await shot(page, 'loss'); keep('picture-loss', await page.evaluate(() => window.__pic.b64));
  await page.goto(`${BASE}/t/eagles`); await settle(); await play(page, 'eagles', { misses: 4 });
  expect(await saveBtn(page).isVisible() && /Here's a way through/.test(await body2(page)), 'Loss with no route: still one share button, and the answer');
  await ctx.close();
}
// Long routes, set straight into the saved board: a walk through real teammates.
for (const n of [8, 12]) for (const dark of [false, true]) {
  const pool = read('pools/commanders.json').players, pz = bonus.commanders, by = new Map(pool.map(p => [p.id, p]));
  const mates = (a, b) => a.s.some(s => b.s.includes(s)), end = by.get(pz.b);
  const walk = (path2) => {
    const last = by.get(path2.at(-1));
    if (path2.length === n - 1) return mates(last, end) ? path2 : null;
    const later = pool.filter(p => !path2.includes(p.id) && p.id !== pz.b && mates(last, p) && Math.max(...p.s.map(s => (+s.slice(-2) + 40) % 100)) >= Math.max(...last.s.map(s => (+s.slice(-2) + 40) % 100))).sort((a, b) => Math.max(...a.s.map(s => (+s.slice(-2) + 40) % 100)) - Math.max(...b.s.map(s => (+s.slice(-2) + 40) % 100)));
    for (const p of later.filter((_, i) => i % Math.max(1, Math.floor(later.length / 6)) === 0)) { const w = walk([...path2, p.id]); if (w) return w; }
    return null;
  };
  const route = walk([pz.a]);
  if (!route) { expect(false, `${n}-player route found`); continue; }
  const ctx = await visitor(); const page = await ctx.newPage(); await page.setViewportSize({ width: 390, height: 664 }); await page.addInitScript(withFiles);
  await page.goto(`${BASE}/t/commanders`); await settle();
  await page.evaluate(([a, b, chain, dark2]) => { localStorage.setItem('pd_handoff_bonus_v1', JSON.stringify({ day: 'bonus-commanders', pid: `${a}|${b}|d4`, chain, plays: [...chain.flatMap((_, i) => (i % 3 ? ['T'] : ['F', 'T'])), 'D'], tips: 2, done: 'won', rookie: true, stats: {} })); window.__dark = dark2; }, [pz.a, pz.b, route.slice(1), dark]);
  await page.reload(); await settle();
  if (dark) { await page.getByRole('button', { name: 'Dark mode' }).click(); await settle(); }
  const f = await fits(page);
  expect(f.bottom <= f.screen && await noOverflow(page), `${n}-player route${dark ? ', dark' : ''}: fits (${f.bottom} of ${f.screen})`);
  await shot(page, `long-${n}${dark ? '-dark' : ''}`);
  await page.waitForTimeout(4000); await routeBtn(page).click(); await page.waitForTimeout(600);
  keep(`picture-long-${n}${dark ? '-dark' : ''}`, await page.evaluate(() => window.__pic.b64));
  await ctx.close();
}
// Whoever types the address on the card: same puzzle, same preview, own source.
for (const [url, src, at, want] of [['/commanders', 'screenshot/commanders', '/commanders', /ALL COMMANDERS/], ['/handoff', 'screenshot/daily', '/', /(DAILY|JOURNEYMAN SUNDAY) · #/], ['/texans', 'screenshot/texans', null, /(DAILY|JOURNEYMAN SUNDAY) · #/]]) {
  const ctx = await visitor(); const page = await ctx.newPage(); await page.goto(BASE + url); await settle(); await settle();
  const id = await idOf(page), got = await page.evaluate(() => localStorage.getItem('pd_src')), p = new URL(page.url()).pathname;
  expect(got === src && want.test(await body2(page)) && (!at || p === at) && evs(id).includes('route_open') && !evs(id).includes('share_open'), `${url}: ${got}, address ${p}, route_open sent, not a share`);
  await page.reload(); await settle(); expect(want.test(await body2(page)), `${url}: same after a refresh`);
  await ctx.close();
}
const titles = await Promise.all(['/commanders', '/t/commanders'].map(async u => ((await (await realFetch(BASE + u)).text()).match(/property="og:(title|image)" content="[^"]*"/g) || []).join()));
expect(titles[0] && titles[0] === titles[1] && /Theismann/.test(titles[0]), '/commanders has the same link preview as /t/commanders');
{
  // The daily: the text's link, and that link's preview.
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.addInitScript(() => { navigator.canShare = () => true; navigator.share = async d => { window.__d = { ...d, n: Object.keys(d).join() }; }; });
  const days = read('puzzles.json'), pz = days[etNow], n = Object.keys(days).sort().indexOf(etNow) + 1, by = new Map(read('players.json').players.map(p => [p.id, p.n]));
  await page.goto(`${BASE}/#/handoff`); await settle(); const id = await idOf(page);
  await guess(page, by.get(pz.route[1])); await settle(); await saveBtn(page).click(); await page.waitForTimeout(500);
  const d = await page.evaluate(() => window.__d), [a, b] = [by.get(pz.a), by.get(pz.b)];
  expect(d.n === 'text' && d.text === `Handoff #${n} 🟩🏈\n${a} to ${b}: touchdown on 1st down. Perfect score.\nYour turn: https://playdraft.app/ho/${n}` && evs(id).includes('handoff_share'), `Daily SHARE: ${JSON.stringify(d.text)}`);
  const html = await (await realFetch(`${BASE}/ho/${n}`)).text();
  expect(html.includes(`og:title" content="Can you get from ${a} to ${b}?"`) && html.includes(`/handoff/og/daily/${etNow}.jpg`), "Daily link's preview: that day's pair and picture");
  await ctx.close();
}
await browser.close();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter(r => !r.ok).length;
console.log(failed ? `\n${failed} check(s) FAILED` : `\nALL ${results.length} CHECKS PASS`);
process.exit(failed ? 1 : 0);
