import { useState } from "react";
import { isMe, ident } from "./startSitUi";

/* ------------------------------------------------------------------ *
 * Feedback box, behind the FEEDBACK link on the home page. (It was on every
 * result screen too until Dec 29, 2026.)
 *
 * One tap is enough (Loved it / It's OK / Not for me); the text box is
 * optional. Answers go to /api/event as type "feedback" and land in the
 * Upstash list feedback:log, which the daily stats email, the /stats
 * dashboard and the weekly Analyst agent all read. Shown once per game
 * per day on this device, so it never nags.
 * ------------------------------------------------------------------ */

const DISPLAY = "'Barlow Condensed','Arial Narrow',sans-serif";
const etDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const KEY = "pd_feedback";
const RATINGS = [
  { id: "up", label: "Loved it" },
  { id: "meh", label: "It's OK" },
  { id: "down", label: "Not for me" },
];
const PROMPT = {
  up: "What would make you come back tomorrow?",
  meh: "What would make it better?",
  down: "What's missing or annoying?",
};

const sentToday = (game) => {
  try { const s = JSON.parse(localStorage.getItem(KEY)) || {}; return s[game] === etDay(); } catch { return false; }
};
const markSent = (game) => {
  try { const s = JSON.parse(localStorage.getItem(KEY)) || {}; s[game] = etDay(); localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
};

export function sendFeedback(game, rating, text) {
  if (isMe()) return;
  try {
    fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "feedback", game, rating, text: String(text || "").slice(0, 500), ...ident() }) }).catch(() => {});
  } catch {}
}

export default function FeedbackBox({ game, dark, line, muted, fg, always, bare, title }) {
  const [state, setState] = useState(() => (!always && sentToday(game) ? "hidden" : "ask"));
  const [rating, setRating] = useState(null);
  const [text, setText] = useState("");
  if (state === "hidden") return null;
  fg = fg || (dark ? "#E5E7EB" : "#111827");
  muted = muted || (dark ? "#9CA3AF" : "#6B7280");
  line = line || (dark ? "#263042" : "#E5E7EB");

  const pick = (r) => {
    setRating(r);
    // The tap alone is recorded right away, so a player who leaves without
    // typing still counts. The text, if any, follows as a second entry.
    if (!rating) { sendFeedback(game, r, ""); markSent(game); }
  };
  const submit = () => {
    if (text.trim()) sendFeedback(game, rating || "none", text.trim());
    markSent(game);
    setState("thanks");
  };

  if (state === "thanks") {
    return <div style={{ ...(bare ? {} : { marginTop: 10, paddingTop: 10, borderTop: `1px solid ${line}` }), fontSize: 13, color: muted }}>Thanks. We read every one.</div>;
  }
  const chip = (r) => (
    <button key={r.id} onClick={() => pick(r.id)} style={{ flex: 1, padding: "7px 4px", borderRadius: 8, cursor: "pointer", fontSize: 13,
      border: `1px solid ${rating === r.id ? fg : line}`, background: rating === r.id ? (dark ? "rgba(255,255,255,.08)" : "#F3F4F6") : "transparent",
      color: fg, fontWeight: rating === r.id ? 700 : 400 }}>{r.label}</button>
  );
  return (
    <div style={bare ? { textAlign: "left" } : { marginTop: 10, paddingTop: 10, borderTop: `1px solid ${line}`, textAlign: "left" }}>
      <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 13, letterSpacing: "1.2px", color: muted }}>{title || "HOW WAS TODAY'S GAME?"}</div>
      <div style={{ display: "flex", gap: 6, marginTop: 6 }}>{RATINGS.map(chip)}</div>
      {rating && (
        <div style={{ marginTop: 8 }}>
          <textarea value={text} onChange={e => setText(e.target.value.slice(0, 500))} rows={2} placeholder={PROMPT[rating]}
            style={{ width: "100%", boxSizing: "border-box", fontSize: 14, padding: 8, borderRadius: 8, border: `1px solid ${line}`,
              background: dark ? "#0B0F19" : "#fff", color: fg, fontFamily: "inherit", resize: "vertical" }} />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
            <span style={{ fontSize: 12, color: muted }}>Optional. Anonymous.</span>
            <button onClick={submit} style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 15, padding: "5px 14px", borderRadius: 6, border: "none",
              background: fg, color: dark ? "#111827" : "#fff", cursor: "pointer" }}>{text.trim() ? "SEND" : "DONE"}</button>
          </div>
        </div>
      )}
    </div>
  );
}
