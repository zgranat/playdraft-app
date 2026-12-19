// Threads engagement robot for @playdraftgame (Vercel crons, 4pm and 10pm ET).
// Lets the Social Grower agent reply without a browser: the API finds posts,
// the agent writes replies into a file in the repo, and this code posts them.
//
// Each cron run does three things:
//   1. Inbox: collects public posts worth answering and stores them in Upstash:
//      replies to our recent posts, mentions of us, and the newest posts under
//      a few football topic tags (keyword search). Anyone can read the inbox at
//      /api/threads-repost?inbox=1 (public posts only, nothing private).
//   2. Replies: publishes the replies the agent queued in
//      public/social/reply-queue.json ({ "replies": [{ "to": "<post id>",
//      "text": "..." }] }). Safety: at most 12 a day and 6 a run, never twice
//      to the same post, no links, 500 characters max, never to our own posts.
//   3. Repost (4pm run only): reposts one player's shared game result a day
//      that mentions us (social proof). Never the same post twice.
//
// Permissions on the Threads token decide what works; each part records its
// own status (shown in the inbox), so a missing permission skips that part
// only: threads_read_replies (replies to us), threads_manage_mentions
// (mentions, repost), threads_keyword_search (tag search; until Meta approves
// it, search only returns our own posts), threads_manage_replies (publishing
// replies). No likes, follows or DMs here.
//
// ?inbox=1 returns the inbox. ?inbox=1&refresh=1 rebuilds it first (at most
// every 20 minutes). ?dry=1 shows what a run would do without posting.

import { threadsPublish } from '../lib/publish.js';

const GRAPH = 'https://graph.threads.net';
const SITE = 'https://www.playdraft.app';
const RESULT = /(HANDOFF|Four Downs|FOUR DOWNS|Start\/Sit|START\/SIT)/;
const ME = 'playdraftgame';
const TAGS = ['nflthreads', 'fantasyfootball', 'nfl'];
const DAILY_CAP = 12;
const RUN_CAP = 6;
const LINK = /(https?:\/\/|www\.|\.(com|app|net|org|io|gg|co)\b)/i;
const FIELDS = 'id,text,username,timestamp,permalink';

export default async function handler(req, res) {
  const deadline = Date.now() + 50000; // maxDuration is 60s
  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN } = process.env;
  const q = req.query || {};
  const dry = String(q.dry || '') === '1';
  const wantInbox = String(q.inbox || '') === '1';
  if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) return res.status(500).json({ error: 'Missing Upstash env' });
  const base = UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
  const redis = async (...cmd) => {
    const r = await fetch(base, { method: 'POST', headers: { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
    if (!r.ok) throw new Error(`upstash ${r.status}`);
    return (await r.json()).result;
  };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const hourET = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));

  try {
    let stored = null;
    try { stored = JSON.parse((await redis('GET', 'threads:token')) || 'null'); } catch {}
    // Pick up a new token from Vercel right away (same rule as threads-post.js:
    // the env token wins when it changed, swapped for a 60-day one if possible).
    const { THREADS_APP_SECRET, THREADS_ACCESS_SECRET } = process.env;
    const envTok = process.env.THREADS_ACCESS_TOKEN
      || (/^TH[A-Za-z0-9_-]{40,}$/.test(String(THREADS_ACCESS_SECRET || '').trim()) ? String(THREADS_ACCESS_SECRET).trim() : '');
    if (envTok && (!stored || stored.seed !== envTok.slice(-12))) {
      let token = envTok;
      if (THREADS_APP_SECRET) {
        try {
          const ex = await (await fetch(`${GRAPH}/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(THREADS_APP_SECRET)}&access_token=${encodeURIComponent(token)}`)).json();
          if (ex && ex.access_token) token = ex.access_token;
        } catch {}
      }
      stored = { token, at: Date.now(), seed: envTok.slice(-12) };
      await redis('SET', 'threads:token', JSON.stringify(stored));
    }
    if (!stored || !stored.token) return res.status(200).json({ skipped: 'no Threads token yet' });
    const tokenInfo = { since: new Date(stored.at || 0).toISOString(), matchesVercel: !!envTok && stored.seed === envTok.slice(-12) };
    const tok = encodeURIComponent(stored.token);
    const get = async (path) => {
      const r = await fetch(`${GRAPH}${path}${path.includes('?') ? '&' : '?'}access_token=${tok}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(JSON.stringify(j.error || j).slice(0, 200));
      return j;
    };

    if (wantInbox) {
      if (String(q.refresh || '') === '1' && (await redis('SET', 'threads:inbox:lock', '1', 'NX', 'EX', 1200))) {
        await refreshInbox(get, redis);
      }
      const inbox = JSON.parse((await redis('GET', 'threads:inbox')) || 'null') || { items: [], status: { note: 'not built yet' } };
      const sent = Number((await redis('GET', `threads:replies:${today}`)) || 0);
      const log = ((await redis('LRANGE', 'threads:replies:log', 0, 29)) || []).map(s => { try { return JSON.parse(s); } catch { return s; } });
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ ...inbox, token: tokenInfo, repliesToday: { sent, cap: DAILY_CAP }, recentReplies: log });
    }

    const out = {};
    out.inbox = await refreshInbox(get, redis);
    out.replies = await publishQueue({ get, redis, tok, today, dry, deadline });
    if (hourET >= 14 && hourET < 19) out.repost = await repostOne({ get, redis, tok, today, dry });
    return res.status(200).json(out);
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}

async function refreshInbox(get, redis) {
  const status = {};
  const items = new Map();
  const answered = new Set((await redis('SMEMBERS', 'threads:replied')) || []);
  const add = (p, kind) => {
    if (!p || !p.id || !p.text) return;
    if (String(p.username || '').toLowerCase() === ME) return;
    if (answered.has(p.id) || items.has(p.id)) return;
    items.set(p.id, { id: p.id, kind, username: p.username || '', text: String(p.text).slice(0, 500), timestamp: p.timestamp || '', permalink: p.permalink || '' });
  };

  // Replies to our posts from the last 4 days.
  try {
    const mine = await get(`/me/threads?fields=id,timestamp&limit=10`);
    const since = Date.now() - 4 * 86400000;
    let n = 0;
    for (const p of mine.data || []) {
      if (Date.parse(p.timestamp) < since) continue;
      const c = await get(`/${encodeURIComponent(p.id)}/conversation?fields=${FIELDS}&reverse=false`);
      for (const r of c.data || []) { add(r, 'reply_to_us'); n++; }
    }
    status.replies = `ok, ${n}`;
  } catch (e) { status.replies = `error ${e.message}`; }

  try {
    const m = await get(`/me/mentions?fields=${FIELDS}&limit=25`);
    for (const p of m.data || []) add(p, 'mention');
    status.mentions = `ok, ${(m.data || []).length}`;
  } catch (e) { status.mentions = `error ${e.message}`; }

  const tagStatus = [];
  for (const t of TAGS) {
    try {
      const s = await get(`/keyword_search?q=${encodeURIComponent(t)}&search_type=RECENT&search_mode=TAG&fields=${FIELDS}&limit=25`);
      for (const p of s.data || []) add(p, `tag:${t}`);
      tagStatus.push(`${t} ${(s.data || []).length}`);
    } catch (e) { tagStatus.push(`${t} error ${e.message}`); }
  }
  status.tags = tagStatus.join('; ');

  const list = [...items.values()].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp))).slice(0, 80);
  const inbox = { updatedAt: new Date().toISOString(), status, items: list };
  await redis('SET', 'threads:inbox', JSON.stringify(inbox), 'EX', 3 * 86400);
  return { status, items: list.length };
}

async function publishQueue({ get, redis, tok, today, dry, deadline }) {
  let queue = [];
  try {
    const r = await fetch(`${SITE}/social/reply-queue.json`, { cache: 'no-store' });
    if (r.ok) queue = ((await r.json()) || {}).replies || [];
  } catch {}
  if (!queue.length) return { skipped: 'queue empty' };
  const sentToday = Number((await redis('GET', `threads:replies:${today}`)) || 0);
  const done = [];
  const refused = [];
  for (const item of queue) {
    if (done.length >= RUN_CAP || sentToday + done.length >= DAILY_CAP) break;
    const to = String(item.to || '');
    const text = String(item.text || '').trim();
    if (!/^\d+$/.test(to)) { refused.push({ to, why: 'bad post id' }); continue; }
    if (!text || text.length > 500) { refused.push({ to, why: 'empty or over 500 chars' }); continue; }
    if (LINK.test(text)) { refused.push({ to, why: 'contains a link' }); continue; }
    if (await redis('SISMEMBER', 'threads:replied', to)) continue;
    if (dry) { done.push({ to, text, dry: true }); continue; }
    // Claim the target first so a retried run can never reply twice.
    if (!(await redis('SET', `threads:replying:${to}`, '1', 'NX', 'EX', 86400))) continue;
    try {
      const params = new URLSearchParams({ media_type: 'TEXT', text, reply_to_id: to, access_token: decodeURIComponent(tok) });
      const c = await fetch(`${GRAPH}/me/threads`, { method: 'POST', body: params });
      const cj = await c.json().catch(() => ({}));
      if (!c.ok || cj.error || !cj.id) throw new Error(JSON.stringify(cj.error || cj).slice(0, 200));
      // Publish only once Meta has processed the reply (see lib/publish.js).
      const graph = async (pathAndQuery, method = 'GET') => {
        const r = await fetch(`${GRAPH}${pathAndQuery}`, { method });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j.error) throw new Error(JSON.stringify(j.error || j).slice(0, 400));
        return j;
      };
      const pj = await threadsPublish({ graph, tok, id: cj.id, deadline: Math.min(deadline, Date.now() + 20000), label: 'threads reply' });
      await redis('SADD', 'threads:replied', to);
      await redis('INCR', `threads:replies:${today}`);
      await redis('EXPIRE', `threads:replies:${today}`, 3 * 86400);
      await redis('LPUSH', 'threads:replies:log', JSON.stringify({ at: new Date().toISOString(), to, id: pj.id, text }));
      await redis('LTRIM', 'threads:replies:log', 0, 99);
      done.push({ to, id: pj.id });
    } catch (e) {
      await redis('DEL', `threads:replying:${to}`);
      refused.push({ to, why: e.message });
      await redis('SET', 'threads:replies:status', `${today} ${e.message}`, 'EX', 30 * 86400);
      if (/permission|OAuth|scope/i.test(e.message)) break;
    }
  }
  return { sent: done, refused };
}

async function repostOne({ get, redis, tok, today, dry }) {
  let j;
  try { j = await get(`/me/mentions?fields=id,text,username,timestamp,media_type&limit=25`); }
  catch (e) {
    await redis('SET', 'threads:repost:status', `${today} ${e.message}`, 'EX', 30 * 86400);
    return { skipped: 'no mentions permission or mentions unavailable', detail: e.message };
  }
  const candidates = (j.data || []).filter(m => m.text && RESULT.test(m.text) && String(m.username || '').toLowerCase() !== ME);
  await redis('SET', 'threads:repost:status', `${today} ok, ${candidates.length} result mention(s)`, 'EX', 30 * 86400);
  let pick = null;
  for (const m of candidates) {
    if (!(await redis('SISMEMBER', 'threads:reposted', m.id))) { pick = m; break; }
  }
  if (dry) return { mentions: (j.data || []).length, candidates: candidates.length, pick };
  if (!pick) return { skipped: 'no new shared result' };
  if (!(await redis('SET', `threads:repost:${today}`, pick.id, 'NX', 'EX', 2 * 86400))) return { skipped: 'already reposted today' };
  const rr = await fetch(`${GRAPH}/${encodeURIComponent(pick.id)}/repost?access_token=${tok}`, { method: 'POST' });
  const rj = await rr.json().catch(() => ({}));
  if (!rr.ok || rj.error) {
    await redis('DEL', `threads:repost:${today}`);
    return { error: JSON.stringify(rj.error || rj).slice(0, 300) };
  }
  await redis('SADD', 'threads:reposted', pick.id);
  return { ok: true, reposted: pick.id, from: pick.username };
}
