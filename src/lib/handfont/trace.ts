// Turns one cell's ink bitmap into smooth outlines in font units.
import { type Contour, type Node, type Pt, node, orientContours, signedArea } from "./geometry";
import { BOX_UNITS_H, GUIDE_BASE } from "./charset";

/** Ink darkness per pixel, 0 (paper) to 255 (ink), row-major, size×size. */
export interface CellBitmap { size: number; data: Uint8Array; boxAspect: number; inset: number }

export interface TraceSettings {
  detail: number;     // 0..100, more = keeps smaller wiggles
  smoothness: number; // 0..100, more = rounder curves, fewer corners
  weight: number;     // 0..100, 50 = as drawn; moves the ink threshold
}

export const DEFAULT_TRACE: TraceSettings = { detail: 55, smoothness: 65, weight: 50 };

/** Remove specks smaller than minArea pixels (4-connected components above threshold). */
function despeckle(v: Float32Array, n: number, thr: number, minArea: number) {
  const seen = new Uint8Array(n * n);
  const stack: number[] = [];
  for (let s = 0; s < n * n; s++) {
    if (seen[s] || v[s] < thr) continue;
    const comp: number[] = [];
    stack.push(s); seen[s] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      comp.push(i);
      const x = i % n, y = (i / n) | 0;
      const nb = [x > 0 ? i - 1 : -1, x < n - 1 ? i + 1 : -1, y > 0 ? i - n : -1, y < n - 1 ? i + n : -1];
      for (const j of nb) if (j >= 0 && !seen[j] && v[j] >= thr) { seen[j] = 1; stack.push(j); }
    }
    if (comp.length < minArea) for (const i of comp) v[i] = 0;
  }
}

/** Iso-contours of a scalar grid at level thr (marching squares), dark side on the left. */
function marchingSquares(v: Float32Array, n: number, thr: number): Pt[][] {
  // Padded grid so every loop closes.
  const W = n + 2;
  const g = (x: number, y: number) => (x <= 0 || y <= 0 || x > n || y > n ? 0 : v[(y - 1) * n + (x - 1)]);
  const edgePt = new Map<string, Pt>();
  const next = new Map<string, string>();
  const key = (x: number, y: number, h: boolean) => `${h ? "h" : "v"}${x},${y}`;
  const interp = (x0: number, y0: number, x1: number, y1: number) => {
    const a = g(x0, y0), b = g(x1, y1);
    const t = a === b ? 0.5 : (thr - a) / (b - a);
    return { x: x0 + (x1 - x0) * t - 1, y: y0 + (y1 - y0) * t - 1 };
  };
  for (let y = 0; y < W - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const tl = g(x, y) >= thr ? 1 : 0, tr = g(x + 1, y) >= thr ? 1 : 0;
      const br = g(x + 1, y + 1) >= thr ? 1 : 0, bl = g(x, y + 1) >= thr ? 1 : 0;
      const code = tl * 8 + tr * 4 + br * 2 + bl;
      if (code === 0 || code === 15) continue;
      const T = key(x, y, true), R = key(x + 1, y, false), B = key(x, y + 1, true), L = key(x, y, false);
      const pts: Record<string, () => Pt> = {
        [T]: () => interp(x, y, x + 1, y), [R]: () => interp(x + 1, y, x + 1, y + 1),
        [B]: () => interp(x, y + 1, x + 1, y + 1), [L]: () => interp(x, y, x, y + 1),
      };
      // Segments go from one edge to another with ink on the left (screen y down => ink on right in math terms; consistent either way).
      let segs: [string, string][] = [];
      switch (code) {
        case 1: segs = [[L, B]]; break;
        case 2: segs = [[B, R]]; break;
        case 3: segs = [[L, R]]; break;
        case 4: segs = [[R, T]]; break;
        case 5: {
          const c = (g(x, y) + g(x + 1, y) + g(x + 1, y + 1) + g(x, y + 1)) / 4;
          segs = c >= thr ? [[L, T], [R, B]] : [[L, B], [R, T]];
          break;
        }
        case 6: segs = [[B, T]]; break;
        case 7: segs = [[L, T]]; break;
        case 8: segs = [[T, L]]; break;
        case 9: segs = [[T, B]]; break;
        case 10: {
          const c = (g(x, y) + g(x + 1, y) + g(x + 1, y + 1) + g(x, y + 1)) / 4;
          segs = c >= thr ? [[T, R], [B, L]] : [[T, L], [B, R]];
          break;
        }
        case 11: segs = [[T, R]]; break;
        case 12: segs = [[R, L]]; break;
        case 13: segs = [[R, B]]; break;
        case 14: segs = [[B, L]]; break;
      }
      for (const [a, b] of segs) {
        if (!edgePt.has(a)) edgePt.set(a, pts[a]());
        if (!edgePt.has(b)) edgePt.set(b, pts[b]());
        next.set(a, b);
      }
    }
  }
  const loops: Pt[][] = [];
  const used = new Set<string>();
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop: Pt[] = [];
    let k: string | undefined = start;
    while (k && !used.has(k)) {
      used.add(k);
      loop.push(edgePt.get(k)!);
      k = next.get(k);
    }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

/** Ramer–Douglas–Peucker on a closed polygon. */
function simplifyClosed(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 4) return pts;
  // Split at the two farthest-apart points so both halves are open polylines.
  let a = 0, b = 0, best = -1;
  for (let i = 0; i < pts.length; i += Math.max(1, (pts.length / 40) | 0)) {
    for (let j = i + 1; j < pts.length; j += Math.max(1, (pts.length / 40) | 0)) {
      const d = (pts[i].x - pts[j].x) ** 2 + (pts[i].y - pts[j].y) ** 2;
      if (d > best) { best = d; a = i; b = j; }
    }
  }
  const half1 = pts.slice(a, b + 1);
  const half2 = pts.slice(b).concat(pts.slice(0, a + 1));
  const s1 = rdp(half1, eps), s2 = rdp(half2, eps);
  return s1.slice(0, -1).concat(s2.slice(0, -1));
}

function rdp(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const A = pts[s], B = pts[e];
    const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1;
    let idx = -1, dmax = 0;
    for (let i = s + 1; i < e; i++) {
      const d = Math.abs(dy * pts[i].x - dx * pts[i].y + B.x * A.y - B.y * A.x) / len;
      if (d > dmax) { dmax = d; idx = i; }
    }
    if (idx > 0 && dmax > eps) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Polygon to smooth cubic contour: corners where the turn is sharp, tangents elsewhere. */
function smoothPolygon(pts: Pt[], smoothness: number): Contour {
  const n = pts.length;
  const cornerDeg = 35 + smoothness * 0.8; // turns sharper than this stay corners
  const k = 0.22 + smoothness * 0.0018;   // handle length as a share of the neighbour distance
  const out: Node[] = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
    const v1x = p.x - a.x, v1y = p.y - a.y, v2x = b.x - p.x, v2y = b.y - p.y;
    const l1 = Math.hypot(v1x, v1y) || 1, l2 = Math.hypot(v2x, v2y) || 1;
    const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
    const turn = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    if (turn > cornerDeg) { out.push(node(p.x, p.y, false)); continue; }
    let tx = b.x - a.x, ty = b.y - a.y;
    const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
    out.push({ x: p.x, y: p.y, ix: p.x - tx * l1 * k, iy: p.y - ty * l1 * k, ox: p.x + tx * l2 * k, oy: p.y + ty * l2 * k, smooth: true });
  }
  // Corners next to curves get a short handle toward the neighbour so curves stay curved.
  return out;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Trace a cell bitmap into font-unit contours (y up, baseline 0, left edge of the box at x 0). */
export function traceCell(bmp: CellBitmap, s: TraceSettings): Contour[] {
  const n = bmp.size;
  const v = new Float32Array(n * n);
  // Light 3×3 blur to soften scan noise.
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let sum = 0, cnt = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
      sum += bmp.data[yy * n + xx]; cnt++;
    }
    v[y * n + x] = sum / cnt / 255;
  }
  const thr = 0.62 - s.weight * 0.0036; // weight 0 → 0.62 (thinner), 100 → 0.26 (bolder)
  const speck = Math.round(n * n * 0.00025 * (1.6 - s.detail / 100));
  despeckle(v, n, thr, Math.max(4, speck));
  const loops = marchingSquares(v, n, thr);

  // Pixel grid → box fraction → font units.
  const inner = 1 - 2 * bmp.inset;
  const H = BOX_UNITS_H, Wu = BOX_UNITS_H * bmp.boxAspect;
  const toUnits = (p: Pt): Pt => {
    const u = bmp.inset + ((p.x + 0.5) / n) * inner;
    const w = bmp.inset + ((p.y + 0.5) / n) * inner;
    return { x: u * Wu, y: (GUIDE_BASE - w) * H };
  };
  const pxUnits = (H * inner) / n;
  const eps = pxUnits * (1.6 - s.detail * 0.012); // 1.6px .. 0.4px
  const minArea = (pxUnits * pxUnits) * Math.max(6, speck);

  const contours: Contour[] = [];
  for (const loop of loops) {
    const pts = loop.map(toUnits);
    if (Math.abs(signedArea(pts)) < minArea) continue;
    const simp = simplifyClosed(pts, eps);
    if (simp.length < 3) continue;
    const c = smoothPolygon(simp, s.smoothness).map((nd) => ({
      x: r1(nd.x), y: r1(nd.y), ix: r1(nd.ix), iy: r1(nd.iy), ox: r1(nd.ox), oy: r1(nd.oy), smooth: nd.smooth,
    }));
    contours.push(c);
  }
  return orientContours(contours);
}

/** Quick quality notes for a cell, used to flag boxes worth a look. */
export function cellNotes(bmp: CellBitmap): { empty: boolean; note: string | null } {
  const n = bmp.size;
  let ink = 0, edge = 0, maxV = 0;
  const ring = Math.max(2, Math.round(n * 0.02));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const val = bmp.data[y * n + x];
    if (val > maxV) maxV = val;
    if (val > 128) {
      ink++;
      if (x < ring || y < ring || x >= n - ring || y >= n - ring) edge++;
    }
  }
  const share = ink / (n * n);
  if (share < 0.002) return { empty: true, note: "empty" };
  if (maxV < 150) return { empty: false, note: "faint" };
  if (edge > n * 0.15) return { empty: false, note: "touches edge" };
  return { empty: false, note: null };
}
