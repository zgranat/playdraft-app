// Daily "someone playing it on their phone" clips for all three games, for
// Instagram Reels, Threads and TikTok. Each one is a real screen recording of
// the live site, played the way a person plays it:
//   - a phone status bar, the iOS-style "show touches" dot on every tap
//   - an on-screen keyboard; names typed letter by letter (no staged typos:
//     Zack found typos and type-then-delete forced)
//   - pauses to think, one or two believable wrong guesses first
//   - plain casual captions (white boxes), no voiceover, no motion template
// It never shows an answer: anything correct (a right Handoff link, a solved
// Four Downs group, Start/Sit results) is blurred the way people cover
// spoilers, with a "no spoilers" caption. Every clip ends on "play free".
//
// One clip a day, for the game the 10am Threads teaser is about that day
// (same rotation as buildPost in api/threads-post.js):
//   Handoff    -> public/handoff/reels/<date>.mp4  (Threads teaser video + IG Reel)
//   Four Downs -> public/social/reels/<date>-fourdowns.mp4  (IG Reel + TikTok)
//   Start/Sit  -> public/social/reels/<date>-startsit.mp4   (IG Reel + TikTok)
// Handoff clips go to TikTok too (api/tiktok-post.js).
//
//   node scripts/social/play-clips.mjs --days 10            next 10 days missing a clip
//   node scripts/social/play-clips.mjs --date 2026-12-18 [--game fourdowns] [--out x.mp4] [--force]
//
// --site defaults to https://www.playdraft.app; /api/* calls are blocked so
// recordings never count as plays. The page clock is set to the clip's date.
// Needs ffmpeg on PATH and Playwright's Chromium.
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
const HO_DIR = path.join(root, "public/handoff/reels");
const SO_DIR = path.join(root, "public/social/reels");
const CA_DIR = path.join(root, "public/social/carousels");
for (const d of [HO_DIR, SO_DIR, CA_DIR]) fs.mkdirSync(d, { recursive: true });

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > -1 ? process.argv[i + 1] : d; };
const force = process.argv.includes("--force");
// Short clips (Dec 28 2026): Reels averaged 1-7s of watch time on 25-30s
// clips, so clips now open on a big question card and move faster (about
// 12-16s): pauses x0.6, no shuffles/stalls/extra think-alouds, one wrong
// guess. --long renders the old pacing.
const QUICK = !process.argv.includes("--long");
// Sound: "game" (the default, Zack's pick on Dec 28 2026: soft taps, key
// clicks, a chime on a hit and a thud on a miss, all made here, nothing
// licensed), "none" (silent track) or "game+beat" (the same plus a quiet drum loop
// made here). Set with --sound or PDX_SOUND.
const SOUND = (process.argv.includes("--sound") ? process.argv[process.argv.indexOf("--sound") + 1] : process.env.PDX_SOUND) || "game";
const SITE = arg("--site", "https://www.playdraft.app").replace(/\/$/, "");
const puzzles = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/puzzles.json"), "utf8"));
const data = JSON.parse(fs.readFileSync(path.join(root, "public/handoff/players.json"), "utf8"));
const byId = new Map(data.players.map(p => [p.id, p]));
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

// Same rotation as buildPost in api/threads-post.js (FD launch 2026-07-03).
export const gameFor = date => ["fourdowns", "startsit", "handoff"][((daysBetween("2026-07-03", date) % 3) + 3) % 3];
const outFor = (date, game) => game === "handoff" ? path.join(HO_DIR, `${date}.mp4`) : path.join(SO_DIR, `${date}-${game}.mp4`);

// Four Downs groups, read from the app source like scripts/build-seo.mjs.
const appSrc = fs.readFileSync(path.join(root, "src/App.js"), "utf8");
const arrayAfter = (src, marker) => {
  const start = src.indexOf(marker);
  const open = src.indexOf("[", start);
  let depth = 0, i = open, q = null;
  for (; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === "\\") { i++; continue; } if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") { q = c; continue; }
    if (c === "[") depth++;
    else if (c === "]" && --depth === 0) break;
  }
  return new Function(`return ${src.slice(open, i + 1)};`)();
};
const FD_PUZZLES = arrayAfter(appSrc, "const PUZZLES = [");

// ---------------------------------------------------------------- helpers
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const pick = a => a[Math.floor(rnd() * a.length)];
// People don't put an emoji on every caption. Each clip keeps emoji on at most
// one or two captions (chosen at random); the rest are stripped.
const EMOJI = /\s*(?:\p{Extended_Pictographic}|\uFE0F|\u200D)+/gu;
const plain = l => l.replace(EMOJI, "").trim();
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const KEY_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
// A believable fat-finger: a key next to the intended one.
const neighbor = ch => {
  const c = ch.toLowerCase();
  for (const row of KEY_ROWS) {
    const i = row.indexOf(c);
    if (i > -1) return row[i + (i === row.length - 1 ? -1 : i === 0 ? 1 : rnd() < .5 ? -1 : 1)];
  }
  return null;
};

// Injected into every page: the touch dots, the keyboard, and spoiler blur.
const PHONE_JS = () => {
  const ready = fn => document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", fn) : fn();
  ready(() => {
    const css = document.createElement("style");
    css.textContent = `
.pdx-pick{box-shadow:inset 0 0 0 4px #16A34A,0 0 0 3px rgba(22,163,74,.35)!important;background:#ECFDF3!important;transform:scale(1.025);transition:transform .15s ease}
.pdx-touch{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;pointer-events:none;z-index:2147483647;
  background:rgba(140,140,140,.55);border:2px solid rgba(255,255,255,.75);box-shadow:0 1px 6px rgba(0,0,0,.25);transition:opacity .28s ease,transform .28s ease}
.pdx-kb{position:fixed;left:0;right:0;bottom:0;height:262px;background:#D2D4DA;z-index:2147483646;padding:8px 3px 0;box-sizing:border-box;
  font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;transform:translateY(100%);transition:transform .25s ease;pointer-events:none}
.pdx-kb.on{transform:none}
.pdx-sug{display:flex;height:36px;margin:-8px -3px 6px;border-bottom:1px solid #c3c5cb;align-items:center;justify-content:space-around;color:#333;font-size:16px}
.pdx-sug span{flex:1;text-align:center;border-right:1px solid #c3c5cb}.pdx-sug span:last-child{border:none}
.pdx-row{display:flex;justify-content:center;gap:6px;margin-bottom:11px}
.pdx-k{width:33px;height:42px;border-radius:5px;background:#fff;box-shadow:0 1px 0 #8a8b8f;display:flex;align-items:center;justify-content:center;
  font-size:22px;color:#000;position:relative}
.pdx-k.w{width:44px;background:#ABAFB8;font-size:16px}.pdx-k.sp{width:190px;font-size:15px}.pdx-k.rt{width:88px;background:#ABAFB8;font-size:15px}
.pdx-k.dn{background:#ABAFB8}.pdx-k.w.dn{background:#fff}
.pdx-k .pop{position:absolute;bottom:34px;left:50%;transform:translateX(-50%);width:46px;height:56px;background:#fff;border-radius:8px;
  box-shadow:0 2px 6px rgba(0,0,0,.3);display:flex;align-items:center;justify-content:center;font-size:32px}
.pdx-blur{filter:blur(9px) grayscale(1)!important}`;
    document.head.appendChild(css);

    const dot = (x, y) => {
      const d = document.createElement("div");
      d.className = "pdx-touch";
      d.style.left = x + "px"; d.style.top = y + "px";
      document.body.appendChild(d);
      setTimeout(() => { d.style.opacity = "0"; d.style.transform = "scale(.7)"; }, 260);
      setTimeout(() => d.remove(), 650);
    };
    let lastDot = 0;
    addEventListener("touchstart", e => { lastDot = Date.now(); for (const t of e.changedTouches) dot(t.clientX, t.clientY); }, { capture: true, passive: true });
    addEventListener("pointerdown", e => { if (Date.now() - lastDot > 80 && e.pointerType !== "mouse") dot(e.clientX, e.clientY); }, { capture: true, passive: true });

    // Keyboard: shows while a text box has focus, lights up the key pressed.
    const kb = document.createElement("div");
    kb.className = "pdx-kb";
    const keys = {};
    const row = (chars, pre, post) => {
      const r = document.createElement("div"); r.className = "pdx-row";
      const add = (label, cls, id) => { const k = document.createElement("div"); k.className = "pdx-k " + (cls || ""); k.textContent = label; r.appendChild(k); keys[id || label] = k; };
      if (pre) add(pre[0], pre[1], pre[2]);
      for (const c of chars) add(c, "", c);
      if (post) add(post[0], post[1], post[2]);
      return r;
    };
    const sug = document.createElement("div"); sug.className = "pdx-sug";
    sug.innerHTML = "<span></span><span></span><span></span>";
    kb.appendChild(sug);
    kb.appendChild(row("qwertyuiop"));
    kb.appendChild(row("asdfghjkl"));
    kb.appendChild(row("zxcvbnm", ["⇧", "w", "shift"], ["⌫", "w", "Backspace"]));
    const last = document.createElement("div"); last.className = "pdx-row";
    for (const [l, c, id] of [["123", "w"], ["space", "sp", " "], ["return", "rt", "Enter"]]) { const k = document.createElement("div"); k.className = "pdx-k " + c; k.textContent = l; last.appendChild(k); keys[id || l] = k; }
    kb.appendChild(last);
    document.body.appendChild(kb);
    for (const k of Object.values(keys)) if (k.textContent.length === 1 && /[a-z]/.test(k.textContent)) k.style.textTransform = "lowercase";
    const isText = el => el && el.tagName === "INPUT" && /^(text|search|)$/.test(el.type || "");
    let pad = null;
    addEventListener("focusin", e => {
      if (!isText(e.target)) return;
      kb.classList.add("on");
      if (!pad) { pad = document.createElement("div"); pad.style.height = "320px"; document.body.appendChild(pad); }
      // Like iOS: scroll only as far as needed for the box and the first few
      // suggestions to clear the keyboard, so the rest of the puzzle (the
      // start player above the box) stays on screen.
      const r = e.target.getBoundingClientRect();
      const need = r.bottom + 130 - (innerHeight - 262);
      if (need > 0) setTimeout(() => window.scrollBy({ top: Math.min(need, r.top - 100), behavior: "smooth" }), 60);
    });
    addEventListener("focusout", e => { if (isText(e.target)) kb.classList.remove("on"); });
    addEventListener("keydown", e => {
      const id = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const k = keys[id];
      if (!k) return;
      k.classList.add("dn");
      let pop = null;
      if (/^[a-z]$/.test(id) && !window.__pdx.input) { pop = document.createElement("div"); pop.className = "pop"; pop.textContent = id; k.appendChild(pop); }
      setTimeout(() => { k.classList.remove("dn"); pop && pop.remove(); }, 110);
    }, true);
    // Word suggestions bar: the word being typed, like the real one.
    addEventListener("input", e => {
      if (!isText(e.target)) return;
      const w = window.__pdx && window.__pdx.input ? "" : (e.target.value.split(" ").pop() || "");
      const s = sug.children;
      s[0].textContent = w ? `"${w}"` : ""; s[1].textContent = ""; s[2].textContent = "";
    }, true);

    // Spoiler blur. window.__pdx.rules: [{text, up}] blurs the element whose
    // own text matches (string = exact, case-insensitive; or /regex/), or an
    // ancestor `up` levels above it. __pdx.input blurs the text box + list.
    window.__pdx = window.__pdx || { rules: [], input: false };
    const own = el => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim();
    const tick = () => {
      const { rules, input } = window.__pdx;
      if (rules.length) {
        for (const el of document.body.querySelectorAll("div,span,b,button,p,h1,h2,h3")) {
          if (el.closest(".pdx-kb")) continue;
          const t = own(el) || (el.tagName === "BUTTON" ? el.textContent.trim() : "");
          if (!t) continue;
          for (const r of rules) {
            const hit = r.re ? new RegExp(r.re, "i").test(t) : t.toUpperCase() === String(r.text).toUpperCase();
            if (!hit) continue;
            let x = el; for (let i = 0; i < (r.up || 0) && x.parentElement; i++) x = x.parentElement;
            x.classList.add("pdx-blur");
          }
        }
      }
      // The keyboard too: its key pops and word bar would spell the answer.
      for (const el of document.querySelectorAll('input[type="text"],input:not([type]),[role="listbox"],.pdx-kb')) el.classList.toggle("pdx-blur", !!input);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
};

const captionHtml = (lines, top, cta, big) => `<!doctype html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0}html,body{background:transparent}
body{width:1080px;height:1920px;position:relative;font-family:'Inter','Helvetica Neue',Arial,sans-serif}
.c{position:absolute;left:0;right:0;top:${top}px;display:flex;flex-direction:column;align-items:center}
.cta{background:#16A34A;color:#fff;font-weight:800;font-size:66px;line-height:1.1;padding:14px 34px;border-radius:18px;text-align:center}
.cta small{display:block;font-weight:700;font-size:40px;opacity:.95;margin-top:4px}
.l{background:#fff;color:#000;font-weight:700;font-size:54px;line-height:1.18;padding:6px 22px;border-radius:14px;margin-top:-6px;max-width:960px;text-align:center}
.big .l{font-size:84px;font-weight:800;padding:10px 30px;border-radius:20px;max-width:1000px}
</style></head><body${big ? ' class="big"' : ""}><div class="c">${cta ? `<div class="cta">▶ PLAY FREE TODAY<small>${cta === true ? "DM us PLAY for the link" : cta}</small></div>` : ""}${lines.map(l => `<div class="l">${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</div>`).join("")}</div></body></html>`;

// Phone status bar drawn over the top of the frame (1080 wide, 66 tall).
const statusHtml = (clock, bg) => `<!doctype html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0}body{width:1080px;height:66px;background:${bg};color:#fff;font-family:-apple-system,'Helvetica Neue',Arial,sans-serif;
display:flex;align-items:center;justify-content:space-between;padding:0 54px 0 70px;box-sizing:border-box;font-weight:600;font-size:36px}
.r{display:flex;align-items:center;gap:14px}.bars{display:flex;align-items:flex-end;gap:4px;height:26px}.bars i{display:block;width:7px;background:#fff;border-radius:2px}
.bat{width:52px;height:24px;border:3px solid rgba(255,255,255,.55);border-radius:8px;padding:2px;box-sizing:border-box;position:relative}
.bat:after{content:"";position:absolute;right:-8px;top:6px;width:4px;height:8px;background:rgba(255,255,255,.55);border-radius:0 2px 2px 0}
.bat i{display:block;height:100%;background:#fff;border-radius:3px}
</style></head><body><div>${clock}</div><div class="r"><div class="bars"><i style="height:9px"></i><i style="height:14px"></i><i style="height:19px"></i><i style="height:25px"></i></div>
<svg width="38" height="28" viewBox="0 0 24 18"><path fill="#fff" d="M12 17.5l3.2-3.9a5 5 0 0 0-6.4 0zM5.6 9.8l2 2.4a7.4 7.4 0 0 1 8.8 0l2-2.4a10.6 10.6 0 0 0-12.8 0zM1.8 5.2l2 2.4a13.4 13.4 0 0 1 16.4 0l2-2.4a16.6 16.6 0 0 0-20.4 0z"/></svg>
<div class="bat"><i style="width:${Math.round(40 + rnd() * 50)}%"></i></div></div></body></html>`;

// ---------------------------------------------------------------- recorder
// The sound track, made from scratch (no samples, nothing to license):
// phone-like taps and key clicks at the recorded moments, a two-note chime on
// a hit, a low thud on a miss, and with `beat` a quiet 88 bpm kick/hat loop.
// Returns a 16-bit stereo WAV.
function soundTrack(cues, secs, beat) {
  const SR = 44100, n = Math.ceil((secs + .5) * SR), L = new Float32Array(n);
  let rs = 12345; const R = () => { rs = (rs * 16807) % 2147483647; return rs / 2147483647; };
  const add = (t0, len, f) => { const a = Math.floor(t0 * SR); for (let i = 0; i < len * SR && a + i < n; i++) if (a + i >= 0) L[a + i] += f(i / SR); };
  const tap = (t, g) => { let p = 0; add(t, .05, x => { p = p * .55 + (R() * 2 - 1) * .45; return g * p * Math.exp(-x * 140) + g * .6 * Math.sin(2 * Math.PI * 180 * x) * Math.exp(-x * 90); }); };
  const tone = (t, f, len, g) => add(t, len, x => g * Math.sin(2 * Math.PI * f * x) * Math.min(1, x * 200) * Math.exp(-x * 5));
  for (const c of cues) {
    if (c.k === "tap") tap(c.t, .35);
    else if (c.k === "key") tap(c.t, .12 + R() * .05);
    else if (c.k === "ok") { tone(c.t + .05, 784, .6, .16); tone(c.t + .17, 1175, .9, .14); }
    else if (c.k === "miss") add(c.t, .25, x => .3 * Math.sin(2 * Math.PI * (110 - 60 * x) * x) * Math.exp(-x * 14));
  }
  if (beat) {
    const step = 60 / 88 / 2;   // eighth notes
    for (let i = 0, t = .1; t < secs - .3; i++, t += step) {
      const fade = Math.min(1, t / 1.2, (secs - t) / 1.2) * .5;
      if (i % 8 === 0 || i % 8 === 5) add(t, .3, x => fade * .55 * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-x * 30)) * x) * Math.exp(-x * 9));
      if (i % 8 === 4) { let p = 0; add(t, .18, x => { p = p * .3 + (R() * 2 - 1); return fade * .22 * p * Math.exp(-x * 22); }); }
      let q = 0; add(t + (i % 2 ? .02 : 0), .04, x => { const w = R() * 2 - 1; const hp = w - q; q = w; return fade * (i % 2 ? .05 : .08) * hp * Math.exp(-x * 90); });
    }
  }
  let peak = 0; for (const v of L) peak = Math.max(peak, Math.abs(v));
  const g = peak > .9 ? .9 / peak : 1;
  const buf = Buffer.alloc(44 + n * 4);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { const v = Math.round(Math.max(-1, Math.min(1, L[i] * g)) * 32767); buf.writeInt16LE(v, 44 + i * 4); buf.writeInt16LE(v, 46 + i * 4); }
  return buf;
}

// Records one session. `play(pg, h)` drives the page; h.say() queues a caption
// at the current moment; returns the mp4 path.
async function recordClip(browser, { date, hash, play, out }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clip-"));
  // 414x710 page + 66px status bar = 1080x1920 after scaling.
  const ctx = await browser.newContext({ viewport: { width: 414, height: 710 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => {
    localStorage.setItem("pd_handoff_v1", JSON.stringify({ seen: true }));
    localStorage.setItem("pd_handoff_bonus_v1", JSON.stringify({ seen: true }));
    localStorage.setItem("pd_a2hs_v1", JSON.stringify({ dismissed: true }));
  });
  await ctx.addInitScript(PHONE_JS);
  await ctx.route(/\/api\//, r => r.fulfill({ status: 204, body: "" }));
  // Our Wikimedia photos need a credit, and a clip has no room for one, so
  // clips show the NFL picture instead (scripts/handoff_photos.py).
  await ctx.route(/\/handoff\/faces\//, r => r.abort());
  for (const f of ["puzzles.json", "players.json", "bonus.json"]) {
    await ctx.route(new RegExp(`/handoff/${f.replace(".", "\\.")}`), r =>
      r.fulfill({ status: 200, contentType: "application/json", body: fs.readFileSync(path.join(root, "public/handoff", f)) }));
  }
  const pg = await ctx.newPage();
  const frames = [];
  const cdp = await ctx.newCDPSession(pg);
  cdp.on("Page.screencastFrame", async f => {
    const file = path.join(tmp, `s${String(frames.length).padStart(5, "0")}.jpg`);
    fs.writeFileSync(file, Buffer.from(f.data, "base64"));
    frames.push({ file, t: f.metadata.timestamp });
    cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
  });
  await pg.clock.setSystemTime(new Date(`${date}T17:00:00Z`));
  await pg.goto(`${SITE}/${hash}`, { waitUntil: "networkidle" });
  await pg.waitForTimeout(900);
  // The Four Downs how-to popup is closed before filming starts, so the
  // clip (and its cover frame) opens on the board, not on the rules.
  if (hash.startsWith("#/four-downs")) {
    const howTo = pg.getByRole("button", { name: /^(GOT IT.*|PLAY)$/ }).first();
    if (await howTo.isVisible().catch(() => false)) { await howTo.click(); await pg.waitForTimeout(700); }
  }
  // Status bar color: the site header's background.
  const bg = await pg.evaluate(() => {
    let el = document.elementFromPoint(200, 10);
    while (el) { const c = getComputedStyle(el).backgroundColor; if (c && !/rgba\(0, 0, 0, 0\)|transparent/.test(c)) return c; el = el.parentElement; }
    return "#0B1530";
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 828, maxHeight: 1420, everyNthFrame: 1 });
  await pg.waitForTimeout(400);
  const wall0 = Date.now() / 1000;   // CDP timestamps are wall-clock seconds
  const caps = [];
  const sfx = [];   // { t, k }: sound cues, used when SOUND isn't "none"
  const now = () => Date.now() / 1000 - wall0;
  let emojiLeft = rnd() < .5 ? 1 : 2;
  const h = {
    pause: (a, b = a) => pg.waitForTimeout(Math.round((a + rnd() * (b - a)) * (QUICK ? 0.6 : 1))),
    // Caption from now for `dur` seconds (or until the next caption at that spot).
    say: (lines, { at = "low", dur = 2.2 } = {}) => {
      const has = lines.some(l => plain(l) !== l);
      if (has && emojiLeft > 0 && rnd() < .6) emojiLeft--; else lines = lines.map(plain).filter(Boolean);
      // "hook": the opening question, big, over the middle of the board.
      caps.push({ lines, top: at === "top" ? 150 : at === "hook" ? 640 : at === "mid" ? 820 : 1290, big: at === "hook", from: now(), to: now() + dur }); },
    async tap(loc) { await loc.scrollIntoViewIfNeeded().catch(() => {}); sfx.push({ t: now(), k: "tap" }); await loc.tap(); },
    sfx: k => sfx.push({ t: now(), k }),
    // Types like a thumb: uneven gaps, a pause between words, maybe one typo fixed.
    async type(text, { typo = false } = {}) {
      const at = typo ? 2 + Math.floor(rnd() * Math.max(1, text.length - 4)) : -1;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (i === at && /[a-z]/i.test(ch) && neighbor(ch)) {
          await pg.keyboard.type(neighbor(ch)); await h.pause(120, 200);
          await pg.keyboard.type(text[i + 1] || ""); await h.pause(260, 420);  // a beat before noticing
          await pg.keyboard.press("Backspace"); await h.pause(110, 170);
          await pg.keyboard.press("Backspace"); await h.pause(140, 220);
        }
        sfx.push({ t: now(), k: "key" });
        await pg.keyboard.type(ch);
        await h.pause(ch === " " ? 160 : 75, ch === " " ? 320 : 190);
      }
    },
    // Deletes the last n characters, a bit faster than typing (holding backspace).
    async erase(n) { for (let i = 0; i < n; i++) { sfx.push({ t: now(), k: "key" }); await pg.keyboard.press("Backspace"); await h.pause(60, 110); } },
    // Stops to think: a long pause, sometimes a small scroll down and back
    // (re-reading the clue), the way people stare at a puzzle.
    async think(a = 1800, b = 2800) {
      if (QUICK) return h.pause(a * .6, b * .6);
      if (rnd() < .5) { await h.scroll(70 + rnd() * 60); await h.pause(700, 1000); await h.scroll(-(70 + rnd() * 60)); }
      await h.pause(a, b);
    },
    blur: rules => pg.evaluate(r => { window.__pdx.rules.push(...r); }, rules),
    blurInput: on => pg.evaluate(v => { window.__pdx.input = v; }, on),
    scroll: (dy) => pg.evaluate(y => window.scrollBy({ top: y, behavior: "smooth" }), dy),
  };
  const info = await play(pg, h).catch(async e => {
    if (process.env.PDX_DEBUG) await pg.screenshot({ path: process.env.PDX_DEBUG }).catch(() => {});   // what the page looked like when it failed
    throw e;
  });
  const tEnd = now() + 0.1;
  // End: the question, then a plain "where to play" line in the same caption
  // style (no ad-style button).
  const tail = QUICK ? 2.4 : 2.8;
  caps.push({ lines: (info.end || []).map(plain), top: 1290, from: tEnd, to: tEnd + tail });
  caps.push({ lines: [pick([`it's free. playdraft.app`, `playdraft.app if you wanna try`, `free on playdraft.app, no app needed`, `it's on playdraft.app (free)`])], top: 150, from: tEnd + 0.4, to: tEnd + tail });
  await pg.waitForTimeout(tail * 1000 + 100);
  const tStop = now();
  await cdp.send("Page.stopScreencast");
  await ctx.close();

  // Constant 30fps from the change-only screencast frames.
  const seqDir = path.join(tmp, "seq"); fs.mkdirSync(seqDir);
  let fi = 0, k = 0;
  for (let t = 0; t < tStop; t += 1 / 30, k++) {
    while (fi + 1 < frames.length && frames[fi + 1].t - wall0 <= t) fi++;
    fs.linkSync(frames[fi].file, path.join(seqDir, `f${String(k).padStart(5, "0")}.jpg`));
  }
  // Captions: one PNG each, shown between its times; a later caption at the
  // same spot cuts the earlier one short.
  for (const c of caps) {
    const next = caps.find(d => d !== c && d.top === c.top && d.from > c.from);
    if (next && next.from < c.to) c.to = next.from - 0.05;
  }
  const cap = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
  const inputs = [];
  for (const [i, c] of caps.entries()) {
    await cap.setContent(captionHtml(c.lines, c.top, c.cta, c.big));
    const f = path.join(tmp, `cap${i}.png`);
    await cap.screenshot({ path: f, omitBackground: true });
    inputs.push(f);
  }
  await cap.setViewportSize({ width: 1080, height: 66 });
  const hr = 7 + Math.floor(rnd() * 6), mi = Math.floor(rnd() * 60);
  await cap.setContent(statusHtml(`${hr > 12 ? hr - 12 : hr}:${String(mi).padStart(2, "0")}`, bg));
  const sb = path.join(tmp, "status.png");
  await cap.screenshot({ path: sb });
  await cap.close();

  const filter = [`[0:v]scale=1080:1854:flags=lanczos,setsar=1,pad=1080:1920:0:66[b0]`, `[b0][1:v]overlay=0:0[v0]`];
  caps.forEach((c, i) => filter.push(`[v${i}][${i + 2}:v]overlay=0:0:enable='between(t,${c.from.toFixed(2)},${c.to.toFixed(2)})'[v${i + 1}]`));
  const args = ["-y", "-loglevel", "error", "-framerate", "30", "-i", path.join(seqDir, "f%05d.jpg"), "-i", sb];
  for (const f of inputs) args.push("-i", f);
  const wav = path.join(tmp, "sound.wav");
  if (SOUND !== "none") fs.writeFileSync(wav, soundTrack(sfx, k / 30, SOUND.includes("beat")));
  if (SOUND !== "none") args.push("-i", wav);
  else args.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
  args.push("-filter_complex", filter.join(";"), "-map", `[v${caps.length}]`, "-map", `${inputs.length + 2}:a`, "-shortest",
    "-r", "30", "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-crf", "21", "-g", "30",
    "-c:a", "aac", "-b:a", SOUND === "none" ? "64k" : "128k", "-movflags", "+faststart", out);
  execFileSync("ffmpeg", args);
  fs.rmSync(tmp, { recursive: true, force: true });
  return { secs: k / 30, caps, ...info };
}

// ---------------------------------------------------------------- games
const linkedHO = (a, b) => {
  const coachesOf = p => new Set(p.s.flatMap(s => data.coaches[s] || []));
  const sb = new Set(b.s);
  if (a.s.some(s => sb.has(s))) return true;
  const cb = coachesOf(b);
  if ([...coachesOf(a)].some(c => cb.has(c))) return true;
  return a.c.some(c => b.c.includes(c));
};
const teamsHO = p => new Set(p.s.map(s => s.slice(0, -2)));
const NICK = { ARI: "Cardinals", ATL: "Falcons", BAL: "Ravens", BUF: "Bills", CAR: "Panthers", CHI: "Bears", CIN: "Bengals", CLE: "Browns", DAL: "Cowboys", DEN: "Broncos", DET: "Lions", GB: "Packers", HOU: "Texans", IND: "Colts", JAX: "Jaguars", KC: "Chiefs", LV: "Raiders", OAK: "Raiders", LAC: "Chargers", SD: "Chargers", LA: "Rams", LAR: "Rams", STL: "Rams", MIA: "Dolphins", MIN: "Vikings", NE: "Patriots", NO: "Saints", NYG: "Giants", NYJ: "Jets", PHI: "Eagles", PIT: "Steelers", SF: "49ers", SEA: "Seahawks", TB: "Bucs", TEN: "Titans", WAS: "Commanders" };
const nick = t => NICK[t] || t;
// The team a player spent the most seasons with.
// Last season in the data is 2026; a player with no 2025-26 seasons is retired.
const retired = p => p && p.s.every(s => Number(s.slice(-2)) < 25);
const mainTeam = p => { const n = {}; for (const s of p.s) n[s.slice(0, -2)] = (n[s.slice(0, -2)] || 0) + 1; return Object.entries(n).sort((x, y) => y[1] - x[1])[0][0]; };

// Handoff: one or two believable fumbles (a famous player from the START
// player's team, but from another era, so he never played with him: working
// top-down like a real player), then the real
// route typed under a blur, touchdown, answer block blurred.
function handoffPlay(pz, { hook, end } = {}) {
  const A = byId.get(pz.a), B = byId.get(pz.b);
  const route = pz.route.map(id => byId.get(id));
  const mids = route.slice(1, -1);
  // From the start player's teams first. If none fit (a one-team player whose
  // old teammates all link to him through the same coach), a famous player
  // from his era on another team: still a guess about the start player.
  const yrs = p => new Set(p.s.map(s => s.slice(-2)));
  const ok = p => p.f && ![A.id, B.id, ...pz.route, ...(pz.alts || [])].includes(p.id) && !linkedHO(A, p);
  let pool = data.players.filter(p => ok(p) && [...teamsHO(p)].some(t => teamsHO(A).has(t)));
  if (!pool.length) pool = data.players.filter(p => ok(p) && [...yrs(p)].some(y => yrs(A).has(y)) && !teamsHO(p).has(mainTeam(B)));
  pool.sort((x, y) => x.r - y.r);
  const fumbles = pool.slice(0, QUICK || mids.length >= 3 ? 1 : rnd() < .5 ? 1 : 2);
  if (!fumbles.length) throw new Error("handoff: no fumble candidate");
  const sharedTeam = p => [...teamsHO(p)].find(t => teamsHO(A).has(t));
  return async (pg, h) => {
    if (QUICK) {
      // Opening card: the question, big, from the first frame.
      h.say(hook || pick([
        [`${A.n} to ${B.n}`, `can you connect them?`],
        [`${A.n} to ${B.n}`, `teammates only. go`],
        [`connect ${A.n}`, `to ${B.n}`],
      ]), { at: "hook", dur: 2.2 });
      await h.pause(1900, 2200);
    } else h.say(hook || pick([
      [`${A.n} to ${B.n}`, `in ${pz.par} links. let's see`],
      [`today's handoff:`, `${A.n} to ${B.n}`, `this can't be that hard`],
      [`how do i get from ${A.n}`, `to ${B.n}`],
      [`ok ${A.n} to ${B.n}`, `only teammates count. easy`],
      [`connect ${A.n}`, `to ${B.n}?? 🤔`],
    ]), { at: "top", dur: 3.4 });
    if (!QUICK) await h.pause(1700, 2300);
    const input = pg.getByLabel("Name the next player");
    // Thinking out loud: what they know about the two players (both are on
    // screen, so this gives nothing away).
    if (!QUICK) h.say(pick([
      [`ok ${A.n}. mostly the ${nick(mainTeam(A))}...`, `who else was there`],
      [`${A.n}. ${nick(mainTeam(A))} mostly`, `hmm`],
      [`who played with ${A.n}...`],
    ]), { at: "mid", dur: 3.2 });
    if (!QUICK) await h.think(1600, 2400);
    // One nostalgia line when an older (retired) player is on the board.
    const old = QUICK ? null : [A, B].find(retired);
    if (old) {
      h.say([pick(old.r < 200
        ? [`man, ${old.n} was great`, `prime ${old.n} 🥹`, `forgot how good ${old.n} was`]
        : [`${old.n}. haven't thought about him in years`, `${old.n}. what a throwback`, `remember ${old.n}?`])], { at: "mid", dur: 2.4 });
      await h.pause(1800, 2300);
    }
    await h.tap(input);
    await h.pause(500, 800);
    for (const [i, f] of fumbles.entries()) {
      const words = f.n.split(" ");
      await h.type(`${words[0]} ${words.slice(1).join(" ").slice(0, 3)}`);
      await h.pause(500, 900);
      const t = sharedTeam(f);
      if (t && (i === 0 || rnd() < .5)) {
        h.say([pick([`${words.slice(-1)[0]} was on the ${nick(t)} right?`, `${f.n}? he played for the ${nick(t)}`, `${nick(t)}... ${f.n}`])], { at: "mid", dur: 1.9 });
        await h.pause(1300, 1800);
      }
      await h.tap(pg.getByRole("option", { name: new RegExp(`\\b${reEsc(f.n)}\\b`) }).first());
      await pg.getByText(/Incomplete\./).first().waitFor({ timeout: 3000 });
      h.sfx("miss");
      h.say(i === 0 ? pick([[`nope 💀`], [`wait they were never`, `there at the same time??`], [`incomplete lol`], [`i was so sure`], [`how was that not right 😭`]]) : [pick([`not him either 😭`, `ok i'm cooked`, `bro`, `come on`])], { dur: 1.9 });
      await h.pause(1900, 2400);
      await h.tap(input);
      await h.pause(400, 700);
    }
    if (!QUICK) await h.think(1200, 2000);
    // The real links, typed under a blur.
    await h.blurInput(true);
    await h.blur([...mids.map(p => ({ text: p.n, up: 2 })), { re: "^(Years together:|Teammates ·)|^🃏 Wild card ·", up: 0 }, { text: "THE 1ST-DOWN TOUCHDOWN", up: 1 }]);
    h.say(pick([[`ok wait i got it`], [`OH wait`], [`hold on...`]]).concat(pick([[`(blurring it so i don't spoil it)`], [`(not showing the answer)`], [`(no spoilers 🤫)`], []])), { dur: 2.6 });
    for (const [i, p] of mids.entries()) {
      if (i > 0) { await h.pause(700, 1100); await h.tap(input); }
      await h.type(p.n.split(" ")[0] + " " + p.n.split(" ").slice(1).join(" ").slice(0, 2));
      await h.pause(400, 700);
      await h.tap(pg.getByRole("option", { name: new RegExp(`\\b${reEsc(p.n)}\\b`) }).first());
    }
    await h.blurInput(false);
    await pg.getByText("TOUCHDOWN", { exact: true }).first().waitFor({ timeout: 5000 });
    await h.pause(500, 700);
    // Show the whole board from the start player down to the touchdown
    // (start player just under the nav), not just the result.
    await pg.evaluate(() => {
      const td = [...document.querySelectorAll("*")].find(e => e.children.length === 0 && e.textContent.trim() === "TOUCHDOWN");
      const st = [...document.querySelectorAll("span")].find(e => e.textContent.trim() === "START");
      const top = st ? st.getBoundingClientRect().top - 110 : 0;
      const tdBottom = td ? td.getBoundingClientRect().bottom + 60 - innerHeight : 0;
      window.scrollBy({ top: Math.max(tdBottom, Math.min(top, tdBottom + 400)), behavior: "smooth" });
    });
    const down = ["1st", "2nd", "3rd", "4th"][fumbles.length];
    h.sfx("ok");
    h.say(pick([[`TOUCHDOWN 😤`, `${down} down tho`], [`finally`, `${down} down but it counts`], [`got it on ${down} down`], [`TD. took me long enough`]]), { dur: 2.6 });
    await h.pause(2600, 3000);
    return { game: "handoff", end: end || [pick([`can you do it on 1st down?`, `you get it in fewer?`, `send this to the group chat`, `how fast did you get it`, `there's a shorter way i bet`])] };
  };
}

// Four Downs: dismiss the how-to, think, pick a group that's one away (or
// just wrong), clear, then solve the gimme group under a blur.
function fourDownsPlay() {
  return async (pg, h) => {
    if (!QUICK) await h.pause(1200, 1600);   // quick clips open on the hook
    const gotIt = pg.getByRole("button", { name: /^(GOT IT.*|PLAY)$/ }).first();   // the how-to-play popup
    if (await gotIt.isVisible().catch(() => false)) { await h.tap(gotIt); await h.pause(700, 1000); }
    const names = (await pg.locator("button").allInnerTexts()).map(s => s.replace(/\s+/g, " ").trim().toUpperCase());
    const pz = FD_PUZZLES.find(p => p.players.filter(n => names.includes(n.toUpperCase())).length === 16);
    if (!pz) throw new Error("four downs: today's board not found in PUZZLES");
    const round = (await pg.getByText(/^ROUND \d+/).first().innerText().catch(() => "")).replace(/\D/g, "");
    const groups = [...pz.groups].sort((a, b) => a.difficulty - b.difficulty);
    const easy = groups[0];
    const trap = groups[2 + Math.floor(rnd() * 2)];
    const decoy = pick(groups[1].players);
    const wrong = [...trap.players.slice(0, 3), decoy];
    h.say(QUICK ? pick([[`16 NFL players`, `find the 4 groups`], [`four downs #${round}`, `find all 4 groups?`]]) : pick([
      [`four downs #${round}`, `16 names. 4 groups. no help`],
      [`everyone says the first`, `group is easy...`],
      [`find the 4 groups`, `how hard can it be 🏈`],
      [`four downs before work`, `let's go`],
      [`ok today's four downs`, `i already see one group`],
    ]), { at: QUICK ? "hook" : "top", dur: QUICK ? 2.2 : 3.2 });
    const tile = n => pg.getByRole("button", { name: n, exact: true }).first();
    await h.pause(1500, 2200);
    if (!QUICK && rnd() < .6) {
      h.say([pick([`hmm`, `ok let me shuffle`, `i need to see these differently`])], { at: "mid", dur: 1.8 });
      await h.tap(pg.getByText("SHUFFLE", { exact: true }));
      await h.think(1400, 2000);
    }
    for (const [i, n] of wrong.entries()) {
      await h.tap(tile(n)); await h.pause(450, 900);
      if (i === 1) { h.say([pick([`these go together... i think`, `ok what's the 4th one`, `one more...`])], { at: "mid", dur: 2 }); await h.pause(1600, 2300); }
    }
    await h.pause(600, 1000);
    await h.tap(pg.getByText("SUBMIT", { exact: true }));
    await h.pause(300, 400);
    h.sfx("miss");
    h.say([pick([`ONE AWAY?? 😭`, `one away. which one`, `nooo one away`, `one away again`, `i hate this game`])], { dur: 2.2 });
    await h.pause(2200, 2600);
    if (!QUICK) { h.say([pick([`ok which one doesn't fit`, `one of these is lying to me`, `hmm`])], { at: "mid", dur: 2 }); await h.think(1200, 1800); }
    await h.tap(pg.getByText("CLEAR", { exact: true }));
    await h.pause(1100, 1600);
    // The gimme, blurred tile by tile as it's tapped.
    h.say(pick([[`ok this one's free`], [`fine. the easy one first`], [`ok this one for sure`]]).concat(pick([[`(not showing it)`], [`(no spoilers 🤫)`], [`(blurred, sorry)`]])), { dur: 3.5 });
    await h.blur([{ text: easy.label, up: 1 }]);
    for (const n of easy.players) {
      await h.blur([{ text: n, up: 0 }]);
      await h.tap(tile(n)); await h.pause(350, 650);
    }
    await h.pause(500, 800);
    await h.tap(pg.getByText("SUBMIT", { exact: true }));
    await h.pause(900, 1200);
    h.sfx("ok");
    h.say(pick([[`1 down, 3 to go`, `already lost a down 💀`], [`one group. three left`, `and one down gone`], [`ok one. this is gonna take a while`]]), { dur: 2.4 });
    await h.pause(2300, 2600);
    return { game: "fourdowns", round, end: [pick([`how many downs did you need?`, `bet you can't get all 4`, `send this to your league chat`, `the last group is evil today`])] };
  };
}

// Start/Sit: read each call, hover between the two,
// lock it, results blurred.
function startSitPlay() {
  return async (pg, h) => {
    if (!QUICK) await h.pause(400, 600);   // quick clips open on the hook
    const head = (await pg.locator("body").innerText()).replace(/\s+/g, " ");
    const season = (head.match(/THE SEASON (\d{4})/i) || [])[1] || "";
    const week = (head.match(/WEEK (\d+)/i) || [])[1] || "";
    const cards = () => pg.locator('button:has-text("PTS/G")');
    const qbs = (await cards().allInnerTexts()).map(s => s.split("\n")[1]).filter(Boolean);
    const last = n => (n || "").split(" ").slice(-1)[0].toLowerCase();
    h.say(QUICK ? pick([[`week ${week}, ${season}`, `${last(qbs[0])} or ${last(qbs[1])}?`], [`it's ${season}. week ${week}`, `who are you starting?`]]) : pick([
      [`it's week ${week}, ${season}`, `${last(qbs[0])} or ${last(qbs[1])}? 🤔`],
      [`start/sit but it's ${season}`, `you only get what you knew at kickoff`],
      [`week ${week}, ${season}.`, `who you starting at QB`],
      [`taking it back to ${season}`, `week ${week}. who you starting?`],
      [`${season} start/sit 🥹`, `week ${week}. throwback`],
    ]), { at: QUICK ? "hook" : "top", dur: QUICK ? 2.2 : 3.4 });
    await h.pause(2200, 2800);
    const stallAt = QUICK ? -1 : 2 + Math.floor(rnd() * 4);   // not call 1: the hook already names those QBs
    // Two other calls get a nostalgia line about the player being started.
    const nostAt = [1, 2, 3, 4, 5].filter(x => x !== stallAt).sort(() => rnd() - .5).slice(0, QUICK ? 1 : 2);
    // A card's text: name, "RB · NYJ @ BAL", season-to-date PTS/G (shown on
    // the card, so a line about it gives nothing away).
    const GOOD = { QB: 20, RB: 15, WR: 14, TE: 11 };
    const parse = t => { const l = t.split("\n").map(x => x.trim()).filter(Boolean);
      const i = l.indexOf("PTS/G"); const pos = (l.find(x => /^(QB|RB|WR|TE) ·/.test(x)) || "").slice(0, 2);
      return { name: l.find(x => /^[A-Z][a-z]/.test(x) && x.includes(" ")) || "", pos, pts: Number(i > 0 ? l[i - 1] : 0) }; };
    for (let i = 0; i < 6; i++) {
      const c = cards();
      await c.first().waitFor({ timeout: 4000 });
      const pickIdx = rnd() < .55 ? 0 : 1;
      await h.pause(i === 0 ? 300 : 900, i === 0 ? 600 : 1900);
      const two = (await c.allInnerTexts()).map(parse);
      if (i === stallAt) {
        const [a, b] = two.map(x => last(x.name));
        if (a && b) h.say([pick([`${a} or ${b}...`, `ugh ${a} or ${b}`, `${season} ${a} or ${season} ${b} 🤔`])], { at: "mid", dur: 2.4 });
        await h.think(1800, 2600);
      } else if (nostAt.includes(i) && two[pickIdx] && two[pickIdx].name) {
        const me = two[pickIdx], other = two[1 - pickIdx] || { pts: 0 }, l = last(me.name);
        const great = me.pts >= (GOOD[me.pos] || 99) && me.pts >= other.pts;
        h.say([pick(great
          ? [`${l}. man, he was great in ${season}`, `${season} ${l} was a problem`, `prime ${l} 🥹`, `forgot how good ${l} was`]
          : [`${season} ${l}. that's a name`, `remember ${l}? 🥹`, `${l}. what a throwback`])], { at: "mid", dur: 2.4 });
        await h.pause(1500, 1900);
      }
      // The site moves on to the next call as soon as a card is tapped, so the
      // pick is held (lit up) for a beat first, the way a thumb rests on it.
      const card = c.nth(pickIdx);
      await card.scrollIntoViewIfNeeded().catch(() => {});
      await card.evaluate(el => el.classList.add("pdx-pick")).catch(() => {});
      await h.pause(650, 850);
      await h.tap(card);
      await pg.evaluate(() => document.querySelectorAll(".pdx-pick").forEach(e => e.classList.remove("pdx-pick"))).catch(() => {});
      await h.pause(300, 500);
    }
    await h.pause(1200, 1700);
    h.sfx("ok");
    h.say([pick([`locking it in 🔒`, `ok locked. pray for me`, `locked. no regrets`])], { dur: 1.8 });
    await h.pause(500, 900);
    await h.tap(pg.getByText(/LOCK LINEUP/).first());
    // Results rows (green/red, real points) and the score banner, blurred.
    await h.blur([{ re: "^over [A-Z]", up: 3 }, { re: "RIGHT CALLS|HOUSE|^SWING$|WIN PROB", up: 1 }]);
    await h.pause(1200, 1500);
    h.say(pick([[`did i beat the house?`, `(not spoiling it 🤫)`], [`not showing my score`, `it's bad`], [`did i win? not telling`]]), { dur: 2.6 });
    await h.pause(2600, 3000);
    return { game: "startsit", season, week, end: [pick([`what'd you score?`, `you'd have started who?`, `beat the house. i dare you`, `the house is too good at this`])] };
  };
}

export async function renderDay(browser, date, game = gameFor(date), out = outFor(date, game)) {
  seed = (Number(date.replace(/-/g, "")) * 7 + game.length) % 2147483646 + 1;
  const play = game === "handoff" ? handoffPlay(puzzles[date]) : game === "fourdowns" ? fourDownsPlay() : startSitPlay();
  const hash = game === "handoff" ? "#/handoff" : game === "fourdowns" ? "#/four-downs" : "#/start-sit";
  const r = await recordClip(browser, { date, hash, play, out });
  // TikTok photo carousel: stills of the clip at its captions (the hook, the
  // reactions) plus the last frame with the play button. Screenshots with
  // text on them, the way people post carousels.
  if (!arg("--out") || process.argv.includes("--carousel")) {
    const dir = path.join(arg("--carousel-dir", CA_DIR), date);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const story = r.caps.filter(c => !c.cta && c.lines.length).slice(0, -1);
    const picks = [story[0], ...story.slice(1).filter((_, i, a) => a.length <= 3 || i % Math.ceil(a.length / 3) === 0).slice(0, 3)].filter(Boolean);
    const times = [...picks.map(c => (c.from + Math.min(c.to, c.from + 1.6)) / 2), r.secs - 0.3];
    for (const [i, t] of times.entries()) {
      execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", t.toFixed(2), "-i", out, "-frames:v", "1", "-q:v", "3", path.join(dir, `${i + 1}.jpg`)]);
    }
  }
  console.log(`play-clips: ${date} ${game} ${r.secs.toFixed(1)}s ${Math.round(fs.statSync(out).size / 1024)} KB -> ${path.relative(root, out)}`);
  return r;
}

// Game-day clips: the bonus Handoff for each big game (public/handoff/bonus.json,
// from scripts/social/gameday.py) played on its own page, for an extra Reel and
// TikTok a few hours before kickoff (api/threads-post.js ?kind=gameclip).
// Written to public/social/gameday/<game_id>.mp4.
const GD_DIR = path.join(root, "public/social/gameday");
const SLOT_WORD = { TNF: "tonight", SNF: "tonight", MNF: "tonight", Saturday: "saturday", Christmas: "christmas day", Sunday: "today" };
export async function renderGame(browser, g, bonus, out = path.join(GD_DIR, `${g.id}.mp4`)) {
  seed = (Number(g.id.replace(/\D/g, "").slice(-8)) * 13 + 7) % 2147483646 + 1;
  const ln = n => n.replace(/\s+(Jr\.?|Sr\.?|II|III|IV)$/i, "").split(" ").pop();
  const A = byId.get(bonus.a), B = byId.get(bonus.b);
  const when = SLOT_WORD[g.slot] || "today";
  const hook = pick([
    [`${g.label} ${when}`, `connect ${ln(A.n)} to ${ln(B.n)}`],
    [`${ln(A.n)} vs ${ln(B.n)} ${when}`, `but can you connect them?`],
    [`before ${g.label} kicks off`, `${ln(A.n)} to ${ln(B.n)}. go`],
    [`killing time before ${g.label}`, `${ln(A.n)} to ${ln(B.n)}`],
  ]);
  const end = [pick([`it's only up till kickoff`, `do it before kickoff`, `connect them before the game`])];
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.parse(g.kickoff) - 5 * 3600e3));
  const r = await recordClip(browser, { date, hash: `#/handoff?g=${g.id}`, play: handoffPlay(bonus, { hook, end }), out });
  console.log(`play-clips: game ${g.id} ${r.secs.toFixed(1)}s ${Math.round(fs.statSync(out).size / 1024)} KB -> ${path.relative(root, out)}`);
}

async function renderGames(browser) {
  fs.mkdirSync(GD_DIR, { recursive: true });
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(root, f), "utf8")); } catch { return null; } };
  const sched = read("public/social/gameday.json") || {};
  const bonus = read("public/handoff/bonus.json") || {};
  const now = Date.now();
  const games = (sched.games || []).filter(g => bonus[g.id] && Date.parse(g.kickoff) > now && Date.parse(g.kickoff) - now < 4 * 86400e3);
  const keep = new Set(games.map(g => `${g.id}.mp4`));
  for (const f of fs.readdirSync(GD_DIR)) if (f.endsWith(".mp4") && !keep.has(f)) fs.unlinkSync(path.join(GD_DIR, f));
  let failed = 0;
  for (const g of games) {
    if (!force && fs.existsSync(path.join(GD_DIR, `${g.id}.mp4`))) continue;
    if (bonus[g.id].route.length < 3) { console.log(`play-clips: game ${g.id} skipped: no middle player to blur`); continue; }
    try { await renderGame(browser, g, bonus[g.id]); } catch (e) { failed++; console.warn(`play-clips: game ${g.id} failed: ${e.message}`); }
  }
  return failed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (process.argv.includes("--games")) {
    const browser = await chromium.launch();
    const failed = await renderGames(browser);
    await browser.close();
    process.exit(failed ? 1 : 0);
  }
  // Past days' clips are dropped so the repo holds only the next ~10 days.
  for (const dir of [HO_DIR, SO_DIR]) for (const f of fs.readdirSync(dir)) {
    if (/^\d{4}-\d{2}-\d{2}.*\.mp4$/.test(f) && f.slice(0, 10) < today) fs.unlinkSync(path.join(dir, f));
  }
  for (const d of fs.readdirSync(CA_DIR)) if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < today) fs.rmSync(path.join(CA_DIR, d), { recursive: true, force: true });
  let todo;
  if (arg("--date")) todo = [[arg("--date"), arg("--game") || gameFor(arg("--date"))]];
  else {
    const n = Number(arg("--days", "10"));
    todo = Array.from({ length: n }, (_, i) => { const d = new Date(Date.parse(`${today}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10); return [d, gameFor(d)]; })
      .filter(([d, g]) => g !== "handoff" || puzzles[d]);
  }
  todo = todo.filter(([d, g]) => force || arg("--out") || !fs.existsSync(outFor(d, g)) || !fs.existsSync(path.join(CA_DIR, d, "1.jpg")));
  if (!todo.length) { console.log("play-clips: nothing to render"); process.exit(0); }
  const browser = await chromium.launch();
  let failed = 0;
  for (const [d, g] of todo) {
    try { await renderDay(browser, d, g, arg("--out") || outFor(d, g)); }
    catch (e) { failed++; console.warn(`play-clips: ${d} ${g} failed: ${e.message}`); }
  }
  await browser.close();
  if (failed === todo.length) process.exit(1);
}
