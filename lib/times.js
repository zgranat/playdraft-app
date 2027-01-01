// Handoff solve times (measurement only, nothing on screen): summaries of the
// time:log:<day> lists that api/event.js keeps (src/tries.js sends them).
// Served read-only as /api/daily-stats?feed=1&times=1 (last 14 days), or
// &times=1&d=YYYY-MM-DD&raw=1 for one day's entries.
// s = active seconds (only while on screen and touched in the last 60s),
// w = wall-clock seconds, l = active seconds per link. Percentiles are over
// players who solved it, split by board: ho = daily, tm = team and game-day;
// _type = opened on the blank box, _pick = opened on pick from four.
import { etDay } from './metrics.js';

const pct = (xs, p) => {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(p * a.length))];
};
const spread = xs => xs.length ? { p10: pct(xs, 0.1), p25: pct(xs, 0.25), p50: pct(xs, 0.5), p75: pct(xs, 0.75), p90: pct(xs, 0.9) } : null;

export function summarize(entries) {
  const out = {};
  for (const e of entries) {
    const o = out[e.b] || (out[e.b] = { n: 0, won: 0, s: [], w: [], l1: [], lAll: [], byGuess: {} });
    o.n++;
    if (!e.won) continue;
    o.won++; o.s.push(e.s); o.w.push(e.w);
    if (e.l && e.l.length) { o.l1.push(e.l[0]); o.lAll.push(...e.l); }
    const g = Math.min(e.g || 1, 8);
    (o.byGuess[g] = o.byGuess[g] || []).push(e.s);
  }
  return Object.fromEntries(Object.entries(out).map(([b, o]) => [b, {
    n: o.n, won: o.won,
    solve: spread(o.s), wall: spread(o.w),
    // Share of solvers whose wall time ran well past their active time (left the tab, came back).
    idleShare: o.won ? Math.round(100 * o.s.filter((s, i) => o.w[i] > 2 * s + 30).length / o.won) : null,
    firstLink: spread(o.l1), anyLink: spread(o.lAll),
    byGuess: Object.fromEntries(Object.entries(o.byGuess).map(([g, xs]) => [g, { n: xs.length, p50: pct(xs, 0.5) }])),
  }]));
}

const parse = xs => (xs || []).map(x => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);

export async function times(pipe, q = {}) {
  if (q.d && /^\d{4}-\d{2}-\d{2}$/.test(q.d)) {
    const [raw] = await pipe([['LRANGE', `time:log:${q.d}`, '0', '2999']]);
    const entries = parse(raw);
    return { ok: true, d: q.d, summary: summarize(entries), ...(String(q.raw) === '1' ? { entries } : {}) };
  }
  const days = Array.from({ length: 14 }, (_, i) => etDay(13 - i));
  const res = await pipe(days.map(d => ['LRANGE', `time:log:${d}`, '0', '2999']));
  return { ok: true, days: days.map((d, i) => ({ d, ...summarize(parse(res[i])) })).filter(r => Object.keys(r).length > 1) };
}
