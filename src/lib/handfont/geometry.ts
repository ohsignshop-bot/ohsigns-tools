// Outline model for the handwriting font tool. Font units, y up, baseline at 0.

export interface Pt { x: number; y: number }

/** An on-curve point with absolute handle positions. A handle equal to the point means "no handle". */
export interface Node {
  x: number; y: number;
  ix: number; iy: number; // incoming handle
  ox: number; oy: number; // outgoing handle
  smooth: boolean;
}

export type Contour = Node[];

export interface BBox { xMin: number; yMin: number; xMax: number; yMax: number }

export function node(x: number, y: number, smooth = false): Node {
  return { x, y, ix: x, iy: y, ox: x, oy: y, smooth };
}

export function cloneContours(cs: Contour[]): Contour[] {
  return cs.map((c) => c.map((n) => ({ ...n })));
}

/** Cubic segments of a closed contour: [p0, c1, c2, p3]. */
export function segments(c: Contour): [Pt, Pt, Pt, Pt][] {
  const out: [Pt, Pt, Pt, Pt][] = [];
  for (let i = 0; i < c.length; i++) {
    const a = c[i], b = c[(i + 1) % c.length];
    out.push([{ x: a.x, y: a.y }, { x: a.ox, y: a.oy }, { x: b.ix, y: b.iy }, { x: b.x, y: b.y }]);
  }
  return out;
}

export function isLine(s: [Pt, Pt, Pt, Pt]): boolean {
  return s[1].x === s[0].x && s[1].y === s[0].y && s[2].x === s[3].x && s[2].y === s[3].y;
}

export function cubicAt(s: [Pt, Pt, Pt, Pt], t: number): Pt {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return { x: a * s[0].x + b * s[1].x + c * s[2].x + d * s[3].x, y: a * s[0].y + b * s[1].y + c * s[2].y + d * s[3].y };
}

/** Sampled polyline of a contour (for hit tests, profiles and bounds). */
export function flatten(c: Contour, steps = 8): Pt[] {
  const pts: Pt[] = [];
  for (const s of segments(c)) {
    if (isLine(s)) { pts.push(s[0]); continue; }
    for (let i = 0; i < steps; i++) pts.push(cubicAt(s, i / steps));
  }
  return pts;
}

export function bbox(cs: Contour[]): BBox | null {
  let b: BBox | null = null;
  for (const c of cs) for (const p of flatten(c, 12)) {
    if (!b) b = { xMin: p.x, yMin: p.y, xMax: p.x, yMax: p.y };
    else {
      if (p.x < b.xMin) b.xMin = p.x; if (p.x > b.xMax) b.xMax = p.x;
      if (p.y < b.yMin) b.yMin = p.y; if (p.y > b.yMax) b.yMax = p.y;
    }
  }
  return b;
}

export function signedArea(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function reverseContour(c: Contour): Contour {
  return c.slice().reverse().map((n) => ({ ...n, ix: n.ox, iy: n.oy, ox: n.ix, oy: n.iy }));
}

/** Outer contours counter-clockwise, holes clockwise (y up), decided by nesting depth. */
export function orientContours(cs: Contour[]): Contour[] {
  const polys = cs.map((c) => flatten(c, 6));
  return cs.map((c, i) => {
    let depth = 0;
    const probe = polys[i][0];
    polys.forEach((p, j) => { if (j !== i && p.length > 2 && pointInPolygon(probe, p)) depth++; });
    const ccw = signedArea(polys[i]) > 0;
    const wantCcw = depth % 2 === 0;
    return ccw === wantCcw ? c : reverseContour(c);
  });
}

export function transformContours(cs: Contour[], f: (p: Pt) => Pt): Contour[] {
  return cs.map((c) => c.map((n) => {
    const a = f({ x: n.x, y: n.y }), i = f({ x: n.ix, y: n.iy }), o = f({ x: n.ox, y: n.oy });
    return { x: a.x, y: a.y, ix: i.x, iy: i.y, ox: o.x, oy: o.y, smooth: n.smooth };
  }));
}

/** SVG path data. flip=true turns y up into y down for screen drawing. */
export function contoursToD(cs: Contour[], flip = true, dx = 0): string {
  const Y = (y: number) => (flip ? -y : y);
  const r = (v: number) => Math.round(v * 10) / 10;
  let d = "";
  for (const c of cs) {
    if (!c.length) continue;
    d += `M${r(c[0].x + dx)} ${r(Y(c[0].y))}`;
    for (const s of segments(c)) {
      if (isLine(s)) d += `L${r(s[3].x + dx)} ${r(Y(s[3].y))}`;
      else d += `C${r(s[1].x + dx)} ${r(Y(s[1].y))} ${r(s[2].x + dx)} ${r(Y(s[2].y))} ${r(s[3].x + dx)} ${r(Y(s[3].y))}`;
    }
    d += "Z";
  }
  return d;
}

/** Split segment i of a contour at t, inserting a new node (de Casteljau). */
export function splitSegment(c: Contour, i: number, t: number): Contour {
  const a = c[i], b = c[(i + 1) % c.length];
  const lerp = (p: Pt, q: Pt, k: number) => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k });
  const p0 = { x: a.x, y: a.y }, p1 = { x: a.ox, y: a.oy }, p2 = { x: b.ix, y: b.iy }, p3 = { x: b.x, y: b.y };
  const q0 = lerp(p0, p1, t), q1 = lerp(p1, p2, t), q2 = lerp(p2, p3, t);
  const r0 = lerp(q0, q1, t), r1 = lerp(q1, q2, t), s = lerp(r0, r1, t);
  const line = isLine([p0, p1, p2, p3]);
  const out = c.map((n) => ({ ...n }));
  const na = out[i], nb = out[(i + 1) % c.length];
  if (line) {
    out.splice(i + 1, 0, node(s.x, s.y, false));
    return out;
  }
  na.ox = q0.x; na.oy = q0.y;
  nb.ix = q2.x; nb.iy = q2.y;
  out.splice(i + 1, 0, { x: s.x, y: s.y, ix: r0.x, iy: r0.y, ox: r1.x, oy: r1.y, smooth: true });
  return out;
}

/** Nearest point on a contour's segments: segment index, t, distance. */
export function nearestOnContour(c: Contour, p: Pt): { seg: number; t: number; dist: number } {
  let best = { seg: 0, t: 0, dist: Infinity };
  segments(c).forEach((s, si) => {
    for (let k = 0; k <= 24; k++) {
      const t = k / 24, q = cubicAt(s, t), d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < best.dist) best = { seg: si, t, dist: d };
    }
  });
  return best;
}
