// End-to-end check of friend links on team Handoffs (src/friend.js): finish a
// team puzzle, send a friend their team's puzzle, and play it as that friend.
//
// Same setup as finish-screen.mjs: the production build behind a local server
// with the REAL api/ handlers, an in-memory Upstash and Resend, and a real
// Chromium playing as new visitors.
//
// Usage (after `npx react-scripts build`):
//   node scripts/e2e/friend-links.mjs [--shots <dir>]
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
    navigator.share = async d => { if (window.__cancel) throw new DOMException('cancelled', 'AbortError'); window.__shared.push(d.text); window.__files = (d.files || []).length; window.__keys = Object.keys(d).join(); };
    navigator.canShare = () => true;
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
const sendBtn = page => page.getByRole('button', { name: 'SHARE', exact: true });
const body = page => page.locator('#root').innerText();
const has = async (page, t) => (await body(page)).includes(t);
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

// A. A Reddit visitor finishes the Commanders puzzle one over perfect, on a phone.
let link;
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(`${BASE}/t/commanders`); await settle();
  const id = await idOf(page);
  expect(!(await has(page, 'A FRIEND SENT YOU THIS')), 'Reddit link: no friend banner');
  expect(await page.evaluate(() => localStorage.getItem('pd_src')) === 'reddit/team-commanders', 'Reddit link still credited to the Reddit post');
  await play(page, 'commanders', { misses: 1 });
  await sendBtn(page).scrollIntoViewIfNeeded(); await shot(page, 'result');
  await page.waitForTimeout(3000);
  for (const gone of ['SHARE SCORE', 'SHARE MY ROUTE', 'POST TO THREADS', 'Copy for Reddit', 'CHALLENGE YOUR GROUP CHAT']) expect(!(await has(page, gone)), `One share button: no "${gone}"`);
  await page.evaluate(() => { window.__cancel = true; });
  await sendBtn(page).click(); await page.waitForTimeout(400);
  expect(evs(id).includes('bonus_share') && !evs(id).includes('friend_send') && !evs(id).includes('route_save'), 'Cancelled share sheet: the tap counts, not as sent');
  await page.evaluate(() => { window.__cancel = false; });
  await sendBtn(page).click(); await page.waitForTimeout(400);
  const text = (await page.evaluate(() => window.__shared))[0] || '';
  console.log('      text:', JSON.stringify(text));
  expect(text === "Commanders Handoff 🟩🟥🟩🟩🟩🏈\nJoe Theismann to Jayden Daniels in 5 plays. Perfect is 4.\nYour turn: https://playdraft.app/f/commanders/commanders-5".replace(/^.*/, text.split("\n")[0]) && /^Commanders Handoff [🟩🟥]+🏈$/u.test(text.split("\n")[0]) && await page.evaluate(() => window.__files) === 0 && await page.evaluate(() => window.__keys) === "text", 'Sends one text and nothing else: squares, score in words, link last');
  expect(evs(id).includes('friend_send') && !evs(id).includes('route_save'), 'Sent: friend_send counted, no picture counted');
  expect(await noOverflow(page), 'Phone: nothing runs off the side');
  link = text.split('playdraft.app').pop();
  // The sender checks their own link: not a friend.
  await page.goto(BASE + link); await settle();
  expect(!evs(id).includes('friend_open'), 'Sender opening their own link is not counted as a friend');
  await ctx.close();
}

// B. Link previews: the friend link, the Reddit link, and whatever address the
// browser shows once the game is open (that's what people copy).
const previewOf = async url => {
  const r = await realFetch(url, { redirect: 'manual' });
  const html = await r.text();
  const og = k => (html.match(new RegExp(`property="og:${k}" content="([^"]*)"`)) || [])[1];
  return { status: r.status, title: og('title'), image: og('image') || '', url: og('url'), canonical: /rel="canonical"/.test(html), jumps: /http-equiv="refresh"|location\.replace\("/.test(html) };
};
for (const [url, id, who] of [['/f/giants/commanders-5', 'giants', 'Lawrence Taylor to Malik Nabers'], [link, 'commanders', 'Joe Theismann to Jayden Daniels'], ['/t/commanders', 'commanders', 'Joe Theismann to Jayden Daniels'], ['/t/commanders?via=share', 'commanders', 'Joe Theismann to Jayden Daniels']]) {
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(BASE + url); await settle();
  const bar = page.url();
  for (const [what, a] of [['as sent', BASE + url], ['copied from the browser', bar]]) {
    const p = await previewOf(a.split('#')[0]);
    expect(p.status === 200 && p.title === `Can you get from ${who}?` && p.image.endsWith(`/handoff/og/${id}.jpg`) && !p.url && !p.canonical && !p.jumps, `${a.replace(BASE, '')} (${what}): matchup preview, no redirect`);
  }
  // Whoever gets the copied address lands on the same puzzle, once more after a reload.
  await page.goto('about:blank'); await page.goto(bar); await settle();
  expect(await has(page, `ALL ${id.toUpperCase()}`), 'The copied address opens the same puzzle');
  await page.getByRole('button', { name: 'START/SIT' }).first().click(); await page.waitForTimeout(500);
  expect(new URL(page.url()).pathname === '/', `Going to another game drops the team address (${page.url().replace(BASE, '')})`);
  await ctx.close();
}
expect((await previewOf(BASE + '/')).image.includes('og.png') && (await previewOf(BASE + '/')).canonical, 'Home page preview unchanged');
expect(teams.every(([t2]) => fs.existsSync(path.join(root, `build/team/${t2}.html`)) && fs.existsSync(path.join(root, `public/handoff/og/${t2}.jpg`))), 'Every team has a page and a picture');

// C. The friend opens one (another team's, as sent before Dec 29, 2026), beats the score, and shares.
{
  const link = '/f/giants/commanders-5';
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(BASE + link); await page.waitForURL(/\/f\/giants\/commanders-5#\/handoff\?g=giants&f=commanders-5$/); await settle();
  const id = await idOf(page);
  expect(await page.evaluate(() => localStorage.getItem('pd_src')) === 'share/friend-giants', 'Friend is credited to a share, not to Reddit');
  expect(await has(page, 'They finished 1 over perfect on the Commanders puzzle.'), 'Friend sees the score to beat');
  expect(await has(page, 'Win in 3 plays, tie in 4.'), 'Friend sees what it takes here');
  expect(evs(id).filter(x => x === 'friend_open').length === 1 && evs(id).includes('share_open'), 'friend_open and share_open sent once');
  await shot(page, 'friend-arrives');
  await page.reload(); await settle();
  expect(await has(page, 'A FRIEND SENT YOU THIS'), 'Score to beat survives a reload');
  await play(page, 'giants');
  expect(evs(id).includes('friend_finish') && evs(id).includes('bonus_win'), 'friend_finish sent');
  expect(await has(page, 'You: perfect. Them: 1 over perfect.') && await has(page, 'Different puzzles, so it goes by plays over perfect.'), 'Result compares by plays over perfect and says why');
  await page.getByText('Different puzzles').scrollIntoViewIfNeeded(); await shot(page, 'friend-wins');
  await page.waitForTimeout(2500); await sendBtn(page).click(); await page.waitForTimeout(400);
  expect((await page.evaluate(() => window.__shared))[0] .endsWith("\nLawrence Taylor to Malik Nabers in 3 plays. Perfect score.\nYour turn: https://playdraft.app/f/giants/giants-3"), 'Friend can share it on');
  await page.getByRole('link', { name: /TODAY'S HANDOFF/ }).click(); await settle();
  expect(evs(id).includes('bonus_next'), "Tapping today's Handoff sends bonus_next");
  expect(new URL(page.url()).pathname === '/', "Today's daily Handoff: team address dropped");
  expect(!(await has(page, 'A FRIEND SENT YOU THIS')), "Today's daily Handoff: no friend banner");
  await ctx.close();
}

// C2. A group chat: three more people open the same link.
{
  const n0 = (db.get(`evt:friend_open:${etNow}`) || new Set()).size;
  await Promise.all([1, 2, 3].map(async () => { const ctx = await visitor(); const page = await ctx.newPage(); await page.goto(`${BASE}/f/commanders/commanders-5`); await settle(); await ctx.close(); }));
  expect((db.get(`evt:friend_open:${etNow}`) || new Set()).size === n0 + 3, 'Group chat: each person who opens the link is counted');
}

// C3. Run it back: replays never touch the first-run numbers.
for (const id2 of ['commanders', 'bears']) {
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(`${BASE}/t/${id2}`); await settle();
  const id = await idOf(page), r = names(id2);
  const over = page.getByRole('button', { name: /Start over/ }), back = page.getByRole('button', { name: 'RUN IT BACK' });
  const copied = async () => { await page.evaluate(() => { window.__shared.length = 0; }); await page.waitForTimeout(2500); await page.getByRole('button', { name: 'SHARE', exact: true }).click(); await page.waitForTimeout(300); return page.evaluate(() => window.__shared[0]); };
  expect(!(await over.isVisible()), `${id2}: no Start over on an empty board`);
  // Mid-game: one tap only asks.
  await guess(page, r.at(-1));
  await over.scrollIntoViewIfNeeded(); if (id2 === 'commanders') await shot(page, 'start-over');
  expect(await noOverflow(page), `${id2}: mid-game row fits the phone`);
  await over.click(); await page.waitForTimeout(300);
  expect(!evs(id).includes('replay_midgame'), `${id2}: first tap asks, clears nothing`);
  await page.getByRole('button', { name: 'Clear the board?' }).click(); await page.waitForTimeout(500);
  expect(evs(id).includes('replay_midgame') && !(await over.isVisible()), `${id2}: second tap clears the board`);
  // First finish is a loss, and counts once.
  await play(page, id2, { misses: 4 });
  expect(evs(id).filter(x => x === 'bonus_loss').length === 1 && !evs(id).includes('replay_finish'), `${id2}: first finish counts, even after starting over`);
  await copied();
  expect(evs(id).filter(x => x === 'bonus_share').length === 1, `${id2}: share after the first finish counts`);
  await back.scrollIntoViewIfNeeded(); if (id2 === 'commanders') await shot(page, 'run-it-back');
  const before = evs(id).length;
  await back.click(); await settle();
  expect(!(await has(page, 'TURNOVER ON DOWNS')) && await page.getByLabel('Name the next player').isVisible(), `${id2}: clean board`);
  await page.reload(); await settle();
  await play(page, id2);
  expect(await has(page, 'TOUCHDOWN') && await back.isVisible(), `${id2}: replay can be won, and run back again`);
  const text = await copied();
  expect(!/[🟩🟥]/u.test(text) && /turnover on downs/.test(text), `${id2}: replay share keeps the first score, no squares: ${JSON.stringify(text)}`);
  expect(text.endsWith(`/f/${id2}/${id2}-x`), `${id2}: the link keeps the first score`);
  const later = evs(id).slice(before).filter(x => !['bonus_open', 'handoff_open'].includes(x));
  expect(later.sort().join() === 'replay_finish,replay_share,replay_tap', `${id2}: replay sends only ${later.join(', ')}`);
  // Another team puzzle and back: still a replay.
  await page.goto(`${BASE}/t/eagles`); await settle(); await guess(page, names('eagles').at(-1));
  await page.goto(`${BASE}/t/${id2}`); await settle(); await play(page, id2);
  expect(!evs(id).includes('bonus_win') && evs(id).filter(x => x === 'replay_finish').length === 2, `${id2}: coming back later is still a replay`);
  await ctx.close();
}
// A board finished before this shipped, and the daily.
{
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(`${BASE}/t/commanders`); await settle(); await play(page, 'commanders');
  await page.evaluate(() => { const k = 'pd_handoff_bonus_v1', s = JSON.parse(localStorage.getItem(k)); delete s.firsts; delete s.replay; delete s.again; localStorage.setItem(k, JSON.stringify(s)); });
  await page.reload(); await settle();
  const id = await idOf(page);
  await page.getByRole('button', { name: 'RUN IT BACK' }).click(); await settle(); await play(page, 'commanders', { misses: 1 });
  expect(evs(id).filter(x => x === 'bonus_win').length === 1 && evs(id).includes('replay_finish'), 'Board finished before the update: running it back is a replay');
  await page.goto('about:blank'); await page.goto(`${BASE}/#/handoff`); await settle();
  for (let i = 0; i < 4; i++) {
    const pz = read('puzzles.json')[etNow];
    if (i === 1) expect(!(await page.getByRole('button', { name: /Start over/ }).isVisible()), 'Daily: no Start over');
    await guess(page, read('players.json').players.find(p => p.id === pz.b).n);
  }
  await settle();
  expect(evs(id).includes('handoff_loss') && !(await page.getByRole('button', { name: 'RUN IT BACK' }).isVisible()), 'Daily: still one try');
  await ctx.close();
}

// Four misses in the whole puzzle end any board. A good link in between neither
// costs one nor clears them, and right guesses can run past four.
{
  const daily = read('puzzles.json')[etNow], game = Object.entries(bonus).find(([, p]) => !p.team);
  const boards = [['commanders', '/t/commanders', bonus.commanders, read('pools/commanders.json').players], ['daily', '/#/handoff', daily, read('players.json').players],
    ...(game ? [['game day', `/#/handoff?g=${game[0]}`, game[1], read('players.json').players]] : [])];
  await Promise.all(boards.flatMap(([what, url, pz, pool]) => [false, true].map(async win => {
    const ctx = await visitor(); const page = await ctx.newPage();
    await page.goto(BASE + url); await settle();
    const id = await idOf(page), by = new Map(pool.map(p => [p.id, p])), A = by.get(pz.a), B = by.get(pz.b);
    const mates = (x, y) => x.s.some(s => y.s.includes(s));
    const only = n => pool.filter(p => p.n.toLowerCase().includes(n.toLowerCase())).length === 1;
    const end = async () => /TURNOVER\s+ON DOWNS|TOUCHDOWN\n/.test(await body(page));
    const pill = n => `MISSES: ${n} OF 4${n === 3 ? ' · LAST CHANCE' : ''}`;
    // Two teammates who are linked but can't reach the end player, so the board stays open.
    const walk = [A], far = p => !mates(p, B) && only(p.n) && p.id !== B.id;
    while (walk.length < 3) { const n = pool.find(p => !walk.includes(p) && far(p) && mates(p, walk.at(-1)) && pool.some(q => !walk.includes(q) && q !== p && far(q) && mates(q, p))); walk.push(n); }
    expect(await has(page, pill(0)), `${what}: starts at ${pill(0)}`);
    await guess(page, B.n); await guess(page, walk[1].n);
    expect(await has(page, pill(1)) && !(await end()), `${what}: a good link keeps the miss`);
    await guess(page, B.n); await guess(page, B.n); await guess(page, walk[2].n);
    expect(await has(page, pill(3)) && !(await end()), `${what}: three misses and two links in, still on`);
    await page.reload(); await settle();
    expect(await has(page, pill(3)), `${what}: a refresh keeps the misses`);
    if (what !== 'game day') await shot(page, `misses-${what}`);
    if (!win) {
      await guess(page, B.n); await settle();
      expect(await end() && await has(page, 'Four misses, no score') && evs(id).filter(x => /_loss$/.test(x)).length === 1, `${what}: fourth miss ends it`);
      await shot(page, `lost-${what}`);
    } else {
      for (let i = 0; i < 2; i++) await page.getByRole('button', { name: /Step back/ }).click();
      for (const x of pz.route.slice(1, -1)) await guess(page, by.get(x).n);
      await settle(); const plays = 5 + pz.route.length - 2;
      expect(await has(page, `${plays} plays`) && await has(page, `Scored in ${plays} plays`) && evs(id).filter(x => /_win$/.test(x)).length === 1, `${what}: three misses, then a touchdown in ${plays} plays`);
      await shot(page, `won-${what}`);
    }
    await ctx.close();
  })));
}

// D. Desktop: copies instead. A lost board, sent as the same puzzle.
{
  const ctx = await visitor({ desktop: true }); const page = await ctx.newPage();
  await page.goto(`${BASE}/t/eagles`); await settle();
  const id = await idOf(page);
  await play(page, 'eagles', { misses: 4 });
  await page.waitForTimeout(3000); await sendBtn(page).click(); await page.waitForTimeout(700);
  const clip = await page.evaluate(async () => { const [i] = await navigator.clipboard.read(); return { types: [...i.types].join(), text: await (await i.getType('text/plain')).text() }; });
  expect(clip.types === 'text/plain' && clip.text.endsWith("\nRandall Cunningham to Jalen Hurts: turnover on downs.\nYour turn: https://playdraft.app/f/eagles/eagles-x"), `Desktop, lost: copies the text only ${JSON.stringify(clip.text)}`);
  expect(evs(id).includes('friend_send') && await has(page, 'COPIED'), 'Desktop: says it was copied');
  await shot(page, 'desktop');
  await ctx.close();
}

// E. Other shapes: a tie, a lost sender, an older four-down board, junk scores.
await Promise.all([
  ['/f/chiefs/giants-3', 'They were perfect on the Giants puzzle. Score in 3 plays to tie.'],
  ['/f/chiefs/giants-x', 'They didn\'t score on the Giants puzzle. Any touchdown wins.'],
  ['/f/bears/commanders-5', 'Win in 1 play, tie in 2.'],
  ['/f/chiefs/bears-2r', 'They finished 1 over perfect on the Bears puzzle, picking from four. Win in 3 plays, tie in 4.'],
  ['/f/commanders/commanders-5', 'They scored in 5 plays. Win in 4 plays, tie in 5.'],
  ['/f/commanders/commanders-4', 'They scored in 4 plays, a perfect score. Score in 4 plays to tie.'],
  ['/f/chiefs/giants-1', null, 'A FRIEND SENT YOU THIS'],
  ['/f/chiefs/nobody-5', null, 'A FRIEND SENT YOU THIS'],
].map(async ([url, want, not]) => {
  const ctx = await visitor(); const page = await ctx.newPage();
  await page.goto(BASE + url); await settle();
  const t = (await body(page)).replace(/\s+/g, ' ');
  expect(/HANDOFF/i.test(t) && (want ? t.includes(want) : !t.includes(not)), `${url}: ${want || 'plain puzzle, no banner'}`);
  await ctx.close();
}));

// Pick from four: what each screen and the share say. The old names, which
// ranked the player (Rookie, Veteran), are gone.
{
  const ctx = await visitor(); const page = await ctx.newPage(); const old = /rookie|veteran/i;
  await page.goto(`${BASE}/t/commanders`); await settle(); const id = await idOf(page);
  await page.getByRole('button', { name: 'RULES', exact: true }).click();
  const start = await body(page);
  expect(/TYPE IT/.test(start) && /PICK FROM FOUR/.test(start) && /Two ways to play/.test(start) && !old.test(start), 'Two ways to play: named for what you do');
  await page.getByRole('radio', { name: /PICK FROM FOUR/ }).click();
  const pool = JSON.parse(fs.readFileSync(path.join(root, 'public/handoff/pools/commanders.json'), 'utf8')).players;
  let last = pool.find(p => p.n === 'Joe Theismann');
  for (let i = 0; i < 4; i++) {
    const four = await page.locator('button[aria-label]').evaluateAll(b => b.map(x => x.getAttribute('aria-label')));
    last = pool.find(p => four.includes(p.n) && p.s.some(s => last.s.includes(s)));
    await page.getByRole('button', { name: last.n, exact: true }).click(); await page.waitForTimeout(400);
  }
  await settle(); const end = await body(page);
  expect(/4 plays · Pick from four/.test(end) && !/PERFECT/.test(end) && !old.test(end), 'Finished with picks: marked Pick from four');
  await sendBtn(page).click(); await page.waitForTimeout(500);
  const [text] = await page.evaluate(() => window.__shared);
  expect(/in 4 plays, picking from four\.\nYour turn: \S+commanders-4r$/.test(text), `Picks share: ${JSON.stringify(text)}`);
  expect(evs(id).filter(x => /rookie/.test(x)).length === 0, 'Team board: still sends no handoff_rookie event');
  for (const h of ['#/locker', '#/how']) { await page.goto(`${BASE}/${h}`); await settle(); expect(!old.test(await body(page)), `${h}: no old names`); }
  await ctx.close();
}

// F. Stats: the email and the /stats table.
{
  const et = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
  const t = et(new Date()), y = et(new Date(Date.now() - 864e5));
  const n = k => (db.get(`evt:${k}:${t}`) || new Set()).size;
  console.log('      counts:', ['bonus_win', 'bonus_loss', 'friend_tap', 'friend_send', 'friend_open', 'friend_finish'].map(k => `${k} ${n(k)}`).join(', '));
  expect(n('friend_send') >= 3 && n('friend_finish') === 1, 'Counts: 3 senders, 1 friend finished');
  for (const k of [...db.keys()]) if (k.includes(t)) db.set(k.replace(t, y), db.get(k)); // the email covers finished days
  await handlers['daily-stats']({ method: 'GET', query: {}, headers: {} }, { setHeader() {}, status() { return this; }, json() { return this; }, send() { return this; } });
  const html = emails.length ? emails.at(-1).html : '';
  expect(/Team puzzles sent with a score/.test(html) && /Friends who opened one/.test(html), 'Stats email has both friend rows');
  expect(/Team puzzles run back/.test(html), 'Stats email has the replay row');
  const { createHash } = await import('node:crypto');
  const key = createHash('sha256').update('playdraft-stats:test').digest('hex').slice(0, 24);
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 1200 } }); const page = await ctx.newPage();
  await page.goto(`${BASE}/stats.html#key=${key}`); await page.waitForTimeout(2500);
  const row = await page.locator('#loopTable tbody tr').first().innerText();
  expect(new RegExp(`${n('friend_send')} / ${n('friend_open')} / ${n('friend_finish')}`).test(row), `/stats row: ${row.replace(/\s+/g, ' ')}`);
  await ctx.close();
}
await browser.close();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter(r => !r.ok).length;
console.log(failed ? `\n${failed} check(s) FAILED` : `\nALL ${results.length} CHECKS PASS`);
process.exit(failed ? 1 : 0);
