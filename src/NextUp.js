import { useEffect, useState } from "react";
import { playedLineupToday } from "./lineupMeta";
import { isMe, ident } from "./startSitUi";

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
const etDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

const fourDownsDone = () => {
  try { const s = JSON.parse(localStorage.getItem("draft_v1")) || {}; return s.lastPlayed === new Date().toDateString(); } catch { return false; }
};
const handoffDone = () => {
  try { const s = JSON.parse(localStorage.getItem("pd_handoff_v1")) || {}; return !!s.done && s.day === etDay(); } catch { return false; }
};

const GAMES = [
  { id: "startsit", name: "Start/Sit", hash: "#/start-sit", color: "#2563EB", blurb: "Beat the House with a real NFL week", done: playedLineupToday },
  { id: "fourdowns", name: "Four Downs", hash: "#/four-downs", color: "#F97316", blurb: "16 players, 4 hidden groups", done: fourDownsDone },
  { id: "handoff", name: "Handoff", hash: "#/handoff", color: "#16A34A", blurb: "Connect two players through teammates", done: handoffDone },
];

// Time until midnight ET, as "5h 12m".
const untilReset = () => {
  const now = new Date();
  const et = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const mid = new Date(et); mid.setHours(24, 0, 0, 0);
  const mins = Math.max(0, Math.round((mid - et) / 60000));
  return `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, "0")}m`;
};

function track(type) {
  if (isMe()) return;
  try {
    fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, ...ident() }) }).catch(() => {});
  } catch {}
}

export default function NextUp({ current, dark }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick(x => x + 1), 30000); return () => clearInterval(t); }, []);
  const fg = dark ? "#E5E7EB" : "#111827", muted = dark ? "#9CA3AF" : "#6B7280";
  const panel = dark ? "#131A26" : "#fff", line = dark ? "#263042" : "#E5E7EB";
  const rows = GAMES.map(g => ({ ...g, played: g.id === current || g.done() }));
  const left = rows.filter(r => !r.played);
  const go = (g) => {
    track(`nextup_${g.id}`);
    window.location.hash = g.hash;
    try { window.scrollTo(0, 0); } catch {}
  };
  return (
    <div style={{ margin: "14px 0 0", background: panel, border: `1px solid ${line}`, borderRadius: 14, padding: "12px 14px", textAlign: "left", color: fg }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 13, letterSpacing: "1.2px", color: muted }}>
          TODAY'S THREE · {3 - left.length}/3 PLAYED
        </div>
        <div style={{ fontSize: 12, color: muted }}>New games in {untilReset()}</div>
      </div>
      {left.length === 0 ? (
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 20, marginTop: 6 }}>Clean sweep. All three reset at midnight ET.</div>
      ) : left.map((g, i) => (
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
    </div>
  );
}
