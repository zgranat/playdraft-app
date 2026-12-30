// Renders every square PLAYDRAFT logo: home-screen icons, the browser-tab icon
// and the profile picture for the social accounts.
// The words are stacked so they stay readable small and inside a circle crop.
// The tab icon is only 16-32px, too small for any word, so it reads "PD.".
//   node scripts/og/icons.mjs [profile-picture.png]
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
const { chromium } = createRequire(import.meta.url)("playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(here, "../../public");
const font = fs.readFileSync(path.join(here, "../social/fonts/barlow-condensed-latin-800-italic.woff2")).toString("base64");

const html = (size, short) => `<!doctype html><style>
@font-face{font-family:BC;src:url(data:font/woff2;base64,${font});font-weight:800;font-style:italic}
*{margin:0}body{width:${size}px;height:${size}px;background:#0B1530;color:#fff;display:flex;align-items:center;justify-content:center;overflow:hidden}
div{font:italic 800 ${size * (short ? 0.66 : 0.3)}px/.82 BC;transform:translate(${short ? 0 : size * 0.008}px,${short ? -size * 0.03 : -size * 0.012}px)}
i{color:#E11D2E}</style><div>${short ? "PD" : "PLAY<br>DRAFT"}<i>.</i></div>`;

const browser = await chromium.launch();
const page = await browser.newPage();
const shot = async (size, short) => {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(html(size, short));
  await page.evaluate(() => document.fonts.load("italic 800 20px BC"));
  return page.screenshot();
};
for (const [file, size, short] of [["icon-512.png", 512], ["icon-192.png", 192], ["apple-touch-icon.png", 180], ["favicon-32.png", 32, true]]) {
  fs.writeFileSync(path.join(pub, file), await shot(size, short));
}
// favicon.ico: PNG images in an ICO container.
const sizes = [16, 32, 48];
const pngs = [];
for (const s of sizes) pngs.push(await shot(s, true));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((s, i) => {
  const o = 6 + 16 * i;
  head[o] = s; head[o + 1] = s;
  head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
  head.writeUInt32LE(pngs[i].length, o + 8); head.writeUInt32LE(at, o + 12);
  at += pngs[i].length;
});
fs.writeFileSync(path.join(pub, "favicon.ico"), Buffer.concat([head, ...pngs]));
if (process.argv[2]) fs.writeFileSync(process.argv[2], await shot(1024));
await browser.close();
