// Renders a short 9:16 "can you connect them?" video per Handoff puzzle:
// public/handoff/reels/<date>.mp4 (720x1280, 30fps, ~8s, H.264 + silent AAC,
// moov atom first), the format Instagram Reels and Threads video both accept.
//
//   node scripts/social/handoff-reels.mjs            next 10 days missing a reel
//   node scripts/social/handoff-reels.mjs --days 3
//   node scripts/social/handoff-reels.mjs --date 2026-12-12 [--force]
//
// Frames are rendered deterministically: the page's CSS animations are paused
// and stepped with the Web Animations API, one screenshot per frame, then
// ffmpeg encodes them. Reels for days already past are deleted so the repo
// only holds the next ~10 days (each file is a few hundred KB).
//
// api/threads-post.js posts today's reel as an Instagram Reel every day and as
// the Threads video on Handoff teaser days. Needs ffmpeg on PATH.
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const outDir = path.join(root, "public/handoff/reels");
fs.mkdirSync(outDir, { recursive: true });

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
const force = process.argv.includes("--force");
const puzzles = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/puzzles.json"), "utf8"));
const data = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/players.json"), "utf8"));
const byId = new Map(data.players.map(p => [p.id, p]));
const keys = Object.keys(puzzles).sort();
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

// Same colors as src/startSitUi.js CLUB.
const CLUB = {
  ARI: "#97233F", ATL: "#A71930", BAL: "#241773", BUF: "#00338D", CAR: "#0085CA", CHI: "#C83803",
  CIN: "#FB4F14", CLE: "#FF3C00", DAL: "#7F9695", DEN: "#FB4F14", DET: "#0076B6", GB: "#203731",
  HOU: "#A71930", IND: "#0058A3", JAX: "#9F792C", KC: "#E31837", LA: "#866D4B", LAC: "#0080C6",
  LAR: "#866D4B", LV: "#5f6266", MIA: "#008E97", MIN: "#4F2683", NE: "#002244", NO: "#9F8958",
  NYG: "#0B2265", NYJ: "#12674A", OAK: "#5f6266", PHI: "#004C54", PIT: "#101820", SD: "#0080C6",
  SEA: "#002244", SF: "#AA0000", STL: "#866D4B", TB: "#D50A0A", TEN: "#4B92DB", WAS: "#5A1414",
};
const teamsOf = p => {
  const out = [];
  const stints = [...p.s].sort((a, b) => Number(a.slice(-2)) - Number(b.slice(-2)));
  for (const s of stints) { const t = s.slice(0, -2); if (out[out.length - 1] !== t) out.push(t); }
  return out;
};
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const font = f => `data:font/woff2;base64,${fs.readFileSync(path.join(here, "fonts", f)).toString("base64")}`;

const W = 720, H = 1280, FPS = 30, SECS = 8;

const player = (p, cls) => {
  const teams = teamsOf(p);
  const main = teams[teams.length - 1];
  const chips = teams.slice(-4).map(t => `<span class="chip" style="background:${CLUB[t] || "#374151"}">${t}</span>`).join("");
  return `<div class="pl ${cls}"><div class="face" style="background:${CLUB[main] || "#374151"}">${esc(p.p)}</div>
<div><div class="name">${esc(p.n)}</div><div class="chips">${chips}</div></div></div>`;
};

const page = (n, A, B, par) => {
  const dots = Math.max(1, par - 1);
  let chain = "";
  for (let i = 0; i < dots; i++) {
    const d = 2.0 + i * 0.5;
    chain += `<div class="stick" style="animation-delay:${d}s"></div><div class="dot" style="animation-delay:${d + 0.25}s">?</div>`;
  }
  chain += `<div class="stick" style="animation-delay:${2.0 + dots * 0.5}s"></div>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:BC;src:url(${font("barlow-condensed-latin-800-normal.woff2")});font-weight:800}
@font-face{font-family:BC;src:url(${font("barlow-condensed-latin-700-normal.woff2")});font-weight:700}
@font-face{font-family:B;src:url(${font("barlow-latin-600-normal.woff2")});font-weight:600}
*{margin:0;padding:0;box-sizing:border-box}
body{width:${W}px;height:${H}px;background:#0B1730;color:#fff;font-family:B,sans-serif;position:relative;overflow:hidden}
.turf{position:absolute;inset:0;background:repeating-linear-gradient(0deg,rgba(255,255,255,.035) 0 2px,transparent 2px 80px);animation:scroll 8s linear both}
@keyframes scroll{from{background-position:0 0}to{background-position:0 160px}}
.bar{position:absolute;left:0;right:0;top:0;height:10px;background:#16A34A}
.wrap{position:absolute;inset:110px 52px 260px}
.kick{font-family:BC;font-weight:700;font-size:28px;letter-spacing:.16em;color:#4ADE80;animation:fade .5s ease-out both}
.title{font-family:BC;font-weight:800;font-size:96px;line-height:.9;margin-top:8px;animation:rise .6s .15s ease-out both}
.mid{margin-top:60px}
.pl{display:flex;align-items:center;gap:24px}
.pa{animation:fromL .6s .6s cubic-bezier(.2,.9,.3,1.2) both}
.pb{animation:fromR .6s 1.2s cubic-bezier(.2,.9,.3,1.2) both}
.face{flex:none;width:112px;height:112px;border-radius:56px;display:flex;align-items:center;justify-content:center;font-family:BC;font-weight:800;font-size:42px;box-shadow:0 0 0 5px rgba(255,255,255,.12)}
.name{font-family:BC;font-weight:800;font-size:60px;line-height:.95}
.chips{margin-top:10px;display:flex;gap:8px;flex-wrap:wrap}
.chip{font-family:BC;font-weight:700;font-size:24px;padding:3px 10px;border-radius:5px;box-shadow:inset 0 0 0 2px rgba(255,255,255,.2)}
.chain{margin:16px 0 16px 41px;display:flex;flex-direction:column;align-items:flex-start;gap:10px}
.stick{width:6px;height:30px;background:rgba(74,222,128,.6);margin-left:14px;transform-origin:top;animation:grow .3s ease-out both}
.dot{width:52px;height:52px;margin-left:-9px;border-radius:26px;border:5px dashed #4ADE80;display:flex;align-items:center;justify-content:center;font-family:BC;font-weight:800;font-size:32px;color:#4ADE80;animation:pop .35s cubic-bezier(.2,.9,.3,1.5) both}
.par{position:absolute;right:0;top:250px;font-family:BC;font-weight:800;font-size:120px;color:#FACC15;transform:rotate(-8deg);text-shadow:0 6px 0 rgba(0,0,0,.35);animation:stamp .4s ${2.4 + dots * 0.5}s cubic-bezier(.2,.9,.3,1.4) both}
.par small{display:block;font-size:36px;letter-spacing:.12em;text-align:center;color:#FDE68A}
.cta{margin-top:70px;border-left:8px solid #16A34A;padding:4px 0 4px 22px;animation:rise .5s ${3.4 + dots * 0.5}s ease-out both}
.cta b{display:block;font-family:BC;font-weight:800;font-size:50px;line-height:1.05}
.cta span{display:block;font-size:28px;color:#A9B8D6;margin-top:8px}
.go{display:inline-block;margin-top:16px;font-family:BC;font-weight:800;font-style:italic;font-size:36px;background:#16A34A;padding:8px 24px;clip-path:polygon(12px 0,100% 0,calc(100% - 12px) 100%,0 100%);animation:pulse 1s ${4.2 + dots * 0.5}s ease-in-out 4 both}
@keyframes fade{from{opacity:0}to{opacity:1}}
@keyframes rise{from{opacity:0;transform:translateY(40px)}to{opacity:1;transform:none}}
@keyframes fromL{from{opacity:0;transform:translateX(-120%)}to{opacity:1;transform:none}}
@keyframes fromR{from{opacity:0;transform:translateX(120%)}to{opacity:1;transform:none}}
@keyframes grow{from{transform:scaleY(0)}to{transform:scaleY(1)}}
@keyframes pop{from{opacity:0;transform:scale(.2)}to{opacity:1;transform:scale(1)}}
@keyframes stamp{from{opacity:0;transform:rotate(-8deg) scale(2.4)}to{opacity:1;transform:rotate(-8deg) scale(1)}}
@keyframes pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.07)}}
</style></head><body><div class="turf"></div><div class="bar"></div><div class="wrap">
<div class="kick">HANDOFF #${n} · DAILY NFL PUZZLE</div>
<div class="title">Can you connect them?</div>
<div class="mid">${player(A, "pa")}<div class="chain">${chain}</div>${player(B, "pb")}</div>
<div class="par"><small>PAR</small>${par}</div>
<div class="cta"><b>Teammate to teammate.</b><span>One wild card: a shared coach or college.</span><span>Your chain in the comments 👇</span><div class="go">PLAY FREE · PLAYDRAFT.APP</div></div>
</div></body></html>`;
};

// Which dates: an explicit --date, else today and the next N-1 days.
let todo;
if (arg("--date")) todo = [arg("--date")];
else {
  const days = Number(arg("--days", "10"));
  todo = keys.filter(k => k >= today).slice(0, days);
}
todo = todo.filter(k => puzzles[k] && (force || !fs.existsSync(path.join(outDir, `${k}.mp4`))));

// Drop reels for days already past.
for (const f of fs.readdirSync(outDir)) {
  if (/^\d{4}-\d{2}-\d{2}\.mp4$/.test(f) && f.slice(0, 10) < today) fs.unlinkSync(path.join(outDir, f));
}
if (!todo.length) { console.log("handoff-reels: nothing to render"); process.exit(0); }

const browser = await chromium.launch();
const pg = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
let made = 0;
for (const k of todo) {
  const pz = puzzles[k];
  const A = byId.get(pz.a), B = byId.get(pz.b);
  if (!A || !B) { console.warn(`skip ${k}: player missing`); continue; }
  await pg.setContent(page(keys.indexOf(k) + 1, A, B, pz.par));
  await pg.evaluate(() => document.fonts.ready);
  await pg.evaluate(() => document.getAnimations().forEach(a => a.pause()));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reel-"));
  for (let f = 0; f < FPS * SECS; f++) {
    const ms = (f * 1000) / FPS;
    await pg.evaluate(t => document.getAnimations().forEach(a => { a.currentTime = t; }), ms);
    await pg.screenshot({ path: path.join(tmp, `f${String(f).padStart(4, "0")}.jpg`), type: "jpeg", quality: 92 });
  }
  const out = path.join(outDir, `${k}.mp4`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(FPS), "-i", path.join(tmp, "f%04d.jpg"),
    "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
    "-shortest", "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-crf", "23", "-g", String(FPS),
    "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", out]);
  fs.rmSync(tmp, { recursive: true, force: true });
  made++;
  console.log(`handoff-reels: ${k} (${Math.round(fs.statSync(out).size / 1024)} KB)`);
}
await browser.close();
console.log(`handoff-reels: rendered ${made} reel(s) into public/handoff/reels`);
