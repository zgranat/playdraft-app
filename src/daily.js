/* ------------------------------------------------------------------ *
 * One PlayDraft streak across all three dailies, plus today's results
 * card.
 *
 * Each game keeps its own win streak, which a single loss or a skipped
 * game resets, and nothing tied the three together. This counts days
 * instead: play ANY daily game on consecutive ET days and the streak grows.
 * It is the Wordle-style "don't break the chain" reason to come back.
 *
 * Also kept here: one result line per game for today, so the "Share your
 * day" card on Today's three can put all of them in a single message.
 *
 * Storage: localStorage pd_days = { days: ["2026-12-16", ...], best, lines: { day, fd, ss, ho } }
 * ------------------------------------------------------------------ */
import { isMe, ident } from "./startSitUi";

const KEY = "pd_days";
const fmt = d => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);
export const etDay = (offset = 0) => fmt(new Date(Date.now() + offset * 86400000));
const prevDay = iso => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Array.isArray(s.days)) return s;
  } catch {}
  return seed();
}
const save = s => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} };

// First run after this shipped: carry over a live Four Downs streak, so
// nobody who was already on a run starts back at 1.
function seed() {
  const s = { days: [], best: 0, lines: {} };
  try {
    const fd = JSON.parse(localStorage.getItem("draft_v1")) || {};
    const today = new Date().toDateString(), yest = new Date(Date.now() - 86400000).toDateString();
    const n = fd.lastPlayed === today || fd.lastPlayed === yest ? (fd.streak || 0) : 0;
    let d = fd.lastPlayed === today ? etDay(0) : etDay(-1);
    for (let i = 0; i < Math.min(n, 365); i++) { s.days.unshift(d); d = prevDay(d); }
    s.best = Math.max(n, fd.bestStreak || 0);
  } catch {}
  return s;
}

// Consecutive days ending today (or yesterday, if today isn't played yet:
// the streak is still alive until midnight ET).
function runFrom(days) {
  const set = new Set(days);
  let d = set.has(etDay(0)) ? etDay(0) : etDay(-1), n = 0;
  while (set.has(d)) { n++; d = prevDay(d); }
  return n;
}

export function streakInfo() {
  const s = load();
  const streak = runFrom(s.days);
  return { streak, best: Math.max(s.best || 0, streak), playedToday: s.days.includes(etDay(0)) };
}

function send(type) {
  if (isMe()) return;
  try { if (navigator.webdriver) return; } catch {}
  try {
    fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, ...ident() }) }).catch(() => {});
  } catch {}
}

// Called when a daily game is finished (Today's three mounts). Idempotent per day.
export function markPlayed() {
  const s = load(), today = etDay(0);
  if (s.days.includes(today)) return streakInfo();
  s.days = [...s.days, today].slice(-400);
  const streak = runFrom(s.days);
  s.best = Math.max(s.best || 0, streak);
  save(s);
  // How many players are on a run of 2+ days: the clearest "it's a habit" number.
  if (streak >= 2) send("streak_on");
  return streakInfo();
}

// One result line per game for today's card. game: fd | ss | ho.
export function saveLine(game, line) {
  const s = load(), today = etDay(0);
  const lines = s.lines && s.lines.day === today ? s.lines : { day: today };
  if (lines[game] === line) return;
  s.lines = { ...lines, [game]: line };
  save(s);
}

const NAMES = { ss: "Start/Sit", fd: "Four Downs", ho: "Handoff" };
// played: game ids played today (fd/ss/ho), from each game's own storage.
export function dayCard(played) {
  const s = load(), today = etDay(0);
  const lines = s.lines && s.lines.day === today ? s.lines : {};
  const { streak } = streakInfo();
  const date = new Date().toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
  const rows = ["ss", "fd", "ho"].filter(g => played.includes(g)).map(g => `${NAMES[g]} ${lines[g] || "✅"}`);
  return [
    `PlayDraft · ${date}${streak >= 2 ? ` · 🔥${streak}` : ""}`,
    ...rows,
    `${rows.length}/3 today. Your turn: playdraft.app/day`,
  ].join("\n");
}
