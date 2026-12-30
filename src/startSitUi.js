/* Shared Start/Sit UI pieces: theme, player faces, number formatting and
   the anonymous id. Kept apart from StartSitDraft.js so Handoff and NextUp can
   use them without downloading the historical bank. */
import { useState } from "react";

export const IMG = "https://static.www.nfl.com/image/";

export const matchup = r => (r <= 10 ? "Easy" : r >= 23 ? "Tough" : "Fair");

export const DISPLAY = "'Barlow Condensed','Arial Narrow',sans-serif";

export const BODY = "'Barlow',system-ui,-apple-system,sans-serif";

export const theme = dark => dark ? {
  bg: "#0B0F19", panel: "#131A26", panelHi: "#1B2433", line: "#263042",
  fg: "#F3F4F6", muted: "#A3ACBA", dim: "#8792A2", accent: "#60A5FA",
  ink: "#F3F4F6", onInk: "#0B0F19", win: "#4ADE80", loss: "#F87171",
  winBg: "#14321F", lossBg: "#3A1616", pick: "#1E293B",
} : {
  bg: "#F3F4F6", panel: "#FFFFFF", panelHi: "#F9FAFB", line: "#E5E7EB",
  fg: "#111827", muted: "#4B5563", dim: "#6B7280", accent: "#1D4ED8",
  ink: "#111827", onInk: "#FFFFFF", win: "#15803D", loss: "#B91C1C",
  winBg: "#DCFCE7", lossBg: "#FEE2E2", pick: "#EFF6FF",
};

export const CLUB = {
  ARI:"#97233F",ATL:"#A71930",BAL:"#241773",BUF:"#00338D",CAR:"#0085CA",CHI:"#C83803",
  CIN:"#FB4F14",CLE:"#FF3C00",DAL:"#7F9695",DEN:"#FB4F14",DET:"#0076B6",GB:"#203731",
  HOU:"#A71930",IND:"#0058A3",JAX:"#9F792C",KC:"#E31837",LA:"#866D4B",LAC:"#0080C6",
  LAR:"#866D4B",LV:"#5f6266",MIA:"#008E97",MIN:"#4F2683",NE:"#002244",NO:"#9F8958",
  NYG:"#0B2265",NYJ:"#12674A",OAK:"#5f6266",PHI:"#004C54",PHO:"#97233F",PIT:"#101820",RAI:"#5f6266",SD:"#0080C6",
  SEA:"#002244",SF:"#AA0000",STL:"#866D4B",TB:"#D50A0A",TEN:"#4B92DB",WAS:"#5A1414",
};

// Plays that must not count in the stats: the owner's own devices (set once
// with playdraft.app/?me=1) and automated browsers (agent tests, recorders).
export const isMe = () => { try { return localStorage.getItem("pd_me") === "1" || !!navigator.webdriver; } catch { return false; } };

export const ident = () => {
  try { return { id: localStorage.getItem("pd_anon_id") || "unknown", src: localStorage.getItem("pd_src") || "unknown" }; }
  catch { return { id: "unknown", src: "unknown" }; }
};

export const isPhone = () => { try { return /iPhone|iPad|Android/i.test(navigator.userAgent); } catch { return false; } };

export const subscribed = () => { try { return !!localStorage.getItem("draft_sub"); } catch { return false; } };

export const f1 = n => (Math.round(n * 10) / 10).toFixed(1);

export const ord = n => { const t = n % 100, u = n % 10; return n + (t >= 11 && t <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[u] || "th")); };

export const initials = n => { const p = String(n).trim().split(/\s+/); return ((p[0] || "")[0] || "") + ((p[p.length - 1] || "")[0] || ""); };

export const shortName = n => { const p = String(n).trim().split(/\s+/); return p.length > 1 ? `${p[0][0]}. ${p.slice(1).join(" ")}` : n; };

export function statLine(s) {
  const out = [];
  if (!s) return "";
  if (s.pass) { const [c, a, y, td, i] = s.pass; out.push(`${c}/${a}, ${y} yd`); if (td) out.push(`${td} TD`); if (i) out.push(`${i} INT`); }
  if (s.rush) { const [c, y, td] = s.rush; out.push(`${c} car, ${y} yd`); if (td) out.push(`${td} TD`); }
  if (s.rec) { const [r, , y, td] = s.rec; out.push(`${r} rec, ${y} yd`); if (td) out.push(`${td} TD`); }
  if (s.fum) out.push(`${s.fum} fum`);
  return out.join(" · ");
}

// Photo addresses to try, best first. t.own is our own copy of a free photo
// (scripts/handoff_photos.py), for players whose NFL photo is a blank helmet.
export const faceSrcs = t => [t.own, t.shot && `${IMG}${t.shot.replace(/^(upload|private)\//, "$1/c_fill,g_face,w_120,h_120,")}`, t.shot && `${IMG}${t.shot}`].filter(Boolean);

export function Face({ t, size = 44 }) {
  const [step, setStep] = useState(0);
  const srcs = faceSrcs(t);
  const src = srcs[step];
  return (
    <span style={{ width: size, height: size, borderRadius: size / 2, flex: "none", position: "relative", overflow: "hidden",
      background: CLUB[t.team] || "#6B7280", display: "flex", alignItems: "center", justifyContent: "center",
      boxShadow: "inset 0 0 0 1px rgba(255,255,255,.18), 0 0 0 1px rgba(127,127,127,.25)" }}>
      <span style={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: size * 0.38, color: "#fff" }}>{initials(t.name)}</span>
      {src && (
        <img alt="" decoding="async" referrerPolicy="no-referrer" src={src} onError={() => setStep(step + 1)}
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover",
            objectPosition: "top center", background: CLUB[t.team] || "#6B7280" }} />
      )}
    </span>
  );
}

