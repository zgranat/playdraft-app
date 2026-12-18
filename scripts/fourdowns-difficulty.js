// Four Downs difficulty rules: the daily-puzzle version of what PR #19 did for
// Handoff (par routes through players fans know, difficulty by weekday).
//
// Why: Dec 9-15, 2026, 13 people opened Four Downs, 2 finished and 0 solved.
// Rounds 136-167 had drifted into four stock categories every day (a 1970s
// Super Bowl roster, a 1980s-90s first-round draft class, a jersey number, a
// Hall of Fame class year), so most boards were built from players a casual
// fan has never heard of (Emerson Boozer, Benny Friedman, Joe DeLamielleure).
// People opened the board, saw no names they knew, and left.
//
// The rules, checked for every round from ENFORCE_FROM on:
//   1. Yellow (difficulty 1) is all modern names: every player's last NFL
//      season is 2000 or later. Green (difficulty 2): 1990 or later. The two
//      easy groups are the way into the board, like Handoff's par route.
//   2. Old-era players (last season before 1990, or not found in the nflverse
//      list) are capped by weekday, Monday easiest and the weekend hardest:
//      Mon 0, Tue 0, Wed 1, Thu 1, Fri 2, Sat 2, Sun 2. They may only sit in
//      blue or purple. HOUSEHOLD names (a short list of all-time stars and TV
//      faces every fan knows) don't count as old era and may sit in green, but
//      never in yellow.
//   3. Stock template categories (Super Bowl N-winning team, first round of
//      the YYYY draft, wore no. N, Hall of Fame class of YYYY): none Mon-Wed,
//      at most one Thu-Sun.
//
// Era data: scripts/data/nfl-last-season.json (nflverse players.csv, rebuilt
// by scripts/refresh_nfl_eras.py). ALIASES covers modern players whose puzzle
// name differs from nflverse's. A name that is not found counts as old era: if
// the checker flags a modern star, add him to ALIASES with his last season.
//
// Usage: node scripts/fourdowns-difficulty.js [--from N] [--to N]
// prints one line per round. content-health.js runs check() on every round
// from ENFORCE_FROM and fails on any problem.
const fs = require("fs");
const path = require("path");

const ENFORCE_FROM = 170; // first round not yet played when the rules landed (Sat Dec 19, 2026)
const LAUNCH = Date.UTC(2026, 6, 3);
const OLD_MAX = [2, 0, 0, 1, 1, 2, 2];       // by weekday, Sun..Sat
const TEMPLATE_MAX = [1, 0, 0, 0, 1, 1, 1];  // by weekday, Sun..Sat
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TEMPLATE = /SUPER BOWL .*-WINNING TEAM|FIRST ROUND OF THE \d{4}|^WORE NO\.|HALL OF FAME IN \d{4}/;

// Puzzle spelling -> last NFL season, for modern players nflverse lists under
// another name (or not at all).
const ALIASES = {
  "MICHAEL VICK": 2015, "LEVEON BELL": 2021, "BEN WATSON": 2019, "PAT MCAFEE": 2016,
  "PACMAN JONES": 2018, "CAM HEYWARD": 2025,
};

// Older names every casual fan knows anyway. Keep this list short: it is for
// Jim Brown, not for the 1972 Dolphins' guards.
const HOUSEHOLD = new Set(["JIM BROWN", "JOE NAMATH", "TERRY BRADSHAW", "WALTER PAYTON", "CRIS COLLINSWORTH",
  "HOWIE LONG", "MIKE DITKA", "JOHNNY UNITAS", "VINCE LOMBARDI"]);

const norm = n => String(n).toUpperCase().replace(/\./g, "").replace(/[^A-Z' -]/g, "")
  .replace(/\b(JR|SR|II|III|IV|V)\b/g, "").replace(/\s+/g, " ").trim();

let LAST = null;
const lastSeason = name => {
  if (!LAST) {
    LAST = {};
    const data = JSON.parse(fs.readFileSync(path.join(__dirname, "data/nfl-last-season.json"), "utf8"));
    for (const [y, names] of Object.entries(data.years)) for (const n of names) LAST[n] = Number(y);
    for (const [n, y] of Object.entries(ALIASES)) LAST[norm(n)] = y;
  }
  return LAST[norm(name)] || null; // null = before 1990, or not found
};

const roundDate = id => new Date(LAUNCH + (id - 1) * 864e5);

// Problems with one round, as plain sentences. Empty = passes.
function check(p) {
  const wd = roundDate(p.id).getUTCDay();
  const tag = `R${p.id} (${DAY[wd]} ${roundDate(p.id).toISOString().slice(0, 10)})`;
  const out = [];
  const g = d => p.groups.find(x => x.difficulty === d) || { players: [] };
  const known = n => !!lastSeason(n) || HOUSEHOLD.has(norm(n));
  const y = g(1).players.filter(n => (lastSeason(n) || 0) < 2000);
  const gr = g(2).players.filter(n => !known(n));
  if (y.length) out.push(`${tag}: yellow must be players who played in 2000 or later (${y.join(", ")}).`);
  if (gr.length) out.push(`${tag}: green must be players who played in 1990 or later (${gr.join(", ")}).`);
  const old = p.players.filter(n => !known(n));
  if (old.length > OLD_MAX[wd]) out.push(`${tag}: ${old.length} old-era or unlisted players, ${DAY[wd]} allows ${OLD_MAX[wd]} (${old.join(", ")}).`);
  const stock = p.groups.filter(x => TEMPLATE.test(x.label)).length;
  if (stock > TEMPLATE_MAX[wd]) out.push(`${tag}: ${stock} stock template categories, ${DAY[wd]} allows ${TEMPLATE_MAX[wd]}.`);
  return out;
}

module.exports = { check, lastSeason, ENFORCE_FROM, OLD_MAX, TEMPLATE_MAX, TEMPLATE };

if (require.main === module) {
  const src = fs.readFileSync(path.join(__dirname, "../src/App.js"), "utf8");
  const a = src.indexOf("const PUZZLES");
  // eslint-disable-next-line no-eval
  const P = eval(src.slice(src.indexOf("[", a), src.indexOf("\n];", a) + 2));
  if (process.argv.includes("--practice-skip")) {
    // Archive rounds with 4+ old-era tiles: App.js PRACTICE_SKIP.
    console.log(P.filter(p => p.id < ENFORCE_FROM && p.players.filter(n => !lastSeason(n)).length >= 4).map(p => p.id).join(","));
    process.exit(0);
  }
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? Number(process.argv[i + 1]) : d; };
  const from = arg("--from", ENFORCE_FROM), to = arg("--to", P.length);
  let bad = 0;
  for (const p of P.filter(x => x.id >= from && x.id <= to)) {
    const probs = check(p);
    const old = p.players.filter(n => !lastSeason(n) && !HOUSEHOLD.has(norm(n))).length;
    const d = roundDate(p.id);
    if (probs.length) bad++;
    console.log(`R${p.id} ${DAY[d.getUTCDay()]} ${d.toISOString().slice(0, 10)} old-era ${old} ${probs.length ? "FAIL" : "ok"}`);
    probs.forEach(x => console.log("   " + x));
  }
  console.log(bad ? `${bad} round(s) break the rules` : "ALL ROUNDS PASS");
  process.exit(bad && from >= ENFORCE_FROM ? 1 : 0);
}
