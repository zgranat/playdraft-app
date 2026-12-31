// Social account numbers for the /stats Channels section and the daily
// email: followers, plus yesterday's views and engagement, for Threads,
// Instagram and TikTok (via Zernio). Read once a day by the daily stats cron
// (api/daily-stats.js) and saved in the Upstash hash social:log, field
// <ET date of the day measured>, no expiry (one small field a day):
//   { threads:   {followers, views, likes, replies, reposts, quotes},
//     instagram: {followers, views, reach, likes, comments, shares, saves},
//     tiktok:    {followers, views, likes, comments, shares} }
// Followers are read the next morning, so they are the count at the end of
// that day. Anything an API won't give (missing token, missing insights
// permission, plan without analytics) is left out, never saved as 0; the
// reason is returned in errors so the cron's JSON shows it.
const THREADS = 'https://graph.threads.net/v1.0';
const IG_GRAPH = 'https://graph.instagram.com/v23.0';
const FB_GRAPH = 'https://graph.facebook.com/v23.0';
const ZERNIO = 'https://zernio.com/api/v1';
export const SOCIAL_KEY = 'social:log';

async function getJson(url, headers) {
  const r = await fetch(url, headers ? { headers } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`${r.status} ${JSON.stringify(j.error || j).slice(0, 200)}`);
  return j;
}
const num = v => (Number.isFinite(Number(v)) ? Number(v) : undefined);
const clean = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// Unix seconds of midnight Eastern at the start of <day> (YYYY-MM-DD).
function etMidnight(day) {
  const noonUtc = new Date(`${day}T12:00:00Z`);
  const off = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })
    .formatToParts(noonUtc).find(p => p.type === 'timeZoneName').value;   // "GMT-5"
  const h = Number((off.match(/GMT([+-]\d+)/) || [, '-5'])[1]);
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000) - h * 3600;
}

// Insights responses: {data:[{name, total_value:{value}} | {name, values:[{value}]}]}.
const readMetrics = j => Object.fromEntries((j.data || []).map(m => [m.name,
  m.total_value ? num(m.total_value.value) : (m.values || []).reduce((a, x) => a + (Number(x.value) || 0), 0)]));

async function threads(pipe, day, next) {
  // api/threads-post.js keeps the long-lived Threads token in threads:token.
  let tok = '';
  try { tok = (JSON.parse((await pipe([['GET', 'threads:token']]))[0] || 'null') || {}).token || ''; } catch {}
  if (!tok) throw new Error('no token');
  const q = `access_token=${encodeURIComponent(tok)}`;
  const [eng, fol] = await Promise.all([
    getJson(`${THREADS}/me/threads_insights?metric=views,likes,replies,reposts,quotes&since=${etMidnight(day)}&until=${etMidnight(next)}&${q}`),
    getJson(`${THREADS}/me/threads_insights?metric=followers_count&${q}`),
  ]);
  const m = { ...readMetrics(eng), ...readMetrics(fol) };
  return clean({ followers: num(m.followers_count), views: num(m.views), likes: num(m.likes), replies: num(m.replies), reposts: num(m.reposts), quotes: num(m.quotes) });
}

async function instagram(day, next) {
  const tok = process.env.IG_ACCESS_TOKEN;
  if (!tok) throw new Error('no token');
  // Same token rules as api/threads-post.js igClient: IG... tokens use
  // graph.instagram.com/me, Facebook tokens use the IG user id.
  const igLogin = /^IG/.test(tok);
  const host = igLogin ? IG_GRAPH : FB_GRAPH;
  const me = igLogin ? 'me' : (process.env.IG_USER_ID || '17841424730982363');
  const q = `access_token=${encodeURIComponent(tok)}`;
  const out = {};
  const fol = await getJson(`${host}/${me}?fields=followers_count&${q}`);
  out.followers = num(fol.followers_count);
  try {
    const ins = await getJson(`${host}/${me}/insights?metric=views,reach,likes,comments,shares,saves&period=day&metric_type=total_value&since=${etMidnight(day)}&until=${etMidnight(next)}&${q}`);
    Object.assign(out, readMetrics(ins));
  } catch (e) { out._err = String(e.message || e); }
  return out;
}

// Read-only check of the Instagram key for /api/daily-stats?feed=1&ig=1 (needs
// the stats key): can it read followers, read yesterday's views, and publish?
// GETs only: posts nothing, saves nothing, emails nothing, never returns the key.
// The publishing-limit read needs the same permission as posting does.
export async function checkInstagram(day) {
  const tok = process.env.IG_ACCESS_TOKEN || '';
  if (!tok) return { error: 'IG_ACCESS_TOKEN not set' };
  const igLogin = /^IG/.test(tok);
  const host = igLogin ? IG_GRAPH : FB_GRAPH;
  const me = igLogin ? 'me' : (process.env.IG_USER_ID || '17841424730982363');
  const q = `access_token=${encodeURIComponent(tok)}`;
  const next = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const get = (path) => getJson(`${host}/${path}${path.includes('?') ? '&' : '?'}${q}`)
    .catch(e => ({ error: String(e.message || e).split(tok).join('[key]') }));
  const [account, views, publishing, permissions] = await Promise.all([
    get(`${me}?fields=username,followers_count`),
    get(`${me}/insights?metric=views,reach&period=day&metric_type=total_value&since=${etMidnight(day)}&until=${etMidnight(next)}`).then(j => (j.error ? j : readMetrics(j))),
    get(`${me}/content_publishing_limit?fields=quota_usage,config`),
    igLogin ? null : get('me/permissions').then(j => (j.error ? j : (j.data || []).map(p => `${p.permission}: ${p.status}`))),
  ]);
  return { day, login: igLogin ? 'instagram' : 'facebook', account, views, publishing, permissions };
}

async function tiktok(day) {
  const key = process.env.ZERNIO_API_KEY;
  if (!key) throw new Error('no key');
  const headers = { Authorization: `Bearer ${key}` };
  let accountId = process.env.ZERNIO_TIKTOK_ACCOUNT_ID;
  if (!accountId) {
    const a = await getJson(`${ZERNIO}/accounts?platform=tiktok`, headers);
    const acct = (a.accounts || a.data || [])[0];
    accountId = acct && (acct._id || acct.id);
    if (!accountId) throw new Error('no TikTok account in Zernio');
  }
  const j = await getJson(`${ZERNIO}/analytics/tiktok/account-insights?accountId=${encodeURIComponent(accountId)}&metrics=follower_count,video_views,likes,comments,shares&metricType=total_value&fromDate=${day}&toDate=${day}`, headers);
  const m = j.metrics || {};
  const t = k => (m[k] ? num(m[k].total) : undefined);
  return clean({ followers: t('follower_count'), views: t('video_views'), likes: t('likes'), comments: t('comments'), shares: t('shares') });
}

// Measure <day> (normally yesterday, ET) and save it. Never throws.
export async function snapshotSocial(pipe, day) {
  const next = new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const row = {}, errors = {};
  const run = (name, p) => p.then(v => {
    if (v && v._err) { errors[name] = v._err.slice(0, 200); delete v._err; }
    const c = clean(v || {}); if (Object.keys(c).length) row[name] = c;
  }).catch(e => { errors[name] = String(e.message || e).slice(0, 200); });
  await Promise.all([run('threads', threads(pipe, day, next)), run('instagram', instagram(day, next)), run('tiktok', tiktok(day))]);
  if (Object.keys(row).length) {
    try { await pipe([['HSET', SOCIAL_KEY, day, JSON.stringify(row)]]); } catch {}
  }
  return { ...row, errors };
}

// { <date>: {threads, instagram, tiktok} } for every saved day.
export async function readSocial(pipe) {
  const arr = (await pipe([['HGETALL', SOCIAL_KEY]]))[0] || [];
  const out = {};
  for (let i = 0; i + 1 < arr.length; i += 2) { try { out[arr[i]] = JSON.parse(arr[i + 1]); } catch {} }
  return out;
}
