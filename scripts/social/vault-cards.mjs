// Renders public/vault/<n>.jpg, the "From the vault" card for each Start/Sit week
// (post-kit.mjs --n), posted by api/threads-post.js.
//   node scripts/social/vault-cards.mjs [n ...]      default: every card already there
import fs from "fs";
import os from "os";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { fileURLToPath, pathToFileURL } from "url";
import { createRequire } from "module";
const { chromium } = createRequire(import.meta.url)("playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, "../../public/vault");
const todo = process.argv.length > 2 ? process.argv.slice(2) : fs.readdirSync(dir).filter(f => /^\d+\.jpg$/.test(f)).map(f => parseInt(f, 10));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vault-"));
const browser = await chromium.launch();
const worker = async () => {
  const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } });
  for (let n; (n = todo.pop()) !== undefined;) {
    const out = path.join(tmp, String(n));
    await promisify(execFile)(process.execPath, [path.join(here, "post-kit.mjs"), out, "--n", String(n), "--dry"]);
    await page.goto(pathToFileURL(path.join(out, "card.html")).href);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(dir, `${n}.jpg`), type: "jpeg", quality: 88 });
  }
};
await Promise.all([worker(), worker(), worker(), worker()]);
await browser.close();
fs.rmSync(tmp, { recursive: true, force: true });
