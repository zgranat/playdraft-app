// Link-preview cards for team Handoffs (/t/<team> and /f/<team>/<score>): one 1200x630 JPG per
// team puzzle, in public/handoff/og/<id>.jpg. In a group chat the picture is
// most of what people see, so it carries the matchup.
//
// Run it after scripts/social/team_bonus.py adds or changes a team:
//   node scripts/og/team-cards.mjs
// With --daily it makes the daily Handoffs' cards instead (/ho/<number>):
// public/handoff/og/daily/<date>.jpg, today onward, only the missing ones. The
// weekly refill (.github/workflows/handoff-puzzles.yml) runs that.
// scripts/team-pages.mjs uses it; a team without one falls back to og.png.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(import.meta.url)('playwright');
const font = (f) => `data:font/woff2;base64,${fs.readFileSync(path.join(ROOT, f)).toString('base64')}`;
const FC = 'node_modules/@fontsource/barlow-condensed/files/barlow-condensed-latin-';
const read = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'public/handoff', f), 'utf8'));
const daily = process.argv.includes('--daily');
const out = path.join(ROOT, 'public/handoff/og', daily ? 'daily' : '');
const dailies = () => {
  const days = read('puzzles.json'), by = new Map(read('players.json').players.map(p => [p.id, p.n]));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  return Object.fromEntries(Object.keys(days).sort().map((d, i) => [d, { team: `Daily \u00B7 #${i + 1}`, from: by.get(days[d].a), to: by.get(days[d].b) }])
    .filter(([d]) => d >= today && !fs.existsSync(path.join(out, `${d}.jpg`))));
};
const teams = daily ? dailies() : read('teams.json');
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
console.log(`${Object.keys(teams).length} cards in public/handoff/og/${daily ? 'daily/' : ''}`);
