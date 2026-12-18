#!/usr/bin/env python3
"""
Team Handoffs: hand-picked pairs from one franchise, for posting in that team's
subreddit or fan pages. Each opens as a bonus board at #/handoff?g=<id>
(short link playdraft.app/t/<id>), with its own stats, never the daily streak.

    python3 scripts/social/team_bonus.py

Edit PAIRS below, then run it. It checks each pair (never teammates, solvable,
a known one-step route) and writes public/handoff/teams.json. gameday.py copies
those entries into bonus.json on every run, so they stay live.
"""
import json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from mine_handoff import Graph, connectors, KNOWN_OFF  # noqa: E402

# id: (team label, start player, end player, preferred route player)
PAIRS = {
    "ravens": ("Ravens", "Ray Lewis", "Lamar Jackson", "Joe Flacco"),
    "bengals": ("Bengals", "Carson Palmer", "Joe Burrow", "Carlos Dunlap"),
    "bears": ("Bears", "Khalil Mack", "Caleb Williams", "Cole Kmet"),
}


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
    (ROOT / "public/handoff/teams.json").write_text(json.dumps(out, indent=1) + "\n")


if __name__ == "__main__":
    main()
