// Runs daily via Vercel Cron. Emails yesterday's readout for both games.
//
// Layout, most important first:
//   1. Yesterday: visitors, then Four Downs vs Start/Sit side by side
//      (opened, finished, won, shared), plus how many visitors never opened
//      a game at all.
//   2. The sharing loop, last 7 days: finishers -> sharers -> challenge links
//      opened -> new players who arrived through a share. This is the growth
//      lever, so it gets its own block.
//   3. Coming back: 3-day return by first-touch source, reminder signups and
//      the subscriber count.
//   4. Game detail (7 days), traffic sources.
//
// Mondays (or ?weekly=1) add a "Week in review" block at the top: the week
// that just ended (Mon-Sun ET) against the week before, plus plain-language
// flags for anything that actually changed. The subject becomes the weekly
// headline that day, so the inbox reads as one weekly summary plus dailies.
//
// The subject line covers both games. The old one only knew about the Four
// Downs daily, so a day with Start/Sit games read "no finishers".

import { upstash, liveDays, saveSnapshots, dashboardUrl, readFeedback, solveReturn, tryRows, escapeHtml } from '../lib/metrics.js';
import statsFeed from '../lib/statsFeed.js';
import { CHANNELS, channelOf } from '../lib/channels.js';
import { snapshotSocial, readSocial } from '../lib/social.js';
import { readDeliveries, deliveryLine } from '../lib/deliveries.js';

// The target Zack set on 2026-12-11. Every email leads with progress on it.
const DAU_GOAL = 50;

const etDay = (daysAgo) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' })
  .format(new Date(Date.now() - daysAgo * 86400000));

// A rate with no denominator is unmeasured, not zero: show n/a.
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 100) : null);
const avg = (n, d) => (d > 0 ? Math.round((n / d) * 10) / 10 : null);
const show = (v, suffix = '') => (v === null ? 'n/a' : `${v}${suffix}`);

export default async function handler(req, res) {
  // The dashboard's JSON feed (/api/stats) shares this function: see lib/statsFeed.js.
  if (String((req.query || {}).feed || '') === '1') return statsFeed(req, res);

  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, RESEND_API_KEY, ALERT_EMAIL } = process.env;
  if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN || !RESEND_API_KEY || !ALERT_EMAIL) {
    return res.status(500).json({ error: 'Missing required environment variables' });
  }

  try {
    const base = UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
    // One round trip per batch of commands.
    const pipe = async (cmds) => {
      if (!cmds.length) return [];
      const r = await fetch(`${base}/pipeline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(cmds),
      });
      if (!r.ok) throw new Error(`upstash pipeline ${r.status}: ${(await r.text()).slice(0, 200)}`);
      return (await r.json()).map(x => x.result);
    };
    const hashOf = (arr) => {
      const out = {};
      for (let i = 0; i + 1 < (arr || []).length; i += 2) out[arr[i]] = Number(arr[i + 1]) || 0;
      return out;
    };

    const yesterday = etDay(1);
    const week = [1, 2, 3, 4, 5, 6, 7].map(etDay);           // ending yesterday
    const cohortDays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => ({ d: etDay(i), mature: i >= 4 }));

    // ---- Per-day set counts for every event type, over the week ----
    const TYPES = ['fd_open', 'start', 'win', 'loss', 'share',
      'lineup_open', 'lineup_start', 'lineup_win', 'lineup_loss', 'lineup_push', 'lineup_share',
      'lineup_challenge', 'lineup_subscribe',
      'handoff_open', 'handoff_start', 'handoff_win', 'handoff_loss', 'handoff_par', 'handoff_share', 'handoff_hint',
      'handoff_rookie', 'handoff_rookie_win', 'handoff_reddit',
      'bonus_win', 'bonus_loss', 'bonus_share',
      'a2hs_tap', 'a2hs_installed',
      'streak_on', 'cal_add', 'cal_open', 'day_share', 'share_open',
      'go_ss_fd', 'go_ss_ho', 'go_fd_ss', 'go_fd_ho', 'go_ho_ss', 'go_ho_fd',
      'discord_add', 'discord_line',
      'rem_shown_fd', 'rem_shown_ss', 'rem_shown_ho', 'rem_cal_fd', 'rem_cal_ss', 'rem_cal_ho',
      'rem_mail_fd', 'rem_mail_ss', 'rem_mail_ho', 'rem_cal_home', 'rem_mail_home', 'rem_x', 'fd_subscribe', 'handoff_subscribe',
      'friend_tap', 'friend_send', 'friend_open', 'friend_finish',
      'replay_midgame', 'replay_tap', 'replay_finish', 'replay_share', 'route_save', 'route_open'];
    const cmds = [];
    for (const d of week) {
      cmds.push(['SCARD', `visitors:${d}`], ['SCARD', `visitors:new:${d}`], ['SCARD', `visitors:returning:${d}`]);
      for (const t of TYPES) cmds.push(['SCARD', `evt:${t}:${d}`]);
      cmds.push(['GET', `evt:wrongsum:${d}`], ['SCARD', `evt:clean:${d}`]);
      cmds.push(['HGETALL', `ls:day:${d}`], ['HGETALL', `share:via:${d}`],
        ['HGETALL', `src:new:${d}`], ['HGETALL', `src:returning:${d}`], ['HGETALL', `src:finish:${d}`]);
    }
    const perDay = 3 + TYPES.length + 2 + 5;
    const out = await pipe(cmds);
    const days = week.map((d, k) => {
      const o = out.slice(k * perDay, (k + 1) * perDay);
      const ev = {};
      TYPES.forEach((t, i) => { ev[t] = Number(o[3 + i]) || 0; });
      const j = 3 + TYPES.length;
      return {
        d, visitors: Number(o[0]) || 0, newV: Number(o[1]) || 0, retV: Number(o[2]) || 0, ev,
        wrongSum: Number(o[j]) || 0, clean: Number(o[j + 1]) || 0,
        ls: hashOf(o[j + 2]), via: hashOf(o[j + 3]),
        srcNew: hashOf(o[j + 4]), srcRet: hashOf(o[j + 5]), srcFin: hashOf(o[j + 6]),
      };
    });
    const y = days[0];

    // Visitors who never opened either game yesterday. Sets are tiny at this
    // traffic level, so pulling members is cheaper than another key scheme.
    const [vMembers, fdMembers, ssMembers, subCount, hoMembers] = await pipe([
      ['SMEMBERS', `visitors:${yesterday}`], ['SMEMBERS', `evt:fd_open:${yesterday}`],
      ['SMEMBERS', `evt:lineup_open:${yesterday}`], ['HLEN', 'subscribers'], ['SMEMBERS', `evt:handoff_open:${yesterday}`],
    ]);
    const openers = new Set([...(fdMembers || []), ...(ssMembers || []), ...(hoMembers || [])]);
    const bounced = (vMembers || []).filter(id => !openers.has(id)).length;

    // ---- Daily active users: visitors who opened any game that day. This is
    // the number the goal is set on (DAU_GOAL, 50 from 2026-12-11). 14 days so
    // the weekly block can compare weeks. ----
    const dauDays = Array.from({ length: 14 }, (_, i) => etDay(i + 1));
    const OPEN_KEYS = ['fd_open', 'lineup_open', 'handoff_open'];
    const dauOut = await pipe(dauDays.map(d => ['SUNION', ...OPEN_KEYS.map(t => `evt:${t}:${d}`)]));
    const dau = dauDays.map((d, i) => ({ d, n: (dauOut[i] || []).length }));
    const dauY = dau[0].n;
    const dau7 = Math.round((dau.slice(0, 7).reduce((a, x) => a + x.n, 0) / 7) * 10) / 10;
    const dauPrev7 = Math.round((dau.slice(7).reduce((a, x) => a + x.n, 0) / 7) * 10) / 10;
    const dauBest = Math.max(...dau.map(x => x.n));

    const sum = (f) => days.reduce((a, x) => a + f(x), 0);
    const wk = {
      visitors: sum(x => x.visitors), newV: sum(x => x.newV), retV: sum(x => x.retV),
      ev: Object.fromEntries(TYPES.map(t => [t, sum(x => x.ev[t])])),
      wrongSum: sum(x => x.wrongSum), clean: sum(x => x.clean),
    };
    const addHash = (pick) => days.reduce((acc, x) => {
      Object.entries(pick(x)).forEach(([k, v]) => { acc[k] = (acc[k] || 0) + v; });
      return acc;
    }, {});
    const ls = addHash(x => x.ls);
    const via = addHash(x => x.via);
    const srcNew = addHash(x => x.srcNew);
    const srcRet = addHash(x => x.srcRet);
    const srcFin = addHash(x => x.srcFin);

    const games = (e) => ({
      fd: { opened: e.fd_open, played: e.start, finished: e.win + e.loss, won: e.win, shared: e.share },
      ss: { opened: e.lineup_open, played: e.lineup_start, finished: e.lineup_win + e.lineup_loss + e.lineup_push,
        won: e.lineup_win, shared: e.lineup_share, challenges: e.lineup_challenge, subs: e.lineup_subscribe },
      // Game-day bonus pairs (#/handoff?g=...) count as Handoff plays.
      ho: { opened: e.handoff_open, played: e.handoff_start,
        finished: e.handoff_win + e.handoff_loss + e.bonus_win + e.bonus_loss, won: e.handoff_win + e.bonus_win,
        bonus: e.bonus_win + e.bonus_loss, par: e.handoff_par, shared: e.handoff_share + e.bonus_share, tips: e.handoff_hint, rookie: e.handoff_rookie, rookieWon: e.handoff_rookie_win },
    });
    const gy = games(y.ev);
    const gw = games(wk.ev);
    const yFinished = gy.fd.finished + gy.ss.finished + gy.ho.finished;
    const yShared = gy.fd.shared + gy.ss.shared + gy.ho.shared;
    const wFinished = gw.fd.finished + gw.ss.finished + gw.ho.finished;
    const wShared = gw.fd.shared + gw.ss.shared + gw.ho.shared;

    // Players who arrived through a shared challenge link (utm_source=share,
    // from 2026-10-30 on) and what they did.
    const fromShareNew = srcNew.share || 0;
    const fromShareFin = (srcFin['startsit|share'] || 0) + (srcFin['fourdowns|share'] || 0) + (srcFin['handoff|share'] || 0);

    // ---- Weekly review (Mondays, or ?weekly=1) ----
    const yDow = new Date(`${yesterday}T12:00:00Z`).getUTCDay(); // 0 = Sunday
    const isWeekly = yDow === 0 || String((req.query || {}).weekly || '') === '1';
    let prev = null;
    if (isWeekly) {
      const prevWeek = [8, 9, 10, 11, 12, 13, 14].map(etDay);
      const pc = [];
      for (const d of prevWeek) {
        pc.push(['SCARD', `visitors:${d}`], ['SCARD', `visitors:new:${d}`], ['SCARD', `visitors:returning:${d}`]);
        for (const t of TYPES) pc.push(['SCARD', `evt:${t}:${d}`]);
        pc.push(['HGETALL', `src:new:${d}`]);
      }
      const per = 3 + TYPES.length + 1;
      const po = await pipe(pc);
      prev = { visitors: 0, newV: 0, retV: 0, ev: Object.fromEntries(TYPES.map(t => [t, 0])), srcNew: {}, from: prevWeek[6], to: prevWeek[0] };
      prevWeek.forEach((d, k) => {
        const o = po.slice(k * per, (k + 1) * per);
        prev.visitors += Number(o[0]) || 0; prev.newV += Number(o[1]) || 0; prev.retV += Number(o[2]) || 0;
        TYPES.forEach((t, i) => { prev.ev[t] += Number(o[3 + i]) || 0; });
        Object.entries(hashOf(o[per - 1])).forEach(([sk, v]) => { prev.srcNew[sk] = (prev.srcNew[sk] || 0) + v; });
      });
    }

    // ---- 3-day return by first-touch source ----
    const cohortCmds = [];
    cohortDays.forEach(c => cohortCmds.push(['HGETALL', `src:new:${c.d}`], ['HGETALL', `src:ret3:${c.d}`],
      ['HGETALL', `fg:new:${c.d}`], ['HGETALL', `fg:ret3:${c.d}`], ['SCARD', `visitors:new:${c.d}`]));
    const cohortOut = await pipe(cohortCmds);
    const ret = {};
    // 3-day return by the first game a new visitor opened (api/event.js
    // fg:*), mature cohorts only. "none" = new visitors who opened no game.
    const fgRet = { ho: { n: 0, b: 0 }, ss: { n: 0, b: 0 }, fd: { n: 0, b: 0 }, none: { n: 0, b: 0 } };
    let fgTracked = false;
    cohortDays.forEach((c, k) => {
      const nw = hashOf(cohortOut[5 * k]), bk = hashOf(cohortOut[5 * k + 1]);
      const fn = hashOf(cohortOut[5 * k + 2]), fb = hashOf(cohortOut[5 * k + 3]), newAll = Number(cohortOut[5 * k + 4]) || 0;
      if (c.mature && Object.keys(fn).length) {
        fgTracked = true;
        let opened = 0, back = 0;
        ['ho', 'ss', 'fd'].forEach(g => { fgRet[g].n += fn[g] || 0; fgRet[g].b += fb[g] || 0; opened += fn[g] || 0; back += fb[g] || 0; });
        const backAll = Object.values(bk).reduce((a, v) => a + v, 0);
        fgRet.none.n += Math.max(0, newAll - opened); fgRet.none.b += Math.max(0, backAll - back);
      }
      const touch = s => (ret[s] = ret[s] || { newAll: 0, backAll: 0, newMature: 0, backMature: 0 });
      Object.entries(nw).forEach(([s, v]) => { const r = touch(s); r.newAll += v; if (c.mature) r.newMature += v; });
      Object.entries(bk).forEach(([s, v]) => { const r = touch(s); r.backAll += v; if (c.mature) r.backMature += v; });
    });
    const retTotal = Object.values(ret).reduce((a, r) => ({ n: a.n + r.newMature, b: a.b + r.backMature }), { n: 0, b: 0 });
    const retRows = Object.entries(ret).sort((a, b) => b[1].newAll - a[1].newAll).slice(0, 8);

    // ---- Sources, last 7 days ----
    const sources = {};
    const bump = (s, f, n) => { sources[s] = sources[s] || { new: 0, back: 0, fd: 0, ss: 0, ho: 0 }; sources[s][f] += n; };
    Object.entries(srcNew).forEach(([s, v]) => bump(s, 'new', v));
    Object.entries(srcRet).forEach(([s, v]) => bump(s, 'back', v));
    Object.entries(srcFin).forEach(([k, v]) => {
      const [g, ...rest] = k.split('|');
      if (g === 'fourdowns') bump(rest.join('|') || 'unknown', 'fd', v);
      if (g === 'startsit') bump(rest.join('|') || 'unknown', 'ss', v);
      if (g === 'handoff') bump(rest.join('|') || 'unknown', 'ho', v);
    });
    const sourceRows = Object.entries(sources).sort((a, b) => (b[1].new + b[1].back) - (a[1].new + a[1].back)).slice(0, 10);

    // ---- Solved vs not solved, and who came back within 3 days ----
    // The last 28 days that have had their full 3 days, since a week is too few
    // finishes to say anything.
    const solveDays = await solveReturn(pipe, Array.from({ length: 28 }, (_, i) => etDay(i + 4)));
    const solved = Object.fromEntries(['ho', 'ss', 'fd'].map(g => [g, solveDays.reduce((t, x) => {
      for (const k of Object.keys(t)) t[k] += x[g][k];
      return t;
    }, { won: 0, wonBack: 0, lost: 0, lostBack: 0 })]));

    // ---- Player feedback (src/Feedback.js) ----
    // Taps by rating and written comments from the last 7 days. Every comment
    // is listed in full: at this traffic level each one matters.
    const fbAll = await readFeedback(pipe, 300);
    const fbWeek = fbAll.filter(f => f.d >= week[6] && f.d <= week[0]);
    const fbTaps = { up: 0, meh: 0, down: 0 };
    fbWeek.forEach(f => { if (!f.text && fbTaps[f.rating] !== undefined) fbTaps[f.rating] += 1; });
    const fbComments = fbWeek.filter(f => f.text);
    const fbYesterday = fbWeek.filter(f => f.d === yesterday);

    // ---------------- HTML ----------------
    const F = 'font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;';
    const td = `padding:6px 8px;${F}font-size:14px;`;
    const num = `${td}text-align:right;font-weight:bold;`;
    const dim = 'color:#999;font-weight:normal;';
    const h3 = (t, sub) => `<h3 style="${F}margin:22px 0 2px;font-size:16px;">${t}</h3>${sub ? `<p style="${F}color:#888;margin:0 0 6px;font-size:12px;">${sub}</p>` : ''}`;
    const table = (rows) => `<table style="width:100%;border-collapse:collapse;border:1px solid #eee;">${rows}</table>`;
    const tr3 = (label, a, b, h, c = '') => `<tr><td style="${td}color:#555;">${label}</td><td style="${num}">${a}</td><td style="${num}">${b}</td><td style="${num}">${h}</td><td style="${num}">${c}</td></tr>`;
    const tr2 = (label, v, sub = '') => `<tr><td style="${td}color:#555;">${label}</td><td style="${num}">${v}${sub ? ` <span style="${dim}">${sub}</span>` : ''}</td></tr>`;
    const head3 = `<tr><td style="${td}"></td><td style="${td}text-align:right;color:#888;">Four Downs</td><td style="${td}text-align:right;color:#888;">Start/Sit</td><td style="${td}text-align:right;color:#888;">Handoff</td><td style="${td}text-align:right;color:#888;">Total</td></tr>`;

    const goalPct = Math.min(100, Math.round((dau7 / DAU_GOAL) * 100));
    const goalHtml = `
      <div style="border:2px solid #16A34A;border-radius:8px;padding:10px 12px;margin:10px 0;">
        <div style="${F}font-size:13px;color:#555;">Goal: ${DAU_GOAL} daily active users (opened a game)</div>
        <div style="${F}font-size:26px;font-weight:bold;margin:2px 0;">DAU ${dauY} <span style="font-size:15px;color:#888;font-weight:normal;">yesterday · 7-day avg ${dau7} (week before ${dauPrev7}) · best day ${dauBest}</span></div>
        <div style="background:#eee;border-radius:4px;height:10px;overflow:hidden;"><div style="background:#16A34A;height:10px;width:${goalPct}%;"></div></div>
        <div style="${F}font-size:12px;color:#888;margin-top:4px;">${goalPct}% of the way on the 7-day average. Last 14 days: ${dau.slice().reverse().map(x => x.n).join(' · ')}</div>
      </div>`;

    const yesterdayHtml = `
      ${h3(`Yesterday · ${yesterday}`)}
      ${table(`
        ${tr2('Visitors', y.visitors, `${y.newV} new · ${y.retV} returning`)}
        ${tr2('Never opened a game', bounced, show(pct(bounced, y.visitors), '% of visitors'))}`)}
      <div style="height:8px"></div>
      ${table(`${head3}
        ${tr3('Opened', gy.fd.opened, gy.ss.opened, gy.ho.opened, gy.fd.opened + gy.ss.opened + gy.ho.opened)}
        ${tr3('Finished', gy.fd.finished, gy.ss.finished, gy.ho.finished, yFinished)}
        ${tr3('Won', `${gy.fd.won} <span style="${dim}">solved</span>`, `${gy.ss.won} <span style="${dim}">beat House</span>`, `${gy.ho.won} <span style="${dim}">${gy.ho.par} 1st-down TD · ${gy.ho.rookieWon} pick from four</span>`, '')}
        ${tr3('Shared', gy.fd.shared, gy.ss.shared, gy.ho.shared, yShared)}
        ${tr3('Challenge links opened', '', gy.ss.challenges, '', '')}`)}`;

    const viaTxt = Object.entries(via).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ');
    const loopHtml = `
      ${h3('The sharing loop · last 7 days', `${week[6]} to ${week[0]}. Each step should feed the next.`)}
      ${table(`
        ${tr2('Finished a game', wFinished)}
        ${tr2('Shared', wShared, `${show(pct(wShared, wFinished), '%')} of finishers`)}
        ${viaTxt ? tr2('Start/Sit share buttons', viaTxt) : ''}
        ${tr2('Challenge links opened', gw.ss.challenges, 'vault posts and friend links')}
        ${tr2('"Share your day" cards sent', wk.ev.day_share, 'all of a day\'s games in one message')}
        ${tr2('Handoff pictures sent', wk.ev.route_save, `from the icon on the finished card, not in the shares above · ${wk.ev.route_open} visits from the address on a screenshot or picture`)}
        ${tr2("Team puzzles sent with a score", wk.ev.friend_send, `${show(pct(wk.ev.friend_send, gw.ho.bonus), '%')} of ${gw.ho.bonus} bonus and team Handoff finishes`)}
        ${tr2('Friends who opened one', wk.ev.friend_open, `${wk.ev.friend_finish} finished it`)}
        ${tr2('Team puzzles run back', wk.ev.replay_tap, `${wk.ev.replay_finish} finished again · ${wk.ev.replay_share} shared · ${wk.ev.replay_midgame} started over mid-game · not in the finishes or shares above`)}
        ${tr2('Visits from shared links', wk.ev.share_open, 'player-days, new and returning')}
        ${tr2('New players from shares', fromShareNew, `${fromShareFin} finished a game`)}`)}
      <div style="height:8px"></div>
      ${table(`
        <tr><td style="${td}color:#888;">Game to game, 7 days</td><td style="${td}text-align:right;color:#888;">To Handoff</td><td style="${td}text-align:right;color:#888;">To Start/Sit</td><td style="${td}text-align:right;color:#888;">To Four Downs</td><td style="${td}text-align:right;color:#888;">Went on</td></tr>
        ${[['ho', 'From Handoff'], ['ss', 'From Start/Sit'], ['fd', 'From Four Downs']].map(([a, l]) => {
          const went = ['ho', 'ss', 'fd'].reduce((n, b) => n + (a === b ? 0 : wk.ev[`go_${a}_${b}`]), 0);
          return `<tr><td style="${td}">${l}</td>${['ho', 'ss', 'fd'].map(b => `<td style="${num}">${a === b ? '<span style="' + dim + '">–</span>' : wk.ev[`go_${a}_${b}`]}</td>`).join('')}<td style="${num}">${went} <span style="${dim}">of ${gw[a].finished}</span></td></tr>`;
        }).join('')}`)}`;

    // Reminder signups by where they were asked (src/NextUp.js FinishAsk,
    // and each game's email box lower on the result screen).
    const SUB = { fd: 'fd_subscribe', ss: 'lineup_subscribe', ho: 'handoff_subscribe' };
    const remRows = [
      ['Finish ask shown', g => wk.ev[`rem_shown_${g}`]],
      ['Finish ask: calendar', g => wk.ev[`rem_cal_${g}`]],
      ['Finish ask: email', g => wk.ev[`rem_mail_${g}`]],
      ['Email box', g => wk.ev[SUB[g]]],
    ];
    const remTotal = ['fd', 'ss', 'ho'].reduce((n, g) => n + wk.ev[`rem_cal_${g}`] + wk.ev[`rem_mail_${g}`] + wk.ev[SUB[g]], wk.ev.rem_cal_home + wk.ev.rem_mail_home);
    const goTotal = (e) => ['go_ss_fd', 'go_ss_ho', 'go_fd_ss', 'go_fd_ho', 'go_ho_ss', 'go_ho_fd'].reduce((n, t) => n + e[t], 0);
    const remSum = (e) => ['fd', 'ss', 'ho'].reduce((n, g) => n + e[`rem_cal_${g}`] + e[`rem_mail_${g}`] + e[SUB[g]], e.rem_cal_home + e.rem_mail_home);

    const backHtml = `
      ${h3('Coming back', 'Return rate counts only first visits 4–10 days old, which have had their full 3 days.')}
      ${table(`
        ${tr2('Came back within 3 days', show(pct(retTotal.b, retTotal.n), '%'), `${retTotal.b} of ${retTotal.n} new visitors`)}
        ${tr2('Returning visitors, 7 days', wk.retV)}
        ${tr2('Reminder signups, 7 days', remTotal, `${wk.ev.rem_cal_home + wk.ev.rem_mail_home} from the home page, the only place that asks since Dec 29, 2026`)}
        ${tr2('Reminder subscribers, total', Number(subCount) || 0, 'email list')}
        ${tr2('On a 2+ day streak, 7 days', wk.ev.streak_on, 'player-days that kept a PlayDraft streak going')}
        ${tr2('Calendar reminders, 7 days', `${wk.ev.cal_add} added`, `${wk.ev.cal_open} visits from a reminder`)}
        ${tr2('Add to home screen, 7 days', `${wk.ev.a2hs_tap} tapped`, `${wk.ev.a2hs_installed} installed (Android only reports this)`)}`)}
      ${retRows.length ? `<div style="height:8px"></div>${table(`
        <tr><td style="${td}color:#888;">First-touch source</td><td style="${td}text-align:right;color:#888;">New</td><td style="${td}text-align:right;color:#888;">Back ≤3d</td><td style="${td}text-align:right;color:#888;">Rate</td></tr>
        ${retRows.map(([s, v]) => `<tr><td style="${td}">${s}</td><td style="${num}">${v.newAll}</td><td style="${num}">${v.backAll}</td><td style="${num}">${v.newMature ? `${pct(v.backMature, v.newMature)}%` : `<span style="${dim}">pending</span>`}</td></tr>`).join('')}`)}` : ''}
      <div style="height:8px"></div>
      ${table(`
        <tr><td style="${td}color:#888;">Reminder signups by placement, 7 days</td><td style="${td}text-align:right;color:#888;">Handoff</td><td style="${td}text-align:right;color:#888;">Start/Sit</td><td style="${td}text-align:right;color:#888;">Four Downs</td></tr>
        ${remRows.map(([l, f]) => `<tr><td style="${td}">${l}</td>${['ho', 'ss', 'fd'].map(g => `<td style="${num}">${f(g)}</td>`).join('')}</tr>`).join('')}`)}
      <p style="${F}color:#888;font-size:12px;margin:4px 0 0;">Both were on the result screens until Dec 29, 2026. Finish ask: the card under Up next when a game ended (dismissed ${wk.ev.rem_x} time${wk.ev.rem_x === 1 ? '' : 's'} this week). Email box: the signup lower down.</p>
      <div style="height:8px"></div>
      ${table(`
        <tr><td style="${td}color:#888;">3-day return by first game</td><td style="${td}text-align:right;color:#888;">New</td><td style="${td}text-align:right;color:#888;">Back ≤3d</td><td style="${td}text-align:right;color:#888;">Rate</td></tr>
        ${fgTracked ? [['ho', 'Handoff'], ['ss', 'Start/Sit'], ['fd', 'Four Downs'], ['none', 'Opened no game']].map(([g, l]) => `<tr><td style="${td}">${l}</td><td style="${num}">${fgRet[g].n}</td><td style="${num}">${fgRet[g].b}</td><td style="${num}">${show(pct(fgRet[g].b, fgRet[g].n), '%')}</td></tr>`).join('')
          : `<tr><td style="${td}${dim}" colspan="4">Tracked from Dec 22, 2026. First rates show once a cohort is 4 days old.</td></tr>`}`)}
      <div style="height:8px"></div>
      ${table(`
        <tr><td style="${td}color:#888;">Solved vs not, 28 days</td><td style="${td}text-align:right;color:#888;">Solve rate</td><td style="${td}text-align:right;color:#888;">Solvers back ≤3d</td><td style="${td}text-align:right;color:#888;">Others back ≤3d</td></tr>
        ${[['ho', 'Handoff'], ['ss', 'Start/Sit (beat House)'], ['fd', 'Four Downs']].map(([g, l]) => {
          const s = solved[g];
          return `<tr><td style="${td}">${l}</td><td style="${num}">${show(pct(s.won, s.won + s.lost), '%')} <span style="${dim}">of ${s.won + s.lost}</span></td><td style="${num}">${s.wonBack} <span style="${dim}">of ${s.won}</span></td><td style="${num}">${s.lostBack} <span style="${dim}">of ${s.lost}</span></td></tr>`;
        }).join('')}`)}
      <p style="${F}color:#888;font-size:12px;margin:4px 0 0;">Everyone who finished a daily 4 to 31 days ago, new or returning, counted once per game per day. Bonus Handoffs left out.</p>`;

    // Who tried and who got stuck (src/tries.js, lib/metrics.js tryRows).
    const tries = tryRows((await pipe(week.map(d => ['HGETALL', `try:${d}`]))).map(hashOf));
    const tryLine = (cells, head) => `<tr>${cells.map((v, i) => `<td style="${i && !head ? num : td}${i && head ? 'text-align:right;' : ''}${head ? 'color:#888;' : ''}">${v}</td>`).join('')}</tr>`;
    const triesHtml = `
      ${h3('Who tried, and who got stuck · last 7 days', 'A try is any touch of the puzzle. Solved is out of everyone who tried, not only finishers, so use this to judge difficulty. Only looked = 15 seconds or more without touching it.')}
      ${table(tryLine(['', 'Only looked', 'Tried', 'Never guessed', 'Quit after guessing', 'Lost', 'Solved'], true)
        + [...tries.games, ...tries.modes].map(r => tryLine([r.name, r.looked, r.tried, r.tried - r.guessed, r.quit - (r.tried - r.guessed), r.lost,
          `${r.solved} <span style="${dim}">${show(pct(r.solved, r.tried), '%')}</span>`])).join(''))}
      <p style="${F}color:#555;font-size:13px;margin:8px 0 0;">${tries.sw.all} who opened Handoff on the blank box changed to pick from four, ${tries.sw.before} of them before any guess. ${tries.sw.guessed} then guessed and ${tries.sw.won} solved it.</p>
      <div style="height:8px"></div>
      ${table(tryLine(['Solved / quit / lost, by guesses', ...tries.games.map(r => r.name)], true)
        + tries.games[0].byGuess.map((_, g) => tryLine([g === 8 ? '8 or more' : g, ...tries.games.map(r => { const b = r.byGuess[g]; return `${b.solved} / ${b.quit} / ${b.lost}`; })])).join(''))}`;

    const ssCalls = avg(ls.calls || 0, ls.players || 0);
    const detailHtml = `
      ${h3('Games · last 7 days')}
      ${table(`${head3}
        ${tr3('Opened', gw.fd.opened, gw.ss.opened, gw.ho.opened, gw.fd.opened + gw.ss.opened + gw.ho.opened)}
        ${tr3('Started', gw.fd.played, gw.ss.played, gw.ho.played, gw.fd.played + gw.ss.played + gw.ho.played)}
        ${tr3('Finished', gw.fd.finished, gw.ss.finished, gw.ho.finished, wFinished)}
        ${tr3('Won', gw.fd.won, gw.ss.won, gw.ho.won, '')}`)}
      <p style="${F}color:#555;font-size:13px;line-height:1.5;margin:8px 0 0;">
        <b>Start/Sit:</b> ${ls.players || 0} scored games, avg ${show(ssCalls)}/6 right calls.
        Took the underdog ${show(avg(ls.fades || 0, ls.players || 0))} times a game and was right ${show(pct(ls.fadeHits || 0, ls.fades || 0), '%')} of the time.<br>
        <b>Four Downs:</b> solve rate ${show(pct(gw.fd.won, gw.fd.finished), '%')},
        ${show(avg(wk.wrongSum, gw.fd.finished))} wrong guesses per game, ${show(pct(wk.clean, gw.fd.won), '%')} clean.<br>
        <b>Handoff:</b> solve rate ${show(pct(gw.ho.won, gw.ho.finished), '%')}${gw.ho.bonus ? ` (${gw.ho.bonus} of the finishes were game-day bonus pairs)` : ''}, ${show(pct(gw.ho.par, gw.ho.won), '%')} of solves were 1st-down TDs (typed only), ${show(pct(gw.ho.tips, gw.ho.played), '%')} of starters used a Coach's tip, ${show(pct(gw.ho.rookie, gw.ho.played), '%')} used Pick from four (${gw.ho.rookieWon} solves, which never count as 1st-down TDs).
      </p>`;

    const sourcesHtml = `
      ${h3('Where players came from · last 7 days', 'First-touch source: utm_source/utm_content, else referrer, else direct. x/history = vault posts, share = friend challenge links.')}
      ${sourceRows.length ? table(`
        <tr><td style="${td}color:#888;">Source</td><td style="${td}text-align:right;color:#888;">New</td><td style="${td}text-align:right;color:#888;">Back</td><td style="${td}text-align:right;color:#888;">FD fin.</td><td style="${td}text-align:right;color:#888;">S/S fin.</td><td style="${td}text-align:right;color:#888;">HO fin.</td></tr>
        ${sourceRows.map(([s, v]) => `<tr><td style="${td}">${s}</td><td style="${num}">${v.new}</td><td style="${num}">${v.back}</td><td style="${num}">${v.fd}</td><td style="${num}">${v.ss}</td><td style="${num}">${v.ho}</td></tr>`).join('')}`)
        : `<p style="${F}color:#888;font-size:13px;">No source data.</p>`}
      <p style="${F}color:#888;font-size:12px;margin-top:6px;">7-day visitors: ${wk.visitors} (${wk.newV} new).</p>`;

    // ---- Growth channels, last 7 days (lib/channels.js) ----
    // The same sources rolled up by channel, with 3-day return on cohorts old
    // enough to have had their 3 days, and today's follower counts (saved
    // here once a day for the /stats Channels section).
    const social = await snapshotSocial(pipe, yesterday).catch(() => ({ errors: {} }));
    const socialLog = await readSocial(pipe).catch(() => ({}));
    const postsLine = deliveryLine(await readDeliveries(pipe).catch(() => ({})), yesterday);
    const chan = {};
    const cb = (src, f, n) => { const c = channelOf(src); chan[c] = chan[c] || { new: 0, back: 0, fin: 0, n3: 0, b3: 0 }; chan[c][f] += n; };
    Object.entries(srcNew).forEach(([s, v]) => cb(s, 'new', v));
    Object.entries(srcRet).forEach(([s, v]) => cb(s, 'back', v));
    Object.entries(srcFin).forEach(([k, v]) => cb(k.split('|').slice(1).join('|') || 'unknown', 'fin', v));
    Object.entries(ret).forEach(([s, r]) => { cb(s, 'n3', r.newMature); cb(s, 'b3', r.backMature); });
    const chanRows = CHANNELS.filter(c => chan[c.id] && (chan[c.id].new || chan[c.id].back || chan[c.id].fin));
    // Social accounts: followers now (and the change over 7 days), views and
    // engagement yesterday and over the last 7 days.
    const SOC = [['threads', 'Threads'], ['instagram', 'Instagram'], ['tiktok', 'TikTok']];
    const socWeek = (k, f) => week.reduce((a, d) => a + (((socialLog[d] || {})[k] || {})[f] || 0), 0);
    // Never measured is '?', not 0.
    const socHas = (k, fs) => week.some(d => fs.some(f => Number.isFinite(((socialLog[d] || {})[k] || {})[f])));
    const ENG = ['likes', 'replies', 'comments', 'reposts', 'quotes', 'shares', 'saves'];
    const socRows = SOC.filter(([k]) => social[k] || week.some(d => (socialLog[d] || {})[k])).map(([k, name]) => {
      const y1 = social[k] || {}, ago = (socialLog[etDay(8)] || {})[k] || {};
      const fl = Number.isFinite(y1.followers) ? `${y1.followers}${Number.isFinite(ago.followers) ? ` (${y1.followers - ago.followers >= 0 ? '+' : ''}${y1.followers - ago.followers})` : ''}` : '?';
      const eng = x => (x.likes || 0) + (x.replies || 0) + (x.comments || 0) + (x.reposts || 0) + (x.quotes || 0) + (x.shares || 0) + (x.saves || 0);
      const engW = ENG.reduce((a, f) => a + socWeek(k, f), 0);
      return `<tr><td style="${td}">${name}</td><td style="${num}">${fl}</td><td style="${num}">${Number.isFinite(y1.views) ? y1.views : '?'}</td><td style="${num}">${socHas(k, ['views']) ? socWeek(k, 'views') : '?'}</td><td style="${num}">${y1.views !== undefined || y1.likes !== undefined ? eng(y1) : '?'}</td><td style="${num}">${socHas(k, ENG) ? engW : '?'}</td></tr>`;
    });
    const folLine = socRows.length ? table(`
        <tr><td style="${td}color:#888;">Account</td><td style="${td}text-align:right;color:#888;">Followers (7d)</td><td style="${td}text-align:right;color:#888;">Views yday</td><td style="${td}text-align:right;color:#888;">Views 7d</td><td style="${td}text-align:right;color:#888;">Engagement yday</td><td style="${td}text-align:right;color:#888;">Eng. 7d</td></tr>
        ${socRows.join('')}`) : '';
    const socErr = Object.entries(social.errors || {}).map(([k, v]) => `${k}: ${escapeHtml(v)}`).join(' · ');
    const channelsHtml = `
      ${h3('Channels · last 7 days', 'Each first-touch source rolled up by channel. Back ≤3d is for first visits 4-10 days ago.')}
      ${chanRows.length ? table(`
        <tr><td style="${td}color:#888;">Channel</td><td style="${td}text-align:right;color:#888;">New</td><td style="${td}text-align:right;color:#888;">Return visits</td><td style="${td}text-align:right;color:#888;">Finished</td><td style="${td}text-align:right;color:#888;">Back ≤3d</td></tr>
        ${chanRows.map(c => { const v = chan[c.id]; return `<tr><td style="${td}">${c.name}</td><td style="${num}">${v.new}</td><td style="${num}">${v.back}</td><td style="${num}">${v.fin}</td><td style="${num}">${v.n3 ? `${v.b3}/${v.n3}` : 'n/a'}</td></tr>`; }).join('')}`)
        : `<p style="${F}color:#888;font-size:13px;">No channel data.</p>`}
      ${postsLine ? `<p style="${F}color:#333;font-size:13px;margin:10px 0 4px;">${escapeHtml(postsLine)}</p>` : ''}
      ${folLine ? `<p style="${F}color:#555;font-size:13px;margin:10px 0 4px;">Social accounts · engagement = likes, replies/comments, reposts, quotes, shares, saves</p>${folLine}` : ''}
      ${socErr ? `<p style="${F}color:#888;font-size:11px;margin-top:4px;">Not read: ${socErr}</p>` : ''}`;

    // ---- Discord bot (scripts/social/discord-post.mjs) ----
    // Its links carry utm_source=discord&utm_content=<game>.<server id>, so
    // every source key "discord/..." is a Discord arrival; the server count
    // comes from public/social/discord.json, which the Action keeps current.
    let discordServers = null;
    try {
      const r = await fetch('https://www.playdraft.app/social/discord.json', { cache: 'no-store' });
      if (r.ok) discordServers = Number((await r.json()).servers) || 0;
    } catch {}
    const dc = { new: 0, back: 0, fin: 0, servers: new Set() };
    const isDiscord = k => k === 'discord' || k.startsWith('discord/');
    const serverOf = k => (k.split('/')[1] || '').split('.')[1] || '';
    Object.entries(srcNew).forEach(([k, v]) => { if (isDiscord(k)) { dc.new += v; if (serverOf(k)) dc.servers.add(serverOf(k)); } });
    Object.entries(srcRet).forEach(([k, v]) => { if (isDiscord(k)) dc.back += v; });
    Object.entries(srcFin).forEach(([k, v]) => { if (isDiscord(k.split('|').slice(1).join('|'))) dc.fin += v; });
    const discordHtml = (discordServers || dc.new || dc.back || wk.ev.discord_add || wk.ev.discord_line) ? `
      ${h3('Discord bot · last 7 days', 'Daily post in every server that added the bot (playdraft.app/discord).')}
      ${table(`
        ${tr2('Servers with the bot', discordServers === null ? '?' : discordServers)}
        ${tr2('Discord link taps on the site', wk.ev.discord_line || 0)}
        ${tr2('"Add to Discord" taps', wk.ev.discord_add || 0)}
        ${tr2('New players from Discord', dc.new, dc.servers.size ? `from ${dc.servers.size} server${dc.servers.size === 1 ? '' : 's'}` : '')}
        ${tr2('Returning players from Discord', dc.back)}
        ${tr2('Games finished by Discord players', dc.fin)}`)}` : '';

    const GAME_NAME = { fourdowns: 'Four Downs', startsit: 'Start/Sit', handoff: 'Handoff', home: 'Home' };
    const RATE_NAME = { up: 'Loved it', meh: "It's OK", down: 'Not for me', none: '' };
    const fbHtml = `
      ${h3('What players told us · last 7 days', `Feedback box on every result screen and the home page. ${fbYesterday.length} new yesterday.`)}
      ${fbWeek.length ? `${table(`
        ${tr2('Loved it · It\'s OK · Not for me', `${fbTaps.up} · ${fbTaps.meh} · ${fbTaps.down}`)}
        ${tr2('Written comments', fbComments.length)}`)}
      ${fbComments.length ? `<div style="margin-top:6px;">${fbComments.slice(0, 25).map(f => `<p style="${F}font-size:14px;line-height:1.4;margin:6px 0;padding:6px 8px;background:#F9FAFB;border-left:3px solid ${f.rating === 'down' ? '#B91C1C' : f.rating === 'up' ? '#16A34A' : '#9CA3AF'};">“${escapeHtml(f.text)}”<br><span style="color:#888;font-size:12px;">${GAME_NAME[f.game] || f.game}${RATE_NAME[f.rating] ? ` · ${RATE_NAME[f.rating]}` : ''} · ${f.new ? 'first-day player' : 'returning player'} · ${escapeHtml(f.src || '')} · ${f.d}</span></p>`).join('')}</div>` : ''}`
      : `<p style="${F}color:#888;font-size:13px;">No feedback yet.</p>`}`;

    let weeklyHtml = '';
    let weeklySubject = '';
    if (prev) {
      const gp = games(prev.ev);
      const pFinished = gp.fd.finished + gp.ss.finished + gp.ho.finished;
      const pShared = gp.fd.shared + gp.ss.shared + gp.ho.shared;
      const delta = (a, b) => (b > 0 ? `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)}%` : (a > 0 ? 'new' : 'flat'));
      const trW = (label, a, b) => `<tr><td style="${td}color:#555;">${label}</td><td style="${num}">${a}</td><td style="${num}color:#888;font-weight:normal;">${b}</td><td style="${num}color:#888;font-weight:normal;">${delta(a, b)}</td></tr>`;
      // Flags: only things worth a human's attention. No flag = nothing changed.
      const flags = [];
      if (wShared > 0) flags.push(`${wShared} share${wShared === 1 ? '' : 's'} this week. That is the first sign of the loop working.`);
      if (fromShareNew > 0) flags.push(`${fromShareNew} new player${fromShareNew === 1 ? '' : 's'} arrived through a shared link.`);
      const rr = pct(retTotal.b, retTotal.n);
      if (rr !== null && rr >= 10) flags.push(`3-day return is ${rr}% (${retTotal.b} of ${retTotal.n}). The bar for growth spend is 20%.`);
      const newSources = Object.keys(srcNew).filter(k => !prev.srcNew[k] && k !== 'direct' && srcNew[k] >= 2);
      if (newSources.length) flags.push(`New traffic source: ${newSources.join(', ')}.`);
      if (prev.visitors >= 10 && wk.visitors >= prev.visitors * 1.5) flags.push(`Visitors up ${delta(wk.visitors, prev.visitors)} on the week before.`);
      if (prev.visitors >= 10 && wk.visitors <= prev.visitors * 0.5) flags.push(`Visitors down ${delta(wk.visitors, prev.visitors)} on the week before.`);
      weeklyHtml = `
      ${h3(`Week in review · ${week[6]} to ${week[0]}`, `Against ${prev.from} to ${prev.to}.`)}
      ${table(`
        <tr><td style="${td}"></td><td style="${td}text-align:right;color:#888;">This week</td><td style="${td}text-align:right;color:#888;">Week before</td><td style="${td}text-align:right;color:#888;">Change</td></tr>
        ${trW('Visitors', wk.visitors, prev.visitors)}
        ${trW('Returning visitors', wk.retV, prev.retV)}
        ${trW('Start/Sit opened', gw.ss.opened, gp.ss.opened)}
        ${trW('Start/Sit finished', gw.ss.finished, gp.ss.finished)}
        ${trW('Start/Sit shared', gw.ss.shared, gp.ss.shared)}
        ${trW('Four Downs opened', gw.fd.opened, gp.fd.opened)}
        ${trW('Four Downs finished', gw.fd.finished, gp.fd.finished)}
        ${trW('Four Downs shared', gw.fd.shared, gp.fd.shared)}
        ${trW('Handoff opened', gw.ho.opened, gp.ho.opened)}
        ${trW('Handoff finished', gw.ho.finished, gp.ho.finished)}
        ${trW('Handoff shared', gw.ho.shared, gp.ho.shared)}
        ${trW('Game to game taps', goTotal(wk.ev), goTotal(prev.ev))}
        ${trW('Handoff → Start/Sit', wk.ev.go_ho_ss, prev.ev.go_ho_ss)}
        ${trW('Reminder signups', remSum(wk.ev), remSum(prev.ev))}`)}
      <p style="${F}color:#111;font-size:14px;line-height:1.5;margin:10px 0 0;">${flags.length
        ? `<b>Worth a look:</b><br>${flags.map(f => `· ${f}`).join('<br>')}`
        : '<b>Nothing changed that needs you.</b> 3-day return ' + show(rr, '%') + ', ' + (Number(subCount) || 0) + ' reminder subscriber' + ((Number(subCount) || 0) === 1 ? '' : 's') + '.'}</p>`;
      weeklySubject = `PlayDraft week of ${week[6]}: DAU avg ${dau7}/${DAU_GOAL} (${delta(dau7, dauPrev7)}) · ${wk.visitors} visitors (${delta(wk.visitors, prev.visitors)}) · Start/Sit ${gw.ss.finished} finished · Four Downs ${gw.fd.finished} finished · Handoff ${gw.ho.finished} finished · ${wShared} shared${flags.length ? ` · ${flags.length} to look at` : ''}`;
    }

    // Growth alert: the inbox should only shout when something is actually
    // catching on. Quiet days stay quiet. Thresholds are deliberately high
    // against a ~5 visitors/day baseline so a lucky day does not fire.
    const growth = [];
    const avg7 = wk.visitors / 7;
    if (y.visitors >= 20 && y.visitors >= avg7 * 3) growth.push(`${y.visitors} visitors yesterday vs ${avg7.toFixed(1)}/day this week`);
    const hotSources = Object.entries(srcNew).filter(([k, v]) => k !== 'direct' && v >= 10);
    if (hotSources.length) growth.push(`7-day new visitors from ${hotSources.map(([k, v]) => `${k} (${v})`).join(', ')}`);
    if (yShared >= 5) growth.push(`${yShared} shares yesterday`);
    if (fromShareNew >= 5) growth.push(`${fromShareNew} new players from shared links this week`);
    const growthHtml = growth.length
      ? `<p style="${F}background:#FEF3C7;border:1px solid #F59E0B;border-radius:6px;padding:10px;font-size:14px;margin:8px 0;"><b>Growth alert:</b><br>${growth.map(g => `· ${g}`).join('<br>')}</p>`
      : '';

    const html = `
      <div style="max-width:480px;${F}color:#111;">
        <h2 style="${F}margin:0 0 2px;">PlayDraft ${prev ? 'weekly summary' : 'daily readout'}</h2>
        <p style="${F}margin:0 0 6px;font-size:13px;"><a href="${dashboardUrl()}" style="color:#0d7680;">Open the live dashboard</a> <span style="color:#999;">(charts by day and by game)</span></p>
        ${goalHtml}
        ${growthHtml}
        ${weeklyHtml}
        ${yesterdayHtml}
        ${fbHtml}
        ${loopHtml}
        ${backHtml}
        ${triesHtml}
        ${detailHtml}
        ${channelsHtml}
        ${sourcesHtml}
        ${discordHtml}
      </div>`;

    const subject = (growth.length ? '🚀 GROWTH · ' : '') + (weeklySubject || `PlayDraft ${yesterday}: DAU ${dauY}/${DAU_GOAL} (7d ${dau7}) · ${y.visitors} visitors · ${yFinished} game${yFinished === 1 ? '' : 's'} finished · ${yShared} shared`);

    // Keep the dashboard's permanent history (snap:day:*) current. The live
    // keys expire after 45 days; best effort, never blocks the email.
    try {
      const sp = upstash();
      if (sp) await saveSnapshots(sp, await liveDays(sp, Array.from({ length: 7 }, (_, i) => etDay(i + 1))));
    } catch {}

    const emailRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'PlayDraft Stats <onboarding@resend.dev>', to: ALERT_EMAIL, subject, html }),
    });
    if (!emailRes.ok) {
      return res.status(500).json({ error: 'Resend failed', detail: (await emailRes.text()).slice(0, 300) });
    }

    return res.status(200).json({
      ok: true, date: yesterday, subject,
      dau: { yesterday: dauY, avg7: dau7, prevAvg7: dauPrev7, goal: DAU_GOAL, days: dau },
      yesterday: { visitors: y.visitors, new: y.newV, returning: y.retV, bounced, games: gy },
      week: { visitors: wk.visitors, new: wk.newV, returning: wk.retV, games: gw, finished: wFinished, shared: wShared,
        via, fromShareNew, fromShareFin, startsit: ls },
      returns: { rate: pct(retTotal.b, retTotal.n), back: retTotal.b, of: retTotal.n, bySource: ret, byFirstGame: fgTracked ? fgRet : null },
      reminders: { total: remTotal, byPlacement: Object.fromEntries(remRows.map(([l, f]) => [l, { ho: f('ho'), ss: f('ss'), fd: f('fd') }])) },
      subscribers: Number(subCount) || 0, sources, channels: chan, social, growth,
      feedback: { taps: fbTaps, comments: fbComments.length, yesterday: fbYesterday.length },
    });
  } catch (err) {
    return res.status(500).json({ error: String(err).slice(0, 300) });
  }
}
