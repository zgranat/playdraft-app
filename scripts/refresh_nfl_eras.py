"""Rebuild scripts/data/nfl-last-season.json, the era list behind the Four Downs
difficulty check (scripts/fourdowns-difficulty.js).

For every NFL player whose last season was 1990 or later, it records that last
season, keyed by the same normalized name the checker uses (upper case, no
dots, no Jr./Sr./II/III). Players who retired before 1990 are left out, so a
name that is not in the file counts as "old era or not found".

Source: nflverse players.csv (public GitHub release). Run it when a new season
starts, or when the checker flags a modern player it cannot find:

    python3 scripts/refresh_nfl_eras.py
"""
import csv
import io
import json
import os
import re
import urllib.request

URL = "https://github.com/nflverse/nflverse-data/releases/download/players/players.csv"
OUT = os.path.join(os.path.dirname(__file__), "data", "nfl-last-season.json")


def norm(n):
    n = n.upper().replace(".", "")
    n = re.sub(r"[^A-Z' -]", "", n)
    n = re.sub(r"\b(JR|SR|II|III|IV|V)\b", "", n)
    return re.sub(r"\s+", " ", n).strip()


def main():
    raw = urllib.request.urlopen(URL, timeout=120).read().decode("utf-8")
    last = {}
    for r in csv.DictReader(io.StringIO(raw)):
        try:
            y = int(r["last_season"])
        except (TypeError, ValueError):
            continue
        names = {r["display_name"]}
        for alt in (r.get("football_name"), r.get("common_first_name")):
            if alt and r.get("last_name"):
                names.add(f"{alt} {r['last_name']}")
        for n in names:
            k = norm(n)
            if k:
                last[k] = max(last.get(k, 0), y)
    by_year = {}
    for k, y in last.items():
        if y >= 1990:
            by_year.setdefault(str(y), []).append(k)
    out = {"source": URL, "note": "Last NFL season by normalized name, 1990 or later only.",
           "years": {y: sorted(v) for y, v in sorted(by_year.items())}}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"wrote {OUT}: {sum(len(v) for v in by_year.values())} names")


if __name__ == "__main__":
    main()
