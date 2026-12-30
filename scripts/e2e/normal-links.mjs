// Every kind of PlayDraft link already out in the world, opened by a brand-new
// visitor: does it open the right screen, credit the right source, survive a
// refresh, and work with the back button? Run it whenever routing changes
// (vercel.json redirects/rewrites, or the address handling in src/App.js).
//
// Same setup as friend-links.mjs. Usage (after `npm run build`):
//   node scripts/e2e/normal-links.mjs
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
const shot = async (page, name, locator) => {
  if (!shotDir) return;
  if (locator) await locator.screenshot({ path: path.join(shotDir, `${name}.png`) });
  else await page.screenshot({ path: path.join(shotDir, `${name}.png`), fullPage: false });
};
const evs = id => calls.filter(c => c.id === id && c.type).map(c => c.type);

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const bonus = JSON.parse(fs.readFileSync(path.join(root, 'public/handoff/bonus.json'), 'utf8'));
const teamIds = Object.keys(bonus).filter(k => bonus[k].team);
const gameId = Object.keys(bonus).find(k => !bonus[k].team);
const text = page => page.locator('#root').innerText();
// Words only that screen's body has (the menu bar names every game).
const HOME = /THREE DAILY GAMES/, SS = /CALL \d OF 6/, DAILY = /DAILY · #\d+|JOURNEYMAN SUNDAY · #\d+/;

// [link, what must show, first-touch source, address path afterwards]
const cases = [
  ['/', HOME, 'direct', '/'],
  ['/#/handoff', DAILY, 'direct', '/'],
  ['/#/four-downs', /SUBMIT/, 'direct', '/'],
  ['/#/start-sit', SS, 'direct', '/'],
  ['/ho', DAILY, 'share', '/'],
  ['/ho/21', DAILY, 'share', '/'],
  ['/fd', /SUBMIT/, 'share', '/'],
  ['/day', HOME, 'share', '/'],
  ['/cal', HOME, 'calendar', '/'],
  ['/th/ho', DAILY, 'threads/linktext-ho', '/'],
  ['/th/fd', /SUBMIT/, 'threads/linktext-fd', '/'],
  ['/live', SS, 'direct', '/'],
  [`/g/${gameId}`, /GAME-DAY BONUS/, `gameday/${gameId.toLowerCase()}`, '/'],
  // Addresses people copied from the browser before /t/ links kept their own.
  ['/?utm_source=reddit&utm_content=team-broncos#/handoff?g=broncos', /ALL BRONCOS/, 'reddit/team-broncos', '/'],
  // An ad or tagged team link keeps its own tag.
  ['/t/broncos?utm_source=x&utm_content=test', /ALL BRONCOS/, 'x/test', '/t/broncos'],
  // The SHARE button's link on a team board: a share, not the Reddit post.
  ['/t/commanders?via=share', /ALL COMMANDERS/, 'share/team-commanders', '/t/commanders'],
  ...teamIds.map(id => [`/t/${id}`, new RegExp(`ALL ${bonus[id].team}`, 'i'), `reddit/team-${id}`, `/t/${id}`]),
];
const run = async ([url, want, src, at]) => {
  const ctx = await visitor(); const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e)));
  await page.goto(BASE + url); await settle();
  const id = await idOf(page);
  const got = await page.evaluate(() => localStorage.getItem('pd_src'));
  const seen = want.test(await text(page));
  const visit = calls.find(c => c.api === 'track' && c.id === id);
  const p = new URL(page.url()).pathname;
  await page.reload(); await settle();
  const again = want.test(await text(page));
  const ok = seen && again && got === src && visit && visit.src === src && p === at && !errs.length;
  expect(ok, `${url}  ->  source ${got}, address ${p}, opens ${seen}, after refresh ${again}${errs.length ? `, errors ${errs}` : ''}`);
  await ctx.close();
};
for (let i = 0; i < cases.length; i += 4) await Promise.all(cases.slice(i, i + 4).map(run));

// Vault links (/t/<number>) still go to the vault page, not a team page.
expect((await (await realFetch(`${BASE}/t/12`)).text()) === fs.readFileSync(path.join(root, 'build/v.html'), 'utf8'), '/t/12: vault page');

// Back button and refresh after moving around from a team link.
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(`${BASE}/`); await settle();
  await page.goto(`${BASE}/t/commanders`); await settle();
  await page.evaluate(() => { window.location.hash = '#/handoff'; }); await settle(); // what today's Handoff on a team result does
  expect(DAILY.test(await text(page)) && new URL(page.url()).pathname === '/', "Team puzzle -> today's Handoff: daily opens at the normal address");
  await page.reload(); await settle();
  expect(DAILY.test(await text(page)), 'Refresh there: still the daily');
  await page.goBack(); await settle();
  expect(/ALL COMMANDERS/.test(await text(page)) && new URL(page.url()).pathname === '/t/commanders', 'Back button: returns to the Commanders puzzle');
  await page.goBack(); await settle();
  expect(new URL(page.url()).pathname === '/' && !/ALL COMMANDERS/.test(await text(page)), 'Back again: home page');
  await page.goForward(); await settle();
  expect(/ALL COMMANDERS/.test(await text(page)), 'Forward: Commanders puzzle again');
  for (const [tab, want] of [['FOUR DOWNS', /SUBMIT/], ['HOME', HOME], ['HANDOFF', DAILY]]) {
    await page.getByRole('button', { name: tab, exact: true }).first().click(); await page.waitForTimeout(600);
    const close = page.getByRole('button', { name: /GOT IT|LET'S|CLOSE/i }).first();
    if (tab === 'FOUR DOWNS' && await close.isVisible().catch(() => false)) await close.click();
    await page.reload(); await settle();
    expect(want.test(await text(page)) && new URL(page.url()).pathname === '/', `Team puzzle -> ${tab} tab -> refresh: stays on ${tab}`);
  }
  await ctx.close();
}
await browser.close();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter(r => !r.ok).length;
console.log(failed ? `\n${failed} check(s) FAILED` : `\nALL ${results.length} CHECKS PASS`);
process.exit(failed ? 1 : 0);
