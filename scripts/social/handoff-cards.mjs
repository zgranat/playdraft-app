// Renders one social card per Handoff puzzle: public/handoff/cards/<date>.jpg
// (1080x1350 JPEG, the size Instagram and Threads both show whole).
//
//   node scripts/social/handoff-cards.mjs          only dates missing a card
//   node scripts/social/handoff-cards.mjs --all    re-render every date
//
// The card shows the two players, their teams and par, never the route.
// api/threads-post.js posts these on Handoff days, so run this after every
// Handoff refill (scripts/mine_handoff.py) and commit the new cards. A date
// without a card still gets a text post on Threads; only Instagram skips it.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const outDir = path.join(root, "public/handoff/cards");
fs.mkdirSync(outDir, { recursive: true });

const puzzles = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/puzzles.json"), "utf8"));
const data = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/players.json"), "utf8"));
const byId = new Map(data.players.map(p => [p.id, p]));
const keys = Object.keys(puzzles).sort();

// Same colors as src/startSitUi.js CLUB.
const CLUB = {
  ARI: "#97233F", ATL: "#A71930", BAL: "#241773", BUF: "#00338D", CAR: "#0085CA", CHI: "#C83803",
  CIN: "#FB4F14", CLE: "#FF3C00", DAL: "#7F9695", DEN: "#FB4F14", DET: "#0076B6", GB: "#203731",
  HOU: "#A71930", IND: "#0058A3", JAX: "#9F792C", KC: "#E31837", LA: "#866D4B", LAC: "#0080C6",
  LAR: "#866D4B", LV: "#5f6266", MIA: "#008E97", MIN: "#4F2683", NE: "#002244", NO: "#9F8958",
  NYG: "#0B2265", NYJ: "#12674A", OAK: "#5f6266", PHI: "#004C54", PIT: "#101820", SD: "#0080C6",
  SEA: "#002244", SF: "#AA0000", STL: "#866D4B", TB: "#D50A0A", TEN: "#4B92DB", WAS: "#5A1414",
};

// Teams in the order played, e.g. ["NE", "TB"].
export const teamsOf = p => {
  const out = [];
  const stints = [...p.s].sort((a, b) => Number(a.slice(-2)) - Number(b.slice(-2)));
  for (const s of stints) { const t = s.slice(0, -2); if (out[out.length - 1] !== t) out.push(t); }
  return out;
};
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const font = f => `data:font/woff2;base64,${fs.readFileSync(path.join(here, "fonts", f)).toString("base64")}`;

const playerBlock = (p) => {
  const teams = teamsOf(p);
  const main = teams[teams.length - 1];
  const chips = teams.slice(-5).map(t => `<span class="chip" style="background:${CLUB[t] || "#374151"}">${t}</span>`).join("");
  return `<div class="pl"><div class="face" style="background:${CLUB[main] || "#374151"}">${esc(p.p)}</div>
<div><div class="name">${esc(p.n)}</div><div class="chips">${chips}</div></div></div>`;
};

const card = (n, A, B, par, wild, jm) => `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:BC;src:url(${font("barlow-condensed-latin-800-normal.woff2")});font-weight:800}
@font-face{font-family:BC;src:url(${font("barlow-condensed-latin-700-normal.woff2")});font-weight:700}
@font-face{font-family:B;src:url(${font("barlow-latin-600-normal.woff2")});font-weight:600}
*{margin:0;padding:0;box-sizing:border-box}
body{width:1080px;height:1350px;background:#0B1730;color:#fff;font-family:B,sans-serif;position:relative;overflow:hidden}
.turf{position:absolute;inset:0;background:repeating-linear-gradient(90deg,rgba(255,255,255,.035) 0 2px,transparent 2px 108px)}
.bar{position:absolute;left:0;right:0;top:0;height:14px;background:#16A34A}
.wrap{position:absolute;inset:90px 84px 80px}
.kick{font-family:BC;font-weight:700;font-size:36px;letter-spacing:.16em;color:#4ADE80}
.title{font-family:BC;font-weight:800;font-size:124px;line-height:.9;margin-top:10px}
.pl{display:flex;align-items:center;gap:36px}
.face{flex:none;width:150px;height:150px;border-radius:75px;display:flex;align-items:center;justify-content:center;font-family:BC;font-weight:800;font-size:56px;box-shadow:0 0 0 6px rgba(255,255,255,.12)}
.name{font-family:BC;font-weight:800;font-size:84px;line-height:.95}
.chips{margin-top:14px;display:flex;gap:10px;flex-wrap:wrap}
.chip{font-family:BC;font-weight:700;font-size:30px;padding:4px 14px;border-radius:6px;letter-spacing:.04em;box-shadow:inset 0 0 0 2px rgba(255,255,255,.2)}
.mid{position:absolute;left:0;right:0;top:300px;bottom:230px;display:flex;flex-direction:column;justify-content:center}
.chain{margin:22px 0 22px 57px;display:flex;flex-direction:column;align-items:flex-start;gap:14px}
.dot{width:60px;height:60px;margin-left:-12px;border-radius:30px;border:5px dashed #4ADE80;display:flex;align-items:center;justify-content:center;font-family:BC;font-weight:800;font-size:36px;color:#4ADE80}
.stick{width:6px;height:34px;background:rgba(74,222,128,.55);margin-left:16px}
.cta{position:absolute;left:0;right:0;bottom:0;border-left:10px solid #16A34A;padding:6px 0 6px 28px}
.cta b{display:block;font-family:BC;font-weight:800;font-size:58px;line-height:1.05}
.cta span{display:block;font-size:34px;color:#A9B8D6;margin-top:10px}
</style></head><body><div class="turf"></div><div class="bar"></div><div class="wrap">
<div class="kick">HANDOFF #${n} · ${jm ? "JOURNEYMAN SUNDAY" : "DAILY NFL PUZZLE"}</div>
<div class="title">${jm ? `${jm} teams. Find the link.` : "Connect them."}</div>
<div class="mid">${playerBlock(A)}
<div class="chain">${Array.from({ length: Math.max(1, par - 1) }, () => `<div class="stick"></div><div class="dot">?</div>`).join("")}<div class="stick"></div></div>
${playerBlock(B)}</div>
<div class="cta"><b>Teammate to teammate. Four downs to score.</b><span>One wild card: a shared coach or college.</span><span>Play free at playdraft.app</span></div>
</div></body></html>`;

const all = process.argv.includes("--all");
const todo = keys.filter(k => all || !fs.existsSync(path.join(outDir, `${k}.jpg`)));
if (!todo.length) { console.log("handoff-cards: nothing to render"); process.exit(0); }

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1 });
let made = 0;
for (const k of todo) {
  const pz = puzzles[k];
  const A = byId.get(pz.a), B = byId.get(pz.b);
  if (!A || !B) { console.warn(`skip ${k}: player missing`); continue; }
  await page.setContent(card(keys.indexOf(k) + 1, A, B, pz.par, pz.wild, pz.theme === "journeyman" ? pz.teams : 0));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(outDir, `${k}.jpg`), type: "jpeg", quality: 80 });
  made++;
}
await browser.close();
console.log(`handoff-cards: rendered ${made} card(s) into public/handoff/cards`);
