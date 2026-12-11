// Reposts one player's shared result a day on @playdraftgame (Vercel cron,
// ~4pm ET). The games' "Post to Threads" buttons add @playdraftgame to the
// result text, so shared results show up as mentions; this picks the newest
// one that is a real game result (Four Downs, Start/Sit or Handoff text) and
// reposts it. Social proof for the feed, and a small reward for sharing.
//
// Safe by design: at most one repost a day, never the same post twice, only
// posts that mention us with a game result in them. No replies, likes or DMs.
//
// Reading mentions needs the threads_manage_mentions permission on the token.
// If the token lacks it, the run returns { skipped: 'no mentions permission' }
// and does nothing else (no alert email: it is not a failure of the daily
// posts). ?dry=1 shows what it would repost.

const GRAPH = 'https://graph.threads.net';
const RESULT = /(HANDOFF|Four Downs|FOUR DOWNS|Start\/Sit|START\/SIT)/;

export default async function handler(req, res) {
  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN } = process.env;
  const dry = String((req.query || {}).dry || '') === '1';
  if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) return res.status(500).json({ error: 'Missing Upstash env' });
  const base = UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
  const redis = async (...cmd) => {
    const r = await fetch(base, { method: 'POST', headers: { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
    if (!r.ok) throw new Error(`upstash ${r.status}`);
    return (await r.json()).result;
  };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

  try {
    let stored = null;
    try { stored = JSON.parse((await redis('GET', 'threads:token')) || 'null'); } catch {}
    if (!stored || !stored.token) return res.status(200).json({ skipped: 'no Threads token yet' });
    const tok = encodeURIComponent(stored.token);

    const r = await fetch(`${GRAPH}/me/mentions?fields=id,text,username,timestamp,media_type&limit=25&access_token=${tok}`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) {
      const msg = JSON.stringify(j.error || j).slice(0, 300);
      await redis('SET', 'threads:repost:status', `${today} ${msg}`, 'EX', 30 * 86400);
      return res.status(200).json({ skipped: 'no mentions permission or mentions unavailable', detail: msg });
    }
    const mine = new Set(['playdraftgame']);
    const candidates = (j.data || []).filter(m => m.text && RESULT.test(m.text) && !mine.has(String(m.username || '').toLowerCase()));
    await redis('SET', 'threads:repost:status', `${today} ok, ${candidates.length} result mention(s)`, 'EX', 30 * 86400);
    let pick = null;
    for (const m of candidates) {
      if (!(await redis('SISMEMBER', 'threads:reposted', m.id))) { pick = m; break; }
    }
    if (dry) return res.status(200).json({ mentions: (j.data || []).length, candidates: candidates.length, pick });
    if (!pick) return res.status(200).json({ skipped: 'no new shared result' });
    if (!(await redis('SET', `threads:repost:${today}`, pick.id, 'NX', 'EX', 2 * 86400))) return res.status(200).json({ skipped: 'already reposted today' });

    const rr = await fetch(`${GRAPH}/${encodeURIComponent(pick.id)}/repost?access_token=${tok}`, { method: 'POST' });
    const rj = await rr.json().catch(() => ({}));
    if (!rr.ok || rj.error) {
      await redis('DEL', `threads:repost:${today}`);
      return res.status(500).json({ error: JSON.stringify(rj.error || rj).slice(0, 300) });
    }
    await redis('SADD', 'threads:reposted', pick.id);
    return res.status(200).json({ ok: true, reposted: pick.id, from: pick.username });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
