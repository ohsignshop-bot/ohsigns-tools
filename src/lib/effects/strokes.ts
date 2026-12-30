import type { DataTexture, RGBA } from "./types";

// Stroke tracing for Marker write-on.
//
// An uploaded PNG has no pen strokes, only pixels, so the strokes are worked out from
// the shape of the ink:
//   1. ink = the image's see-through mask (or, for an image with a solid background,
//      pixels that differ from the border color)
//   2. each ink shape is thinned to a one-pixel center line (Zhang-Suen), and short
//      spurs from corners are pruned
//   3. a pen walks each center line from its top end (or the end the stroke order asks
//      for), going straight on at junctions and lifting back to draw side branches
//   4. every ink pixel gets the time the pen first reaches it, as a disk the width of
//      the stroke there, so the front of the ink is round like a marker nib
// The result is a "time map": one number per pixel in [0, 1], the share of the drawing
// done when that pixel gets ink. The shader and the CSS snippet both reveal a pixel once
// the drawing's progress passes its number, so the last frame is always the image itself.

export type StrokeOrder = "ltr" | "rtl" | "ttb" | "btt";

export type StrokeOptions = {
  /** "trace" follows each shape's center line; "sweep" is a straight wipe along the order. */
  mode: "trace" | "sweep";
  order: StrokeOrder;
  /** All shapes draw at the same time instead of one after another. */
  together: boolean;
  /** Pause per pen lift, as a share of the whole drawing time (lifts inside a shape count half). */
  gap: number;
};

/** Ink pixels' times start here, so pixels at 0 (solid-background "paper") show from the start. */
export const INK_START = 0.02;
/** The map is worked out at this size at most (longest side). */
const WORK = 640;
/** Most of the drawing time the pauses may take together. */
const MAX_GAPS = 0.6;

const NB = [
  [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1],
] as const;

/** Inside a shape: which end to start from (the lowest score), by stroke order. */
const START_DIR: Record<StrokeOrder, [number, number]> = {
  ltr: [0.5, 1], rtl: [-0.5, 1], ttb: [0.5, 1], btt: [0.5, -1],
};
/** Between shapes: the order they're drawn in (lowest score first). */
const ORDER_DIR: Record<StrokeOrder, [number, number]> = {
  ltr: [1, 0.15], rtl: [-1, 0.15], ttb: [0.15, 1], btt: [0.15, -1],
};

export function strokeTimes(src: RGBA, o: StrokeOptions): DataTexture {
  const s = Math.min(1, WORK / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * s)), h = Math.max(1, Math.round(src.height * s));
  const { ink, opaque } = inkMask(src, w, h);
  const N = w * h;
  const M = new Uint8Array(N);
  for (let i = 0; i < N; i++) M[i] = ink[i] >= 0.5 ? 1 : 0;

  let t: Float32Array;
  if (o.mode === "sweep") t = sweepTimes(M, w, h, o.order);
  else t = traceTimes(M, w, h, o);

  // Ink pixels map into [INK_START, 1]; on a solid background the paper shows from the start.
  const out = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    out[i] = opaque && ink[i] < 0.02 ? 0 : INK_START + (1 - INK_START) * t[i];
  }
  return { width: w, height: h, data: out };
}

// ---------- ink ----------

/** Ink coverage 0..1 per working pixel, from alpha, or from the color difference to the border on a solid image. */
function inkMask(src: RGBA, w: number, h: number): { ink: Float32Array; opaque: boolean } {
  const N = w * h;
  const sx = src.width / w, sy = src.height / h;
  const acc = new Float32Array(N * 4), cnt = new Float32Array(N);
  const d = src.data;
  for (let y = 0; y < src.height; y++) {
    const ty = Math.min(h - 1, Math.floor(y / sy));
    for (let x = 0; x < src.width; x++) {
      const tx = Math.min(w - 1, Math.floor(x / sx));
      const i = (y * src.width + x) * 4, j = ty * w + tx;
      const a = d[i + 3] / 255;
      acc[j * 4] += (d[i] / 255) * a;
      acc[j * 4 + 1] += (d[i + 1] / 255) * a;
      acc[j * 4 + 2] += (d[i + 2] / 255) * a;
      acc[j * 4 + 3] += a;
      cnt[j] += 1;
    }
  }
  const ink = new Float32Array(N);
  let clear = 0;
  for (let j = 0; j < N; j++) {
    const a = acc[j * 4 + 3] / Math.max(1, cnt[j]);
    ink[j] = a;
    if (a < 0.5) clear++;
  }
  if (clear > 0.03 * N) return { ink, opaque: false };

  // Solid background: the paper color is the median of the border pixels.
  const col = (j: number) => {
    const a = Math.max(1e-6, acc[j * 4 + 3]);
    return [acc[j * 4] / a, acc[j * 4 + 1] / a, acc[j * 4 + 2] / a];
  };
  const border: number[][] = [];
  for (let x = 0; x < w; x++) { border.push(col(x)); border.push(col((h - 1) * w + x)); }
  for (let y = 0; y < h; y++) { border.push(col(y * w)); border.push(col(y * w + w - 1)); }
  const med = [0, 1, 2].map((k) => {
    const v = border.map((c) => c[k]).sort((a, b) => a - b);
    return v[v.length >> 1];
  });
  for (let j = 0; j < N; j++) {
    const c = col(j);
    const dist = Math.max(Math.abs(c[0] - med[0]), Math.abs(c[1] - med[1]), Math.abs(c[2] - med[2]));
    ink[j] = Math.min(1, Math.max(0, (dist - 0.06) / 0.14));
  }
  return { ink, opaque: true };
}

// ---------- sweep ----------

function sweepTimes(M: Uint8Array, w: number, h: number, order: StrokeOrder): Float32Array {
  const [dx, dy] = ORDER_DIR[order];
  let lo = Infinity, hi = -Infinity;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!M[y * w + x]) continue;
    const v = x * dx + y * dy;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!(hi > lo)) { lo = 0; hi = w * Math.abs(dx) + h * Math.abs(dy); }
  const t = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    t[y * w + x] = Math.min(1, Math.max(0, (x * dx + y * dy - lo) / (hi - lo)));
  }
  return t;
}

// ---------- trace ----------

type Piece = { pts: number[]; len: number[]; lifts: number[]; start: number };

function traceTimes(M: Uint8Array, w: number, h: number, o: StrokeOptions): Float32Array {
  const N = w * h;
  const dist = edt(M, w, h);
  const { labels, count } = components(M, w, h);
  const K = thin(M, w, h);
  prune(K, w, h, dist);

  // Every shape gets at least one center-line pixel (thinning can remove tiny blobs).
  const has = new Uint8Array(count + 1);
  for (let i = 0; i < N; i++) if (K[i]) has[labels[i]] = 1;
  const best = new Int32Array(count + 1).fill(-1);
  for (let i = 0; i < N; i++) {
    const l = labels[i];
    if (l && !has[l] && (best[l] < 0 || dist[i] > dist[best[l]])) best[l] = i;
  }
  for (let l = 1; l <= count; l++) if (best[l] >= 0) K[best[l]] = 1;

  // Walk each connected piece of center line.
  const [sdx, sdy] = START_DIR[o.order];
  const score = (i: number) => (i % w) * sdx + Math.floor(i / w) * sdy;
  const visited = new Uint8Array(N);
  const pieces = new Map<number, Piece[]>(); // by shape label
  const order = [...Array(N).keys()].filter((i) => K[i]);
  // Ends first (one neighbor), then everything else, each by start score.
  const deg = (i: number) => neighbors(i, w, h).filter((j) => K[j]).length;
  const ends = order.filter((i) => deg(i) <= 1).sort((a, b) => score(a) - score(b));
  const rest = order.slice().sort((a, b) => score(a) - score(b));
  for (const st of [...ends, ...rest]) {
    if (visited[st]) continue;
    const pc = walk(st, K, visited, w, h, [sdx, sdy]);
    const l = labels[st] || 0;
    if (!pieces.has(l)) pieces.set(l, []);
    pieces.get(l)!.push(pc);
  }

  // Shape order: by where each shape starts along the stroke order; small marks (dots,
  // accents) right after the shape they sit over or under.
  const [odx, ody] = ORDER_DIR[o.order];
  const info = new Map<number, { key: number; area: number; x0: number; x1: number; y0: number; y1: number }>();
  for (let i = 0; i < N; i++) {
    const l = labels[i];
    if (!l) continue;
    const x = i % w, y = Math.floor(i / w);
    let r = info.get(l);
    if (!r) { r = { key: Infinity, area: 0, x0: x, x1: x, y0: y, y1: y }; info.set(l, r); }
    r.key = Math.min(r.key, x * odx + y * ody);
    r.area++;
    r.x0 = Math.min(r.x0, x); r.x1 = Math.max(r.x1, x); r.y0 = Math.min(r.y0, y); r.y1 = Math.max(r.y1, y);
  }
  const labelsInOrder = [...pieces.keys()].sort((a, b) => (info.get(a)?.key ?? 0) - (info.get(b)?.key ?? 0));
  const horizontal = o.order === "ltr" || o.order === "rtl";
  if (horizontal && labelsInOrder.length > 1) {
    const areas = labelsInOrder.map((l) => info.get(l)?.area ?? 0);
    const avg = areas.reduce((a, b) => a + b, 0) / areas.length;
    const small = (l: number) => (info.get(l)?.area ?? 0) < 0.25 * avg;
    const ordered: number[] = [];
    const placed = new Set<number>();
    for (const l of labelsInOrder) {
      if (placed.has(l) || small(l)) continue;
      ordered.push(l); placed.add(l);
      const r = info.get(l)!;
      for (const m of labelsInOrder) {
        if (placed.has(m) || !small(m)) continue;
        const q = info.get(m)!;
        const overlap = Math.min(r.x1, q.x1) - Math.max(r.x0, q.x0);
        if (overlap > 0.5 * (q.x1 - q.x0 + 1)) { ordered.push(m); placed.add(m); }
      }
    }
    for (const l of labelsInOrder) if (!placed.has(l)) ordered.push(l);
    labelsInOrder.splice(0, labelsInOrder.length, ...ordered);
  }
  for (const l of labelsInOrder) pieces.get(l)!.sort((a, b) => score(a.start) - score(b.start));

  // Times along the center lines: drawn length, plus pauses for pen lifts.
  const T = new Float32Array(N).fill(Infinity);
  const groups = o.together ? labelsInOrder.map((l) => [l]) : [labelsInOrder];
  for (const g of groups) {
    let total = 0, gaps = 0;
    g.forEach((l, li) => pieces.get(l)!.forEach((pc, pi) => {
      total += pc.len[pc.len.length - 1];
      gaps += pc.lifts[pc.lifts.length - 1] * 0.5 + (pi > 0 ? 0.5 : li > 0 ? 1 : 0);
    }));
    let gap = Math.max(0, o.gap);
    if (gaps * gap > MAX_GAPS) gap = MAX_GAPS / gaps;
    const drawShare = 1 - gaps * gap;
    let lenBefore = 0, gapBefore = 0;
    g.forEach((l, li) => pieces.get(l)!.forEach((pc, pi) => {
      gapBefore += pi > 0 ? 0.5 : li > 0 ? 1 : 0;
      for (let k = 0; k < pc.pts.length; k++) {
        const v = (total > 0 ? ((lenBefore + pc.len[k]) / total) * drawShare : 0) + (gapBefore + pc.lifts[k] * 0.5) * gap;
        const i = pc.pts[k];
        if (v < T[i]) T[i] = v;
      }
      lenBefore += pc.len[pc.len.length - 1];
      gapBefore += pc.lifts[pc.lifts.length - 1] * 0.5;
    }));
  }

  // Stamp a disk the width of the stroke at each center-line pixel.
  const t = new Float32Array(N).fill(Infinity);
  for (let i = 0; i < N; i++) {
    if (!K[i] || !isFinite(T[i])) continue;
    const cx = i % w, cy = Math.floor(i / w);
    const r = dist[i] + 1.2, r2 = r * r, R = Math.ceil(r);
    for (let y = Math.max(0, cy - R); y <= Math.min(h - 1, cy + R); y++) {
      for (let x = Math.max(0, cx - R); x <= Math.min(w - 1, cx + R); x++) {
        const ddx = x - cx, ddy = y - cy;
        if (ddx * ddx + ddy * ddy > r2) continue;
        const j = y * w + x;
        if (T[i] < t[j]) t[j] = T[i];
      }
    }
  }
  fillNearest(t, w, h);
  return t;
}

function neighbors(i: number, w: number, h: number): number[] {
  const x = i % w, y = Math.floor(i / w), out: number[] = [];
  for (const [dx, dy] of NB) {
    const nx = x + dx, ny = y + dy;
    if (nx >= 0 && ny >= 0 && nx < w && ny < h) out.push(ny * w + nx);
  }
  return out;
}

/** The pen's walk along one piece of center line, from `start`. */
function walk(start: number, K: Uint8Array, visited: Uint8Array, w: number, h: number, sd: [number, number]): Piece {
  const pts: number[] = [], len: number[] = [], lifts: number[] = [];
  const stack: number[] = [];
  let L = 0, nl = 0;
  let cur = start;
  let pd: [number, number] | null = null;
  visited[cur] = 1;
  pts.push(cur); len.push(0); lifts.push(0);
  const open = (i: number) => neighbors(i, w, h).filter((j) => K[j] && !visited[j]);
  for (;;) {
    const cand = open(cur);
    if (cand.length) {
      let pool = cand;
      if (cand.length > 1) {
        stack.push(cur);
        // Finish the smaller branch first (a g's tail before the joined-up n), the way a hand
        // completes a letter before moving on. Branches around a loop reach the same pixels, so
        // they tie and the straightest one wins.
        visited[cur] = 2;
        const sizes = cand.map((j) => reachCount(j, K, visited, w, h, 6000));
        visited[cur] = 1;
        const lo = Math.min(...sizes), hi = Math.max(...sizes);
        if (lo < 0.7 * hi) pool = cand.filter((_, k) => sizes[k] === lo);
      }
      const cx = cur % w, cy = Math.floor(cur / w);
      let bestJ = pool[0], bestS = -Infinity;
      for (const j of pool) {
        const dx = (j % w) - cx, dy = Math.floor(j / w) - cy;
        const l = Math.hypot(dx, dy);
        const ux = dx / l, uy = dy / l;
        // Go straight on. With no heading yet (a loop, or a branch after a pen lift), go
        // the way a hand would: around a loop counterclockwise from its top, away from the start.
        let sc = pd ? ux * pd[0] + uy * pd[1] : -ux * Math.sign(sd[0]) + 0.5 * uy * Math.sign(sd[1]);
        // On staircases prefer side steps over diagonals, so no pixel is skipped.
        if (l === 1) sc += 0.35;
        if (sc > bestS) { bestS = sc; bestJ = j; }
      }
      const dx = (bestJ % w) - cx, dy = Math.floor(bestJ / w) - cy;
      const l = Math.hypot(dx, dy);
      pd = pd ? norm(0.55 * pd[0] + 0.45 * dx / l, 0.55 * pd[1] + 0.45 * dy / l) : [dx / l, dy / l];
      L += l;
      cur = bestJ;
      visited[cur] = 1;
      pts.push(cur); len.push(L); lifts.push(nl);
      continue;
    }
    // Dead end: go back to the last junction with an undrawn branch.
    let back = -1;
    while (stack.length) {
      const j = stack[stack.length - 1];
      if (open(j).length) { back = j; break; }
      stack.pop();
    }
    if (back < 0) break;
    // A stub of a few pixels is inked on the spot, with no pen lift.
    const stub = reach(back, K, visited, w, h, 4);
    if (stub.length <= 3) {
      for (const j of stub) { visited[j] = 1; pts.push(j); len.push(L); lifts.push(nl); }
      continue;
    }
    nl++;
    cur = back;
    pd = null;
  }
  return { pts, len, lifts, start };
}

/** Up to `max + 1` unvisited center-line pixels reachable from i (not counting i). */
function reach(i: number, K: Uint8Array, visited: Uint8Array, w: number, h: number, max: number): number[] {
  const seen = new Set<number>([i]), out: number[] = [], q = [i];
  while (q.length && out.length <= max) {
    const c = q.shift()!;
    for (const j of neighbors(c, w, h)) {
      if (!K[j] || visited[j] || seen.has(j)) continue;
      seen.add(j); out.push(j); q.push(j);
      if (out.length > max) break;
    }
  }
  return out;
}

/** How many unvisited center-line pixels can be reached from j (j included), up to max. */
function reachCount(j: number, K: Uint8Array, visited: Uint8Array, w: number, h: number, max: number): number {
  const seen = new Set<number>([j]), q = [j];
  let a = 0;
  while (a < q.length && seen.size < max) {
    const c = q[a++];
    for (const n of neighbors(c, w, h)) {
      if (!K[n] || visited[n] || seen.has(n)) continue;
      seen.add(n); q.push(n);
    }
  }
  return seen.size;
}

function norm(x: number, y: number): [number, number] {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
}

// ---------- image helpers ----------

/** Euclidean distance from each ink pixel to the nearest non-ink pixel (outside the image counts as non-ink). */
export function edt(M: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e12;
  // Pad by one pixel so the image border counts as background.
  const W = w + 2, H = h + 2;
  const f = new Float64Array(W * H).fill(INF);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const inside = x > 0 && y > 0 && x <= w && y <= h && M[(y - 1) * w + (x - 1)];
    f[y * W + x] = inside ? INF : 0;
  }
  const tmp = new Float64Array(Math.max(W, H));
  const col = new Float64Array(Math.max(W, H));
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) col[y] = f[y * W + x];
    dt1(col, H, tmp);
    for (let y = 0; y < H; y++) f[y * W + x] = tmp[y];
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) col[x] = f[y * W + x];
    dt1(col, W, tmp);
    for (let x = 0; x < W; x++) f[y * W + x] = tmp[x];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(f[(y + 1) * W + x + 1]);
  return out;
}

/** 1D squared distance transform (Felzenszwalb & Huttenlocher). */
function dt1(f: Float64Array, n: number, d: Float64Array) {
  const v = new Int32Array(n), z = new Float64Array(n + 1);
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/** 8-connected shapes. */
function components(M: Uint8Array, w: number, h: number): { labels: Int32Array; count: number } {
  const labels = new Int32Array(w * h);
  let count = 0;
  const q = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!M[i] || labels[i]) continue;
    count++;
    let a = 0, b = 0;
    q[b++] = i; labels[i] = count;
    while (a < b) {
      const c = q[a++];
      for (const j of neighbors(c, w, h)) {
        if (M[j] && !labels[j]) { labels[j] = count; q[b++] = j; }
      }
    }
  }
  return { labels, count };
}

/** Zhang-Suen thinning to a one-pixel center line. */
export function thin(M: Uint8Array, w: number, h: number): Uint8Array {
  const K = new Uint8Array(M);
  const del: number[] = [];
  const P = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? K[y * w + x] : 0);
  for (let changed = true; changed;) {
    changed = false;
    for (let step = 0; step < 2; step++) {
      del.length = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!K[y * w + x]) continue;
        const p2 = P(x, y - 1), p3 = P(x + 1, y - 1), p4 = P(x + 1, y), p5 = P(x + 1, y + 1);
        const p6 = P(x, y + 1), p7 = P(x - 1, y + 1), p8 = P(x - 1, y), p9 = P(x - 1, y - 1);
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
        let A = 0;
        for (let k = 0; k < 8; k++) if (!seq[k] && seq[k + 1]) A++;
        if (A !== 1) continue;
        if (step === 0 ? (p2 * p4 * p6 || p4 * p6 * p8) : (p2 * p4 * p8 || p2 * p6 * p8)) continue;
        del.push(y * w + x);
      }
      if (del.length) changed = true;
      for (const i of del) K[i] = 0;
    }
  }
  return K;
}

/** Removes short spurs (the thinning's "whiskers" toward corners), twice over. */
function prune(K: Uint8Array, w: number, h: number, dist: Float32Array) {
  const deg = (i: number) => {
    let n = 0;
    for (const j of neighbors(i, w, h)) if (K[j]) n++;
    return n;
  };
  for (let pass = 0; pass < 2; pass++) {
    const ends: number[] = [];
    for (let i = 0; i < w * h; i++) if (K[i] && deg(i) === 1) ends.push(i);
    for (const e of ends) {
      if (!K[e]) continue;
      const path = [e];
      const seen = new Set<number>([e]);
      let cur = e, junction = -1;
      for (let guard = 0; guard < 4000; guard++) {
        const nx = neighbors(cur, w, h).filter((j) => K[j] && !seen.has(j));
        if (nx.length === 0) break; // an isolated stroke: keep it
        // Reaching pixels next to two or more others means a junction.
        if (nx.length > 1 || deg(nx[0]) > 2) { junction = nx.length > 1 ? cur : nx[0]; break; }
        cur = nx[0];
        seen.add(cur);
        path.push(cur);
      }
      if (junction < 0) continue;
      const limit = 1.2 * dist[junction] + 2;
      if (path.length < limit) for (const i of path) if (i !== junction) K[i] = 0;
    }
  }
}

/** Gives every pixel left at Infinity the value of its nearest set neighbor (breadth-first). */
function fillNearest(t: Float32Array, w: number, h: number) {
  const N = w * h;
  const q = new Int32Array(N);
  let a = 0, b = 0;
  for (let i = 0; i < N; i++) if (isFinite(t[i])) q[b++] = i;
  if (b === 0) { t.fill(0); return; }
  while (a < b) {
    const c = q[a++];
    const x = c % w, y = Math.floor(c / w);
    for (const [dx, dy] of NB) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      if (isFinite(t[j])) continue;
      t[j] = t[c];
      q[b++] = j;
    }
  }
}
