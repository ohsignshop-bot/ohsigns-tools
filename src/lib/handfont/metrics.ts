// Light helpers shared by the editor and the font builder (no font libraries here).
import { bbox, type Contour } from "./geometry";
import { DERIVED } from "./charset";
import type { FontProject } from "./project";

export function familyName(p: FontProject): string {
  return (p.name || "My Hand").replace(/[^A-Za-z0-9 ]/g, "").trim() || "My Hand";
}

/** Contours placed for output: shifted so the outline starts at lsb. */
export function placedContours(contours: Contour[], lsb: number): { contours: Contour[]; width: number } {
  const b = bbox(contours);
  if (!b) return { contours: [], width: 0 };
  const dx = lsb - b.xMin;
  const cs = contours.map((c) => c.map((n) => ({ ...n, x: n.x + dx, ix: n.ix + dx, ox: n.ox + dx })));
  return { contours: cs, width: b.xMax - b.xMin };
}

export function advanceOf(p: FontProject, ch: string): number {
  const g = p.glyphs[ch];
  if (!g) return 0;
  const b = bbox(g.contours);
  const w = b ? b.xMax - b.xMin : 0;
  return Math.max(0, Math.round(g.lsb + w + g.rsb + p.tracking));
}

/** Characters that end up in the font, with the character whose outline each uses. */
export function outputChars(p: FontProject): [string, string][] {
  const out: [string, string][] = [];
  for (const ch of Object.keys(p.glyphs)) if (p.glyphs[ch].contours.length) out.push([ch, ch]);
  for (const [ch, src] of Object.entries(DERIVED)) if (p.glyphs[src]?.contours.length && !p.glyphs[ch]) out.push([ch, src]);
  return out;
}

export function verticalMetrics(p: FontProject) {
  let yMax = 760, yMin = -240;
  for (const g of Object.values(p.glyphs)) {
    const b = bbox(g.contours);
    if (!b) continue;
    yMax = Math.max(yMax, b.yMax); yMin = Math.min(yMin, b.yMin);
  }
  return { ascender: Math.round(yMax + 20), descender: Math.round(yMin - 20) };
}

export function spaceWidth(p: FontProject): number {
  const base = p.spacing === "tight" ? 240 : p.spacing === "loose" ? 340 : 290;
  return Math.max(100, base + p.tracking);
}

