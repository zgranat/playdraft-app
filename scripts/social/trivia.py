#!/usr/bin/env python3
"""
Daily no-link Threads question: posts people answer in the replies.

    python3 scripts/social/trivia.py            # keep 21 days ahead
    python3 scripts/social/trivia.py --days 30

Writes public/social/trivia.json, {date or date+'pm': {kind, text, poll?, answers}}. Days
already written never change, so a post is never rewritten after preview.
api/threads-post.js?kind=trivia posts today's entry around 1pm ET, ?kind=triviapm
the "<date>pm" entry around 8pm ET.

Why: every other post we make is a puzzle plus a link, which reads as an ad
and gives nobody a reason to reply. These are plain questions a fan can
answer in one line, built from the Handoff teammate data, so they are
always true. Three kinds rotate:

  both   "Name a player who was teammates with both A and B." (2-6 known answers)
  teams  "Name a player who played for both the X and the Y."  (5+ known answers)
  poll   "Better career: A or B?" with a 2-option poll (same position, same era)
"""
import argparse, collections, datetime as dt, json, random, sys
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from mine_handoff import Graph, KNOWN_OFF, KNOWN_DEF  # noqa: E402

TEAM = {
    "ARI": "Cardinals", "ATL": "Falcons", "BAL": "Ravens", "BUF": "Bills", "CAR": "Panthers", "CHI": "Bears",
    "CIN": "Bengals", "CLE": "Browns", "DAL": "Cowboys", "DEN": "Broncos", "DET": "Lions", "GB": "Packers",
    "HOU": "Texans", "IND": "Colts", "JAX": "Jaguars", "KC": "Chiefs", "LA": "Rams", "LAR": "Rams", "STL": "Rams",
    "LAC": "Chargers", "SD": "Chargers", "LV": "Raiders", "OAK": "Raiders", "MIA": "Dolphins", "MIN": "Vikings",
    "NE": "Patriots", "NO": "Saints", "NYG": "Giants", "NYJ": "Jets", "PHI": "Eagles", "PIT": "Steelers",
    "SEA": "Seahawks", "SF": "49ers", "TB": "Buccaneers", "TEN": "Titans", "WAS": "Commanders",
}
GROUP = {"QB": "QB", "RB": "RB", "FB": "RB", "WR": "WR", "TE": "TE"}
CLOSERS = [
    "Drop yours below. No googling.",
    "First answer in the replies wins nothing but respect.",
    "Go. Replies are open.",
    "Bonus points for the most obscure correct answer.",
]


def years(p):
    ys = [int(s[-2:]) for s in p["s"]]
    return min(ys), max(ys)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=21)
    args = ap.parse_args()
    today = dt.datetime.now(ZoneInfo("America/New_York")).date()

    data = json.loads((ROOT / "public/handoff/players.json").read_text())
    g = Graph(data)
    P = g.P
    known = [i for i, p in enumerate(P) if p["r"] < (KNOWN_OFF if p["p"] in GROUP else KNOWN_DEF)]
    famous = [i for i, p in enumerate(P) if p["f"]]
    known_set = set(known)

    out_path = ROOT / "public/social/trivia.json"
    out = json.loads(out_path.read_text()) if out_path.exists() else {}
    out = {d: v for d, v in out.items() if d >= (today - dt.timedelta(days=7)).isoformat()}
    used = {name for v in out.values() for name in v.get("used", [])}

    # Team franchises for "played for both": map old codes to today's club.
    canon = {"STL": "LA", "LAR": "LA", "SD": "LAC", "OAK": "LV"}
    teams_of = {i: {canon.get(s[:-2], s[:-2]) for s in P[i]["s"]} for i in known}
    pair_count = collections.Counter()
    pair_players = collections.defaultdict(list)
    for i, ts in teams_of.items():
        for a in ts:
            for b in ts:
                if a < b:
                    pair_count[(a, b)] += 1
                    pair_players[(a, b)].append(i)

    # Two questions a day (Zack, Dec 27 2026): "<date>" at 1pm ET and
    # "<date>pm" at 8pm ET, a different kind and closer from the 1pm one.
    slots = [(today + dt.timedelta(days=k), pm) for k in range(args.days) for pm in (0, 1)]
    for d, pm in slots:
        key = d.isoformat() + ("pm" if pm else "")
        if key in out:
            continue
        rng = random.Random(f"trivia-{key}")
        kind = ["both", "teams", "poll"][(d.toordinal() + pm) % 3]
        closer = CLOSERS[(d.toordinal() + 2 * pm) % len(CLOSERS)]
        entry = None
        for _ in range(4000):
            if kind == "both":
                a, b = rng.sample(famous, 2)
                if b in g.mates[a] or P[a]["n"] in used or P[b]["n"] in used:
                    continue
                common = sorted((g.mates[a] & g.mates[b]) & known_set, key=lambda u: P[u]["r"])
                if not (2 <= len(common) <= 6):
                    continue
                entry = {"kind": kind, "text": f"Name a player who was teammates with both {P[a]['n']} and {P[b]['n']}. 🏈\n\n{closer}",
                         "answers": [P[u]["n"] for u in common], "used": [P[a]["n"], P[b]["n"]]}
            elif kind == "teams":
                pairs = [p for p, c in pair_count.items() if 5 <= c <= 40 and f"{p[0]}-{p[1]}" not in used]
                a, b = rng.choice(pairs)
                ans = sorted(pair_players[(a, b)], key=lambda u: P[u]["r"])
                entry = {"kind": kind, "text": f"Name a player who played for both the {TEAM[a]} and the {TEAM[b]}. 🏈\n\n{closer}",
                         "answers": [P[u]["n"] for u in ans[:12]], "used": [f"{a}-{b}"]}
            else:
                a, b = rng.sample(famous, 2)
                pa, pb = P[a], P[b]
                if pa["r"] > 60 or pb["r"] > 60:
                    continue  # debates need two names everyone knows
                if GROUP.get(pa["p"]) is None or GROUP.get(pa["p"]) != GROUP.get(pb["p"]):
                    continue
                (a0, a1), (b0, b1) = years(pa), years(pb)
                if min(a1, b1) - max(a0, b0) < 2 or pa["n"] in used or pb["n"] in used:
                    continue  # careers need to overlap: a real debate, not old vs new
                la, lb = pa["n"].split()[-1], pb["n"].split()[-1]
                if la == lb or len(la) > 25 or len(lb) > 25:
                    continue
                entry = {"kind": kind, "text": f"Better career: {pa['n']} or {pb['n']}? 🏈\n\nVote, then make your case in the replies.",
                         "poll": {"option_a": la, "option_b": lb}, "answers": [], "used": [pa["n"], pb["n"]]}
            break
        if entry:
            out[key] = entry
            used.update(entry["used"])
            print(key, entry["kind"], entry["text"].split("\n")[0], entry["answers"][:4])
    out_path.parent.mkdir(exist_ok=True)
    out_path.write_text(json.dumps(dict(sorted(out.items())), indent=1) + "\n")


if __name__ == "__main__":
    main()
