// Content health check for PlayDraft. Answers the two questions that decide
// whether the site keeps running without anyone touching it:
//   1. Does the daily bank still have fresh rounds ahead?
//   2. Is a real featured puzzle live this week (not the replay fallback)?
// It also checks that api/daily-stats.js knows about every featured puzzle,
// and runs the structural checks on every round after the pre-existing R1-R29.
//
// Usage: node scripts/content-health.js [--date YYYY-MM-DD] [--min-days N] [--structure-only]
// Exit code 0 = healthy, 1 = something needs a human or the weekly agent.
// Prints a markdown report, which the GitHub Action turns into an issue.
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const app = fs.readFileSync(path.join(root, "src/App.js"), "utf8");
const stats = fs.readFileSync(path.join(root, "api/daily-stats.js"), "utf8");
const grab = (src, name) => {
  const a = src.indexOf(name);
  if (a < 0) throw new Error(`could not find ${name}`);
  const b = src.indexOf("\n];", a);
  // eslint-disable-next-line no-eval
  return eval(src.slice(src.indexOf("[", a), b + 2));
};
const PUZZLES = grab(app, "const PUZZLES");
const FEATURED = grab(app, "const FEATURED_PUZZLES");
const WINDOWS = grab(stats, "const FEATURED_WINDOWS");

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const etToday = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const today = arg("--date", etToday);
const minDays = Number(arg("--min-days", 7));
// --structure-only skips the calendar checks (bank runway, featured live), for PR builds.
const structureOnly = process.argv.includes("--structure-only");

const dayMs = 864e5;
const utc = k => Date.UTC(...k.split("-").map((n, i) => (i === 1 ? n - 1 : +n)));
const key = ms => new Date(ms).toISOString().slice(0, 10);
const LAUNCH = "2026-07-03";
const lastBankDay = key(utc(LAUNCH) + (PUZZLES.length - 1) * dayMs);
const daysLeft = Math.round((utc(lastBankDay) - utc(today)) / dayMs);

const problems = [];
const notes = [];

// 1. Daily bank runway.
if (structureOnly) notes.push("Calendar checks skipped (--structure-only).");
else if (daysLeft < 0) problems.push(`Daily bank ran out on ${lastBankDay}; players are getting repeats (round ${((Math.round((utc(today) - utc(LAUNCH)) / dayMs)) % PUZZLES.length) + 1}).`);
else if (daysLeft < minDays) problems.push(`Daily bank has only ${daysLeft} fresh day(s) left (last fresh day ${lastBankDay}). Add rounds.`);
else notes.push(`Daily bank: ${PUZZLES.length} rounds, fresh through ${lastBankDay} (${daysLeft} days left).`);

// 1b. Start/Sit runway. The bank is one real NFL week per day from
// 2026-09-07 and wraps to week #1 when it runs out, so it needs the same
// warning. Regenerate with: python3 scripts/mine_rosters.py --days N (the
// generator is seeded, so a larger N keeps every existing day unchanged).
const lineupSrc = fs.readFileSync(path.join(root, "src/lineupBank.js"), "utf8");
const lineupDays = (lineupSrc.match(/^\{"id":"ss2-/gm) || []).length;
const SS_LAUNCH = "2026-09-07";
const ssLast = key(utc(SS_LAUNCH) + (lineupDays - 1) * dayMs);
const ssLeft = Math.round((utc(ssLast) - utc(today)) / dayMs);
if (structureOnly) { /* skipped */ }
else if (!lineupDays) problems.push("Could not count Start/Sit weeks in src/lineupBank.js.");
else if (ssLeft < 0) problems.push(`Start/Sit bank ran out on ${ssLast}; players are getting repeat weeks.`);
else if (ssLeft < minDays) problems.push(`Start/Sit bank has only ${ssLeft} fresh day(s) left (last ${ssLast}). Run scripts/mine_rosters.py with a larger --days.`);
else notes.push(`Start/Sit bank: ${lineupDays} weeks, fresh through ${ssLast} (${ssLeft} days left).`);

// 1c. Variety in the next week of dailies. Not a failure, a nudge for the
// weekly puzzle agent: rounds built entirely from stock templates (Super Bowl
// roster, draft class, jersey number, Hall of Fame class) read the same every
// day and lean on obscure old players.
const TEMPLATE = /SUPER BOWL .*-WINNING TEAM|FIRST ROUND OF THE \d{4}|^WORE NO\.|HALL OF FAME IN \d{4}/;
if (!structureOnly) {
  const todayIdx = Math.round((utc(today) - utc(LAUNCH)) / dayMs);
  const next = PUZZLES.slice(todayIdx, todayIdx + 7);
  const stock = next.filter(p => p.groups.filter(g => TEMPLATE.test(g.label)).length >= 3).map(p => `R${p.id}`);
  if (stock.length) notes.push(`Variety: ${stock.length} of the next ${next.length} rounds use 3-4 stock template categories (${stock.join(", ")}). New rounds should mix in other category types.`);
}

// 2. Featured puzzle live this week. The site flips at 6am ET Tuesday, and the
// action runs after that, so the plain date comparison is right here.
const active = FEATURED.find(f => today >= f.activeFrom && today < f.activeUntil);
if (structureOnly) { /* skipped */ } else if (!active) {
  const last = FEATURED[FEATURED.length - 1];
  problems.push(`No featured puzzle covers ${today}. The site is replaying ${last ? last.id : "nothing"} as the fallback.`);
} else notes.push(`Featured: ${active.id} "${active.themeTitle || active.title}" live until ${active.activeUntil}.`);

// 3. Stats email knows every featured puzzle.
const winIds = new Set(WINDOWS.map(w => w.id));
const missing = FEATURED.filter(f => !winIds.has(f.id)).map(f => f.id);
if (missing.length) problems.push(`api/daily-stats.js FEATURED_WINDOWS is missing: ${missing.join(", ")}.`);
for (const f of FEATURED) {
  const w = WINDOWS.find(x => x.id === f.id);
  if (w && (w.activeFrom !== f.activeFrom || w.activeUntil !== f.activeUntil)) problems.push(`FEATURED_WINDOWS dates for ${f.id} do not match App.js.`);
}

// 4. Structure of every round after the legacy R1-R29 block, and every featured.
const check = (p, tag) => {
  const flat = p.groups.flatMap(g => g.players);
  if (new Set(flat).size !== 16) problems.push(`${tag}: does not have 16 unique players.`);
  if (JSON.stringify([...flat].sort()) !== JSON.stringify([...(p.players || [])].sort())) problems.push(`${tag}: players[] does not match its groups.`);
  if (p.groups.map(g => g.difficulty).join() !== "1,2,3,4") problems.push(`${tag}: difficulties are not 1,2,3,4.`);
  if (p.groups.some(g => g.players.length !== 4)) problems.push(`${tag}: a group does not have 4 players.`);
};
PUZZLES.forEach((p, i) => { if (p.id !== i + 1) problems.push(`Round numbering gap at index ${i}.`); if (p.id > 29) check(p, `R${p.id}`); });
FEATURED.forEach(f => check(f, f.id));
for (let i = 29; i < PUZZLES.length; i++) {
  const rep = PUZZLES[i].players.filter(x => PUZZLES[i - 1].players.includes(x));
  if (rep.length) problems.push(`R${PUZZLES[i - 1].id} -> R${PUZZLES[i].id} repeat a player on consecutive days: ${rep.join(", ")}.`);
}

// 5. Handoff (off-season connections game). Puzzles are dated and live in
// public/handoff/; the handoff-puzzles workflow refills them weekly. Every
// par route must be real: consecutive teammates, at most one wild card
// (shared head coach or college), and its length must equal par.
try {
  const H = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/players.json"), "utf8"));
  const HP = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/puzzles.json"), "utf8"));
  const byId = new Map(H.players.map(p => [p.id, p]));
  const coaches = p => new Set(p.s.flatMap(s => H.coaches[s] || []));
  const link = (a, b) => {
    const sb = new Set(b.s);
    if (a.s.some(s => sb.has(s))) return "team";
    const cb = coaches(b);
    if ([...coaches(a)].some(c => cb.has(c))) return "wild";
    if (a.c.some(c => b.c.includes(c))) return "wild";
    return null;
  };
  let bad = 0;
  for (const [d, pz] of Object.entries(HP)) {
    const r = pz.route.map(id => byId.get(id));
    if (r.some(x => !x) || !byId.get(pz.a) || !byId.get(pz.b)) { problems.push(`Handoff ${d}: a player is missing from players.json.`); bad++; continue; }
    if (pz.route[0] !== pz.a || pz.route[pz.route.length - 1] !== pz.b) { problems.push(`Handoff ${d}: route does not run from a to b.`); bad++; }
    if (pz.route.length - 1 !== pz.par) { problems.push(`Handoff ${d}: route has ${pz.route.length - 1} links but par is ${pz.par}.`); bad++; }
    if (link(byId.get(pz.a), byId.get(pz.b))) { problems.push(`Handoff ${d}: the two ends are already linked.`); bad++; }
    const kinds = r.slice(1).map((p, i) => link(r[i], p));
    if (kinds.includes(null)) { problems.push(`Handoff ${d}: route has a broken link.`); bad++; }
    if (kinds.filter(k => k === "wild").length > 1) { problems.push(`Handoff ${d}: route needs more than one wild card.`); bad++; }
    for (const id of pz.alts || []) {
      const u = byId.get(id);
      const k = u && [link(byId.get(pz.a), u), link(u, byId.get(pz.b))];
      if (!u || k.includes(null) || k.every(x => x === "wild")) { problems.push(`Handoff ${d}: listed par player ${id} does not link the pair.`); bad++; }
    }
  }
  const days = Object.keys(HP).sort();
  const hLast = days[days.length - 1];
  const hLeft = hLast ? Math.round((utc(hLast) - utc(today)) / dayMs) : -1;
  if (structureOnly) { /* skipped */ }
  else if (!HP[today]) problems.push(`Handoff has no puzzle for ${today}; the game is replaying ${days.filter(k => k <= today).pop() || "nothing"}. Run the "Handoff puzzles" workflow.`);
  else if (hLeft < Math.max(minDays, 14)) problems.push(`Handoff has only ${hLeft} day(s) of puzzles left (last ${hLast}). Run the "Handoff puzzles" workflow.`);
  else notes.push(`Handoff: ${days.length} puzzles, ${H.players.length} players, through ${hLast} (${hLeft} days left)${bad ? "" : ", every par route checks out"}.`);
} catch (e) {
  problems.push(`Handoff data could not be read: ${String(e.message || e).slice(0, 200)}`);
}

const ok = problems.length === 0;
console.log(`## PlayDraft content health, ${today}\n`);
console.log(ok ? "All checks pass.\n" : "**Needs attention:**\n\n" + problems.map(p => `- ${p}`).join("\n") + "\n");
console.log(notes.map(n => `- ${n}`).join("\n"));
process.exit(ok ? 0 : 1);
