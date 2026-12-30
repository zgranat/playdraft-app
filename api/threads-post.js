// Daily Threads post (Vercel cron, 10am ET). No one posts by hand.
//
// Rotates games by day: Four Downs (the 16 names, never the answers), then
// Start/Sit (today's week), then Handoff (today's two players and par, with
// its card image, which Instagram also gets). Links carry
// utm_source=threads so the stats email credits the traffic.
//
// Off until THREADS_ACCESS_TOKEN is set in Vercel. Token handling is
// automatic: the first run swaps a short-lived token for a 60-day one (needs
// THREADS_APP_SECRET), stores it in Upstash, and every run renews it once it
// is more than 30 days old, so it never lapses as long as the profile is
// public. One post per ET day, guarded in Redis, so a retried or manually hit
// cron cannot double-post. Any failure emails ALERT_EMAIL once per day.
//
// ?kind=vault (7pm ET cron) posts a vault card image instead of the teaser.
// ?kind=trivia (1pm ET cron) posts today's no-link question from social/trivia.json;
// ?kind=triviapm (8pm ET) the day's second question. The 10am teaser has no link.
// ?kind=reel (noon ET cron) posts today's play-through clip as an Instagram Reel
// only (Threads gets the same video in the teaser on Handoff days).
// ?kind=gameclip (11:10am and 5:10pm ET) posts the game-day clip of a game
// kicking off within 6.5h as a YouTube Short (an IG Reel only with
// IG_GAMECLIPS=1, TikTok only with TIKTOK_GAMECLIPS=1).
// ?kind=tiktok (6:30pm ET) posts today's clip to TikTok through Zernio;
// ?kind=tiktok&what=carousel the photo carousel (cron removed Dec 27 2026: one TikTok a day).
// ?kind=youtube (4pm ET) posts today's clip as a YouTube Short through Zernio;
// game-day clips go to YouTube too (in ?kind=gameclip).
// ?kind=check (9:30pm ET) confirms today's posts went out and re-runs the missing
// ones (lib/deliveries.js); with &dry=1, or before 9pm ET, it only reports.
// ?dry=1 returns the post text without publishing.

import { waitFinished, publishWhenReady, threadsPublish, alertHtml, StillProcessing } from '../lib/publish.js';
import { expectedPosts, runCheck } from '../lib/deliveries.js';

const GRAPH = 'https://graph.threads.net';
// Time this run may spend waiting on Meta (vercel.json gives the function
// 300s): Reels can take a few minutes to process. A container that is still
// processing when the budget runs out is parked in Upstash and published by
// the next run instead of failing.
const WAIT_BUDGET_MS = 240000;
const SITE = 'https://www.playdraft.app';
const DAY = 86400000;
const IG_GRAPH = 'https://graph.instagram.com/v23.0';
const FB_GRAPH = 'https://graph.facebook.com/v23.0';
// @playdraftgame's Instagram user id (from the Meta app dashboard).
const IG_USER_ID = process.env.IG_USER_ID || '17841424730982363';

// Official team accounts on Threads, each checked by hand on 2026-12-05 (the
// profile loads and is the club's own). Old codes map to today's club. A wrong
// tag is worse than none, so a team missing here is simply not tagged.
export const TEAM_HANDLES = {
  ARI: 'azcardinals', ATL: 'atlantafalcons', BAL: 'ravens', BUF: 'buffalobills',
  CAR: 'panthers', CHI: 'chicagobears', CIN: 'bengals', CLE: 'clevelandbrowns',
  DAL: 'dallascowboys', DEN: 'broncos', DET: 'detroitlionsnfl', GB: 'packers',
  HOU: 'houstontexans', IND: 'colts', JAX: 'jaguars', KC: 'chiefs',
  LAC: 'chargers', SD: 'chargers', LA: 'rams', LAR: 'rams', STL: 'rams', LV: 'raiders', OAK: 'raiders',
  MIA: 'miamidolphins', MIN: 'vikings', NE: 'patriots', NO: 'saints',
  NYG: 'nygiants', NYJ: 'nyjets', PHI: 'philadelphiaeagles', PIT: 'steelers',
  SEA: 'seahawks', SF: '49ers', TB: 'buccaneers', TEN: 'titans', WAS: 'commanders',
};
// At most two tags a post, so a new account doesn't read as tag spam.
export const tagLine = (teams = []) => {
  const handles = [...new Set(teams.map(t => TEAM_HANDLES[t]).filter(Boolean))].slice(0, 2);
  return handles.length ? handles.map(h => `@${h}`).join(' ') : '';
};

// Instagram caption for a vault card: links aren't clickable there, so the
// /t/N line becomes "link in bio". Team tags are the same handles (the clubs
// use one handle across Threads and Instagram).
export const igCaption = (text) => text.replace(/playdraft\.app\/[th]\/\d+$/, 'Play free: link in bio 🏈\n\n#fantasyfootball #nfl');

const etToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);

// One short line that names the other two daily games, on every other day
// (Zack, Dec 13): one day a post is about one game only, the next day it also
// points at the other two. Returns '' on the single-game days.
export function alsoToday(feed, today, except) {
  if (Math.round(Date.parse(`${today}T12:00:00Z`) / 86400000) % 2 === 0) return '';
  const names = { handoff: 'Handoff', fourdowns: 'Four Downs', startsit: 'Start/Sit' };
  return `Also free today: ${Object.entries(names).filter(([k]) => k !== except).map(([, v]) => v).join(' and ')}`;
}
// Thursdays (Zack, Dec 18) the extra line points fantasy leagues at the
// Discord bot instead: TNF day, when league chats are busiest. Otherwise the
// usual every-other-day "also free today" line.
export const DISCORD_LINE = 'League on Discord? Get all three posted there every morning: playdraft.app/discord';
export function extraLine(feed, today, except) {
  if (new Date(`${today}T12:00:00Z`).getUTCDay() === 4) return DISCORD_LINE;
  return alsoToday(feed, today, except);
}
// Put the line before a trailing link line (playdraft.app/x/N) or "Play free:".
const withAlso = (text, line) => {
  if (!line) return text;
  // Threads caps a post at 500 characters: drop the extra line rather than fail.
  if ([...text].length + [...line].length + 2 > 500) return text;
  const m = text.match(/\n\n((?:@\S+ ?)+\n)?(playdraft\.app\/[a-z]\/\d+|Play free:|Free, no signup:)$/);
  return m ? `${text.slice(0, m.index)}\n\n${line}${text.slice(m.index)}` : `${text}\n\n${line}`;
};

export function buildHandoff(feed, today) {
  const h = (feed.handoff || []).find(x => x.date === today);
  if (!h) return null;
  const tags = tagLine(h.tags || []);
  const head = h.jm
    ? `Handoff #${h.n} 🔗 Journeyman Sunday\n\n${h.a} ➜ ? ➜ ${h.b}\n\n${h.b} has played for ${h.jm} NFL teams. Find the one teammate who links him to ${h.a}.${tags ? `\n\n${tags}` : ''}`
    : `Handoff #${h.n} 🔗\n\n${h.a} ➜ ? ➜ ${h.b}\n\nThey never shared a locker room. Connect them one real teammate at a time. Par is ${h.par}, and you get one wild card (a shared coach or college).${tags ? `\n\n${tags}` : ''}`;
  const link = `${SITE}/?utm_source=threads&utm_content=ho${h.n}#/handoff`;
  const video = h.reel ? `${SITE}/handoff/reels/${h.date}.mp4` : undefined;
  const also = extraLine(feed, today, 'handoff') ? `\n\n${extraLine(feed, today, 'handoff')}` : '';
  if (h.card) return { game: 'handoff', topic: 'NFL', n: h.n, text: `${head}${also}\n\nplaydraft.app/h/${h.n}`, image: `${SITE}/handoff/cards/${h.date}.jpg`, video, link };
  return { game: 'handoff', topic: 'NFL', n: h.n, text: `${head}${also}\n\nPlay free:`, link };
}

// Short link for a teaser whose link card Meta refused: /th/<game> redirects
// (vercel.json) to the game with utm_source=threads&utm_content=linktext-<game>.
export const textLink = (post) => `playdraft.app/th/${{ fourdowns: 'fd', startsit: 'ss', handoff: 'ho' }[post.game] || 'day'}`;

// Morning teaser without a link (Zack, Dec 27 2026): Threads shows posts with
// links to fewer people, so the teaser ends "link in bio" and carries no link
// card. The trailing link line and the Discord line (it has a URL) are dropped.
export function noLink(post) {
  if (!post) return post;
  const text = post.text
    .replace(`\n\n${DISCORD_LINE}`, '')
    .replace(/\n\n(playdraft\.app\/[a-z]\/\d+|Play free:|Free, no signup:)$/, '\n\nFree, link in bio.');
  return { ...post, text, link: undefined };
}

export function buildPost(feed, today) {
  const fdDay = daysBetween(feed.fdLaunch, today);
  const ssDay = daysBetween(feed.ssLaunch, today);
  const slot = ((fdDay % 3) + 3) % 3;
  if (slot === 2) {
    const h = buildHandoff(feed, today);
    if (h) return h;
  }
  const useFourDowns = slot === 0 || (slot === 2 && fdDay % 2 === 0) || !feed.startSit.length;
  if (useFourDowns) {
    const n = fdDay + 1;
    const p = feed.fourDowns[fdDay % feed.fourDowns.length];
    const openers = [
      'One group is a gimme. One is a trap.',
      'Nobody gets the last group clean.',
      'Somebody in here is not who you think.',
      'Your group chat will get the first group. Nobody gets the fourth.',
    ];
    const text = `Four Downs #${n} 🏈\n\n${p.players.join(' · ')}\n\nFind the 4 hidden groups of 4. ${openers[n % openers.length]}\n\nFree, no signup:`;
    return { game: 'fourdowns', topic: 'NFL', text: withAlso(text, extraLine(feed, today, 'fourdowns')), link: `${SITE}/?utm_source=threads&utm_content=fd${n}#/four-downs` };
  }
  const n = ssDay + 1;
  const b = feed.startSit[ssDay % feed.startSit.length];
  const qb = b.qbs.length >= 2 ? `${b.qbs[0]} or ${b.qbs[1]} at QB?` : `${b.names[0]} or ${b.names[1]}?`;
  const text = `Start/Sit #${n} 📋\n\nIt's Week ${b.week}, ${b.season}. ${qb}\n\nYou get the real stats up to that week. Set 7 slots from 12 players and beat the House's ${b.house} points.${b.qbTeams && b.qbs.length >= 2 && tagLine(b.qbTeams) ? `\n\n${tagLine(b.qbTeams)}` : ''}\n\nPlay free:`;
  return { game: 'startsit', topic: 'Fantasy Football', text: withAlso(text, extraLine(feed, today, 'startsit')), link: `${SITE}/?utm_source=threads&utm_content=ss${n}#/start-sit` };
}

// Clip captions read like a person posting, not an ad: short, lowercase, one
// emoji at most, a few hashtags, and the wording changes day to day (picked
// by date so a re-run gives the same text).
const dayPick = (key, arr) => { let x = 2166136261; for (const c of String(key)) x = Math.imul(x ^ c.charCodeAt(0), 16777619) >>> 0; return arr[(x >>> 7) % arr.length]; };
const clipCta = (key, where) => where === 'ig'
  ? dayPick(key + 'c', ['free, no app. dm us PLAY and we send the link', 'link in bio (free). or dm us PLAY', 'dm PLAY for the link, it\'s free'])
  : where === 'tiktok'
    // TikTok reads fantasy football, matchups and "free at <site>" as
    // gambling-like (Dec 19 clip restricted under Regulated Goods): TikTok
    // captions are plain trivia, no site address, no "free".
    ? dayPick(key + 'c', ['new football trivia puzzle every day', 'how would you solve it?', 'daily football puzzle, link in bio'])
    : dayPick(key + 'c', ['free at playdraft.app', 'playdraft.app, free, no app', 'it\'s at playdraft.app (link in bio)']);
const TIKTOK_TAGS = '#nfl #nfltrivia #footballtrivia';
const CLIP_TAGS_IG = '#nfl #fantasyfootball #nfltrivia';
const handoffClipText = (h, where, key) => {
  const a = h.a, b = h.b;
  const line = dayPick(key, [
    `handoff #${h.n}: ${h.a} to ${h.b}. they never played together, so you go through teammates`,
    `${a} to ${b} in four downs or less. harder than it looks`,
    `today's handoff took me a few tries. ${h.a} to ${h.b}`,
    `connect ${a} and ${b} one teammate at a time. how fast can you do it?`,
  ]);
  return `${line}\n\n${clipCta(key, where)}`;
};

// Midday Instagram Reel: a screen recording of someone playing today's game
// (scripts/social/play-clips.mjs). The game follows the 10am teaser: Handoff
// days use public/handoff/reels/<date>.mp4, Four Downs and Start/Sit days
// public/social/reels/<date>-<game>.mp4 (feed.reels).
export function buildReel(feed, today) {
  const r = (feed.reels || []).find(x => x.date === today);
  if (r) return buildGameClip(feed, today, r, 'ig');
  const h = (feed.handoff || []).find(x => x.date === today);
  if (!h || !h.reel) return null;
  const tags = tagLine(h.tags || []);
  const text = `${handoffClipText(h, 'ig', today)}${tags ? `\n\n${tags}` : ''}`;
  return { game: 'reel', hashtags: CLIP_TAGS_IG, n: h.n, text, video: `${SITE}/handoff/reels/${h.date}.mp4` };
}

// Caption for a Four Downs / Start/Sit clip. `where` is 'ig' (DM PLAY / link
// in bio) or 'tiktok' (no DM keyword there).
export function buildGameClip(feed, today, r, where = 'ig') {
  const cta = clipCta(today, where);
  if (r.game === 'fourdowns') {
    const n = daysBetween(feed.fdLaunch, today) + 1;
    const line = dayPick(today, [
      `four downs #${n}. walked right into the trap group again`,
      `16 players, 4 groups. one of them is a trap and i fell for it`,
      `four downs #${n}. how many downs did you need?`,
      `the last group in today's four downs is mean`,
    ]);
    const text = `${line}\n\n${cta}`;
    return { game: 'reel', hashtags: CLIP_TAGS_IG, n, text, video: `${SITE}${r.video}` };
  }
  const ssDay = daysBetween(feed.ssLaunch, today);
  const b = feed.startSit[ssDay % feed.startSit.length];
  const qb = b.qbs && b.qbs.length >= 2 ? ` ${b.qbs[0]} or ${b.qbs[1]}?` : '';
  const line = where === 'tiktok' ? dayPick(today, [
    `football history trivia: week ${b.week}, ${b.season}.${qb} who would you have started?`,
    `a ${b.season} football memory test. pick the best players from that week`,
  ]) : dayPick(today, [
    `start/sit, week ${b.week} ${b.season}.${qb.toLowerCase().replace(/^ /, ' ')} you only know what you knew at kickoff`,
    `set a week ${b.week} ${b.season} lineup and see if you beat the house. i did not`,
    `week ${b.week}, ${b.season}.${qb} no looking it up`,
  ]);
  const text = `${line}\n\n${cta}`;
  return { game: 'reel', hashtags: '#fantasyfootball #nfl #startsit', n: ssDay + 1, text, video: `${SITE}${r.video}` };
}

// Game-day clip captions: Instagram Reel (DM PLAY / link in bio) and TikTok.
export function buildGameDayClip(g, video) {
  const ln = n => String(n).replace(/\s+(Jr\.?|Sr\.?|II|III|IV)$/i, '').trim().split(/\s+/).pop();
  const kick = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long', hour: 'numeric', minute: '2-digit' }).format(new Date(g.kickoff)).replace(':00', '');
  const head = dayPick(g.id, [
    `${g.label} is ${kick} ET. before it starts: connect ${g.qbA.n} to ${g.qbB.n}, teammates only`,
    `${ln(g.qbA.n)} vs ${ln(g.qbB.n)} ${kick.split(' ')[0].toLowerCase()}. can you connect them through teammates?`,
    `bonus handoff for ${g.label}: ${g.qbA.n} to ${g.qbB.n}. it's gone at kickoff (${kick} ET)`,
  ]);
  const tags = tagLine([g.away, g.home]);
  return {
    id: g.id,
    text: head,
    ig: { game: 'gameclip', hashtags: CLIP_TAGS_IG, text: `${head}\n\n${clipCta(g.id, 'ig')}${tags ? `\n\n${tags}` : ''}`, video },
    // TikTok: no matchup, kickoff time or team tags (they read like a betting preview there).
    tiktok: { game: 'tiktok', what: 'video', text: `teammate puzzle: connect ${g.qbA.n} to ${g.qbB.n} through players who played with both\n\n${clipCta(g.id, 'tiktok')}\n\n${TIKTOK_TAGS}`, video },
    youtube: youtubePost(head, video, g.id, 'gameday', [String(g.away).toLowerCase(), String(g.home).toLowerCase()]),
  };
}

// YouTube Shorts (through Zernio, see postYouTube). Same plain voice as the
// other captions; YouTube needs a title (max 100) and the link goes in the
// description with utm_source=youtube.
function youtubePost(line, video, key, campaign, extraTags = []) {
  const first = line.split('\n')[0].replace(/(^|\s)#[a-z]\S*/gi, '$1').replace(/\s+/g, ' ').trim();   // hashtags out, "#172" stays
  const title = first.length <= 100 ? first : `${first.slice(0, 97).replace(/\s+\S*$/, '')}...`;
  const link = `https://www.playdraft.app/?utm_source=youtube&utm_medium=shorts&utm_campaign=${campaign}`;
  const cta = dayPick(key + 'y', ['play it free here', 'free, no app', 'try it']);
  const text = `${first}\n\n${cta}: ${link}\n\n#shorts #nfl #fantasyfootball`;
  return { game: 'youtube', title, text, video, tags: ['nfl', 'fantasy football', 'nfl trivia', 'football puzzle', ...extraTags] };
}
export function buildYouTube(feed, today) {
  const t = clipBase(feed, today, 'youtube');   // YouTube keeps the regular captions
  if (!t) return null;
  const r = (feed.reels || []).find(x => x.date === today);
  return { ...youtubePost(t.text, t.video, today, r ? r.game : 'handoff'), n: t.n };
}

// TikTok (posted through Zernio, see postTikTok): ?kind=tiktok posts today's
// clip, ?kind=tiktok&what=carousel today's photo carousel (stills of the clip).
// Today's clip and its caption for `where` (tiktok or youtube).
function clipBase(feed, today, where) {
  const r = (feed.reels || []).find(x => x.date === today);
  if (r) return buildGameClip(feed, today, r, where);
  const h = (feed.handoff || []).find(x => x.date === today);
  if (h && h.reel) return { n: h.n, video: `${SITE}/handoff/reels/${h.date}.mp4`, text: handoffClipText(h, where, today) };
  return null;
}
// TikTok auto-posts are paused (Zack, Dec 30 2026): every post sat at 0-1
// views, so the account rests while it's used by hand like a fan's, then one
// phone-filmed video is posted from the app. The pause has no end date: it
// stays on until someone decides from that video's views. Paused days count
// as skipped in the nightly check (no repost, no alert). To resume, set
// TIKTOK_PAUSED_THROUGH in Vercel to "" (or to a last paused date).
const TIKTOK_PAUSED_THROUGH = process.env.TIKTOK_PAUSED_THROUGH ?? '9999-12-31';
export function buildTikTok(feed, today, what) {
  if (TIKTOK_PAUSED_THROUGH && today <= TIKTOK_PAUSED_THROUGH) return null;
  const hashtags = TIKTOK_TAGS;
  const r = (feed.reels || []).find(x => x.date === today);
  // Start/Sit clips show fantasy points, matchups and "beat the House", which
  // TikTok treats as gambling-like: skip them there unless TIKTOK_STARTSIT=1.
  if (r && r.game === 'startsit' && process.env.TIKTOK_STARTSIT !== '1') return null;
  const base = clipBase(feed, today, 'tiktok');
  if (!base) return null;
  const text = `${base.text}\n\n${hashtags}`;
  if (what === 'carousel') {
    const c = (feed.carousels || []).find(x => x.date === today);
    if (!c) return null;
    return { game: 'tiktok', what, n: base.n, text, images: c.images.map(u => `${SITE}${u}`) };
  }
  return { game: 'tiktok', what: 'video', n: base.n, text, video: base.video };
}

// Evening post: a vault card image. Walks the cards biggest line first, one a
// day, only weeks already released as a Start/Sit daily and never today's.
export function buildVault(feed, today) {
  const ssDay = daysBetween(feed.ssLaunch, today);
  const todayWeek = (ssDay % feed.startSit.length) + 1;
  const released = (n) => n <= ssDay && n !== todayWeek;
  const list = (feed.vault || []).filter(v => released(v.n));
  if (!list.length) return null;
  const v = list[daysBetween('2026-12-05', today) % list.length];
  const tag = tagLine([v.team]);
  // Tag goes on the line before the link: the caption ends with the /t/N link.
  const text = tag ? v.caption.replace(/\n\n(playdraft\.app\/t\/\d+)$/, `\n\n${tag}\n$1`) : v.caption;
  return { game: 'vault', topic: 'Fantasy Football', n: v.n, text: withAlso(text, alsoToday(feed, today, 'startsit')), image: `${SITE}/vault/${v.n}.jpg` };
}

export default async function handler(req, res) {
  const deadline = Date.now() + WAIT_BUDGET_MS;
  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, RESEND_API_KEY, ALERT_EMAIL, THREADS_APP_SECRET, THREADS_ACCESS_SECRET, IG_ACCESS_TOKEN } = process.env;
  // The token was first saved in Vercel as THREADS_ACCESS_SECRET. Accept it there
  // too, but only when the value looks like a Threads user token (they start "TH"),
  // so an app secret saved under that name is never sent as a token.
  const THREADS_ACCESS_TOKEN = process.env.THREADS_ACCESS_TOKEN
    || (/^TH[A-Za-z0-9_-]{40,}$/.test(String(THREADS_ACCESS_SECRET || '').trim()) ? String(THREADS_ACCESS_SECRET).trim() : '');
  const dry = String((req.query || {}).dry || '') === '1';
  const kq = String((req.query || {}).kind || '');
  const kind = ['vault', 'reel', 'trivia', 'triviapm', 'tiktok', 'youtube', 'gameclip', 'check'].includes(kq) ? kq : 'teaser';
  const today = etToday();

  let feed;
  try {
    const r = await fetch(`${SITE}/daily/feed.json`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`feed ${r.status}`);
    feed = await r.json();
  } catch (e) {
    return res.status(500).json({ error: `feed: ${e.message}` });
  }
  if (kind === 'check') return check({ res, feed, today, dry, deadline, hasThreads: !!THREADS_ACCESS_TOKEN });
  let post;
  if (kind === 'trivia' || kind === 'triviapm') {
    // No-link question post (scripts/social/trivia.py): something to answer in the replies.
    // triviapm (8pm ET) posts the day's second question, keyed "<date>pm".
    try {
      const r = await fetch(`${SITE}/social/trivia.json`, { cache: 'no-store' });
      const t = r.ok ? (await r.json())[kind === 'triviapm' ? `${today}pm` : today] : null;
      post = t ? { game: 'trivia', topic: 'NFL', text: t.text, poll: t.poll } : null;
    } catch { post = null; }
  } else if (kind === 'gameclip') {
    // Game-day clip (scripts/social/play-clips.mjs --games): someone playing
    // the bonus Handoff for a game kicking off within the next 6.5 hours.
    try {
      const r = await fetch(`${SITE}/social/gameday.json`, { cache: 'no-store' });
      const games = r.ok ? ((await r.json()).games || []) : [];
      const now = Date.now();
      const due = games.filter(g => Date.parse(g.kickoff) > now && Date.parse(g.kickoff) - now <= 6.5 * 3600e3);
      const ready = [];
      for (const g of due) {
        const v = `${SITE}/social/gameday/${g.id}.mp4`;
        const h = await fetch(v, { method: 'HEAD' }).catch(() => null);
        // A missing file comes back as the app page (200 text/html), so check the type too.
        if (h && h.ok && /^video\//.test(h.headers.get('content-type') || '')) ready.push(buildGameDayClip(g, v));
      }
      post = ready.length ? { game: 'gameclip', text: ready[0].text, clips: ready } : null;
    } catch { post = null; }
  } else if (kind === 'youtube') post = buildYouTube(feed, today);
  else if (kind === 'tiktok') post = buildTikTok(feed, today, String((req.query || {}).what || '') === 'carousel' ? 'carousel' : 'video');
  else post = kind === 'vault' ? buildVault(feed, today) : kind === 'reel' ? buildReel(feed, today) : noLink(buildPost(feed, today));
  if (!post) return res.status(200).json({ skipped: 'nothing to post', kind, today });
  if (dry) return res.status(200).json({ today, ...post, chars: post.text.length });

  if (kind === 'gameclip') {
    if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) return res.status(500).json({ error: 'Missing Upstash env' });
  } else if (kind === 'tiktok' || kind === 'youtube') {
    if (!process.env.ZERNIO_API_KEY) return res.status(200).json({ skipped: 'ZERNIO_API_KEY not set', today, preview: post });
    if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) return res.status(500).json({ error: 'Missing Upstash env' });
  } else if (kind === 'reel') {
    if (!IG_ACCESS_TOKEN) return res.status(200).json({ skipped: 'IG_ACCESS_TOKEN not set', today });
    if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) return res.status(500).json({ error: 'Missing Upstash env' });
  } else if (!THREADS_ACCESS_TOKEN) return res.status(200).json({ skipped: 'THREADS_ACCESS_TOKEN not set', tokenUnderOtherName: !!THREADS_ACCESS_SECRET, today, preview: post });
  if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) return res.status(500).json({ error: 'Missing Upstash env' });

  const base = UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
  const redis = async (...cmd) => {
    const r = await fetch(base, { method: 'POST', headers: { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
    if (!r.ok) throw new Error(`upstash ${r.status}`);
    return (await r.json()).result;
  };
  const alert = async (msg, app = 'Threads', details = {}) => {
    if (!RESEND_API_KEY || !ALERT_EMAIL) return;
    const tag = app === 'Threads' ? '' : `${app.toLowerCase()}:`;
    if (!(await redis('SET', `threads:alerted:${tag}${kind}:${today}`, '1', 'NX', 'EX', 2 * 86400))) return;
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'PlayDraft Stats <onboarding@resend.dev>', to: ALERT_EMAIL, subject: `PlayDraft: ${app} ${kind === app.toLowerCase() ? '' : `${kind} `}post failed ${today}`, html: alertHtml(`The ${today} ${app} ${kind === app.toLowerCase() ? '' : `${kind} `}post did not go out. The error from ${app === 'TikTok' || app === 'YouTube' ? 'Zernio (which posts there for us)' : 'Meta'} is below.`, msg, { app, kind, date: today, at: new Date().toISOString(), ...details }) }),
    }).catch(() => {});
  };
  const graph = async (pathAndQuery, method = 'GET') => {
    const r = await fetch(`${GRAPH}${pathAndQuery}`, { method });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`threads ${pathAndQuery.split('?')[0]} ${r.status}: ${JSON.stringify(j.error || j).slice(0, 600)}`);
    return j;
  };

  // A container parked by an earlier run (still processing then) is published
  // first, whatever this run's kind, so a slow Reel goes out within the hour.
  let igRetry = null;
  if (IG_ACCESS_TOKEN) {
    igRetry = await publishPendingInstagram({ redis, envToken: IG_ACCESS_TOKEN, deadline: Math.min(deadline, Date.now() + 60000), alert })
      .catch(async (e) => { await alert(e.message, 'Instagram', { step: 'publish parked container' }).catch(() => {}); return { error: e.message }; });
  }

  if (kind === 'gameclip') {
    // One game per run (each publish waits on Meta's processing): the first
    // due game not posted yet goes to Instagram as a Reel and to TikTok.
    for (const c of post.clips) {
      const igKey = `ig:posted:gameclip:${c.id}`, ttKey = `tiktok:posted:gameclip:${c.id}`, ytKey = `youtube:posted:gameclip:${c.id}`;
      const out = { id: c.id };
      // Instagram gets one Reel a day, at noon (Dec 28 2026: game-day Reels
      // drew 1-11 views and split the account's reach). IG_GAMECLIPS=1 in
      // Vercel turns them back on.
      if (IG_ACCESS_TOKEN && process.env.IG_GAMECLIPS === '1' && !(await redis('GET', igKey))) {
        out.ig = await postInstagram({ redis, key: igKey, today, post: c.ig, envToken: IG_ACCESS_TOKEN, deadline }).catch(async e => { await alert(e.message, 'Instagram', { media: c.ig.video, cid: e.cid }).catch(() => {}); return { error: e.message }; });
      }
      // TikTok gets one clip a day (Zack, Dec 27 2026): game-day clips skip it
      // unless TIKTOK_GAMECLIPS=1 is set in Vercel.
      if (process.env.ZERNIO_API_KEY && process.env.TIKTOK_GAMECLIPS === '1' && !(await redis('GET', ttKey))) {
        out.tiktok = await postTikTok(c.tiktok).then(async r => { await redis('SET', ttKey, String(r.id || 'ok'), 'EX', 4 * 86400); return r; })
          .catch(async e => { await alert(e.message, 'TikTok').catch(() => {}); return { error: e.message }; });
      }
      if (process.env.ZERNIO_API_KEY && !(await redis('GET', ytKey))) {
        out.youtube = await postYouTube(c.youtube).then(async r => { await redis('SET', ytKey, String(r.id || 'ok'), 'EX', 4 * 86400); return r; })
          .catch(async e => { await alert(e.message, 'YouTube').catch(() => {}); return { error: e.message }; });
      }
      if (out.ig || out.tiktok || out.youtube) return res.status(200).json({ ok: true, today, ...out, igRetry });
    }
    return res.status(200).json({ skipped: 'due game clips already posted', today });
  }

  if (kind === 'youtube') {
    const key = `youtube:posted:video:${today}`;
    if (await redis('GET', key)) return res.status(200).json({ skipped: 'already posted today', today });
    try {
      const out = await postYouTube(post);
      await redis('SET', key, String(out.id || 'ok'), 'EX', 3 * 86400);
      return res.status(200).json({ ok: true, today, ...out });
    } catch (e) {
      if (alreadySent(e)) {
        await redis('SET', key, 'duplicate', 'EX', 3 * 86400);
        return res.status(200).json({ skipped: 'already posted today', today });
      }
      await alert(e.message, 'YouTube').catch(() => {});
      return res.status(500).json({ error: e.message, today });
    }
  }

  if (kind === 'tiktok') {
    const key = `tiktok:posted:${post.what}:${today}`;
    if (await redis('GET', key)) return res.status(200).json({ skipped: 'already posted today', today, what: post.what });
    try {
      const out = await postTikTok(post);
      await redis('SET', key, String(out.id || 'ok'), 'EX', 3 * 86400);
      return res.status(200).json({ ok: true, today, ...out });
    } catch (e) {
      if (alreadySent(e)) {
        await redis('SET', key, 'duplicate', 'EX', 3 * 86400);
        return res.status(200).json({ skipped: 'already posted today', today, what: post.what });
      }
      await alert(e.message, 'TikTok').catch(() => {});
      return res.status(500).json({ error: e.message, today });
    }
  }

  let threadsCid = null;
  try {
    // ---- Instagram: the evening vault card and the Handoff card also go to
    // Instagram, each with its own once-a-day guard so a Threads retry never
    // double-posts them. ----
    let ig = null;
    // Handoff days with a reel: Instagram gets the reel at noon instead of the card.
    const igWants = kind === 'vault' || kind === 'reel' || (post.game === 'handoff' && !post.video);
    if ((post.image || post.video) && IG_ACCESS_TOKEN && igWants) {
      const key = kind === 'vault' ? `ig:posted:${today}` : `ig:posted:${post.game}:${today}`;
      ig = await postInstagram({ redis, key, today, post, envToken: IG_ACCESS_TOKEN, deadline }).catch(async (e) => {
        await alert(e.message, 'Instagram', { media: post.video || post.image, cid: e.cid }).catch(() => {});
        return { error: e.message };
      });
    }
    if (igRetry) ig = { ...(ig || {}), retry: igRetry };
    if (kind === 'reel') return res.status(ig && ig.error ? 500 : 200).json({ today, kind, ig });

    if (await redis('GET', `threads:posted:${kind}:${today}`)) return res.status(200).json({ skipped: 'already posted today', today, ig });

    // ---- token: stored long-lived token, else bootstrap from env ----
    let stored = null;
    try { stored = JSON.parse((await redis('GET', 'threads:token')) || 'null'); } catch {}
    if (!stored || stored.seed !== THREADS_ACCESS_TOKEN.slice(-12)) {
      // New or changed env token: try to make it long-lived. If it already
      // is one, the exchange fails and we keep it as-is.
      let token = THREADS_ACCESS_TOKEN;
      if (THREADS_APP_SECRET) {
        try {
          const ex = await graph(`/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(THREADS_APP_SECRET)}&access_token=${encodeURIComponent(token)}`);
          if (ex.access_token) token = ex.access_token;
        } catch {}
      }
      stored = { token, at: Date.now(), seed: THREADS_ACCESS_TOKEN.slice(-12) };
      await redis('SET', 'threads:token', JSON.stringify(stored));
    }
    if (Date.now() - stored.at > 30 * DAY) {
      const rf = await graph(`/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(stored.token)}`);
      if (rf.access_token) {
        stored = { ...stored, token: rf.access_token, at: Date.now() };
        await redis('SET', 'threads:token', JSON.stringify(stored));
      }
    }
    const tok = encodeURIComponent(stored.token);

    // ---- publish: create container, then publish it ----
    if (!(await redis('SET', `threads:posted:${kind}:${today}`, 'pending', 'NX', 'EX', 3 * 86400))) {
      return res.status(200).json({ skipped: 'already posted today', today });
    }
    let id;
    try {
      // One topic tag per post puts it in that topic's feed (Threads' version of a hashtag).
      const tag = post.topic ? `&topic_tag=${encodeURIComponent(post.topic)}` : '';
      // Handoff days post the reel as a Threads video; if Meta hasn't finished
      // processing it in ~24s, fall back to the card image so the post still goes out.
      let c = null;
      if (post.video) {
        // Give the video up to 90s to process; else post the card image.
        try {
          const v = await graph(`/me/threads?media_type=VIDEO&video_url=${encodeURIComponent(post.video)}&text=${encodeURIComponent(post.text)}${tag}&access_token=${tok}`, 'POST');
          await waitFinished(() => graph(`/${encodeURIComponent(v.id)}?fields=status,error_message&access_token=${tok}`), { deadline: Math.min(deadline, Date.now() + 90000), label: 'threads video' });
          c = v;
        } catch {}
      }
      const extra = post.poll ? `&poll_attachment=${encodeURIComponent(JSON.stringify(post.poll))}` : post.link ? `&link_attachment=${encodeURIComponent(post.link)}` : '';
      if (!c) c = post.image
        ? await graph(`/me/threads?media_type=IMAGE&image_url=${encodeURIComponent(post.image)}&text=${encodeURIComponent(post.text)}${tag}&access_token=${tok}`, 'POST')
        : await graph(`/me/threads?media_type=TEXT&text=${encodeURIComponent(post.text)}${extra}${tag}&access_token=${tok}`, 'POST');
      // Every container (text ones too) is processed asynchronously: publish
      // only once it reports FINISHED, retrying if Meta still says not ready.
      threadsCid = c.id;
      let pub;
      try {
        pub = await threadsPublish({ graph, tok, id: c.id, deadline, label: 'threads' });
      } catch (e) {
        // Meta sometimes refuses the link card at publish time ("invalid link
        // attachment", subcode 4279047; Dec 19 2026). Post the same text with
        // the link written out instead, so the teaser still goes out.
        if (!(post.link && !post.poll && !post.image && /4279047|invalid link/i.test(e.message))) throw e;
        const short = textLink(post);
        const c2 = await graph(`/me/threads?media_type=TEXT&text=${encodeURIComponent(`${post.text} ${short}`)}${tag}&access_token=${tok}`, 'POST');
        threadsCid = c2.id;
        pub = await threadsPublish({ graph, tok, id: c2.id, deadline, label: 'threads (link in text)' });
      }
      id = pub.id;
    } catch (e) {
      await redis('DEL', `threads:posted:${kind}:${today}`); // let a later run retry
      throw e;
    }
    await redis('SET', `threads:posted:${kind}:${today}`, String(id), 'EX', 3 * 86400);
    await redis('HSET', 'threads:log', `${kind}:${today}`, JSON.stringify({ id, game: post.game, n: post.n }));
    return res.status(200).json({ ok: true, today, id, game: post.game, ig });
  } catch (e) {
    await alert(e.message, 'Threads', { cid: threadsCid, media: post.video || post.image }).catch(() => {});
    return res.status(500).json({ error: e.message, today });
  }
}

// ?kind=check: see lib/deliveries.js.
async function check({ res, feed, today, dry, deadline, hasThreads }) {
  const { UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN, RESEND_API_KEY, ALERT_EMAIL, IG_ACCESS_TOKEN, ZERNIO_API_KEY } = process.env;
  if (!UPSTASH_REDIS_REST_URL || !UPSTASH_REDIS_REST_TOKEN) return res.status(500).json({ error: 'Missing Upstash env' });
  const redis = async (...cmd) => {
    const r = await fetch(UPSTASH_REDIS_REST_URL.replace(/\/+$/, ''), { method: 'POST', headers: { Authorization: `Bearer ${UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
    if (!r.ok) throw new Error(`upstash ${r.status}`);
    return (await r.json()).result;
  };
  const email = async (subject, html) => {
    if (!RESEND_API_KEY || !ALERT_EMAIL) return;
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'PlayDraft Stats <onboarding@resend.dev>', to: ALERT_EMAIL, subject, html }),
    });
  };
  try {
    const t = await fetch(`${SITE}/social/trivia.json`, { cache: 'no-store' });
    const trivia = t.ok ? await t.json().catch(() => null) : null;
    const reel = buildReel(feed, today);
    const tiktok = buildTikTok(feed, today, 'video');
    const expected = expectedPosts({
      today, trivia, reel, tiktok,
      tiktokSkipped: !!reel && !tiktok,   // Start/Sit days and paused days stay off TikTok on purpose
      youtube: buildYouTube(feed, today), vault: buildVault(feed, today),
      has: { threads: hasThreads, instagram: !!IG_ACCESS_TOKEN, zernio: !!ZERNIO_API_KEY },
    });
    return res.status(200).json(await runCheck({ expected, redis, site: SITE, today, deadline, dry, email }));
  } catch (e) {
    return res.status(500).json({ error: e.message, today });
  }
}

async function igClient({ redis, envToken }) {
  // Instagram-login tokens (IG...) use graph.instagram.com and /me; Facebook
  // system-user tokens (EAA...) from the Unified login setup use
  // graph.facebook.com with the IG user id, and never expire.
  const igToken = /^IG/.test(envToken);
  const host = igToken ? IG_GRAPH : FB_GRAPH;
  const me = igToken ? 'me' : IG_USER_ID;
  const call = async (pathAndQuery, method = 'GET') => {
    const r = await fetch(`${host}${pathAndQuery}`, { method });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(`instagram ${pathAndQuery.split('?')[0]} ${r.status}: ${JSON.stringify(j.error || j).slice(0, 600)}`);
    return j;
  };
  // Token: dashboard tokens are long-lived (60 days); renew every ~30 days.
  let stored = null;
  try { stored = JSON.parse((await redis('GET', 'ig:token')) || 'null'); } catch {}
  if (!stored || stored.seed !== envToken.slice(-12)) {
    stored = { token: envToken, at: Date.now(), seed: envToken.slice(-12) };
    await redis('SET', 'ig:token', JSON.stringify(stored));
  }
  if (igToken && Date.now() - stored.at > 30 * DAY) {
    const rf = await call(`/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(stored.token)}`);
    if (rf.access_token) {
      stored = { ...stored, token: rf.access_token, at: Date.now() };
      await redis('SET', 'ig:token', JSON.stringify(stored));
    }
  }
  const tok = encodeURIComponent(stored.token);
  // Publish a container only once Meta reports it FINISHED (Reels can take
  // minutes), retrying while media_publish answers "Media ID is not
  // available" (9007 / 2207027). Throws StillProcessing at the deadline.
  const publish = async (cid, deadline) => {
    await waitFinished(() => call(`/${encodeURIComponent(cid)}?fields=status_code,status&access_token=${tok}`), { deadline, label: 'instagram' });
    return publishWhenReady(() => call(`/${me}/media_publish?creation_id=${encodeURIComponent(cid)}&access_token=${tok}`, 'POST'), { deadline, label: 'instagram' });
  };
  return { call, me, tok, publish };
}

// Parked containers: Upstash hash ig:parked, field = the post's once-a-day
// key, value {cid, date, key, at}. A container is publishable for 24 hours.
const PARKED = 'ig:parked';

// Music (Zack, Dec 28 2026): the clip keeps its own game sounds (taps, key
// clicks, chime) and a currently trending licensed track plays under them,
// on Instagram Reels and TikTok videos. The track rotates daily among the
// top 10 of each app's trending list for third-party use. If no list or
// track works, the clip posts with its own sound only. CLIP_MUSIC=0 in
// Vercel turns music off.
const musicOn = () => process.env.CLIP_MUSIC !== '0';
const MUSIC_VOL = 40, CLIP_VOL = 100;
function pickByDay(list, today, n = 10) {
  if (!list || !list.length) return null;
  const h = [...String(today)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  return list[h % Math.min(n, list.length)];
}

async function postInstagram({ redis, key, today, post, envToken, deadline }) {
  if (await redis('GET', key)) return { skipped: 'already posted today' };
  const { call, me, tok, publish } = await igClient({ redis, envToken });
  if (!(await redis('SET', key, 'pending', 'NX', 'EX', 3 * 86400))) return { skipped: 'already posted today' };
  let cid = null;
  try {
    const media = post.video
      ? `media_type=REELS&video_url=${encodeURIComponent(post.video)}&share_to_feed=true&thumb_offset=1000`
      : `image_url=${encodeURIComponent(post.image)}`;
    const caption = post.hashtags ? igCaption(post.text).replace(/#fantasyfootball #nfl$/, post.hashtags) : igCaption(post.text);
    // Trending track under the Reel's own sound (Audio API: Facebook-login
    // tokens only, so not for IG... tokens).
    let audio = '', track = null;
    if (post.video && musicOn() && !/^IG/.test(envToken)) {
      try {
        const a = await call(`/ig_audio?audio_type=music&user_id=${me}&access_token=${tok}`);
        track = pickByDay(a.audio, today);
        if (track) audio = `&audio_configuration=${encodeURIComponent(JSON.stringify({ audio_id: String(track.audio_id), audio_volume: MUSIC_VOL, video_volume: CLIP_VOL }))}`;
      } catch (e) { console.log('ig_audio', e.message); }
    }
    const create = extra => call(`/${me}/media?${media}${extra}&caption=${encodeURIComponent(caption)}&access_token=${tok}`, 'POST');
    let c;
    try { c = await create(audio); } catch (e) {
      if (!audio) throw e;
      console.log('ig reel with audio failed, posting with its own sound', e.message);
      audio = ''; track = null; c = await create('');
    }
    cid = c.id;
    const pub = await publish(cid, deadline);
    await redis('SET', key, String(pub.id), 'EX', 3 * 86400);
    return { ok: true, id: pub.id, ...(track ? { music: `${track.title || ''} - ${track.display_artist || ''}` } : {}) };
  } catch (e) {
    if (cid && e instanceof StillProcessing) {
      // Not a failure: Meta is still processing. Keep the once-a-day key
      // claimed (so no second container is made) and let the next run publish
      // this one.
      await redis('SET', key, 'processing', 'EX', 23 * 3600);
      await redis('HSET', PARKED, key, JSON.stringify({ cid, date: today, key, at: Date.now() }));
      return { processing: true, cid, note: e.message };
    }
    await redis('DEL', key);
    e.cid = cid;
    throw e;
  }
}

// Publishes every parked container that has finished processing. One that
// ends in ERROR/EXPIRED, or is still unpublished after 23 hours, is dropped,
// its once-a-day key freed so the next scheduled run tries fresh, and an
// alert goes out.
async function publishPendingInstagram({ redis, envToken, deadline, alert }) {
  // Containers parked by the old single-slot version (key ig:pending).
  try {
    const old = JSON.parse((await redis('GET', 'ig:pending')) || 'null');
    if (old && old.cid) await redis('HSET', PARKED, old.key || `ig:posted:${old.date}`, JSON.stringify({ ...old, key: old.key || `ig:posted:${old.date}`, at: Date.now() }));
    if (old) await redis('DEL', 'ig:pending');
  } catch {}
  const all = (await redis('HGETALL', PARKED)) || [];
  if (!all.length) return null;
  const { publish } = await igClient({ redis, envToken });
  const out = [];
  for (let i = 0; i < all.length; i += 2) {
    let p = null;
    try { p = JSON.parse(all[i + 1]); } catch {}
    const key = all[i];
    if (!p || !p.cid) { await redis('HDEL', PARKED, key); continue; }
    const posted = await redis('GET', key);
    if (posted && posted !== 'processing' && posted !== 'pending') { await redis('HDEL', PARKED, key); out.push({ key, skipped: 'already posted' }); continue; }
    try {
      const pub = await publish(p.cid, deadline);
      await redis('SET', key, String(pub.id), 'EX', 3 * 86400);
      await redis('HDEL', PARKED, key);
      out.push({ key, ok: true, id: pub.id, parkedOn: p.date });
    } catch (e) {
      const stale = Date.now() - (p.at || 0) > 23 * 3600e3;
      if (e instanceof StillProcessing && !stale) { out.push({ key, processing: true }); continue; }
      await redis('HDEL', PARKED, key);
      await redis('DEL', key);
      if (alert) await alert(stale ? `container ${p.cid} never finished processing within 23 hours (last: ${e.message})` : e.message, 'Instagram', { step: 'publish parked container', cid: p.cid, key, parkedOn: p.date }).catch(() => {});
      out.push({ key, error: e.message });
    }
  }
  return out;
}

// ---- TikTok through Zernio ----
// TikTok's own Content Posting API only lets unaudited apps post privately,
// and its audit refuses tools that post to your own account, so PlayDraft
// posts through Zernio (an approved TikTok partner; free tier, Zack's pick
// Dec 17 2026). ZERNIO_API_KEY in Vercel; ZERNIO_TIKTOK_ACCOUNT_ID is
// optional (else the first connected TikTok account). Zernio fetches the
// media from our URLs and publishes it publicly right away.
const ZERNIO = 'https://zernio.com/api/v1';
async function zernio(pathAndQuery, body) {
  const r = await fetch(`${ZERNIO}${pathAndQuery}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.ZERNIO_API_KEY}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    // A 207 from /posts ("All platforms failed") hides the real reason in
    // post.platforms[].errorMessage / errorCategory: put those in the error.
    const p = j.post || j;
    const why = (p.platforms || []).filter(x => x.status === 'failed' || x.errorMessage)
      .map(x => `${x.platform}: ${x.errorMessage || 'failed'}${x.errorCategory ? ` (${x.errorCategory}${x.errorSource ? `, from ${x.errorSource}` : ''})` : ''}`).join('; ');
    const id = p._id || p.id;
    throw new Error(`zernio ${pathAndQuery.split('?')[0]} ${r.status}: ${JSON.stringify(j.error || j.message || j).slice(0, 300)}${why ? ` | ${why}` : ''}${id ? ` | Zernio post ${id}` : ''}`);
  }
  return j;
}
// Zernio's 409: this exact post is already up or on its way (an overlapping run
// sent it), so it is not a failure.
const alreadySent = (e) => /\/posts 409: .*exact content is already/.test(e.message);
async function zernioAccount(platform, envId) {
  if (envId) return envId;
  const a = await zernio(`/accounts?platform=${platform}`);
  const acct = (a.accounts || []).find(x => x.platform === platform && x.isActive !== false);
  if (!acct) throw new Error(`zernio: no ${platform} account connected`);
  return acct._id;
}
// YouTube Short: vertical video under 3 min is published as a Short. Public,
// not made for kids (Zack, Dec 18), category 20 (Gaming).
export async function postYouTube(post) {
  const accountId = await zernioAccount('youtube', process.env.ZERNIO_YOUTUBE_ACCOUNT_ID);
  const res = await zernio('/posts', {
    content: post.text,
    mediaItems: [{ type: 'video', url: post.video }],
    platforms: [{ platform: 'youtube', accountId, platformSpecificData: { title: post.title, visibility: 'public', madeForKids: false, categoryId: '20' } }],
    tags: post.tags,
    publishNow: true,
  });
  const p = res.post || res;
  return { id: p._id || p.id, status: p.status, title: post.title, n: post.n };
}
function tiktokMusic() {
  const id = (process.env.ZERNIO_TIKTOK_MUSIC_ID || '').trim();
  return id ? { musicSoundInfo: { musicSoundId: id } } : { autoAddMusic: true, auto_add_music: true };
}
// A trending Commercial Music Library track for a video post, laid under the
// clip's own sound. Null when music is off or the chart can't be read
// (Zernio needs the account connected through TikTok for Business).
async function tiktokVideoMusic(accountId, today) {
  if (!musicOn()) return null;
  try {
    const r = await zernio(`/accounts/${accountId}/tiktok/commercial-music?countryCode=US`);
    const tracks = (r.tracks || []).slice().sort((a, b) => (a.rank || 99) - (b.rank || 99));
    const t = pickByDay(tracks, today);
    const id = t && ((t.clip && t.clip.id) || t.id);
    return id ? { name: `${t.name || ''} - ${t.artist || ''}`, settings: { musicSoundInfo: { musicSoundId: String(id), musicSoundVolume: MUSIC_VOL }, videoOriginalSoundVolume: CLIP_VOL } } : null;
  } catch (e) { console.log('tiktok music', e.message); return null; }
}
export async function postTikTok(post) {
  const accountId = await zernioAccount('tiktok', process.env.ZERNIO_TIKTOK_ACCOUNT_ID);
  const common = { privacy_level: 'PUBLIC_TO_EVERYONE', allow_comment: true, content_preview_confirmed: true, express_consent_given: true };
  const body = post.what === 'carousel'
    ? {
      // Photo posts: `content` becomes the 90-char title; the caption is `description`.
      // TikTok now rejects photo posts without a music track (Dec 20 2026).
      // Set ZERNIO_TIKTOK_MUSIC_ID (an id from GET /v1/accounts/{id}/tiktok/commercial-music)
      // to pin one track; otherwise Zernio attaches a trending Commercial Music track.
      content: post.text.split('\n')[0].replace(/#\S+/g, '').trim().slice(0, 90),
      mediaItems: post.images.map(url => ({ type: 'image', url })),
      platforms: [{ platform: 'tiktok', accountId }],
      tiktokSettings: { ...common, media_type: 'photo', photo_cover_index: 0, description: post.text, ...tiktokMusic() },
      publishNow: true,
    }
    : {
      content: post.text,
      mediaItems: [{ type: 'video', url: post.video }],
      platforms: [{ platform: 'tiktok', accountId }],
      tiktokSettings: { ...common, allow_duet: true, allow_stitch: true },
      publishNow: true,
    };
  const music = post.what === 'carousel' ? null : await tiktokVideoMusic(accountId, new Date().toISOString().slice(0, 10));
  if (music) Object.assign(body.tiktokSettings, music.settings);
  let res, musicNote = music ? music.name : null;
  try { res = await zernio('/posts', body); } catch (e) {
    if (!music) throw e;
    // The track was refused: post with the clip's own sound instead.
    delete body.tiktokSettings.musicSoundInfo; delete body.tiktokSettings.videoOriginalSoundVolume;
    musicNote = `refused, posted without: ${e.message.slice(0, 160)}`;
    res = await zernio('/posts', body);
  }
  const p = res.post || res;
  return { id: p._id || p.id, status: p.status, what: post.what, n: post.n, music: musicNote };
}
