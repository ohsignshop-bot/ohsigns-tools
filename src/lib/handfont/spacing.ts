// Automatic side bearings and kerning from the outlines.
import { bbox, flatten, type Pt } from "./geometry";
import { advanceOf, placedContours } from "./metrics";
import { pairKey, type FontProject } from "./project";

const ROUND = new Set("OCGQDSobcdeopqsáéíóúóöüÓÚÁÉÍ0369@");
const SPACING_BASE = { tight: 38, normal: 62, loose: 92 } as const;

/** Set every glyph's side bearings from the spacing preset. */
export function applySpacing(p: FontProject, preset: FontProject["spacing"]): FontProject {
  const base = SPACING_BASE[preset];
  const glyphs = { ...p.glyphs };
  for (const [ch, g] of Object.entries(glyphs)) {
    const k = ROUND.has(ch) ? 0.72 : /[.,:;'"!¡]/.test(ch) ? 0.85 : 1;
    glyphs[ch] = { ...g, lsb: Math.round(base * k), rsb: Math.round(base * k) };
  }
  return { ...p, glyphs, spacing: preset };
}

const BANDS = 28;
const Y0 = -20, Y1 = 740;

/** For each band: leftmost and rightmost ink x of the placed outline (null where no ink). */
function profile(p: FontProject, ch: string): { left: (number | null)[]; right: (number | null)[]; adv: number } | null {
  const g = p.glyphs[ch];
  if (!g || !g.contours.length) return null;
  const placed = placedContours(g.contours, g.lsb).contours;
  const polys: Pt[][] = placed.map((c) => flatten(c, 10));
  const left: (number | null)[] = [], right: (number | null)[] = [];
  for (let i = 0; i < BANDS; i++) {
    const y = Y0 + ((i + 0.5) / BANDS) * (Y1 - Y0);
    let lo: number | null = null, hi: number | null = null;
    for (const poly of polys) {
      for (let j = 0; j < poly.length; j++) {
        const a = poly[j], b = poly[(j + 1) % poly.length];
        if ((a.y > y) === (b.y > y)) continue;
        const x = a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x);
        if (lo === null || x < lo) lo = x;
        if (hi === null || x > hi) hi = x;
      }
    }
    left.push(lo); right.push(hi);
  }
  return { left, right, adv: advanceOf(p, ch) };
}

const SIDE_A = "AFJKLPRTVWXYfkrvwxyÁÑ";
const SIDE_B = "AJTVWXYvwxyÁ.,'\"";
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyzáéíóúñÁÉÍÓÚÑ";

/** Suggested kerning for common problem pairs. Pairs marked "edited" are kept as they are. */
export function autoKern(p: FontProject): FontProject {
  const prof = new Map<string, ReturnType<typeof profile>>();
  const get = (ch: string) => { if (!prof.has(ch)) prof.set(ch, profile(p, ch)); return prof.get(ch)!; };
  const nominal = 2 * SPACING_BASE[p.spacing] + p.tracking;

  /** Effective visual gap between two glyphs set side by side. */
  const measure = (a: string, b: string, cap: number): { eff: number; minGap: number } | null => {
    const L = get(a), R = get(b);
    if (!L || !R) return null;
    const gaps: number[] = [];
    for (let i = 0; i < BANDS; i++) {
      const xr = L.right[i], xl = R.left[i];
      if (xr === null || xl === null) continue;
      gaps.push(L.adv - xr + xl);
    }
    if (gaps.length < 2) {
      // Little vertical overlap (like T and a period): nearest ink edges overall, plus a little air.
      const rMax = Math.max(...L.right.filter((v): v is number => v !== null));
      const lMin = Math.min(...R.left.filter((v): v is number => v !== null));
      if (!isFinite(rMax) || !isFinite(lMin)) return null;
      const g = L.adv - rMax + lMin + cap * 0.25;
      return { eff: g, minGap: g };
    }
    const capped = gaps.map((g) => Math.min(g, cap));
    const mean = capped.reduce((s, v) => s + v, 0) / capped.length;
    const minGap = Math.min(...gaps);
    // What the eye reads as the gap: mostly the closest approach, partly the open area.
    return { eff: 0.55 * Math.min(minGap, cap) + 0.45 * mean, minGap };
  };

  // Reference gaps from straight-sided pairs, so slanted handwriting isn't kerned everywhere.
  const refU = measure("H", "H", nominal * 4)?.eff ?? nominal;
  const refL = measure("n", "n", nominal * 4)?.eff ?? refU;
  const isLower = (c: string) => c !== c.toUpperCase();

  const candidates = new Set<string>();
  for (const a of SIDE_A) for (const b of LETTERS + ".,:;") candidates.add(a + "|" + b);
  for (const a of LETTERS + "\"'") for (const b of SIDE_B) candidates.add(a + "|" + b);
  const found: [string, number][] = [];
  for (const c of candidates) {
    const [a, b] = c.split("|");
    const ref = isLower(a) && isLower(b) ? refL : isLower(a) || isLower(b) ? (refU + refL) / 2 : refU;
    const m = measure(a, b, ref * 2);
    if (!m) continue;
    let k = (ref - m.eff) * 0.7;
    k = Math.max(k, nominal * 0.3 - m.minGap); // never let them collide
    k = Math.round(Math.max(-220, Math.min(40, k)) / 5) * 5;
    if (Math.abs(k) >= 20) found.push([pairKey(a, b), k]);
  }
  found.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
  const kerning: Record<string, number> = {};
  const kernSource: Record<string, "auto" | "edited"> = {};
  for (const [k, v] of Object.entries(p.kerning)) if (p.kernSource[k] === "edited") { kerning[k] = v; kernSource[k] = "edited"; }
  for (const [k, v] of found.slice(0, 700)) if (!(k in kerning)) { kerning[k] = v; kernSource[k] = "auto"; }
  return { ...p, kerning, kernSource };
}

export function glyphWidth(p: FontProject, ch: string): number {
  const b = bbox(p.glyphs[ch]?.contours ?? []);
  return b ? b.xMax - b.xMin : 0;
}
