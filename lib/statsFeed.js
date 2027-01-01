// JSON feed for the stats dashboard at /stats (public/stats.html). Served by
// api/daily-stats.js at /api/daily-stats?feed=1, because Vercel
// Hobby allows only 12 functions and that limit is already reached.
//
// GET with header x-stats-key (or ?key=) equal to statsKey()
// (lib/metrics.js). The daily stats email links to the page with the key.
// Returns one row per day, oldest first: the last 44 days from the live keys
// (today included, marked partial) plus any older days from the permanent
// snapshots. Each call also refreshes the snapshots of finished days, so the
// history keeps growing even if the daily cron misses a run.
import { statsKey, DAU_GOAL, LIVE_DAYS, etDay, upstash, liveDays, saveSnapshots, snapshotDays, allSnapshotDates, readFeedback } from './metrics.js';
import { CHANNELS, BY_CHANNEL_FROM, channelDay } from './channels.js';
import { readSocial, checkInstagram } from './social.js';
import { gameMix } from './gameMix.js';
import { times } from './times.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const want = statsKey();
  if (!want) return res.status(503).json({ error: 'not configured' });
  const got = req.headers['x-stats-key'] || (req.query || {}).key || '';
  if (got !== want) return res.status(401).json({ error: 'bad key' });

  // &ig=1: read-only check of the Instagram key (lib/social.js).
  if (String((req.query || {}).ig || '') === '1') return res.status(200).json(await checkInstagram(etDay(1)));

  const pipe = upstash();
  if (!pipe) return res.status(500).json({ error: 'Upstash not configured' });

  try {
    // &mix=1: 3-day return by which games a player opened that day (lib/gameMix.js).
    if (String((req.query || {}).mix || '') === '1') return res.status(200).json(await gameMix(pipe));
    // &times=1: Handoff solve and link times (lib/times.js).
    if (String((req.query || {}).times || '') === '1') return res.status(200).json(await times(pipe, req.query || {}));

    const today = etDay(0);
    const liveDates = Array.from({ length: LIVE_DAYS }, (_, i) => etDay(LIVE_DAYS - 1 - i));
    const live = await liveDays(pipe, liveDates);
    await saveSnapshots(pipe, live, today);

    const older = (await allSnapshotDates(pipe)).filter(d => d < liveDates[0]);
    const snaps = await snapshotDays(pipe, older);

    // Drop leading empty days so the charts start where tracking starts.
    // ch: each growth channel's funnel that day (lib/channels.js), worked out
    // here so the page, the Analyst and its artifact all count the same way.
    const rows = [...snaps, ...live.map(({ hasData, ...r }) => ({ ...r, partial: r.d === today }))]
      .map(r => ({ ...r, ch: channelDay(r) }));
    while (rows.length > 1 && !rows[0].visitors) rows.shift();

    // Latest player feedback (newest first), for the dashboard and the Analyst.
    const feedback = await readFeedback(pipe, 200);
    // Social accounts by day: followers, views, engagement (lib/social.js), saved by the daily stats cron.
    const social = await readSocial(pipe).catch(() => ({}));
    const channels = CHANNELS.map(({ id, name }) => ({ id, name }));

    return res.status(200).json({ ok: true, generated: new Date().toISOString(), today, goal: DAU_GOAL, days: rows, feedback,
      channels, channelsFrom: BY_CHANNEL_FROM, social });
  } catch (err) {
    return res.status(500).json({ error: String(err).slice(0, 300) });
  }
}
