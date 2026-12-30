import { useEffect, useState } from "react";
import { playedLineupToday } from "./lineupMeta";
import { isMe, ident, isPhone } from "./startSitUi";
import { streakInfo, markPlayed, dayCard, etDay } from "./daily";

/* ------------------------------------------------------------------ *
 * What sits under SHARE on every result screen: UpNext (today's three and
 * the next game), then NextUp (one small box: the streak and tomorrow's
 * game). Zack, Dec 29, 2026: anything more made the screen too busy, so the
 * daily reminder, home screen, Discord and share-your-day links live on the
 * home page (HomeLinks below) and the numbers in the Locker Room. One more game a visit and a clear "come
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
 * "Add to home screen": a link on the home page, phones only.
 * Android/Chrome fires beforeinstallprompt on page load, so it is caught
 * here at module load (App.js imports this file up front) and replayed on
 * tap. iPhone Safari has no prompt, so the tap shows the two-step hint.
 * Hidden once installed or opened from the home screen.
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
const a2hsDone = () => { try { return localStorage.getItem("pd_a2hs") === "done"; } catch { return true; } };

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

// tomorrow: [heading, name] of the game to come back for; Handoff's pair if left out.
export default function NextUp({ current, dark, tomorrow }) {
  const [info, setInfo] = useState(streakInfo);
  // This only shows after a daily game is finished, so it is where a day
  // counts toward the PlayDraft streak. (Start/Sit also shows it after a
  // replayed or challenge week; that one counts only when today's is done.)
  useEffect(() => { if (current !== "startsit" || playedLineupToday()) setInfo(markPlayed()); }, [current]);
  const pair = useTomorrowPair();
  const fg = dark ? "#E5E7EB" : "#111827", muted = dark ? "#9CA3AF" : "#6B7280";
  const panel = dark ? "#131A26" : "#fff", line = dark ? "#263042" : "#E5E7EB";
  const { streak, best } = info;
  const [head, name] = tomorrow || (pair ? ["TOMORROW'S HANDOFF", `${pair[0]} \u279C ${pair[1]}`] : ["TOMORROW", "Three new games"]);
  const small = { fontFamily: DISPLAY, fontWeight: 800, fontSize: 13, letterSpacing: "1.2px", color: muted };
  return (
    <div data-next-up="" style={{ margin: "10px 0 0", background: panel, border: `1px solid ${line}`, borderRadius: 12, padding: "10px 12px", textAlign: "left", color: fg }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <span style={small}>{head}</span>
        <span style={{ ...small, letterSpacing: ".5px", flex: "none" }}>{streak || 1}-DAY STREAK{best > streak ? ` \u00B7 BEST ${best}` : ""}</span>
      </div>
      <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 20, lineHeight: 1.1, marginTop: 3 }}>{name}</div>
      <div style={{ fontSize: 13, color: muted, marginTop: 2 }}>{streak <= 1 ? "Play any game tomorrow to make it 2 days." : "Play any game tomorrow to keep the streak."}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * "Up next": right under the share button. Today's checklist: all three
 * dailies, ticked or not, so finishing one makes the other two read as
 * unfinished business. Then one big tap into the next game (see NEXT_ORDER).
 * At 3/3 it closes the day out.
 *
 * No unlimited play: this only points at today's other puzzles.
 * ------------------------------------------------------------------ */
export function UpNext({ current, dark, style }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick(x => x + 1), 30000); return () => clearInterval(t); }, []);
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
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Links at the foot of the home page. They were on the result screens until
 * Dec 29, 2026: the reminder ask was shown 54 times in a week there with no
 * sign-ups. The reminder is a daily 9am calendar event (Apple on iPhone/Mac,
 * Google elsewhere) or the 8:30am email.
 *
 * Events: rem_cal_home and rem_mail_home (cal_add still fires too), a2hs_tap,
 * discord_line, day_share.
 * ------------------------------------------------------------------ */
export function HomeLinks({ dark, link }) {
  const [open, setOpen] = useState("");   // "" | remind | ios
  const [copied, setCopied] = useState(false);
  const [canInstall, setCanInstall] = useState(!!installEvt);
  useEffect(() => {
    const f = () => setCanInstall(!!installEvt);
    window.addEventListener("beforeinstallprompt", f);
    return () => window.removeEventListener("beforeinstallprompt", f);
  }, []);
  const install = isPhone() && !fromHomeScreen() && !a2hsDone() && (isIOS() || canInstall);
  const add = () => {
    track("a2hs_tap");
    if (!installEvt) { setOpen(o => (o === "ios" ? "" : "ios")); return; }
    installEvt.prompt();
    installEvt = null; setCanInstall(false);
  };
  // One message with every game played today, once two are done.
  const played = GAMES.filter(g => g.done()).map(g => SHORT[g.id]);
  const shareDay = () => {
    const txt = dayCard(played);
    track("day_share");
    if (isPhone() && navigator.share) { navigator.share({ text: txt }).catch(() => {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
  };
  return (
    <>
      {link("DAILY REMINDER \u2192", () => setOpen(o => (o === "remind" ? "" : "remind")))}
      {install && link("ADD TO HOME SCREEN \u2192", add)}
      {link("DISCORD BOT \u2192", () => track("discord_line"), "/discord?utm_source=app&utm_content=home")}
      {played.length >= 2 && link(copied ? "COPIED" : "SHARE YOUR DAY \u2192", shareDay)}
      {open === "ios" && <div style={{ flexBasis: "100%", textAlign: "center", fontSize: 14, color: dark ? "#A3ACBA" : "#4B5563" }}>Tap <b>Share</b> in your browser, then <b>Add to Home Screen</b>.</div>}
      {open === "remind" && <Reminder dark={dark} />}
    </>
  );
}

function Reminder({ dark }) {
  const [state, setState] = useState("ask");   // ask | bad | sending | failed | done
  const [email, setEmail] = useState("");
  const apple = isIOS() || /Macintosh/i.test(navigator.userAgent || "");
  const fg = dark ? "#E5E7EB" : "#111827", muted = dark ? "#9CA3AF" : "#6B7280";
  const panel = dark ? "#131A26" : "#fff", line = dark ? "#263042" : "#E5E7EB";
  const box = { flexBasis: "100%", background: panel, border: `1px solid ${line}`, borderRadius: 14, padding: "12px 14px", fontSize: 13, color: muted, textAlign: "left" };
  if (state === "done") return <div style={{ ...box, color: fg, fontWeight: 600 }}>{"\u2713"} Reminder set. See you tomorrow.</div>;

  const addCal = (via) => {
    track("cal_add");
    track("rem_cal_home");
    try { localStorage.setItem("pd_cal", via); } catch {}
    if (via === "google") window.open(googleCal(), "_blank", "noopener");
    else window.location.href = "/remind.ics";
    setState("done");
  };
  const sendEmail = () => {
    const v = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { setState("bad"); return; }
    setState("sending");
    fetch("/api/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: v, game: "home", hello: 1 }) })
      .then(r => r.json())
      .then(d => {
        if (!d || !d.ok) { setState("failed"); return; }
        try { localStorage.setItem("draft_sub", "1"); } catch {}
        track("rem_mail_home"); setState("done");
      })
      .catch(() => setState("failed"));
  };
  return (
    <div style={box}>
      <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 17, lineHeight: 1.1, color: fg }}>NEW GAMES EVERY MIDNIGHT ET</div>
      <button onClick={() => addCal(apple ? "apple" : "google")}
        style={{ width: "100%", marginTop: 8, padding: "10px", borderRadius: 8, border: "none", background: fg, color: panel,
          fontFamily: DISPLAY, fontWeight: 800, fontSize: 17, letterSpacing: ".04em", cursor: "pointer" }}>
        REMIND ME AT 9AM
      </button>
      <button onClick={() => addCal(apple ? "google" : "apple")} style={{ background: "none", border: "none", padding: "6px 0", cursor: "pointer", color: muted, fontSize: 13, textDecoration: "underline" }}>
        {apple ? "Use Google Calendar" : "Apple / Outlook"}</button>
      <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
        <input type="email" inputMode="email" autoComplete="email" placeholder="you@email.com" value={email}
          onChange={e => setEmail(e.target.value)} onKeyDown={e => { if (e.key === "Enter") sendEmail(); }}
          style={{ flex: 2, minWidth: 0, fontSize: 16, padding: "9px 10px", borderRadius: 8, border: `1.5px solid ${state === "bad" ? "#B91C1C" : line}`, background: dark ? "#0B0F19" : "#fff", color: fg }} />
        <button onClick={sendEmail} disabled={state === "sending"} style={{ flex: 1, border: "none", borderRadius: 8, background: fg, color: panel, fontFamily: DISPLAY, fontWeight: 800, fontSize: 15, cursor: "pointer" }}>
          {state === "sending" ? "..." : "EMAIL ME"}
        </button>
      </div>
      <div style={{ marginTop: 6 }}>{state === "failed" ? "Couldn't sign up. Try again later." : "One email a day at 8:30am ET, plus one hello from Zack. Unsubscribe anytime."}</div>
    </div>
  );
}
