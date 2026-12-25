// Checks "solved vs not solved, and who came back" (lib/metrics.js solveReturn)
// from made-up players through the real stats feed and email, then renders
// /stats in Chromium with that feed. No build needed.
//   node scripts/e2e/solve-return.mjs [screenshot.png]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(import.meta.url)('playwright');

const db = new Map();
const add = (k, ...ids) => { const s = db.get(k) || new Set(); ids.forEach(i => s.add(i)); db.set(k, s); };
const members = k => (db.get(k) instanceof Set ? [...db.get(k)] : []);
const redis = ([c, ...a]) => {
  switch (c) {
    case 'SCARD': return members(a[0]).length;
    case 'SMEMBERS': return members(a[0]);
    case 'SUNION': return [...new Set(a.flatMap(members))];
    case 'HGETALL': case 'LRANGE': return [];
    case 'EXISTS': return db.has(a[0]) ? 1 : 0;
    case 'MGET': return a.map(k => (typeof db.get(k) === 'string' ? db.get(k) : null));
    case 'SCAN': return ['0', [...db.keys()].filter(k => k.startsWith('snap:day:'))];
    case 'SET': db.set(a[0], a[1]); return 'OK';
    default: return null;
  }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-solve-'));
for (const dir of ['api', 'lib']) {
  fs.mkdirSync(path.join(tmp, dir));
  for (const f of fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.js'))) {
    fs.writeFileSync(path.join(tmp, dir, f.replace(/\.js$/, '.mjs')),
      fs.readFileSync(path.join(root, dir, f), 'utf8').replace(/(from\s+'\.\.?\/[^']+)\.js'/g, "$1.mjs'"));
  }
}
let html = '';
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('http://upstash.local/pipeline')) return Response.json(JSON.parse(opts.body).map(c => ({ result: redis(c) })));
  if (u.startsWith('http://upstash.local')) return Response.json({ result: null });
  if (u.startsWith('https://api.resend.com')) { html = JSON.parse(opts.body).html; return Response.json({ id: 'test' }); }
  return new Response('', { status: 404 });
};
Object.assign(process.env, { UPSTASH_REDIS_REST_URL: 'http://upstash.local', UPSTASH_REDIS_REST_TOKEN: 'test',
  RESEND_API_KEY: 'test', ALERT_EMAIL: 'test@example.com', STATS_KEY: 'k' });
const at = f => import(pathToFileURL(path.join(tmp, f)).href);
const { etDay } = await at('lib/metrics.mjs');
const daily = (await at('api/daily-stats.mjs')).default;
const call = async query => {
  let out;
  await daily({ method: 'GET', query, headers: { 'x-stats-key': 'k' } }, { statusCode: 200, setHeader() {},
    status(c) { this.statusCode = c; return this; }, json(o) { out = o; return this; }, send(s) { out = s; return this; } });
  return out;
};

const D = etDay(10); // a finished day with its full 3 days behind it
for (let n = 0; n <= 14; n++) add(`visitors:${etDay(n)}`, 'filler');
add(`visitors:${D}`, 'a', 'b', 'c', 'd', 'e');
add(`evt:win:${D}`, 'a', 'b', 'unknown');       // solved
add(`evt:loss:${D}`, 'c', 'd', 'e');            // didn't
add(`visitors:${etDay(9)}`, 'a', 'unknown');    // solver back next day
add(`visitors:${etDay(7)}`, 'c');               // non-solver back on day 3
add(`visitors:${etDay(6)}`, 'b', 'd');          // day 4: too late
add(`evt:handoff_win:${D}`, 'a'); add(`evt:bonus_win:${D}`, 'e'); // bonus left out
add(`evt:bonus_open:${D}`, 'e', 'f'); add(`evt:bonus_start:${D}`, 'e'); add(`evt:bonus_share:${D}`, 'e');
add(`evt:lineup_push:${D}`, 'a');               // a tie is not a win
add(`evt:win:${etDay(2)}`, 'z');                // too recent to judge

let failed = 0;
const expect = (ok, what) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); };
const feed = await call({ feed: '1' });
const s = feed.days.find(d => d.d === D).solve;
expect(JSON.stringify(s.fd) === '{"won":2,"wonBack":1,"lost":3,"lostBack":1}', `feed, Four Downs: ${JSON.stringify(s.fd)}`);
expect(JSON.stringify(s.ho) === '{"won":1,"wonBack":1,"lost":0,"lostBack":0}', `feed, Handoff without bonus pairs: ${JSON.stringify(s.ho)}`);
const day = feed.days.find(d => d.d === D);
expect(JSON.stringify(day.bonus) === '{"opened":2,"started":1,"shared":1,"finished":1,"won":1}', `feed, bonus boards alone: ${JSON.stringify(day.bonus)}`);
expect(day.games.ho.finished === 2 && day.games.ho.won === 2 && day.games.ho.shared === 1, `feed, Handoff totals include bonus boards: ${JSON.stringify(day.games.ho)}`);
expect(JSON.stringify(s.ss) === '{"won":0,"wonBack":0,"lost":1,"lostBack":1}', `feed, Start/Sit tie counts as not won: ${JSON.stringify(s.ss)}`);
expect(JSON.parse(db.get(`snap:day:${D}`) || '{}').solve?.fd.won === 2, 'saved in the permanent snapshot');
await call({});
const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
expect(/Four Downs 40% of 5 1 of 2 1 of 3/.test(text), `email row: ${(text.match(/Solved vs not, 28 days.{0,220}/) || ['missing'])[0]}`);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 2 });
const errors = []; page.on('pageerror', e => errors.push(e.message));
await page.route('**/*', r => {
  const u = new URL(r.request().url());
  if (u.pathname === '/stats') return r.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/stats.html'), 'utf8') });
  if (u.pathname.startsWith('/api/')) return r.fulfill({ json: feed });
  return r.abort();
});
await page.goto('http://stats.test/stats#key=k');
await page.waitForSelector('#solveTable tbody tr');
const row = await page.locator('#solveTable tr', { hasText: 'Four Downs' }).innerText();
expect(/2 of 5 \(40%\)\s+1 of 2 \(50%\)\s+1 of 3 \(33%\)/.test(row), `/stats row: ${row.replace(/\s+/g, ' ')}`);
expect(!errors.length, `/stats has no page errors ${errors.join('; ')}`);
if (process.argv[2]) await page.locator('#solveTable').screenshot({ path: process.argv[2] });
await browser.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) FAILED` : '\nALL CHECKS PASS');
process.exit(failed ? 1 : 0);
