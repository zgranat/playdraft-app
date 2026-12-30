import { useEffect, useState } from "react";
import { playedLineupToday } from "./lineupMeta";
import { isMe, ident, isPhone } from "./startSitUi";
import { streakInfo, markPlayed, dayCard, etDay } from "./daily";
import FeedbackBox from "./Feedback";

/* ------------------------------------------------------------------ *
 * "Today's three": the return hook on every result screen.
 *
 * After any game ends, show which of the three dailies this device has
 * already played today, point at the next unplayed one, and count down to
 * midnight ET when all three reset. One more game a visit and a clear "come
 * back at midnight" is the cheapest way to lift daily active users (the goal
 * is 50; see api/daily-stats.js DAU_GOAL).
 *
 * Navigation is by hash (#/four-downs, #/start-sit, #/handoff), which
 * App.js already listens for, so this works from any game's screen.
 * ------------------------------------------------------------------ */

const DISPLAY = "'Barlow Condensed','Arial Narrow',sans-serif";

const fourDownsDone = () => {
  try { const s = JSON.parse(localStorage.getItem("draft_v1")) || {}; return s.lastPlayed === new Date().toDateString(); } catch { return false; }
};
const handoffDone = () => {
  try { const s = JSON.parse(localStorage.getItem("pd_handoff_v1")) || {}; return !!s.done && s.day === etDay(0); } catch { return false; }
};

// House order (Handoff first, see ui-style): the order of the checklist rows.
const GAMES = [
  { id: "handoff", name: "Handoff", hash: "#/handoff", color: "#16A34A", blurb: "Connect two players through teammates", done: handoffDone },
  { id: "fourdowns", name: "Four Downs", hash: "#/four-downs", color: "#F97316", blurb: "16 players, 4 hidden groups", done: fourDownsDone },
  { id: "startsit", name: "Start/Sit", hash: "#/start-sit", color: "#2563EB", blurb: "Beat the House with a real NFL week", done: playedLineupToday },
];
const byId = id => GAMES.find(g => g.id === id);

// Time until midnight ET, as "5h 12m".
const untilReset = () => {
  const now = new Date();
  const et = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const mid = new Date(et); mid.setHours(24, 0, 0, 0);
  const mins = Math.max(0, Math.round((mid - et) / 60000));
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m`;
};

/* ------------------------------------------------------------------ *
 * "Add to home screen": one quiet line under Today's three, phones only.
 * Android/Chrome fires beforeinstallprompt on page load, so it is caught
 * here at module load (App.js imports this file up front) and replayed on
 * tap. iPhone Safari has no prompt, so the tap shows the two-step hint.
 * Hidden once installed, opened from the home screen, or dismissed.
 * The manifest stays display:minimal-ui on purpose: on iPhone a standalone
 * app gets its own storage, which would reset players' streaks.
 * ------------------------------------------------------------------ */
let installEvt = null;
try {
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; });
  window.addEventListener("appinstalled", () => { installEvt = null; try { localStorage.setItem("pd_a2hs", "done"); } catch {} track("a2hs_installed"); });
} catch {}
const isIOS = () => { try { return /iPhone|iPad|iPod/i.test(navigator.userAgent); } catch { return false; } };
const fromHomeScreen = () => {
  try {
    return !!window.navigator.standalone || ["standalone", "minimal-ui", "fullscreen"].some(m => window.matchMedia(`(display-mode: ${m})`).matches);
  } catch { return false; }
};
const a2hsHidden = () => { try { return !!localStorage.getItem("pd_a2hs"); } catch { return true; } };

function HomeScreenLine({ muted, line }) {
  const [state, setState] = useState(() => (!isPhone() || fromHomeScreen() || a2hsHidden() || (!isIOS() && !installEvt) ? "off" : "idle"));
  if (state === "off") return null;
  const hide = (v) => { try { localStorage.setItem("pd_a2hs", v); } catch {} setState("off"); };
  const add = () => {
    track("a2hs_tap");
    if (installEvt) {
      installEvt.prompt();
      installEvt.userChoice.then(c => { if (c && c.outcome === "accepted") hide("done"); }).catch(() => {});
      installEvt = null;
    } else setState("ios");
  };
  const btn = { background: "none", border: "none", padding: 0, cursor: "pointer", color: muted, fontSize: 13 };
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 10, paddingTop: 10, borderTop: `1px solid ${line}`, fontSize: 13, color: muted }}>
      {state === "ios"
        ? <span>Tap <b>Share</b>, then <b>Add to Home Screen</b>.</span>
        : <button onClick={add} style={{ ...btn, textDecoration: "underline", textAlign: "left" }}>Add PlayDraft to your home screen</button>}
      <button onClick={() => hide("x")} aria-label="Dismiss" style={{ ...btn, fontSize: 16, lineHeight: 1, padding: "0 2px" }}>×</button>
    </div>
  );
}

function track(type) {
  if (isMe()) return;
  try {
    fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, ...ident() }) }).catch(() => {});
  } catch {}
}

/* ------------------------------------------------------------------ *
 * Daily reminder in the player's own calendar: no email, no account, no
 * push permission. Apple/Outlook get a static repeating event
 * (public/remind.ics); Google gets its "add event" link. Both open
 * playdraft.app/cal, which lands with utm_source=calendar so the stats can
 * count calendar returns (cal_open, fired in App.js).
 * ------------------------------------------------------------------ */
const googleCal = () => {
  const d = new Date(Date.now() + 86400000);
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: "\u{1F3C8} PlayDraft: today's games are live",
    details: "Start/Sit, Four Downs and Handoff. Keep your streak alive: https://playdraft.app/cal",
    dates: `${ymd}T090000/${ymd}T090500`,
    recur: "RRULE:FREQ=DAILY",
  });
  return `https://calendar.google.com/calendar/render?${q}`;
};
/* ------------------------------------------------------------------ *
 * "Play with your league": one quiet line pointing at the Discord bot
 * (playdraft.app/discord, public/discord.html), which posts the three
 * dailies in a league's server every morning. discord_line counts taps
 * here; the install page counts "Add to Discord" taps (discord_add).
 * Dismissed or tapped once, it stays hidden on this device.
 * ------------------------------------------------------------------ */
const discordHidden = () => { try { return !!localStorage.getItem("pd_discord"); } catch { return true; } };

function DiscordLine({ muted, line }) {
  const [off, setOff] = useState(discordHidden);
  if (off) return null;
  const hide = (v) => { try { localStorage.setItem("pd_discord", v); } catch {} setOff(true); };
  const btn = { background: "none", border: "none", padding: 0, cursor: "pointer", color: muted, fontSize: 13 };
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginTop: 10, paddingTop: 10, borderTop: `1px solid ${line}`, fontSize: 13, color: muted }}>
      <a href="/discord?utm_source=app&utm_content=result" target="_blank" rel="noopener" onClick={() => { track("discord_line"); hide("tap"); }}
        style={{ color: muted, textDecoration: "underline" }}>Add PlayDraft to your league's Discord</a>
      <button onClick={() => hide("x")} aria-label="Dismiss" style={{ ...btn, fontSize: 16, lineHeight: 1, padding: "0 2px" }}>×</button>
    </div>
  );
}

/* Tomorrow's Handoff pair, from public/daily/handoff-pairs.json (written by
   scripts/build-seo.mjs). The two names are the puzzle's prompt, not its
   answer, and an open question overnight is a reason to come back. */
let pairsCache = null;
function useTomorrowPair() {
  const [pair, setPair] = useState(null);
  useEffect(() => {
    let live = true;
    const pick = p => { const t = p && p[etDay(1)]; if (live && t) setPair(t); };
    if (pairsCache) pick(pairsCache);
    else fetch("/daily/handoff-pairs.json").then(r => (r.ok ? r.json() : null)).then(p => { pairsCache = p; pick(p); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return pair;
}

const SHORT = { startsit: "ss", fourdowns: "fd", handoff: "ho" };

/* Which game each result screen sends players to next. This replaces the
   Dec 18 ring (Start/Sit -> Four Downs -> Handoff), which made Four Downs the
   first pick after Start/Sit. Week of Dec 14-20: Four Downs solved 17% of the
   time, and the only path players actually took was Handoff -> Start/Sit. So
   Handoff and Start/Sit lead into each other, Four Downs sends players to
   Handoff, and Four Downs is never the first pick while another is left. */
const NEXT_ORDER = {
  handoff: ["startsit", "fourdowns"],
  startsit: ["handoff", "fourdowns"],
  fourdowns: ["handoff", "startsit"],
};
const nextOrder = (current) => (NEXT_ORDER[current] ? [...NEXT_ORDER[current], current].map(byId) : GAMES);
const todayRows = (current) => nextOrder(current).map(g => ({ ...g, played: g.id === current || g.done() }));

// A tap from one game's result screen to another's. nextup_<to> counts
// arrivals per game; go_<from>_<to> says which game sent them.
const goTo = (current, g) => {
  track(`nextup_${g.id}`);
  if (SHORT[current]) track(`go_${SHORT[current]}_${SHORT[g.id]}`);
  window.location.hash = g.hash;
  try { window.scrollTo(0, 0); } catch {}
};

// lean: Handoff's result, where UpNext above already has today's games and the
// one SHARE button is the only share.
export default function NextUp({ current, dark, lean }) {
  const [, tick] = useState(0);
  const [copied, setCopied] = useState(false);
  const [info, setInfo] = useState(streakInfo);
  useEffect(() => { const t = setInterval(() => tick(x => x + 1), 30000); return () => clearInterval(t); }, []);
  // Today's three only shows after a daily game is finished, so this is
  // where a day counts toward the PlayDraft streak.
  // (Start/Sit also shows it after a replayed or challenge week, so that one
  // counts only when today's week is done.)
  useEffect(() => { if (current !== "startsit" || playedLineupToday()) setInfo(markPlayed()); }, [current]);
  const tomorrow = useTomorrowPair();
  const fg = dark ? "#E5E7EB" : "#111827", muted = dark ? "#9CA3AF" : "#6B7280";
  const panel = dark ? "#131A26" : "#fff", line = dark ? "#263042" : "#E5E7EB";
  const rows = todayRows(current);
  const left = rows.filter(r => !r.played);
  const go = (g) => goTo(current, g);
  // One message with every game played today, Wordle-style. Shown once two
  // are done; a single game already has its own share button above.
  const shareDay = () => {
    const txt = dayCard(rows.filter(r => r.played).map(r => SHORT[r.id]));
    track("day_share");
    if (isPhone() && navigator.share) { navigator.share({ text: txt }).catch(() => {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
  };
  const { streak, best } = info;
  return (
    <div style={{ margin: "14px 0 0", background: panel, border: `1px solid ${line}`, borderRadius: 14, padding: "12px 14px", textAlign: "left", color: fg }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10, paddingBottom: 10, borderBottom: `1px solid ${line}` }}>
        <span style={{ fontSize: 26, lineHeight: 1 }}>{"\u{1F525}"}</span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontFamily: DISPLAY, fontWeight: 800, fontSize: 22, lineHeight: 1 }}>
            {streak <= 1 ? "STREAK STARTED: DAY 1" : `${streak}-DAY STREAK`}{best > streak ? <span style={{ fontSize: 14, color: muted, fontWeight: 700 }}> · BEST {best}</span> : null}
          </span>
          <span style={{ display: "block", fontSize: 13, color: muted, marginTop: 2 }}>
            {streak <= 1 ? "Play any game tomorrow to make it 2." : "Play any one game tomorrow to keep it alive."}
          </span>
        </span>
      </div>
      {!lean && <><div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 13, letterSpacing: "1.2px", color: muted }}>
          TODAY'S THREE · {3 - left.length}/3 PLAYED
        </div>
        <div style={{ fontSize: 12, color: muted }}>New games in {untilReset()}</div>
      </div>
      {left.length === 0 ? (
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 20, marginTop: 6 }}>Clean sweep. All three reset at midnight ET.</div>
      ) : left.slice(0, 1).map((g, i) => (
        <button key={g.id} onClick={() => go(g)} style={{ display: "flex", alignItems: "center", width: "100%", gap: 10, marginTop: 8, padding: "10px 12px",
          borderRadius: 10, border: i === 0 ? `2px solid ${g.color}` : `1px solid ${line}`, background: i === 0 ? (dark ? "rgba(255,255,255,.04)" : "#F9FAFB") : "transparent",
          color: fg, cursor: "pointer", textAlign: "left" }}>
          <span style={{ width: 10, height: 10, borderRadius: 5, background: g.color, flex: "none" }} />
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: "block", fontFamily: DISPLAY, fontWeight: 800, fontSize: 19, lineHeight: 1.05, textTransform: "uppercase" }}>{g.name}</span>
            <span style={{ display: "block", fontSize: 13, color: muted }}>{g.blurb}</span>
          </span>
          <span style={{ fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: 16, color: "#fff", background: g.color, padding: "5px 12px",
            clipPath: "polygon(7px 0,100% 0,calc(100% - 7px) 100%,0 100%)" }}>PLAY</span>
        </button>
      ))}
      {left.length <= 1 && (
        <button onClick={shareDay} style={{ width: "100%", marginTop: 10, padding: "11px", borderRadius: 10, border: "none", background: fg, color: panel,
          fontFamily: DISPLAY, fontWeight: 800, fontSize: 17, letterSpacing: ".04em", cursor: "pointer" }}>
          {copied ? "COPIED" : `\u{1F4F2} SHARE YOUR DAY (${3 - left.length}/3)`}
        </button>
      )}</>}
      {tomorrow && (
        <div style={{ ...(lean ? {} : { marginTop: 10, paddingTop: 10, borderTop: `1px solid ${line}` }), fontSize: 13, color: muted }}>
          <span style={{ fontFamily: DISPLAY, fontWeight: 800, letterSpacing: "1.2px" }}>TOMORROW'S HANDOFF</span>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 19, color: fg, lineHeight: 1.1, marginTop: 2 }}>{tomorrow[0]} {"\u279C"} {tomorrow[1]}</div>
          <div>Can you connect them? Unlocks in {untilReset()}.</div>
        </div>
      )}
      <HomeScreenLine muted={muted} line={line} />
      <DiscordLine muted={muted} line={line} />
      <FeedbackBox game={current} dark={dark} fg={fg} muted={muted} line={line} />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * "Up next": the top of every result screen, right under the share
 * buttons. Two parts:
 *
 * 1. Today's checklist: all three dailies, ticked or not, so finishing one
 *    makes the other two read as unfinished business. Then one big tap
 *    into the next game (see NEXT_ORDER). At 3/3 it closes the day out.
 * 2. The reminder ask (FinishAsk), at the moment a game ends instead of
 *    buried at the bottom: one tap adds a daily 9am calendar reminder.
 *
 * No unlimited play: this only points at today's other puzzles.
 * ------------------------------------------------------------------ */
export function UpNext({ current, dark, won, style }) {
  const rows = todayRows(current);
  const left = rows.filter(r => !r.played);
  const g = left[0];
  const fg = dark ? "#E5E7EB" : "#111827", muted = dark ? "#9CA3AF" : "#6B7280";
  const panel = dark ? "#131A26" : "#fff", line = dark ? "#263042" : "#E5E7EB";
  const n = 3 - left.length;
  return (
    <div style={{ margin: "14px 0 0", textAlign: "left", color: fg, ...style }}>
      <div style={{ background: panel, border: `1px solid ${line}`, borderRadius: 12, padding: "10px 12px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
          <span style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 13, letterSpacing: "1.2px", color: muted }}>TODAY · {n} OF 3 DONE</span>
          <span style={{ fontSize: 12, color: muted }}>{left.length ? `Resets in ${untilReset()}` : `New games in ${untilReset()}`}</span>
        </div>
        <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
          {GAMES.map(x => {
            const r = rows.find(y => y.id === x.id);
            const st = { flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 5, padding: "7px 6px", borderRadius: 8,
              border: r.played ? `1px solid ${x.color}` : `1px dashed ${line}`, background: r.played ? (dark ? "rgba(255,255,255,.04)" : "#F9FAFB") : "transparent",
              color: r.played ? fg : muted, fontFamily: DISPLAY, fontWeight: 800, fontSize: 14, lineHeight: 1, textTransform: "uppercase", whiteSpace: "nowrap" };
            const mark = (
              <span aria-hidden="true" style={{ flex: "none", width: 16, height: 16, borderRadius: 8, display: "inline-flex", alignItems: "center", justifyContent: "center",
                fontSize: 11, color: "#fff", background: r.played ? x.color : "transparent", border: r.played ? "none" : `1.5px solid ${x.color}` }}>{r.played ? "\u2713" : ""}</span>
            );
            const label = <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{x.name}</span>;
            return r.played
              ? <span key={x.id} style={st} aria-label={`${x.name}: done`}>{mark}{label}</span>
              : <button key={x.id} onClick={() => goTo(current, x)} style={{ ...st, cursor: "pointer" }} aria-label={`${x.name}: not played yet`}>{mark}{label}</button>;
          })}
        </div>
        {g ? (
          <button onClick={() => goTo(current, g)} aria-label={`Up next: play ${g.name}`}
            style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", marginTop: 10, padding: "12px 14px", border: "none", borderRadius: 10,
              background: g.color, color: "#fff", cursor: "pointer", textAlign: "left", boxShadow: dark ? "none" : "0 3px 12px rgba(0,0,0,.18)" }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontFamily: DISPLAY, fontWeight: 800, fontSize: 12, letterSpacing: "1.2px", opacity: 0.85 }}>UP NEXT</span>
              <span style={{ display: "block", fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: 26, lineHeight: 1.05, textTransform: "uppercase" }}>
                Play {g.name}
              </span>
              <span style={{ display: "block", fontSize: 13, opacity: 0.92 }}>{g.blurb}</span>
            </span>
            <span style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 30, lineHeight: 1, flex: "none" }}>{"\u279C"}</span>
          </button>
        ) : (
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 19, marginTop: 8 }}>Clean sweep. All three reset at midnight ET.</div>
        )}
      </div>
      <FinishAsk current={current} won={won} dark={dark} fg={fg} muted={muted} panel={panel} line={line} />
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * The reminder ask, at the finish moment.
 *
 * Shown right under Up next once a game ends: always after a win, and
 * after a loss only when there is a 2+ day PlayDraft streak to protect.
 * One tap adds a daily 9am calendar reminder (Apple Calendar on iPhone/Mac,
 * Google Calendar elsewhere; the other is one small link away). Email is
 * offered as the fallback, inside the same card.
 *
 * Rules: at most one result screen a day shows it (localStorage pd_ask =
 * { d: day, g: game }), never once a reminder is set (calendar or email),
 * and three dismissals turn it off for good on this device.
 *
 * Events, so the readout can split reminder signups by placement:
 * rem_shown_<g>, rem_cal_<g>, rem_mail_<g> (g = fd / ss / ho), rem_x.
 * cal_add still fires on a calendar add, as it did from the old line in
 * Today's three, so the existing calendar row keeps counting.
 * ------------------------------------------------------------------ */
const ASK_KEY = "pd_ask";
const readAsk = () => { try { return JSON.parse(localStorage.getItem(ASK_KEY)) || {}; } catch { return {}; } };
const writeAsk = (s) => { try { localStorage.setItem(ASK_KEY, JSON.stringify(s)); } catch {} };
const reminderOn = () => {
  try { return !!localStorage.getItem("draft_sub") || ["apple", "google"].includes(localStorage.getItem("pd_cal")); } catch { return true; }
};

// Should this result screen show the ask? Claims today's one showing.
function claimAsk(current, want) {
  if (!want || reminderOn()) return false;
  const s = readAsk(), today = etDay(0);
  if ((s.x || 0) >= 3) return false;
  if (s.d === today) return s.g === current && !s.off;
  writeAsk({ ...s, d: today, g: current, off: false });
  track(`rem_shown_${SHORT[current]}`);
  return true;
}

// For the email forms lower on each result screen: true when this game's
// result screen is today's one ask (shown, answered or dismissed), so a
// screen never asks twice.
export const askShowing = (current) => {
  const s = readAsk();
  return s.d === etDay(0) && s.g === current;
};

function FinishAsk({ current, won, dark, fg, muted, panel, line }) {
  const info = streakInfo();
  // This finish counts toward today, even before Today's three records it.
  const streak = info.playedToday ? info.streak : info.streak + 1;
  const [state, setState] = useState(() => (claimAsk(current, won || streak >= 2) ? "ask" : "off"));
  const [email, setEmail] = useState("");
  const apple = isIOS() || /Macintosh/i.test(navigator.userAgent || "");
  if (state === "off") return null;
  const g = SHORT[current];

  const addCal = (via) => {
    track("cal_add");
    track(`rem_cal_${g}`);
    try { localStorage.setItem("pd_cal", via); } catch {}
    writeAsk({ ...readAsk(), off: true });
    if (via === "google") window.open(googleCal(), "_blank", "noopener");
    else window.location.href = "/remind.ics";
    setState("done");
  };
  const dismiss = () => {
    const s = readAsk();
    writeAsk({ ...s, off: true, x: (s.x || 0) + 1 });
    track("rem_x");
    setState("off");
  };
  const sendEmail = () => {
    const v = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { setState("bad"); return; }
    setState("sending");
    fetch("/api/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: v, game: current, hello: 1 }) })
      .then(r => r.json())
      .then(d => {
        if (d && d.ok) { try { localStorage.setItem("draft_sub", "1"); } catch {} writeAsk({ ...readAsk(), off: true }); track(`rem_mail_${g}`); setState("done"); }
        else setState("email");
      })
      .catch(() => setState("email"));
  };

  const box = { marginTop: 10, background: panel, border: `1px solid ${line}`, borderRadius: 12, padding: "10px 12px", fontSize: 13, color: muted };
  if (state === "done") {
    return <div style={{ ...box, color: fg, fontWeight: 600 }}>{"\u2713"} Reminder set. See you tomorrow.</div>;
  }
  const head = won
    ? (streak >= 2 ? `${streak}-DAY STREAK. KEEP IT GOING.` : "DAY 1 OF YOUR STREAK")
    : `DON'T LET ONE GAME END A ${streak}-DAY STREAK`;
  const sub = won
    ? "New games drop at midnight ET. Get a 9am heads-up."
    : "Any game tomorrow keeps it alive. Get a 9am heads-up.";
  const small = { background: "none", border: "none", padding: 0, cursor: "pointer", color: muted, fontSize: 13, textDecoration: "underline" };
  const emailMode = state === "email" || state === "bad" || state === "sending";
  return (
    <div style={box}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 17, lineHeight: 1.1, color: fg }}>{head}</div>
          <div style={{ marginTop: 2 }}>{sub}</div>
        </div>
        <button onClick={dismiss} aria-label="No thanks" style={{ ...small, textDecoration: "none", fontSize: 18, lineHeight: 1, padding: "0 2px" }}>×</button>
      </div>
      {emailMode ? (
        <>
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <input type="email" inputMode="email" autoComplete="email" placeholder="you@email.com" value={email} autoFocus
            onChange={e => setEmail(e.target.value)} onKeyDown={e => { if (e.key === "Enter") sendEmail(); }}
            style={{ flex: 2, minWidth: 0, fontSize: 16, padding: "9px 10px", borderRadius: 8, border: `1.5px solid ${state === "bad" ? "#B91C1C" : line}`, background: dark ? "#0B0F19" : "#fff", color: fg }} />
          <button onClick={sendEmail} disabled={state === "sending"} style={{ flex: 1, border: "none", borderRadius: 8, background: fg, color: panel, fontFamily: DISPLAY, fontWeight: 800, fontSize: 15, cursor: "pointer" }}>
            {state === "sending" ? "..." : "EMAIL ME"}
          </button>
        </div>
        <div style={{ marginTop: 6 }}>One email a day at 8:30am ET, plus one hello from Zack. Unsubscribe anytime.</div>
        </>
      ) : (
        <>
          <button onClick={() => addCal(apple ? "apple" : "google")}
            style={{ width: "100%", marginTop: 8, padding: "10px", borderRadius: 8, border: "none", background: fg, color: panel,
              fontFamily: DISPLAY, fontWeight: 800, fontSize: 17, letterSpacing: ".04em", cursor: "pointer" }}>
            REMIND ME AT 9AM
          </button>
          <div style={{ display: "flex", gap: 14, marginTop: 6 }}>
            <button onClick={() => addCal(apple ? "google" : "apple")} style={small}>{apple ? "Use Google Calendar" : "Apple / Outlook"}</button>
            <button onClick={() => setState("email")} style={small}>Email me instead</button>
          </div>
        </>
      )}
    </div>
  );
}
