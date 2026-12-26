// Link-preview cards for friend links (/f/<team>/<score>): one 1200x630 JPG per
// team puzzle, in public/handoff/og/<id>.jpg. In a group chat the picture is
// most of what people see, so it carries the matchup.
//
// Run it after scripts/social/team_bonus.py adds or changes a team:
//   node scripts/og/team-cards.mjs
// It also sets "card" on each team in teams.json and bonus.json, which tells
// api/challenge.js the picture exists. Without it the preview uses og.png.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(import.meta.url)('playwright');
const font = (f) => `data:font/woff2;base64,${fs.readFileSync(path.join(ROOT, f)).toString('base64')}`;
const FC = 'node_modules/@fontsource/barlow-condensed/files/barlow-condensed-latin-';
const files = ['teams.json', 'bonus.json'].map(f => path.join(ROOT, 'public/handoff', f));
const teams = JSON.parse(fs.readFileSync(files[0], 'utf8'));
const out = path.join(ROOT, 'public/handoff/og');
fs.mkdirSync(out, { recursive: true });

const html = t => `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:BC;font-weight:800;font-style:italic;src:url(${font(`${FC}800-italic.woff2`)})}
@font-face{font-family:BC;font-weight:700;src:url(${font(`${FC}700-normal.woff2`)})}
*{margin:0;box-sizing:border-box}
body{width:1200px;height:630px;background:#0B1530;color:#fff;font-family:BC;overflow:hidden;
 background-image:repeating-linear-gradient(90deg,transparent 0 70px,rgba(255,255,255,.045) 70px 72px)}
.w{position:absolute;inset:0;padding:0 76px;display:flex;flex-direction:column;justify-content:center}
.k{font-weight:700;font-size:40px;letter-spacing:3px;color:#9FB0D9;display:flex;align-items:center;gap:18px;text-transform:uppercase}
.k b{background:#16A34A;color:#fff;font-style:italic;font-weight:800;padding:2px 16px}
.m{margin:34px 0;border-left:14px solid #16A34A;padding-left:32px}
.n{font-weight:800;font-style:italic;font-size:140px;line-height:1;text-transform:uppercase;white-space:nowrap;width:max-content}
.to{font-weight:700;font-size:44px;color:#9FB0D9;letter-spacing:3px;margin:4px 0}
.b{font-weight:700;font-size:44px;color:#C9D3EE}
</style><div class="w"><div class="k"><b>Handoff</b>${t.pool ? `All ${t.team}` : t.team}</div>
<div class="m"><div class="n">${t.from}</div><div class="to">TO</div><div class="n">${t.to}</div></div>
<div class="b">Name the teammates in between.</div></div>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const [id, t] of Object.entries(teams)) {
  await page.setContent(html(t));
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Long names shrink together, so both fit on one line.
    const n = [...document.querySelectorAll('.n')], w = Math.max(...n.map(e => e.offsetWidth));
    if (w > 1000) n.forEach(e => { e.style.fontSize = `${Math.floor(140 * 1000 / w)}px`; });
  });
  await page.screenshot({ path: path.join(out, `${id}.jpg`), type: 'jpeg', quality: 85 });
}
await browser.close();
for (const f of files) {
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  for (const id of Object.keys(teams)) if (d[id]) d[id].card = true;
  fs.writeFileSync(f, JSON.stringify(d, null, 1).replace(/[\u0080-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) + '\n');
}
console.log(`${Object.keys(teams).length} cards in public/handoff/og/`);
