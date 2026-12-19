// Game-day Threads poll (Vercel cron, ~11am and ~5pm ET daily).
//
// A few hours before each prime-time game (and the best Sunday-afternoon
// matchup), posts a poll on tonight's two QBs ("who has the bigger night?")
// with a playable bonus Handoff that links them: playdraft.app/g/<game_id>.
// The schedule and the bonus pairs come from public/social/gameday.json and
// public/handoff/bonus.json, rebuilt daily by .github/workflows/gameday.yml
// (scripts/social/gameday.py). Days with no game post nothing.
//
// Uses the long-lived Threads token that api/threads-post.js keeps in Upstash
// (threads:token), so there is nothing new to set up. Each game posts once,
// guarded in Redis. Failures email ALERT_EMAIL once per game.
//
// ?dry=1 lists what would post now; ?dry=1&all=1 previews every upcoming game.

import { tagLine } from './threads-post.js';
import { threadsPublish, alertHtml } from '../lib/publish.js';

const GRAPH = 'https://graph.threads.net';
const SITE = 'https://www.playdraft.app';
const WINDOW_H = 6.5;   // post for games kicking off within this many hours

const lastName = (n) => {
  const p = String(n).replace(/\s+(Jr\.?|Sr\.?|II|III|IV)$/i, '').trim().split(/\s+/);
  return p[p.length - 1];
};
// Poll options are 1-25 characters.
const opt = (n, other) => {
  const ln = lastName(n);
  const pick = ln === lastName(other) ? n : ln;
  return pick.length <= 25 ? pick : pick.slice(0, 25);
};
const kickLabel = (iso) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)).replace(':00', '');
const SLOT_NAME = { TNF: 'Thursday night', SNF: 'Sunday night', MNF: 'Monday night', Saturday: 'Saturday', Christmas: 'Christmas Day', Sunday: 'Sunday' };

export function buildGameday(g) {
  const when = SLOT_NAME[g.slot] || g.slot;
  const tags = tagLine([g.away, g.home]);
  const hourET = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date(g.kickoff)));
  const text = `${when} football 🏈 ${g.label}, ${kickLabel(g.kickoff)} ET\n\n${g.qbA.n} or ${g.qbB.n}: who has the bigger fantasy ${hourET >= 18 ? 'night' : 'day'}?\n\nBonus game: connect ${lastName(g.qbA.n)} to ${lastName(g.qbB.n)} through real teammates. Four downs to score. Drop your chain below 👇\nplaydraft.app/g/${g.id}${tags ? `\n\n${tags}` : ''}`;
  return { text, poll: { option_a: opt(g.qbA.n, g.qbB.n), option_b: opt(g.qbB.n, g.qbA.n) } };
}

export default async function handler(req, res) {
  const deadline = Date.now() + 50000; // maxDuration is 60s
  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, RESEND_API_KEY, ALERT_EMAIL } = process.env;
  const q = req.query || {};
  const dry = String(q.dry || '') === '1';

  let sched;
  try {
    const r = await fetch(`${SITE}/social/gameday.json`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`gameday.json ${r.status}`);
    sched = await r.json();
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
  const now = Date.now();
  const due = (sched.games || []).filter(g => {
    const t = Date.parse(g.kickoff);
    return String(q.all || '') === '1' ? t > now : t > now && t - now <= WINDOW_H * 3600e3;
  }).slice(0, String(q.all || '') === '1' ? 50 : 2);
  if (dry) return res.status(200).json({ due: due.map(g => ({ id: g.id, ...buildGameday(g) })) });
  if (!due.length) return res.status(200).json({ skipped: 'no game in the window' });
  if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) return res.status(500).json({ error: 'Missing Upstash env' });

  const base = UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
  const redis = async (...cmd) => {
    const r = await fetch(base, { method: 'POST', headers: { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
    if (!r.ok) throw new Error(`upstash ${r.status}`);
    return (await r.json()).result;
  };
  let stored = null;
  try { stored = JSON.parse((await redis('GET', 'threads:token')) || 'null'); } catch {}
  if (!stored || !stored.token) return res.status(200).json({ skipped: 'no Threads token yet (api/threads-post.js stores it on its first run)' });
  const tok = encodeURIComponent(stored.token);
  const graph = async (pathAndQuery, method = 'GET') => {
    const r = await fetch(`${GRAPH}${pathAndQuery}`, { method });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`threads ${pathAndQuery.split('?')[0]} ${r.status}: ${JSON.stringify(j.error || j).slice(0, 600)}`);
    return j;
  };

  const results = [];
  for (const g of due) {
    const key = `gameday:posted:${g.id}`;
    if (!(await redis('SET', key, 'pending', 'NX', 'EX', 7 * 86400))) { results.push({ id: g.id, skipped: 'already posted' }); continue; }
    const post = buildGameday(g);
    try {
      const c = await graph(`/me/threads?media_type=TEXT&text=${encodeURIComponent(post.text)}&poll_attachment=${encodeURIComponent(JSON.stringify(post.poll))}&topic_tag=NFL&access_token=${tok}`, 'POST');
      // Publish only once Meta has processed the container (see lib/publish.js).
      const pub = await threadsPublish({ graph, tok, id: c.id, deadline, label: 'threads poll' });
      await redis('SET', key, String(pub.id), 'EX', 30 * 86400);
      await redis('HSET', 'threads:log', `gameday:${g.id}`, JSON.stringify({ id: pub.id, game: 'gameday' }));
      results.push({ id: g.id, ok: true, post: pub.id });
    } catch (e) {
      await redis('DEL', key);
      results.push({ id: g.id, error: e.message });
      if (RESEND_API_KEY && ALERT_EMAIL && await redis('SET', `gameday:alerted:${g.id}`, '1', 'NX', 'EX', 7 * 86400)) {
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from: 'PlayDraft Stats <onboarding@resend.dev>', to: ALERT_EMAIL, subject: `PlayDraft: game-day Threads poll failed (${g.label})`, html: alertHtml(`The game-day Threads poll for ${g.label} did not go out.`, e.message, { game: g.id, kickoff: g.kickoff, at: new Date().toISOString() }) }),
        }).catch(() => {});
      }
    }
  }
  return res.status(results.some(r => r.error) ? 500 : 200).json({ results });
}
