#!/usr/bin/env python3
"""
Start/Sit LIVE: this week's real start/sit calls, scored after the games.

    python3 scripts/live_week.py            # do whatever is due (idempotent)
    python3 scripts/live_week.py --build    # force-build the upcoming week
    python3 scripts/live_week.py --score    # force-score the latest week
    python3 scripts/live_week.py --now 2026-12-05T15:00:00Z   # pretend time

Runs daily from .github/workflows/live-week.yml. It writes only public/live-weeks/:

  index.json        {"updated": iso, "weeks": [{id, season, week, lockAt, scored}]}, newest first
  <season>-<wk>.json  the six calls (card = what a manager knows before kickoff),
                      then, once every game is final, "results" with real points.

What is "due":
  * SCORE the newest week if its lock has passed, it has no results yet, and
    every game in it is final in nflverse games.csv with stats published.
  * BUILD the next regular-season week if it has no file yet, its first
    Sunday game is 1-6 days away (so Wed-Sat), and the latest week is scored
    or already locked.

The calls: six head-to-heads (QB, RB, RB, WR, WR, TE) among startable
players in Sunday games, paired by season average so each is a real decision.
The House starts the higher season average, same as the classic game. A
player who doesn't play (no stat line) voids that call. Scoring is 0.5 PPR,
the same formula as the historical bank (mine_lineups.score).
"""
import argparse, json, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import requests

STATS = "https://github.com/nflverse/nflverse-data/releases/download/stats_player/stats_player_week_{season}.csv"
INJ = "https://github.com/nflverse/nflverse-data/releases/download/injuries/injuries_{season}.csv"
GAMES = "https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv"
OUT = Path("public/live-weeks")
ET = ZoneInfo("America/New_York")
SLOTS = ["QB", "RB", "RB", "WR", "WR", "TE"]
# Position ranks (by season average) that are real "who do I start" calls.
TIER = {"QB": (3, 16), "RB": (4, 24), "WR": (4, 28), "TE": (2, 12)}
MIN_AVG = {"QB": 14, "RB": 9, "WR": 9, "TE": 6}    # a real fantasy starter
MAX_GAP = {"QB": 2.5, "RB": 2.5, "WR": 2.5, "TE": 2.0}
USE_LABEL = {"QB": "ATT", "RB": "TCH", "WR": "TGT", "TE": "TGT"}


def get_csv(url):
    r = requests.get(url, timeout=180)
    r.raise_for_status()
    from io import StringIO
    return pd.read_csv(StringIO(r.text), low_memory=False)


def score(df):
    """0.5 PPR, identical to mine_lineups.score."""
    g = lambda c: df[c].fillna(0) if c in df.columns else 0
    return (g("passing_yards") / 25 + g("passing_tds") * 4 - g("passing_interceptions") * 2
            + g("rushing_yards") / 10 + g("rushing_tds") * 6
            + g("receiving_yards") / 10 + g("receiving_tds") * 6 + g("receptions") * 0.5
            - (g("rushing_fumbles_lost") + g("receiving_fumbles_lost") + g("sack_fumbles_lost")) * 2
            + (g("passing_2pt_conversions") + g("rushing_2pt_conversions")
               + g("receiving_2pt_conversions")) * 2
            + g("special_teams_tds") * 6).round(2)


def kickoff(r):
    t = str(r.gametime) if isinstance(r.gametime, str) else "13:00"
    return datetime.fromisoformat(f"{r.gameday}T{t}:00").replace(tzinfo=ET)


def stat_line(r):
    s = {}
    if r.attempts:
        s["pass"] = [int(r.completions), int(r.attempts), int(r.passing_yards), int(r.passing_tds), int(r.passing_interceptions)]
    if r.carries:
        s["rush"] = [int(r.carries), int(r.rushing_yards), int(r.rushing_tds)]
    if r.targets:
        s["rec"] = [int(r.receptions), int(r.targets), int(r.receiving_yards), int(r.receiving_tds)]
    fum = int(np.nan_to_num(r.rushing_fumbles_lost) + np.nan_to_num(r.receiving_fumbles_lost) + np.nan_to_num(r.sack_fumbles_lost))
    if fum:
        s["fum"] = fum
    return s


def load_index():
    f = OUT / "index.json"
    return json.loads(f.read_text()) if f.exists() else {"updated": None, "weeks": []}


def save(index, week=None):
    OUT.mkdir(parents=True, exist_ok=True)
    if week:
        (OUT / f"{week['id']}.json").write_text(json.dumps(week, separators=(",", ":")))
    index["updated"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    (OUT / "index.json").write_text(json.dumps(index, indent=1))


# ---------------------------------------------------------------- build
def build(season, week, games, now):
    raw = get_csv(STATS.format(season=season))
    d = raw[(raw.season_type == "REG") & raw.position.isin(["QB", "RB", "WR", "TE"]) & (raw.week < week)].copy()
    for c in ("attempts", "carries", "targets", "completions", "receptions"):
        d[c] = d[c].fillna(0)
    d["fp"] = score(d)
    d["use"] = np.where(d.position == "QB", d.attempts + d.carries,
               np.where(d.position == "RB", d.carries + d.targets, d.targets))
    d = d[(d.attempts + d.carries + d.targets) > 0]

    # Defense: average points allowed to each position, ranked (1 = most generous).
    a = d.groupby(["opponent_team", "position", "week"]).fp.sum().reset_index()
    allow = a.groupby(["opponent_team", "position"]).fp.mean().reset_index()
    allow["oppRank"] = allow.groupby("position").fp.rank(ascending=False, method="min").astype(int)
    opp_rank = {(r.opponent_team, r.position): int(r.oppRank) for r in allow.itertuples()}

    # This week's Sunday games only, so every call locks at the same kickoff
    # and is final by Monday morning.
    g = games[(games.season == season) & (games.week == week) & (games.game_type == "REG")].copy()
    g["ko"] = g.apply(kickoff, axis=1)
    g = g[g.ko.map(lambda k: k.weekday() == 6)]
    if g.empty:
        sys.exit(f"{season} week {week}: no Sunday games")
    opp_of, home_of, ko_of = {}, {}, {}
    for r in g.itertuples():
        for tm, op, home in ((r.home_team, r.away_team, True), (r.away_team, r.home_team, False)):
            opp_of[tm], home_of[tm], ko_of[tm] = op, home, r.ko

    # Team records before this week.
    done = games[(games.season == season) & (games.game_type == "REG") & (games.week < week) & games.home_score.notna()]
    rec = {}
    for r in done.itertuples():
        for tm, us, them in ((r.home_team, r.home_score, r.away_score), (r.away_team, r.away_score, r.home_score)):
            w, l, t = rec.get(tm, (0, 0, 0))
            rec[tm] = (w + (us > them), l + (us < them), t + (us == them))

    try:
        inj = get_csv(INJ.format(season=season))
        inj = inj[(inj.week == week) & inj.report_status.isin(["Out", "Doubtful"])]
        hurt = set(inj.gsis_id)
    except Exception:
        hurt = set()

    team_weeks = d.groupby("team").week.apply(lambda s: sorted(set(s))[-3:]).to_dict()
    rows = []
    for (pid, pos), p in d.sort_values("week").groupby(["player_id", "position"]):
        last = p.iloc[-1]
        tm = last.team
        if tm not in opp_of or pid in hurt or len(p) < 4:
            continue
        recent = team_weeks.get(tm, [])
        if sum(w in set(p.week) for w in recent) < 2:   # hurt, benched or traded away
            continue
        rows.append({
            "pid": pid, "pos": pos, "name": last.player_display_name, "team": tm,
            "avg": float(p.fp.mean()), "l3": float(p.fp.tail(3).mean()), "use": float(p.use.tail(3).mean()),
            "total": float(p.fp.sum()), "log": [[int(w), round(float(x), 1)] for w, x in zip(p.week, p.fp)],
            "shot": last.headshot_url if isinstance(last.headshot_url, str) else "",
        })
    pool = pd.DataFrame(rows)

    rng = np.random.default_rng(season * 100 + week)
    used, calls = set(), []
    for slot in SLOTS:
        x = pool[(pool.pos == slot) & ~pool.pid.isin(used)].sort_values("avg", ascending=False).reset_index(drop=True)
        lo, hi = TIER[slot]
        x = x.iloc[lo - 1:hi]
        x = x[x.avg >= MIN_AVG[slot]]
        best = None
        for i in range(len(x)):
            for j in range(i + 1, len(x)):
                a, b = x.iloc[i], x.iloc[j]
                gap = a.avg - b.avg
                if gap > MAX_GAP[slot] or a.team == b.team or opp_of[a.team] == b.team:
                    continue
                # A real decision: recent form or matchup argues for the
                # lower average. Then prefer names people know.
                form = min(1.5, max(0.0, (b.l3 - a.l3) / 4)) \
                    + 0.5 * (opp_rank.get((opp_of[b.team], slot), 16) < opp_rank.get((opp_of[a.team], slot), 16))
                fame = (a.avg + b.avg) / x.avg.max()      # higher-tier names read as real decisions
                val = form + 1.5 * fame - gap / 4 + rng.random() * 0.3
                if best is None or val > best[0]:
                    best = (val, a, b)
        if best is None:
            sys.exit(f"no {slot} pair for {season} week {week}")
        _, a, b = best
        used.update([a.pid, b.pid])
        tiles = []
        for p in (a, b):
            w, l, t = rec.get(p.team, (0, 0, 0))
            tiles.append({
                "id": f"{p.pid}-{season}-{week}", "pid": p.pid, "name": p["name"], "pos": slot,
                "season": season, "week": week, "team": p.team, "opp": opp_of[p.team], "home": bool(home_of[p.team]),
                "avg": round(p.avg, 1), "l3": round(p.l3, 1), "use": round(p.use, 1), "useLabel": USE_LABEL[slot],
                "oppRank": opp_rank.get((opp_of[p.team], slot), 16), "log": p.log[-8:],
                "rec": f"{w}-{l}" + (f"-{t}" if t else ""),
                "kickoff": ko_of[p.team].isoformat(),
                "shot": p.shot.split("/image/", 1)[1] if "/image/" in p.shot else "",
            })
        if rng.random() < 0.5:
            tiles.reverse()
        calls.append({"slot": slot, "options": tiles, "chalk": f"{a.pid}-{season}-{week}"})

    lock = min(datetime.fromisoformat(t["kickoff"]) for c in calls for t in c["options"])
    return {"id": f"{season}-{week:02d}", "season": season, "week": week,
            "lockAt": lock.astimezone(timezone.utc).isoformat(timespec="seconds"),
            "built": now.isoformat(timespec="seconds"), "calls": calls, "results": None}


# ---------------------------------------------------------------- score
def score_week(wk, games):
    season, week = wk["season"], wk["week"]
    g = games[(games.season == season) & (games.week == week)]
    teams = {t["team"] for c in wk["calls"] for t in c["options"]}
    mine = g[g.home_team.isin(teams) | g.away_team.isin(teams)]
    if mine.empty or mine.home_score.isna().any():
        return None, "games not final"
    raw = get_csv(STATS.format(season=season))
    raw = raw[(raw.season_type == "REG") & (raw.week == week)]
    if not set(mine.game_id) <= set(raw.game_id):
        return None, "stats not published yet"
    raw = raw.copy()
    for c in ("attempts", "carries", "targets", "completions", "receptions"):
        raw[c] = raw[c].fillna(0)
    raw["fp"] = score(raw)
    by = {r.player_id: r for r in raw.itertuples()}
    out = {}
    for c in wk["calls"]:
        for t in c["options"]:
            r = by.get(t["pid"])
            out[t["id"]] = {"dnp": True, "pts": 0} if r is None or (r.attempts + r.carries + r.targets) == 0 \
                else {"pts": round(float(r.fp), 1), "stats": stat_line(r)}
    return out, "ok"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--build", action="store_true")
    ap.add_argument("--score", action="store_true")
    ap.add_argument("--now")
    a = ap.parse_args()
    now = datetime.fromisoformat(a.now.replace("Z", "+00:00")) if a.now else datetime.now(timezone.utc)
    games = get_csv(GAMES)
    index = load_index()
    changed = False

    # 1. score the newest week when it's due
    if index["weeks"]:
        top = index["weeks"][0]
        f = OUT / f"{top['id']}.json"
        wk = json.loads(f.read_text())
        if (a.score or now >= datetime.fromisoformat(wk["lockAt"])) and not wk.get("results"):
            res, why = score_week(wk, games)
            print(f"score {wk['id']}: {why}")
            if res:
                wk["results"] = res
                wk["scoredAt"] = now.isoformat(timespec="seconds")
                top["scored"] = True
                save(index, wk)
                changed = True

    # 2. build the next week when it's due
    reg = games[(games.game_type == "REG")].copy()
    reg["ko"] = reg.apply(kickoff, axis=1)
    upcoming = reg[(reg.ko > now) & reg.ko.map(lambda k: k.weekday() == 6)].sort_values("ko")
    if not upcoming.empty:
        nxt = upcoming.iloc[0]
        season, week = int(nxt.season), int(nxt.week)
        wid = f"{season}-{week:02d}"
        have = any(w["id"] == wid for w in index["weeks"])
        days = (nxt.ko - now).total_seconds() / 86400
        prev_ok = not index["weeks"] or index["weeks"][0].get("scored") or now >= datetime.fromisoformat(index["weeks"][0]["lockAt"])
        if not have and (a.build or (days <= 6 and prev_ok)):
            wk = build(season, week, games, now)
            index["weeks"].insert(0, {"id": wid, "season": season, "week": week, "lockAt": wk["lockAt"], "scored": False})
            index["weeks"] = index["weeks"][:20]
            save(index, wk)
            changed = True
            print(f"built {wid}: lock {wk['lockAt']}")
            for c in wk["calls"]:
                print("  ", c["slot"], " vs ".join(f"{t['name']} ({t['avg']})" for t in c["options"]))
        else:
            print(f"next week {wid}: {'exists' if have else f'not due ({days:.1f} days out)'}")
    print("changed" if changed else "no change")


if __name__ == "__main__":
    main()
