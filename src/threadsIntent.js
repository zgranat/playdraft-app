/* Threads' web "intent/post" link turns every emoji in the prefilled text
 * into a broken "?" box (U+FFFD), even though the URL is valid UTF-8. Plain
 * symbols such as ✓ ✗ ★ ■ □ ➜ come through fine (tested Dec 15, 2026). So the
 * POST TO THREADS buttons send a plain-symbol version of the share; copy and
 * the native share sheet keep the emoji, which paste into Threads fine.
 *
 * Squares become symbols that keep their meaning without colour:
 *   Handoff / Start/Sit: 🟩 ✓ (link / right call), 🟥 ✗ (miss), 🟨 ★ (wild card).
 *   Four Downs (blocks: true): colours mean difficulty there, so every solved
 *   group row is ■■■■ and an unsolved one □□□□.
 * Any other emoji is dropped, along with the space it leaves behind. */
const MARKS = { "\u{1F7E9}": "✓", "\u{1F7E5}": "✗", "\u{1F7E8}": "★", "⬛": "□", "\u{1F4A1}": "tip" };
const BLOCKS = { "\u{1F7E9}": "■", "\u{1F7E5}": "■", "\u{1F7E8}": "■", "\u{1F7E6}": "■", "\u{1F7EA}": "■", "\u{1F7E7}": "■", "⬛": "□", "\u{1F4A1}": "tip" };

export function threadsSafe(text, { blocks = false } = {}) {
  let s = String(text);
  for (const [k, v] of Object.entries(blocks ? BLOCKS : MARKS)) s = s.split(k).join(v);
  // Drop remaining emoji (plus variation selectors / joiners / skin tones).
  s = s.replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}]/gu, "");
  // Tidy the gaps a dropped emoji leaves: "#6  · X" / "line \n" / leading "· ".
  return s.split("\n").map(l => l.replace(/ {2,}/g, " ").replace(/^ ?· /, "").replace(/ +$/, "").replace(/^ +/, "")).join("\n");
}

export const threadsIntentUrl = (text, opts) =>
  `https://www.threads.com/intent/post?text=${encodeURIComponent(threadsSafe(text, opts))}`;
