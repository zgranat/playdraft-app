// Records a gameplay event (start / win / loss / share) for the daily
// puzzle, plus per-game events for Start/Sit and Handoff.
// Events are Redis SETs keyed by day (one count per person per day).
const DAILY_TYPES = new Set(['start', 'win', 'loss', 'share']);
// Per-game comparison. fd_open = opened Four Downs; lineup_* = Start/Sit
// (open, lock in a lineup, beat/lose/push with the House, share). Bucketed by day
// like the daily Four Downs events.
const COMPARE_TYPES = new Set(['fd_open', 'lineup_open', 'lineup_start', 'lineup_win', 'lineup_loss', 'lineup_push', 'lineup_share', 'lineup_challenge', 'lineup_subscribe',
  // Handoff (off-season connections game): opened, first guess, finished, finished at par, shared, used a Coach's tip.
  'handoff_open', 'handoff_start', 'handoff_win', 'handoff_loss', 'handoff_par', 'handoff_share', 'handoff_subscribe', 'handoff_hint',
  // Rookie mode (pick from four): made a Rookie pick, and solved a Rookie board.
  'handoff_rookie', 'handoff_rookie_win',
  // Return hooks: tapped "play next" on a result screen (src/NextUp.js), and
  // Handoff's game-day bonus pair (#/handoff?a=..&b=..) opened / solved.
  'nextup_startsit', 'nextup_fourdowns', 'nextup_handoff', 'bonus_open', 'bonus_win', 'bonus_loss', 'bonus_share',
  // "Add to home screen" line under Today's three: tapped it, and installed (Android).
  'a2hs_tap', 'a2hs_installed',
  // Return and share loops (src/daily.js, src/NextUp.js, App.js): finished a
  // game while on a 2+ day PlayDraft streak, added the calendar reminder,
  // arrived from that reminder, shared the whole day's card, and arrived
  // from any shared result link.
  'streak_on', 'cal_add', 'cal_open', 'day_share', 'share_open']);
const ALLOWED = new Set([...DAILY_TYPES, ...COMPARE_TYPES]);
// Finishing a game, per game. Credited to the player's first-touch source so
// an ad variant can be judged on finished games, not clicks.
const FINISH_GAME = { win: 'fourdowns', loss: 'fourdowns', lineup_win: 'startsit', lineup_loss: 'startsit', lineup_push: 'startsit',
  handoff_win: 'handoff', handoff_loss: 'handoff', bonus_win: 'handoff', bonus_loss: 'handoff' };
const cleanSrc = s => String(s || 'unknown').toLowerCase().replace(/[^a-z0-9._/-]/g, '').slice(0, 60) || 'unknown';

// Only real players on the live site count. Preview and dev deployments, and
// old-style headless Chrome (which says so in its user agent), are ignored.
const notCounted = req => (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production')
  || /HeadlessChrome/i.test(String(req.headers['user-agent'] || ''));

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (notCounted(req)) return res.status(200).json({ ok: false, reason: 'not counted' });

  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN } = process.env;
  if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) {
    return res.status(200).json({ ok: false, reason: 'not configured' });
  }

  try {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { body = {}; }
    }
    const type = body && body.type;
    const anonId = (body && body.id) || 'unknown';
    const wrong = Number.isFinite(body && body.wrong) ? body.wrong : null;

    if (!ALLOWED.has(type)) {
      return res.status(200).json({ ok: false, reason: 'bad type' });
    }

    // Eastern Time, matching api/track.js so the day boundary lines up
    // with the daily puzzle reset.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
    const bucket = today;
    const key = `evt:${type}:${bucket}`;

    const base = UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
    const headers = { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}` };

    const addRes = await fetch(
      `${base}/sadd/${encodeURIComponent(key)}/${encodeURIComponent(anonId)}`,
      { headers }
    );
    if (!addRes.ok) {
      const addBody = await addRes.text();
      return res.status(200).json({ ok: false, upstashStatus: addRes.status, upstashBody: addBody.slice(0, 300) });
    }

    // Expire after 45 days, matching the visitor keys.
    await fetch(`${base}/expire/${encodeURIComponent(key)}/3888000`, { headers });

    // Finishes by source and game: counted once per player per game per day
    // (only when the SADD above added a new member, so replays don't inflate).
    if (FINISH_GAME[type]) {
      let added = 0;
      try { added = JSON.parse(await addRes.text()).result; } catch {}
      if (added === 1) {
        const finKey = `src:finish:${today}`;
        const field = `${FINISH_GAME[type]}|${cleanSrc(body.src)}`;
        await fetch(`${base}/hincrby/${encodeURIComponent(finKey)}/${encodeURIComponent(field)}/1`, { headers });
        await fetch(`${base}/expire/${encodeURIComponent(finKey)}/3888000`, { headers });
      }
    }

    // Which share button was used (sheet / sms / whatsapp / copy), per day.
    const via = String((body && body.via) || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 12);
    if (type === 'lineup_share' && via) {
      const viaKey = `share:via:${today}`;
      await fetch(`${base}/hincrby/${encodeURIComponent(viaKey)}/${via}/1`, { headers });
      await fetch(`${base}/expire/${encodeURIComponent(viaKey)}/3888000`, { headers });
    }

    // For Four Downs finishers (win/loss), also roll up wrong-guess
    // count and clean-game rate. wrongsum is a plain counter (not a set) so
    // it can be divided by the finisher count to get an average.
    if ((type === 'win' || type === 'loss') && wrong !== null) {
      const sumKey = `evt:wrongsum:${bucket}`;
      await fetch(`${base}/incrby/${encodeURIComponent(sumKey)}/${wrong}`, { headers });
      await fetch(`${base}/expire/${encodeURIComponent(sumKey)}/3888000`, { headers });

      if (type === 'win' && wrong === 0) {
        const cleanKey = `evt:clean:${bucket}`;
        await fetch(`${base}/sadd/${encodeURIComponent(cleanKey)}/${encodeURIComponent(anonId)}`, { headers });
        await fetch(`${base}/expire/${encodeURIComponent(cleanKey)}/3888000`, { headers });
      }
    }

    return res.status(200).json({ ok: true, key });
  } catch (err) {
    return res.status(200).json({ ok: false, error: String(err).slice(0, 300) });
  }
}
