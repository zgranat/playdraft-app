#!/usr/bin/env python3
"""
Game-day posts: tonight's two quarterbacks as a Threads poll plus a playable
"bonus" Handoff that links them.

    python3 scripts/social/gameday.py            # next 9 days of games
    python3 scripts/social/gameday.py --days 14

Writes two files (both are rebuilt each run; past games drop off):

  public/handoff/bonus.json     {game_id: {a, b, par, route, alts, wild, label, kickoff}}
                                 the Handoff page opens one at #/handoff?g=<game_id>
                                 (short link playdraft.app/g/<game_id>).
  public/social/gameday.json    [{id, kickoff, label, away, home, qbA, qbB, par, slot}]
                                 what api/gameday-post.js posts, a few hours before kickoff.

Which games: every game that isn't in the Sunday 1pm/4pm window (Thursday,
Saturday, Sunday night, Monday, holidays), plus the one Sunday-afternoon game
whose two QBs are best known. Starting QBs come from nflverse games.csv, which
fills them in for the coming week. A game is skipped when either QB isn't in
the Handoff player pool, or the two were ever teammates (nothing to connect).
"""
import argparse, csv, datetime as dt, io, json, sys
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from mine_handoff import Graph, connectors, KNOWN_OFF  # noqa: E402

GAMES = "https://raw.githubusercontent.com/nflverse/nfldata/master/data/games.csv"
ET = ZoneInfo("America/New_York")
SLOTS = {"Thursday": "TNF", "Monday": "MNF", "Saturday": "Saturday"}


def slot_of(kick):
    day = kick.strftime("%A")
    if day == "Sunday":
        return "SNF" if kick.hour >= 19 else "Sunday"
    if kick.month == 12 and kick.day == 25:
        return "Christmas"
    return SLOTS.get(day, day)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=9)
    ap.add_argument("--now", default=None, help="pretend time, ISO")
    args = ap.parse_args()
    now = dt.datetime.fromisoformat(args.now).astimezone(ET) if args.now else dt.datetime.now(ET)

    data = json.loads((ROOT / "public/handoff/players.json").read_text())
    g = Graph(data)
    idx = {p["id"]: i for i, p in enumerate(data["players"])}

    rows = list(csv.DictReader(io.StringIO(requests.get(GAMES, timeout=60).text)))
    games = []
    for r in rows:
        if not r["gameday"] or not r["gametime"]:
            continue
        kick = dt.datetime.fromisoformat(f"{r['gameday']}T{r['gametime']}").replace(tzinfo=ET)
        if not (now < kick <= now + dt.timedelta(days=args.days)):
            continue
        if r["away_score"]:  # already played
            continue
        a, b = r["away_qb_id"], r["home_qb_id"]
        if a not in idx or b not in idx:
            print(f"skip {r['game_id']}: QB not in the pool ({r['away_qb_name'] or '?'} / {r['home_qb_name'] or '?'})")
            continue
        ia, ib = idx[a], idx[b]
        if ib in g.mates[ia]:
            print(f"skip {r['game_id']}: {r['away_qb_name']} and {r['home_qb_name']} were teammates")
            continue
        sol = g.solve(ia, ib)
        if not sol:
            print(f"skip {r['game_id']}: no route")
            continue
        links, _routes, path, wild = sol
        if links < 2:  # the QBs link straight through the wild card: nothing to solve
            print(f"skip {r['game_id']}: {r['away_qb_name']} and {r['home_qb_name']} link directly (coach/college)")
            continue
        alts = []
        if links == 2:
            con = connectors(g, ia, ib)
            known = sorted((u for u in con if g.P[u]["r"] < KNOWN_OFF), key=lambda u: (con[u], g.P[u]["r"]))
            if known:  # prefer a par route through a player fans know
                path = [ia, known[0], ib]
                wild = bool(con[known[0]])
            alts = [g.P[u]["id"] for u in known[:5]]
        slot = slot_of(kick)
        games.append({
            "id": r["game_id"], "kickoff": kick.isoformat(), "slot": slot,
            "away": r["away_team"], "home": r["home_team"],
            "label": f"{r['away_team']} @ {r['home_team']}",
            "qbA": {"id": a, "n": g.P[ia]["n"]}, "qbB": {"id": b, "n": g.P[ib]["n"]},
            "fame": g.P[ia]["r"] + g.P[ib]["r"],
            "bonus": {"a": a, "b": b, "par": links, "route": [g.P[i]["id"] for i in path], "alts": alts, "wild": bool(wild)},
        })

    # Sunday afternoon: keep only the best-known QB matchup of each Sunday.
    keep, best_sun = [], {}
    for x in games:
        if x["slot"] == "Sunday":
            d = x["kickoff"][:10]
            if d not in best_sun or x["fame"] < best_sun[d]["fame"]:
                best_sun[d] = x
        else:
            keep.append(x)
    keep += best_sun.values()
    keep.sort(key=lambda x: x["kickoff"])

    bonus = {x["id"]: {**x["bonus"], "label": f"{x['label']} · {x['slot']}", "kickoff": x["kickoff"]} for x in keep}
    # Team Handoffs (scripts/social/team_bonus.py) ride along so their links stay live.
    teams = ROOT / "public/handoff/teams.json"
    if teams.exists():
        bonus.update(json.loads(teams.read_text()))
    out = [{k: v for k, v in x.items() if k not in ("bonus", "fame")} | {"par": x["bonus"]["par"]} for x in keep]
    (ROOT / "public/handoff/bonus.json").write_text(json.dumps(bonus, indent=1) + "\n")
    (ROOT / "public/social").mkdir(exist_ok=True)
    (ROOT / "public/social/gameday.json").write_text(json.dumps({"games": out}, indent=1) + "\n")
    for x in out:
        print(f"{x['kickoff'][:16]} {x['slot']:9} {x['label']:10} {x['qbA']['n']} vs {x['qbB']['n']} par {x['par']}")


if __name__ == "__main__":
    main()
