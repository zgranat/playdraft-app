// Do players who open a second game come back more than Handoff-only players?
// Read-only, served by the stats feed as /api/daily-stats?feed=1&mix=1 (no new
// function: Vercel Hobby's 12 are used). Built from the per-day sets api/event.js
// and api/track.js already keep for 45 days: evt:<type>:<day> (ids that sent the
// event) and visitors:<day> / visitors:new:<day>.
//
// For each finished day D whose next 3 days are also finished, every player who
// opened a game on D is put in one group by the games they opened that day:
// ho_only, ho_fd, ho_ss, ho_fd_ss (all three), no_ho (Four Downs and/or
// Start/Sit without Handoff). Handoff includes team and game-day boards
// (bonus_open). back1 = seen on D+1, back3 = seen on any of D+1..D+3.
// new_* counts the same for players first seen on D, which takes out regulars
// but not keenness: people who try two games may just be keener.
import { etDay } from './metrics.js';

const GROUPS = ['ho_only', 'ho_fd', 'ho_ss', 'ho_fd_ss', 'no_ho'];
const blank = () => ({ n: 0, back1: 0, back3: 0, new_n: 0, new_back1: 0, new_back3: 0 });

export function groupOf(ho, fd, ss) {
  if (!ho) return (fd || ss) ? 'no_ho' : null;
  if (fd && ss) return 'ho_fd_ss';
  if (fd) return 'ho_fd';
  if (ss) return 'ho_ss';
  return 'ho_only';
}

export async function gameMix(pipe, { from = 4, to = 40 } = {}) {
  const days = [];
  for (let ago = to; ago >= from; ago--) days.push(etDay(ago));
  const next = d => [1, 2, 3].map(k => etDay(0, Date.parse(`${d}T12:00:00Z`) + k * 86400000));
  const total = Object.fromEntries(GROUPS.map(g => [g, blank()]));
  const byDay = [];
  for (const d of days) {
    const [hoA, hoB, fdS, ssS, newS, v1, v2, v3] = await pipe([
      ['SMEMBERS', `evt:handoff_open:${d}`], ['SMEMBERS', `evt:bonus_open:${d}`],
      ['SMEMBERS', `evt:fd_open:${d}`], ['SMEMBERS', `evt:lineup_open:${d}`],
      ['SMEMBERS', `visitors:new:${d}`],
      ...next(d).map(n => ['SMEMBERS', `visitors:${n}`]),
    ]);
    const ho = new Set([...(hoA || []), ...(hoB || [])]);
    const fd = new Set(fdS || []), ss = new Set(ssS || []), nw = new Set(newS || []);
    const b1 = new Set(v1 || []), b3 = new Set([...(v1 || []), ...(v2 || []), ...(v3 || [])]);
    const row = Object.fromEntries(GROUPS.map(g => [g, blank()]));
    for (const id of new Set([...ho, ...fd, ...ss])) {
      if (id === 'unknown') continue;
      const g = groupOf(ho.has(id), fd.has(id), ss.has(id));
      if (!g) continue;
      for (const t of [row[g], total[g]]) {
        t.n++; if (b1.has(id)) t.back1++; if (b3.has(id)) t.back3++;
        if (nw.has(id)) { t.new_n++; if (b1.has(id)) t.new_back1++; if (b3.has(id)) t.new_back3++; }
      }
    }
    if (GROUPS.some(g => row[g].n)) byDay.push({ d, ...row });
  }
  return { ok: true, from: days[0], to: days[days.length - 1], groups: GROUPS, total, byDay };
}
