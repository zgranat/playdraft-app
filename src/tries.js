// Who tried a puzzle, how many guesses they made, and who got stuck. The older
// counts only see a first guess or a finish, so someone who gets nowhere and
// leaves can't be told from someone who closed the page right away.
//
// One count per player per board per day (api/event.js), sent as
// try_<board>_<step>:
//   open    an unfinished board came up
//   on      a try: they touched the puzzle in any way (typed, tapped a player,
//           opened the rules, used a tip, changed the mode)
//   look    15 seconds with it on screen and nothing touched yet
//   wake    ...and then they did touch it (look - wake = only looked)
//   g1..g8  made at least that many guesses (g8 = 8 or more)
//   w1..w8  solved on that guess (Start/Sit: beat the House)
//   l1..l8  finished without solving it, on that guess
// So people who quit after n guesses = g(n) - g(n+1) - w(n) - l(n).
// Boards: fd, ss, and Handoff's daily (ho) and team or game-day boards (tm),
// each split by the mode it opened in: _type (blank box) or _pick (pick from
// four). For people who opened on the blank box: sw changed to pick from four,
// sw0 did so before any guess, swg guessed after changing, sww solved after.
// so (Handoff boards): used Start over before finishing. Guesses keep counting
// from before it, so w<n> after a Start over is every guess made.
// Once a player finishes a board, a second one that day adds nothing.
//
// Handoff boards (ho_*, tm_*) are also timed, out of sight (nothing on screen).
// The clock starts at the first touch and counts only seconds when the page is
// on screen and the player touched or typed within the last IDLE_SECONDS, so a
// tab left open or a player who walks off and comes back later doesn't run it
// up. A refresh carries on from the saved count. On finish one "time" event goes
// to api/event.js: s = active seconds to finish, w = wall-clock seconds from
// first touch (shows how much was left out), l = active seconds to make each
// link (first from the first touch, then from the link before), won, g = guesses.
import { useEffect, useRef } from "react";
import { isMe, ident } from "./startSitUi";
import { etDay } from "./daily";

export const LOOK_SECONDS = 15, MAX_GUESSES = 8, IDLE_SECONDS = 60;
const timed = b => /^(ho|tm)_/.test(b || "");
let lastTouch = 0;
export const touch = () => { lastTouch = Date.now(); };

// What this player already sent today, so a refresh carries on where they were.
const KEY = "pd_tries";
let mem = null;
function boardState(board) {
  if (!mem) { try { mem = JSON.parse(localStorage.getItem(KEY)); } catch {} }
  if (!mem || mem.d !== etDay(0) || !mem.b) mem = { d: etDay(0), b: {} };
  return mem.b[board] || (mem.b[board] = { s: [], n: 0 });
}
const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch {} };

function send(board, step) {
  const st = boardState(board);
  if (st.s.includes(step) || st.end) return;
  st.s.push(step); keep();
  if (isMe()) return;
  try {
    fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true,
      body: JSON.stringify({ type: `try_${board}_${step}`, ...ident() }) }).catch(() => {});
  } catch {}
}

// The clock (timed boards only): st.a active seconds, st.t0 first-touch time,
// st.k active seconds at each link made.
function startClock(b) {
  const st = boardState(b);
  touch();
  if (timed(b) && !st.t0 && !st.end) { st.t0 = Date.now(); st.a = 0; st.k = []; keep(); }
}
function tick(b) {
  const st = boardState(b);
  if (!st.t0 || st.end) return;
  if (document.visibilityState !== "visible" || Date.now() - lastTouch > IDLE_SECONDS * 1000) return;
  st.a = (st.a || 0) + 1;
  if (st.a % 5 === 0) keep();
}
function markLink(b) {
  const st = boardState(b);
  if (!st.t0 || st.end) return;
  (st.k = st.k || []).push(st.a || 0); keep();
}
function sendTime(b, won) {
  const st = boardState(b);
  if (!timed(b) || !st.t0 || st.sentTime) return;
  st.sentTime = true; keep();
  if (isMe()) return;
  const k = st.k || [];
  const l = k.map((x, i) => x - (i ? k[i - 1] : 0));
  try {
    fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true,
      body: JSON.stringify({ type: "time", board: b, won: !!won, s: st.a || 0, w: Math.round((Date.now() - st.t0) / 1000),
        l, g: st.n || 0, ...ident() }) }).catch(() => {});
  } catch {}
}

function makeTries(live) {
  const go = f => (...a) => { const { board, active } = live.current; if (board && active) f(board, ...a); };
  const on = b => {
    startClock(b);
    send(b, "open"); send(b, "on");
    if (boardState(b).s.includes("look")) send(b, "wake");
  };
  // n: which guess this is. Left out, it's one more than the last.
  const guess = (b, n = boardState(b).n + 1) => {
    on(b);
    const st = boardState(b);
    if (st.end) return;
    st.n = Math.max(st.n, n);
    for (let i = 1; i <= Math.min(st.n, MAX_GUESSES); i++) send(b, `g${i}`);
    keep();
  };
  const finish = (b, won) => {
    if (!boardState(b).n) guess(b);
    const st = boardState(b);
    if (won) markLink(b);   // the last link is the one that scored
    sendTime(b, won);
    send(b, `${won ? "w" : "l"}${Math.min(st.n, MAX_GUESSES)}`);
    st.end = true; keep();
  };
  return {
    open: go(b => send(b, "open")),
    look: go(b => { if (!boardState(b).s.includes("on")) send(b, "look"); }),
    on: go(on), guess: go(guess), finish: go(finish), step: go(send),
    // A correct link that doesn't finish the board (Handoff), for the clock.
    link: go(markLink),
    tick: go(tick),
    // For onClickCapture around a board: any button or box in it is a try.
    tap: e => { if (e.target.closest && e.target.closest("button,input")) go(on)(); },
  };
}

// active: this is a real, unfinished board (not a replay, practice or an old result).
export function useTries(board, active) {
  const live = useRef(null);
  live.current = { board, active };
  const api = useRef(null);
  if (!api.current) api.current = makeTries(live);
  useEffect(() => {
    if (!active || !board) return undefined;
    api.current.open();
    let secs = 0;
    const t = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (++secs >= LOOK_SECONDS) { api.current.look(); clearInterval(t); }
    }, 1000);
    if (!timed(board)) return () => clearInterval(t);
    // Any key, tap or typing on the page keeps the clock running (timed boards).
    const evs = ["pointerdown", "keydown", "input", "touchstart"];
    evs.forEach(e => document.addEventListener(e, touch, true));
    const c = setInterval(() => api.current.tick(), 1000);
    return () => { clearInterval(t); clearInterval(c); evs.forEach(e => document.removeEventListener(e, touch, true)); };
  }, [board, active]);
  return api.current;
}
