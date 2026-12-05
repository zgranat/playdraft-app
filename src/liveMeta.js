/* Start/Sit LIVE data. Tiny on purpose: the home screen imports it for the
   banner. Files are written by scripts/live_week.py (GitHub Action) into
   public/live-weeks/. We read the deployed copy and the raw GitHub copy and keep
   whichever is newer, so a delayed or skipped Vercel deploy never leaves
   players on last week. */

const SOURCES = ["/live-weeks/", "https://raw.githubusercontent.com/zgranat/playdraft-app/main/public/live-weeks/"];
export const LIVE_STORE = "pd_live_v1";

const getJson = url => fetch(url, { cache: "no-cache" }).then(r => (r.ok ? r.json() : null)).catch(() => null);

let indexPromise = null;
export function loadLiveIndex() {
  if (!indexPromise) {
    indexPromise = Promise.all(SOURCES.map(s => getJson(`${s}index.json`))).then(list => {
      let best = null, base = SOURCES[0];
      list.forEach((ix, i) => {
        if (ix && Array.isArray(ix.weeks) && (!best || String(ix.updated) > String(best.updated))) { best = ix; base = SOURCES[i]; }
      });
      return best ? { ...best, base } : null;
    });
  }
  return indexPromise;
}

export async function loadLiveWeek(index, id) {
  const order = [index.base, ...SOURCES.filter(s => s !== index.base)];
  for (const s of order) {
    const w = await getJson(`${s}${id}.json`);
    if (w && w.id === id) return w;
  }
  return null;
}

export const loadLivePicks = () => { try { return JSON.parse(localStorage.getItem(LIVE_STORE) || "{}"); } catch { return {}; } };
export const saveLivePicks = all => { try { localStorage.setItem(LIVE_STORE, JSON.stringify(all)); } catch {} };

/* What the home banner should say about the newest live week, or null when
   there is nothing current (off-season, or the file is stale). */
export function liveStatus(index, now = Date.now()) {
  const w = index && index.weeks && index.weeks[0];
  if (!w) return null;
  const lock = Date.parse(w.lockAt);
  if (!Number.isFinite(lock) || now - lock > 9 * 86400000) return null;
  const mine = loadLivePicks()[w.id];
  if (w.scored) return { w, state: "results", mine: !!mine };
  if (now < lock) return { w, state: "open", mine: !!mine, lock };
  return { w, state: "locked", mine: !!mine };
}

export const lockLabel = iso => {
  try {
    return new Date(iso).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }) + " ET";
  } catch { return "Sunday kickoff"; }
};
