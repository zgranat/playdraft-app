#!/usr/bin/env python3
"""
Build the data for Handoff, PlayDraft's off-season connections game.

    python3 scripts/mine_handoff.py            # refresh players, add puzzles to cover the next 120 days
    python3 scripts/mine_handoff.py --days 60  # only make sure the next 60 days exist

THE GAME
Each day names two NFL players who never shared a locker room. Build a chain
between them, one player at a time. Every link must be real:

  teammates   both were on the active game-day roster for the same team in the
              same season (practice squad, IR and camp bodies don't count)
  wild card   once per puzzle, a link may instead be a shared head coach or a
              shared college

Par is the shortest chain possible with at most one wild card. Fewer links is
better; three wrong guesses (fumbles) ends the day.

WHAT THIS WRITES
  public/handoff/players.json   every guessable player, their team-seasons,
                                college, and each team-season's head coach(es)
  public/handoff/puzzles.json   date -> puzzle. Existing dates are never
                                changed, so a day's puzzle is stable once
                                published; new days are appended.

The game loads both files at runtime (not bundled), so a refresh is a data
commit and nothing else.

DATA
nflverse-data releases (free, public): weekly rosters (2002 on), schedules for
head coaches, season stats for fame, players.csv for colleges and headshots.

Requires: pandas, requests.
"""
import argparse, collections, datetime as dt, io, json, random, sys
from pathlib import Path

import pandas as pd
import requests

from handoff_photos import mark

REL = "https://github.com/nflverse/nflverse-data/releases/download/"
FIRST, CACHE = 2002, Path(".cache/handoff")
OUT = Path("public/handoff")
N_OFF, N_DEF = 2200, 900          # guessable pool: best-known offense + defense
FAMOUS_OFF, FAMOUS_DEF = 110, 15  # who can be a start or end point
KNOWN_OFF, KNOWN_DEF = 220, 45    # who counts as a recognizable link in the middle
# Fame is career production faded by how long ago a player last suited up:
# full weight if he played in the last RECENT seasons, then FADE per year.
# A casual fan knows Jalen Hurts and Tom Brady, not a 2005 Jaguars receiver.
RECENT, FADE = 5, 0.8
NO_REPEAT_DAYS = 21               # an endpoint doesn't come back for three weeks
# JOURNEYMAN SUNDAY: every Sunday's puzzle ends at a well-traveled player
# ("Six Degrees of Josh Johnson"). A journeyman has played for at least
# 7 franchises with fame rank under 400, or 6 under 300 (JM_TEAMS; relocated
# teams count once), or is a cult journeyman named in JM_ALWAYS. The first
# Journeyman Sunday goes to JM_FIRST; after that each one rests JM_REST_WEEKS.
JM_TEAMS = ((7, 400), (6, 300))  # (at least this many franchises, fame rank under this)
JM_ALWAYS = {"Josh Johnson", "Chase Daniel"}
JM_FIRST = "Josh Johnson"
JM_REST_WEEKS = 26
SAME_FRANCHISE = {"OAK": "LV", "SD": "LAC", "STL": "LA", "LAR": "LA"}
FIX = {"BLT": "BAL", "HST": "HOU", "ARZ": "ARI", "CLV": "CLE", "SL": "STL"}


def get(name, url, refresh=False):
    CACHE.mkdir(parents=True, exist_ok=True)
    p = CACHE / name
    if refresh or not p.exists():
        r = requests.get(url, timeout=120)
        r.raise_for_status()
        p.write_bytes(r.content)
    return pd.read_csv(p, low_memory=False)


def on_team(w, y):
    """The regular-season weekly roster rows where a player really was on the team.

    Status is per week from 2016 on, so ACT is the game-day roster. Two gaps in
    the older files need the box scores to sort out:

    Through 2015 every row carries the player's status at the END of the season.
    Tom Nalen started for the 2007 Broncos, but all his weeks say RES because he
    finished on injured reserve. ACT alone drops about 1 in 7 players who played
    in those years. The rows only cover weeks a player was with the team, so
    injured reserve counts, and so does any other status (cut, traded, practice
    squad) if he played for that team that season.

    In 2016, weeks 1 and 2 also list hundreds of players who had retired or were
    free agents (Tyler Polumbus retired that April). Those weeks only count for
    players who also show up later or played.
    """
    w = w[(w.game_type == "REG") & w.gsis_id.notna()]
    if y > 2016:
        return w[w.status == "ACT"]
    now = lambda t: SAME_FRANCHISE.get(FIX.get(t, t), FIX.get(t, t))   # box scores use today's team codes
    st = get(f"pw{y}.csv", f"{REL}stats_player/stats_player_week_{y}.csv")
    st = st[st.season_type == "REG"]
    played = set(zip(st.player_id, st.team.map(now)))
    if y >= 2012:   # snap counts start here and cover linemen, who have no stats
        ids = get("players.csv", f"{REL}players/players.csv").dropna(subset=["pfr_id", "gsis_id"]).set_index("pfr_id").gsis_id
        sn = get(f"snaps{y}.csv", f"{REL}snap_counts/snap_counts_{y}.csv")
        sn = sn[sn.game_type == "REG"]
        played |= set(zip(sn.pfr_player_id.map(ids), sn.team.map(now)))
    has_played = pd.Series([(p, now(t)) in played for p, t in zip(w.gsis_id, w.team)], index=w.index)
    if y == 2016:
        act = w[w.status == "ACT"]
        later = set(zip(act.gsis_id[act.week > 2], act.team[act.week > 2]))
        return act[has_played[act.index] | pd.Series([k in later for k in zip(act.gsis_id, act.team)], index=act.index)]
    return w[w.status.isin(["ACT", "RES"]) | has_played]


def load(last_season, refresh):
    weeks = []
    for y in range(FIRST, last_season + 1):
        try:
            w = get(f"rw{y}.csv", f"{REL}weekly_rosters/roster_weekly_{y}.csv", refresh and y >= last_season - 1)
        except requests.HTTPError:
            print(f"no weekly roster for {y}", file=sys.stderr); continue
        w = on_team(w, y)
        weeks.append(w[["season", "team", "gsis_id"]].drop_duplicates())
    roster = pd.concat(weeks).drop_duplicates()
    roster["team"] = roster.team.replace(FIX)

    games = get("games.csv", f"{REL}schedules/games.csv", refresh)
    games = games[(games.game_type == "REG") & (games.season >= FIRST)]
    coach = collections.defaultdict(set)
    for side in ("home", "away"):
        for s, t, c in games[["season", f"{side}_team", f"{side}_coach"]].dropna().itertuples(index=False):
            coach[(int(s), FIX.get(t, t))].add(c)

    off = get("off.csv", f"{REL}player_stats/player_stats_season.csv", refresh)
    off = off[off.season_type == "REG"].groupby("player_id").fantasy_points_ppr.sum()
    for y in range(2025, last_season + 1):  # the season file stops at 2024; newer years come per season
        try:
            n = get(f"off{y}.csv", f"{REL}stats_player/stats_player_reg_{y}.csv", refresh)
            off = off.add(n.groupby("player_id").fantasy_points_ppr.sum(), fill_value=0)
        except requests.HTTPError:
            pass
    d = get("def.csv", f"{REL}player_stats/player_stats_def_season.csv", refresh)
    d = d[d.season_type == "REG"].fillna(0)
    d["score"] = 0.5 * d.def_tackles + 8 * d.def_sacks + 8 * d.def_interceptions + 4 * d.def_fumbles_forced + 2 * d.def_pass_defended
    deff = d.groupby("player_id").score.sum()

    people = get("players.csv", f"{REL}players/players.csv", refresh).set_index("gsis_id")
    return roster, coach, off, deff, people


def build(roster, coach, off, deff, people, keep=frozenset()):
    on_roster = set(roster.gsis_id)
    off_ids = [p for p in off.sort_values(ascending=False).index if p in on_roster and p in people.index][:N_OFF]
    def_ids = [p for p in deff.sort_values(ascending=False).index if p in on_roster and p in people.index and p not in set(off_ids)][:N_DEF]
    ids = off_ids + def_ids
    # Anyone in an already-published puzzle stays in the pool, so a refresh
    # never breaks a day that someone may be playing or has shared.
    ids += [p for p in sorted(keep) if p not in set(ids) and p in on_roster and p in people.index]
    last = roster.groupby("gsis_id").season.max()
    now = int(roster.season.max())
    spot = lambda score, p: score * FADE ** max(0, now - RECENT - int(last.get(p, FIRST)))
    off_spot = sorted(off_ids, key=lambda p: -spot(off[p], p))
    def_spot = sorted(def_ids, key=lambda p: -spot(deff[p], p))
    famous = set(off_spot[:FAMOUS_OFF] + def_spot[:FAMOUS_DEF])
    # One fame scale for both sides: an offensive rank, or a defensive rank
    # stretched to the same length. Lower is better known.
    rank = {p: i for i, p in enumerate(off_spot)}
    rank.update({p: round(i * KNOWN_OFF / KNOWN_DEF) for i, p in enumerate(def_spot)})
    stints = roster[roster.gsis_id.isin(ids)].groupby("gsis_id").apply(lambda g: sorted(zip(g.team, g.season)))
    # players.csv lists transfers as "Tennessee; Hutchinson CC; Alabama": any of them counts.
    schools = lambda v: [x.strip() for x in v.split(";") if x.strip()] if isinstance(v, str) else []
    colleges = sorted({c for p in ids for c in schools(people.at[p, "college_name"])})
    cidx = {c: i for i, c in enumerate(colleges)}
    players, index = [], {}
    # Stable order: most famous first, so ids in puzzles.json survive refreshes
    # only by name (see below); the index is rebuilt each run.
    for p in ids:
        row = people.loc[p]
        name = row.display_name
        shot = row.headshot if isinstance(row.headshot, str) else ""
        shot = shot.split("/image/", 1)[1] if "/image/" in shot else ""
        st = [f"{t}{s % 100:02d}" for t, s in stints[p]]
        index[p] = len(players)
        players.append({"id": p, "n": name, "p": row.position if isinstance(row.position, str) else "",
                        "c": [cidx[c] for c in schools(row.college_name)], "s": st, "h": shot, "f": 1 if p in famous else 0,
                        "r": rank.get(p, 9999)})
    teams = {f"{t}{s % 100:02d}": sorted(c) for (s, t), c in coach.items()}
    mark(players)   # free photos for players whose NFL photo is a blank helmet
    return {"since": FIRST, "colleges": colleges, "coaches": teams, "players": players}, index


class Graph:
    def __init__(self, data):
        P = data["players"]
        self.P = P
        self.by_ts = collections.defaultdict(list)
        self.by_coach = collections.defaultdict(set)
        self.by_col = collections.defaultdict(list)
        self.coaches = []
        for i, p in enumerate(P):
            cs = set()
            for ts in p["s"]:
                self.by_ts[ts].append(i)
                cs.update(data["coaches"].get(ts, []))
            self.coaches.append(cs)
            for c in cs:
                self.by_coach[c].add(i)
            for c in p["c"]:
                self.by_col[c].append(i)
        self.mates = [set(j for ts in p["s"] for j in self.by_ts[ts]) - {i} for i, p in enumerate(P)]

    def wild_ok(self, a, b):
        """True when a and b share a head coach or a college."""
        return bool(self.coaches[a] & self.coaches[b]) or bool(set(self.P[a]["c"]) & set(self.P[b]["c"]))

    def bfs(self, a):
        dist, cnt, prev = {a: 0}, {a: 1}, {}
        q = collections.deque([a])
        while q:
            u = q.popleft()
            for v in self.mates[u]:
                if v not in dist:
                    dist[v] = dist[u] + 1; cnt[v] = cnt[u]; prev[v] = u; q.append(v)
                elif dist[v] == dist[u] + 1:
                    cnt[v] += cnt[u]
        return dist, cnt, prev

    def groups(self):
        for c, ps in self.by_coach.items():
            yield ps
        for c, ps in self.by_col.items():
            yield ps

    def solve(self, a, b):
        """Shortest chain a..b with at most one wild-card link (shared coach or
        college). Teammate BFS from both ends; a wild link joins any player u
        to any v in the same coach or college group, so the best chain using it
        is min over groups of (nearest-to-a in group) + 1 + (nearest-to-b).
        Returns (links, routes, path, uses_wild); routes is a difficulty
        estimate (wild routes through two groups can be counted twice)."""
        dA, cA, pA = self.bfs(a)
        dB, cB, pB = self.bfs(b)
        best = dA.get(b, 99)
        routes = cA.get(b, 0)
        pick = None
        wild_best, wild_routes = 99, 0
        for ps in self.groups():
            ia = [u for u in ps if u in dA]
            ib = [v for v in ps if v in dB]
            if not ia or not ib:
                continue
            ma = min(dA[u] for u in ia); mb = min(dB[v] for v in ib)
            L = ma + mb + 1
            if L > wild_best:
                continue
            ua = [u for u in ia if dA[u] == ma]; vb = [v for v in ib if dB[v] == mb]
            n = sum(cA[u] for u in ua) * sum(cB[v] for v in vb)
            if L < wild_best:
                wild_best, wild_routes, pick = L, n, (ua[0], vb[0])
            else:
                wild_routes += n
        if best == 99 and wild_best == 99:
            return None
        if wild_best < best:
            u, v = pick
            left = [u]
            while left[-1] != a:
                left.append(pA[left[-1]])
            right = [v]
            while right[-1] != b:
                right.append(pB[right[-1]])
            return wild_best, wild_routes, left[::-1] + right, True
        if wild_best == best:
            routes += wild_routes
        path = [b]
        while path[-1] != a:
            path.append(pA[path[-1]])
        return best, routes, path[::-1], False


def era(p):
    ys = [int(s[-2:]) for s in p["s"]]
    return (min(ys) + max(ys)) / 2


# Every puzzle is two links: start -> connector -> end. With a ~3,100-player
# pool almost any two stars share someone, so the puzzle is finding that
# someone. A connector only counts if a casual fan could know him (fame rank
# under KNOWN_OFF); obscure connectors are still accepted in play but never
# make a day solvable on paper. Difficulty = how many KNOWN connectors exist.
# Each rule: (min known, max known, wild): wild False = a known teammate-only
# route must exist; True = every known route needs the wild card; None = either.
DAY_RULES = {
    0: (6, 10**9, False), 1: (4, 12, False), 2: (3, 8, False), 3: (2, 5, False),
    4: (1, 3, False), 5: (1, 2, None), 6: (1, 2, True),
}
# Journeyman Sunday (replaces the Sunday rule above): a journeyman has so many
# teammates that the hard part is spotting which one, so a known teammate-only
# route must exist and up to six known connectors are fine.
JM_RULE = (1, 6, False)


def connectors(g, a, b):
    """Players who link a to b in two steps: {u: needs_wild}."""
    out = {}
    for u in g.mates[a] | g.mates[b]:
        if u in (a, b):
            continue
        ta, tb = u in g.mates[a], u in g.mates[b]
        if ta and tb:
            out[u] = False
        elif (ta and g.wild_ok(u, b)) or (tb and g.wild_ok(a, u)):
            out[u] = True
    return out


def franchises(p):
    return len({SAME_FRANCHISE.get(s[:-2], s[:-2]) for s in p["s"]})


def journeymen(players):
    """Pool indexes of Journeyman Sunday end players, most-traveled first."""
    ok = lambda p: p["n"] in JM_ALWAYS or any(franchises(p) >= t and p["r"] < r for t, r in JM_TEAMS)
    return sorted((i for i, p in enumerate(players) if ok(p)), key=lambda i: (-franchises(players[i]), players[i]["r"]))


def pick_journeyman(g, jm, rng, rested):
    """The first Journeyman Sunday ends at JM_FIRST; later ones draw from the
    rested journeymen, weighted toward the most-traveled."""
    pool = [i for i in jm if g.P[i]["id"] not in rested]
    first = [i for i in pool if g.P[i]["n"] == JM_FIRST]
    if first and not rested:
        return first[0]
    return rng.choices(pool, weights=[franchises(g.P[i]) - 4 for i in pool])[0]


def make_puzzle(g, famous, rng, date, recent, end=None):
    lo, hi, need_wild = DAY_RULES[date.weekday()]
    if end is not None:
        lo, hi, need_wild = JM_RULE
    known_cap = KNOWN_OFF
    for _ in range(6000):
        a, b = rng.sample(famous, 2)
        if end is not None:
            b = end
            if a == b:
                continue
        if a in recent or b in recent or b in g.mates[a] or g.wild_ok(a, b):
            continue
        con = connectors(g, a, b)
        known = sorted((u for u in con if g.P[u]["r"] < known_cap), key=lambda u: g.P[u]["r"])
        if not (lo <= len(known) <= hi):
            continue
        plain = [u for u in known if not con[u]]
        if need_wild is False and not plain:
            continue
        if need_wild is True and plain:
            continue
        best = (plain or known)[0]
        alts = (plain + [u for u in known if con[u]])[:5]
        pz = {"a": g.P[a]["id"], "b": g.P[b]["id"], "par": 2, "routes": len(con), "known": len(known),
              "route": [g.P[a]["id"], g.P[best]["id"], g.P[b]["id"]], "alts": [g.P[u]["id"] for u in alts],
              "wild": bool(con[best])}
        if end is not None:
            pz.update(theme="journeyman", teams=franchises(g.P[b]))
        return pz
    if end is not None:
        return None
    raise SystemExit(f"no puzzle found for {date}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=120)
    ap.add_argument("--start", default=None, help="first date to fill (YYYY-MM-DD), default today ET")
    ap.add_argument("--refresh", action="store_true", help="re-download this season's files")
    ap.add_argument("--rebuild-from", default=None, help="discard and remake every puzzle on or after this date")
    args = ap.parse_args()

    today = dt.datetime.now(dt.timezone(dt.timedelta(hours=-5))).date()
    season = today.year if today.month >= 9 else today.year - 1
    pfile = OUT / "puzzles.json"
    puzzles = json.loads(pfile.read_text()) if pfile.exists() else {}
    if args.rebuild_from:
        puzzles = {d: v for d, v in puzzles.items() if d < args.rebuild_from}
    keep = {x for pz in puzzles.values() for x in pz["route"] + pz.get("alts", [])}
    data, index = build(*load(season, args.refresh), keep=keep)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "players.json").write_text(json.dumps(data, separators=(",", ":")))

    g = Graph(data)
    famous = [i for i, p in enumerate(data["players"]) if p["f"]]
    # A published puzzle must stay solvable as the pool shifts: drop any whose
    # players fell out of the pool (only possible for days not yet played).
    start = dt.date.fromisoformat(args.start) if args.start else today
    for d in list(puzzles):
        pz = puzzles[d]
        if dt.date.fromisoformat(d) >= start and not all(x in index for x in pz["route"] + pz.get("alts", [])):
            del puzzles[d]
    # Journeyman Sunday: any Sunday after today that was made before the theme
    # existed is remade (nobody has seen it yet; today's puzzle never changes).
    remade = []
    for d in list(puzzles):
        day = dt.date.fromisoformat(d)
        if day > today and start <= day < start + dt.timedelta(days=args.days) and day.weekday() == 6 and puzzles[d].get("theme") != "journeyman":
            del puzzles[d]
            remade.append(d)
            for stale in (OUT / "cards" / f"{d}.jpg", OUT / "reels" / f"{d}.mp4"):
                stale.unlink(missing_ok=True)
    jm = journeymen(data["players"])
    print(f"{len(jm)} journeymen: " + ", ".join(f"{data['players'][i]['n']} ({franchises(data['players'][i])})" for i in jm[:12]) + " ...")
    added = 0
    for k in range(args.days):
        date = start + dt.timedelta(days=k)
        key = date.isoformat()
        if key in puzzles:
            continue
        recent = set()
        for j in range(1, NO_REPEAT_DAYS + 1):
            old = puzzles.get((date - dt.timedelta(days=j)).isoformat())
            if old:
                recent |= {index.get(old["a"]), index.get(old["b"])}
        rng = random.Random(f"handoff-{key}")
        pz = None
        if date.weekday() == 6:
            rested = {old["b"] for j in range(1, JM_REST_WEEKS + 1)
                      if (old := puzzles.get((date - dt.timedelta(weeks=j)).isoformat())) and old.get("theme") == "journeyman"}
            ever = any(v.get("theme") == "journeyman" for d, v in puzzles.items() if d < key)
            for _ in range(20):  # a journeyman nobody famous avoids can fail; draw another
                end = pick_journeyman(g, jm, rng, rested if ever else set())
                if end in recent:
                    rested.add(g.P[end]["id"]); continue
                pz = make_puzzle(g, famous, rng, date, recent, end=end)
                if pz:
                    break
                rested.add(g.P[end]["id"])
        puzzles[key] = pz or make_puzzle(g, famous, rng, date, recent)
        added += 1
    puzzles = dict(sorted(puzzles.items()))
    pfile.write_text(json.dumps(puzzles, indent=0, separators=(",", ":")) + "\n")
    print(f"{len(data['players'])} players, {len(famous)} famous; {added} puzzles added, {len(puzzles)} total")
    for key in (sorted(set(list(puzzles)[-3:]) | set(remade)) if added else []):
        pz = puzzles[key]
        names = " > ".join(data["players"][index[x]]["n"] for x in pz["route"])
        print(f"  {key}: {pz['known']} known of {pz['routes']} links{', wild card' if pz['wild'] else ''}: {names}")


if __name__ == "__main__":
    main()
