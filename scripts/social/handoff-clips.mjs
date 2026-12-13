// "Can you connect them?" challenge clips for Handoff: a real phone screen
// recording of the live game with plain caption text on top, the way people
// post their own clips. No voiceover, no motion-graphics template.
//
// What the clip shows (about 12s, 1080x1920, H.264 + silent AAC, faststart):
//   1. Today's board: start player, end player, par.        caption: the challenge
//   2. Someone types a guess from the END player's team and fumbles (red toast,
//      shake). It never shows a correct link, so nothing is spoiled.
//   3. They start typing another name, stop, and delete it.  caption: tag/send a friend
//
//   node scripts/social/handoff-clips.mjs --date 2026-12-14 [--site URL] [--out file.mp4]
//   node scripts/social/handoff-clips.mjs --days 10          next 10 days missing a clip
//
// --site defaults to https://www.playdraft.app; /api/* calls are blocked so
// recordings never count as plays. The page clock is set to the puzzle's date.
// Writes public/handoff/reels/<date>.mp4 (the file api/threads-post.js posts).
// Needs ffmpeg on PATH.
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
const SITE = arg("--site", "https://www.playdraft.app").replace(/\/$/, "");
const puzzles = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/puzzles.json"), "utf8"));
const data = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/players.json"), "utf8"));
const byId = new Map(data.players.map(p => [p.id, p]));
const keys = Object.keys(puzzles).sort();
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());

// Same rule as makeLinker in src/Handoff.js: any teammate season, shared coach or college.
const coachesOf = p => new Set(p.s.flatMap(s => data.coaches[s] || []));
const linked = (a, b) => {
  const sb = new Set(b.s);
  if (a.s.some(s => sb.has(s))) return true;
  const cb = coachesOf(b);
  if ([...coachesOf(a)].some(c => cb.has(c))) return true;
  return a.c.some(c => b.c.includes(c));
};
const teams = p => new Set(p.s.map(s => s.slice(0, -2)));

// A believable wrong guess: a well-known player from one of B's teams who has
// no link at all to A (so it is a real fumble in the game).
function fumbleFor(A, B, route) {
  const bt = teams(B);
  const pool = data.players
    .filter(p => p.f && p.id !== A.id && p.id !== B.id && !route.includes(p.id) && [...teams(p)].some(t => bt.has(t)))
    .filter(p => !linked(A, p))
    .sort((x, y) => x.r - y.r);
  return pool[0];
}
// A name to start typing and then delete: another famous player, not a link to A.
function teaseFor(A, B, route, skip) {
  return data.players
    .filter(p => p.f && ![A.id, B.id, skip.id, ...route].includes(p.id) && !linked(A, p))
    .sort((x, y) => x.r - y.r)[3];
}

// Seeded so a day's clip is the same every time it is rendered.
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const pause = (pg, a, b) => pg.waitForTimeout(Math.round(a + rnd() * (b - a)));

// Captions: rotate by day so the feed doesn't repeat itself.
const HOOKS = [
  (A, B, par) => [`${A.n} to ${B.n}`, `in ${par} links. go`],
  (A, B, par) => [`connect ${A.n}`, `to ${B.n} 👀`, `par is ${par}`],
  (A, B, par) => [`today's handoff:`, `${A.n} → ${B.n}`, `${par} links. can you?`],
  (A, B, par) => [`if you can connect these two`, `you actually watch football`],
];
const ENDS = [
  [`your chain in the comments 👇`, `send this to your group chat`],
  [`tag the friend who says`, `they know ball 🏈`],
  [`who's the link? 👇`, `answer in the comments`],
];
const MID = [`nope 💀`, `incomplete 💀`, `not him 😭`];

const captionHtml = (lines, top, cta) => `<!doctype html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0}html,body{background:transparent}
body{--top:${top}px;width:1080px;height:1920px;position:relative;font-family:'Inter','Helvetica Neue',Arial,sans-serif}
.c{position:absolute;left:0;right:0;top:var(--top);display:flex;flex-direction:column;align-items:center;gap:0}
.cta{background:#16A34A;color:#fff;font-weight:800;font-size:66px;line-height:1.1;padding:14px 34px;border-radius:18px;text-align:center}
.cta small{display:block;font-weight:700;font-size:40px;opacity:.95;margin-top:4px}
.l{background:#fff;color:#000;font-weight:700;font-size:54px;line-height:1.18;padding:6px 22px;border-radius:14px;margin-top:-6px;max-width:960px;text-align:center}
</style></head><body><div class="c">${cta ? `<div class="cta">▶ PLAY FREE TODAY<small>playdraft.app · link in bio</small></div>` : ""}${lines.map(l => `<div class="l">${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</div>`).join("")}</div></body></html>`;

async function record(browser, key) {
  const pz = puzzles[key];
  const A = byId.get(pz.a), B = byId.get(pz.b);
  const fum = fumbleFor(A, B, pz.route || []);
  const tease = teaseFor(A, B, pz.route || [], fum || A);
  if (!fum || !tease) throw new Error(`${key}: no fumble/tease candidate`);
  seed = Number(key.replace(/-/g, "")) % 2147483646 + 1;
  const n = keys.indexOf(key);
  const hook = HOOKS[n % HOOKS.length](A, B, pz.par);
  const mid = MID[n % MID.length];
  const end = ENDS[n % ENDS.length];

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clip-"));
  const ctx = await browser.newContext({
    viewport: { width: 414, height: 736 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  });
  await ctx.addInitScript(() => {
    localStorage.setItem("pd_handoff_v1", JSON.stringify({ seen: true }));
    localStorage.setItem("pd_a2hs_v1", JSON.stringify({ dismissed: true }));
  });
  await ctx.route(/\/api\//, r => r.fulfill({ status: 204, body: "" }));
  // Serve this checkout's puzzle files, so days not deployed yet still render.
  for (const f of ["puzzles.json", "players.json"]) {
    await ctx.route(new RegExp(`/handoff/${f.replace(".", "\\.")}`), r =>
      r.fulfill({ status: 200, contentType: "application/json", body: fs.readFileSync(path.join(root, "public/handoff", f)) }));
  }
  const pg = await ctx.newPage();
  // Record with a CDP screencast: full device-pixel frames, each stamped with
  // its capture time (Playwright's recordVideo is low-res and ignores DPR).
  const frames = [];
  const cdp = await ctx.newCDPSession(pg);
  cdp.on("Page.screencastFrame", async f => {
    const file = path.join(tmp, `s${String(frames.length).padStart(5, "0")}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, "base64"));
    frames.push({ file, t: f.metadata.timestamp });
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 828, maxHeight: 1472, everyNthFrame: 1 });
  const t0 = Date.now();
  const wall0 = Date.now() / 1000;
  await pg.clock.setSystemTime(new Date(`${key}T17:00:00Z`));
  await pg.goto(`${SITE}/#/handoff`, { waitUntil: "networkidle" });
  await pg.getByText(A.n.toUpperCase(), { exact: false }).first().waitFor();
  await pg.waitForTimeout(700);   // headshots settle
  const tStart = (Date.now() - t0) / 1000;
  const marks = {};

  await pause(pg, 1800, 2200);
  const input = pg.getByLabel("Name the next player");
  await input.tap();
  await pause(pg, 400, 700);
  // Type the wrong guess like a person: a few letters, a hesitation, a few more.
  const fname = fum.n.split(" ")[0], lname = fum.n.split(" ").slice(1).join(" ");
  for (const ch of `${fname} ${lname.slice(0, 3)}`) { await pg.keyboard.type(ch); await pause(pg, 70, 170); }
  await pause(pg, 500, 800);
  await pg.getByRole("option", { name: new RegExp(fum.n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first().tap();
  marks.fumble = (Date.now() - t0) / 1000;
  await pg.getByText(/Incomplete\./).waitFor({ timeout: 3000 });
  await pause(pg, 1900, 2300);
  // Second try: start a name, think better of it, delete it.
  await input.tap();
  for (const ch of tease.n.slice(0, 5)) { await pg.keyboard.type(ch); await pause(pg, 90, 180); }
  await pause(pg, 900, 1200);
  for (let i = 0; i < 5; i++) { await pg.keyboard.press("Backspace"); await pause(pg, 50, 90); }
  marks.end = (Date.now() - t0) / 1000;
  await pg.waitForTimeout(3600);   // end captions + play button hold
  const tStop = (Date.now() - t0) / 1000;
  await cdp.send("Page.stopScreencast");
  await ctx.close();
  // Frames arrive only when the screen changes: turn them into a constant
  // 30fps sequence by holding each frame until the next one.
  const tStartWall = wall0 + Math.max(0, tStart - 0.15), tEndWall = wall0 + tStop;
  const seq = [];
  let fi = 0;
  for (let t = tStartWall, k = 0; t < tEndWall; t += 1 / 30, k++) {
    while (fi + 1 < frames.length && frames[fi + 1].t <= t) fi++;
    const dst = path.join(tmp, `f${String(k).padStart(5, "0")}.jpg`);
    fs.linkSync(frames[fi].file, dst);
    seq.push(dst);
  }

  // Caption overlays.
  const cap = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
  const pngs = [];
  // Hook sits up top (the suggestion list opens mid-screen while typing);
  // the later captions go lower, after the list has closed.
  // Last: the play button up top, where the hook was.
  for (const [i, [lines, top, cta]] of [[hook, 150], [[mid], 1390], [end, 1390], [[], 170, true]].entries()) {
    await cap.setContent(captionHtml(lines, top, cta));
    const f = path.join(tmp, `cap${i}.png`);
    await cap.screenshot({ path: f, omitBackground: true });
    pngs.push(f);
  }
  await cap.close();

  const s = Math.max(0, tStart - 0.15);
  const rel = t => (t - s).toFixed(2);
  const dur = (seq.length / 30).toFixed(2);
  const fumbleAt = Number(rel(marks.fumble)) + 0.25;
  const endAt = Number(rel(marks.end)) - 0.2;
  const out = arg("--out") || path.join(outDir, `${key}.mp4`);
  const filter = [
    `[0:v]scale=1080:1920:flags=lanczos,setsar=1[v0]`,
    `[v0][1:v]overlay=0:0:enable='lt(t,${(fumbleAt - 0.1).toFixed(2)})'[v1]`,
    `[v1][2:v]overlay=0:0:enable='between(t,${fumbleAt.toFixed(2)},${(fumbleAt + 1.6).toFixed(2)})'[v2]`,
    `[v2][3:v]overlay=0:0:enable='gte(t,${endAt.toFixed(2)})'[v3]`,
    `[v3][4:v]overlay=0:0:enable='gte(t,${(endAt + 0.9).toFixed(2)})'[v]`,
  ].join(";");
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "30", "-i", path.join(tmp, "f%05d.jpg"),
    "-i", pngs[0], "-i", pngs[1], "-i", pngs[2], "-i", pngs[3],
    "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
    "-filter_complex", filter, "-map", "[v]", "-map", "5:a", "-shortest",
    "-r", "30", "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-crf", "21", "-g", "30",
    "-c:a", "aac", "-b:a", "64k", "-movflags", "+faststart", out]);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`handoff-clips: ${key} ${A.n} -> ${B.n} (fumble ${fum.n}) ${dur}s ${Math.round(fs.statSync(out).size / 1024)} KB`);
}

let todo;
if (arg("--date")) todo = [arg("--date")];
else todo = keys.filter(k => k >= today).slice(0, Number(arg("--days", "10")));
todo = todo.filter(k => puzzles[k] && (force || arg("--out") || !fs.existsSync(path.join(outDir, `${k}.mp4`))));
for (const f of fs.readdirSync(outDir)) {
  if (/^\d{4}-\d{2}-\d{2}\.mp4$/.test(f) && f.slice(0, 10) < today) fs.unlinkSync(path.join(outDir, f));
}
if (!todo.length) { console.log("handoff-clips: nothing to render"); process.exit(0); }
const browser = await chromium.launch();
for (const k of todo) {
  try { await record(browser, k); } catch (e) { console.warn(`handoff-clips: ${k} failed: ${e.message}`); }
}
await browser.close();
