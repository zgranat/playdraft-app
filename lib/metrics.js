// Per-day metrics for the stats dashboard (api/stats.js, public/stats.html).
// Reads the same Upstash keys as api/daily-stats.js. Those keys expire after
// 45 days, so every finished day is also saved as a snapshot (snap:day:<date>,
// no expiry) by the daily stats cron and by the dashboard itself. That keeps
// the history growing past 45 days without anyone doing anything.

import { createHash } from 'crypto';

export const DAU_GOAL = 50;

// The dashboard's key: STATS_KEY if set, else derived from the Upstash token,
// so it works with no new setting and stays secret (the repo is public). The
// daily stats email carries a link with it; the page remembers it after that.
export function statsKey() {
  if (process.env.STATS_KEY) return process.env.STATS_KEY;
  const t = process.env.UPSTASH_REDIS_REST_TOKEN;
  return t ? createHash('sha256').update(`playdraft-stats:${t}`).digest('hex').slice(0, 24) : '';
}
export const dashboardUrl = () => `https://www.playdraft.app/stats#key=${statsKey()}`;
export const SNAP_PREFIX = 'snap:day:';
export const LIVE_DAYS = 44; // keys live 45 days; stay a day inside that

const GAME_EVENTS = {
  fd: { open: 'fd_open', start: 'start', win: ['win'], finish: ['win', 'loss'], share: 'share' },
  ss: { open: 'lineup_open', start: 'lineup_start', win: ['lineup_win'], finish: ['lineup_win', 'lineup_loss', 'lineup_push'], share: 'lineup_share' },
  ho: { open: 'handoff_open', start: 'handoff_start', win: ['handoff_win'], finish: ['handoff_win', 'handoff_loss'], share: 'handoff_share' },
};
// Handoff's bonus boards (game-day pairs and team pages like /t/broncos). Their
// opens and starts already count in handoff_open / handoff_start, but finishes
// and shares have their own events, so liveDays adds those to Handoff's totals
// (as the stats email does) and also reports the boards alone as `bonus`.
// solveReturn keeps using GAME_EVENTS only: it judges the dailies.
const BONUS_TYPES = ['bonus_open', 'bonus_start', 'bonus_win', 'bonus_loss', 'bonus_share'];
const TYPES = [...new Set([...Object.values(GAME_EVENTS).flatMap(g => [g.open, g.start, g.share, ...g.finish]), ...BONUS_TYPES])];
const OPEN_KEYS = ['fd_open', 'lineup_open', 'handoff_open'];
// Return and share loops (src/daily.js, src/NextUp.js): one count per player per day.
// go_<from>_<to>: tapped from one game's result screen into another.
// rem_*: the reminder ask at the finish moment, by game (src/NextUp.js
// FinishAsk); *_subscribe: the email box lower on each game's result screen.
export const LOOP_TYPES = ['streak_on', 'cal_add', 'cal_open', 'day_share', 'share_open', 'handoff_reddit',
  'go_ss_fd', 'go_ss_ho', 'go_fd_ss', 'go_fd_ho', 'go_ho_ss', 'go_ho_fd',
  'rem_shown_fd', 'rem_shown_ss', 'rem_shown_ho', 'rem_cal_fd', 'rem_cal_ss', 'rem_cal_ho',
  'rem_mail_fd', 'rem_mail_ss', 'rem_mail_ho', 'rem_cal_home', 'rem_mail_home', 'rem_x', 'fd_subscribe', 'lineup_subscribe', 'handoff_subscribe',
  // Friend links on team Handoffs (src/friend.js).
  'friend_tap', 'friend_send', 'friend_open', 'friend_finish',
  // Team Handoff replays; never part of bonus or Handoff totals.
  'replay_midgame', 'replay_tap', 'replay_finish', 'replay_share',
  // Saved the finished route as a picture, and arrived from the address on it;
  // never part of the share totals.
  'route_save', 'route_open',
  // Tapped today's daily Handoff on a team board's result.
  'bonus_next'];

export const etDay = (daysAgo, from = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' })
  .format(new Date(from - daysAgo * 86400000));

export function upstash() {
  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN } = process.env;
  if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) return null;
  const base = UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
  return async (cmds) => {
    if (!cmds.length) return [];
    const r = await fetch(`${base}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmds),
    });
    if (!r.ok) throw new Error(`upstash pipeline ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return (await r.json()).map(x => x.result);
  };
}

const hashOf = (arr) => {
  const out = {};
  for (let i = 0; i + 1 < (arr || []).length; i += 2) out[arr[i]] = Number(arr[i + 1]) || 0;
  return out;
};

// Metrics for each date, read from the live (expiring) keys.
export async function liveDays(pipe, dates) {
  const per = 4 + TYPES.length + LOOP_TYPES.length + 12;
  const cmds = [];
  for (const d of dates) {
    cmds.push(['SCARD', `visitors:${d}`], ['SCARD', `visitors:new:${d}`], ['SCARD', `visitors:returning:${d}`],
      ['SUNION', ...OPEN_KEYS.map(t => `evt:${t}:${d}`)]);
    for (const t of TYPES) cmds.push(['SCARD', `evt:${t}:${d}`]);
    for (const t of LOOP_TYPES) cmds.push(['SCARD', `evt:${t}:${d}`]);
    cmds.push(['HGETALL', `src:new:${d}`], ['HGETALL', `src:returning:${d}`], ['HGETALL', `src:finish:${d}`],
      ['HGETALL', `src:ret3:${d}`], ['EXISTS', `visitors:${d}`], ['HGETALL', `fb:day:${d}`],
      ['HGETALL', `src:start:${d}`], ['HGETALL', `src:ret1:${d}`],
      ['HGETALL', `fg:new:${d}`], ['HGETALL', `fg:ret3:${d}`], ['HGETALL', `fg:ret1:${d}`],
      ['HGETALL', `try:${d}`]);
  }
  const out = await pipe(cmds);
  const solve = await solveReturn(pipe, dates);
  return dates.map((d, k) => {
    const o = out.slice(k * per, (k + 1) * per);
    const ev = {};
    TYPES.forEach((t, i) => { ev[t] = Number(o[4 + i]) || 0; });
    const loops = {};
    LOOP_TYPES.forEach((t, i) => { loops[t] = Number(o[4 + TYPES.length + i]) || 0; });
    const j = 4 + TYPES.length + LOOP_TYPES.length;
    const games = {};
    for (const [g, e] of Object.entries(GAME_EVENTS)) {
      games[g] = {
        opened: ev[e.open], started: ev[e.start], shared: ev[e.share],
        finished: e.finish.reduce((a, t) => a + ev[t], 0), won: e.win.reduce((a, t) => a + ev[t], 0),
      };
    }
    const bonus = {
      opened: ev.bonus_open, started: ev.bonus_start, shared: ev.bonus_share,
      finished: ev.bonus_win + ev.bonus_loss, won: ev.bonus_win,
    };
    for (const k of ['finished', 'won', 'shared']) games.ho[k] += bonus[k];
    return {
      d, visitors: Number(o[0]) || 0, new: Number(o[1]) || 0, returning: Number(o[2]) || 0,
      dau: (o[3] || []).length, games, bonus, loops,
      srcNew: hashOf(o[j]), srcReturning: hashOf(o[j + 1]), srcFinish: hashOf(o[j + 2]), back3: hashOf(o[j + 3]),
      hasData: Number(o[j + 4]) === 1,
      // Feedback box (src/Feedback.js): taps by rating (up/meh/down) and written comments (text).
      fb: hashOf(o[j + 5]),
      // By source, from Dec 19, 2026 (lib/channels.js): game starts keyed
      // "<game>|<source>", and next-day return of this day's new visitors.
      srcStart: hashOf(o[j + 6]), back1: hashOf(o[j + 7]),
      // By first game opened (fd / ss / ho), from Dec 22, 2026: new visitors,
      // and how many of them came back within 3 days / the next day.
      fgNew: hashOf(o[j + 8]), fgBack3: hashOf(o[j + 9]), fgBack1: hashOf(o[j + 10]),
      // Who tried and their guesses, by board and step (src/tries.js).
      tries: hashOf(o[j + 11]),
      // By game: finishers who won / didn't, and how many came back within 3 days.
      solve: solve[k],
    };
  });
}

// Solved vs not solved, and who came back. For each day and game, everyone who
// finished that day's daily, split by whether they won it, and how many of each
// visited again within the next 3 days. New and returning players both count.
// Worked out from the per-day id sets that already exist, so it reaches back
// 45 days. Handoff's game-day bonus pairs are left out: this judges the dailies.
export async function solveReturn(pipe, dates) {
  const after = d => [1, 2, 3].map(n => etDay(-n, Date.parse(`${d}T12:00:00Z`)));
  const games = Object.entries(GAME_EVENTS);
  const visitDays = [...new Set(dates.flatMap(after))];
  const cmds = visitDays.map(d => ['SMEMBERS', `visitors:${d}`]);
  for (const d of dates) for (const [, e] of games) {
    cmds.push(['SUNION', ...e.win.map(t => `evt:${t}:${d}`)], ['SUNION', ...e.finish.map(t => `evt:${t}:${d}`)]);
  }
  const out = await pipe(cmds);
  const visits = Object.fromEntries(visitDays.map((d, i) => [d, new Set(out[i] || [])]));
  let i = visitDays.length;
  return dates.map(d => {
    const back = id => after(d).some(x => visits[x].has(id));
    const row = {};
    for (const [g] of games) {
      const won = new Set(out[i++] || []), fin = (out[i++] || []).filter(id => id !== 'unknown');
      const w = fin.filter(id => won.has(id)), l = fin.filter(id => !won.has(id));
      row[g] = { won: w.length, wonBack: w.filter(back).length, lost: l.length, lostBack: l.filter(back).length };
    }
    return row;
  });
}

// Who tried and who got stuck (src/tries.js), added up over days of `tries`
// counts. A try is any touch of the puzzle. Difficulty is solved / tried, so
// people who gave up count; people who only looked (15 seconds, touched
// nothing) and people who left right away are kept apart.
// public/stats.html has the same sums.
export function tryRows(list) {
  const n = (boards, step) => list.reduce((t, x) => t + boards.reduce((a, b) => a + (Number((x || {})[`${b}_${step}`]) || 0), 0), 0);
  const row = (name, ...boards) => {
    const at = k => [1, 2, 3, 4, 5, 6, 7, 8].map(i => n(boards, k + i));
    const g = at('g'), won = at('w'), lost = at('l'), tried = n(boards, 'on');
    const total = a => a.reduce((x, y) => x + y, 0);
    return {
      name, opened: n(boards, 'open'), tried, looked: n(boards, 'look') - n(boards, 'wake'),
      guessed: g[0], solved: total(won), lost: total(lost), quit: tried - total(won) - total(lost),
      // By number of guesses, 0 to 8 or more: where people solve, lose and quit.
      byGuess: [{ quit: tried - g[0], solved: 0, lost: 0 },
        ...g.map((v, i) => ({ quit: v - (g[i + 1] || 0) - won[i] - lost[i], solved: won[i], lost: lost[i] }))],
    };
  };
  const box = ['ho_type', 'tm_type'];
  return {
    games: [row('Handoff daily', 'ho_type', 'ho_pick'), row('Handoff team and game-day', 'tm_type', 'tm_pick'),
      row('Four Downs', 'fd'), row('Start/Sit (beat the House)', 'ss')],
    modes: [row('Handoff, opened on the blank box', ...box), row('Handoff, opened on pick from four', 'ho_pick', 'tm_pick')],
    sw: { all: n(box, 'sw'), before: n(box, 'sw0'), guessed: n(box, 'swg'), won: n(box, 'sww') },
  };
}

// Save finished days as permanent snapshots. A day's 3-day return keeps
// filling for 3 days after it, so the last few are simply rewritten each run.
export async function saveSnapshots(pipe, days, today = etDay(0)) {
  const cmds = days
    .filter(x => x.d < today && x.hasData)
    .map(x => { const { hasData, ...rest } = x; return ['SET', SNAP_PREFIX + x.d, JSON.stringify(rest)]; });
  if (cmds.length) await pipe(cmds);
  return cmds.length;
}

export async function snapshotDays(pipe, dates) {
  if (!dates.length) return [];
  const out = await pipe([['MGET', ...dates.map(d => SNAP_PREFIX + d)]]);
  return (out[0] || []).map(s => { try { return s ? JSON.parse(s) : null; } catch { return null; } }).filter(Boolean);
}

export async function allSnapshotDates(pipe) {
  const dates = [];
  let cursor = '0';
  for (let i = 0; i < 50; i++) {
    const [next, keys] = (await pipe([['SCAN', cursor, 'MATCH', `${SNAP_PREFIX}*`, 'COUNT', '500']]))[0];
    (keys || []).forEach(k => dates.push(k.slice(SNAP_PREFIX.length)));
    cursor = String(next);
    if (cursor === '0') break;
  }
  return dates.sort();
}

// Player feedback, newest first (written by api/event.js, type "feedback").
// Each entry: {t, d, game, rating, text, src, new}. Text is raw player input:
// escape it before putting it in HTML.
export const FEEDBACK_KEY = 'feedback:log';
export async function readFeedback(pipe, n = 200) {
  const out = await pipe([['LRANGE', FEEDBACK_KEY, '0', String(n - 1)]]);
  return (out[0] || []).map(s => { try { return JSON.parse(s); } catch { return null; } }).filter(Boolean);
}
export const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
