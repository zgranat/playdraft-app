#!/usr/bin/env python3
"""
Team Handoffs: hand-picked pairs from one franchise, for posting in that team's
subreddit or fan pages. Each opens as a bonus board at #/handoff?g=<id>
(short link playdraft.app/t/<id>), with its own stats, never the daily streak.

    python3 scripts/social/team_bonus.py

Edit PAIRS below, then run it. It checks each pair (never teammates, solvable,
a known one-step route) and writes public/handoff/teams.json. gameday.py copies
those entries into bonus.json on every run, so they stay live.

DRIVES are longer team Handoffs that cross eras (Elway to Nix). The daily
player pool starts in 2002, so each drive has its own pool of everyone who was
on that team's roster since `since`, in public/handoff/pools/<id>.json. In the
game only that team's teammates link, there is no wild card, and a completion
is a first down. The pool files are built once; pass --refresh to rebuild them
with the current rosters:

    python3 scripts/social/team_bonus.py --refresh
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from mine_handoff import FIRST, REL, Graph, connectors, get, KNOWN_OFF  # noqa: E402

# id: (team label, start player, end player, preferred route player)
PAIRS = {
    "ravens": ("Ravens", "Ray Lewis", "Lamar Jackson", "Joe Flacco"),
    "bengals": ("Bengals", "Carson Palmer", "Joe Burrow", "Carlos Dunlap"),
    "bears": ("Bears", "Khalil Mack", "Caleb Williams", "Cole Kmet"),
}

# id: route = the answer shown at the end (must be a shortest chain).
# known = fan favorites, best known first. They lead the search results, and
# tips and Rookie picks prefer them.
DRIVES = {
    "broncos": {
        "team": "Broncos", "abbr": "DEN", "since": 1983,
        "route": ["John Elway", "Rod Smith", "Champ Bailey", "Demaryius Thomas", "Courtland Sutton", "Bo Nix"],
        "known": [
            "John Elway", "Peyton Manning", "Terrell Davis", "Von Miller", "Shannon Sharpe", "Champ Bailey",
            "Demaryius Thomas", "Rod Smith", "Bo Nix", "Pat Surtain II", "Courtland Sutton", "Ed McCaffrey",
            "Steve Atwater", "Emmanuel Sanders", "Tim Tebow", "Jay Cutler", "Brandon Marshall", "Jake Plummer",
            "Clinton Portis", "Jason Elam", "Tom Nalen", "John Lynch", "Al Wilson", "Karl Mecklenburg",
            "Chris Harris Jr.", "Aqib Talib", "DeMarcus Ware", "Elvis Dumervil", "Wes Welker", "Eric Decker",
            "Julius Thomas", "Knowshon Moreno", "C.J. Anderson", "Phillip Lindsay", "Jerry Jeudy", "Russell Wilson",
            "Javonte Williams", "Justin Simmons", "Garett Bolles", "Quinn Meinerz", "Nik Bonitto", "Zach Allen",
            "Marvin Mims Jr.", "Brandon McManus", "T.J. Ward", "Derek Wolfe", "Danny Trevathan", "Malik Jackson",
            "Matt Prater", "Ryan Clady", "Brian Dawkins", "Kyle Orton", "D.J. Williams", "Brian Griese",
            "Mike Anderson", "Tatum Bell", "Trevor Pryce", "Bill Romanowski", "Neil Smith", "Gary Zimmerman",
            "Mark Schlereth", "Matt Lepsis", "Dennis Smith", "Vance Johnson", "Mark Jackson", "Ricky Nattiel",
            "Simon Fletcher", "Sammy Winder", "Bobby Humphrey", "Rich Karlis", "Louis Wright", "Randy Gradishar",
            "Olandis Gary", "Ashley Lelie", "Tony Scheffler", "Eddie Royal", "Peyton Hillis", "Bradley Chubb",
            "Noah Fant", "Drew Lock", "Teddy Bridgewater", "Joe Flacco", "Case Keenum", "Melvin Gordon",
        ],
    },
}


def name_key(n):
    return re.sub(r"\s+(jr|sr|ii|iii|iv)$", "", re.sub(r"[.']", "", n.lower())).strip()


def build_pool(cfg):
    """Everyone on one team's roster since cfg["since"], in players.json's shape."""
    import pandas as pd
    now = json.loads((ROOT / "public/handoff/players.json").read_text())
    last = 2000 + max(int(s[-2:]) for p in now["players"] for s in p["s"])
    rows = []
    for y in range(cfg["since"], last + 1):
        if y < FIRST:   # season rosters: no weekly ones exist, so injured reserve counts too
            d = get(f"r{y}.csv", f"{REL}rosters/roster_{y}.csv")
            d = d[d.status.isin(["ACT", "RES"])]
        else:
            d = get(f"rw{y}.csv", f"{REL}weekly_rosters/roster_weekly_{y}.csv", y == last)
            d = d[(d.status == "ACT") & (d.game_type == "REG")]
        rows.append(d[d.team == cfg["abbr"]][["season", "full_name", "position", "gsis_id", "headshot_url"]])
    r = pd.concat(rows)
    # Some 1980s rows have no player id. Use the id from the same name's other
    # seasons, or make one from the name.
    ids = {name_key(n): i for n, i in r[r.gsis_id.notna()][["full_name", "gsis_id"]].itertuples(index=False)}
    r["id"] = [i if isinstance(i, str) else ids.get(name_key(n), "x-" + name_key(n).replace(" ", "-"))
               for i, n in zip(r.gsis_id, r.full_name)]
    people = get("players.csv", f"{REL}players/players.csv").set_index("gsis_id")
    fame = {name_key(n): i for i, n in enumerate(cfg["known"])}
    schools, players = {}, []
    for pid, g in r.groupby("id"):
        row = people.loc[pid] if pid in people.index else None
        txt = lambda v: v if isinstance(v, str) else ""
        name = txt(row.display_name) if row is not None else g.full_name.iloc[-1]
        shots = ([txt(row.headshot)] if row is not None else []) + [txt(h) for h in g.headshot_url[::-1]]
        shot = next((h.split("/image/", 1)[1] for h in shots if "/image/" in h), "")
        col = [c.strip() for c in txt(row.college_name).split(";") if c.strip()] if row is not None else []
        years = sorted(set(int(y) for y in g.season))
        k = fame.get(name_key(name))
        players.append({"id": pid, "n": name, "p": (txt(row.position) if row is not None else "") or txt(g.position.iloc[-1]),
                        "c": [schools.setdefault(c, len(schools)) for c in col],
                        "s": [f"{cfg['abbr']}{y % 100:02d}" for y in years], "h": shot, "f": int(k is not None),
                        # after the known names, longer-serving players rank higher
                        "r": k if k is not None else len(fame) + 20 * max(0, 15 - len(years))})
    missing = set(fame) - {name_key(p["n"]) for p in players}
    assert not missing, f"not on a {cfg['team']} roster: {missing}"
    players.sort(key=lambda p: (p["r"], p["n"]))
    return {"since": cfg["since"], "only": cfg["team"], "colleges": list(schools), "coaches": {}, "players": players}


def drive(tid, cfg, refresh):
    f = ROOT / f"public/handoff/pools/{tid}.json"
    if refresh or not f.exists():
        f.parent.mkdir(exist_ok=True)
        f.write_text(json.dumps(build_pool(cfg), separators=(",", ":")))
    g = Graph(json.loads(f.read_text()))
    ix = {p["n"]: i for i, p in reversed(list(enumerate(g.P)))}
    route = [ix[n] for n in cfg["route"]]
    dist, routes, _ = g.bfs(route[0])
    for a, b in zip(route, route[1:]):
        assert b in g.mates[a], f"{tid}: {g.P[a]['n']} and {g.P[b]['n']} were never teammates"
    assert dist[route[-1]] == len(route) - 1, f"{tid}: a shorter chain exists ({dist[route[-1]]} links)"
    print(f"{tid}: {' -> '.join(cfg['route'])} ({len(g.P)} players, {routes[route[-1]]} shortest chains)")
    ids = [g.P[i]["id"] for i in route]
    return {"a": ids[0], "b": ids[-1], "par": len(ids) - 1, "route": ids, "alts": [], "wild": False,
            "label": f"{cfg['team']} Handoff", "team": cfg["team"], "pool": tid}


def main():
    data = json.loads((ROOT / "public/handoff/players.json").read_text())
    g = Graph(data)
    P = g.P
    ix = {p["n"]: i for i, p in enumerate(P)}
    out = {}
    for tid, (team, a, b, via) in PAIRS.items():
        ia, ib, iv = ix[a], ix[b], ix[via]
        assert ib not in g.mates[ia], f"{tid}: {a} and {b} were teammates"
        con = connectors(g, ia, ib)
        assert iv in con and not con[iv], f"{tid}: {via} doesn't link {a} and {b}"
        alts = [iv] + sorted((u for u in con if not con[u] and u != iv and P[u]["r"] < KNOWN_OFF), key=lambda u: P[u]["r"])[:4]
        out[tid] = {"a": P[ia]["id"], "b": P[ib]["id"], "par": 2,
                    "route": [P[ia]["id"], P[iv]["id"], P[ib]["id"]],
                    "alts": [P[u]["id"] for u in alts], "wild": False,
                    "label": f"{team} Handoff", "team": team}
        print(f"{tid}: {a} -> {b} via {', '.join(P[u]['n'] for u in alts)}")
    for tid, cfg in DRIVES.items():
        out[tid] = drive(tid, cfg, "--refresh" in sys.argv[1:])
    (ROOT / "public/handoff/teams.json").write_text(json.dumps(out, indent=1) + "\n")


if __name__ == "__main__":
    main()
