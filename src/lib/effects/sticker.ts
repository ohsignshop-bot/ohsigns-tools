import { bool, hexToRgb, num, str, type DataTexture, type EffectDef, type Params, type RGBA } from "./types";
import { cubicBezier } from "./holo";
import { WORK_MAX_SIDE } from "./renderer";

// Sticker hop.
//
// The image becomes a die-cut sticker: a border (white by default) follows the art's
// outline at a set width, with a soft edge shadow under it and a light sheen. The
// sticker comes in (drops from above, slides in from the side or pops up out of the
// floor), hops a few times with squash and stretch and a little rotation wobble, holds,
// then leaves (pops off, fades, or goes back the way it came). A soft shadow on the
// floor shrinks and fades while the sticker is in the air and grows back as it lands.
//
// The motion is a handful of keyframe tracks (translate x, translate y, scale, rotate,
// floor shadow, opacity, sheen), each a list of keys with a cubic-bezier ease to the
// next key. The preview works out the transform from the tracks on the CPU and the
// shader draws one frame of it; the CSS snippet writes the same tracks as @keyframes on
// nested elements (one transform property each), so the two move the same way.
// Hops are true parabolas: the ease cubic-bezier(1/3, 2/3, 2/3, 1) is exactly
// 2u - u^2 and cubic-bezier(1/3, 0, 2/3, 1/3) is exactly u^2.
//
// The sticker shape is worked out on the CPU once per image and border width: the
// art's outline (alpha >= 50%) gets a Euclidean distance transform, the shape is every
// point within the border width of the art, and holes inside it (letter counters) can
// be filled like a real die cut. The shader gets the signed distance as a data texture
// (crisp edges at any size) and the edge shadow as a second one; the snippet gets the
// same two as PNGs (the shape, also used as the sheen's mask, and the edge shadow).
//
// Units: "box widths" (B) are shares of the image box's width, measured from the image
// box's center, y down. The texture "domain" is the image box plus a margin M on every
// side that holds the border and the edge shadow.

type Vec = [number, number];
type Ease = [number, number, number, number];

/** Quadratic ease-out (rising half of a hop) and ease-in (falling half). Exact parabolas. */
const UP: Ease = [1 / 3, 2 / 3, 2 / 3, 1];
const DOWN: Ease = [1 / 3, 0, 2 / 3, 1 / 3];
const IO: Ease = [0.42, 0, 0.58, 1];
const OUT: Ease = [0.22, 1, 0.36, 1];
const IN: Ease = [0.55, 0, 1, 0.45];
const POP: Ease = [0.2, 0.9, 0.4, 1];

/** Gravity, in sticker heights per second squared, at speed 1. A hop of 0.4 sticker heights rises in 0.3 s. */
const G = 8.9;
/** Each hop after the first is this share of the one before. */
const DECAY = 0.6;
/** Time on the floor (squash down, push off), each half, seconds at speed 1. */
const CONTACT = 0.06;
/** Seconds for the sheen to sweep across, at speed 1. */
const SHEEN_TIME = 0.7;
const SHEEN_ANGLE = 115;
/** Edge shadow: offset straight down and blur, in box widths. */
const EDGE_OFF = 0.012;
const EDGE_SIGMA = 0.012;
/** Floor shadow: half width and half height as shares of the sticker's width; falloff stops. */
const FLOOR_RX = 0.42;
const FLOOR_RY = 0.06;
const FLOOR_STOPS: [number, number][] = [[0, 1], [0.45, 0.55], [1, 0]];
/** Longest side of the sticker-shape textures and images. Width is a multiple of 200 so the margin is whole pixels. */
const SHAPE_MAX = 1200;

const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform sampler2D u_sd;    // signed distance to the art, box widths (holes filled)
uniform sampler2D u_sh;    // edge shadow alpha (already blurred and moved down)
uniform vec2 u_res;
uniform float u_scale;
uniform vec2 u_imgRes;
uniform bool u_transparent;

uniform vec4 u_A;          // output px -> resting px: x' = A.x x + A.y y + c.x, y' = A.z x + A.w y + c.y
uniform vec2 u_c;
uniform vec2 u_rest;       // image box center at rest, output px
uniform float u_bw;        // image box width, output px
uniform float u_ar;        // image height / width
uniform float u_pxl;       // one output pixel in box widths (after squash)
uniform vec2 u_dom;        // texture domain half width / height, box widths
uniform float u_b;         // border width, box widths
uniform float u_base;      // 1 when the border is drawn
uniform vec3 u_bcol;       // border color
uniform float u_edge;      // edge shadow strength
uniform vec2 u_sdir;       // sheen direction
uniform float u_spos;      // sheen band center along u_sdir, box widths
uniform float u_sw;        // sheen half width, box widths
uniform float u_sa;        // sheen strength
uniform vec2 u_fc;         // floor shadow center, output px
uniform vec2 u_fr;         // floor shadow radii, output px
uniform float u_fa;        // floor shadow alpha (strength x its track)
uniform float u_op;        // whole thing's opacity
uniform bool u_hide;       // scaled to nothing
uniform vec3 u_bg;
out vec4 outColor;

vec4 over(vec4 top, vec4 under) { return top + under * (1.0 - top.a); }

void main() {
  vec2 X = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);

  // Floor shadow: an ellipse with a soft falloff (same stops as the CSS radial-gradient).
  float rho = length((X - u_fc) / max(u_fr, vec2(1e-4)));
  float fl = rho < ${FLOOR_STOPS[1][0]} ? mix(1.0, ${FLOOR_STOPS[1][1]}, rho / ${FLOOR_STOPS[1][0]})
    : rho < 1.0 ? mix(${FLOOR_STOPS[1][1]}, 0.0, (rho - ${FLOOR_STOPS[1][0]}) / ${(1 - FLOOR_STOPS[1][0]).toFixed(4)}) : 0.0;
  vec4 o = vec4(0.0, 0.0, 0.0, u_fa * fl);

  // Sticker, in its own resting frame.
  vec2 Xl = vec2(u_A.x * X.x + u_A.y * X.y, u_A.z * X.x + u_A.w * X.y) + u_c;
  vec2 P = (Xl - u_rest) / u_bw;
  vec2 duv = (P + u_dom) / (2.0 * u_dom);
  bool inDom = all(greaterThanEqual(duv, vec2(0.0))) && all(lessThanEqual(duv, vec2(1.0)));
  float sd = texture(u_sd, clamp(duv, 0.0, 1.0)).r;
  float sh = texture(u_sh, clamp(duv, 0.0, 1.0)).r;
  vec2 e = (vec2(0.5, 0.5 * u_ar) - abs(P)) / u_pxl;
  float edge = clamp(min(e.x, e.y) + 0.5, 0.0, 1.0);
  vec4 art = texture(u_img, clamp(vec2(P.x + 0.5, P.y / u_ar + 0.5), 0.0, 1.0)) * edge;

  float shape = inDom ? clamp((u_b - sd) / u_pxl + 0.5, 0.0, 1.0) : 0.0;
  vec4 s = vec4(0.0, 0.0, 0.0, inDom ? u_edge * sh : 0.0);
  s = over(vec4(u_bcol, 1.0) * shape * u_base, s);
  s = over(art, s);
  float u = dot(P, u_sdir) - u_spos;
  s = over(vec4(u_sa * max(0.0, 1.0 - abs(u) / u_sw) * shape), s);
  if (u_hide) s = vec4(0.0);

  o = over(s, o) * u_op;
  if (u_transparent) outColor = o.a > 0.0 ? vec4(o.rgb / o.a, o.a) : vec4(0.0);
  else outColor = vec4(u_bg * (1.0 - o.a) + o.rgb, 1.0);
}
`;

// ---------- params ----------

function border(p: Params) { return Math.max(0, Math.min(0.15, num(p, "border") / 100)); }
/** Margin around the image box in the shape textures: border plus edge shadow reach, in 1/200 box widths. */
function margin(p: Params) { return Math.ceil((border(p) + EDGE_OFF + 3 * EDGE_SIGMA + 0.01) * 200) / 200; }
function hopHeight(p: Params) { return Math.max(0.05, Math.min(1.5, num(p, "hop"))); }
function hopCount(p: Params) { return Math.max(0, Math.min(6, Math.round(num(p, "count")))); }
function speed(p: Params) { return Math.max(0.25, Math.min(3, num(p, "speed"))); }
function squashAmt(p: Params) { return Math.max(0, Math.min(0.5, num(p, "squash"))); }
function wobble(p: Params) { return Math.max(0, Math.min(30, num(p, "wobble"))); }
function hold(p: Params) { return Math.max(0, num(p, "hold")); }
function gap(p: Params) { return Math.max(0, num(p, "gap")); }
function entrance(p: Params) { const e = str(p, "entrance"); return e === "slide" || e === "pop" ? e : "drop"; }
function exitOf(p: Params) { const e = str(p, "exit"); return e === "fade" || e === "reverse" ? e : "pop"; }
function slideSign(p: Params) { return str(p, "slideFrom") === "right" ? -1 : 1; }
function unit01(p: Params, k: string) { return Math.max(0, Math.min(1, num(p, k))); }
function safeColor(s: string) { return /^#[0-9a-f]{6}$/i.test(s.trim()) ? s.trim() : "#ffffff"; }

// ---------- layout ----------

export type Layout = {
  b: number;
  /** Image box width, design px. */
  bw: number;
  ar: number;
  /** Sticker (image + border) width and height, in box widths. */
  ewk: number;
  ehk: number;
  /** Floor shadow radii, box widths. */
  rxk: number;
  ryk: number;
  cx: number;
  groundY: number;
  /** Image box center at rest, design px. */
  restY: number;
  /** Squash pivot (bottom center of the sticker) and rotation pivot (its center), design px. */
  Pb: Vec;
  Pc: Vec;
  /** Distances the motion uses, box widths. */
  geo: Geo;
};
type Geo = { hopB: number; ty0: number; tx0: number };

/** Fits the sticker, its hop and its floor shadow inside the canvas (W x H design px). */
export function layout(p: Params, W: number, H: number, ar: number): Layout {
  const b = border(p), hop = hopHeight(p);
  const pad = Math.max(0, Math.min(num(p, "pad"), W / 2 - 1, H / 2 - 1));
  const ewk = 1 + 2 * b, ehk = ar + 2 * b;
  const ryk = Math.min(FLOOR_RY * ewk, 0.25 * ehk), rxk = FLOOR_RX * ewk;
  const need = ehk * (1 + hop) + ryk;
  const bw = Math.max(1, Math.min((W - 2 * pad) / ewk, (H - 2 * pad) / need));
  const top = (H - need * bw) / 2;
  const groundY = top + (ehk * (1 + hop)) * bw;
  const cx = W / 2;
  const restY = groundY - (b + ar / 2) * bw;
  const s = slideSign(p);
  return {
    b, bw, ar, ewk, ehk, rxk, ryk, cx, groundY, restY,
    Pb: [cx, groundY], Pc: [cx, groundY - (ehk * bw) / 2],
    geo: {
      hopB: hop * ehk,
      ty0: -(groundY / bw + 0.12 * ehk),
      tx0: -s * ((W / 2) / bw + ewk / 2 + 0.15 * ewk),
    },
  };
}

// ---------- motion tracks ----------

type Key = { t: number; v: number[]; e?: Ease };
type Track = Key[];

class TrackBuilder {
  keys: Track = [];
  constructor(v0: number[]) { this.keys.push({ t: 0, v: v0 }); }
  /** Key at time t; `e` eases from this key to the next one. */
  at(t: number, v: number[], e?: Ease) {
    const last = this.keys[this.keys.length - 1];
    const tt = Math.max(t, last.t);
    if (tt - last.t < 1e-6) { last.v = v; last.e = e; return this; }
    this.keys.push({ t: tt, v, e });
    return this;
  }
  /** Sets the ease out of the last key (keeps its value). */
  ease(e?: Ease) { this.keys[this.keys.length - 1].e = e; return this; }
  get last() { return this.keys[this.keys.length - 1].v; }
  done(T: number): Track {
    const k = this.keys;
    if (k[k.length - 1].t < T - 1e-6) k.push({ t: T, v: k[k.length - 1].v });
    return k;
  }
}

export function evalTrack(tr: Track, t: number): number[] {
  if (t <= tr[0].t) return tr[0].v;
  for (let i = 0; i < tr.length - 1; i++) {
    const a = tr[i], b = tr[i + 1];
    if (t < b.t) {
      const u = (t - a.t) / Math.max(b.t - a.t, 1e-9);
      const w = a.e ? cubicBezier(a.e, u) : u;
      return a.v.map((x, j) => x + (b.v[j] - x) * w);
    }
  }
  return tr[tr.length - 1].v;
}

function isConstant(tr: Track) {
  return tr.every((k) => k.v.every((x, j) => Math.abs(x - tr[0].v[j]) < 1e-6));
}

export type Timeline = {
  T: number;
  /** Translate x and y, box widths. */
  tx: Track;
  ty: Track;
  /** Scale x, y (about the bottom center). */
  sc: Track;
  /** Rotation, degrees clockwise (about the sticker's center). */
  rot: Track;
  /** Floor shadow: scale, opacity. */
  floor: Track;
  /** Opacity of everything. */
  op: Track;
  /** Sheen band center, box widths along the sheen direction. */
  sheen: Track;
};

/** Sheen geometry, box widths: direction, half width and how far the band travels each way. */
function sheenGeo(p: Params, L: { ewk: number; ehk: number; ar: number }) {
  const a = (SHEEN_ANGLE * Math.PI) / 180;
  const dir: Vec = [Math.sin(a), -Math.cos(a)];
  const M = margin(p);
  const hd = Math.hypot(0.5 + M, L.ar / 2 + M);
  const w = 0.12 * (L.ewk + L.ehk);
  return { dir, w, E: hd + w, hd };
}

/**
 * All the motion, in seconds. Times depend only on the params (so loopSeconds can be
 * worked out without the canvas); distances come from `geo`.
 */
export function timeline(p: Params, geo: Geo, ehk: number, sheenE: number): Timeline {
  const sp = speed(p);
  const g = G * sp * sp;                         // sticker heights / s^2
  const tUp = (hB: number) => Math.sqrt((2 * (hB / ehk)) / g);
  const k = squashAmt(p), A = wobble(p);
  const c = CONTACT / sp;
  const hopB = geo.hopB;
  const stretch = (imp: number) => [1 - 0.35 * k * imp, 1 + 0.45 * k * imp];
  const squash = (imp: number) => [1 + 0.7 * k * imp, 1 - k * imp];
  const shadowAt = (hB: number) => {
    const r = Math.min(1, Math.abs(hB) / ehk);
    return [1 - 0.55 * r, 1 - 0.75 * r];
  };
  const ent = entrance(p), ex = exitOf(p), s = slideSign(p);
  const N = hopCount(p);

  const tx = new TrackBuilder([ent === "slide" ? geo.tx0 : 0]);
  const ty = new TrackBuilder([ent === "drop" ? geo.ty0 : 0]);
  const sc = new TrackBuilder(ent === "pop" ? [0, 0] : [1, 1]);
  const rot = new TrackBuilder([ent === "slide" ? -s * A * 0.8 : 0]);
  const floor = new TrackBuilder(ent === "drop" ? [0.4, 0] : ent === "pop" ? [0, 0] : [1, 1]);
  const op = new TrackBuilder([1]);

  let t = 0;
  let imp = 1;
  let dir = s;
  const heights: number[] = [];

  if (ent === "drop") {
    // Falls from above the frame in a fixed time, landing hard.
    const tf = Math.sqrt((2 * (1.5 + hopHeight(p))) / g);
    ty.ease(DOWN).at(tf, [0]);
    imp = 1.3;
    sc.ease(DOWN).at(tf, stretch(imp));
    rot.ease(DOWN).at(tf, [dir * A * imp * 0.4]);
    floor.ease(DOWN).at(tf, [1, 1]);
    t = tf;
    for (let i = 0; i < N; i++) heights.push(hopB * DECAY ** i);
  } else if (ent === "slide") {
    // Slides in along the floor, leaning back, then tips forward as it stops.
    const ts = 0.55 / sp;
    tx.ease(OUT).at(ts, [0]);
    rot.ease(OUT).at(ts, [s * A * 0.9]);
    sc.at(ts, [1, 1]);
    imp = 0.6;
    t = ts;
    for (let i = 0; i < N; i++) heights.push(hopB * DECAY ** i);
  } else {
    // Pops up out of the floor, growing on the way up, then lands.
    const tu = tUp(hopB);
    ty.ease(UP).at(tu, [-hopB]).ease(DOWN).at(2 * tu, [0]);
    sc.ease(POP).at(0.6 * tu, [1 - 0.25 * k, 1 + 0.35 * k]).ease(IO).at(tu, [1, 1]).ease(DOWN).at(2 * tu, stretch(1));
    floor.ease(UP).at(tu, shadowAt(hopB)).ease(DOWN).at(2 * tu, [1, 1]);
    rot.ease(UP).at(tu, [dir * A * 0.5]).ease(DOWN).at(2 * tu, [dir * A * 0.2]);
    t = 2 * tu;
    imp = 1;
    for (let i = 0; i < N; i++) heights.push(hopB * DECAY ** (i + 1));
  }

  // Hops: squash on the floor, push off stretched, rise and fall, tilting a little.
  for (const h of heights) {
    const impN = Math.sqrt(h / hopB);
    const tu = tUp(h);
    const t0 = t + 2 * c, apex = t0 + tu, land = t0 + 2 * tu;
    dir = -dir;
    sc.ease(OUT).at(t + c, squash(imp)).ease(IO).at(t0, stretch(impN)).ease(UP).at(apex, [1, 1]).ease(DOWN).at(land, stretch(impN));
    ty.at(t, [0]).at(t0, [0], UP).at(apex, [-h], DOWN).at(land, [0]);
    floor.at(t, [1, 1]).at(t0, [1, 1], UP).at(apex, shadowAt(h), DOWN).at(land, [1, 1]);
    rot.ease(IO).at(t0, [0]).ease(UP).at(apex, [dir * A * impN]).ease(DOWN).at(land, [dir * A * impN * 0.4]);
    t = land;
    imp = impN;
  }

  // Final landing: squash, a small stretch back, settle; rock side to side and stop.
  const landT = t;
  const r0 = rot.last[0];
  const sg = r0 >= 0 ? 1 : -1;
  const amp = Math.max(Math.abs(r0), A * imp * 0.5);
  sc.ease(OUT).at(t + 1.2 * c, squash(imp)).ease(IO).at(t + 1.2 * c + 0.1 / sp, [1 - 0.2 * k * imp, 1 + 0.25 * k * imp])
    .ease(IO).at(t + 1.2 * c + 0.23 / sp, [1, 1]);
  rot.ease(IO).at(t + 0.11 / sp, [-sg * amp * 0.8]).ease(IO).at(t + 0.23 / sp, [sg * amp * 0.4])
    .ease(IO).at(t + 0.34 / sp, [-sg * amp * 0.15]).ease(IO).at(t + 0.45 / sp, [0]);
  const settled = t + 0.45 / sp;

  // Hold, then leave.
  const e0 = settled + hold(p);
  let eEnd = e0;
  if (ex === "fade") {
    eEnd = e0 + 0.4 / sp;
    op.at(e0, [1]).at(eEnd, [0]);
  } else if (ex === "reverse" && ent === "drop") {
    // Crouches, then shoots back up out of the frame.
    const tc = 0.08 / sp, tl = 0.45 / sp;
    sc.at(e0, [1, 1], OUT).at(e0 + tc, squash(0.6), IO).at(e0 + 2 * tc, stretch(1.2));
    ty.at(e0 + tc, [0], IN).at(e0 + tc + tl, [geo.ty0]);
    floor.at(e0 + tc, [1, 1], IN).at(e0 + tc + tl, [0.4, 0]);
    eEnd = e0 + tc + tl;
  } else if (ex === "reverse" && ent === "slide") {
    // Carries on out the far side, leaning into it.
    const tl = 0.45 / sp;
    tx.at(e0, [0], IN).at(e0 + tl, [-geo.tx0]);
    rot.at(e0, [0], IN).at(e0 + tl, [-s * A * 0.8]);
    eEnd = e0 + tl;
  } else if (ex === "reverse") {
    // Shrinks back down into the floor.
    const tl = 0.3 / sp;
    sc.at(e0, [1, 1], OUT).at(e0 + 0.1 / sp, [1 - 0.2 * k, 1 + 0.3 * k], IN).at(e0 + tl, [0, 0]);
    floor.at(e0, [1, 1], IN).at(e0 + tl, [0, 0]);
    eEnd = e0 + tl;
  } else {
    // Pop off: swells a little, then shrinks to nothing with a twist.
    const tl = 0.32 / sp;
    sc.at(e0, [1, 1], IO).at(e0 + 0.1 / sp, [1.1, 1.1], IN).at(e0 + tl, [0, 0]);
    rot.at(e0, [0], IN).at(e0 + tl, [dir * 12]);
    floor.at(e0, [1, 1], IN).at(e0 + tl, [0, 0]);
    eEnd = e0 + tl;
  }
  const T = eEnd + gap(p);

  const sheen = new TrackBuilder([-sheenE]);
  sheen.at(landT, [-sheenE], IO).at(landT + SHEEN_TIME / sp, [sheenE]);

  return {
    T,
    tx: tx.done(T), ty: ty.done(T), sc: sc.done(T), rot: rot.done(T),
    floor: floor.done(T), op: op.done(T), sheen: sheen.done(T),
  };
}

function loopLength(p: Params) {
  // Times don't depend on the canvas, so any layout gives the same T.
  return timeline(p, { hopB: hopHeight(p), ty0: -2, tx0: -2 }, 1, 1).T;
}

// ---------- sticker shape (CPU) ----------

export type Grid = {
  /** Image width / height in shape pixels (width a multiple of 200). */
  Ws: number;
  Hs: number;
  /** Margin, shape pixels (= margin(p) * Ws exactly). */
  Mpx: number;
  Dw: number;
  Dh: number;
  /** Domain half width / height, box widths. */
  hx: number;
  hy: number;
};

/** The shape textures' pixel grid for a work-resolution image ww x wh. */
export function grid(p: Params, ww: number, wh: number): Grid {
  const M = margin(p);
  const fitW = Math.min(ww, SHAPE_MAX / (1 + 2 * M), (SHAPE_MAX * ww) / wh);
  const Ws = Math.max(200, Math.floor(fitW / 200) * 200);
  const Hs = Math.max(1, Math.round((Ws * wh) / ww));
  const Mpx = Math.round(M * Ws);
  return { Ws, Hs, Mpx, Dw: Ws + 2 * Mpx, Dh: Hs + 2 * Mpx, hx: 0.5 + Mpx / Ws, hy: (Hs / 2 + Mpx) / Ws };
}

/** The work-resolution size sourceRGBA gives for an image. */
function workSize(w: number, h: number): Vec {
  const s = Math.min(1, WORK_MAX_SIDE / Math.max(w, h));
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

const INF = 1e20;
/** 1D squared distance transform (Felzenszwalb & Huttenlocher), in place on f (stride s). */
function dt1(f: Float64Array, off: number, n: number, s: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  const at = (q: number) => f[off + q * s];
  let k = 0;
  v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let sv = ((at(q) + q * q) - (at(v[k]) + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (sv <= z[k]) {
      k--;
      sv = ((at(q) + q * q) - (at(v[k]) + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++; v[k] = q; z[k] = sv; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    d[q] = (q - r) * (q - r) + at(r);
  }
  for (let q = 0; q < n; q++) f[off + q * s] = d[q];
}
/** Squared distance from each pixel to the nearest pixel where `seed` is set. */
function edt(seed: Uint8Array, w: number, h: number): Float64Array {
  const f = new Float64Array(w * h);
  for (let i = 0; i < f.length; i++) f[i] = seed[i] ? 0 : INF;
  const n = Math.max(w, h);
  const d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) dt1(f, x, h, w, d, v, z);
  for (let y = 0; y < h; y++) dt1(f, y * w, w, 1, d, v, z);
  return f;
}

/** Gaussian-ish blur (three box passes each way), in place. */
function blur(a: Float32Array, w: number, h: number, sigma: number) {
  if (sigma < 0.5) return;
  const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2 - 0.5));
  const tmp = new Float32Array(Math.max(w, h));
  const pass = (off: number, n: number, s: number) => {
    for (let it = 0; it < 3; it++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += a[off + Math.min(n - 1, Math.max(0, i)) * s];
      for (let i = 0; i < n; i++) {
        tmp[i] = acc / (2 * r + 1);
        const add = Math.min(n - 1, i + r + 1), sub = Math.max(0, i - r);
        acc += a[off + add * s] - a[off + sub * s];
      }
      for (let i = 0; i < n; i++) a[off + i * s] = tmp[i];
    }
  };
  for (let y = 0; y < h; y++) pass(y * w, w, 1);
  for (let x = 0; x < w; x++) pass(x, h, w);
}

export type Shape = Grid & {
  /** Signed distance to the art, box widths (negative inside; filled holes are -1). */
  sd: Float32Array;
  /** Sticker shape coverage 0..1. */
  cov: Float32Array;
  /** Edge shadow alpha 0..1 (blurred and moved down). */
  shadow: Float32Array;
};

const shapeCache = new WeakMap<object, Map<string, Shape>>();

/** Works out the sticker shape for an image (src at work resolution). */
export function makeShape(src: RGBA, p: Params): Shape {
  let m = shapeCache.get(src.data);
  const key = shapeKey(p);
  const hit = m?.get(key);
  if (hit) return hit;
  const G0 = grid(p, src.width, src.height);
  const { Ws, Hs, Mpx, Dw, Dh } = G0;
  const n = Dw * Dh;

  // The art's alpha, resampled onto the domain grid, cut at 50%.
  const inside = new Uint8Array(n), outside = new Uint8Array(n);
  const sw = src.width, sh = src.height, d = src.data;
  const alphaAt = (x: number, y: number) => (x < 0 || y < 0 || x >= sw || y >= sh ? 0 : d[(y * sw + x) * 4 + 3]);
  for (let j = 0; j < Dh; j++) {
    const y = (j - Mpx + 0.5) * (sh / Hs) - 0.5;
    const y0 = Math.floor(y), fy = y - y0;
    for (let i = 0; i < Dw; i++) {
      const x = (i - Mpx + 0.5) * (sw / Ws) - 0.5;
      const x0 = Math.floor(x), fx = x - x0;
      const a = (alphaAt(x0, y0) * (1 - fx) + alphaAt(x0 + 1, y0) * fx) * (1 - fy)
        + (alphaAt(x0, y0 + 1) * (1 - fx) + alphaAt(x0 + 1, y0 + 1) * fx) * fy;
      const k = j * Dw + i;
      if (a >= 127.5) inside[k] = 1; else outside[k] = 1;
    }
  }

  const dOut = edt(inside, Dw, Dh), dIn = edt(outside, Dw, Dh);
  const sdPx = new Float32Array(n);
  let any = false;
  for (let k = 0; k < n; k++) {
    if (inside[k]) { sdPx[k] = -(Math.sqrt(dIn[k]) - 0.5); any = true; }
    else sdPx[k] = Math.sqrt(dOut[k]) - 0.5;
  }
  if (!any) sdPx.fill(1e4);

  // Fill holes: anything outside the border that can't be reached from the edge joins the sticker.
  const bpx = border(p) * Ws;
  if (bool(p, "fillHoles") && any) {
    const seen = new Uint8Array(n);
    const q = new Int32Array(n);
    let qh = 0, qt = 0;
    const push = (k: number) => { if (!seen[k] && sdPx[k] > bpx) { seen[k] = 1; q[qt++] = k; } };
    for (let i = 0; i < Dw; i++) { push(i); push((Dh - 1) * Dw + i); }
    for (let j = 0; j < Dh; j++) { push(j * Dw); push(j * Dw + Dw - 1); }
    while (qh < qt) {
      const k = q[qh++], i = k % Dw, j = (k - i) / Dw;
      if (i > 0) push(k - 1);
      if (i < Dw - 1) push(k + 1);
      if (j > 0) push(k - Dw);
      if (j < Dh - 1) push(k + Dw);
    }
    for (let k = 0; k < n; k++) if (sdPx[k] > bpx && !seen[k]) sdPx[k] = -Ws;
  }

  const sd = new Float32Array(n), cov = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    sd[k] = sdPx[k] / Ws;
    cov[k] = Math.max(0, Math.min(1, bpx - sdPx[k] + 0.5));
  }
  // Edge shadow: the shape, blurred and moved straight down.
  const shadow = new Float32Array(n);
  const off = Math.round(EDGE_OFF * Ws);
  for (let j = 0; j < Dh; j++) {
    const js = j - off;
    if (js < 0) continue;
    shadow.set(cov.subarray(js * Dw, js * Dw + Dw), j * Dw);
  }
  blur(shadow, Dw, Dh, EDGE_SIGMA * Ws);

  const out: Shape = { ...G0, sd, cov, shadow };
  if (!m) { m = new Map(); shapeCache.set(src.data, m); }
  if (m.size > 6) m.clear();
  m.set(key, out);
  return out;
}

function shapeKey(p: Params) { return JSON.stringify([border(p), bool(p, "fillHoles")]); }

// ---------- helpers ----------

function r3(n: number) { return Math.round(n * 1000) / 1000; }
function r4(n: number) { return Math.round(n * 10000) / 10000; }
function bgColor(p: Params): string {
  const m = str(p, "bg");
  if (m === "white") return "#ffffff";
  if (m === "green") return "#00b140";
  if (m === "custom") return str(p, "bgCustom");
  return "#000000";
}
function escapeAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/** Everything one frame needs, in design px (multiply by the output scale for pixels). */
export function frameAt(p: Params, L: Layout, tl: Timeline, t: number) {
  const [tx] = evalTrack(tl.tx, t), [ty] = evalTrack(tl.ty, t);
  const [sx, sy] = evalTrack(tl.sc, t), [deg] = evalTrack(tl.rot, t);
  const [fk, fo] = evalTrack(tl.floor, t), [op] = evalTrack(tl.op, t), [spos] = evalTrack(tl.sheen, t);
  const T: Vec = [tx * L.bw, ty * L.bw];
  const a = (deg * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a);
  const hide = Math.min(Math.abs(sx), Math.abs(sy)) < 1e-3;
  const isx = hide ? 0 : 1 / sx, isy = hide ? 0 : 1 / sy;
  // Xl = Pc + R^T (Pb + S^-1 (X - T - Pb) - Pc)
  const A: [number, number, number, number] = [co * isx, si * isy, -si * isx, co * isy];
  const apply = (v: Vec): Vec => [A[0] * v[0] + A[1] * v[1], A[2] * v[0] + A[3] * v[1]];
  const { Pb, Pc } = L;
  const rtd: Vec = [co * (Pb[0] - Pc[0]) + si * (Pb[1] - Pc[1]), -si * (Pb[0] - Pc[0]) + co * (Pb[1] - Pc[1])];
  const at = apply([T[0] + Pb[0], T[1] + Pb[1]]);
  const c: Vec = [Pc[0] + rtd[0] - at[0], Pc[1] + rtd[1] - at[1]];
  return { A, c, hide, sx, sy, op, spos, floorCenter: [L.cx + T[0], L.groundY] as Vec, floorScale: fk, floorOp: fo };
}

export const sticker: EffectDef = {
  id: "sticker",
  name: "Sticker hop",
  blurb: "Your image becomes a die-cut sticker with a border: it drops, slides or pops in, hops with a squash and a wobble over a soft floor shadow, holds, then leaves.",
  controls: [
    { kind: "section", label: "Motion" },
    {
      kind: "select", key: "entrance", label: "Comes in by", options: [
        { value: "drop", label: "Dropping in from above" },
        { value: "slide", label: "Sliding in from the side" },
        { value: "pop", label: "Popping up from the floor" },
      ],
    },
    {
      kind: "select", key: "slideFrom", label: "Slides in from", showIf: "entrance=slide", options: [
        { value: "left", label: "The left" },
        { value: "right", label: "The right" },
      ],
    },
    { kind: "slider", key: "count", label: "Hops after it lands", min: 0, max: 6, step: 1 },
    { kind: "slider", key: "hop", label: "Hop height (share of the sticker's height)", min: 0.05, max: 1.5, step: 0.05 },
    { kind: "slider", key: "squash", label: "Squash and stretch", min: 0, max: 0.5, step: 0.01 },
    { kind: "slider", key: "wobble", label: "Rotation wobble", min: 0, max: 30, step: 1, unit: "°" },
    { kind: "slider", key: "speed", label: "Speed (higher is faster)", min: 0.25, max: 3, step: 0.05, unit: "x" },
    { kind: "slider", key: "hold", label: "Hold before it leaves", min: 0, max: 6, step: 0.1, unit: "s" },
    {
      kind: "select", key: "exit", label: "Leaves by", options: [
        { value: "pop", label: "Popping off" },
        { value: "fade", label: "Fading out" },
        { value: "reverse", label: "Going back the way it came" },
      ],
    },
    { kind: "slider", key: "gap", label: "Pause before it comes back", min: 0, max: 3, step: 0.1, unit: "s" },
    { kind: "section", label: "Sticker" },
    { kind: "slider", key: "border", label: "Border width (share of image width; 4% is about 1/8\" on a 3\" sticker)", min: 0, max: 12, step: 0.5, unit: "%" },
    { kind: "color", key: "borderColor", label: "Border color" },
    { kind: "toggle", key: "fillHoles", label: "Fill holes inside the shape (like a die cut)" },
    { kind: "slider", key: "edge", label: "Edge shadow under the sticker", min: 0, max: 1, step: 0.01 },
    { kind: "slider", key: "sheen", label: "Sheen when it lands", min: 0, max: 1, step: 0.01 },
    { kind: "slider", key: "floor", label: "Floor shadow", min: 0, max: 1, step: 0.01 },
    { kind: "section", label: "Layout" },
    { kind: "slider", key: "pad", label: "Margin around the sticker", min: 0, max: 160, step: 1, unit: "px" },
    { kind: "section", label: "Background" },
    {
      kind: "select", key: "bg", label: "Background (preview, MP4, solid GIF)", options: [
        { value: "black", label: "Black" },
        { value: "white", label: "White" },
        { value: "green", label: "Green, for keying out" },
        { value: "custom", label: "Pick a color" },
      ],
    },
    { kind: "color", key: "bgCustom", label: "Color", showIf: "bg=custom" },
  ],
  defaults: {
    entrance: "drop", slideFrom: "left", count: 2, hop: 0.4, squash: 0.18, wobble: 6, speed: 1,
    hold: 1.6, exit: "pop", gap: 0.4,
    border: 4, borderColor: "#ffffff", fillHoles: true, edge: 0.3, sheen: 0.35, floor: 0.45,
    pad: 24,
    bg: "black", bgCustom: "#1a1420",
  },
  presets: [
    { name: "Oh! Signs logo", params: {} },
    { name: "Big bouncy", params: { count: 3, hop: 0.7, squash: 0.28, wobble: 9 } },
    { name: "Slide in", params: { entrance: "slide", count: 1, wobble: 10, exit: "reverse" } },
    { name: "Pop up", params: { entrance: "pop", count: 1, exit: "reverse", hold: 1.4 } },
    { name: "Gentle drop", params: { count: 1, hop: 0.25, squash: 0.1, wobble: 3, speed: 0.8, exit: "fade" } },
    { name: "Thick border", params: { border: 7, edge: 0.4, wobble: 4 } },
    { name: "Just land", params: { count: 0, squash: 0.22, hold: 2 } },
    { name: "Black border on white", params: { borderColor: "#111111", bg: "white", edge: 0.2, floor: 0.3 } },
  ],
  loopSeconds(p) { return loopLength(p); },
  fragment: FRAG,
  textures: {
    cacheKey: shapeKey,
    make(src, p): Record<string, DataTexture> {
      const s = makeShape(src, p);
      return { sd: { width: s.Dw, height: s.Dh, data: s.sd }, sh: { width: s.Dw, height: s.Dh, data: s.shadow } };
    },
  },
  snippetImages: {
    noun: "sticker shape images",
    names: () => [
      { key: "shape", suffix: "sticker-shape" },
      { key: "shadow", suffix: "sticker-shadow" },
    ],
    cacheKey: (p) => JSON.stringify([shapeKey(p), safeColor(str(p, "borderColor"))]),
    make(src, p): Record<string, RGBA> {
      const s = makeShape(src, p);
      const [r, g, b] = hexToRgb(safeColor(str(p, "borderColor"))).map((x) => Math.round(x * 255));
      const n = s.Dw * s.Dh;
      const shape = new Uint8ClampedArray(n * 4), shadow = new Uint8ClampedArray(n * 4);
      for (let k = 0; k < n; k++) {
        shape[k * 4] = r; shape[k * 4 + 1] = g; shape[k * 4 + 2] = b;
        shape[k * 4 + 3] = Math.round(s.cov[k] * 255);
        shadow[k * 4 + 3] = Math.round(s.shadow[k] * 255);
      }
      return { shape: { width: s.Dw, height: s.Dh, data: shape }, shadow: { width: s.Dw, height: s.Dh, data: shadow } };
    },
  },
  uniforms(p, ctx) {
    const W = ctx.width / ctx.scale, H = ctx.height / ctx.scale;
    // The canvas has the image's shape (height rounded to whole px); the snippet only knows
    // the canvas, so both lay the sticker out from the canvas's own aspect.
    const ar = H / W;
    const L = layout(p, W, H, ar);
    const sg = sheenGeo(p, L);
    const tl = timeline(p, L.geo, L.ehk, sg.E);
    const f = frameAt(p, L, tl, ctx.time);
    const [ww, wh] = workSize(ctx.imageWidth, ctx.imageHeight);
    const gr = grid(p, ww, wh);
    const k = ctx.scale;
    const b = border(p);
    return {
      u_A: new Float32Array(f.A),
      u_c: [f.c[0] * k, f.c[1] * k],
      u_rest: [L.cx * k, L.restY * k],
      u_bw: L.bw * k,
      u_ar: ar,
      u_pxl: 1 / (L.bw * k * Math.max(1e-3, Math.min(Math.abs(f.sx), Math.abs(f.sy)))),
      u_dom: [gr.hx, gr.hy],
      u_b: b,
      u_base: b > 0 ? 1 : 0,
      u_bcol: hexToRgb(safeColor(str(p, "borderColor"))),
      u_edge: unit01(p, "edge"),
      u_sdir: sg.dir,
      u_spos: f.spos,
      u_sw: sg.w,
      u_sa: unit01(p, "sheen"),
      u_fc: [f.floorCenter[0] * k, f.floorCenter[1] * k],
      u_fr: [L.rxk * L.bw * k * f.floorScale, L.ryk * L.bw * k * f.floorScale],
      u_fa: unit01(p, "floor") * f.floorOp,
      u_op: f.op,
      u_hide: f.hide,
      u_bg: hexToRgb(bgColor(p)),
    };
  },
  css(p, o) {
    const c = o.className;
    const W = Math.round(o.width), H = Math.round(o.height);
    const ar = H / W;
    const L = layout(p, W, H, ar);
    const sg = sheenGeo(p, L);
    const tl = timeline(p, L.geo, L.ehk, sg.E);
    const T = tl.T;
    const M = margin(p);
    const b = border(p);
    const { bw, cx, restY } = L;
    const pc = (v: number, of: number) => `${r3((v / of) * 100)}%`;
    const cq = (B: number) => `${r3((B * bw * 100) / W)}cqw`; // box widths -> container units
    const url = (s: string) => s.replace(/["\\\n]/g, "");
    const shapeUrl = url(o.images?.shape ?? ""), shadowUrl = url(o.images?.shadow ?? "");
    const imgUrl = url(o.imageUrl);
    const edge = unit01(p, "edge"), sheenA = unit01(p, "sheen"), floorA = unit01(p, "floor");

    // Boxes at rest, design px.
    const ix = cx - bw / 2, iy = restY - (ar * bw) / 2;
    const dx = cx - (0.5 + M) * bw, dy = restY - (ar / 2 + M) * bw, dw = (1 + 2 * M) * bw, dh = (ar + 2 * M) * bw;
    const box = (x: number, y: number, w: number, h: number) =>
      `left: ${pc(x, W)}; top: ${pc(y, H)}; width: ${pc(w, W)}; height: ${pc(h, H)};`;
    const frx = L.rxk * bw, fry = L.ryk * bw;

    const keyframes: string[] = [];
    const anims: Record<string, string[]> = {};
    const add = (sel: string, name: string, tr: Track, decl: (v: number[]) => string) => {
      if (isConstant(tr)) return decl(tr[0].v);
      const rows = tr.map((k) =>
        `  ${r4((k.t / T) * 100)}% { ${decl(k.v)}${k.e ? ` animation-timing-function: cubic-bezier(${k.e.map(r4).join(", ")});` : ""} }`);
      keyframes.push(`@keyframes ${c}-${name} {\n${rows.join("\n")}\n}`);
      (anims[sel] ??= []).push(`${c}-${name} ${r3(T)}s infinite linear`);
      return decl(tr[0].v);
    };
    const mxStatic = add("mx", "x", tl.tx, ([v]) => `translate: ${cq(v)} 0;`) + " " + add("mx", "fade", tl.op, ([v]) => `opacity: ${r3(v)};`);
    const myStatic = add("my", "y", tl.ty, ([v]) => `translate: 0 ${cq(v)};`);
    const sqStatic = add("sq", "squash", tl.sc, ([x, y]) => `scale: ${r4(x)} ${r4(y)};`);
    const rotStatic = add("rot", "rotate", tl.rot, ([v]) => `rotate: ${r3(v)}deg;`);
    const floorStatic = add("floor", "floor", tl.floor, ([k, v]) => `scale: ${r4(k)}; opacity: ${r3(v)};`);
    const sheenStatic = add("sheen", "sheen", tl.sheen, ([v]) => `translate: ${cq(v * sg.dir[0])} ${cq(v * sg.dir[1])};`);
    const anim = (sel: string) => (anims[sel] ? ` animation: ${anims[sel].join(", ")};` : "");

    const S = 2 * (sg.hd + sg.E + sg.w) + 0.1;
    const sheenStops = `rgba(255, 255, 255, 0) calc(50% - ${cq(sg.w)}), rgba(255, 255, 255, ${r3(sheenA)}) 50%, rgba(255, 255, 255, 0) calc(50% + ${cq(sg.w)})`;
    const floorStops = FLOOR_STOPS.map(([at, a]) => `rgba(0, 0, 0, ${r3(a * floorA)}) ${r3(at * 100)}%`).join(", ");
    const pivotB = `50% ${pc(L.Pb[1], H)}`, pivotC = `50% ${pc(L.Pc[1], H)}`;

    return `<style>
/* ${o.alt || "Image"}: Sticker hop, made with tools.ohsigns.shop/effects.
   The background is see-through: only the sticker and its shadows show. */
.${c} {
  --${c}-shape: url("${shapeUrl}");
  position: relative;
  width: min(100%, ${W}px);
  aspect-ratio: ${W} / ${H};
  container-type: inline-size;
  overflow: hidden;
}
.${c}__mx, .${c}__my, .${c}__sq, .${c}__rot { position: absolute; inset: 0; }
.${c} i { position: absolute; display: block; }
.${c}__mx { ${mxStatic}${anim("mx")} }
.${c}__my { ${myStatic}${anim("my")} }
.${c}__sq { transform-origin: ${pivotB}; ${sqStatic}${anim("sq")} }
.${c}__rot { transform-origin: ${pivotC}; ${rotStatic}${anim("rot")} }
.${c}__floor {
  ${box(cx - frx, L.groundY - fry, 2 * frx, 2 * fry)}
  background: radial-gradient(closest-side, ${floorStops});
  ${floorStatic}${anim("floor")}
}
.${c}__shadow, .${c}__base, .${c}__art {
  background-position: center;
  background-size: 100% 100%;
  background-repeat: no-repeat;
}
.${c}__shadow { ${box(dx, dy, dw, dh)} background-image: url("${shadowUrl}"); opacity: ${r3(edge)}; }
.${c}__base { ${box(dx, dy, dw, dh)} background-image: var(--${c}-shape); }
.${c}__art { ${box(ix, iy, bw, ar * bw)} background-image: url("${imgUrl}"); }
.${c}__sheen {
  ${box(dx, dy, dw, dh)}
  overflow: hidden;
  -webkit-mask-image: var(--${c}-shape);
  -webkit-mask-size: 100% 100%;
  -webkit-mask-repeat: no-repeat;
  mask-image: var(--${c}-shape);
  mask-size: 100% 100%;
  mask-repeat: no-repeat;
}
.${c}__sheen > i {
  left: 50%;
  top: 50%;
  width: ${cq(S)};
  height: ${cq(S)};
  margin: ${cq(-S / 2)} 0 0 ${cq(-S / 2)};
  background-image: linear-gradient(${SHEEN_ANGLE}deg, ${sheenStops});
  ${sheenStatic}${anim("sheen")}
}
${keyframes.join("\n")}
@media (prefers-reduced-motion: reduce) {
  .${c}__mx, .${c}__my, .${c}__sq, .${c}__rot, .${c}__floor { animation: none !important; translate: none; rotate: none; scale: none; opacity: 1; }
  .${c}__sheen { display: none; }
}
</style>
<div class="${c}" role="img" aria-label="${escapeAttr(o.alt)}">
  <div class="${c}__mx">
${floorA > 0 ? `    <i class="${c}__floor"></i>\n` : ""}    <div class="${c}__my"><div class="${c}__sq"><div class="${c}__rot">
${edge > 0 ? `      <i class="${c}__shadow"></i>\n` : ""}${b > 0 ? `      <i class="${c}__base"></i>\n` : ""}      <i class="${c}__art"></i>
${sheenA > 0 ? `      <i class="${c}__sheen"><i></i></i>\n` : ""}    </div></div></div>
  </div>
</div>`;
  },
};
