import { useState, useEffect, useMemo, useRef } from "react";
import { DISPLAY, BODY, theme, isMe, ident, isPhone, subscribed, Face, CLUB } from "./startSitUi";
import RouteCard, { routePicture } from "./RouteCard";
import NextUp, { UpNext, askShowing } from "./NextUp";
import { threadsIntentUrl } from "./threadsIntent";
import { saveLine, etDay } from "./daily";
import { teamList, parseFriend, friendIntro, friendResult, friendText } from "./friend";

/* ------------------------------------------------------------------ *
 * Handoff: the off-season connections game.
 *
 * Each day names two NFL players who were never teammates. Build a chain
 * between them, one player at a time; each link must be real teammates (same
 * team, same season, both on the active game-day roster). Once per puzzle a
 * link may be a WILD CARD instead: a shared head coach or a shared college.
 * Four downs to score: every guess uses a down. A player who links is a
 * completion and joins the chain; once the chain reaches someone who played
 * with the end player, that's a touchdown. A player who doesn't link is an
 * incomplete pass. No score after the 4th down is a turnover on downs. Every
 * puzzle is par 2, so the best score is a touchdown on 1st down. A "Coach's
 * tip" (free, no down) shows a roster to look at, and a second tap narrows it
 * to a position and initials.
 *
 * Two modes. Veteran (default): type any player. Rookie: pick the next link
 * from four faces (one real teammate, three same-era decoys). A puzzle with
 * any Rookie pick is a Rookie solve: it shows ROOKIE on the share, it never
 * counts toward 1st-down TDs (the par stat), and it sends handoff_rookie / handoff_rookie_win.
 *
 * Team drives (scripts/social/team_bonus.py DRIVES, e.g. Elway to Nix) are
 * longer one-team bonus boards with their own player pool. Only that team's
 * teammates link, there is no wild card, and a completion is a first down:
 * four straight incompletions end it, and the score is the number of plays.
 *
 * Team puzzles can be run back (the daily is one try). A player's first
 * finish on a puzzle is the one that counts: every run after it is a replay,
 * marked RUN IT BACK on the share, and sends only the replay_* events, so the
 * start, finish and share numbers keep meaning first runs.
 *
 * Data is built by scripts/mine_handoff.py into public/handoff/ and fetched
 * at runtime, so a puzzle refill is a data commit and never a code change.
 * ------------------------------------------------------------------ */

// Short link: vercel.json redirects /ho to #/handoff with utm_source=share,
// so friends who tap a shared result are counted as coming from a share.
const LINK = "playdraft.app/ho";
const ACCENT = "#16A34A";
// Four downs to score. Every guess uses a down, right or wrong. A right guess
// is a completion (he joins the chain); when he played with the end player
// that's a touchdown. No score after the 4th down is a turnover on downs.
const DOWNS = 4;
const DOWN_NAMES = ["1st", "2nd", "3rd", "4th"];
// Share grid: one square per down, then a football for the touchdown.
const SQ = { T: "🟩", W: "🟨", F: "🟥", D: "🏈" };
const STORE = "pd_handoff_v1";
// Rookie (pick from four) or Veteran (type any name). The last choice is
// remembered across days; Veteran is the default.
const MODE_KEY = "pd_handoff_mode";
const loadMode = () => { try { return localStorage.getItem(MODE_KEY) === "rookie" ? "rookie" : "veteran"; } catch { return "veteran"; } };
// Game-day bonus pairs (two QBs playing each other tonight) keep their own
// board and stats, so a bonus never touches the daily streak.
const BONUS_STORE = "pd_handoff_bonus_v1";
// #/handoff?g=2026_15_DET_MIN opens that game's bonus pair from bonus.json.
const bonusId = () => { try { const m = window.location.hash.match(/[?&]g=([A-Za-z0-9_]+)/); return m ? m[1] : null; } catch { return null; } };

// ...&f=commanders-6 is the score of the friend who sent the link (src/friend.js).
const friendHash = () => { try { const m = window.location.hash.match(/[?&]f=([a-z]+-(?:\d{1,2}r?|x))$/); return m ? m[1] : null; } catch { return null; } };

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

// Friend links sent from this browser ("giants/commanders-6"), so a sender
// checking their own link isn't counted as a friend.
const SENT = "pd_friend_sent";
const sentLinks = () => { try { return JSON.parse(localStorage.getItem(SENT)) || []; } catch { return []; } };
const rememberSent = l => { try { localStorage.setItem(SENT, JSON.stringify([l, ...sentLinks().filter(x => x !== l)].slice(0, 30))); } catch {} };

// Copy to the clipboard, with the older method for in-app browsers that block
// the clipboard API. Resolves to whether it worked.
async function copyText(txt) {
  try { await navigator.clipboard.writeText(txt); return true; } catch {}
  try {
    const t = document.createElement("textarea");
    t.value = txt; t.readOnly = true;
    t.style.cssText = "position:fixed;top:0;left:0;opacity:0;font-size:16px";
    document.body.appendChild(t);
    t.select(); t.setSelectionRange(0, txt.length);
    const ok = document.execCommand("copy");
    t.remove();
    return ok;
  } catch { return false; }
}

// "BUF18" -> ["BUF", 2018], "DEN83" -> ["DEN", 1983] (team drives go back past 2000)
const splitStint = s => { const y = Number(s.slice(-2)); return [s.slice(0, -2), (y >= 60 ? 1900 : 2000) + y]; };

// Two players can share a name (two Adrian Petersons, three Mike Williamses).
// For those, show the team and years they're best known for so picks aren't a coin flip.
const nameKey = n => n.toLowerCase().replace(/\./g, "").replace(/\s+(jr|sr|ii|iii|iv)$/, "").trim();
const career = p => {
  const n = {}; let lo = 9999, hi = 0;
  for (const s of p.s) { const [t, y] = splitStint(s); n[t] = (n[t] || 0) + 1; lo = Math.min(lo, y); hi = Math.max(hi, y); }
  const top = Object.keys(n).sort((a, b) => n[b] - n[a])[0] || "";
  return `${top} ${lo === hi ? lo : `${lo}–${String(hi).slice(-2)}`}`;
};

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
    if (data.only) return null;   // a one-team drive: teammates are the only link
    const cb = coachSet(b);
    const coach = [...coachSet(a)].find(c => cb.has(c));
    if (coach) return { kind: "coach", label: `Both played for ${coach}` };
    const school = a.c.find(c => b.c.includes(c));
    if (school !== undefined) return { kind: "college", label: `Both went to ${data.colleges[school]}` };
    return null;
  };
}

// Distance (in teammate links) from every player to `target`, by BFS over
// shared stints. Wild cards are ignored: tips only point at real teammates.
export function teamDistances(players, target) {
  const byStint = new Map();
  for (const p of players) for (const s of p.s) { if (!byStint.has(s)) byStint.set(s, []); byStint.get(s).push(p); }
  const dist = new Map([[target.id, 0]]);
  const seenStint = new Set();
  let frontier = [target];
  while (frontier.length) {
    const next = [];
    for (const p of frontier) for (const s of p.s) {
      if (seenStint.has(s)) continue;
      seenStint.add(s);
      for (const q of byStint.get(s)) if (!dist.has(q.id)) { dist.set(q.id, dist.get(p.id) + 1); next.push(q); }
    }
    frontier = next;
  }
  return { dist, byStint };
}

// The tip for the next link from `last`: the best-known teammate who gets you
// closest to the end player. Falls back to the par route's next player (which
// may be a wild-card link) when no teammate path exists.
export function tipFor({ last, B, chain, route, byId, linker, net }) {
  const used = new Set([...chain, last.id]);
  let best = null, bestKey = null;
  // On a team drive's answer route, point at its next player: every name on it
  // is one fans know, while the best-known teammate can lead to obscure ones.
  const at = route.length > 3 ? route.indexOf(last.id) : -1;
  const onRoute = at >= 0 ? byId.get(route[at + 1]) : null;
  if (onRoute && !used.has(onRoute.id)) return { p: onRoute, link: linker(last, onRoute) };
  for (const s of last.s) for (const q of net.byStint.get(s) || []) {
    if (used.has(q.id)) continue;
    const d = q.id === B.id ? 0 : net.dist.get(q.id);
    if (d === undefined) continue;
    const key = [d, q.f ? 0 : 1, q.r];
    if (!bestKey || key[0] < bestKey[0] || (key[0] === bestKey[0] && (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2])))) { best = q; bestKey = key; }
  }
  if (!best) {
    const i = route.indexOf(last.id);
    const nx = i >= 0 ? byId.get(route[i + 1]) : null;
    if (nx && !used.has(nx.id)) best = nx;
  }
  if (!best) return null;
  return { p: best, link: linker(last, best) };
}

// Small seeded RNG, so Rookie choices stay the same on reload (no rerolling
// the decoys by refreshing the page).
function seeded(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => { h = Math.imul(h ^ (h >>> 15), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
const POS_GROUP = { QB: "QB", RB: "RB", FB: "RB", WR: "WR", TE: "TE", K: "ST", P: "ST", LS: "ST",
  T: "OL", G: "OL", C: "OL", OL: "OL", OT: "OL", DE: "DL", DT: "DL", DL: "DL", NT: "DL",
  LB: "LB", OLB: "LB", ILB: "LB", MLB: "LB", CB: "DB", DB: "DB", S: "DB", SAF: "DB", SS: "DB", FS: "DB" };
const years = p => p.s.map(s => splitStint(s)[1]);

// Rookie mode: four players to pick from for the next link. Exactly one is a
// real link (the same player a Coach's tip points at, so the chain can always
// reach the end). The three decoys never link to the last player at all (not
// even by coach or college), are about as famous as the answer, played in the
// same era, and lean to the same position and to players who wore the same
// jersey in other years, so the answer isn't obvious from fame or team alone.
export function rookieChoices({ last, B, chain, route, byId, linker, net, wildUsed, players, seed }) {
  const t = tipFor({ last, B, chain, route, byId, linker, net });
  if (!t || !t.link || (t.link.kind !== "team" && wildUsed)) return null;
  const right = t.p;
  const used = new Set([...chain, last.id, B.id, right.id]);
  const ly = years(last), lo = Math.min(...ly) - 2, hi = Math.max(...ly) + 2;
  const lastTeams = new Set(last.s.map(s => splitStint(s)[0]));
  const grp = POS_GROUP[right.p] || right.p;
  const rnd = seeded(seed);
  const pool = [];
  for (const q of players) {
    if (used.has(q.id) || (right.h && !q.h)) continue;
    if (!years(q).some(y => y >= lo && y <= hi)) continue;
    if (linker(last, q)) continue;
    const sameTeam = q.s.some(s => lastTeams.has(splitStint(s)[0]));
    const score = Math.abs(q.r - right.r) + ((POS_GROUP[q.p] || q.p) === grp ? 0 : 120) - (sameTeam ? 80 : 0) + rnd() * 60;
    pool.push([score, q]);
  }
  pool.sort((a, b) => a[0] - b[0]);
  const decoys = pool.slice(0, 3).map(x => x[1]);
  const all = [right, ...decoys];
  for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
  return { right, all };
}

const POS_NAME = { QB: "quarterback", RB: "running back", FB: "fullback", WR: "receiver", TE: "tight end",
  OL: "offensive lineman", T: "offensive tackle", G: "guard", C: "center", DE: "defensive end", DT: "defensive tackle",
  DL: "defensive lineman", NT: "nose tackle", LB: "linebacker", OLB: "linebacker", ILB: "linebacker", MLB: "linebacker",
  CB: "cornerback", DB: "defensive back", S: "safety", SAF: "safety", OT: "offensive tackle", LS: "long snapper", SS: "safety", FS: "safety", K: "kicker", P: "punter" };
const posName = p => POS_NAME[p] || p;
const initials = n => n.split(/\s+/).filter(w => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)).map(w => w[0].toUpperCase() + ".").join(" ");

const lastTeam = p => (p && p.s.length ? splitStint(p.s[p.s.length - 1])[0] : "");
const face = p => ({ name: p.n, team: lastTeam(p), shot: p.h || "", own: p.ph ? `/handoff/faces/${p.id}.jpg` : "" });

const ORD = ["1st", "2nd", "3rd", "4th"];
// The sentence under the finished card.
function verdict(downs, best, won, rookie, drive) {
  if (drive) {
    if (!won) return "Four straight incompletions. Here's a way through.";
    return downs <= best
      ? `A ${downs}-play drive${rookie ? " as a Rookie" : ""}. It can't be done in fewer.`
      : `A ${downs}-play drive${rookie ? " as a Rookie" : ""}. The shortest one takes ${best}.`;
  }
  if (!won) return "Four downs, no score. Here's a way through.";
  const on = `Scored on ${ORD[downs - 1]} down`;
  if (rookie) return `${on} as a Rookie. Go Veteran tomorrow and type it yourself.`;
  if (downs <= best) return `${on}. The fastest score there is.`;
  return `${on}. ${ORD[best - 1]}-down TDs are out there.`;
}

export default function Handoff({ onExit, dark = false }) {
  const C = theme(dark);
  const [daily, setData] = useState(null);
  const [puzzles, setPuzzles] = useState(null);
  const [err, setErr] = useState(false);
  const [bonus, setBonus] = useState(null);
  const [gid, setGid] = useState(bonusId);
  const [fromCode, setFromCode] = useState(friendHash);
  const [run, setRun] = useState(0);   // bumped by "Run it back", so the board starts clean
  const day = todayKey();

  useEffect(() => {
    const onHash = () => { setGid(bonusId()); setFromCode(friendHash()); };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);   // back to a /t/ or /f/ address (see App.js)
    return () => { window.removeEventListener("hashchange", onHash); window.removeEventListener("popstate", onHash); };
  }, []);
  useEffect(() => {
    if (!gid) { setBonus(null); return; }
    fetch("/handoff/bonus.json").then(r => r.json()).then(async b => {
      if (!b || !b[gid]) { setBonus(false); return; }
      const pool = b[gid].pool ? await fetch(`/handoff/pools/${b[gid].pool}.json`).then(r => r.json()) : null;
      setBonus({ ...b[gid], id: gid, data: pool, teams: teamList(b) });
      evRaw("bonus_open");
    }).catch(() => setBonus(false));
  }, [gid]);

  useEffect(() => {
    Promise.all([fetch("/handoff/players.json").then(r => r.json()), fetch("/handoff/puzzles.json").then(r => r.json())])
      .then(([d, p]) => { setData(d); setPuzzles(p); })
      .catch(() => setErr(true));
    ev("open");
  }, []);

  const data = (bonus && bonus.data) || daily;   // a team drive brings its own players
  const byId = useMemo(() => {
    const m = new Map();
    if (data) data.players.forEach(p => m.set(p.id, p));
    return m;
  }, [data]);
  const linker = useMemo(() => (data ? makeLinker(data) : null), [data]);
  const dupNames = useMemo(() => {
    const c = new Map(), out = new Set();
    if (data) data.players.forEach(p => { const k = nameKey(p.n); c.set(k, (c.get(k) || 0) + 1); });
    c.forEach((v, k) => v > 1 && out.add(k));
    return out;
  }, [data]);
  const who = p => (dupNames.has(nameKey(p.n)) ? career(p) : "");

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

  // For team boards: the daily pair that's waiting, or tomorrow's once today's is done.
  const nextDaily = useMemo(() => {
    if (!puzzle || !puzzle.team || !puzzles || !daily) return null;
    const pairOn = k => {
      const p = puzzles[k], n = id => (daily.players.find(x => x.id === id) || {}).n;
      return p && n(p.a) && n(p.b) ? [n(p.a), n(p.b)] : null;
    };
    return { today: pairOn(day), tomorrow: pairOn(etDay(1)) };
  }, [puzzle, puzzles, daily, day]);

  // The friend whose link this is, if any. Opening your own sent link doesn't count.
  const friend = useMemo(() => (puzzle && puzzle.team ? parseFriend(fromCode, puzzle.teams) : null), [puzzle, fromCode]);
  const friendLink = friend ? `${gid}/${fromCode}` : "";
  useEffect(() => { if (friendLink && !sentLinks().includes(friendLink)) evRaw("friend_open"); }, [friendLink]);

  if (err) return <Shell C={C}><p style={{ color: C.muted }}>Couldn't load today's Handoff. Check your connection and try again.</p></Shell>;
  if (!data || !puzzle || !linker) return <Shell C={C}><div style={{ minHeight: "60vh" }} /></Shell>;
  const A = byId.get(puzzle.a), B = byId.get(puzzle.b);
  if (!A || !B) return <Shell C={C}><p style={{ color: C.muted }}>Today's Handoff is being rebuilt. Check back soon.</p></Shell>;
  return <Board key={`${puzzle.key}|${run}`} onRestart={() => setRun(run + 1)} C={C} dark={dark} data={data} byId={byId} linker={linker} who={who} puzzle={puzzle} A={A} B={B} onExit={onExit} nextDaily={nextDaily}
    friend={friend} ownLink={!!friendLink && sentLinks().includes(friendLink)} />;
}

function Shell({ C, children }) {
  return (
    <div style={{ background: C.bg, minHeight: "calc(100vh - 99px)", display: "flex", justifyContent: "center", padding: "14px 14px 40px", fontFamily: BODY, color: C.fg }}>
      <div style={{ width: "100%", maxWidth: "460px" }}>{children}</div>
    </div>
  );
}

function Board({ C, dark, data, byId, linker, who, puzzle, A, B, onExit, nextDaily, friend, ownLink, onRestart }) {
  const SK = puzzle.bonus ? BONUS_STORE : STORE;
  const saved = load(SK);
  // A saved board only belongs to this exact pair: if a day's puzzle is ever
  // replaced, players start it fresh instead of seeing the old chain.
  const pid = `${puzzle.a}|${puzzle.b}`;
  // Boards saved under the old rules (links + misses, PR 28) start fresh.
  const bid = `${pid}|d4`;
  // So does a board with a link the roster data no longer supports.
  const linked = ids => ids.every((id, i) => byId.has(id) && (i === 0 || linker(byId.get(ids[i - 1]), byId.get(id))));
  const fresh = saved.day === puzzle.key && saved.pid === bid
    && linked([A.id, ...saved.chain, ...(saved.done === "won" ? [B.id] : [])]) ? saved : null;
  // Team puzzles remember the first finish, by pair. replay: that finish came
  // before this run. again: the board was cleared at least once, finished or not.
  const first = (puzzle.team && (saved.firsts || {})[bid]) || null;
  const [replay] = useState(fresh ? !!fresh.replay : !!first);
  const [again] = useState(fresh ? !!fresh.again : !!first);
  // chain: ids from A (exclusive) onward; plays: what each guess did, for the share grid
  const [chain, setChain] = useState(fresh ? fresh.chain : []);
  const [plays, setPlays] = useState(fresh ? fresh.plays : []);
  const [done, setDone] = useState(fresh ? fresh.done : null);   // null | "won" | "lost"
  const [q, setQ] = useState("");
  const [toast, setToast] = useState(null);
  const [shake, setShake] = useState(false);
  // Coach's tip: tipLevel 0 = hidden, 1 = roster to look at, 2 = + position and initials.
  // tipAt remembers which chain length the tip was for, so it clears once you move on.
  const [tip, setTip] = useState({ level: 0, at: -1 });
  const [tips, setTips] = useState(fresh ? fresh.tips || 0 : 0);
  // mode: what the input area shows now. rookie: whether any link on this
  // board was picked from the four (sticks even after switching back).
  const [mode, setModeState] = useState(fresh && fresh.mode ? fresh.mode : loadMode);
  const [rookie, setRookie] = useState(fresh ? !!fresh.rookie : false);
  const [missed, setMissed] = useState({ at: -1, ids: [] });   // wrong Rookie picks at this link
  const setMode = m => { setModeState(m); try { localStorage.setItem(MODE_KEY, m); } catch {} };
  // First visit: a three-line primer that keeps the board above the fold on a
  // phone. RULES opens the full rules.
  const [howOpen, setHowOpen] = useState(false);
  const [primer, setPrimer] = useState(!saved.seen && !(fresh && fresh.done));
  const [copied, setCopied] = useState(false);
  const [copiedR, setCopiedR] = useState("");   // Reddit copy: "ok" | "no" | ""
  const inputRef = useRef(null);

  const players = [A, ...chain.map(id => byId.get(id))];
  const links = [];
  for (let i = 1; i < players.length; i++) links.push(linker(players[i - 1], players[i]));
  const wildUsed = links.some(l => l && l.kind !== "team");
  const finalLink = done === "won" ? linker(players[players.length - 1], B) : null;
  // Downs used: every guess (completion, wild card or incompletion). "D" marks
  // the touchdown and "B" a step back; neither uses a down.
  const downsUsed = plays.filter(x => x === "T" || x === "W" || x === "F").length;
  const best = Math.max(1, puzzle.par - 1);   // fewest downs to score (par 2 = TD on 1st down)
  // A team drive: a completion is a first down, so the down is counted from the
  // last completion. Everywhere else it's every guess so far.
  const drive = !!puzzle.pool;
  const missesNow = plays.length - 1 - plays.reduce((at, x, i) => (x === "T" || x === "W" ? i : at), -1);
  const downNow = drive ? plays.slice(plays.length - missesNow).filter(x => x === "F").length : downsUsed;
  // Today's line for the "Share your day" card (src/daily.js). Not the bonus pair.
  useEffect(() => {
    if (done && !puzzle.bonus && puzzle.key === todayKey())
      saveLine("ho", plays.filter(x => x !== "B").map(x => SQ[x]).join("") + (done === "won" ? "" : " \u{1F3F4}"));
  }, [done, plays, puzzle]);

  useEffect(() => {
    const s = load(SK);
    const stats = s.stats || { played: 0, won: 0, par: 0, streak: 0, best: 0, last: null };
    save({ ...s, seen: true, day: puzzle.key, pid: bid, chain, plays, tips, done, stats, mode, rookie, replay, again }, SK);
    if (puzzle.bonus) { const d = load(); if (!d.seen) save({ ...d, seen: true }); }
  }, [chain, plays, tips, done, mode, rookie, replay, again, puzzle.key, bid, SK, puzzle.bonus]);

  // Teammate distances to the end player, for tips (built once per puzzle).
  const net = useMemo(() => teamDistances(data.players, B), [data, B]);
  const tipNow = tip.level && tip.at === chain.length && !done
    ? tipFor({ last: players[players.length - 1], B, chain, route: puzzle.route, byId, linker, net }) : null;
  const askTip = () => {
    if (done) return;
    const level = tip.at === chain.length ? Math.min(tip.level + 1, 2) : 1;
    if (level === tip.level && tip.at === chain.length) return;
    setTip({ level, at: chain.length });
    setTips(tips + 1);
    if (!replay) ev("hint", { level, link: chain.length + 1 });
  };

  const choices = useMemo(() => (mode === "rookie" && !done
    ? rookieChoices({ last: players[players.length - 1], B, chain, route: puzzle.route, byId, linker, net, wildUsed,
        players: data.players, seed: `${puzzle.key}|${pid}|${chain.join(",")}` })
    : null),
  [mode, done, chain, B, puzzle, byId, linker, net, wildUsed, data, pid]);
  const missedNow = missed.at === chain.length ? missed.ids : [];

  const flash = (msg, bad) => { setToast({ msg, bad }); setTimeout(() => setToast(null), 2600); };

  // Clear the board for another route. Mid-game it asks for a second tap.
  const [sure, setSure] = useState(false);
  const restart = () => {
    const s = load(SK), firsts = { ...s.firsts };
    if (done && !firsts[bid]) firsts[bid] = { won: done === "won", plays: downsUsed, rookie };   // finished before replays existed
    save({ ...s, chain: [], plays: [], tips: 0, done: null, rookie: false, replay: !!firsts[bid], again: true, firsts }, SK);
    evRaw(done ? "replay_tap" : "replay_midgame");
    window.scrollTo(0, 0);
    onRestart();
  };
  const startOver = () => {
    if (sure) { restart(); return; }
    setSure(true); setTimeout(() => setSure(false), 3000);
  };

  const finish = (result, nDowns, isRookie = rookie) => {
    setDone(result);
    setHowOpen(false); setPrimer(false);
    // The finished card replaces the board from the top of the page.
    if (result === "won") setToast(null);   // the last completion's note would cover the card
    if (inputRef.current) inputRef.current.blur();
    setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 50);
    if (puzzle.bonus) {
      if (replay) { evRaw("replay_finish"); return; }
      if (puzzle.team) {
        const s = load(SK);
        save({ ...s, firsts: { ...s.firsts, [bid]: { won: result === "won", plays: nDowns, rookie: isRookie } } }, SK);
      }
      // Bonus plays count toward Handoff's finishes in the stats email.
      evRaw(result === "won" ? "bonus_win" : "bonus_loss");
      if (friend && !ownLink) evRaw("friend_finish");
      return;
    }
    const s = load();
    const st = s.stats || { played: 0, won: 0, par: 0, streak: 0, best: 0, last: null };
    if (st.last !== puzzle.key || st.lastPid !== pid) {
      st.played += 1;
      if (result === "won") {
        st.won += 1;
        if (isRookie) st.rookie = (st.rookie || 0) + 1;
        else if (nDowns <= best) st.par += 1;
        const y = new Date(puzzle.key + "T12:00:00"); y.setDate(y.getDate() - 1);
        st.streak = st.lastWin === y.toISOString().slice(0, 10) ? st.streak + 1 : 1;
        st.lastWin = puzzle.key;
        st.best = Math.max(st.best, st.streak);
      } else st.streak = 0;
      st.last = puzzle.key;
      st.lastPid = pid;
      save({ ...s, stats: st });
    }
    ev(result === "won" ? "win" : "loss", { downs: nDowns, par: puzzle.par });
    if (result === "won" && isRookie) ev("rookie_win");
    if (result === "won" && nDowns <= best && !isRookie) ev("par");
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

  const pick = (p, fromChoices = false) => {
    if (done) return;
    setQ("");
    if (!plays.length && !replay) { ev("start"); if (puzzle.bonus) evRaw("bonus_start"); }
    const isRookie = rookie || fromChoices;
    if (fromChoices && !rookie) { setRookie(true); if (!puzzle.bonus) ev("rookie"); }
    const last = players[players.length - 1];
    const l = linker(last, p);
    const ok = l && (l.kind === "team" || !wildUsed);
    const down = downNow + 1;      // the down this guess is
    const count = downsUsed + 1;   // guesses so far, this one included
    const outOfDowns = down >= DOWNS && !(drive && ok);
    if (!ok) {
      setPlays([...plays, "F"]);
      setShake(true); setTimeout(() => setShake(false), 450);
      const next = outOfDowns ? "Turnover on downs." : `${DOWN_NAMES[down]} down${down === DOWNS - 1 ? ", last chance" : ""}.`;
      if (fromChoices) setMissed({ at: chain.length, ids: [...missedNow, p.id] });
      // Rosters start at data.since, so for anyone already playing then, say "since YYYY"
      // rather than claim they never played together (Brady and Bledsoe did, in 2000-01).
      const early = [p, last].some(x => Math.min(...years(x)) <= data.since);
      const never = drive ? `were never ${puzzle.team} at the same time` : early ? `never shared a game-day roster since ${data.since}` : "never shared a locker room";
      flash(l ? `Incomplete. Wild card already used, and ${p.n} and ${last.n} ${early ? never : "were never teammates"}. ${next}` : `Incomplete. ${p.n} and ${last.n} ${never}. ${next}`, true);
      if (outOfDowns) finish("lost", count, isRookie);
      return;
    }
    const kind = l.kind === "team" ? "T" : "W";
    if (p.id === B.id) {   // typed the end player himself
      setPlays([...plays, kind, "D"]);
      finish("won", count, isRookie);
      return;
    }
    const nextChain = [...chain, p.id];
    const nowWild = wildUsed || kind === "W";
    const toB = linker(p, B);
    const reach = toB && (toB.kind === "team" || !nowWild);
    setChain(nextChain);
    if (reach) {
      setPlays([...plays, kind, "D"]);
      finish("won", count, isRookie);
    } else if (outOfDowns) {
      setPlays([...plays, kind]);
      flash(`Complete, but ${p.n} never played with ${B.n}. Turnover on downs.`, true);
      finish("lost", count, isRookie);
    } else {
      setPlays([...plays, kind]);
      flash(`${kind === "W" ? `Wild card! ${l.label}. ` : "Complete! "}${p.n} never played with ${B.n}, so keep driving. ${DOWN_NAMES[drive ? 0 : down]} down.`);
    }
    if (!fromChoices) setTimeout(() => inputRef.current && inputRef.current.focus(), 0);
  };

  const stepBack = () => {
    if (done || !chain.length) return;
    setChain(chain.slice(0, -1));
    setPlays([...plays, "B"]);
  };

  // Journeyman Sunday (scripts/mine_handoff.py): every Sunday ends at a
  // well-traveled player. Same game and rules, just a label and one line.
  const jm = puzzle.theme === "journeyman";
  const shareParts = () => {
    const grid = plays.filter(x => x !== "B").map(x => SQ[x]).join("");
    const head = (puzzle.team ? `${puzzle.number.toUpperCase()} 🏈` : puzzle.bonus ? `HANDOFF BONUS · ${puzzle.number} 🏈` : `HANDOFF #${puzzle.number}${jm ? " · JOURNEYMAN SUNDAY" : ""} 🏈`) + (rookie ? " · ROOKIE" : "") + (again ? " · RUN IT BACK" : "");
    const tipTxt = tips ? ` · 💡${tips > 1 ? `×${tips}` : ""}` : "";
    const line = (done === "won" ? (drive ? `Touchdown in ${downsUsed} plays` : `Touchdown on ${ORD[downsUsed - 1]} down`) + (downsUsed <= best && !rookie && !again ? " (perfect score)" : "") : "Turnover on downs") + tipTxt;
    const link = puzzle.team ? `playdraft.app/t/${puzzle.id}` : puzzle.bonus ? `playdraft.app/g/${puzzle.id}` : LINK;
    return { head, pair: `${A.n} ➜ ${B.n}`, grid, line, link };
  };
  // ?via=share: a team link sent by a player counts as a share, not as the
  // Reddit post (src/App.js arrivalParams). Copy for Reddit leaves it off.
  const shareText = () => { const t = shareParts(); return `${t.head}\n${t.pair}\n${t.grid}\n${t.line}\n${t.link}${puzzle.team ? "?via=share" : ""}`; };
  // Reddit joins single line breaks, so every line is its own paragraph. The
  // route goes in Reddit's spoiler tags, and the link needs https to be tappable.
  const redditText = () => {
    const t = shareParts();
    const names = [...players, ...(done === "won" ? [B] : [])].map(p => p.n).join(" ➜ ");
    const route = done === "won" ? `My route: >!${names}!<` : chain.length ? `Got this far: >!${names}!<` : "";
    return [t.head, t.pair, `${t.grid} ${t.line}`, route, `https://${t.link}`].filter(Boolean).join("\n\n");
  };
  const shareEv = () => (replay ? evRaw("replay_share") : puzzle.bonus ? evRaw("bonus_share") : ev("share"));
  // Posting the result on Threads tags @playdraftgame, so the account sees it
  // (and api/threads-repost.js can repost it).
  const shareThreads = () => {
    shareEv();
    window.open(threadsIntentUrl(`${shareText()}\n@playdraftgame`), "_blank", "noopener");
  };
  const share = () => {
    const txt = shareText();
    shareEv();
    if (isPhone() && navigator.share) { navigator.share({ text: txt }).catch(() => {}); return; }
    if (navigator.clipboard) navigator.clipboard.writeText(txt).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => {});
  };

  // Send this puzzle, or a friend's own team's, with this score on it. friend_tap =
  // opened the team list; friend_send = the share sheet finished or the text
  // was copied, so a cancelled sheet isn't counted.
  const me = puzzle.team ? puzzle.teams.find(t => t.id === puzzle.id) : null;
  // After a replay it's still the first score that goes out: the answer was on
  // screen by then.
  const mine = replay && first ? first : { won: done === "won", plays: downsUsed, rookie };
  const [pickTeam, setPickTeam] = useState(false);
  const [sent, setSent] = useState(null);   // { id, how: "sent" | "copied" | "no" }
  const chipBg = t => (sent && sent.id === t.id && sent.how !== "no" ? (dark ? "#14532D" : "#DCFCE7") : C.panelHi);
  const sendTo = async t => {
    const text = friendText(t, me, mine);
    // Remembered first: the friend's link may be opened from the share sheet itself.
    rememberSent(text.split("/f/")[1]);
    let how;
    if (isPhone() && navigator.share) {
      try { await navigator.share({ text }); how = "sent"; } catch (e) { if (e && e.name === "AbortError") return; }
    }
    if (!how) how = (await copyText(text)) ? "copied" : "no";
    if (how !== "no") evRaw(replay ? "replay_share" : "friend_send");
    setSent({ id: t.id, how });
  };

  // Counted apart from shares (handoff_reddit), daily and bonus boards alike,
  // so it's clear whether it adds to the share button or replaces it.
  const copyReddit = () => {
    evRaw(replay ? "replay_share" : "handoff_reddit");
    copyText(redditText()).then(ok => {
      setCopiedR(ok ? "ok" : "no");
      setTimeout(() => setCopiedR(""), 2500);
    });
  };

  const answer = puzzle.route.map(id => byId.get(id)).filter(Boolean);
  // Other well-known players who also make par (the generator lists them best-known first).
  const alsoPar = (puzzle.alts || []).filter(id => id !== puzzle.route[1]).map(id => byId.get(id)).filter(Boolean).slice(0, 3);
  const stats = (load(SK).stats) || {};
  const v = done ? verdict(downsUsed, best, done === "won", rookie, drive) : null;

  // The finished board as one card (src/RouteCard.js), and the same card as a
  // picture. The picture is made ahead of the tap: phones only open the share
  // sheet straight from a tap, not after a wait.
  const shot = done ? (() => {
    const t = shareParts();
    const squares = plays.filter(x => x !== "B");
    const count = k => squares.filter(x => x === k).length;
    const linkOf = l => ({ text: l.kind === "team" ? `Years together: ${l.label}` : `🃏 Wild card · ${l.label}`, short: l.kind === "team" ? `Together ${l.label}` : `🃏 ${l.label}`, color: l.kind === "team" ? CLUB[l.team] || ACCENT : "#EAB308" });
    const row = (p, link, tag) => ({ id: p.id, face: face(p), name: p.n, meta: [p.p, who(p)].filter(Boolean).join(" · "), link, tag });
    const perfect = done === "won" && downsUsed <= best && !rookie && !again;
    return {
      won: done === "won",
      kicker: puzzle.team ? `PLAYDRAFT · ${puzzle.team.toUpperCase()}` : puzzle.bonus ? "PLAYDRAFT · BONUS" : `PLAYDRAFT · #${puzzle.number}`,
      score: done !== "won" ? "" : `${drive ? `${downsUsed} plays` : `${ORD[downsUsed - 1]} down`}`,
      perfect,
      marks: [rookie && "Rookie", again && "Run it back", tips > 0 && `${tips} tip${tips === 1 ? "" : "s"}`].filter(Boolean),
      grid: squares.length <= 6 ? t.grid : ["T", "W", "F", "D"].filter(count).map(k => SQ[k] + (k === "D" ? "" : count(k))).join(" "),
      // Printed nowhere else, so visits to it are visits from a screenshot (App.js teamPath).
      link: puzzle.team ? `playdraft.app/${puzzle.id}` : puzzle.bonus ? t.link : "playdraft.app/handoff",
      rows: [...players.map((p, i) => row(p, i ? linkOf(links[i - 1]) : null, i ? "" : "START")),
        row(B, done === "won" ? linkOf(finalLink) : { text: "Never got there", short: "Never got there", color: "" }, "END")],
    };
  })() : null;
  const shotKey = shot ? JSON.stringify([shot, dark]) : "";
  const pic = useRef(null);   // promise of the picture; .file is set once it's drawn
  useEffect(() => {
    if (!shotKey) { pic.current = null; return; }
    const p = routePicture(C, JSON.parse(shotKey)[0]).then(b => { p.file = new File([b], `handoff-${puzzle.id || puzzle.key}.png`, { type: "image/png" }); return p.file; });
    p.catch(() => {});
    pic.current = p;
  }, [shotKey]);
  const [picSaved, setPicSaved] = useState("");   // "saved" | "no" | ""
  const [hold, setHold] = useState("");       // the picture on screen, to press and hold
  // Counted once the picture is out (route_save), so a cancelled sheet isn't.
  const saveRoute = async () => {
    const out = () => evRaw(replay ? "replay_share" : "route_save");
    try {
      const file = pic.current.file || await pic.current;
      if (isPhone()) {
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
          try { await navigator.share({ files: [file] }); out(); return; } catch (e) { if (e && e.name === "AbortError") return; }
        }
        // Browsers inside other apps often have no share sheet and block downloads.
        const fr = new FileReader();
        fr.onload = () => { setHold(fr.result); out(); };
        fr.readAsDataURL(file);
        return;
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(file); a.download = file.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      setPicSaved("saved"); out();
    } catch { setPicSaved("no"); }
    setTimeout(() => setPicSaved(""), 2500);
  };

  const card = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: "12px" };
  const label = { fontFamily: DISPLAY, fontWeight: 800, fontSize: "13px", letterSpacing: "1.2px", color: C.dim };

  const PlayerRow = ({ p, tag }) => (
    <div style={{ display: "flex", alignItems: "center", gap: "12px", padding: "10px 12px", ...card }}>
      <Face t={face(p)} size={44} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "21px", lineHeight: 1.05, textTransform: "uppercase" }}>{p.n}</div>
        <div style={{ fontSize: "13px", color: C.muted }}>{p.p}{who(p) ? ` · ${who(p)}` : ""}{p.c.length ? ` · ${data.colleges[p.c[0]]}` : ""}</div>
      </div>
      {tag && <span style={{ ...label, color: "#fff", background: tag === "START" ? "#0B1530" : ACCENT, padding: "3px 8px", borderRadius: "4px" }}>{tag}</span>}
    </div>
  );
  const LinkBar = ({ l, pending }) => (
    <div style={{ display: "flex", alignItems: "center", gap: "10px", padding: "4px 0 4px 32px" }}>
      <div style={{ width: "3px", alignSelf: "stretch", minHeight: "26px", borderRadius: "2px",
        background: pending ? C.line : l.kind === "team" ? (CLUB[l.team] || ACCENT) : "#EAB308" }} />
      <div style={{ fontSize: "13px", fontWeight: 600, color: pending ? C.dim : C.muted }}>
        {pending ? "…" : l.kind === "team" ? `Years together: ${l.label}` : `🃏 Wild card · ${l.label}`}
      </div>
    </div>
  );

  return (
    <Shell C={C}>
      <style>{`@keyframes hoShake{0%,100%{transform:translateX(0)}25%{transform:translateX(-6px)}75%{transform:translateX(6px)}}`}</style>
      {done ? <RouteCard C={C} r={shot} /> : <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: "10px" }}>
        <div>
          <div style={label}>{puzzle.team ? `TEAM HANDOFF · ALL ${puzzle.team.toUpperCase()}` : puzzle.bonus ? `GAME-DAY BONUS · ${puzzle.number}` : jm ? `JOURNEYMAN SUNDAY · #${puzzle.number}` : `DAILY · #${puzzle.number}`}</div>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: "40px", lineHeight: .95, textTransform: "uppercase" }}>Handoff</div>
        </div>
        <button onClick={() => { setPrimer(false); setHowOpen(o => !o); }} style={{ background: "none", border: `1px solid ${C.line}`, color: C.muted, borderRadius: "6px", padding: "6px 10px", fontFamily: DISPLAY, fontWeight: 700, fontSize: "14px", cursor: "pointer" }}>
          {howOpen ? "HIDE RULES" : "RULES"}
        </button>
      </div>}

      {friend && !done && !replay && (() => {
        const t = friendIntro(friend, me);
        return (
          <div style={{ ...card, borderLeft: `4px solid ${ACCENT}`, padding: "10px 14px", marginBottom: "12px", fontSize: "14px", lineHeight: 1.45, color: C.muted }}>
            <div style={{ ...label, color: C.fg }}>A FRIEND SENT YOU THIS</div>
            {t.did} <b style={{ color: C.fg }}>{t.goal}</b>
          </div>
        );
      })()}

      {primer && !howOpen && (
        <div style={{ ...card, padding: "10px 14px", marginBottom: "12px", fontSize: "14px", lineHeight: 1.45, color: C.muted }}>
          {drive
            ? <><b style={{ color: C.fg }}>Drive from {A.n} to {B.n}, {puzzle.team} only.</b> Name {/^[AEIOU]/.test(puzzle.team) ? "an" : "a"} {puzzle.team} teammate of the last player in your chain.
              Every teammate is a first down. Miss four in a row and it's a turnover. <b style={{ color: C.fg }}>Perfect score: {best} plays.</b>{" "}</>
            : <><b style={{ color: C.fg }}>Get from the first player to the last in four downs.</b> Each down, name a teammate of the last player in your chain.
              Name one who also played with the end player and it's a touchdown. <b style={{ color: C.fg }}>Perfect score: a touchdown on {ORD[best - 1]} down.</b>{" "}</>}
          <button onClick={() => { setPrimer(false); setHowOpen(true); }} style={{ background: "none", border: "none", padding: 0, color: ACCENT, fontWeight: 700, fontSize: "14px", cursor: "pointer" }}>Full rules</button>
        </div>
      )}
      {howOpen && (
        <div style={{ ...card, padding: "12px 14px", marginBottom: "12px", fontSize: "14px", lineHeight: 1.45, color: C.muted }}>
          {drive ? <>
            <b style={{ color: C.fg }}>Get from {A.n} to {B.n} through {puzzle.team} teammates.</b> Each play, name someone who was on the {puzzle.team} roster
            in the same season as the last player in your chain (since {data.since}).
            <div style={{ marginTop: "6px" }}>🟩 A teammate is a <b style={{ color: C.fg }}>first down</b>: he joins the chain and you get four new downs. If he also played with {B.n}, it's a <b style={{ color: C.fg }}>touchdown</b>.</div>
            <div style={{ marginTop: "6px" }}>🟥 Anyone else is an <b style={{ color: C.fg }}>incomplete pass</b>. Four in a row is a turnover on downs.</div>
          </> : <>
          <b style={{ color: C.fg }}>Four downs to get from the first player to the last.</b> Each down, name a teammate of the last player in your chain:
          same team, same season, both on the game-day roster (since {data.since}).
          <div style={{ marginTop: "6px" }}>🟩 A teammate is a <b style={{ color: C.fg }}>completion</b>: he joins the chain. If he also played with the end player, it's a <b style={{ color: C.fg }}>touchdown</b>.</div>
          <div style={{ marginTop: "6px" }}>🃏 <b style={{ color: C.fg }}>One wild card:</b> once per puzzle, the next player doesn't have to be a teammate. Same head coach or same college also counts (say, two guys who both played for Andy Reid).</div>
          <div style={{ marginTop: "6px" }}>🟥 A player who doesn't link is an <b style={{ color: C.fg }}>incomplete pass</b>. Every guess uses a down. No touchdown by 4th down is a turnover on downs.</div>
          </>}
          <div style={{ marginTop: "6px" }}>💡 <b style={{ color: C.fg }}>Stuck?</b> Tap <b style={{ color: C.fg }}>Coach's tip</b> for a roster to look at. Tap again for the position and initials.</div>
          <div style={{ marginTop: "6px" }}>🎓 <b style={{ color: C.fg }}>Rookie or Veteran:</b> Veterans type any player. Rookies pick from four faces, one of them a real teammate. A Rookie solve is marked ROOKIE{drive ? "" : " and doesn't count toward your 1st-down TDs"}.</div>
          <div style={{ marginTop: "6px" }}>{drive ? `🏈 Best score: a touchdown in ${best} plays.` : "🏈 Best score: a touchdown on 1st down. Mondays are easy; by the weekend only one or two players connect the pair. Sundays are Journeyman Sunday: the end player has been everywhere."}</div>
        </div>
      )}

      {!done && <>
      <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
        {!drive && <span style={{ ...label, background: C.panelHi, border: `1px solid ${C.line}`, padding: "4px 9px", borderRadius: "4px", color: wildUsed ? C.dim : "#A16207" }}>{wildUsed ? "🃏 WILD CARD USED" : "🃏 WILD CARD: COACH OR COLLEGE"}</span>}
        <span style={{ ...label, background: C.panelHi, border: `1px solid ${C.line}`, padding: "4px 9px", borderRadius: "4px", color: downNow >= DOWNS - 1 ? C.loss : downNow ? "#A16207" : C.fg }}>
          {`${DOWN_NAMES[Math.min(downNow, DOWNS - 1)].toUpperCase()} DOWN${downNow === DOWNS - 1 ? " · LAST CHANCE" : ""}`}
        </span>
        {drive && <span style={{ ...label, background: C.panelHi, border: `1px solid ${C.line}`, padding: "4px 9px", borderRadius: "4px", color: ACCENT }}>PERFECT SCORE: {best} PLAYS</span>}
      </div>

      <PlayerRow p={A} tag="START" />
      {chain.map((id, i) => (
        <div key={id}>
          <LinkBar l={links[i]} />
          <PlayerRow p={byId.get(id)} />
        </div>
      ))}
      <LinkBar pending />

        <div style={{ position: "relative", margin: "4px 0", animation: shake ? "hoShake .4s" : "none" }}>
          <div role="radiogroup" aria-label="Mode" style={{ display: "flex", marginBottom: "8px", border: `1px solid ${C.line}`, borderRadius: "10px", overflow: "hidden" }}>
            {[["veteran", "VETERAN", "type any player"], ["rookie", "ROOKIE", "pick from four"]].map(([m, name, sub]) => (
              <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
                style={{ flex: 1, padding: "7px 6px", border: "none", cursor: "pointer", background: mode === m ? (dark ? "#14532D" : "#DCFCE7") : C.panel, color: mode === m ? C.fg : C.dim }}>
                <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "15px", letterSpacing: ".8px" }}>{name}</div>
                <div style={{ fontSize: "11px" }}>{sub}</div>
              </button>
            ))}
          </div>
          {mode === "rookie" && choices ? (
            <div>
              <div style={{ fontSize: "14px", color: C.muted, marginBottom: "6px" }}>Which one played with <b style={{ color: C.fg }}>{players[players.length - 1].n}</b>?</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                {choices.all.map(p => {
                  const out = missedNow.includes(p.id);
                  return (
                    <button key={p.id} onClick={() => !out && pick(p, true)} disabled={out} aria-label={p.n}
                      style={{ display: "flex", alignItems: "center", gap: "8px", padding: "9px 10px", textAlign: "left", cursor: out ? "default" : "pointer",
                        ...card, border: `2px solid ${out ? C.loss : ACCENT}`, opacity: out ? .45 : 1, color: C.fg }}>
                      <Face t={face(p)} size={36} />
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: "block", fontWeight: 700, fontSize: "14px", lineHeight: 1.15, textDecoration: out ? "line-through" : "none" }}>{p.n}</span>
                        <span style={{ fontSize: "12px", color: C.dim }}>{p.p} · {who(p) || lastTeam(p)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (<>
          {mode === "rookie" && <div style={{ fontSize: "13px", color: C.dim, marginBottom: "6px" }}>No picks for this spot. Type a name, or step back.</div>}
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
                  <span style={{ fontSize: "12px", color: C.dim, marginLeft: "auto" }}>{who(p) ? `${p.p} · ${who(p)}` : p.p}</span>
                </button>
              ))}
            </div>
          )}
          </>)}
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px", justifyContent: "space-between", marginTop: "6px", fontSize: "13px", color: C.dim, whiteSpace: "nowrap" }}>
            <span>{drive ? `Play ${downsUsed + 1}` : `${DOWN_NAMES[Math.min(downsUsed, DOWNS - 1)]} down of ${DOWNS}${downsUsed ? "" : ` · Perfect: TD on ${ORD[best - 1]}`}`}</span>
            <span style={{ display: "flex", gap: "14px" }}>
              {mode !== "rookie" && (!tipNow || tip.level < 2) && <button onClick={askTip} style={{ background: "none", border: "none", color: "#A16207", fontWeight: 700, cursor: "pointer", fontSize: "13px", padding: 0 }}>💡 {tipNow ? "More help" : "Coach's tip"}</button>}
              {chain.length > 0 && <button onClick={stepBack} style={{ background: "none", border: "none", color: C.accent, fontWeight: 700, cursor: "pointer", fontSize: "13px", padding: 0 }}>↩ Step back</button>}
              {puzzle.team && plays.length > 0 && <button onClick={startOver} style={{ background: "none", border: "none", color: sure ? C.loss : C.accent, fontWeight: 700, cursor: "pointer", fontSize: "13px", padding: 0 }}>{sure ? "Clear the board?" : "↺ Start over"}</button>}
            </span>
          </div>
          {tipNow && mode !== "rookie" && (
            <div role="status" style={{ marginTop: "6px", padding: "9px 12px", borderRadius: "10px", background: dark ? "#3A2E0B" : "#FEF9C3", border: "1px solid #EAB308", fontSize: "14px", color: C.fg, lineHeight: 1.4 }}>
              💡 <b>Coach's tip:</b> {tipNow.link && tipNow.link.kind === "team"
                ? <>check the <b>{tipNow.link.label}</b> roster.</>
                : <>use your wild card: {tipNow.link ? tipNow.link.label.replace(/^Both /, "both ") : "think coaches and colleges"}.</>}
              {tip.level >= 2 && <> Look for {/^[aeiou]/i.test(posName(tipNow.p.p)) ? "an" : "a"} {posName(tipNow.p.p)} with the initials <b>{initials(tipNow.p.n).replace(/\.$/, "")}</b>.</>}
            </div>
          )}
        </div>

      <LinkBar pending />
      <PlayerRow p={B} tag="END" />
      </>}
      {jm && puzzle.teams && (
        <div style={{ fontSize: "13px", color: C.muted, padding: "6px 2px 0" }}>
          🧳 <b style={{ color: C.fg }}>Journeyman Sunday:</b> {B.n} has played for {puzzle.teams} NFL teams. Every road leads to him.
        </div>
      )}

      {done && (
        <div style={{ ...card, marginTop: "10px", padding: "10px 16px 16px", textAlign: "center" }}>
          <div style={{ color: C.muted, fontSize: "14px", lineHeight: 1.35, marginBottom: "10px" }}>{v}</div>
          {friend && !replay && (() => {
            const r = friendResult(friend, me, mine);
            return (
              <div style={{ margin: "0 0 14px", padding: "10px 12px", background: C.panelHi, border: `1px solid ${C.line}`, borderRadius: "10px", fontSize: "14px", color: C.muted, lineHeight: 1.4 }}>
                <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: "22px", textTransform: "uppercase", color: C.fg }}>{r.title}</div>
                {r.line}{r.note && <div style={{ fontSize: "13px", color: C.dim }}>{r.note}</div>}
              </div>
            );
          })()}
          <div style={{ display: "flex", justifyContent: "center", gap: "8px" }}>
            <button onClick={share} style={{ fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: "20px", background: ACCENT, color: "#fff", border: "none", padding: chain.length ? "11px 20px" : "11px 30px", whiteSpace: "nowrap", cursor: "pointer", clipPath: "polygon(10px 0,100% 0,calc(100% - 10px) 100%,0 100%)" }}>
              {/* "Score" only next to the route button: the text hides the route, the picture shows it. */}
              {copied ? "COPIED!" : chain.length ? "SHARE SCORE" : "SHARE"}
            </button>
            {chain.length > 0 && <button onClick={saveRoute} style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "17px", background: "none", color: C.fg, border: `1.5px solid ${ACCENT}`, borderRadius: "6px", padding: "9px 12px", whiteSpace: "nowrap", cursor: "pointer" }}>
              {picSaved === "saved" ? "PICTURE SAVED" : picSaved === "no" ? "COULDN'T SAVE" : isPhone() ? "SHARE MY ROUTE" : "SAVE MY ROUTE"}
            </button>}
          </div>
          <button onClick={shareThreads} style={{ marginTop: "8px", fontFamily: DISPLAY, fontWeight: 800, fontSize: "17px", background: "none", color: C.fg, border: `1.5px solid ${C.line}`, borderRadius: "6px", padding: "9px 14px", cursor: "pointer" }}>
            POST TO THREADS
          </button>
          <div>
            <button onClick={copyReddit} style={{ marginTop: "6px", padding: "8px 10px", background: "none", border: "none", color: C.muted, fontFamily: BODY, fontWeight: 600, fontSize: "14px", textDecoration: "underline", cursor: "pointer" }}>
              {copiedR === "ok" ? "Copied. Paste it in a comment." : copiedR === "no" ? "Couldn't copy" : "Copy for Reddit (route hidden)"}
            </button>
          </div>
          {me && (
            <div style={{ marginTop: "4px" }}>
              <button onClick={() => { if (!pickTeam && !replay) evRaw("friend_tap"); setPickTeam(!pickTeam); }} aria-expanded={pickTeam}
                style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "17px", background: "none", color: C.fg, border: `1.5px solid ${ACCENT}`, borderRadius: "6px", padding: "9px 14px", cursor: "pointer" }}>
                CHALLENGE YOUR GROUP CHAT
              </button>
              {pickTeam && (
                <div style={{ marginTop: "12px" }}>
                  <button onClick={() => sendTo(me)}
                    style={{ width: "100%", minHeight: "44px", padding: "10px 12px", borderRadius: "8px", cursor: "pointer", fontFamily: BODY, fontWeight: 700, fontSize: "15px", color: C.fg,
                      background: chipBg(me), border: `1px solid ${C.line}` }}>
                    Same puzzle, see who beats you
                  </button>
                  <div style={{ ...label, marginTop: "14px" }}>OR SEND A RIVAL THEIR TEAM'S</div>
                  <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: "8px", marginTop: "8px" }}>
                    {puzzle.teams.filter(t => t.id !== me.id).map(t => (
                      <button key={t.id} onClick={() => sendTo(t)}
                        style={{ minHeight: "40px", padding: "8px 12px", borderRadius: "8px", cursor: "pointer", fontFamily: BODY, fontWeight: 600, fontSize: "15px", color: C.fg,
                          background: chipBg(t), border: `1px solid ${C.line}` }}>
                        {t.team}
                      </button>
                    ))}
                  </div>
                  <div role="status" style={{ fontSize: "14px", color: C.muted, marginTop: "8px", lineHeight: 1.4 }}>
                    {!sent ? (replay ? "Your first score goes with it." : "Your score goes with it.") : sent.how === "copied" ? "Copied. Paste it in a text or group chat."
                      : sent.how === "sent" ? `${(puzzle.teams.find(t => t.id === sent.id) || me).team} puzzle sent.` : "Couldn't copy on this browser."}
                  </div>
                </div>
              )}
            </div>
          )}
          {puzzle.team && (
            <div style={{ marginTop: "10px" }}>
              <button onClick={restart} style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "17px", background: "none", color: C.fg, border: `1.5px solid ${C.line}`, borderRadius: "6px", padding: "9px 14px", cursor: "pointer" }}>
                RUN IT BACK
              </button>
              <div style={{ fontSize: "13px", color: C.dim, marginTop: "4px" }}>Same puzzle, clean board. Try another route.</div>
            </div>
          )}
          {puzzle.team && <DailyRow C={C} pairs={nextDaily} />}
          {!puzzle.bonus && <UpNext current="handoff" dark={dark} won={done === "won"} />}
          <div style={{ marginTop: "16px", textAlign: "left" }}>
            <div style={label}>{drive ? "ONE OF THE SHORTEST DRIVES" : "THE 1ST-DOWN TOUCHDOWN"}</div>
            <div style={{ marginTop: "6px", fontSize: "15px", fontWeight: 600 }}>
              {answer.map((p, i) => <span key={p.id}>{i > 0 && <span style={{ color: C.dim }}> ➜ </span>}{p.n}</span>)}
            </div>
            {answer.slice(1).map((p, i) => {
              const l = linker(answer[i], p);
              return l ? <div key={p.id} style={{ fontSize: "13px", color: C.muted, marginTop: "2px" }}>{answer[i].n} ➜ {p.n}: {l.kind === "team" ? `together in ${l.label}` : `🃏 ${l.label}`}</div> : null;
            })}
            {alsoPar.length > 0 && (
              <div style={{ fontSize: "13px", color: C.muted, marginTop: "8px" }}>
                <b style={{ color: C.fg }}>Also scores on 1st down:</b> {alsoPar.map(p => p.n).join(", ")}
              </div>
            )}
          </div>
          {!puzzle.bonus && <div style={{ display: "flex", justifyContent: "space-around", marginTop: "16px", borderTop: `1px solid ${C.line}`, paddingTop: "12px" }}>
            {[["PLAYED", stats.played || 0], ["SOLVED", stats.won || 0], ["1ST-DOWN TD", stats.par || 0], ["STREAK", stats.streak || 0]].map(([k, n]) => (
              <div key={k}><div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "26px" }}>{n}</div><div style={label}>{k}</div></div>
            ))}
          </div>}
          {puzzle.team ? null : puzzle.bonus
            ? <a href="#/handoff" style={{ display: "block", marginTop: "12px", fontFamily: DISPLAY, fontWeight: 800, fontSize: "18px", color: ACCENT, textDecoration: "none" }}>Now play today's Handoff →</a>
            : <div style={{ fontSize: "13px", color: C.dim, marginTop: "12px" }}>A new pair drops at midnight ET.</div>}
          {!puzzle.bonus && <NextUp current="handoff" dark={dark} />}
          {!puzzle.bonus && <Remind C={C} />}
          {onExit && <button onClick={onExit} style={{ marginTop: "8px", background: "none", border: "none", color: C.accent, fontWeight: 700, cursor: "pointer" }}>More PlayDraft games →</button>}
        </div>
      )}

      {hold && (
        <div role="dialog" aria-label="Your route" onClick={() => setHold("")} style={{ position: "fixed", inset: 0, zIndex: 300, background: "rgba(11,21,48,.94)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "14px", padding: "14px" }}>
          <div style={{ color: "#fff", fontWeight: 700, fontSize: "16px" }}>Press and hold the picture to share or save it</div>
          <img src={hold} alt="Your finished Handoff route" onClick={e => e.stopPropagation()} style={{ maxWidth: "100%", maxHeight: "76vh", borderRadius: "12px" }} />
          <button onClick={() => setHold("")} style={{ background: "none", border: "1px solid rgba(255,255,255,.4)", borderRadius: "6px", color: "#fff", fontFamily: DISPLAY, fontWeight: 800, fontSize: "17px", padding: "9px 24px", cursor: "pointer" }}>CLOSE</button>
        </div>
      )}

      {toast && (
        <div role="status" style={{ position: "fixed", left: "50%", ...(done ? { bottom: "20px" } : { top: "110px" }), transform: "translateX(-50%)", zIndex: 200, maxWidth: "92vw",
          background: toast.bad ? "#7F1D1D" : "#0B1530", color: "#fff", padding: "10px 16px", borderRadius: "8px", fontSize: "14px", fontWeight: 600, boxShadow: "0 6px 18px rgba(0,0,0,.25)" }}>
          {toast.msg}
        </div>
      )}
      <div style={{ marginTop: "22px", textAlign: "center", fontSize: "12px" }}>
        <a href="/photo-credits.html" style={{ color: C.dim }}>Photo credits</a>
      </div>
    </Shell>
  );
}


/* A team board is one-off, so its result points at the daily: today's pair, or
   tomorrow's if today's is already done. Sits under the group chat button. */
function DailyRow({ C, pairs }) {
  const daily = load();
  const played = !!daily.done && daily.day === todayKey();
  const pair = pairs && (played ? pairs.tomorrow : pairs.today);
  const kicker = { display: "block", fontFamily: DISPLAY, fontWeight: 800, fontSize: "13px", letterSpacing: "1.2px", color: C.dim };
  const names = { display: "block", fontFamily: DISPLAY, fontWeight: 800, fontSize: "20px", lineHeight: 1.1, color: C.fg };
  const box = { display: "flex", alignItems: "center", gap: "10px", marginTop: "16px", padding: "10px 12px", borderRadius: "10px", textAlign: "left", textDecoration: "none" };
  if (played) {
    return (
      <div style={{ ...box, border: `1px solid ${C.line}` }}>
        <span>
          <span style={kicker}>TOMORROW'S HANDOFF</span>
          {pair && <span style={names}>{pair[0]} ➜ {pair[1]}</span>}
          <span style={{ display: "block", fontSize: "13px", color: C.muted, marginTop: "2px" }}>You've played today's. Next one's up at midnight ET.</span>
        </span>
      </div>
    );
  }
  return (
    <a href="#/handoff" onClick={() => evRaw("bonus_next")} style={{ ...box, border: `2px solid ${ACCENT}` }}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={kicker}>TODAY'S HANDOFF</span>
        <span style={names}>{pair ? `${pair[0]} ➜ ${pair[1]}` : "Two new players"}</span>
        <span style={{ display: "block", fontSize: "13px", color: C.muted, marginTop: "2px" }}>Any team counts. New pair every night at midnight ET.</span>
      </span>
      <span style={{ flex: "none", fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: "16px", color: "#fff", background: ACCENT, padding: "5px 12px", clipPath: "polygon(7px 0,100% 0,calc(100% - 7px) 100%,0 100%)" }}>PLAY</span>
    </a>
  );
}

/* Daily reminder signup, shared with the other games (/api/subscribe and the
   draft_sub flag), so one signup covers all three. */
function Remind({ C }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState(subscribed() || askShowing("handoff") ? "done" : "idle");
  if (state === "done") return null;
  const submit = () => {
    const v = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { setState("bad"); return; }
    setState("sending");
    fetch("/api/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: v, game: "handoff", hello: 1 }) })
      .then(r => r.json())
      .then(d => { if (d && d.ok) { try { localStorage.setItem("draft_sub", "1"); } catch {} setState("done"); ev("subscribe"); } else setState("idle"); })
      .catch(() => setState("idle"));
  };
  return (
    <div style={{ marginTop: "14px", textAlign: "left" }}>
      <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "13px", letterSpacing: "1.2px", color: C.dim }}>DON'T LOSE THE STREAK</div>
      <div style={{ fontSize: "14px", color: C.muted, margin: "2px 0 8px" }}>One email a day when the new games drop, plus one hello from Zack. Unsubscribe anytime.</div>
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
