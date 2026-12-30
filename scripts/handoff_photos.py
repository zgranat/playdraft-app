#!/usr/bin/env python3
"""
Free-to-use player photos for Handoff.

    python3 scripts/handoff_photos.py          # stamp the data files, write the credits page
    python3 scripts/handoff_photos.py --check  # fail if a photo, credit or stamp is missing

The faces in Handoff come from the NFL's photo site (each player's "h"). For
most players who retired before about 2016 that site serves a blank helmet.
scripts/data/handoff-photos.json lists players who have a photo on Wikimedia
Commons under a license that allows this use, each with its author, license
and source. The cropped picture is public/handoff/faces/<player id>.jpg.

A player with one gets "ph": 1 in players.json and pools/*.json, and the game
shows that file first (Face in src/startSitUi.js). mine_handoff.py and
team_bonus.py call mark() so a rebuild keeps the photos.

The licenses need a visible credit: public/photo-credits.html, linked from the
Handoff page. Clips we post can't carry one, so play-clips.mjs blocks these
photos and records the helmet instead.

ADDING A PLAYER: be sure the photo is of him (Commons category with the same
birth year, or a caption naming him with his team). Same-named people are
common. Then save the crop, add the entry and run this script.
"""
import html, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HO = ROOT / "public/handoff"
LIST = ROOT / "scripts/data/handoff-photos.json"
PAGE = ROOT / "public/photo-credits.html"
FREE = re.compile(r"^(CC0|CC BY(-SA)? \d\.\d|Public domain)", re.I)


def photos():
    return json.loads(LIST.read_text()) if LIST.exists() else {}


def mark(players):
    """Set "ph" on every player we have a photo of, and only on them."""
    ph = photos()
    for p in players:
        p.pop("ph", None)
        if p["id"] in ph and ph[p["id"]]["name"] == p["n"]:
            p["ph"] = 1
    return players


def files():
    return [HO / "players.json", *sorted((HO / "pools").glob("*.json"))]


def credits_page(ph):
    esc = html.escape
    rows = []
    for e in sorted(ph.values(), key=lambda e: e["name"]):
        lic = esc(e["license"])
        if e.get("licenseUrl"):
            lic = f'<a href="{esc(e["licenseUrl"])}">{lic}</a>'
        rows.append(f'<li><b>{esc(e["name"])}</b>: <a href="{esc(e["page"])}">photo</a> by {esc(e["author"])}, {lic}</li>')
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Photo credits · PlayDraft</title>
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon-32.png?v=2">
<style>
  body {{ margin: 0; background: #f3f4f6; color: #111827; font: 15px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; padding: 32px 20px; }}
  main {{ max-width: 640px; margin: 0 auto; }}
  h1 {{ font-size: 28px; line-height: 1.15; margin: 0 0 10px; }}
  p, li {{ color: #4b5563; }}
  ul {{ padding-left: 18px; }}
  li {{ margin-bottom: 6px; overflow-wrap: anywhere; }}
  b {{ color: #111827; }}
  a {{ color: #1d4ed8; }}
  @media (prefers-color-scheme: dark) {{ body {{ background: #0b0f19; color: #f3f4f6; }} p, li {{ color: #a3acba; }} b {{ color: #f3f4f6; }} a {{ color: #60a5fa; }} }}
</style>
</head>
<body>
<main>
  <h1>Photo credits</h1>
  <p>These Handoff player photos come from Wikimedia Commons. Each one was cropped to the face and made smaller. The crops keep the license listed next to them. The photographers and players have no tie to PlayDraft and don't endorse it.</p>
  <ul>
{chr(10).join("    " + r for r in rows)}
  </ul>
  <p><a href="/#/handoff">Back to Handoff</a></p>
</main>
</body>
</html>
"""


def check(ph):
    bad = []
    for i, e in ph.items():
        if not (HO / f"faces/{i}.jpg").exists():
            bad.append(f"{e['name']}: no faces/{i}.jpg")
        if not FREE.match(e["license"]):
            bad.append(f"{e['name']}: license {e['license']!r} is not on the free list")
        if not e["author"] or not e["page"].startswith("https://commons.wikimedia.org/"):
            bad.append(f"{e['name']}: author or source missing")
    bad += [f"{f.name}: no entry in the list" for f in (HO / "faces").glob("*.jpg") if f.stem not in ph]
    for f in files():
        d = json.loads(f.read_text())
        want = json.dumps(mark(json.loads(json.dumps(d["players"]))))
        if want != json.dumps(d["players"]):
            bad.append(f"{f.name}: photo marks out of date")
    if not PAGE.exists() or PAGE.read_text() != credits_page(ph):
        bad.append("photo-credits.html is out of date")
    return bad


def main():
    ph = photos()
    if "--check" not in sys.argv[1:]:
        for f in files():
            d = json.loads(f.read_text())
            mark(d["players"])
            f.write_text(json.dumps(d, separators=(",", ":")))
        PAGE.write_text(credits_page(ph))
    bad = check(ph)
    print("\n".join(bad) or f"{len(ph)} photos, all credited")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
