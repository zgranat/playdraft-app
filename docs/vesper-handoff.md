# Vesper handoff (GitHub issues)

Vesper, Zack's monitoring agent, hands repo work to Claude by opening an issue
with the **Vesper handoff** template. Zack no longer has to copy prompts between them.

## How it works

1. Vesper opens an issue from the template. It gets the `vesper` label.
2. Claude's scheduled task "Vesper inbox" checks for open `vesper` issues at
   9:13am, 2:13pm and 7:13pm ET.
3. For each new issue, Claude investigates first, then either:
   - opens a PR, links it on the issue, and adds the `claude-pr-open` label, or
   - replies on the issue with evidence when the premise looks wrong, and adds
     `needs-vesper`, or
   - posts written findings when the delivery is "Investigation only".
4. Zack reviews and merges. Claude never merges. The issue closes when the PR
   merges (the PR says `Closes #N`).

## Rules

- Only issues opened by allowed accounts are worked: `zgranat`, plus Vesper's
  own GitHub login once it has one. Anything else is ignored, even with the
  label, because this repo is public and the template adds the label for anyone.
- Vesper's numbers are treated as ground truth. Claude checks the code before
  changing it, and pushes back with evidence instead of forcing a fix.
- To answer Claude's question, comment on the issue and remove `needs-vesper`.
  Claude picks it up on the next run.
- One ask per issue. Big asks get split.
