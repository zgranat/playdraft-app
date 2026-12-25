// Checks the one-time thank-you email (api/subscribe.js) with stand-ins for
// Upstash and Resend. Sends nothing for real.   node scripts/e2e/hello-email.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-hello-'));
fs.copyFileSync(path.join(root, 'api/subscribe.js'), path.join(tmp, 'subscribe.mjs'));
const handler = (await import(pathToFileURL(path.join(tmp, 'subscribe.mjs')).href)).default;

const subs = new Map(), sent = new Set(), counts = new Map();
let emails = [], resendOk = true;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host === 'api.resend.com') { if (resendOk) emails.push(JSON.parse(opts.body)); return Response.json({}, { status: resendOk ? 200 : 500 }); }
  if (u.host !== 'upstash.local') throw new Error(`unexpected request to ${u.host}`);
  const [c, ...a] = opts.body ? JSON.parse(opts.body) : u.pathname.slice(1).split('/').map(decodeURIComponent);
  let result = 'OK';
  switch (c.toUpperCase()) {
    case 'HSET': result = subs.has(a[1]) ? 0 : 1; subs.set(a[1], a[2]); break;
    case 'SADD': result = sent.has(a[1]) ? 0 : 1; sent.add(a[1]); break;
    case 'SREM': result = sent.delete(a[1]) ? 1 : 0; break;
    case 'INCR': result = (counts.get(a[0]) || 0) + 1; counts.set(a[0], result); break;
    default:
  }
  return Response.json({ result });
};
Object.assign(process.env, { UPSTASH_REDIS_REST_URL: 'http://upstash.local', UPSTASH_REDIS_REST_TOKEN: 't', RESEND_API_KEY: 't',
  REMINDER_FROM: 'DRAFT <daily@example.com>', ALERT_EMAIL: 'owner@example.com' });
const join = async body => {
  emails = []; let out, code = 200;
  await handler({ method: 'POST', body }, { status(c) { code = c; return this; }, json(o) { out = o; return this; } });
  return { ok: code === 200 && out.ok === true, emails };
};
let failed = 0;
const expect = (ok, what) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); };

let r = await join({ email: 'New@fan.com', hello: 1 });
const m = r.emails[0] || {};
expect(r.ok && r.emails.length === 1 && m.to === 'new@fan.com', 'new signup gets one email');
expect(m.reply_to === 'hello@playdraft.app' && m.from === 'Zack from PlayDraft <daily@example.com>', 'sender and reply address');
expect(!JSON.stringify(m).includes('owner@example.com'), "the owner's own address appears nowhere in the email");
expect(m.subject === 'Thanks for trying PlayDraft' && m.text.startsWith("Hey, it's Zack. I make PlayDraft. Thanks for playing, and for signing up.\n\nOne question: what would make you play again tomorrow?\n\nHit reply. One line is plenty, and it comes straight to me.\n\nZack\n\n"), 'approved wording, word for word');
expect(m.text.includes(subs.get('new@fan.com')) && m.html.includes(subs.get('new@fan.com')), 'unsubscribe link carries their token');
r = await join({ email: 'new@fan.com', hello: 1 });
expect(r.ok && !r.emails.length, 'signing up again sends nothing');
subs.delete('new@fan.com');
r = await join({ email: 'new@fan.com', hello: 1 });
expect(r.ok && !r.emails.length, 'unsubscribe then rejoin sends nothing');
r = await join({ email: 'old@form.com' });
expect(r.ok && !r.emails.length, 'an old form that never promised the hello sends nothing');
subs.set('current@fan.com', 'x');
r = await join({ email: 'current@fan.com', hello: 1 });
expect(r.ok && !r.emails.length, 'a subscriber from before this gets nothing');
resendOk = false;
r = await join({ email: 'down@fan.com', hello: 1 });
expect(r.ok && subs.has('down@fan.com') && !sent.has('down@fan.com'), 'email service down: signup still works');
resendOk = true;
delete process.env.REMINDER_FROM;
r = await join({ email: 'nofrom@fan.com', hello: 1 });
expect(r.ok && !r.emails.length, 'no sender address set: signup works, nothing sent');
process.env.REMINDER_FROM = 'daily@example.com';
let n = 0;
for (let i = 0; i < 60; i++) n += (await join({ email: `flood${i}@x.com`, hello: 1 })).emails.length;
expect(n > 0 && n <= 50, `a flood of 60 signups stops at the daily cap (${n} sent)`);
for (const [f, s] of [['App.js', 'drops, plus one hello from Zack. Unsub'], ['Handoff.js', 'drop, plus one hello from Zack. Unsub'], ['StartSitDraft.js', 'One a day, plus one hello from Zack. Unsub'], ['NextUp.js', 'plus one hello from Zack. Unsub']]) {
  const src = fs.readFileSync(path.join(root, 'src', f), 'utf8');
  expect(src.includes(s) && /hello: ?1/.test(src), `${f}: the signup box promises the hello it asks for`);
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? `\n${failed} check(s) FAILED` : '\nALL CHECKS PASS');
process.exit(failed ? 1 : 0);
