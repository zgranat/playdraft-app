// Puzzle quality check for the next few weeks of all three PlayDraft games.
// Run by the "Puzzle Checker" scheduled task (twice a week, after the Handoff
// refill and the Puzzle Editor). content-health.js answers "is the site OK?";
// this script answers "would a fan think today's puzzle is wrong or unfair?"
// It prints mechanical findings plus a review packet that the checker reads
// and web-checks by hand (facts and fame can't be checked by a script).
//
// ERROR  = clearly broken, fix before the day goes live.
// REVIEW = needs a human-style judgment call (fame, surprise, fairness).
//
// Usage: node scripts/puzzle-qc.js [--date YYYY-MM-DD] [--days 21] [--boards]
//   --boards prints every upcoming board / route / lineup for reading.
// Exit 1 if any ERROR.
const fs = require("fs");
const path = require("path");
const fd = require("./fourdowns-difficulty.js");

const root = path.join(__dirname, "..");
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const etToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const today = arg("--date", etToday);
const DAYS = Number(arg("--days", 21));
const boards = process.argv.includes("--boards");

const dayMs = 864e5;
const utc = k => Date.UTC(...k.split("-").map((n, i) => (i === 1 ? n - 1 : +n)));
const key = ms => new Date(ms).toISOString().slice(0, 10);
const end = key(utc(today) + (DAYS - 1) * dayMs);
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dow = k => DOW[new Date(utc(k)).getUTCDay()];

const errors = [], reviews = [], packet = [];
const E = (g, m) => errors.push(`[${g}] ${m}`);
const R = (g, m) => reviews.push(`[${g}] ${m}`);

// ---------------------------------------------------------------- Four Downs
const app = fs.readFileSync(path.join(root, "src/App.js"), "utf8");
const a0 = app.indexOf("const PUZZLES");
// eslint-disable-next-line no-eval
const P = eval(app.slice(app.indexOf("[", a0), app.indexOf("\n];", a0) + 2));
const LAUNCH = "2026-07-03";
const roundKey = id => key(utc(LAUNCH) + (id - 1) * dayMs);
const normLabel = l => String(l).toUpperCase().replace(/[^A-Z0-9 ]/g, "").replace(/\s+/g, " ").trim();
const upcoming = P.filter(p => roundKey(p.id) >= today && roundKey(p.id) <= end);
if (!upcoming.length) E("Four Downs", `no rounds between ${today} and ${end}.`);
for (const p of upcoming) {
  const k = roundKey(p.id), tag = `R${p.id} ${dow(k)} ${k}`;
  fd.check(p).forEach(x => E("Four Downs", x));
  const flat = p.groups.flatMap(g => g.players);
  if (new Set(flat).size !== 16) E("Four Downs", `${tag}: not 16 unique tiles.`);
  for (const g of p.groups) {
    const prev = P.filter(q => q.id < p.id && q.groups.some(h => normLabel(h.label) === normLabel(g.label)));
    if (prev.length) E("Four Downs", `${tag}: label "${g.label}" already used in R${prev.map(q => q.id).join(", R")}.`);
  }
  // Same player within 3 days reads as a repeat to daily players.
  for (const q of P.filter(q => q.id < p.id && q.id >= p.id - 3)) {
    const rep = p.players.filter(x => q.players.includes(x));
    if (rep.length) (p.id - q.id === 1 ? E : R)("Four Downs", `${tag}: ${rep.join(", ")} also in R${q.id} (${p.id - q.id} day(s) earlier).`);
  }
  if (boards) {
    packet.push(`FD ${tag}`);
    for (const g of p.groups) packet.push(`   ${g.difficulty} ${g.label}: ${g.players.join(", ")}`);
  }
}

// ------------------------------------------------------------------ Handoff
const H = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/players.json"), "utf8"));
const HP = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/puzzles.json"), "utf8"));
const byId = new Map(H.players.map(p => [p.id, p]));
const sameName = new Map();
for (const p of H.players) sameName.set(p.n, (sameName.get(p.n) || []).concat(p));
// Stints are stored alphabetically (ARI17, MIN07...); sort by season for reading.
const yr = s => 2000 + Number(s.slice(-2));
const career = p => {
  const st = [...p.s].sort((x, y) => yr(x) - yr(y));
  const runs = [];
  for (const s of st) {
    const t = s.slice(0, -2), y = yr(s), last = runs[runs.length - 1];
    if (last && last.t === t && y - last.to <= 1) last.to = y; else runs.push({ t, from: y, to: y });
  }
  return runs.map(r => `${r.t} ${r.from === r.to ? r.from : `${r.from}-${String(r.to).slice(-2)}`}`).join(", ");
};
const first = p => Math.min(...p.s.map(yr));
const shared = (x, y) => x.s.filter(s => y.s.includes(s));
const who = p => `${p.n} (${p.p}, ${career(p)}, fame rank ${p.r})`;
const hDays = Object.keys(HP).sort().filter(k => k >= today && k <= end);
if (!hDays.length) E("Handoff", `no puzzles between ${today} and ${end}.`);
// PR 57/60 label shared names in the Handoff UI (dupNames in src/Handoff.js).
const pr57 = /dupNames/.test(fs.readFileSync(path.join(root, "src/Handoff.js"), "utf8"));
for (const k of hDays) {
  const pz = HP[k], tag = `${dow(k)} ${k}`;
  const A = byId.get(pz.a), B = byId.get(pz.b);
  if (!A || !B) { E("Handoff", `${tag}: endpoint missing from players.json.`); continue; }
  const ids = [...new Set([pz.a, pz.b, ...pz.route, ...(pz.alts || [])])];
  // Two players with one name (two Adrian Petersons): a fan's guess can hit the wrong one.
  for (const id of ids) {
    const p = byId.get(id), twins = sameName.get(p.n) || [];
    if (twins.length > 1) {
      const famous = twins.slice().sort((x, y) => x.r - y.r)[0];
      const isEnd = id === pz.a || id === pz.b;
      const msg = `${tag}: "${p.n}" is shared by ${twins.length} players; puzzle uses ${career(p)} (fame ${p.r}).`;
      if (isEnd && famous.id !== id) E("Handoff", msg + " Endpoint is NOT the famous one.");
      else R("Handoff", msg + (pr57 ? "" : " Same-name labels (PR 57) not merged yet."));
    }
  }
  // Data starts in 2002: an endpoint who played before then has real teammates
  // the game won't accept. Flag famous pre-2002 careers for a judgment call.
  for (const p of [A, B]) if (first(p) <= H.since && p.r <= 150) R("Handoff", `${tag}: ${p.n} played before ${H.since} (data starts ${H.since}); his 1990s teammates won't count.`);
  // Endpoints repeating within two weeks feel like reruns.
  for (const j of Object.keys(HP).filter(j => j < k && j >= key(utc(k) - 14 * dayMs))) {
    const rep = [pz.a, pz.b].filter(x => x === HP[j].a || x === HP[j].b).map(x => byId.get(x).n);
    if (rep.length) R("Handoff", `${tag}: ${rep.join(", ")} was also an endpoint on ${j}.`);
  }
  // Route links must be same team AND season (wild card excepted, max one).
  const r = pz.route.map(id => byId.get(id));
  let wild = 0;
  for (let i = 1; i < r.length; i++) if (!shared(r[i - 1], r[i]).length) wild++;
  if (wild > 1) E("Handoff", `${tag}: par route has ${wild} non-teammate links.`);
  if (boards) {
    packet.push(`HO ${tag}${pz.theme ? ` [${pz.theme}]` : ""} par ${pz.par}${pz.wild ? " (wild card on)" : ""}`);
    packet.push(`   start ${who(A)}`);
    packet.push(`   end   ${who(B)}`);
    packet.push(`   route ${r.map((p, i) => i ? `-(${shared(r[i - 1], p).join("/") || "WILD"})-> ${p.n}` : p.n).join(" ")}`);
    if ((pz.alts || []).length) packet.push(`   also par: ${pz.alts.map(id => { const u = byId.get(id); return `${u.n} (${shared(A, u).join("/") || "wild"} | ${shared(u, B).join("/") || "wild"})`; }).join("; ")}`);
  }
}

// ---------------------------------------------------------------- Start/Sit
const lb = fs.readFileSync(path.join(root, "src/lineupBank.js"), "utf8");
const weeks = lb.split("\n").filter(l => l.startsWith('{"id":"ss2-')).map(l => JSON.parse(l.replace(/,\s*$/, "")));
const SS = "2026-09-07";
const seen = new Map();
weeks.forEach((w, i) => {
  const k = key(utc(SS) + i * dayMs), tag = `${dow(k)} ${k} (${w.id}, ${w.season} wk ${w.week})`;
  const sig = `${w.season}-${w.week}`;
  const ids = w.tiles.map(t => t.id).sort().join();
  if (k >= today && k <= end) {
    const names = w.tiles.map(t => t.name);
    const dup = names.filter((n, j) => names.indexOf(n) !== j);
    if (dup.length) E("Start/Sit", `${tag}: repeated tile ${dup.join(", ")}.`);
    const tileIds = new Set(w.tiles.map(t => t.id));
    const miss = (w.houseIds || []).filter(id => !tileIds.has(id));
    if (!w.houseIds || w.houseIds.length !== 7 || miss.length) E("Start/Sit", `${tag}: House lineup is missing tiles.`);
    if (!(w.perfect >= w.house)) E("Start/Sit", `${tag}: House (${w.house}) beats the perfect lineup (${w.perfect}).`);
    if (w.tiles.some(t => t.season !== w.season || t.week !== w.week)) E("Start/Sit", `${tag}: a tile is from another week.`);
    if (seen.has(sig)) (seen.get(sig).ids === ids ? E : R)("Start/Sit", `${tag}: same NFL week as ${seen.get(sig).k}${seen.get(sig).ids === ids ? " with the same players" : ""}.`);
    if (boards) packet.push(`SS ${tag} house ${w.house} perfect ${w.perfect}: ${w.tiles.map(t => `${t.name} ${t.pos} ${t.team}`).join(", ")}`);
  }
  if (!seen.has(sig)) seen.set(sig, { k, ids });
});
if (!weeks.some((w, i) => key(utc(SS) + i * dayMs) >= end)) E("Start/Sit", `bank ends before ${end}.`);

// ------------------------------------------------------------------- Report
console.log(`## Puzzle check ${today} to ${end}\n`);
console.log(`Four Downs R${upcoming[0] ? upcoming[0].id : "?"}-R${upcoming.length ? upcoming[upcoming.length - 1].id : "?"}, Handoff ${hDays.length} days, Start/Sit through ${end}.\n`);
console.log(errors.length ? `ERRORS (${errors.length}):\n` + errors.map(x => `- ${x}`).join("\n") : "No errors.");
console.log(reviews.length ? `\nREVIEW (${reviews.length}):\n` + reviews.map(x => `- ${x}`).join("\n") : "\nNothing to review.");
if (boards) console.log("\n## Boards\n\n" + packet.join("\n"));
process.exit(errors.length ? 1 : 0);
