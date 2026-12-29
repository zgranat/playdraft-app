// Nightly check that every daily social post really went out
// (api/threads-post.js?kind=check, 9:30pm ET cron). Each post runs once a day,
// so a failed run used to mean no post that day, and a run with nothing ready
// (no clip rendered, no question written) said nothing at all.
//
// The check lists what today should have, looks at each post's once-a-day key
// in Upstash, runs the missing ones again, then saves the result in the hash
// posts:log (field <ET date>). The daily stats email shows yesterday's line,
// and an email goes out only if something is still missing.
//
// The URL is public, and a post that isn't due yet looks missing. On Dec 28 2026
// a call at 3:28pm ET published the evening posts hours early. So before 9pm ET,
// or while another check is running, the check only reports.

// What today should have. `ready` false means there was nothing to post, which
// counts as a miss: a clip and two questions are due every day.
export function expectedPosts({ today, reel, tiktok, tiktokSkipped, youtube, trivia, vault, has }) {
  const list = [];
  const add = (label, kind, key, ready) => list.push({ label, kind, key, ready: !!ready });
  if (has.threads) {
    add('Threads teaser', 'teaser', `threads:posted:teaser:${today}`, true);
    add('Threads 1pm question', 'trivia', `threads:posted:trivia:${today}`, trivia && trivia[today]);
    add('Threads 8pm question', 'triviapm', `threads:posted:triviapm:${today}`, trivia && trivia[`${today}pm`]);
    add('Threads vault card', 'vault', `threads:posted:vault:${today}`, vault);
  }
  if (has.instagram) {
    add('Instagram Reel', 'reel', `ig:posted:reel:${today}`, reel);
    // The vault run posts both apps, and only runs with a Threads token.
    if (has.threads) add('Instagram vault card', 'vault', `ig:posted:${today}`, vault);
  }
  if (has.zernio) {
    if (!tiktokSkipped) add('TikTok clip', 'tiktok', `tiktok:posted:video:${today}`, tiktok);
    add('YouTube Short', 'youtube', `youtube:posted:video:${today}`, youtube);
  }
  return list;
}

// A key holds the post id once published. "pending" means a run died between
// claiming the key and finishing: the post may be up, so it is reported but
// never re-run (that could post twice).
export function stateOf(post, value) {
  if (value === 'pending') return 'unclear';
  if (value === 'processing') return 'processing';
  if (value) return 'ok';
  return post.ready ? 'missing' : 'nothing ready';
}

const WHY = {
  missing: 'did not go out, even after a second try',
  processing: 'is still being processed by Instagram; the next run publishes it',
  unclear: 'stopped partway, so it may or may not be up: please look at the app',
  'nothing ready': 'had nothing ready to post (the clip or question was never made)',
};

const CHECK_FROM_HOUR = 21; // ET; the last daily post is due in the 8pm hour
export const etHour = (d = new Date()) =>
  Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(d));

export async function runCheck({ expected, redis, site, today, deadline, dry, email }) {
  const read = async () => {
    const out = [];
    for (const p of expected) out.push(stateOf(p, await redis('GET', p.key)));
    return out;
  };
  const before = await read();
  const report = (skipped) => ({ today, ...(skipped ? { skipped } : {}), posts: expected.map((p, i) => ({ post: p.label, state: before[i] })) });
  if (dry) return report();
  if (etHour() < CHECK_FROM_HOUR) return report('before 9pm ET: some posts are not due yet, so this only reports');
  // Outlasts the function's 300s limit, so two checks never re-run the same post.
  if (!(await redis('SET', `posts:checking:${today}`, '1', 'NX', 'EX', 330))) return report('another check is running');

  // One at a time: each run also publishes parked Instagram posts, and two at
  // once could publish the same one twice.
  const retry = [...new Set(expected.filter((_, i) => before[i] === 'missing' || before[i] === 'processing').map(p => p.kind))];
  for (const kind of retry) {
    const left = deadline - Date.now();
    if (left < 20000) break;
    await fetch(`${site}/api/threads-post?kind=${kind}`, { signal: AbortSignal.timeout(left) }).catch(() => {});
  }
  const after = retry.length ? await read() : before;

  const posts = expected.map((p, i) => ({ post: p.label, state: after[i], ...(before[i] !== 'ok' && after[i] === 'ok' ? { retried: true } : {}) }));
  await redis('HSET', 'posts:log', today, JSON.stringify(posts));
  const bad = posts.filter(p => p.state !== 'ok');
  if (bad.length && (await redis('SET', `posts:alerted:${today}`, '1', 'NX', 'EX', 2 * 86400))) {
    await email(`PlayDraft: ${bad.length} of ${posts.length} social posts missing ${today}`,
      `<p>${posts.length - bad.length} of ${posts.length} posts went out today.</p><ul>${bad.map(p => `<li><b>${p.post}</b> ${WHY[p.state]}.</li>`).join('')}</ul>`).catch(() => {});
  }
  return { today, posts, retried: retry };
}

// Yesterday's line for the daily stats email. Empty until the check has run
// once; after that, a day with no entry means the check itself did not run.
export function deliveryLine(log, day) {
  if (!Object.keys(log).length) return '';
  const posts = log[day];
  if (!posts) return `Social posts: the nightly check did not run on ${day}, so posts are unconfirmed.`;
  const ok = posts.filter(p => p.state === 'ok');
  const again = ok.filter(p => p.retried).map(p => p.post);
  const bad = posts.filter(p => p.state !== 'ok').map(p => `${p.post} (${p.state})`);
  return `Social posts: ${ok.length} of ${posts.length} went out.${bad.length ? ` Not confirmed: ${bad.join(', ')}.` : ''}${again.length ? ` Needed a second try: ${again.join(', ')}.` : ''}`;
}

export async function readDeliveries(pipe) {
  const arr = (await pipe([['HGETALL', 'posts:log']]))[0] || [];
  const out = {};
  for (let i = 0; i + 1 < arr.length; i += 2) { try { out[arr[i]] = JSON.parse(arr[i + 1]); } catch {} }
  return out;
}
