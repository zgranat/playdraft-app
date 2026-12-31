/* Friend links for team Handoffs: playdraft.app/f/<their team>/<my team>-<plays>.
 *
 * SHARE on a team Handoff sends the same puzzle with your score on it. (Until
 * Dec 29, 2026 you could also send a friend their own team's; those links work.) /f/... serves that team's page (scripts/team-pages.mjs, with its
 * own link preview) and src/App.js opens #/handoff?g=<their team>&f=<score>.
 * The score is the number of plays, plus "r" for a board with a pick from four ("6r"), or "x"
 * for a turnover on downs.
 *
 * Two different team puzzles don't take the same number of plays, so scores are
 * compared by plays over each puzzle's perfect score, and the page says so.
 * Same team means the same puzzle, which is a straight comparison. */

const ORD = ["1st", "2nd", "3rd", "4th"];
export const bestOf = p => Math.max(1, p.par - 1);
const over = n => (n === 0 ? "a perfect score" : `${n} over perfect`);
const count = (n, drive) => (drive ? `${n} play${n === 1 ? "" : "s"}` : `${ORD[n - 1]} down`);
const inOn = (n, drive) => `${drive ? "in" : "on"} ${count(n, drive)}`;

// Every team puzzle in bonus.json, A to Z.
export const teamList = b => Object.entries(b).filter(([, p]) => p.team && p.from)
  .map(([id, p]) => ({ id, team: p.team, from: p.from, to: p.to, drive: !!p.pool, best: bestOf(p) }))
  .sort((x, y) => x.team.localeCompare(y.team));

// The sender's side of a friend link, or null when it isn't a real score.
export function parseFriend(code, teams) {
  const m = String(code || "").match(/^([a-z]+)-(?:(\d{1,2})(r?)|x)$/);
  const t = m && teams.find(x => x.id === m[1]);
  if (!t) return null;
  if (!m[2]) return { ...t, lost: true };
  const plays = Number(m[2]);
  if (plays < t.best || (!t.drive && plays > 4)) return null;
  return { ...t, plays, over: plays - t.best, rookie: !!m[3] };
}

export const friendCode = ({ id, won, plays, rookie }) => `${id}-${won ? `${plays}${rookie ? "r" : ""}` : "x"}`;

// Above the board: what the friend did, and what wins here. Two short
// sentences, so it reads at a glance.
export function friendIntro(f, me) {
  const same = f.id === me.id;
  const where = same ? "" : ` on the ${f.team} puzzle`;
  const r = f.rookie ? ", picking from four" : "";
  if (f.lost) return { did: `They didn't score${where}.`, goal: "Any touchdown wins." };
  const did = same ? `They scored ${inOn(f.plays, f.drive)}${f.over ? "" : ", a perfect score"}${r}.`
    : f.over ? `They finished ${f.over} over perfect${where}${r}.` : `They were perfect${where}${r}.`;
  const tie = me.best + f.over;
  const goal = !me.drive && tie > 4 ? "Any touchdown wins."
    : f.over === 0 ? `Score ${inOn(tie, me.drive)} to tie.`
    : me.drive ? `Win in ${tie - 1} plays, tie in ${tie}.` : `Win on ${ORD[tie - 2]} down, tie on ${ORD[tie - 1]}.`;
  return { did, goal };
}

// On the result: who won. mine = { won, plays, rookie }.
export function friendResult(f, me, mine) {
  const a = mine.won ? mine.plays - me.best : Infinity, b = f.lost ? Infinity : f.over;
  const title = a === b ? (mine.won ? "Tie game" : "Nobody scored") : a < b ? "You beat your friend" : "Your friend wins";
  const say = (won, o, rookie) => (won ? `${o === 0 ? "perfect" : over(o)}${rookie ? " (picked from four)" : ""}` : "no score");
  const line = `You: ${say(mine.won, a, mine.rookie)}. Them: ${say(!f.lost, b, f.rookie)}.`;
  return { title, line, note: f.id === me.id || !mine.won || f.lost ? "" : "Different puzzles, so it goes by plays over perfect." };
}

// The link SHARE sends from a team board: the same puzzle, with my score on it.
export const friendLink = (me, mine) => `https://playdraft.app/f/${me.id}/${friendCode({ id: me.id, ...mine })}`;
