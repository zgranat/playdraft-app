/* The finished Handoff as one card, built to be screenshotted: the route, the
 * score and the puzzle's address together on one phone screen. RouteCard is
 * what the page shows; routePicture draws the same card to a PNG, sent from the
 * share icon in the card's corner (left off the picture). Both read their sizes from sizesFor, so change those in one place.
 *
 * r = {
 *   kicker: "PLAYDRAFT · COMMANDERS", won, score: "4 plays", perfect: true,
 *   marks: ["Pick from four"], grid: "🟩🟩🏈", link: "playdraft.app/commanders",
 *   rows: [{ id, face, name, meta, tag, link: { text, short, color } | null }]   // link = to the row above
 * } */
import { DISPLAY, BODY, CLUB, Face, faceSrcs, initials } from "./startSitUi";

const NAVY = "#0B1530", GREEN = "#16A34A", LIGHT_GREEN = "#4ADE80", LIGHT_RED = "#FCA5A5", GOLD = "#FACC15";
const HEAD = 62, FOOT = 40, PAD = 6;

// Row heights by route length. Six players (the usual team route) come to about
// 435px, which fits under the site header on the smallest iPhone. Very long
// routes move the shared years onto the player's own line.
const sizesFor = n => (n <= 6 ? { row: 38, link: 18, face: 34, name: 20 }
  : n <= 9 ? { row: 32, link: 15, face: 28, name: 18 }
  : { row: 28, link: 0, face: 24, name: 16 });

const cut = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };

export default function RouteCard({ C, r, onShare }) {
  const s = sizesFor(r.rows.length);
  return (
    <div data-route-card="" style={{ border: `1px solid ${C.line}`, borderRadius: "12px", overflow: "hidden", background: C.panel }}>
      <div style={{ height: HEAD, boxSizing: "border-box", padding: onShare ? "0 0 0 12px" : "0 12px", background: NAVY, color: "#fff", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: "13px", lineHeight: "15px", letterSpacing: "1px", color: "#A3B3D9", ...cut }}>{r.kicker}</div>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: "32px", lineHeight: "30px" }}>HANDOFF</div>
        </div>
        <div style={{ textAlign: "right", flex: "none" }}>
          <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontStyle: "italic", fontSize: r.won ? "25px" : "20px", lineHeight: r.won ? "26px" : "20px", color: r.won ? LIGHT_GREEN : LIGHT_RED }}>{r.won ? "TOUCHDOWN" : <>TURNOVER<br />ON DOWNS</>}</div>
          <div style={{ fontFamily: BODY, fontWeight: 600, fontSize: "13px", lineHeight: "18px", display: "flex", justifyContent: "flex-end", gap: "7px" }}>
            {[r.score, ...r.marks].filter(Boolean).join(" · ")}
            {r.perfect && <span style={{ fontFamily: DISPLAY, fontWeight: 800, letterSpacing: ".5px", background: GOLD, color: NAVY, borderRadius: "4px", padding: "0 6px" }}>★ PERFECT</span>}
          </div>
        </div>
        {onShare && (
          <button onClick={onShare} aria-label="Send a picture of your route" title="Send a picture of your route"
            style={{ flex: "none", width: "40px", height: HEAD, marginLeft: "-6px", padding: 0, border: "none", background: "none", color: "#A3B3D9", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 15V3M7.5 7.5 12 3l4.5 4.5M6 11H5v10h14V11h-1" /></svg>
          </button>
        )}
      </div>
      <div style={{ padding: `${PAD}px 12px` }}>
        {r.rows.map(p => (
          <div key={p.id}>
            {p.link && s.link > 0 && (
              <div style={{ height: s.link, display: "flex", alignItems: "center", gap: s.face / 2 + 8, paddingLeft: s.face / 2 - 1.5 }}>
                <div style={{ width: "3px", height: "100%", flex: "none", background: p.link.color || C.line }} />
                <div style={{ fontSize: "13px", lineHeight: `${s.link}px`, fontWeight: 600, color: C.muted, ...cut }}>{p.link.text}</div>
              </div>
            )}
            <div style={{ height: s.row, display: "flex", alignItems: "center", gap: "10px" }}>
              <Face t={p.face} size={s.face} />
              <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "baseline", gap: "7px" }}>
                <div style={{ fontFamily: DISPLAY, fontWeight: 800, fontSize: s.name, lineHeight: 1.1, textTransform: "uppercase", ...cut }}>{p.name}</div>
                <span style={{ fontSize: "12px", color: C.dim, flex: "none" }}>{p.meta}</span>
              </div>
              {p.link && !s.link && <span style={{ fontSize: "12px", fontWeight: 600, color: C.muted, flex: "none", maxWidth: "58%", ...cut }}>{p.link.short}</span>}
              {p.tag && <span style={{ flex: "none", fontFamily: DISPLAY, fontWeight: 800, fontSize: "13px", lineHeight: "20px", letterSpacing: "1px", color: "#fff", background: p.tag === "START" ? "#334155" : GREEN, padding: "0 7px", borderRadius: "4px" }}>{p.tag}</span>}
            </div>
          </div>
        ))}
      </div>
      <div style={{ height: FOOT, padding: "0 12px", background: GREEN, color: "#fff", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
        <span style={{ fontFamily: BODY, fontWeight: 700, fontSize: "16px", minWidth: 0, ...cut }}>{r.link}</span>
        <span style={{ fontSize: "13px", flex: "none", background: "#fff", borderRadius: "5px", padding: "2px 6px", color: "#111827" }}>{r.grid}</span>
      </div>
    </div>
  );
}

// The first of a player's photos that loads, or null (then it's his initials).
// The NFL's image host and our own both allow drawing to a canvas.
async function loadFace(t) {
  for (const src of faceSrcs(t)) {
    const img = await new Promise(done => {
      const i = new Image(), late = setTimeout(() => done(null), 5000);
      i.crossOrigin = "anonymous"; i.referrerPolicy = "no-referrer";
      i.onload = () => { clearTimeout(late); done(i); };
      i.onerror = () => { clearTimeout(late); done(null); };
      i.src = src;
    });
    if (img) return img;
  }
  return null;
}

// Space around the card in the picture. Messages trims about 2% off every edge
// of a picture and rounds its corners (Zack's iPhone, Dec 29, 2026).
export const EDGE = 22;

// The card as a 1302px-wide PNG blob.
export async function routePicture(C, r) {
  const W = 390, M = 12, K = 3, s = sizesFor(r.rows.length);
  const H = HEAD + FOOT + PAD * 2 + r.rows.reduce((h, p) => h + s.row + (p.link ? s.link : 0), 0);
  const [faces] = await Promise.all([
    Promise.all(r.rows.map(p => loadFace(p.face))),
    ...[`800 20px ${DISPLAY}`, `600 13px ${BODY}`, `700 16px ${BODY}`, `400 12px ${BODY}`].map(f => document.fonts.load(f).catch(() => {})),
  ]);
  const cv = document.createElement("canvas");
  cv.width = (W + EDGE * 2) * K; cv.height = (H + EDGE * 2) * K;
  const g = cv.getContext("2d");
  g.scale(K, K);
  g.textBaseline = "middle";
  const fill = (x, y, w, h, color) => { g.fillStyle = color; g.fillRect(x, y, w, h); };
  const pill = (x, y, w, h, rad, color) => {
    g.fillStyle = color; g.beginPath();
    g.moveTo(x + rad, y); g.arcTo(x + w, y, x + w, y + h, rad); g.arcTo(x + w, y + h, x, y + h, rad); g.arcTo(x, y + h, x, y, rad); g.arcTo(x, y, x + w, y, rad);
    g.fill();
  };
  // Draws text, cut with "…" at max, and returns its width.
  const text = (t, x, y, font, color, { right = false, max = Infinity } = {}) => {
    g.font = font; g.fillStyle = color; g.textAlign = right ? "right" : "left";
    let out = t;
    while (g.measureText(out).width > max && t.length > 1) { t = t.slice(0, -1); out = `${t.trimEnd()}…`; }
    g.fillText(out, x, y);
    return g.measureText(out).width;
  };

  fill(0, 0, W + EDGE * 2, H + EDGE * 2, C.bg);
  g.translate(EDGE, EDGE);
  pill(-1, -1, W + 2, H + 2, 13, C.line);
  g.beginPath();
  g.moveTo(12, 0); g.arcTo(W, 0, W, H, 12); g.arcTo(W, H, 0, H, 12); g.arcTo(0, H, 0, 0, 12); g.arcTo(0, 0, W, 0, 12);
  g.clip();
  fill(0, 0, W, H, C.panel);
  fill(0, 0, W, HEAD, NAVY);
  let scoreW = 0;   // the gold PERFECT badge, then the score to its left
  if (r.perfect) {
    g.font = `800 13px ${DISPLAY}`;
    scoreW = g.measureText("★ PERFECT").width + 12;
    pill(W - M - scoreW, 37, scoreW, 18, 4, GOLD);
    text("★ PERFECT", W - M - 6, 46.5, `800 13px ${DISPLAY}`, NAVY, { right: true });
    scoreW += 7;
  }
  const right = Math.max(
    text(r.won ? "TOUCHDOWN" : "TURNOVER ON DOWNS", W - M - 4, 24, `italic 800 ${r.won ? 25 : 21}px ${DISPLAY}`, r.won ? LIGHT_GREEN : LIGHT_RED, { right: true }),
    text([r.score, ...r.marks].filter(Boolean).join(" · "), W - M - scoreW, 46, `600 13px ${BODY}`, "#fff", { right: true }) + scoreW);
  text(r.kicker, M, 17, `800 13px ${DISPLAY}`, "#A3B3D9", { max: W - M * 2 - right - 10 });
  text("HANDOFF", M, 41, `italic 800 32px ${DISPLAY}`, "#fff");

  let y = HEAD + PAD;
  const textX = M + s.face + 10;
  r.rows.forEach((p, i) => {
    if (p.link && s.link) {
      fill(M + s.face / 2 - 1.5, y, 3, s.link, p.link.color || C.line);
      text(p.link.text, textX, y + s.link / 2 + .5, `600 13px ${BODY}`, C.muted, { max: W - M - textX });
      y += s.link;
    }
    const mid = y + s.row / 2, rad = s.face / 2, cx = M + rad;
    g.save();
    g.beginPath(); g.arc(cx, mid, rad, 0, Math.PI * 2); g.clip();
    fill(M, mid - rad, s.face, s.face, CLUB[p.face.team] || "#6B7280");
    const img = faces[i];
    if (img) {   // cover, from the top, like the page
      const z = s.face / Math.min(img.width, img.height);
      g.drawImage(img, cx - img.width * z / 2, mid - rad, img.width * z, img.height * z);
    } else {
      g.font = `700 ${s.face * .38}px ${DISPLAY}`; g.fillStyle = "#fff"; g.textAlign = "center";
      g.fillText(initials(p.face.name), cx, mid + .5);
    }
    g.restore();
    let end = W - M;
    if (p.tag) {
      g.font = `800 13px ${DISPLAY}`;
      const w = g.measureText(p.tag).width + 14;
      pill(end - w, mid - 10, w, 20, 4, p.tag === "START" ? "#334155" : GREEN);
      text(p.tag, end - 7, mid + .5, `800 13px ${DISPLAY}`, "#fff", { right: true });
      end -= w + 10;
    }
    if (p.link && !s.link) end -= text(p.link.short, end, mid + .5, `600 12px ${BODY}`, C.muted, { right: true, max: 210 }) + 10;
    g.font = `400 12px ${BODY}`;
    const metaW = p.meta ? g.measureText(p.meta).width + 7 : 0;
    const nameW = text(p.name.toUpperCase(), textX, mid + .5, `800 ${s.name}px ${DISPLAY}`, C.fg, { max: end - textX - metaW });
    if (p.meta) text(p.meta, textX + nameW + 7, mid + 1.5, `400 12px ${BODY}`, C.dim);
    y += s.row;
  });

  fill(0, H - FOOT, W, FOOT, GREEN);
  const gridFont = `13px ${BODY}`;
  g.font = gridFont;
  const gridW = g.measureText(r.grid).width + 14;
  pill(W - M - gridW, H - FOOT / 2 - 12, gridW, 24, 5, "#fff");
  text(r.grid, W - M - 7, H - FOOT / 2 + 1, gridFont, "#111827", { right: true });
  text(r.link, M, H - FOOT / 2 + .5, `700 16px ${BODY}`, "#fff", { max: W - M * 2 - gridW - 10 });

  return new Promise((ok, no) => cv.toBlob(b => (b ? ok(b) : no(new Error("no picture"))), "image/png"));
}
