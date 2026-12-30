import { hexToRgb, num, str, type EffectDef, type Params } from "./types";
import { cubicBezier } from "./holo";

// Vinyl peel reveal.
//
// The image is a vinyl decal under a sheet of transfer tape. The tape peels back from
// a corner or an edge, folding flat back over itself the way an installer pulls it at
// a low angle, with a rounded curl at the fold and a soft shadow under the peeled part.
// Once it's off, the crisp decal holds, then the tape fades back on for the next loop.
//
// It's built from the same layers the CSS snippet uses, so the preview, the PNG /
// video / GIF exports and the snippet match. Positions are in "box widths" (shares of
// the image box's width), measured from the box center, y down. d = peel direction
// (from the starting corner toward the far side), s = d . point, f = where the fold is.
//   decal  = the image
//   stuck  = tape still on the decal: the tape rectangle where s >= f - r (r = curl),
//            with a shadow from the peeled part and, over s in [f - r, f], the curl's
//            shading (a gradient that moves with f)
//   flap   = the peeled part, folded back over: the tape where s < f - pi r, mirrored
//            across the line s = f - pi r / 2 (the curl uses up pi r of tape), so it lies
//            over s > f, with a highlight near the fold
//   shadow = the flap's shape, moved down-right and blurred, drawn only on the stuck tape
// The tape layers fade together at the end of the peel and fade back in at the end of
// the loop. Only the decal and the tape get color, so the background stays see-through.

type Vec = [number, number];

/** Peel ease: a slow lift at the corner, then a steady pull. */
const EASE: [number, number, number, number] = [0.3, 0, 0.4, 1];
/** Seconds the tape takes to fade back on at the end of the loop. */
const RESET = 0.35;
/** How far (box widths) past the far edge the fold travels, so the flap clears the tape. */
const LIFT = 0.08;
/** The tape fades out over the last share of the peel (capped at FADE_MAX seconds). */
const FADE_SHARE = 0.25;
const FADE_MAX = 0.3;
/** Light comes from the top left, so the shadow falls down and right. */
const SHADOW_DIR: Vec = [Math.SQRT1_2, Math.SQRT1_2];
/** Shadow offset, as a share of the curl size plus a little. */
const SHADOW_OFF = 0.012;
/** Sheen streak across clear and grid tape. */
const SHEEN_ANGLE = 115;
const SHEEN: [number, number][] = [[0.3, 0], [0.48, 0.2], [0.66, 0]];
/** Curl shading across s in [f - r, f], at u = (s - f) / r. Colors are [r, g, b, a] in 0..255 / 0..1. */
const ROLL: [number, [number, number, number, number]][] = [
  [-1, [0, 0, 0, 0.22]],
  [-0.6, [255, 255, 255, 0.42]],
  [-0.2, [255, 255, 255, 0.1]],
  [0, [0, 0, 0, 0.1]],
];
const ROLL_U = new Float32Array(ROLL.map(([u]) => u));
/** Highlight on the flap next to the fold. */
const FLAP_SHADE = 0.3;
const FLAP_SHADE_LEN = 1.5;

/** Tape looks: base color [r,g,b,a], grid line color, and whether it has the sheen. */
const TAPES: Record<string, { base: [number, number, number, number]; grid?: [number, number, number, number]; sheen: boolean }> = {
  clear: { base: [255, 255, 255, 0.14], sheen: true },
  grid: { base: [255, 255, 255, 0.1], grid: [70, 150, 220, 0.45], sheen: true },
  paper: { base: [234, 222, 193, 0.88], sheen: false },
};
const TAPE_IDS: Record<string, number> = { clear: 0, grid: 1, paper: 2 };

const DIRS: Record<string, Vec> = {
  tl: [Math.SQRT1_2, Math.SQRT1_2],
  tr: [-Math.SQRT1_2, Math.SQRT1_2],
  bl: [Math.SQRT1_2, -Math.SQRT1_2],
  br: [-Math.SQRT1_2, -Math.SQRT1_2],
  left: [1, 0],
  right: [-1, 0],
  top: [0, 1],
  bottom: [0, -1],
};

const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform vec2 u_res;
uniform float u_scale;
uniform vec2 u_imgRes;
uniform bool u_transparent;

uniform vec2 u_d;          // peel direction, y down
uniform vec2 u_half;       // tape half width / height, box widths
uniform float u_f;         // fold position along u_d, box widths
uniform float u_r;         // curl size, box widths
uniform float u_G;         // tape opacity (fades at the end of the peel and back on)
uniform float u_tape;      // 0 clear, 1 grid, 2 paper
uniform vec4 u_base;       // tape color, straight rgba
uniform vec4 u_gridCol;    // grid line color, straight rgba
uniform float u_grid;      // grid spacing, box widths
uniform float u_lw;        // grid line width, box widths
uniform vec2 u_sheenDir;   // sheen gradient direction
uniform float u_sheenLen;  // sheen gradient line length, box widths
uniform vec4 u_roll[${ROLL.length}];   // curl stops: rgb (straight 0..1), a
uniform vec4 u_rollU;      // curl stop positions (4 stops)
uniform vec2 u_off;        // shadow offset, box widths
uniform float u_sigma;     // shadow blur, box widths
uniform float u_shadow;    // shadow strength
uniform float u_pad;
uniform vec3 u_bg;
out vec4 outColor;

const float PI = 3.14159265358979;

vec4 over(vec4 top, vec4 under) { return top + under * (1.0 - top.a); }
vec4 pm(vec4 c) { return vec4(c.rgb * c.a, c.a); }

// Share of the pixel [x - w/2, x + w/2] that lies on repeating lines [k g, k g + lw].
float lineCov(float x, float g, float lw, float w) {
  float m = mod(x, g);
  float a = m - 0.5 * w, b = m + 0.5 * w;
  float ov = 0.0;
  for (int k = -1; k <= 1; k++) {
    float lo = float(k) * g;
    ov += max(0.0, min(b, lo + lw) - max(a, lo));
  }
  return clamp(ov / w, 0.0, 1.0);
}

// Tape at point P (box widths from the box center), premultiplied.
vec4 tapeTex(vec2 P, float px) {
  vec4 c = pm(u_base);
  if (u_tape > 0.5 && u_tape < 1.5) {
    vec2 l = P + u_half; // from the tape's top left
    c = over(pm(vec4(u_gridCol.rgb, u_gridCol.a * lineCov(l.y, u_grid, u_lw, px))), c);
    c = over(pm(vec4(u_gridCol.rgb, u_gridCol.a * lineCov(l.x, u_grid, u_lw, px))), c);
  }
  if (u_tape < 1.5) {
    float t = 0.5 + dot(P, u_sheenDir) / u_sheenLen;
    float a = t < ${SHEEN[0][0]} || t > ${SHEEN[2][0]} ? 0.0
      : t < ${SHEEN[1][0]} ? ${SHEEN[1][1]} * (t - ${SHEEN[0][0]}) / ${(SHEEN[1][0] - SHEEN[0][0]).toFixed(4)}
      : ${SHEEN[1][1]} * (${SHEEN[2][0]} - t) / ${(SHEEN[2][0] - SHEEN[1][0]).toFixed(4)};
    c = over(vec4(a), c);
  }
  return c;
}

// Coverage of the tape rectangle, with a 1px soft edge.
float inRect(vec2 P, float px) {
  vec2 e = (u_half - abs(P)) / px + 0.5;
  return clamp(e.x, 0.0, 1.0) * clamp(e.y, 0.0, 1.0);
}

// Curl shading at u = (s - f) / r, premultiplied (CSS gradients mix premultiplied).
vec4 roll(float u) {
  if (u < u_rollU[0] || u >= u_rollU[${ROLL.length - 1}]) return vec4(0.0);
  vec4 c = pm(u_roll[0]);
  for (int i = 1; i < ${ROLL.length}; i++) {
    if (u >= u_rollU[i - 1] && u <= u_rollU[i]) {
      float k = (u - u_rollU[i - 1]) / max(u_rollU[i] - u_rollU[i - 1], 1e-5);
      c = mix(pm(u_roll[i - 1]), pm(u_roll[i]), k);
    }
  }
  return c;
}

// Normal CDF (CSS blur is a gaussian with standard deviation = its radius).
float Phi(float x) {
  float z = abs(x) / 1.41421356;
  float t = 1.0 / (1.0 + 0.3275911 * z);
  float y = 1.0 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-z * z);
  return x >= 0.0 ? 0.5 + 0.5 * y : 0.5 - 0.5 * y;
}

void main() {
  vec2 px2 = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  float pad = u_pad * u_scale;
  vec2 avail = max(u_res - 2.0 * pad, vec2(1.0));
  float sc = min(avail.x / u_imgRes.x, avail.y / u_imgRes.y);
  vec2 size = u_imgRes * sc;
  vec2 origin = (u_res - size) * 0.5;
  vec2 q = px2 - (origin + size * 0.5);
  float px = 1.0 / size.x;   // one output pixel, in box widths
  vec2 P = q * px;

  // Decal, with a ~1px soft edge. (Sampled outside any branch so mipmaps work.)
  vec2 e = size * 0.5 - abs(q);
  float edge = clamp(min(e.x, e.y) + 0.5, 0.0, 1.0);
  vec4 decal = texture(u_img, clamp(q / size + 0.5, 0.0, 1.0)) * edge;

  vec4 o = decal;
  if (u_G > 0.0) {
    float s = dot(P, u_d);
    float c = u_f - 0.5 * PI * u_r;          // the flap mirrors across s = c
    float fEdge = u_f - PI * u_r;            // tape before this has gone into the flap

    // Shadow: the flap's shape, moved and blurred (edges treated one at a time).
    vec2 Ps = P - u_off;
    vec2 Qs = Ps - 2.0 * (dot(Ps, u_d) - c) * u_d;
    float sg = max(u_sigma, 0.5 * px);
    float sh = u_shadow
      * Phi((u_half.x - Qs.x) / sg) * Phi((u_half.x + Qs.x) / sg)
      * Phi((u_half.y - Qs.y) / sg) * Phi((u_half.y + Qs.y) / sg)
      * Phi((fEdge - dot(Qs, u_d)) / sg);

    // Tape still on: texture, shadow, curl.
    vec4 L = tapeTex(P, px);
    L = over(vec4(0.0, 0.0, 0.0, sh), L);
    L = over(roll((s - u_f) / u_r), L);
    L *= inRect(P, px) * clamp((s - (u_f - u_r)) / px + 0.5, 0.0, 1.0);

    // Flap: the peeled tape, folded back over.
    vec2 Q = P - 2.0 * (s - c) * u_d;
    float sq = dot(Q, u_d);
    vec4 F = tapeTex(Q, px);
    float hl = FLAP_SHADE_PLACEHOLDER;
    F = over(vec4(hl), F);
    F *= inRect(Q, px) * clamp((fEdge - sq) / px + 0.5, 0.0, 1.0);

    o = over(over(F, L) * u_G, decal);
  }
  if (u_transparent) outColor = o.a > 0.0 ? vec4(o.rgb / o.a, o.a) : vec4(0.0);
  else outColor = vec4(u_bg * (1.0 - o.a) + o.rgb, 1.0);
}
`.replace(
  "FLAP_SHADE_PLACEHOLDER",
  `${FLAP_SHADE.toFixed(3)} * max(0.0, 1.0 - (fEdge - sq) / (${FLAP_SHADE_LEN.toFixed(3)} * u_r))`,
);

// ---------- timing and layout ----------

function peelTime(p: Params) { return Math.max(0.2, num(p, "peel")); }
function holdStart(p: Params) { return Math.max(0, num(p, "holdStart")); }
function holdEnd(p: Params) { return Math.max(0, num(p, "holdEnd")); }
function loopLength(p: Params) { return holdStart(p) + peelTime(p) + holdEnd(p) + RESET; }
function fadeTime(p: Params) { return Math.min(FADE_MAX, FADE_SHARE * peelTime(p)); }

export function dirOf(p: Params): Vec {
  return DIRS[str(p, "corner")] ?? DIRS.tl;
}
function tapeKey(p: Params) { const t = str(p, "tape"); return t in TAPES ? t : "clear"; }

export type Layout = {
  d: Vec;
  /** Tape half width / height, box widths. */
  hx: number;
  hy: number;
  /** Curl size, box widths. */
  r: number;
  fStart: number;
  fEnd: number;
};

/** bw, bh = the image box in design px. */
export function layout(p: Params, bw: number, bh: number): Layout {
  const d = dirOf(p);
  const m = Math.max(0, num(p, "margin")) / Math.max(1, bw);
  const hx = 0.5 + m, hy = bh / Math.max(1, bw) / 2 + m;
  const r = Math.max(0.005, num(p, "curl") / 100);
  const ext = Math.abs(d[0]) * hx + Math.abs(d[1]) * hy;
  return { d, hx, hy, r, fStart: -ext, fEnd: ext + r + LIFT };
}

/** Fold position (box widths) and tape opacity at time t. */
export function stateAt(p: Params, L: Layout, t: number): { f: number; G: number } {
  const T = loopLength(p);
  const tt = ((t % T) + T) % T;
  const a = holdStart(p), b = a + peelTime(p), c = b + holdEnd(p), fade = fadeTime(p);
  if (tt < a) return { f: L.fStart, G: 1 };
  if (tt < b) {
    const k = cubicBezier(EASE, (tt - a) / peelTime(p));
    return { f: L.fStart + (L.fEnd - L.fStart) * k, G: tt < b - fade ? 1 : Math.max(0, (b - tt) / fade) };
  }
  if (tt < c) return { f: L.fEnd, G: 0 };
  return { f: L.fStart, G: (tt - c) / RESET };
}

/** The image box in design px, fitted inside the margin like the preview does. */
function box(p: Params, W: number, H: number, imgW: number, imgH: number) {
  const pad = Math.max(0, num(p, "pad"));
  const sc = Math.min(Math.max(1, W - 2 * pad) / imgW, Math.max(1, H - 2 * pad) / imgH);
  const bw = imgW * sc, bh = imgH * sc;
  return { bw, bh, bx: (W - bw) / 2, by: (H - bh) / 2 };
}

function sheenGeo(L: Layout) {
  const a = (SHEEN_ANGLE * Math.PI) / 180;
  const dir: Vec = [Math.sin(a), -Math.cos(a)];
  return { dir, len: Math.abs(2 * L.hx * dir[0]) + Math.abs(2 * L.hy * dir[1]) };
}

// ---------- helpers ----------

function r3(n: number) { return Math.round(n * 1000) / 1000; }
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
function rgba([r, g, b, a]: [number, number, number, number]) {
  return a <= 0 ? "rgba(0, 0, 0, 0)" : `rgba(${r}, ${g}, ${b}, ${r3(a)})`;
}
function straight([r, g, b, a]: [number, number, number, number]): [number, number, number, number] {
  return [r / 255, g / 255, b / 255, a];
}

export const vinyl: EffectDef = {
  id: "vinyl",
  name: "Vinyl peel reveal",
  blurb: "Your image is a vinyl decal under transfer tape: the tape peels back from a corner with a curl and a soft shadow, revealing the crisp decal.",
  controls: [
    { kind: "section", label: "Peel" },
    {
      kind: "select", key: "corner", label: "Peel from", options: [
        { value: "tl", label: "Top left corner" },
        { value: "tr", label: "Top right corner" },
        { value: "bl", label: "Bottom left corner" },
        { value: "br", label: "Bottom right corner" },
        { value: "left", label: "Left edge" },
        { value: "right", label: "Right edge" },
        { value: "top", label: "Top edge" },
        { value: "bottom", label: "Bottom edge" },
      ],
    },
    { kind: "slider", key: "peel", label: "Peel time (lower is faster)", min: 0.4, max: 5, step: 0.1, unit: "s" },
    { kind: "slider", key: "holdStart", label: "Hold with the tape on", min: 0, max: 3, step: 0.1, unit: "s" },
    { kind: "slider", key: "holdEnd", label: "Hold on the bare decal", min: 0, max: 5, step: 0.1, unit: "s" },
    { kind: "section", label: "Tape" },
    {
      kind: "select", key: "tape", label: "Transfer tape", options: [
        { value: "clear", label: "Clear tape" },
        { value: "grid", label: "Clear tape with a grid" },
        { value: "paper", label: "Paper (masking) tape" },
      ],
    },
    { kind: "slider", key: "grid", label: "Grid size (share of image width)", min: 2, max: 20, step: 0.5, unit: "%", showIf: "tape=grid" },
    { kind: "slider", key: "margin", label: "Tape past the decal", min: 0, max: 60, step: 1, unit: "px" },
    { kind: "slider", key: "curl", label: "Curl size (share of image width)", min: 1, max: 15, step: 0.5, unit: "%" },
    { kind: "slider", key: "shadow", label: "Shadow under the peel", min: 0, max: 1, step: 0.01 },
    { kind: "slider", key: "soft", label: "Shadow softness (share of image width)", min: 0, max: 6, step: 0.1, unit: "%" },
    { kind: "section", label: "Layout" },
    { kind: "slider", key: "pad", label: "Margin around the tape", min: 0, max: 160, step: 1, unit: "px" },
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
    corner: "tl", peel: 1.6, holdStart: 0.6, holdEnd: 1.4,
    tape: "clear", grid: 6, margin: 14, curl: 5, shadow: 0.35, soft: 2,
    pad: 40,
    bg: "black", bgCustom: "#1a1420",
  },
  presets: [
    { name: "Oh! Signs logo", params: {} },
    { name: "Grid transfer tape", params: { tape: "grid" } },
    { name: "Masking paper tape", params: { tape: "paper", curl: 6, shadow: 0.45 } },
    { name: "Left to right", params: { corner: "left", peel: 1.8 } },
    { name: "Quick peel", params: { peel: 0.8, holdStart: 0.3, holdEnd: 0.9 } },
    { name: "Slow reveal", params: { peel: 3, curl: 7, holdEnd: 2 } },
    { name: "Big curl", params: { curl: 9, shadow: 0.55, soft: 3, pad: 56 } },
  ],
  loopSeconds(p) { return loopLength(p); },
  fragment: FRAG,
  uniforms(p, ctx) {
    const W = ctx.width / ctx.scale, H = ctx.height / ctx.scale;
    const { bw, bh } = box(p, W, H, ctx.imageWidth, ctx.imageHeight);
    const L = layout(p, bw, bh);
    const st = stateAt(p, L, ctx.time);
    const tape = TAPES[tapeKey(p)];
    const sheen = sheenGeo(L);
    const roll = new Float32Array(ROLL.length * 4);
    ROLL.forEach(([, c], i) => roll.set(straight(c), i * 4));
    const soft = Math.max(0, num(p, "soft")) / 100;
    const off = SHADOW_OFF + 0.25 * L.r;
    return {
      u_d: L.d,
      u_half: [L.hx, L.hy],
      u_f: st.f,
      u_r: L.r,
      u_G: st.G,
      u_tape: TAPE_IDS[tapeKey(p)],
      u_base: new Float32Array(straight(tape.base)),
      u_gridCol: new Float32Array(straight(tape.grid ?? [0, 0, 0, 0])),
      u_grid: Math.max(0.01, num(p, "grid") / 100),
      u_lw: 1 / Math.max(1, bw),
      u_sheenDir: sheen.dir,
      u_sheenLen: sheen.len,
      u_roll: roll,
      u_rollU: ROLL_U,
      u_off: [SHADOW_DIR[0] * off, SHADOW_DIR[1] * off],
      u_sigma: soft,
      u_shadow: Math.max(0, Math.min(1, num(p, "shadow"))),
      u_pad: num(p, "pad"),
      u_bg: hexToRgb(bgColor(p)),
    };
  },
  css(p, o) {
    const c = o.className;
    const W = Math.round(o.width), H = Math.round(o.height);
    const pad = Math.max(0, Math.min(num(p, "pad"), W / 2 - 1, H / 2 - 1));
    const fit = Math.min((W - 2 * pad) / W, (H - 2 * pad) / H);
    const bw = W * fit, bh = H * fit;
    const bx = (W - bw) / 2, by = (H - bh) / 2;
    const L = layout(p, bw, bh);
    const m = (L.hx - 0.5) * bw;
    const T = loopLength(p);
    const [dx, dy] = L.d;
    const n: Vec = [-dy, dx];
    const tape = TAPES[tapeKey(p)];
    const cq = (boxWidths: number) => `${r3((boxWidths * bw * 100) / W)}cqw`; // box widths -> container units
    const pc = (v: number, of: number) => `${r3((v / of) * 100)}%`;
    const url = o.imageUrl.replace(/["\\\n]/g, "");
    const pt = (x: number, y: number) => `${cq(x + L.hx)} ${cq(y + L.hy)}`; // centered box widths -> tape-local point
    const Dh = Math.hypot(L.hx, L.hy);
    const BIG = 4 * Dh + 1;

    // Half-planes as big quads (their corners move in step with f, so keyframes interpolate exactly).
    const atLeast = (a: number) => {
      const A: Vec = [a * dx + BIG * n[0], a * dy + BIG * n[1]];
      const B: Vec = [(a + BIG) * dx + BIG * n[0], (a + BIG) * dy + BIG * n[1]];
      const C: Vec = [(a + BIG) * dx - BIG * n[0], (a + BIG) * dy - BIG * n[1]];
      const D: Vec = [a * dx - BIG * n[0], a * dy - BIG * n[1]];
      return `polygon(${[A, B, C, D].map((v) => pt(v[0], v[1])).join(", ")})`;
    };
    const below = (b: number) => {
      const A: Vec = [b * dx + BIG * n[0], b * dy + BIG * n[1]];
      const B: Vec = [(b - BIG) * dx + BIG * n[0], (b - BIG) * dy + BIG * n[1]];
      const C: Vec = [(b - BIG) * dx - BIG * n[0], (b - BIG) * dy - BIG * n[1]];
      const D: Vec = [b * dx - BIG * n[0], b * dy - BIG * n[1]];
      return `polygon(${[A, B, C, D].map((v) => pt(v[0], v[1])).join(", ")})`;
    };
    const move = (k: number, extra: Vec = [0, 0]) => `${cq(k * dx + extra[0])} ${cq(k * dy + extra[1])}`;
    const PI = Math.PI;
    const off = SHADOW_OFF + 0.25 * L.r;
    const offV: Vec = [SHADOW_DIR[0] * off, SHADOW_DIR[1] * off];

    // Keyframe times: hold, peel (eased), hold on the decal, jump back while the tape is hidden.
    const a = holdStart(p) / T, b = (holdStart(p) + peelTime(p)) / T, e = (holdStart(p) + peelTime(p) + holdEnd(p)) / T;
    const ease = `cubic-bezier(${EASE.join(", ")})`;
    const frames = (name: string, prop: string, val: (f: number) => string) => {
      const stops: { at: number; v: string; tf?: string }[] = [
        { at: 0, v: val(L.fStart) },
        { at: a, v: val(L.fStart), tf: ease },
        { at: b, v: val(L.fEnd) },
        { at: e, v: val(L.fEnd), tf: "step-start" },
        { at: 1, v: val(L.fStart) },
      ];
      const merged: typeof stops = [];
      for (const s of stops) {
        const last = merged[merged.length - 1];
        if (last && Math.abs(last.at - s.at) < 1e-6) { last.tf = s.tf ?? last.tf; continue; }
        merged.push({ ...s });
      }
      const body = merged.map((s) => `  ${r3(s.at * 100)}% { ${prop}: ${s.v};${s.tf ? ` animation-timing-function: ${s.tf};` : ""} }`).join("\n");
      return `@keyframes ${c}-${name} {\n${body}\n}`;
    };
    const fadeA = (holdStart(p) + peelTime(p) - fadeTime(p)) / T;
    const opacityFrames = `@keyframes ${c}-tape {\n  0%, ${r3(fadeA * 100)}% { opacity: 1; }\n  ${r3(b * 100)}%, ${r3(e * 100)}% { opacity: 0; }\n  100% { opacity: 1; }\n}`;
    const anim = (name: string) => `animation: ${c}-${name} ${r3(T)}s infinite linear;`;

    // Tape texture.
    const layers: string[] = [];
    if (tape.sheen) {
      const sh = SHEEN.map(([at, al]) => `${rgba([255, 255, 255, al])} ${r3(at * 100)}%`).join(", ");
      layers.push(`linear-gradient(${SHEEN_ANGLE}deg, ${sh})`);
    }
    if (tape.grid) {
      const g = cq(Math.max(0.01, num(p, "grid") / 100)), lw = cq(1 / Math.max(1, bw)), col = rgba(tape.grid);
      layers.push(`repeating-linear-gradient(90deg, ${col} 0, ${col} ${lw}, rgba(0, 0, 0, 0) ${lw}, rgba(0, 0, 0, 0) ${g})`);
      layers.push(`repeating-linear-gradient(180deg, ${col} 0, ${col} ${lw}, rgba(0, 0, 0, 0) ${lw}, rgba(0, 0, 0, 0) ${g})`);
    }
    layers.push(`linear-gradient(${rgba(tape.base)}, ${rgba(tape.base)})`);

    // Gradients that ride along the fold, on squares big enough to cover the tape anywhere.
    const S = 2 * (2 * Dh + L.r + 0.2);
    const theta = r3((Math.atan2(dx, -dy) * 180) / PI);
    const R = (u: number) => (u === 0 ? "50%" : `calc(50% - ${cq(-u * L.r)})`);
    const rollStops = [
      `rgba(0, 0, 0, 0) ${R(ROLL[0][0])}`,
      ...ROLL.map(([u, col]) => `${rgba(col)} ${R(u)}`),
      `rgba(0, 0, 0, 0) 50%`,
    ].join(", ");
    const shadeStops = `rgba(255, 255, 255, 0) calc(50% - ${cq(FLAP_SHADE_LEN * L.r)}), ${rgba([255, 255, 255, FLAP_SHADE])} 50%, rgba(255, 255, 255, 0) 50%`;
    const lin: [number, number, number, number] = [1 - 2 * dx * dx, -2 * dx * dy, -2 * dx * dy, 1 - 2 * dy * dy];
    const mirror = `matrix(${lin.map(r3).join(", ")}, 0, 0)`;
    const soft = Math.max(0, num(p, "soft")) / 100;
    const shadow = r3(Math.max(0, Math.min(1, num(p, "shadow"))));

    const kf = [
      frames("stuck", "clip-path", (f) => atLeast(f - L.r)),
      frames("roll", "translate", (f) => move(f)),
      frames("flap", "translate", (f) => move(2 * (f - (PI * L.r) / 2))),
      frames("shadow", "translate", (f) => move(2 * (f - (PI * L.r) / 2), offV)),
      frames("peeled", "clip-path", (f) => below(f - PI * L.r)),
      frames("shade", "translate", (f) => move(f - PI * L.r)),
      opacityFrames,
    ];

    return `<style>
/* ${o.alt || "Image"}: Vinyl peel reveal, made with tools.ohsigns.shop/effects.
   The background is see-through: only the decal and the transfer tape show. */
.${c} {
  position: relative;
  width: min(100%, ${W}px);
  aspect-ratio: ${W} / ${H};
  container-type: inline-size;
  overflow: hidden;
}
.${c}__decal {
  position: absolute;
  left: ${pc(bx, W)};
  top: ${pc(by, H)};
  width: ${pc(bw, W)};
  height: ${pc(bh, H)};
  background-image: url("${url}");
  background-position: center;
  background-size: 100% 100%;
  background-repeat: no-repeat;
}
.${c}__tapes {
  position: absolute;
  inset: 0;
  ${anim("tape")}
}
.${c}__stuck, .${c}__flap {
  position: absolute;
  left: ${pc(bx - m, W)};
  top: ${pc(by - m, H)};
  width: ${pc(bw + 2 * m, W)};
  height: ${pc(bh + 2 * m, H)};
  overflow: hidden;
  background-image: ${layers.join(",\n    ")};
}
.${c}__stuck { clip-path: ${atLeast(L.fStart - L.r)}; ${anim("stuck")} }
.${c}__flap, .${c}__shadow > i {
  transform: ${mirror};
  clip-path: ${below(L.fStart - PI * L.r)};
  ${anim("peeled")}
}
.${c}__flap { translate: ${move(2 * (L.fStart - (PI * L.r) / 2))}; animation: ${c}-peeled ${r3(T)}s infinite linear, ${c}-flap ${r3(T)}s infinite linear; }
.${c}__shadow, .${c}__shadow > i {
  position: absolute;
  inset: 0;
}
.${c}__shadow {${soft > 0 ? ` filter: blur(${cq(soft)});` : ""} opacity: ${shadow}; }
.${c}__shadow > i {
  background: #000;
  translate: ${move(2 * (L.fStart - (PI * L.r) / 2), offV)};
  animation: ${c}-peeled ${r3(T)}s infinite linear, ${c}-shadow ${r3(T)}s infinite linear;
}
.${c}__roll, .${c}__shade {
  position: absolute;
  left: 50%;
  top: 50%;
  width: ${cq(S)};
  height: ${cq(S)};
  margin: ${cq(-S / 2)} 0 0 ${cq(-S / 2)};
}
.${c}__roll {
  background-image: linear-gradient(${theta}deg, ${rollStops});
  translate: ${move(L.fStart)};
  ${anim("roll")}
}
.${c}__shade {
  background-image: linear-gradient(${theta}deg, ${shadeStops});
  translate: ${move(L.fStart - PI * L.r)};
  ${anim("shade")}
}
${kf.join("\n")}
@media (prefers-reduced-motion: reduce) {
  .${c}__tapes { display: none; }
}
</style>
<div class="${c}" role="img" aria-label="${escapeAttr(o.alt)}">
  <i class="${c}__decal"></i>
  <div class="${c}__tapes">
    <div class="${c}__stuck"><i class="${c}__shadow"><i></i></i><i class="${c}__roll"></i></div>
    <div class="${c}__flap"><i class="${c}__shade"></i></div>
  </div>
</div>`;
  },
};

