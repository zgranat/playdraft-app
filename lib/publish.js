// Shared "wait until Meta is ready, then publish" helpers for every Threads
// and Instagram publish path (api/threads-post.js, api/gameday-post.js,
// api/threads-repost.js). Lives in lib/ so it adds no Vercel function.
//
// Both APIs are two steps: create a media container, then publish it. Meta
// fetches and processes the media in the background, so publishing too soon
// fails with "Media ID is not available" (Instagram code 9007, subcode
// 2207027) or "resource does not exist" (Threads code 24, subcode 4279009).
// That happened to the Threads teaser on Dec 16 2026 and the noon Reel on
// Dec 18 2026. The fix: poll the container until it reports FINISHED, never
// publish before that, and if a publish still says not-ready, wait and retry.
// When the time budget runs out first, StillProcessing is thrown so the
// caller can park the container and publish it on a later run instead of
// calling it a failure.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Error text that means "the container is not ready yet", not a real failure.
export const NOT_READY = /\b9007\b|2207027|4279009|not ready|not available|IN_PROGRESS|does not exist/i;

export class StillProcessing extends Error {
  constructor(msg) { super(msg); this.name = 'StillProcessing'; this.stillProcessing = true; }
}

// check() returns the container's fields: Instagram gives status_code
// (IN_PROGRESS, FINISHED, PUBLISHED, ERROR, EXPIRED) and status (details);
// Threads gives status and error_message. Resolves once FINISHED, throws a
// plain Error on ERROR/EXPIRED and StillProcessing at the deadline.
export async function waitFinished(check, { deadline, every = 3000, label = 'media' }) {
  let wait = every;
  for (;;) {
    const st = await check();
    const code = st.status_code || st.status;
    if (code === 'FINISHED' || code === 'PUBLISHED') return st;
    if (code === 'ERROR' || code === 'EXPIRED') {
      const why = st.error_message || (st.status_code ? st.status : '') || '';
      throw new Error(`${label} container ${code}${why ? `: ${why}` : ''}`);
    }
    if (Date.now() + wait > deadline) throw new StillProcessing(`${label} container still ${code || 'processing'} when this run's time ran out`);
    await sleep(wait);
    wait = Math.min(Math.round(wait * 1.5), 10000);
  }
}

// Runs doPublish(), retrying with backoff while the error is a not-ready one.
export async function publishWhenReady(doPublish, { deadline, label = 'media' }) {
  let wait = 3000;
  for (;;) {
    try {
      return await doPublish();
    } catch (e) {
      if (!NOT_READY.test(e.message)) throw e;
      if (Date.now() + wait > deadline) throw new StillProcessing(`${label} still not ready to publish when this run's time ran out (last error: ${e.message})`);
      await sleep(wait);
      wait = Math.min(wait * 2, 15000);
    }
  }
}

// Threads: wait for the container, then publish it with retries.
// graph(pathAndQuery, method) is the caller's Threads Graph client.
export async function threadsPublish({ graph, tok, id, deadline, label = 'threads' }) {
  await waitFinished(
    () => graph(`/${encodeURIComponent(id)}?fields=status,error_message&access_token=${tok}`),
    { deadline, every: 2000, label },
  );
  return publishWhenReady(
    () => graph(`/me/threads_publish?creation_id=${encodeURIComponent(id)}&access_token=${tok}`, 'POST'),
    { deadline, label },
  );
}

// Alert email body: the error plus the facts needed to act on it.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function alertHtml(summary, error, details = {}) {
  const rows = Object.entries(details).filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `<tr><td style="padding:2px 12px 2px 0;color:#666">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('');
  const code = (String(error).match(/"code":(\d+)/) || [])[1];
  const sub = (String(error).match(/"error_subcode":(\d+)/) || [])[1];
  const codes = code ? `<p>Meta error code ${code}${sub ? `, subcode ${sub}` : ''}.</p>` : '';
  return `<p>${esc(summary)}</p>${codes}${rows ? `<table>${rows}</table>` : ''}<pre style="white-space:pre-wrap">${esc(String(error).slice(0, 2000))}</pre>`;
}
