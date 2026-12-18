# Discord bot

Every morning (9:05am ET) the PlayDraft bot posts today's three games into
every Discord server that has added it: one message with the day's Four Downs
names, the Start/Sit week and QB question, the Handoff pair and card, and
three link buttons. Code: `scripts/social/discord-post.mjs`, run by
`.github/workflows/discord.yml` (a GitHub Action, because Vercel is at its
12-function limit).

- **Install link:** https://www.playdraft.app/discord (`public/discord.html`).
  The page reads the bot's id from `public/social/discord.json`, which the
  Action writes the first time it runs with a token.
- **Where it posts:** a channel with "playdraft" in its name, else the
  server's welcome (system) channel, else #general or a fantasy/football/nfl
  channel. Servers choose by making a #playdraft channel.
- **No double posts:** it checks the channel's last messages first.
- **Tracking:** links use `utm_source=discord&utm_content=<game>.<server id>`.
  The stats email has a "Discord bot" block: servers, "Add to Discord" taps
  (`discord_add` event), new and returning players, finishes.
- **Permissions asked:** View Channels, Send Messages, Embed Links, Read
  Message History (84992). No privileged intents, no slash commands.

## One-time setup (Zack; agents can't handle the token)

1. Go to https://discord.com/developers/applications and click **New
   Application**. Name it `PlayDraft`, accept the terms.
2. **General Information:** upload `public/icon-512.png` as the app icon and
   add a one-line description ("Free daily NFL puzzles for your league").
3. **Installation:** under Installation Contexts, keep **Guild Install** and
   untick **User Install**. Set Install Link to **None** (our page builds the
   link).
4. **Bot:** keep **Public Bot** on (other servers must be able to add it).
   Leave all three Privileged Gateway Intents off. Click **Reset Token**,
   copy it.
5. In GitHub: zgranat/playdraft-app → Settings → Secrets and variables →
   Actions → **New repository secret**. Name `DISCORD_BOT_TOKEN`, paste the
   token, save.
6. After the PR is merged: Actions → **Discord daily post** → **Run
   workflow**. That run writes the bot's id, which turns on the button at
   playdraft.app/discord (about a minute later, after Vercel redeploys).
7. Add the bot to a server of your own from playdraft.app/discord and run the
   workflow again to see the post.

If the token ever leaks, reset it in step 4 and replace the secret.
