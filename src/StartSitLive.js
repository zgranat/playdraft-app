import { useState, useEffect, useMemo } from "react";
import { DISPLAY, BODY, matchup, theme, isMe, ident, isPhone, f1, ord, shortName, statLine, Face } from "./startSitUi";
import { loadLiveIndex, loadLiveWeek, loadLivePicks, saveLivePicks, lockLabel } from "./liveMeta";

/* ------------------------------------------------------------------ *
 * Start/Sit LIVE: this week's real start/sit calls.
 *
 * Six head-to-heads from this Sunday's games, built by
 * scripts/live_week.py. Picks lock at the first kickoff and are kept on this
 * device. Once the games are final (Monday morning) the same file gains
 * real points, and the player sees how they did against the House (who
 * starts the higher season average) and against everyone else who played.
 * A player who doesn't play voids that call.
 * ------------------------------------------------------------------ */

const LINK = "https://playdraft.app/live";
const fieldN = w => 500000 + (w.season - 2000) * 100 + w.week;   // own leaderboard key in api/lineup-score

function ev(name, props = {}) {
  try { if (typeof window !== "undefined" && window.va) window.va("event", { name: `live_${name}`, ...props }); } catch {}
  const type = { opened: "live_open", locked: "live_pick", results: "live_result", shared: "live_share" }[name];
  if (!type || isMe()) return;
  try {
    fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, ...ident() }) }).catch(() => {});
  } catch {}
}

function grade(week, picks) {
  if (!week || !week.results || !picks) return null;
  const R = week.results;
  const rows = week.calls.map((c, k) => {
    const me = c.options.find(o => o.id === picks[k]) || c.options[0];
    const other = c.options.find(o => o.id !== me.id);
    const house = c.options.find(o => o.id === c.chalk);
    const rm = R[me.id] || { dnp: true, pts: 0 }, ro = R[other.id] || { dnp: true, pts: 0 }, rh = R[house.id] || { dnp: true, pts: 0 };
    const voided = !!(rm.dnp || ro.dnp);
    return { k, slot: c.slot, me, other, rm, ro, rh, voided, right: !voided && rm.pts >= ro.pts };
  });
  const live = rows.filter(r => !r.voided);
  const score = Math.round(live.reduce((a, r) => a + r.rm.pts, 0) * 10) / 10;
  const house = Math.round(live.reduce((a, r) => a + r.rh.pts, 0) * 10) / 10;
  const hits = live.filter(r => r.right).length;
  const diff = Math.round((score - house) * 10) / 10;
  return { rows, score, house, hits, of: live.length, diff, perfect: live.length > 0 && hits === live.length,
    outcome: diff > 0 ? "won" : diff < 0 ? "lost" : "push" };
}

function useCountdown(target) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  const ms = Math.max(0, target - now);
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  return { done: ms === 0, text: h >= 48 ? `${Math.floor(h / 24)} days` : h > 0 ? `${h}h ${m}m` : `${m}m` };
}

export default function StartSitLive({ onExit, onClassic, dark = false }) {
  const C = theme(dark);
  const [index, setIndex] = useState(null);
  const [week, setWeek] = useState(null);
  const [prev, setPrev] = useState(null);
  const [err, setErr] = useState(false);
  const [all, setAll] = useState(loadLivePicks);
  const [picks, setPicks] = useState([]);
  const [editing, setEditing] = useState(false);
  const [field, setField] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    ev("opened");
    loadLiveIndex().then(async ix => {
      if (!ix || !ix.weeks.length) { setErr(true); return; }
      setIndex(ix);
      const w = await loadLiveWeek(ix, ix.weeks[0].id);
      if (!w) { setErr(true); return; }
      setWeek(w);
      // Last week's results, if this player had picks there and the new week is already up.
      const p = ix.weeks[1];
      if (p && p.scored && loadLivePicks()[p.id]) setPrev(await loadLiveWeek(ix, p.id));
    });
  }, []);

  const lockAt = week ? Date.parse(week.lockAt) : 0;
  const cd = useCountdown(lockAt);
  const locked = !!week && (cd.done || !!week.results);
  const saved = week ? all[week.id] : null;
  const result = useMemo(() => grade(week, saved && saved.picks), [week, saved]);

  // Rank against everyone else who played this week (first post wins, so it never moves).
  useEffect(() => {
    if (!result || !week) return;
    if (!saved.seen) {
      ev("results", { hits: result.hits });
      const next = { ...all, [week.id]: { ...saved, seen: 1 } };
      setAll(next); saveLivePicks(next);
    }
    try {
      fetch("/api/lineup-score", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ n: fieldN(week), score: result.score, calls: result.hits, dry: isMe(), ...ident() }) })
        .then(x => x.json()).then(j => { if (j && j.ok) setField(j); }).catch(() => {});
    } catch {}
  }, [!!result, week && week.id]);

  const s = {
    wrap: { maxWidth: 520, margin: "0 auto", background: C.bg, color: C.fg, fontFamily: BODY, paddingBottom: 150, minHeight: "100vh" },
    top: { display: "flex", alignItems: "center", gap: 8, padding: "6px 8px", background: C.panel, borderBottom: `1px solid ${C.line}` },
    iconBtn: { width: 44, height: 44, border: 0, background: "transparent", color: C.fg, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 22 },
    label: { display: "flex", justifyContent: "space-between", padding: "16px 16px 6px", fontSize: 12, fontWeight: 700, letterSpacing: ".06em", color: C.muted },
    list: { background: C.panel, borderTop: `1px solid ${C.line}` },
    num: { fontVariantNumeric: "tabular-nums" },
    bar: { position: "fixed", left: 0, right: 0, bottom: 0, maxWidth: 520, margin: "0 auto", background: C.panel, borderTop: `1px solid ${C.line}`,
      padding: "12px 16px calc(14px + env(safe-area-inset-bottom))", zIndex: 10, display: "flex", flexDirection: "column", gap: 8 },
    primary: { height: 52, border: 0, borderRadius: 12, background: C.ink, color: C.onInk, fontFamily: DISPLAY, fontWeight: 800, fontSize: 20, letterSpacing: ".04em", cursor: "pointer", width: "100%" },
    secondary: { height: 48, borderRadius: 12, border: `1.5px solid ${C.line}`, background: C.panel, color: C.fg, fontFamily: DISPLAY, fontWeight: 700, fontSize: 17, letterSpacing: ".04em", cursor: "pointer", padding: "0 16px", width: "100%" },
    small: { flex: 1, height: 44, borderRadius: 10, border: `1.5px solid ${C.line}`, background: C.panel, color: C.fg, fontFamily: DISPLAY, fontWeight: 700, fontSize: 16, letterSpacing: ".03em", cursor: "pointer" },
    card: { margin: "16px 16px 0", borderRadius: 14, padding: "16px 16px 14px" },
  };

  const topBar = (
    <div style={s.top}>
      <button onClick={onExit} aria-label="Back to games" style={s.iconBtn}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
      </button>
      <div style={{ flex: 1, textAlign: "center", fontFamily: DISPLAY, fontWeight: 800, fontSize: 21, letterSpacing: ".02em" }}>
        START/SIT <span style={{ color: "#E11D2E" }}>LIVE</span></div>
      <span style={{ width: 44 }} />
    </div>
  );

  if (err) return (
    <div style={s.wrap}>{topBar}
      <div style={{ padding: 24, textAlign: "center" }}>
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 26 }}>No live week right now</div>
        <div style={{ color: C.muted, margin: "6px 0 16px" }}>Real calls come back with the next NFL Sunday. Play a week from the vault meanwhile.</div>
        <button onClick={onClassic} style={s.primary}>PLAY START/SIT</button>
      </div>
    </div>
  );
  if (!week) return <div style={s.wrap}>{topBar}<div style={{ padding: 24, color: C.muted, textAlign: "center" }}>Loading this week's calls…</div></div>;

  const header = (
    <div style={{ padding: "14px 16px 12px", background: C.panel, borderBottom: `1px solid ${C.line}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
        <div>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".08em", color: "#E11D2E" }}>{week.results ? "REAL GAMES · SCORED" : "THIS SUNDAY · REAL GAMES"}</div>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 44, lineHeight: .95 }}>WEEK {week.week}</div>
        </div>
        <div style={{ textAlign: "right" }}>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".08em", color: C.muted }}>
            {week.results ? "FINAL" : locked ? "LOCKED" : "LOCKS IN"}</div>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 26, lineHeight: 1 }}>
            {week.results ? week.season : locked ? "IN PLAY" : cd.text}</div>
        </div>
      </div>
      {!locked && <div style={{ marginTop: 8, fontSize: 13.5, color: C.muted }}>
        Six real calls from this Sunday. Picks lock at {lockLabel(week.lockAt)}; results Monday morning. The House starts the higher season average.</div>}
    </div>
  );

  const flash = () => { setCopied(true); setTimeout(() => setCopied(false), 2000); };
  const share = (txt, via) => {
    ev("shared", { via });
    if (via === "sms") { window.location.href = `sms:?&body=${encodeURIComponent(txt)}`; return; }
    if (via === "threads") { window.open(`https://www.threads.com/intent/post?text=${encodeURIComponent(`${txt}\n@playdraftgame`)}`, "_blank", "noopener"); return; }
    if (via === "sheet" && navigator.share) { navigator.share({ text: txt }).catch(() => {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(flash).catch(() => {});
  };
  const shareBox = (head, sub, txt) => (
    <div style={{ margin: "12px 16px 0", background: C.panel, border: `2px solid ${C.ink}`, borderRadius: 14, padding: 14 }}>
      <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 24, lineHeight: 1.05 }}>{head}</div>
      <div style={{ fontSize: 14, color: C.muted, margin: "4px 0 12px" }}>{sub}</div>
      <button onClick={() => share(txt, "sheet")} style={s.primary}>{copied ? "COPIED" : "\u{1F4F2} SEND IT"}</button>
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        {isPhone() && <button onClick={() => share(txt, "sms")} style={s.small}>Text</button>}
        <button onClick={() => share(txt, "threads")} style={s.small}>Threads</button>
        <button onClick={() => share(txt, "copy")} style={s.small}>{copied ? "Copied" : "Copy"}</button>
      </div>
    </div>
  );

  const resultsBlock = (w, r, title) => (
    <>
      <div style={{ ...s.card, background: r.perfect ? "#B45309" : C.ink, color: r.perfect ? "#fff" : C.onInk }}>
        <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".08em", opacity: .8 }}>{title}</div>
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 42, lineHeight: .95 }}>{r.hits}/{r.of} {r.perfect ? "PERFECT" : "RIGHT CALLS"}</div>
        <div style={{ fontSize: 15, marginTop: 6, fontWeight: 600 }}>
          {f1(r.score)} pts · {r.outcome === "won" ? `beat the House by ${f1(r.diff)}` : r.outcome === "lost" ? `the House won by ${f1(-r.diff)}` : "tied the House"}</div>
        {field && field.players >= 3 && w.id === week.id && <div style={{ fontSize: 13.5, marginTop: 4, opacity: .85 }}>Better than {field.pct}% of {field.players} players this week.</div>}
      </div>
      <div style={s.label}><span>YOUR CALLS</span><span>PTS</span></div>
      <div style={s.list}>
        {r.rows.map(x => (
          <div key={x.k} style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 16px", borderBottom: `1px solid ${C.line}`,
            background: x.voided ? C.panelHi : x.right ? C.winBg : C.lossBg }}>
            <span style={{ width: 30, fontFamily: DISPLAY, fontWeight: 700, color: C.muted }}>{x.slot}</span>
            <Face t={x.me} size={36} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: "block", fontSize: 15.5, fontWeight: 700 }}>{shortName(x.me.name)}
                <span style={{ fontWeight: 500, color: C.muted }}> over {shortName(x.other.name)}</span></span>
              <span style={{ display: "block", fontSize: 12, color: C.dim }}>
                {x.voided ? `${x.rm.dnp ? shortName(x.me.name) : shortName(x.other.name)} didn't play · call voided`
                  : `${statLine(x.rm.stats) || "No stats"} · ${shortName(x.other.name)} had ${f1(x.ro.pts)}`}</span>
            </span>
            <span style={{ ...s.num, fontFamily: DISPLAY, fontWeight: 800, fontSize: 24, minWidth: 48, textAlign: "right",
              color: x.voided ? C.dim : x.right ? C.win : C.loss }}>{x.voided ? "—" : f1(x.rm.pts)}</span>
          </div>
        ))}
      </div>
    </>
  );

  const resultText = (w, r) => {
    const sq = r.rows.map(x => (x.voided ? "⬜" : x.right ? "\u{1F7E9}" : "\u{1F7E5}")).join("");
    const line = r.perfect ? `Perfect ${r.hits}/${r.of} on real Week ${w.week} start/sit calls.`
      : r.outcome === "won" ? `${r.hits}/${r.of} on real Week ${w.week} start/sit calls and I beat the House by ${f1(r.diff)}.`
      : `${r.hits}/${r.of} on real Week ${w.week} start/sit calls. The House got me.`;
    return `${line}\n${sq}\nNew calls every week: ${LINK}`;
  };

  /* ---------- last week's results (shown above the new week) ---------- */
  const prevRes = prev ? grade(prev, (all[prev.id] || {}).picks) : null;

  /* ---------- this week: results ---------- */
  if (result) {
    return (
      <div style={s.wrap}>{topBar}{header}
        {resultsBlock(week, result, `WEEK ${week.week} · YOUR LINEUP`)}
        {shareBox("Bet they'd do worse.", "Your result, no spoilers about who you picked.", resultText(week, result))}
        <div style={s.bar}>
          <div style={{ fontSize: 13, color: C.muted, textAlign: "center" }}>Next week's calls drop by Wednesday.</div>
          <button onClick={onClassic} style={s.secondary}>Play a week from the vault</button>
        </div>
      </div>
    );
  }

  const readOnly = (label) => (
    <>
      <div style={s.label}><span>{label}</span><span>PTS/G</span></div>
      <div style={s.list}>
        {week.calls.map((c, k) => {
          const mine = saved && c.options.find(o => o.id === saved.picks[k]);
          return (
            <div key={k} style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 16px", borderBottom: `1px solid ${C.line}` }}>
              <span style={{ width: 34, fontFamily: DISPLAY, fontWeight: 700, color: C.accent }}>{c.slot}</span>
              {mine ? <Face t={mine} size={36} /> : null}
              <span style={{ flex: 1, minWidth: 0 }}>
                {mine ? <>
                  <span style={{ display: "block", fontSize: 16, fontWeight: 600 }}>{mine.name}</span>
                  <span style={{ display: "block", fontSize: 12.5, color: C.muted }}>over {shortName(c.options.find(o => o.id !== mine.id).name)}</span>
                </> : <span style={{ fontSize: 15 }}>{c.options.map(o => shortName(o.name)).join(" or ")}</span>}
              </span>
              {mine && <span style={{ ...s.num, fontWeight: 700 }}>{mine.avg.toFixed(1)}</span>}
            </div>
          );
        })}
      </div>
    </>
  );

  /* ---------- locked, waiting for results ---------- */
  if (locked) {
    return (
      <div style={s.wrap}>{topBar}{header}
        {prevRes && resultsBlock(prev, prevRes, `LAST WEEK · WEEK ${prev.week}`)}
        <div style={{ ...s.card, background: C.panel, border: `1px solid ${C.line}` }}>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 26 }}>{saved ? "Your lineup is in." : "Picks are closed."}</div>
          <div style={{ color: C.muted, fontSize: 14.5, marginTop: 4 }}>
            {saved ? "Games are on. Results land Monday morning, right here." : "These calls locked at kickoff. Next week's drop by Wednesday."}</div>
        </div>
        {readOnly(saved ? "YOUR LINEUP" : "THIS WEEK'S CALLS")}
        <div style={s.bar}><button onClick={onClassic} style={s.secondary}>Play a week from the vault</button></div>
      </div>
    );
  }

  /* ---------- open, already picked ---------- */
  if (saved && !editing) {
    const qb = week.calls[0].options.find(o => o.id === saved.picks[0]);
    const qbOther = week.calls[0].options.find(o => o.id !== saved.picks[0]);
    const txt = `My Week ${week.week} lineup is locked. I'm starting ${qb.name} over ${qbOther.name}, plus 5 more real calls.\nThink you'd call it better? Picks lock ${lockLabel(week.lockAt)}: ${LINK}`;
    return (
      <div style={s.wrap}>{topBar}{header}
        {prevRes && resultsBlock(prev, prevRes, `LAST WEEK · WEEK ${prev.week}`)}
        {shareBox("Locked in. Now call out a friend.", "They get the same six calls. Results Monday.", txt)}
        {readOnly("YOUR LINEUP")}
        <div style={s.bar}>
          <button onClick={() => { setPicks([]); setEditing(true); window.scrollTo(0, 0); }} style={s.secondary}>Change my picks (until kickoff)</button>
        </div>
      </div>
    );
  }

  /* ---------- picking ---------- */
  const step = picks.length;
  if (step < week.calls.length) {
    const c = week.calls[step];
    return (
      <div style={s.wrap}>{topBar}{header}
        {prevRes && step === 0 && resultsBlock(prev, prevRes, `LAST WEEK · WEEK ${prev.week}`)}
        <div style={{ display: "flex", gap: 6, padding: "12px 16px 0" }}>
          {week.calls.map((cc, k) => {
            const t = cc.options.find(o => o.id === picks[k]), on = k === step;
            return (
              <div key={k} style={{ flex: 1, height: 40, borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center",
                background: t ? C.panel : on ? C.pick : C.panelHi, border: `1.5px solid ${on ? C.accent : C.line}` }}>
                {t ? <Face t={t} size={30} /> : <span style={{ fontFamily: DISPLAY, fontWeight: 700, fontSize: 15, color: on ? C.accent : C.dim }}>{cc.slot}</span>}
              </div>
            );
          })}
        </div>
        <div style={{ padding: "16px 16px 6px" }}>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".08em", color: C.muted }}>CALL {step + 1} OF {week.calls.length}</div>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: 30, lineHeight: 1.05 }}>WHO'S YOUR {c.slot}?</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: "8px 16px" }}>
          {c.options.map(t => {
            const last3 = (t.log || []).slice(-3).map(x => x[1]);
            const oppColor = t.oppRank <= 10 ? C.win : t.oppRank >= 23 ? C.loss : C.muted;
            return (
              <button key={t.id} onClick={() => { setPicks([...picks, t.id]); window.scrollTo({ top: 0, behavior: "smooth" }); }} aria-label={`Start ${t.name}`}
                style={{ display: "flex", flexDirection: "column", gap: 10, textAlign: "left", width: "100%", cursor: "pointer", background: C.panel, color: C.fg,
                  border: `1.5px solid ${C.line}`, borderRadius: 14, padding: "14px 14px 12px", fontFamily: BODY, boxShadow: "0 1px 2px rgba(0,0,0,.05)" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 12 }}>
                  <Face t={t} size={52} />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", fontSize: 19, fontWeight: 700, lineHeight: 1.15 }}>{t.name}</span>
                    <span style={{ display: "block", fontSize: 13.5, color: C.muted, marginTop: 2 }}>{t.pos} · {t.team} {t.home ? "vs" : "@"} {t.opp} · {lockLabel(t.kickoff)}</span>
                  </span>
                  <span style={{ textAlign: "right" }}>
                    <span style={{ display: "block", ...s.num, fontFamily: DISPLAY, fontWeight: 800, fontSize: 28, lineHeight: 1 }}>{t.avg.toFixed(1)}</span>
                    <span style={{ display: "block", fontSize: 11, fontWeight: 700, color: C.dim, letterSpacing: ".06em" }}>PTS/G</span>
                  </span>
                </span>
                <span style={{ display: "flex", flexWrap: "wrap", gap: "4px 12px", fontSize: 13, color: C.muted }}>
                  <span style={{ color: oppColor, fontWeight: 700 }}>{matchup(t.oppRank)} matchup ({ord(t.oppRank)})</span>
                  <span>Last 3: <b style={{ ...s.num, color: C.fg }}>{last3.map(v => v.toFixed(0)).join(" · ") || "n/a"}</b></span>
                  <span>{t.use.toFixed(0)} {t.useLabel}/G</span>
                </span>
              </button>
            );
          })}
        </div>
        {step > 0 && <div style={s.bar}><button onClick={() => setPicks(picks.slice(0, -1))} style={s.secondary}>Undo last pick</button></div>}
      </div>
    );
  }

  /* ---------- review + lock ---------- */
  const lockIn = () => {
    const next = { ...all, [week.id]: { picks, at: new Date().toISOString() } };
    setAll(next); saveLivePicks(next); setEditing(false);
    ev("locked", { week: week.week });
    window.scrollTo(0, 0);
  };
  return (
    <div style={s.wrap}>{topBar}{header}
      <div style={s.label}><span>YOUR LINEUP</span><span>PTS/G</span></div>
      <div style={s.list}>
        {week.calls.map((c, k) => {
          const t = c.options.find(o => o.id === picks[k]);
          return (
            <div key={k} style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 16px", borderBottom: `1px solid ${C.line}` }}>
              <span style={{ width: 34, fontFamily: DISPLAY, fontWeight: 700, color: C.accent }}>{c.slot}</span>
              <Face t={t} size={36} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 16, fontWeight: 600 }}>{t.name}</span>
                <span style={{ display: "block", fontSize: 12.5, color: C.muted }}>over {shortName(c.options.find(o => o.id !== t.id).name)}</span>
              </span>
              <span style={{ ...s.num, fontWeight: 700 }}>{t.avg.toFixed(1)}</span>
            </div>
          );
        })}
      </div>
      <div style={s.bar}>
        <button onClick={lockIn} style={s.primary}>LOCK MY LINEUP</button>
        <button onClick={() => setPicks(picks.slice(0, -1))} style={{ ...s.secondary, height: 40, border: 0 }}>Change last pick</button>
      </div>
    </div>
  );
}
