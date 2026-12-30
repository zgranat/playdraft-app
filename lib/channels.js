// Growth channels: which first-touch sources (utm_source[/utm_content],
// referring site, or "direct", see captureSource in src/App.js) belong to
// which channel, and a per-day rollup of each channel's funnel. Used by the
// /stats feed (lib/statsFeed.js), the Channels section of public/stats.html,
// the daily stats email (api/daily-stats.js) and the Analyst's artifact.
// Android apps send their package name as the referrer (com.reddit.frontpage,
// com.google.android.googlequicksearchbox, com.instagram.barcelona = Threads).
//
// Order matters: the first match wins.
export const CHANNELS = [
  // Threads: daily teaser/trivia posts (utm_source=threads), vault cards
  // (/t/<n> -> threads/vault), game-day posts (/g/<id> -> gameday), and
  // taps on links from the Threads app (referrer threads.net / threads.com).
  { id: 'threads', name: 'Threads', re: /^(threads|gameday|l\.threads|com\.instagram\.barcelona)/ },
  { id: 'instagram', name: 'Instagram', re: /^(instagram|ig$|ig\/|l\.instagram|com\.instagram\.android)/ },
  { id: 'tiktok', name: 'TikTok', re: /^(tiktok|zernio|vm\.tiktok|com\.zhiliaoapp|com\.ss\.android)/ },
  { id: 'discord', name: 'Discord bot', re: /^(discord|ptb\.discord|canary\.discord|com\.discord)/ },
  // Reddit team posts (/t/<team> -> reddit/team-<team>) and reddit referrers.
  { id: 'reddit', name: 'Reddit', re: /^(reddit|old\.reddit|out\.reddit|new\.reddit|com\.reddit)/ },
  // Daily-game directories, each with its own utm_source (or its referrer).
  { id: 'directories', name: 'Game directories', re: /^(dledb|dlesgg|dles\.gg|dles|thewordfinder|sportsdle|dlehunt)/ },
  // Google: the SEO puzzle pages (utm_source=google) and organic search.
  { id: 'google', name: 'Google & search', re: /^(google|com\.google|bing|duckduckgo|yahoo|ecosia|search|brave|yandex|baidu)/ },
  // Typed the address printed on a finished Handoff card (/<team>, /handoff).
  { id: 'screenshots', name: 'Route screenshots', re: /^screenshot/ },
  { id: 'shares', name: 'Friend shares', re: /^share/ },
  { id: 'calendar', name: 'Calendar reminder', re: /^calendar/ },
  { id: 'direct', name: 'Direct', re: /^(direct|unknown)$/ },
  { id: 'other', name: 'Other', re: /./ },
];

export const channelOf = (src) => {
  const s = String(src || 'unknown').toLowerCase();
  return (CHANNELS.find(c => c.re.test(s)) || CHANNELS[CHANNELS.length - 1]).id;
};

export const BY_CHANNEL_FROM = '2026-12-19';

const blank = () => ({ new: 0, ret: 0, starts: 0, fin: 0, back1: 0, back3: 0 });

// One day row of the feed -> { <channel id>: {new, ret, starts, fin, back1, back3} }.
//   new    first-time visitors whose first touch was this channel
//   ret    returning visitors (any earlier first touch on this channel)
//   starts / fin  game starts / finishes by players from this channel
//          (one per player per game per day)
//   back1  of this day's first-time visitors, came back the next day
//   back3  of this day's first-time visitors, came back within 3 days
// starts and back1 are tracked from Dec 19, 2026 (BY_CHANNEL_FROM); days
// before that have no data for them, so the page shows a dash, not a zero.
export function channelDay(d) {
  const out = {};
  const add = (src, field, v) => { const c = channelOf(src); (out[c] = out[c] || blank())[field] += Number(v) || 0; };
  Object.entries(d.srcNew || {}).forEach(([s, v]) => add(s, 'new', v));
  Object.entries(d.srcReturning || {}).forEach(([s, v]) => add(s, 'ret', v));
  // Finish and start hashes are keyed "<game>|<source>".
  const srcOf = k => k.split('|').slice(1).join('|') || 'unknown';
  Object.entries(d.srcFinish || {}).forEach(([k, v]) => add(srcOf(k), 'fin', v));
  Object.entries(d.srcStart || {}).forEach(([k, v]) => add(srcOf(k), 'starts', v));
  Object.entries(d.back1 || {}).forEach(([s, v]) => add(s, 'back1', v));
  Object.entries(d.back3 || {}).forEach(([s, v]) => add(s, 'back3', v));
  return out;
}
