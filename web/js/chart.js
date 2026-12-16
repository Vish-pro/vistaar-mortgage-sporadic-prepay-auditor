// Payoff chart as a standalone SVG string: balance over time, baseline against the plan.
// Only presentation attributes (no <style>, no script, no links), all text escaped, so it is
// safe to show in an <img> and to download.
import { esc } from "./xlsx.js";
import { fmtShort, fmtDate } from "./io.js";

const C = { bg: "#0A0A0B", line: "#232329", line2: "#3A3A40", text: "#F4F4F0", muted: "#8E8C86", accent: "#E85D2A", gold: "#D4A853" };
const FONT = "JetBrains Mono, Cascadia Mono, Consolas, ui-monospace, Menlo, monospace";
const dayNo = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;

function series(sim, start, principal) {
  const pts = [[start, principal]];
  for (const r of sim.rows) pts.push([r.date, r.closing]);
  return pts;
}

/** {plan, base, start, principal, currency, title, today?} -> SVG text */
export function payoffSvg(o) {
  const W = 960, H = 440, L = 78, R = 24, T = 64, B = 56;
  const a = series(o.base, o.start, o.principal), b = series(o.plan, o.start, o.principal);
  const x0 = dayNo(o.start), x1 = Math.max(dayNo(a[a.length - 1][0]), dayNo(b[b.length - 1][0]), x0 + 31);
  const yMax = Math.max(1, ...a.map((p) => p[1]), ...b.map((p) => p[1]));
  const step = niceStep(yMax / 5);
  const top = Math.ceil(yMax / step) * step;
  const X = (d) => L + ((dayNo(d) - x0) / (x1 - x0)) * (W - L - R);
  const Y = (v) => T + (1 - v / top) * (H - T - B);
  const path = (pts) => pts.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(" ");
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.title || "Loan payoff chart")}">`);
  out.push(`<title>${esc(o.title || "Loan payoff chart")}</title>`);
  out.push(`<rect width="${W}" height="${H}" fill="${C.bg}"/>`);
  out.push(`<text x="${L}" y="28" fill="${C.text}" font-family="${FONT}" font-size="13" font-weight="600" letter-spacing="2">${esc(String(o.title || "OUTSTANDING BALANCE").toUpperCase().slice(0, 70))}</text>`);
  // legend
  out.push(`<line x1="${L}" y1="46" x2="${L + 26}" y2="46" stroke="${C.accent}" stroke-width="2.5"/><text x="${L + 34}" y="50" fill="${C.muted}" font-family="${FONT}" font-size="11">WITH PREPAYMENTS</text>`);
  out.push(`<line x1="${L + 200}" y1="46" x2="${L + 226}" y2="46" stroke="${C.muted}" stroke-width="1.5" stroke-dasharray="5 4"/><text x="${L + 234}" y="50" fill="${C.muted}" font-family="${FONT}" font-size="11">NO PREPAYMENTS</text>`);
  // grid + y labels
  for (let v = 0; v <= top + 1e-9; v += step) {
    const y = Y(v).toFixed(1);
    out.push(`<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="${C.line}" stroke-width="1"/>`);
    out.push(`<text x="${L - 10}" y="${(+y + 4).toFixed(1)}" fill="${C.muted}" font-family="${FONT}" font-size="11" text-anchor="end">${esc(fmtShort(v, o.currency))}</text>`);
  }
  // x labels: years
  const y0 = +o.start.slice(0, 4), yEnd = +new Date(x1 * 86400000).toISOString().slice(0, 4);
  const span = yEnd - y0, every = span > 30 ? 5 : span > 14 ? 2 : 1;
  for (let y = y0 + 1; y <= yEnd; y++) {
    if ((y - y0) % every) continue;
    const d = `${y}-01-01`;
    if (dayNo(d) > x1) break;
    const x = X(d).toFixed(1);
    out.push(`<line x1="${x}" y1="${H - B}" x2="${x}" y2="${H - B + 5}" stroke="${C.line2}" stroke-width="1"/>`);
    out.push(`<text x="${x}" y="${H - B + 20}" fill="${C.muted}" font-family="${FONT}" font-size="11" text-anchor="middle">${y}</text>`);
  }
  out.push(`<line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" stroke="${C.line2}" stroke-width="1"/>`);
  if (o.today && dayNo(o.today) > x0 && dayNo(o.today) < x1) {
    const x = X(o.today).toFixed(1);
    out.push(`<line x1="${x}" y1="${T - 6}" x2="${x}" y2="${H - B}" stroke="${C.gold}" stroke-width="1" stroke-dasharray="2 3"/>`);
    out.push(`<text x="${(+x + 6).toFixed(1)}" y="${T + 4}" fill="${C.gold}" font-family="${FONT}" font-size="10">TODAY</text>`);
  }
  out.push(`<path d="${path(a)}" fill="none" stroke="${C.muted}" stroke-width="1.5" stroke-dasharray="5 4"/>`);
  out.push(`<path d="${path(b)}" fill="none" stroke="${C.accent}" stroke-width="2.5" stroke-linejoin="round"/>`);
  const endB = b[b.length - 1], endA = a[a.length - 1];
  out.push(`<circle cx="${X(endB[0]).toFixed(1)}" cy="${Y(0).toFixed(1)}" r="4" fill="${C.accent}"/>`);
  out.push(`<text x="${Math.min(X(endB[0]), W - R - 150).toFixed(1)}" y="${(Y(0) - 12).toFixed(1)}" fill="${C.text}" font-family="${FONT}" font-size="11">PAID OFF ${esc(fmtDate(endB[0]).toUpperCase())}</text>`);
  if (endA[0] !== endB[0]) out.push(`<text x="${Math.min(X(endA[0]), W - R - 150).toFixed(1)}" y="${(Y(0) - 28).toFixed(1)}" fill="${C.muted}" font-family="${FONT}" font-size="11" text-anchor="start">BASELINE ${esc(fmtDate(endA[0]).toUpperCase())}</text>`);
  out.push(`<text x="${W - R}" y="${H - 12}" fill="${C.muted}" font-family="${FONT}" font-size="10" text-anchor="end">BUILT BY VISTAAR.SPACE</text>`);
  out.push("</svg>");
  return out.join("\n");
}

function niceStep(raw) {
  if (raw <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}
