// Discord daily post (GitHub Action .github/workflows/discord.yml, ~9am ET).
//
// The PlayDraft bot posts today's three games (Four Downs, Start/Sit,
// Handoff) into every Discord server that has added it, so a fantasy league
// can get the daily puzzles in its own chat. It runs here and not as a Vercel
// function because Vercel is at its 12-function limit.
//
// Where it posts, in each server: a text channel whose name contains
// "playdraft" if there is one (that is how a server picks the channel), else
// the server's system channel (where Discord posts "welcome" messages), else
// a channel named like general / fantasy / football / nfl. If the bot can't
// post in any of those it skips that server.
//
// One post per server per ET day: before posting it reads the channel's last
// few messages and skips if the bot already posted today, so a re-run of the
// Action never double-posts.
//
// Links carry utm_source=discord&utm_content=<game>.<server id>, so the stats
// email credits players to Discord, to the game, and counts how many servers
// sent players. Server names are never written anywhere (this repo is public).
//
// Also writes public/social/discord.json ({ appId, servers }) so the install
// page (playdraft.app/discord) knows the bot's id and the stats email can show
// the server count. The workflow commits it only when it changes.
//
// Env: DISCORD_BOT_TOKEN (GitHub secret). Without it the script says so and
// exits 0. FEED_URL overrides the feed (default: the live site's).
// --dry prints today's message and the servers without posting.

import { readFile, writeFile } from 'node:fs/promises';

const API = 'https://discord.com/api/v10';
const SITE = 'https://www.playdraft.app';
const DAY = 86400000;
const TOKEN = (process.env.DISCORD_BOT_TOKEN || '').trim();
const DRY = process.argv.includes('--dry');
const STATUS_FILE = new URL('../../public/social/discord.json', import.meta.url);

const etToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY);
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- Today's message ----

const link = (game, hash, guildId) => `${SITE}/?utm_source=discord&utm_content=${game}.${guildId}#/${hash}`;

export function buildDaily(feed, today) {
  const fdDay = daysBetween(feed.fdLaunch, today);
  const ssDay = daysBetween(feed.ssLaunch, today);
  const games = [];
  if (feed.fourDowns && feed.fourDowns.length && fdDay >= 0) {
    const p = feed.fourDowns[fdDay % feed.fourDowns.length];
    games.push({ key: 'fd', hash: 'four-downs', label: 'Four Downs', emoji: '🏈',
      line: `**Four Downs #${fdDay + 1}** · Find the 4 hidden groups of 4. One is a trap.\n${p.players.join(' · ')}` });
  }
  if (feed.startSit && feed.startSit.length && ssDay >= 0) {
    const b = feed.startSit[ssDay % feed.startSit.length];
    const q = b.qbs && b.qbs.length >= 2 ? `${b.qbs[0]} or ${b.qbs[1]} at QB?` : `${b.names[0]} or ${b.names[1]}?`;
    games.push({ key: 'ss', hash: 'start-sit', label: 'Start/Sit', emoji: '📋',
      line: `**Start/Sit #${ssDay + 1}** · Week ${b.week}, ${b.season}. ${q} Set your 7 slots and beat the House's ${b.house}.` });
  }
  const h = (feed.handoff || []).find(x => x.date === today);
  if (h) {
    games.push({ key: 'ho', hash: 'handoff', label: 'Handoff', emoji: '🔗',
      line: `**Handoff #${h.n}** · ${h.a} ➜ ? ➜ ${h.b}. Connect them one real teammate at a time. Par ${h.par}.`,
      image: h.card ? `${SITE}/handoff/cards/${h.date}.jpg` : null });
  }
  return games;
}

const pretty = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });

export function messageFor(games, today, guildId) {
  const image = (games.find(g => g.image) || {}).image;
  const embed = {
    title: `Today's PlayDraft · ${pretty(today)}`,
    url: `${SITE}/?utm_source=discord&utm_content=day.${guildId}#/`,
    description: `${games.map(g => `${g.emoji} ${g.line}`).join('\n\n')}\n\nFree, no signup. Post your results here and see who in the league actually knows ball 👇\n\n[Add PlayDraft to another server](${SITE}/discord)`,
    color: 0x0d7680,
    footer: { text: 'PlayDraft · new puzzles every day at midnight ET' },
  };
  if (image) embed.image = { url: image };
  return {
    embeds: [embed],
    // Link buttons need no interactions endpoint, so they work from a plain bot.
    components: [{ type: 1, components: games.map(g => ({ type: 2, style: 5, label: `${g.emoji} ${g.label}`, url: link(g.key, g.hash, guildId) })) }],
    allowed_mentions: { parse: [] },
  };
}

// ---- Discord API ----

async function api(path, opts = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(`${API}${path}`, {
      ...opts,
      headers: { Authorization: `Bot ${TOKEN}`, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (https://www.playdraft.app, 1.0)' },
    });
    if (r.status === 429) {
      const b = await r.json().catch(() => ({}));
      await sleep(Math.ceil((b.retry_after || 1) * 1000) + 250);
      continue;
    }
    const text = await r.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (!r.ok) {
      const err = new Error(`${opts.method || 'GET'} ${path.replace(/\d{15,}/g, ':id')} ${r.status} ${body && body.message ? body.message : ''}`);
      err.status = r.status;
      throw err;
    }
    return body;
  }
  throw new Error(`rate limited: ${path}`);
}

async function allGuilds() {
  const out = [];
  let after = '0';
  for (;;) {
    const page = await api(`/users/@me/guilds?limit=200&after=${after}`);
    out.push(...page);
    if (page.length < 200) return out;
    after = page[page.length - 1].id;
  }
}

const TEXT = new Set([0, 5]); // text and announcement channels
async function candidates(guildId) {
  const [guild, channels] = await Promise.all([api(`/guilds/${guildId}`), api(`/guilds/${guildId}/channels`)]);
  const text = channels.filter(c => TEXT.has(c.type)).sort((a, b) => a.position - b.position);
  const named = re => text.filter(c => re.test(c.name));
  const order = [
    ...named(/playdraft/i),
    ...text.filter(c => c.id === guild.system_channel_id),
    ...named(/^general$/i),
    ...named(/fantasy|football|nfl|game|trivia|chat/i),
  ];
  return [...new Map(order.map(c => [c.id, c])).values()].slice(0, 4);
}

async function postedToday(channelId, botId, today) {
  try {
    const msgs = await api(`/channels/${channelId}/messages?limit=15`);
    return msgs.some(m => m.author && m.author.id === botId
      && new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(m.timestamp)) === today);
  } catch { return false; } // no history permission: post anyway
}

async function main() {
  const today = etToday();
  const feedUrl = process.env.FEED_URL || `${SITE}/daily/feed.json`;
  const feed = feedUrl.startsWith('http')
    ? await (await fetch(feedUrl, { cache: 'no-store' })).json()
    : JSON.parse(await readFile(feedUrl, 'utf8'));
  const games = buildDaily(feed, today);
  if (!games.length) throw new Error(`no games in the feed for ${today}`);

  if (!TOKEN) {
    console.log('DISCORD_BOT_TOKEN is not set: nothing posted. Today\'s message would be:\n');
    console.log(JSON.stringify(messageFor(games, today, 'GUILD'), null, 2));
    return;
  }

  const [me, app] = await Promise.all([api('/users/@me'), api('/oauth2/applications/@me')]);
  const guilds = await allGuilds();
  console.log(`${today}: ${guilds.length} server(s), games ${games.map(g => g.key).join('+')}`);

  let posted = 0, skipped = 0, failed = 0;
  for (const g of guilds) {
    const tag = `server …${g.id.slice(-4)}`;
    try {
      const chans = await candidates(g.id);
      let done = false;
      for (const c of chans) {
        if (await postedToday(c.id, me.id, today)) { console.log(`${tag}: already posted today`); skipped++; done = true; break; }
        if (DRY) { console.log(`${tag}: would post in #${c.name}`); done = true; break; }
        try {
          await api(`/channels/${c.id}/messages`, { method: 'POST', body: JSON.stringify(messageFor(games, today, g.id)) });
          console.log(`${tag}: posted`); posted++; done = true; break;
        } catch (e) {
          if (e.status !== 403) throw e; // no permission in this channel: try the next one
        }
      }
      if (!done) { console.log(`${tag}: no channel it can post in`); failed++; }
    } catch (e) {
      console.log(`${tag}: ${e.message}`); failed++;
    }
    await sleep(300);
  }
  console.log(`posted ${posted}, already done ${skipped}, failed ${failed}`);

  // Install page + stats: the bot's id and server count. Written only when it changes.
  const status = { appId: app.id, servers: guilds.length };
  let old = null;
  try { old = JSON.parse(await readFile(STATUS_FILE, 'utf8')); } catch {}
  if (!old || old.appId !== status.appId || old.servers !== status.servers) {
    if (!DRY) await writeFile(STATUS_FILE, `${JSON.stringify(status)}\n`);
    console.log(`discord.json -> ${JSON.stringify(status)}`);
  }
  if (failed && failed === guilds.length && guilds.length) process.exitCode = 1;
}

export { main };
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
