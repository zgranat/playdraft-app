// End-to-end check of the result screens (PR: retention at the finish screen).
//
// Same setup as attribution.mjs: the production build behind a local server
// that mounts the REAL api/event.js, api/track.js and api/daily-stats.js, an
// in-memory Upstash and Resend, and a real Chromium playing as new visitors.
//
// For each game it finishes today's puzzle and checks the result screen:
//   - the Today checklist (all three games, ticked or not) and the Up next
//     button, which follows Handoff -> Start/Sit, Start/Sit -> Handoff, Four
//     Downs -> Handoff, and never leads with Four Downs while another is left;
//   - the reminder ask under Up next: shown after a win, one tap to set,
//     dismissible, never on a second result screen the same day, and the email
//     box lower on that screen stays hidden while it asks;
//   - the events behind the readout (go_<from>_<to>, rem_*, first game).
// Then it brings one visitor back the next day and runs the real daily
// readout, checking the new tables: game to game by pair, reminder signups by
// placement, and 3-day return by first game.
//
// Usage (after `npx react-scripts build`):
//   node scripts/e2e/finish-screen.mjs [--shots <dir>]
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
// An Android phone: the one-tap reminder then opens Google Calendar in a new tab
// (on iPhone/Mac it downloads /remind.ics instead).
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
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

const shotDir = (() => { const i = process.argv.indexOf('--shots'); return i > 0 ? process.argv[i + 1] : null; })();
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
const shot = async (page, name, locator) => {
  if (!shotDir) return;
  if (locator) await locator.screenshot({ path: path.join(shotDir, `${name}.png`) });
  else await page.screenshot({ path: path.join(shotDir, `${name}.png`), fullPage: false });
};
const evs = id => calls.filter(c => c.id === id && c.type).map(c => c.type);

// ---- today's answers, from the same data the page uses ----
const appSrc = fs.readFileSync(path.join(root, 'src/App.js'), 'utf8');
const a0 = appSrc.indexOf('const PUZZLES');
// eslint-disable-next-line no-eval
const PUZZLES = eval(appSrc.slice(appSrc.indexOf('[', a0), appSrc.indexOf('\n];', a0) + 2));
const today0 = new Date(); today0.setHours(0, 0, 0, 0);
const fdPuzzle = PUZZLES[Math.max(0, Math.round((today0 - new Date(2026, 6, 3)) / 864e5)) % PUZZLES.length];
const etNow = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const hoPuzzles = JSON.parse(fs.readFileSync(path.join(root, 'public/handoff/puzzles.json'), 'utf8'));
const hoKey = hoPuzzles[etNow] ? etNow : Object.keys(hoPuzzles).sort().filter(k => k <= etNow).pop();
const hoPlayers = new Map(JSON.parse(fs.readFileSync(path.join(root, 'public/handoff/players.json'), 'utf8')).players.map(p => [p.id, p]));
const hoRoute = hoPuzzles[hoKey].route.map(id => hoPlayers.get(id));

async function playFourDowns(page) {
  await page.goto(`${BASE}/#/four-downs`); await settle();
  for (const g of fdPuzzle.groups) {
    for (const n of g.players) await page.getByRole('button', { name: n, exact: true }).first().click();
    await page.getByRole('button', { name: 'SUBMIT', exact: true }).click();
    await page.waitForTimeout(400);
  }
  await settle();
}
async function playHandoff(page, fromHere = false) {
  if (!fromHere) { await page.goto(`${BASE}/#/handoff`); }
  await settle();
  for (const p of hoRoute.slice(1)) {
    if (await page.getByText(/TOUCHDOWN|1ST-DOWN TOUCHDOWN/).first().isVisible().catch(() => false)) break;
    const input = page.getByLabel('Name the next player');
    if (!(await input.isVisible().catch(() => false))) break;
    await input.fill(p.n);
    await page.getByRole('option').filter({ hasText: p.n }).first().click();
    await page.waitForTimeout(500);
  }
  await settle();
}
async function playStartSit(page, fromHere = false) {
  if (!fromHere) { await page.goto(`${BASE}/#/start-sit`); }
  await settle();
  // Onboarding / intro, if any, then six calls: always the first option.
  for (const t of ['PLAY TODAY\'S WEEK', 'LET\'S GO', 'START']) {
    const b = page.getByRole('button', { name: t, exact: true });
    if (await b.isVisible().catch(() => false)) { await b.click(); await page.waitForTimeout(300); }
  }
  for (let i = 0; i < 6; i++) {
    await page.locator('button[aria-label^="Start "]').first().click();
    await page.waitForTimeout(250);
  }
  await page.getByRole('button', { name: 'LOCK LINEUP & PLAY' }).click();
  await page.waitForTimeout(9000); // calls reveal one by one
  await settle();
}
const upNext = page => page.getByRole('button', { name: /^Up next: play / });
const upNextName = async page => ((await upNext(page).first().getAttribute('aria-label').catch(() => null)) || '').replace('Up next: play ', '') || null;
const checklist = async page => (await page.getByText(/^TODAY · \d OF 3 DONE$/).first().textContent().catch(() => null));
const ask = page => page.getByRole('button', { name: 'REMIND ME AT 9AM' });
const emailBox = page => page.getByRole('button', { name: 'REMIND ME', exact: true });
const card = page => page.getByText(/^TODAY · \d OF 3 DONE$/).first().locator('xpath=ancestor::div[3]');

const ids = {};

// A. New visitor: Handoff first, then the proven path to Start/Sit, then Four Downs.
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await playHandoff(page);
  const id = ids.ho = await idOf(page);
  expect(await checklist(page) === 'TODAY · 1 OF 3 DONE', `Handoff result: checklist reads "${await checklist(page)}"`);
  expect(await upNextName(page) === 'Start/Sit', `Handoff result: Up next is ${await upNextName(page)} (want Start/Sit)`);
  expect(await ask(page).isVisible(), 'Handoff result: reminder ask shown under Up next after the win');
  expect(!(await emailBox(page).isVisible()), 'Handoff result: email box lower down is hidden while the ask is up');
  expect(evs(id).includes('rem_shown_ho'), 'Handoff result: rem_shown_ho sent');
  await shot(page, 'handoff-result', card(page));
  if (shotDir) { await page.getByRole('button', { name: 'SHARE', exact: true }).scrollIntoViewIfNeeded(); await page.evaluate(() => window.scrollBy(0, -80)); await shot(page, 'handoff-screen'); }
  await upNext(page).click(); await page.waitForURL(/#\/start-sit/); await page.waitForTimeout(800);
  expect(evs(id).includes('go_ho_ss'), 'Handoff -> Start/Sit tap sends go_ho_ss');
  await playStartSit(page, true);
  expect(await checklist(page) === 'TODAY · 2 OF 3 DONE', `Start/Sit result (2nd game): checklist reads "${await checklist(page)}"`);
  expect(await upNextName(page) === 'Four Downs', `Start/Sit result (2nd game): Up next is ${await upNextName(page)} (only Four Downs left)`);
  expect(!(await ask(page).isVisible()), 'Start/Sit result (2nd game): no second reminder ask the same day');
  await shot(page, 'startsit-result-second-game', card(page));
  await upNext(page).click(); await page.waitForURL(/#\/four-downs/); await page.waitForTimeout(800);
  expect(evs(id).includes('go_ss_fd'), 'Start/Sit -> Four Downs tap sends go_ss_fd');
  await playFourDowns(page);
  expect(await checklist(page) === 'TODAY · 3 OF 3 DONE', `Four Downs result (3rd game): checklist reads "${await checklist(page)}"`);
  expect(await page.getByText('Clean sweep. All three reset at midnight ET.').first().isVisible(), 'Four Downs result (3rd game): clean sweep, no Up next button');
  expect(!(await ask(page).isVisible()), 'Four Downs result (3rd game): no reminder ask');
  await shot(page, 'fourdowns-result-clean-sweep', card(page));
  await page.reload(); await settle();
  expect(!(await ask(page).isVisible()), 'Reload of any result screen: the ask stays gone for the day');
  await ctx.close();
}

// B. New visitor: Four Downs first. Up next must be Handoff; one tap sets the reminder.
{
  const ctx = await visitor(); const page = await ctx.newPage();
  // Google Calendar itself isn't reachable from the test; answer for it.
  await ctx.route('https://calendar.google.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: 'calendar' }));
  await playFourDowns(page);
  const id = ids.fd = await idOf(page);
  expect(await upNextName(page) === 'Handoff', `Four Downs result: Up next is ${await upNextName(page)} (want Handoff)`);
  expect(await ask(page).isVisible(), 'Four Downs result: reminder ask shown after the win');
  expect(!(await emailBox(page).isVisible()), 'Four Downs result: email box lower down is hidden while the ask is up');
  await shot(page, 'fourdowns-result', card(page));
  const [popup] = await Promise.all([ctx.waitForEvent('page'), ask(page).click()]);
  await popup.waitForLoadState().catch(() => {});
  expect(/calendar\.google\.com/.test(popup.url()), `One tap opens the daily Google Calendar reminder (${popup.url().slice(0, 45)}...)`);
  await popup.close();
  await page.waitForTimeout(800);
  expect(await page.getByText('Reminder set. See you tomorrow.').isVisible(), 'Four Downs result: ask turns into "Reminder set"');
  expect(evs(id).includes('rem_cal_fd') && evs(id).includes('cal_add'), 'Four Downs result: rem_cal_fd and cal_add sent');
  await shot(page, 'fourdowns-reminder-set', card(page));
  await upNext(page).click(); await page.waitForURL(/#\/handoff/); await page.waitForTimeout(800);
  expect(evs(id).includes('go_fd_ho'), 'Four Downs -> Handoff tap sends go_fd_ho');
  await playHandoff(page, true);
  expect(await upNextName(page) === 'Start/Sit', `Handoff result (2nd game): Up next is ${await upNextName(page)} (want Start/Sit)`);
  expect(!(await ask(page).isVisible()), 'Handoff result (2nd game): no ask once a reminder is set');
  await ctx.close();
}

// C. New visitor: Start/Sit first. Up next must be Handoff; dismissing the ask sticks.
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await playStartSit(page);
  const id = ids.ss = await idOf(page);
  const won = await page.getByText(/beat the House by/).first().isVisible().catch(() => false);
  expect(await upNextName(page) === 'Handoff', `Start/Sit result: Up next is ${await upNextName(page)} (want Handoff)`);
  expect((await ask(page).isVisible()) === won, `Start/Sit result: ask ${won ? 'shown after a win' : 'not shown after a loss with no streak'}`);
  await shot(page, 'startsit-result', card(page));
  if (won) {
    await page.getByRole('button', { name: 'No thanks' }).click();
    await page.waitForTimeout(300);
    expect(!(await ask(page).isVisible()) && evs(id).includes('rem_x'), 'Start/Sit result: × dismisses the ask and sends rem_x');
    await page.reload(); await settle();
    expect(!(await ask(page).isVisible()), 'Start/Sit result after reload: dismissed ask stays gone');
    expect(!(await emailBox(page).isVisible()), 'Start/Sit result after reload: email box stays hidden too (one ask per screen)');
  }
  await ctx.close();
}

// D. New visitor: Handoff (a win), then dismiss the ask. It must stay gone,
// and the email box lower on that screen must not take its place.
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await playHandoff(page);
  const id = await idOf(page);
  expect(await ask(page).isVisible(), 'Handoff result (visitor D): ask shown');
  await page.getByRole('button', { name: 'No thanks' }).click();
  await page.waitForTimeout(300);
  expect(!(await ask(page).isVisible()) && evs(id).includes('rem_x'), 'Handoff result: × dismisses the ask and sends rem_x');
  await page.reload(); await settle();
  expect(!(await ask(page).isVisible()), 'Handoff result after reload: dismissed ask stays gone');
  expect(!(await emailBox(page).isVisible()), 'Handoff result after reload: email box stays hidden too (one ask per screen per day)');
  await upNext(page).click(); await page.waitForURL(/#\/start-sit/); await page.waitForTimeout(800);
  await playStartSit(page, true);
  expect(!(await ask(page).isVisible()) && await emailBox(page).isVisible(), 'Start/Sit result the same day: no ask; its own email box shows as usual');
  await ctx.close();
}

// ---- the next day: visitor A comes back ----
const et = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
const dayK = n => et(new Date(Date.now() - n * 864e5));
const shiftDays = (from, to) => {
  for (const k of [...db.keys()]) if (k.includes(from)) { db.set(k.replace(from, to), db.get(k)); db.delete(k); }
  const firsts = db.get('visitors:first'); if (firsts) for (const [k, v] of firsts) if (v === from) firsts.set(k, to);
};
expect(db.get(`fg:who:${dayK(0)}`) && db.get(`fg:who:${dayK(0)}`).get(ids.ho) === 'ho' && db.get(`fg:who:${dayK(0)}`).get(ids.fd) === 'fd' && db.get(`fg:who:${dayK(0)}`).get(ids.ss) === 'ss',
  'First game recorded per new visitor (Handoff, Four Downs, Start/Sit), later games ignored');
shiftDays(dayK(0), dayK(1));
// Visitor A returns (same id, as their browser would send it).
await realFetch(`${BASE}/api/track`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: ids.ho, src: 'direct' }) });
expect(db.get(`fg:ret3:${dayK(1)}`) && db.get(`fg:ret3:${dayK(1)}`).get('ho') === '1' && db.get(`fg:ret1:${dayK(1)}`).get('ho') === '1',
  'Next-day return credited to the first game (fg:ret3 and fg:ret1, Handoff)');
// Age the cohort to 4 days so the readout counts it as mature, then run it.
shiftDays(dayK(0), dayK(-99)); // today's revisit keys out of the way
shiftDays(dayK(1), dayK(4));
let out;
await handlers['daily-stats']({ method: 'GET', query: { weekly: '1' }, headers: {} }, {
  statusCode: 200, setHeader() {}, status(c) { this.statusCode = c; return this; },
  json(o) { out = o; return this; }, send(s) { out = s; return this; },
});
const html = emails.length ? emails[emails.length - 1].html : '';
if (shotDir) fs.writeFileSync(path.join(shotDir, 'readout.html'), html);
const cells = label => { const m = html.match(new RegExp(`>${label.replace(/[()]/g, '\\$&')}</td>((?:\\s*<td[^>]*>.*?</td>)+)</tr>`)); return m ? [...m[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(x => x[1].replace(/<[^>]+>/g, '').trim()) : null; };
const fg = out && out.returns && out.returns.byFirstGame;
expect(fg && fg.ho.n === 2 && fg.ho.b === 1 && fg.fd.n === 1 && fg.fd.b === 0 && fg.ss.n === 1 && fg.ss.b === 0,
  `readout: 3-day return by first game ${JSON.stringify(fg)} (want Handoff 2 new / 1 back, Four Downs 1/0, Start/Sit 1/0)`);
expect(html.includes('3-day return by first game') && html.includes('Opened no game'), 'email: "3-day return by first game" table printed');
// The week in the readout ends yesterday, so these are the shifted plays.
const rows = (out && out.reminders && out.reminders.byPlacement) || {};
expect(rows['Finish ask: calendar'] && rows['Finish ask: calendar'].fd === 1, `email: reminder signups by placement ${JSON.stringify(rows)}`);
console.log('      game to game rows:', JSON.stringify(cells('From Handoff')), JSON.stringify(cells('From Start/Sit')), JSON.stringify(cells('From Four Downs')));

// The live dashboard (/stats) draws the same numbers from the feed.
{
  const { createHash } = await import('node:crypto');
  const key = createHash('sha256').update('playdraft-stats:test').digest('hex').slice(0, 24);
  const ctx = await browser.newContext({ viewport: { width: 900, height: 1200 } }); const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e)));
  await page.goto(`${BASE}/stats.html#key=${key}`); await page.waitForTimeout(2500);
  const rem = await page.locator('#remTable').innerText().catch(() => '');
  const fgT = await page.locator('#fgTable').innerText().catch(() => '');
  expect(!errs.length && /Finish ask: calendar/.test(rem) && /Handoff\s+2\s+1 \(50%\)\s+1 \(50%\)/.test(fgT), `/stats: reminder and first-game tables drawn${errs.length ? ` (errors: ${errs.join('; ')})` : ''}`);
  if (shotDir) { await page.locator('#goTable').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(shotDir, 'stats-tables.png'), clip: await page.evaluate(() => { const a = document.querySelector('#goTable').closest('.scroll').previousElementSibling.previousElementSibling.getBoundingClientRect(), b = document.querySelector('#fgTable').getBoundingClientRect(); return { x: 0, y: a.top + window.scrollY, width: 900, height: b.bottom - a.top + 10 }; }) , fullPage: true }); }
  await ctx.close();
}
await browser.close();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter(r => !r.ok).length;
console.log(failed ? `\n${failed} check(s) FAILED` : `\nALL ${results.length} CHECKS PASS`);
process.exit(failed ? 1 : 0);
