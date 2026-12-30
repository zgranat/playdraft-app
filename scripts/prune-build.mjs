// Runs after `npm run build` on Vercel ("postbuild"). Vercel keeps a full copy
// of every deployment for up to 30 days and the free plan allows 10 GB in all,
// so ~100 MB of social clips per deploy filled it in Dec 2026. This drops the
// clips and cards a deployment will never post from build/ only; the files in
// public/ (and the clip robots that manage them) are untouched.
//
//   production: keeps yesterday through 4 days ahead, and game-day clips for
//               games in the last day or next 3 days. The robots redeploy
//               daily, so the window rolls forward with days to spare.
//   preview:    keeps none of them (nothing posts from a preview).
//
//   VERCEL=1 VERCEL_ENV=production node scripts/prune-build.mjs   try it locally
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 86400000;
const DAYS_AHEAD = 4;
const GAME_DAYS_AHEAD = 3;
const DATED_DIRS = ['handoff/reels', 'handoff/cards', 'handoff/og/daily', 'social/reels', 'social/carousels'];
const GAME_DIR = 'social/gameday';

// games: public/social/gameday.json's list. now: ms. Returns what was removed.
export function prune(build, { production, games = [], now = Date.now() }) {
  const etDate = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));
  const from = etDate(now - DAY), to = etDate(now + DAYS_AHEAD * DAY);
  const kickoff = new Map(games.map(g => [`${g.id}.mp4`, Date.parse(g.kickoff)]));
  const list = dir => { try { return fs.readdirSync(path.join(build, dir)); } catch { return []; } };
  const removed = [];
  const drop = f => { fs.rmSync(path.join(build, f), { recursive: true, force: true }); removed.push(f); };

  for (const dir of DATED_DIRS) for (const f of list(dir)) {
    const date = (f.match(/^\d{4}-\d{2}-\d{2}/) || [])[0];
    if (date && !(production && date >= from && date <= to)) drop(`${dir}/${f}`);
  }
  for (const f of list(GAME_DIR)) {
    if (!f.endsWith('.mp4')) continue;
    const t = kickoff.get(f);
    // A clip the schedule doesn't know stays in production, to be safe.
    const due = t === undefined || (t > now - DAY && t < now + GAME_DAYS_AHEAD * DAY);
    if (!(production && due)) drop(`${GAME_DIR}/${f}`);
  }
  return removed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.env.VERCEL) { console.log('prune-build: not on Vercel, nothing removed'); process.exit(0); }
  const { games } = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/social/gameday.json'), 'utf8'));
  const removed = prune(path.join(ROOT, 'build'), { production: process.env.VERCEL_ENV === 'production', games });
  console.log(`prune-build: ${process.env.VERCEL_ENV || 'unknown env'}, removed ${removed.length} clips and cards`);
}
