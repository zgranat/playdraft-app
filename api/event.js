import { upstash } from '../lib/metrics.js';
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
  // Pick from four (called Rookie until Dec 31, 2026): made a pick, and solved a board with a pick.
  'handoff_rookie', 'handoff_rookie_win',
  // Tapped "Copy for Reddit" on any Handoff result; not counted as a share.
  'handoff_reddit',
  // Return hooks: tapped "play next" on a result screen (src/NextUp.js), and
  // Handoff's game-day bonus pair (#/handoff?a=..&b=..) opened / first guess / solved.
  'nextup_startsit', 'nextup_fourdowns', 'nextup_handoff', 'bonus_open', 'bonus_start', 'bonus_win', 'bonus_loss', 'bonus_share',
  // "Add to home screen" line under Today's three: tapped it, and installed (Android).
  'a2hs_tap', 'a2hs_installed',
  // Return and share loops (src/daily.js, src/NextUp.js, App.js): finished a
  // game while on a 2+ day PlayDraft streak, added the calendar reminder,
  // arrived from that reminder, shared the whole day's card, and arrived
  // from any shared result link.
  'streak_on', 'cal_add', 'cal_open', 'day_share', 'share_open',
  // Game to game: tapped from one game's result screen into another
  // (go_<from>_<to>; ss = Start/Sit, fd = Four Downs, ho = Handoff).
  'go_ss_fd', 'go_ss_ho', 'go_fd_ss', 'go_fd_ho', 'go_ho_ss', 'go_ho_fd',
  // Reminder ask at the finish moment (FinishAsk in src/NextUp.js), by the
  // game whose result screen showed it (fd / ss / ho): shown, set a calendar
  // reminder, signed up by email; and dismissed. fd_subscribe = the email box
  // at the bottom of Four Downs' result (Start/Sit and Handoff already send
  // lineup_subscribe and handoff_subscribe).
  'rem_shown_fd', 'rem_shown_ss', 'rem_shown_ho', 'rem_cal_fd', 'rem_cal_ss', 'rem_cal_ho',
  'rem_mail_fd', 'rem_mail_ss', 'rem_mail_ho', 'rem_cal_home', 'rem_mail_home', 'rem_x', 'fd_subscribe',
  // Tapped "Add to Discord" on playdraft.app/discord (public/discord.html),
  // and the "Add PlayDraft to your league's Discord" line on result screens.
  'discord_add', 'discord_line',
  // Friend links on team Handoffs (src/friend.js): opened the team list, sent
  // a friend their team's puzzle, arrived from one, and finished it.
  'friend_tap', 'friend_send', 'friend_open', 'friend_finish',
  // Replays of a team Handoff ("Run it back"), kept out of bonus_*: cleared the
  // board mid-game, tapped it on a result, finished a replay, shared from one.
  'replay_midgame', 'replay_tap', 'replay_finish', 'replay_share',
  // Sent the finished route's picture from the icon on the card (not counted as
  // a share), and arrived from the address printed on that card.
  'route_save', 'route_open',
  // Tapped today's daily Handoff on a team board's result.
  'bonus_next']);
// Who tried, their guesses and who got stuck, per board (src/tries.js). Also added up
// in one hash per day (try:<day>), so the dashboard reads them all at once.
const TRY_STEPS = ['open', 'on', 'look', 'wake', ...['g', 'w', 'l'].flatMap(k => [1, 2, 3, 4, 5, 6, 7, 8].map(n => k + n))];
const TRY_TYPES = new Set([
  ...['fd', 'ss', 'ho_type', 'ho_pick', 'tm_type', 'tm_pick'].flatMap(b => TRY_STEPS.map(s => `try_${b}_${s}`)),
  ...['ho_type', 'tm_type'].flatMap(b => ['sw', 'sw0', 'swg', 'sww'].map(s => `try_${b}_${s}`)),
  // so: used Start over before finishing (Handoff), so a win after it can be told apart.
  ...['ho_type', 'ho_pick', 'tm_type', 'tm_pick'].map(b => `try_${b}_so`),
]);
const ALLOWED = new Set([...DAILY_TYPES, ...COMPARE_TYPES, ...TRY_TYPES]);
// Finishing a game, per game. Credited to the player's first-touch source so
// an ad variant can be judged on finished games, not clicks.
const FINISH_GAME = { win: 'fourdowns', loss: 'fourdowns', lineup_win: 'startsit', lineup_loss: 'startsit', lineup_push: 'startsit',
  handoff_win: 'handoff', handoff_loss: 'handoff', bonus_win: 'handoff', bonus_loss: 'handoff' };
const START_GAME = { start: 'fourdowns', lineup_start: 'startsit', handoff_start: 'handoff' };
// The first game a new visitor opens, for "3-day return by first game".
const OPEN_GAME = { fd_open: 'fd', lineup_open: 'ss', handoff_open: 'ho' };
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

    if (type === 'feedback') return res.status(200).json(await saveFeedback(body, anonId));
    if (type === 'time') return res.status(200).json(await saveTime(body, anonId));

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
    const addBody = await addRes.text();
    if (!addRes.ok) {
      return res.status(200).json({ ok: false, upstashStatus: addRes.status, upstashBody: addBody.slice(0, 300) });
    }
    let added = 0;
    try { added = JSON.parse(addBody).result; } catch {}

    // Expire after 45 days, matching the visitor keys.
    await fetch(`${base}/expire/${encodeURIComponent(key)}/3888000`, { headers });

    if (TRY_TYPES.has(type) && added === 1) {
      const tryKey = `try:${today}`;
      await fetch(`${base}/hincrby/${encodeURIComponent(tryKey)}/${type.slice(4)}/1`, { headers });
      await fetch(`${base}/expire/${encodeURIComponent(tryKey)}/3888000`, { headers });
    }

    // Finishes by source and game: counted once per player per game per day
    // (only when the SADD above added a new member, so replays don't inflate).
    if (FINISH_GAME[type]) {
      if (added === 1) {
        const finKey = `src:finish:${today}`;
        const field = `${FINISH_GAME[type]}|${cleanSrc(body.src)}`;
        await fetch(`${base}/hincrby/${encodeURIComponent(finKey)}/${encodeURIComponent(field)}/1`, { headers });
        await fetch(`${base}/expire/${encodeURIComponent(finKey)}/3888000`, { headers });
      }
    }

    // First game opened by a new visitor: fg:who:<day> maps id -> game (the
    // first one only), fg:new:<day> counts them by game. api/track.js reads
    // fg:who:<first-seen day> when that visitor comes back within 3 days and
    // bumps fg:ret3 / fg:ret1, so return rate can be split by first game.
    // New = first seen today, or not recorded by api/track.js yet (the open
    // event can land first) and not an old visitor from before first-seen
    // dates existed.
    if (OPEN_GAME[type] && added === 1 && anonId !== 'unknown') {
      const pipe = async (cmds) => {
        const r = await fetch(`${base}/pipeline`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(cmds) });
        return r.ok ? (await r.json()).map(x => x.result) : [];
      };
      const [first, seen] = await pipe([['HGET', 'visitors:first', anonId], ['SISMEMBER', 'visitors:all', anonId]]);
      if (first === today || (!first && Number(seen) !== 1)) {
        const who = `fg:who:${today}`;
        const [set] = await pipe([['HSETNX', who, anonId, OPEN_GAME[type]], ['EXPIRE', who, '3888000']]);
        if (Number(set) === 1) await pipe([['HINCRBY', `fg:new:${today}`, OPEN_GAME[type], '1'], ['EXPIRE', `fg:new:${today}`, '3888000']]);
      }
    }

    // Game starts by source and game, the same way, so each growth channel's
    // funnel (visitors -> starts -> finishes) can be read on /stats.
    if (START_GAME[type] && added === 1) {
      const stKey = `src:start:${today}`;
      const field = `${START_GAME[type]}|${cleanSrc(body.src)}`;
      await fetch(`${base}/hincrby/${encodeURIComponent(stKey)}/${encodeURIComponent(field)}/1`, { headers });
      await fetch(`${base}/expire/${encodeURIComponent(stKey)}/3888000`, { headers });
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

// ---- Handoff solve times (src/tries.js), measurement only ----
// One entry per player per board per day, kept as a list per day
// (time:log:<day>, newest first, at most 3000, 45 days) of JSON
// {b, won, s, w, l, g}: b board (ho_type, ho_pick, tm_type, tm_pick), s active
// seconds from first touch to finish (idle and off-screen time left out), w
// wall-clock seconds, l active seconds for each link, g guesses. Read by
// lib/times.js (/api/daily-stats?feed=1&times=1).
const TIME_BOARDS = new Set(['ho_type', 'ho_pick', 'tm_type', 'tm_pick']);
const secs = x => Math.max(0, Math.min(86400, Math.round(Number(x) || 0)));
export function cleanTime(body) {
  const b = String(body.board || '');
  if (!TIME_BOARDS.has(b)) return null;
  const l = Array.isArray(body.l) ? body.l.slice(0, 8).map(secs) : [];
  return { b, won: body.won === true, s: secs(body.s), w: secs(body.w), l, g: Math.max(0, Math.min(99, Math.round(Number(body.g) || 0))) };
}
async function saveTime(body, anonId) {
  const e = cleanTime(body || {});
  if (!e) return { ok: false, reason: 'bad board' };
  if (anonId === 'unknown') return { ok: false, reason: 'no id' };
  const pipe = upstash();
  if (!pipe) return { ok: false, reason: 'not configured' };
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const [added] = await pipe([['SADD', `time:seen:${d}`, `${e.b}:${anonId}`], ['EXPIRE', `time:seen:${d}`, '3888000']]);
  if (Number(added) !== 1) return { ok: true, dup: true };
  await pipe([['LPUSH', `time:log:${d}`, JSON.stringify(e)], ['LTRIM', `time:log:${d}`, '0', '2999'], ['EXPIRE', `time:log:${d}`, '3888000']]);
  return { ok: true };
}

// ---- Player feedback (src/Feedback.js) ----
// Kept as a capped Upstash list, newest first: feedback:log holds JSON lines
// {t, d, game, rating, text, src, new}. The daily stats email, the /stats
// feed and the weekly Analyst agent read it (lib/metrics.js readFeedback).
// Free text is stored as typed (trimmed, 500 chars max) and escaped wherever
// it is shown. At most 6 entries per player per day, so one person can't
// flood it.
const FB_GAMES = new Set(['fourdowns', 'startsit', 'handoff', 'home']);
const FB_RATINGS = new Set(['up', 'meh', 'down', 'none']);
const FEEDBACK_KEY = 'feedback:log';

async function saveFeedback(body, anonId) {
  const game = FB_GAMES.has(body.game) ? body.game : 'home';
  const rating = FB_RATINGS.has(body.rating) ? body.rating : 'none';
  const text = String(body.text || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 500);
  if (rating === 'none' && !text) return { ok: false, reason: 'empty' };

  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN } = process.env;
  const base = UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const pipe = async (cmds) => {
    const r = await fetch(`${base}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmds),
    });
    if (!r.ok) throw new Error(`upstash ${r.status}`);
    return (await r.json()).map(x => x.result);
  };

  const rlKey = `fb:rl:${today}:${String(anonId).slice(0, 64)}`;
  const [count, , isNew] = await pipe([['INCR', rlKey], ['EXPIRE', rlKey, '172800'], ['SISMEMBER', `visitors:new:${today}`, anonId]]);
  if (Number(count) > 6) return { ok: false, reason: 'limit' };

  const entry = { t: new Date().toISOString(), d: today, game, rating, text, src: cleanSrc(body.src), new: Number(isNew) === 1 };
  await pipe([
    ['LPUSH', FEEDBACK_KEY, JSON.stringify(entry)],
    ['LTRIM', FEEDBACK_KEY, '0', '999'],
    // Per-day counts: taps by rating, plus written comments. A comment follows
    // its own tap (src/Feedback.js), so it counts as 'text', not a second tap.
    ['HINCRBY', `fb:day:${today}`, text ? 'text' : rating, '1'],
    ['EXPIRE', `fb:day:${today}`, '3888000'],
  ]);
  return { ok: true };
}
