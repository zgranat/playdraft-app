// Opt-in for the daily reminder email. Stores email -> unsubscribe token, and
// sends a new signup one short thank-you from Zack.

const HELLO_DAILY_CAP = 50; // this endpoint is public, so a flood of fake signups stops here

// The one-time hello. Wording approved by Zack, Dec 25, 2026: don't change it
// without asking. Goes only to a brand-new signup from a form that promised it
// ("plus one hello from Zack", which sends hello: 1), once per address ever.
// Replies go to HELLO_REPLY_TO, which forwards to Zack. It is fixed here, not read
// from a setting, so his own address can never show. Never fails the signup.
const HELLO_REPLY_TO = 'hello@playdraft.app';
async function sendHello({ email, token, redis }) {
  const { RESEND_API_KEY, REMINDER_FROM } = process.env;
  const addr = (String(REMINDER_FROM || '').match(/[^\s<>]+@[^\s<>]+/) || [])[0];
  if (!RESEND_API_KEY || !addr) return;

  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const sentToday = await redis('INCR', `hello:day:${day}`);
  await redis('EXPIRE', `hello:day:${day}`, '172800');
  if (!(Number(sentToday) <= HELLO_DAILY_CAP)) return;
  if (Number(await redis('SADD', 'hello:sent', email)) !== 1) return;

  const unsub = `https://playdraft.app/api/unsubscribe?t=${encodeURIComponent(token)}`;
  const lines = [
    "Hey, it's Zack. I make PlayDraft. Thanks for playing, and for signing up.",
    'One question: what would make you play again tomorrow?',
    'Hit reply. One line is plenty, and it comes straight to me.',
    'Zack',
  ];
  let ok = false;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `Zack from PlayDraft <${addr}>`, to: email, reply_to: HELLO_REPLY_TO,
        subject: 'Thanks for trying PlayDraft',
        text: `${lines.join('\n\n')}\n\nUnsubscribe: ${unsub}`,
        html: `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;max-width:460px;color:#1a1a2e">${lines.map(l => `<p style="margin:0 0 14px">${l}</p>`).join('')}<p style="font-size:12px;margin:26px 0 0"><a href="${unsub}" style="color:#999">Unsubscribe</a></p></div>`,
      }),
      signal: AbortSignal.timeout(5000),
    });
    ok = r.ok;
    if (!ok) console.error('hello email rejected', r.status);
  } catch (err) {
    console.error('hello email failed', err && err.name);
  }
  if (!ok) await redis('SREM', 'hello:sent', email);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN } = process.env;
  if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) {
    return res.status(500).json({ ok: false, reason: 'not configured' });
  }

  try {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
    const email = String((body && body.email) || '').trim().toLowerCase();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) {
      return res.status(400).json({ ok: false, error: 'invalid email' });
    }

    const base = UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
    const headers = { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}` };
    const token = (globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '');

    // subscribers: hash of email -> unsubscribe token
    const r1 = await fetch(`${base}/hset/subscribers/${encodeURIComponent(email)}/${encodeURIComponent(token)}`, { headers });
    if (!r1.ok) {
      return res.status(500).json({ ok: false, upstashStatus: r1.status, upstashBody: (await r1.text()).slice(0, 200) });
    }
    // reverse lookup so an unsubscribe link needs no email in the URL
    await fetch(`${base}/set/unsub:${encodeURIComponent(token)}/${encodeURIComponent(email)}`, { headers });

    // HSET answers 1 only when the address wasn't on the list yet.
    let isNew = false;
    try { isNew = Number((await r1.json()).result) === 1; } catch {}
    if (isNew && body && body.hello) {
      const redis = async (...cmd) => {
        const r = await fetch(base, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
        if (!r.ok) throw new Error(`upstash ${r.status}`);
        return (await r.json()).result;
      };
      try { await sendHello({ email, token, redis }); } catch (err) { console.error('hello email skipped', err && err.name); }
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err).slice(0, 200) });
  }
}
