// Reads a photo or scan of a filled template: finds the corner marks, maps the page, crops every box.
import { MARK_CENTERS, ID_XS, ID_Y, ID_SIZE, PAGE_W, PAGE_H, cellsForPage, PAGES } from "./charset";
import type { CellBitmap } from "./trace";
import type { Pt } from "./geometry";

export interface Gray { w: number; h: number; v: Uint8Array } // brightness = max(R,G,B)

export function toGray(img: { width: number; height: number; data: Uint8ClampedArray | Uint8Array }): Gray {
  const { width: w, height: h, data } = img;
  const v = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < v.length; i++, j += 4) v[i] = Math.max(data[j], data[j + 1], data[j + 2]);
  return { w, h, v };
}

function percentile(arr: Uint8Array, q: number, step = 1): number {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < arr.length; i += step) { hist[arr[i]]++; n++; }
  let acc = 0;
  for (let k = 0; k < 256; k++) { acc += hist[k]; if (acc >= n * q) return k; }
  return 255;
}

/** Find the four corner marks. Returns TL, TR, BR, BL centers in image pixels, or null. */
export function findMarks(g: Gray): Pt[] | null {
  const s = Math.max(1, Math.ceil(Math.max(g.w, g.h) / 700));
  const w = Math.floor(g.w / s), h = Math.floor(g.h / s);
  const small = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let dy = 0; dy < s; dy++) for (let dx = 0; dx < s; dx++) sum += g.v[(y * s + dy) * g.w + x * s + dx];
    small[y * w + x] = sum / (s * s);
  }
  const paper = percentile(small, 0.9);
  const thr = paper * 0.5;
  const seen = new Uint8Array(w * h);
  const cands: { cx: number; cy: number; side: number }[] = [];
  const minSide = Math.min(w, h) * 0.012, maxSide = Math.min(w, h) * 0.12;
  const stack: number[] = [];
  for (let st = 0; st < w * h; st++) {
    if (seen[st] || small[st] > thr) continue;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, area = 0, sx = 0, sy = 0;
    stack.push(st); seen[st] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w, y = (i / w) | 0;
      area++; sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && !seen[j] && small[j] <= thr) { seen[j] = 1; stack.push(j); }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const side = Math.sqrt(area);
    if (side < minSide || side > maxSide) continue;
    if (bw / bh < 0.55 || bw / bh > 1.8) continue;
    if (area / (bw * bh) < 0.62) continue;
    cands.push({ cx: (sx / area + 0.5) * s, cy: (sy / area + 0.5) * s, side: side * s });
  }
  if (cands.length < 4) return null;
  const corners = [{ x: 0, y: 0 }, { x: g.w, y: 0 }, { x: g.w, y: g.h }, { x: 0, y: g.h }];
  const picked: typeof cands = [];
  for (const c of corners) {
    let best = null as (typeof cands)[number] | null, bd = Infinity;
    for (const k of cands) {
      if (picked.includes(k)) continue;
      const d = Math.hypot(k.cx - c.x, k.cy - c.y);
      if (d < bd) { bd = d; best = k; }
    }
    if (!best) return null;
    picked.push(best);
  }
  // Marks should be similar in size.
  const sides = picked.map((p) => p.side);
  if (Math.max(...sides) > Math.min(...sides) * 2.2) return null;
  return picked.map((p) => refineCenter(g, p.cx, p.cy, p.side, paper * 0.5));
}

function refineCenter(g: Gray, cx: number, cy: number, side: number, thr: number): Pt {
  const r = Math.ceil(side * 0.9);
  let sx = 0, sy = 0, n = 0;
  for (let y = Math.max(0, Math.round(cy - r)); y < Math.min(g.h, Math.round(cy + r)); y++)
    for (let x = Math.max(0, Math.round(cx - r)); x < Math.min(g.w, Math.round(cx + r)); x++)
      if (g.v[y * g.w + x] <= thr) { sx += x; sy += y; n++; }
  return n ? { x: sx / n + 0.5, y: sy / n + 0.5 } : { x: cx, y: cy };
}

/** 3×3 homography mapping src points to dst points (4 pairs). */
export function homography(src: Pt[], dst: Pt[]): number[] {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  // Gaussian elimination on 8×9.
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  const h = A.map((row, i) => row[8] / row[i]);
  return [...h, 1];
}

export function applyH(H: number[], p: Pt): Pt {
  const d = H[6] * p.x + H[7] * p.y + H[8];
  return { x: (H[0] * p.x + H[1] * p.y + H[2]) / d, y: (H[3] * p.x + H[4] * p.y + H[5]) / d };
}

function sample(g: Gray, x: number, y: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= g.w - 1 || y0 >= g.h - 1) return 255;
  const fx = x - x0, fy = y - y0, i = y0 * g.w + x0;
  const a = g.v[i], b = g.v[i + 1], c = g.v[i + g.w], d = g.v[i + g.w + 1];
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

/** Map from page inches to image pixels, given marks TL, TR, BR, BL. */
export function pageMap(marks: Pt[]): number[] {
  return homography(MARK_CENTERS, marks);
}

function paperLevel(g: Gray, H: number[]): number {
  const vals: number[] = [];
  for (let i = 0; i < 400; i++) {
    const x = 0.9 + (i % 20) * 0.34, y = 1.3 + Math.floor(i / 20) * 0.46;
    const q = applyH(H, { x, y });
    vals.push(sample(g, q.x, q.y));
  }
  vals.sort((a, b) => a - b);
  return Math.max(60, vals[Math.floor(vals.length * 0.85)]);
}

function regionDarkness(g: Gray, H: number[], x: number, y: number, w: number, h: number, paper: number): number {
  let sum = 0, n = 0;
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) {
    const q = applyH(H, { x: x + w * (0.2 + 0.6 * (i / 7)), y: y + h * (0.2 + 0.6 * (j / 7)) });
    sum += Math.max(0, Math.min(1, (paper - sample(g, q.x, q.y)) / (paper * 0.6))); n++;
  }
  return sum / n;
}

/** Which template page this is (1-based), or null if the ID squares don't read. */
export function readPage(g: Gray, H: number[]): number | null {
  const paper = paperLevel(g, H);
  const filled = ID_XS.map((x) => regionDarkness(g, H, x, ID_Y, ID_SIZE, ID_SIZE, paper) > 0.5);
  const count = filled.filter(Boolean).length;
  if (count !== 1) return null;
  const page = filled.indexOf(true) + 1;
  return page <= PAGES ? page : null;
}

export interface PageRead { page: number; H: number[]; marks: Pt[] }

/** Find marks, the page number and orientation (tries the page upside down too). */
export function readPageLayout(g: Gray, marks?: Pt[] | null): PageRead | { error: string; marks: Pt[] | null } {
  const m = marks ?? findMarks(g);
  if (!m) return { error: "I couldn't find all four corner squares. Drag the corner markers onto them.", marks: null };
  for (const rot of [0, 2]) {
    const mm = [0, 1, 2, 3].map((i) => m[(i + rot) % 4]);
    const H = pageMap(mm);
    const page = readPage(g, H);
    if (page) return { page, H, marks: mm };
  }
  return { error: "Found the corners, but the page number squares didn't read. Pick the page below.", marks: m };
}

export const CELL_SIZE = 160;
export const CELL_INSET = 0.05;

/** Crop every writing box of a page into an ink bitmap (0 paper .. 255 ink). */
export function extractCells(g: Gray, H: number[], page: number): Record<string, CellBitmap> {
  const out: Record<string, CellBitmap> = {};
  const N = CELL_SIZE;
  for (const cell of cellsForPage(page)) {
    const raw = new Float32Array(N * N);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const u = CELL_INSET + ((i + 0.5) / N) * (1 - 2 * CELL_INSET);
      const v = CELL_INSET + ((j + 0.5) / N) * (1 - 2 * CELL_INSET);
      const q = applyH(H, { x: cell.x + u * cell.w, y: cell.y + v * cell.h });
      raw[j * N + i] = sample(g, q.x, q.y);
    }
    // Paper level from this box itself, so uneven light doesn't matter.
    const sorted = Array.from(raw).sort((a, b) => a - b);
    const paper = Math.max(60, sorted[Math.floor(sorted.length * 0.8)]);
    const data = new Uint8Array(N * N);
    for (let k = 0; k < raw.length; k++) data[k] = Math.round(Math.max(0, Math.min(1, (paper - raw[k]) / (paper * 0.6))) * 255);
    out[cell.ch] = { size: N, data, boxAspect: cell.w / cell.h, inset: CELL_INSET };
  }
  return out;
}

export { PAGE_W, PAGE_H };
