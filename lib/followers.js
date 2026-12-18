// Follower counts for the social accounts, saved once a day by the daily
// stats cron (api/daily-stats.js) so the /stats Channels section can show
// followers next to the traffic each account sends.
//
// Stored in the Upstash hash followers:log, field <ET date>, value JSON
// {threads, instagram}; no expiry (one small field a day). A count that
// can't be read (token missing, or the token lacks the insights permission)
// is left out rather than saved as 0.
const THREADS = 'https://graph.threads.net/v1.0';
const IG_GRAPH = 'https://graph.instagram.com/v23.0';
const FB_GRAPH = 'https://graph.facebook.com/v23.0';
export const FOLLOWERS_KEY = 'followers:log';

async function getJson(url) {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(`${r.status} ${JSON.stringify(j.error || j).slice(0, 200)}`);
  return j;
}

async function threadsFollowers(pipe) {
  // api/threads-post.js keeps the long-lived Threads token in threads:token.
  let tok = '';
  try { tok = (JSON.parse((await pipe([['GET', 'threads:token']]))[0] || 'null') || {}).token || ''; } catch {}
  if (!tok) return null;
  const j = await getJson(`${THREADS}/me/threads_insights?metric=followers_count&access_token=${encodeURIComponent(tok)}`);
  const m = (j.data || []).find(x => x.name === 'followers_count');
  const v = m && (m.total_value ? m.total_value.value : (m.values || [])[0] && m.values[0].value);
  return Number.isFinite(Number(v)) ? Number(v) : null;
}

async function instagramFollowers() {
  const tok = process.env.IG_ACCESS_TOKEN;
  if (!tok) return null;
  // Same token rules as api/threads-post.js igClient: IG... tokens use
  // graph.instagram.com/me, Facebook tokens use the IG user id.
  const url = /^IG/.test(tok)
    ? `${IG_GRAPH}/me?fields=followers_count&access_token=${encodeURIComponent(tok)}`
    : `${FB_GRAPH}/${process.env.IG_USER_ID || '17841424730982363'}?fields=followers_count&access_token=${encodeURIComponent(tok)}`;
  const v = (await getJson(url)).followers_count;
  return Number.isFinite(Number(v)) ? Number(v) : null;
}

// Read both counts and save them under today's date. Best effort: returns
// what it got plus any errors, and never throws.
export async function snapshotFollowers(pipe, day) {
  const out = {}, errors = {};
  await Promise.all([
    threadsFollowers(pipe).then(v => { if (v !== null) out.threads = v; }).catch(e => { errors.threads = String(e.message || e).slice(0, 200); }),
    instagramFollowers().then(v => { if (v !== null) out.instagram = v; }).catch(e => { errors.instagram = String(e.message || e).slice(0, 200); }),
  ]);
  if (Object.keys(out).length) {
    try { await pipe([['HSET', FOLLOWERS_KEY, day, JSON.stringify(out)]]); } catch {}
  }
  return { ...out, errors };
}

// { <date>: {threads, instagram} } for every saved day.
export async function readFollowers(pipe) {
  const arr = (await pipe([['HGETALL', FOLLOWERS_KEY]]))[0] || [];
  const out = {};
  for (let i = 0; i + 1 < arr.length; i += 2) { try { out[arr[i]] = JSON.parse(arr[i + 1]); } catch {} }
  return out;
}
