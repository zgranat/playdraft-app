import { useState, useEffect, useMemo, useRef } from "react";
import { DISPLAY, BODY, theme, isMe, ident, isPhone, subscribed, Face, CLUB } from "./startSitUi";
import NextUp from "./NextUp";

/* ------------------------------------------------------------------ *
 * Handoff: the off-season connections game.
 *
 * Each day names two NFL players who were never teammates. Build a chain
 * between them, one player at a time; each link must be real teammates (same
 * team, same season, both on the active game-day roster). Once per puzzle a
 * link may be a WILD CARD instead: a shared head coach or a shared college.
 * Par is the shortest chain possible. Three incomplete passes (players who don't link)
 * and the drive is over; seven links is the most a chain can take.
 *
 * Data is built by scripts/mine_handoff.py into public/handoff/ and fetched
 * at runtime, so a puzzle refill is a data commit and never a code change.
 * ------------------------------------------------------------------ */

const LINK = "playdraft.app/#/handoff";
const ACCENT = "#16A34A";
const MAX_LINKS = 7;
const MAX_FUMBLES = 3;   // misses allowed: 1st, 2nd, 3rd down, then turnover on downs
const DOWN_NAMES = ["1st", "2nd", "3rd"];
const STORE = "pd_handoff_v1";
// Game-day bonus pairs (two QBs playing each other tonight) keep their own
// board and stats, so a bonus never touches the daily streak.
const BONUS_STORE = "pd_handoff_bonus_v1";
// #/handoff?g=2026_15_DET_MIN opens that game's bonus pair from bonus.json.
const bonusId = () => { try { const m = window.location.hash.match(/[?&]g=([A-Za-z0-9_]+)/); return m ? m[1] : null; } catch { return null; } };

const todayKey = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

function ev(name, props = {}) {
  try { if (typeof window !== "undefined" && window.va) window.va("event", { name: `handoff_${name}`, ...props }); } catch {}
  if (isMe()) return;
  try {
    fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: `handoff_${name}`, ...ident(), ...props }) }).catch(() => {});
  } catch {}
}

const load = (k = STORE) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
const save = (s, k = STORE) => { try { localStorage.setItem(k, JSON.stringify(s)); } catch {} };
// Raw event (no handoff_ prefix), for the bonus_* types.
function evRaw(type) {
  if (isMe()) return;
  try { fetch("/api/event", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, ...ident() }) }).catch(() => {}); } catch {}
}

// "BUF18" -> ["BUF", 2018]
const splitStint = s => [s.slice(0, -2), 2000 + Number(s.slice(-2))];

// Contiguous seasons read as a range: BUF 2018–20.
function stintLabel(team, years) {
  years = [...years].sort((a, b) => a - b);
  const runs = [];
  for (const y of years) {
    const r = runs[runs.length - 1];
    if (r && y === r[1] + 1) r[1] = y; else runs.push([y, y]);
  }
  return `${team} ` + runs.map(([a, b]) => a === b ? `${a}` : `${a}–${String(b).slice(-2)}`).join(", ");
}

export function makeLinker(data) {
  const coachesOf = p => {
    const out = new Set();
    for (const s of p.s) for (const c of data.coaches[s] || []) out.add(c);
    return out;
  };
  const cache = new Map();
  const coachSet = p => { if (!cache.has(p.id)) cache.set(p.id, coachesOf(p)); return cache.get(p.id); };
  // The strongest link between two players: teammates first, then a shared
  // coach, then a shared college. null when there is none.
  return (a, b) => {
    const sb = new Set(b.s);
    const shared = a.s.filter(s => sb.has(s));
    if (shared.length) {
      const byTeam = {};
      for (const s of shared) { const [t, y] = splitStint(s); (byTeam[t] = byTeam[t] || []).push(y); }
      return { kind: "team", label: Object.entries(byTeam).map(([t, ys]) => stintLabel(t, ys)).join(" · "),
        team: Object.keys(byTeam)[0] };
    }
    const cb = coachSet(b);
    const coach = [...coachSet(a)].find(c => cb.has(c));
    if (coach) return { kind: "coach", label: `Both played for ${coach}` };
    const school = a.c.find(c => b.c.includes(c));
    if (school !== undefined) return { kind: "college", label: `Both went to ${data.colleges[school]}` };
    return null;
  };
}

const lastTeam = p => (p && p.s.length ? splitStint(p.s[p.s.length - 1])[0] : "");
const face = p => ({ name: p.n, team: lastTeam(p), shot: p.h || "" });

function verdict(links, par, won) {
  if (!won) return { title: "TURNOVER ON DOWNS", sub: "The drive stalls. Here's a way through." };
  if (links <= par) return { title: "TOUCHDOWN", sub: `Par ${par}. You found the shortest route.` };
  if (links === par + 1) return { title: "FIELD GOAL", sub: `One link over par ${par}. Points on the board.` };
  return { title: "MOVED THE CHAINS", sub: `${links - par} links over par ${par}. You got there.` };
}

export default function Handoff({ onExit, dark = false }) {
  const C = theme(dark);
  const [data, setData] = useState(null);
  const [puzzles, setPuzzles] = useState(null);
  const [err, setErr] = useState(false);
  const [bonus, setBonus] = useState(null);
  const [gid, setGid] = useState(bonusId);
  const day = todayKey();

  useEffect(() => {
    const onHash = () => setGid(bonusId());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (!gid) { setBonus(null); return; }
    fetch("/handoff/bonus.json").then(r => r.json()).then(b => {
      if (b && b[gid]) { setBonus({ ...b[gid], id: gid }); evRaw("bonus_open"); } else setBonus(false);
    }).catch(() => setBonus(false));
  }, [gid]);

  useEffect(() => {
    Promise.all([fetch("/handoff/players.json").then(r => r.json()), fetch("/handoff/puzzles.json").then(r => r.json())])
      .then(([d, p]) => { setData(d); setPuzzles(p); })
      .catch(() => setErr(true));
    ev("open");
  }, []);

  const byId = useMemo(() => {
    const m = new Map();
    if (data) data.players.forEach(p => m.set(p.id, p));
    return m;
  }, [data]);
  const linker = useMemo(() => (data ? makeLinker(data) : null), [data]);

  // Today's puzzle, or the latest one at or before today if the file is behind.
  const puzzle = useMemo(() => {
    if (bonus) return { ...bonus, key: `bonus-${bonus.id}`, number: bonus.label, bonus: true };
    if (gid && bonus === null) return null;   // still loading the bonus pair
    if (!puzzles) return null;
    const keys = Object.keys(puzzles).sort();
    const key = puzzles[day] ? day : keys.filter(k => k <= day).pop();
    if (!key) return null;
    return { ...puzzles[key], key, number: keys.indexOf(key) + 1 };
  }, [puzzles, day, bonus, gid]);

  if (err) return <Shell C={C}><p style={{ color: C.muted }}>Couldn't load today's Handoff. Check your connection and try again.</p></Shell>;
  if (!data || !puzzle || !linker) return <Shell C={C}><div style={{ minHeight: "60vh" }} /></Shell>;
  const A = byId.get(puzzle.a), B = byId.get(puzzle.b);
  if (!A || !B) return <Shell C={C}><p style={{ color: C.muted }}>Today's Handoff is being rebuilt. Check back soon.</p></Shell>;
  return <Board key={puzzle.key} C={C} dark={dark} data={data} byId={byId} linker={linker} puzzle={puzzle} A={A} B={B} onExit={onExit} />;
}

function Shell({ C, children }) {
  return (
    <div style={{ background: C.bg, minHeight: "calc(100vh - 99px)", display: "flex", justifyContent: "center", padding: "14px 14px 40px", fontFamily: BODY, color: C.fg }}>
      <div style={{ width: "100%", maxWidth: "460px" }}>{children}</div>
    </div>
  );
}

function Board({ C, dark, data, byId, linker, puzzle, A, B, onExit }) {
  const SK = puzzle.bonus ? BONUS_STORE : STORE;
  const saved = load(SK);
  // A saved board only belongs to this exact pair: if a day's puzzle is ever
  // replaced, players start it fresh instead of seeing the old chain.
  const pid = `${puzzle.a}|${puzzle.b}`;
  const fresh = saved.day === puzzle.key && saved.pid === pid ? saved : null;
  // chain: ids from A (exclusive) onward; plays: what each guess did, for the share grid
  const [chain, setChain] = useState(fresh ? fresh.chain : []);
  const [plays, setPlays] = useState(fresh ? fresh.plays : []);
  const [fumbles, setFumbles] = useState(fresh ? fresh.fumbles : 0);
  const [done, setDone] = useState(fresh ? fresh.done : null);   // null | "won" | "lost"
  const [q, setQ] = useState("");
  const [toast, setToast] = useState(null);
  const [shake, setShake] = useState(false);
  const [howOpen, setHowOpen] = useState(!saved.seen && !(fresh && fresh.done));
  const [copied, setCopied] = useState(false);
  const inputRef = useRef(null);

  const players = [A, ...chain.map(id => byId.get(id))];
  const links = [];
  for (let i = 1; i < players.length; i++) links.push(linker(players[i - 1], players[i]));
  const wildUsed = links.some(l => l && l.kind !== "team");
  const finalLink = done === "won" ? linker(players[players.length - 1], B) : null;
  const totalLinks = chain.length + (done === "won" ? 1 : 0);

  useEffect(() => {
    const s = load(SK);
    const stats = s.stats || { played: 0, won: 0, par: 0, streak: 0, best: 0, last: null };
    save({ ...s, seen: true, day: puzzle.key, pid, chain, plays, fumbles, done, stats }, SK);
    if (puzzle.bonus) { const d = load(); if (!d.seen) save({ ...d, seen: true }); }
  }, [chain, plays, fumbles, done, puzzle.key, pid, SK, puzzle.bonus]);

  const flash = (msg, bad) => { setToast({ msg, bad }); setTimeout(() => setToast(null), 2600); };

  const finish = (result, nLinks) => {
    setDone(result);
    setHowOpen(false);
    if (puzzle.bonus) {
      if (result === "won") evRaw("bonus_win");
      return;
    }
    const s = load();
    const st = s.stats || { played: 0, won: 0, par: 0, streak: 0, best: 0, last: null };
    if (st.last !== puzzle.key || st.lastPid !== pid) {
      st.played += 1;
      if (result === "won") {
        st.won += 1;
        if (nLinks <= puzzle.par) st.par += 1;
        const y = new Date(puzzle.key + "T12:00:00"); y.setDate(y.getDate() - 1);
        st.streak = st.lastWin === y.toISOString().slice(0, 10) ? st.streak + 1 : 1;
        st.lastWin = puzzle.key;
        st.best = Math.max(st.best, st.streak);
      } else st.streak = 0;
      st.last = puzzle.key;
      st.lastPid = pid;
      save({ ...s, stats: st });
    }
    ev(result === "won" ? "win" : "loss", { links: nLinks, par: puzzle.par });
    if (result === "won" && nLinks <= puzzle.par) ev("par");
  };

  const inChain = new Set([A.id, ...chain]);
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (t.length < 2) return [];
    const words = t.split(/\s+/);
    return data.players
      .filter(p => !inChain.has(p.id) && words.every(w => p.n.toLowerCase().split(/[\s.'-]+/).some(part => part.startsWith(w)) || p.n.toLowerCase().includes(t)))
      .sort((a, b) => b.f - a.f)
      .slice(0, 6);
  }, [q, chain, data]);

  const pick = p => {
    if (done) return;
    setQ("");
    if (!plays.length) ev("start");
    const last = players[players.length - 1];
    const l = linker(last, p);
    const ok = l && (l.kind === "team" || !wildUsed);
    if (!ok) {
      const nf = fumbles + 1;
      setFumbles(nf);
      setPlays([...plays, "F"]);
      setShake(true); setTimeout(() => setShake(false), 450);
      const down = nf >= MAX_FUMBLES ? "Turnover on downs." : `${DOWN_NAMES[nf]} down.`;
      flash(l ? `Incomplete. Wild card already used, and ${p.n} and ${last.n} were never teammates. ${down}` : `Incomplete. ${p.n} and ${last.n} never shared a locker room. ${down}`, true);
      if (nf >= MAX_FUMBLES) finish("lost", chain.length);
      return;
    }
    const kind = l.kind === "team" ? "T" : "W";
    if (p.id === B.id) {   // typed the destination itself
      setPlays([...plays, kind]);
      finish("won", chain.length + 1);
      return;
    }
    const nextChain = [...chain, p.id];
    const nowWild = wildUsed || kind === "W";
    const toB = linker(p, B);
    const reach = toB && (toB.kind === "team" || !nowWild);
    setChain(nextChain);
    if (kind === "W") flash(`Wild card! ${l.label}.`);
    if (reach) {
      setPlays([...plays, kind, toB.kind === "team" ? "T" : "W"]);
      finish("won", nextChain.length + 1);
    } else if (nextChain.length + 1 >= MAX_LINKS) {
      setPlays([...plays, kind]);
      finish("lost", nextChain.length);
    } else {
      setPlays([...plays, kind]);
    }
    setTimeout(() => inputRef.current && inputRef.current.focus(), 0);
  };

  const stepBack = () => {
    if (done || !chain.length) return;
    setChain(chain.slice(0, -1));
    setPlays([...plays, "B"]);
  };

  const shareText = () => {
    const grid = plays.filter(x => x !== "B").map(x => ({ T: "🟩", W: "🟨", F: "🟥" }[x])).join("");
    const head = puzzle.bonus ? `HANDOFF BONUS · ${puzzle.number} 🏈` : `HANDOFF #${puzzle.number} 🏈`;
    const line = done === "won" ? `${totalLinks} link${totalLinks === 1 ? "" : "s"} · par ${puzzle.par}` : `Turnover on downs · par ${puzzle.par}`;
    return `${head}\n${A.n} ➜ ${B.n}\n${grid}\n${line}\n${puzzle.bonus ? `playdraft.app/g/${puzzle.id}` : LINK}`;
  };
  const shareEv = () => (puzzle.bonus ? evRaw("bonus_share") : ev("share"));
  // Posting the result on Threads tags @playdraftgame, so the account sees it
  // (and api/threads-repost.js can repost it).
  const shareThreads = () => {
    shareEv();
    window.open(`https://www.threads.com/intent/post?text=${encodeURIComponent(`${shareText()}\n@playdraftgame`)}`, "_blank", "noopener");
  };
  const share = () => {
    const txt = shareText();
    shareEv();
    if (isPhone() && navigator.share) { navigator.share({ text: txt }).catch(() => {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
  };

  const answer = puzzle.route.map(id => byId.get(id)).filter(Boolean);
  // Other well-known players who also make par (the generator lists them best-known first).
  const alsoPar = (puzzle.alts || []).filter(id => id !== puzzle.route[1]).map(id => byId.get(id)).filter(Boolean).slice(0, 3);
  const stats = (load(SK).stats) || {};
  const v = done ? verdict(totalLinks, puzzle.par, done === "won") : null;

  const card = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: "12px" };
  const label = { fontFamily: DISPLAY, fontWeight: 800, fontSize: "13px", letterSpacing: "1.2px", color: C.dim };

  const PlayerRow = ({ p, tag }) => (
    <div style={{ display: "flex", alignItems: "center", gap: "12px", padding: "10px 12px", ...card }}>
      <Face t={face(p)} size={44} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "21px", lineHeight: 1.05, textTransform: "uppercase" }}>{p.n}</div>
        <div style={{ fontSize: "13px", color: C.muted }}>{p.p}{p.c.length ? ` · ${data.colleges[p.c[p.c.length - 1]]}` : ""}</div>
      </div>
      {tag && <span style={{ ...label, color: "#fff", background: tag === "START" ? "#0B1530" : ACCENT, padding: "3px 8px", borderRadius: "4px" }}>{tag}</span>}
    </div>
  );
  const LinkBar = ({ l, pending }) => (
    <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "4px 0 4px 32px" }}>
      <div style={{ width: "3px", alignSelf: "stretch", minHeight: "26px", borderRadius: "2px",
        background: pending ? C.line : l.kind === "team" ? (CLUB[l.team] || ACCENT) : "#EAB308" }} />
      <div style={{ fontSize: "13px", fontWeight: 600, color: pending ? C.dim : C.muted }}>
        {pending ? "…" : l.kind === "team" ? `Teammates · ${l.label}` : `🃏 Wild card · ${l.label}`}
      </div>
    </div>
  );

  return (
    <Shell C={C}>
      <style>{`@keyframes hoShake{0%,100%{transform:translateX(0)}25%{transform:translateX(-6px)}75%{transform:translateX(6px)}}`}</style>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: "10px" }}>
        <div>
          <div style={label}>{puzzle.bonus ? `GAME-DAY BONUS · ${puzzle.number}` : `OFF-SEASON DAILY · #${puzzle.number}`}</div>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: "40px", lineHeight: .95, textTransform: "uppercase" }}>Handoff</div>
        </div>
        <button onClick={() => setHowOpen(o => !o)} style={{ background: "none", border: `1px solid ${C.line}`, color: C.muted, borderRadius: "6px", padding: "6px 10px", fontFamily: DISPLAY, fontWeight: 700, fontSize: "14px", cursor: "pointer" }}>
          {howOpen ? "HIDE RULES" : "RULES"}
        </button>
      </div>

      {howOpen && (
        <div style={{ ...card, padding: "12px 14px", marginBottom: "12px", fontSize: "14px", lineHeight: 1.45, color: C.muted }}>
          <b style={{ color: C.fg }}>Get from the first player to the last.</b> Name a player who was a teammate of the last one in your chain:
          same team, same season, both on the game-day roster (since {data.since}).
          <div style={{ marginTop: "6px" }}>🃏 <b style={{ color: C.fg }}>One wild card:</b> once per puzzle, the next player doesn't have to be a teammate. Same head coach or same college also counts (say, two guys who both played for Andy Reid).</div>
          <div style={{ marginTop: "6px" }}>🟥 A player who doesn't link is an incomplete pass and costs you a down. Miss on 3rd down and it's a turnover on downs. Seven links at most.</div>
          <div style={{ marginTop: "6px" }}>Par is the shortest chain possible. Mondays are easy; by the weekend only one or two players connect the pair.</div>
        </div>
      )}

      <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
        <span style={{ ...label, background: C.panelHi, border: `1px solid ${C.line}`, padding: "4px 9px", borderRadius: "4px", color: C.fg }}>PAR {puzzle.par}</span>
        <span style={{ ...label, background: C.panelHi, border: `1px solid ${C.line}`, padding: "4px 9px", borderRadius: "4px", color: wildUsed ? C.dim : "#A16207" }}>{wildUsed ? "🃏 WILD CARD USED" : "🃏 WILD CARD: ONE COACH OR COLLEGE LINK"}</span>
        <span style={{ ...label, background: C.panelHi, border: `1px solid ${C.line}`, padding: "4px 9px", borderRadius: "4px", color: fumbles >= MAX_FUMBLES - 1 ? C.loss : fumbles ? "#A16207" : C.fg }}>
          {DOWN_NAMES[Math.min(fumbles, MAX_FUMBLES - 1)].toUpperCase()} DOWN{fumbles === MAX_FUMBLES - 1 ? " · LAST TRY" : ""}
        </span>
      </div>

      <PlayerRow p={A} tag="START" />
      {chain.map((id, i) => (
        <div key={id}>
          <LinkBar l={links[i]} />
          <PlayerRow p={byId.get(id)} />
        </div>
      ))}
      {done === "won" ? <LinkBar l={finalLink} /> : <LinkBar pending />}

      {!done && (
        <div style={{ position: "relative", margin: "4px 0", animation: shake ? "hoShake .4s" : "none" }}>
          <input ref={inputRef} value={q} onChange={e => setQ(e.target.value)} placeholder={`Name a teammate of ${players[players.length - 1].n}`}
            aria-label="Name the next player" autoComplete="off" autoCorrect="off" spellCheck={false}
            onKeyDown={e => { if (e.key === "Enter" && matches[0]) pick(matches[0]); }}
            style={{ width: "100%", padding: "14px 14px", fontSize: "17px", borderRadius: "12px", border: `2px solid ${ACCENT}`, background: C.panel, color: C.fg, outline: "none" }} />
          {matches.length > 0 && (
            <div role="listbox" style={{ position: "absolute", left: 0, right: 0, top: "100%", zIndex: 5, marginTop: "4px", ...card, overflow: "hidden", boxShadow: "0 8px 24px rgba(0,0,0,.18)" }}>
              {matches.map(p => (
                <button key={p.id} role="option" aria-selected="false" onClick={() => pick(p)}
                  style={{ display: "flex", width: "100%", alignItems: "center", gap: "10px", padding: "8px 12px", background: "none", border: "none", borderBottom: `1px solid ${C.line}`, color: C.fg, cursor: "pointer", textAlign: "left" }}>
                  <Face t={face(p)} size={30} />
                  <span style={{ fontWeight: 600, fontSize: "15px" }}>{p.n}</span>
                  <span style={{ fontSize: "12px", color: C.dim, marginLeft: "auto" }}>{p.p}</span>
                </button>
              ))}
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: "6px", fontSize: "13px", color: C.dim }}>
            <span>Link {chain.length + 1} of {MAX_LINKS}</span>
            {chain.length > 0 && <button onClick={stepBack} style={{ background: "none", border: "none", color: C.accent, fontWeight: 700, cursor: "pointer", fontSize: "13px" }}>↩ Step back</button>}
          </div>
        </div>
      )}

      {done !== "won" && <LinkBar pending />}
      <PlayerRow p={B} tag="END" />

      {done && (
        <div style={{ ...card, marginTop: "16px", padding: "16px", textAlign: "center" }}>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: "34px", color: done === "won" ? ACCENT : C.loss }}>{v.title}</div>
          <div style={{ color: C.muted, fontSize: "15px", marginTop: "2px" }}>{v.sub}</div>
          <div style={{ fontSize: "26px", letterSpacing: "2px", margin: "10px 0" }}>{plays.filter(x => x !== "B").map(x => ({ T: "🟩", W: "🟨", F: "🟥" }[x])).join("")}</div>
          <button onClick={share} style={{ fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: "20px", background: ACCENT, color: "#fff", border: "none", padding: "11px 30px", cursor: "pointer", clipPath: "polygon(10px 0,100% 0,calc(100% - 10px) 100%,0 100%)" }}>
            {copied ? "COPIED!" : "SHARE"}
          </button>
          <button onClick={shareThreads} style={{ marginLeft: "8px", fontFamily: DISPLAY, fontWeight: 800, fontSize: "17px", background: "none", color: C.fg, border: `1.5px solid ${C.line}`, borderRadius: "6px", padding: "9px 14px", cursor: "pointer" }}>
            POST TO THREADS
          </button>
          <div style={{ marginTop: "16px", textAlign: "left" }}>
            <div style={label}>THE PAR ROUTE</div>
            <div style={{ marginTop: "6px", fontSize: "15px", fontWeight: 600 }}>
              {answer.map((p, i) => <span key={p.id}>{i > 0 && <span style={{ color: C.dim }}> ➜ </span>}{p.n}</span>)}
            </div>
            {answer.slice(1).map((p, i) => {
              const l = linker(answer[i], p);
              return l ? <div key={p.id} style={{ fontSize: "13px", color: C.muted, marginTop: "2px" }}>{answer[i].n} ➜ {p.n}: {l.kind === "team" ? l.label : `🃏 ${l.label}`}</div> : null;
            })}
            {alsoPar.length > 0 && (
              <div style={{ fontSize: "13px", color: C.muted, marginTop: "8px" }}>
                <b style={{ color: C.fg }}>Also par:</b> {alsoPar.map(p => p.n).join(", ")}
              </div>
            )}
          </div>
          <div style={{ display: "flex", justifyContent: "space-around", marginTop: "16px", borderTop: `1px solid ${C.line}`, paddingTop: "12px" }}>
            {[["PLAYED", stats.played || 0], ["SOLVED", stats.won || 0], ["AT PAR", stats.par || 0], ["STREAK", stats.streak || 0]].map(([k, n]) => (
              <div key={k}><div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "26px" }}>{n}</div><div style={label}>{k}</div></div>
            ))}
          </div>
          {puzzle.bonus
            ? <a href="#/handoff" style={{ display: "block", marginTop: "12px", fontFamily: DISPLAY, fontWeight: 800, fontSize: "18px", color: ACCENT, textDecoration: "none" }}>Now play today's Handoff →</a>
            : <div style={{ fontSize: "13px", color: C.dim, marginTop: "12px" }}>A new pair drops at midnight ET.</div>}
          {!puzzle.bonus && <NextUp current="handoff" dark={dark} />}
          {!puzzle.bonus && <Remind C={C} />}
          {onExit && <button onClick={onExit} style={{ marginTop: "8px", background: "none", border: "none", color: C.accent, fontWeight: 700, cursor: "pointer" }}>More PlayDraft games →</button>}
        </div>
      )}

      {toast && (
        <div role="status" style={{ position: "fixed", left: "50%", top: "110px", transform: "translateX(-50%)", zIndex: 200, maxWidth: "92vw",
          background: toast.bad ? "#7F1D1D" : "#0B1530", color: "#fff", padding: "10px 16px", borderRadius: "8px", fontSize: "14px", fontWeight: 600, boxShadow: "0 6px 18px rgba(0,0,0,.25)" }}>
          {toast.msg}
        </div>
      )}
    </Shell>
  );
}


/* Daily reminder signup, shared with the other games (/api/subscribe and the
   draft_sub flag), so one signup covers all three. */
function Remind({ C }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState(subscribed() ? "done" : "idle");
  if (state === "done") return null;
  const submit = () => {
    const v = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { setState("bad"); return; }
    setState("sending");
    fetch("/api/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: v, game: "handoff" }) })
      .then(r => r.json())
      .then(d => { if (d && d.ok) { try { localStorage.setItem("draft_sub", "1"); } catch {} setState("done"); ev("subscribe"); } else setState("idle"); })
      .catch(() => setState("idle"));
  };
  return (
    <div style={{ marginTop: "14px", textAlign: "left" }}>
      <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "13px", letterSpacing: "1.2px", color: C.dim }}>DON'T LOSE THE STREAK</div>
      <div style={{ fontSize: "14px", color: C.muted, margin: "2px 0 8px" }}>One email a day when the new games drop. Unsubscribe anytime.</div>
      <div style={{ display: "flex", gap: "8px" }}>
        <input type="email" inputMode="email" autoComplete="email" placeholder="you@email.com" value={email}
          onChange={e => setEmail(e.target.value)} onKeyDown={e => { if (e.key === "Enter") submit(); }}
          style={{ flex: 2, minWidth: 0, fontSize: "16px", padding: "10px", borderRadius: "8px", border: `1.5px solid ${state === "bad" ? C.loss : C.line}`, background: C.bg, color: C.fg }} />
        <button onClick={submit} disabled={state === "sending"} style={{ flex: 1, border: 0, borderRadius: "8px", background: ACCENT, color: "#fff", fontFamily: DISPLAY, fontWeight: 800, fontSize: "16px", cursor: "pointer" }}>
          {state === "sending" ? "..." : "REMIND ME"}
        </button>
      </div>
    </div>
  );
}
