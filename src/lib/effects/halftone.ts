import { hexToRgb, bool, num, str, type DataTexture, type EffectDef, type Params, type RGBA } from "./types";

// Halftone pulse.
//
// The image is rebuilt as a halftone screen: a grid of dots, turned to the screen
// angle, one dot per cell. Each dot's size comes from how much ink its cell holds
// (the art's coverage, or how dark or light it is), and its color is the cell's
// average color, or one ink. A wave then runs across the grid and every dot grows
// and shrinks as it passes:
//
//   u     = fract(t / T - p)               p = the cell's place in the wave, 0..1
//   f     = (0.5 + 0.5 cos 2πu) ^ sharp    1 at the crest
//   scale = 1 - strength * (1 - f)
//   r     = rFull(amount) * scale          in "D units" (see below)
//   alpha = clamp((r - D) * K, 0, 1)       D = this pixel's distance from the dot's centre
//
// D is measured in the dot shape's own metric (round, square, diamond or line) and
// scaled so the farthest point of a cell is 1. K is one pixel in D units, so edges
// get one pixel of anti-aliasing. Dots stay inside their own cell: at 100% size
// round dots touch, squares fill the cell.
//
// Everything about the grid is measured in image widths, so the halftone looks the
// same at any export size. The per-cell numbers (amount and color) are worked out on
// the CPU once per image and settings, and both the shader (as data textures) and the
// snippet (baked into images) read the same numbers, so they match.
//
// The CSS snippet is an inline SVG with no scripts. Its "halftone map" image holds,
// per pixel: R = D, G = rFull, B = p. SVG filters then do the sums above: a
// feComponentTransfer turns p into (1 - p + t/T) / 2 with its intercept animated by
// <animate>, a table turns that into the wave's scale, arithmetic compositing
// multiplies it into rFull, and a color matrix gives alpha = K*(r - D). That alpha
// masks the cells' colors (a second image) or one ink.

/** Pixels per cell in the snippet's map image (when it fits under MAX_BAKE). */
const BAKE_PX_PER_CELL = 12;
const MAX_BAKE = 1800;
/** Entries in the snippet's wave table (two wave periods). */
const TABLE = 257;
const TAU = Math.PI * 2;

const SHAPES = ["circle", "square", "diamond", "line"] as const;
type Shape = (typeof SHAPES)[number];
/** Farthest point of a cell from its centre, in cells, in each shape's metric. */
const DMAX: Record<Shape, number> = { circle: Math.SQRT1_2, square: 0.5, diamond: 1, line: 0.5 };

const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform sampler2D u_amt;   // per cell: ink amount 0..1
uniform sampler2D u_cr;    // per cell: average color
uniform sampler2D u_cg;
uniform sampler2D u_cb;
uniform vec2 u_res;
uniform float u_scale;
uniform vec2 u_imgRes;
uniform bool u_transparent;

uniform float u_N;         // cells across the image width
uniform vec2 u_rot;        // cos, sin of the screen angle
uniform float u_size;      // biggest dot, share of a cell
uniform float u_shape;     // 0 round, 1 square, 2 diamond, 3 line
uniform float u_dmax;
uniform float u_dir;       // 0 line, 1 from the centre, 2 from a point, 3 all together
uniform vec2 u_wdir;       // wave direction (line)
uniform vec2 u_pt;         // wave origin (point), image widths
uniform float u_len;       // wave length, image widths
uniform float u_rev;       // 1 or -1
uniform float u_phase;     // t / T
uniform float u_str;
uniform float u_sharp;
uniform bool u_ink;
uniform vec3 u_inkCol;
uniform float u_pad;
uniform vec3 u_bg;
uniform bool u_live;       // in a stack: read each cell from the layer below, every frame
uniform float u_tone;      // 0 shape coverage, 1 dark parts, 2 light parts
out vec4 outColor;

// In a stack the picture under the halftone can move and change color, so each cell's
// ink amount and color are read from it every frame: 4 x 4 samples spread over the cell
// (the same sums makeCells does on the CPU). u_img is premultiplied.
void liveCell(vec2 c, vec2 ctr, vec2 size, out float amt, out vec3 col) {
  float sa = 0.0, st = 0.0;
  vec3 sc = vec3(0.0);
  float spacing = u_imgRes.x / u_N / 4.0; // texels between samples
  float lod = max(0.0, log2(max(spacing, 1.0)));
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      vec2 L = c + (vec2(float(i), float(j)) + 0.5) / 4.0 - 0.5;
      vec2 d = vec2(u_rot.x * L.x - u_rot.y * L.y, u_rot.y * L.x + u_rot.x * L.y) / u_N;
      vec2 uv = (d + ctr) * size.x / size;
      vec4 s = textureLod(u_img, clamp(uv, 0.0, 1.0), lod);
      if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) s = vec4(0.0);
      float lumA = dot(s.rgb, vec3(0.2126, 0.7152, 0.0722)); // luminance x alpha
      sa += s.a;
      st += u_tone < 0.5 ? s.a : u_tone < 1.5 ? s.a - lumA : lumA;
      sc += s.rgb;
    }
  }
  amt = st / 16.0;
  col = sa > 0.0 ? sc / sa : vec3(0.0);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  float pad = u_pad * u_scale;
  vec2 avail = max(u_res - 2.0 * pad, vec2(1.0));
  float sc = min(avail.x / u_imgRes.x, avail.y / u_imgRes.y);
  vec2 size = u_imgRes * sc;
  vec2 origin = (u_res - size) * 0.5;

  // Position in image widths, from the image's centre, then in cells along the screen.
  float asp = u_imgRes.y / u_imgRes.x;
  vec2 ctr = vec2(0.5, 0.5 * asp);
  vec2 d = (px - origin) / size.x - ctr;
  vec2 L = vec2(u_rot.x * d.x + u_rot.y * d.y, -u_rot.y * d.x + u_rot.x * d.y) * u_N;
  vec2 c = floor(L + 0.5);
  vec2 l = L - c;

  ivec2 ts = textureSize(u_amt, 0);
  vec2 ti = c + (vec2(ts) - 1.0) * 0.5;
  vec2 uv = (ti + 0.5) / vec2(ts);
  bool inGrid = ti.x >= 0.0 && ti.y >= 0.0 && ti.x < float(ts.x) && ti.y < float(ts.y);
  float amt = texture(u_amt, uv).r;
  vec3 col = vec3(texture(u_cr, uv).r, texture(u_cg, uv).r, texture(u_cb, uv).r);
  if (!inGrid) amt = 0.0;
  if (u_live) liveCell(c, ctr, size, amt, col);
  amt = clamp(amt, 0.0, 1.0);

  float D, rFull;
  if (u_shape < 0.5)      { D = length(l) / u_dmax;               rFull = u_size * 0.5 / u_dmax * sqrt(amt); }
  else if (u_shape < 1.5) { D = max(abs(l.x), abs(l.y)) / u_dmax; rFull = u_size * 0.5 / u_dmax * sqrt(amt); }
  else if (u_shape < 2.5) { D = (abs(l.x) + abs(l.y)) / u_dmax;   rFull = u_size * 0.5 / u_dmax * sqrt(amt); }
  else                    { D = abs(l.y) / u_dmax;                 rFull = u_size * 0.5 / u_dmax * amt; }

  // The cell's place in the wave, from its centre.
  vec2 cl = c / u_N;
  vec2 cd = vec2(u_rot.x * cl.x - u_rot.y * cl.y, u_rot.y * cl.x + u_rot.x * cl.y);
  float dist = 0.0;
  if (u_dir < 0.5) dist = dot(cd, u_wdir);
  else if (u_dir < 1.5) dist = length(cd);
  else if (u_dir < 2.5) dist = length(cd + ctr - u_pt);
  float p = fract(dist * u_rev / u_len);
  float u = fract(u_phase - p);
  float f = pow(max(0.5 + 0.5 * cos(6.2831853 * u), 0.0), u_sharp);
  float r = rFull * (1.0 - u_str * (1.0 - f));

  float K = u_dmax * size.x / u_N; // one pixel in D units
  float a = clamp((r - D) * K, 0.0, 1.0);
  vec3 ink = u_ink ? u_inkCol : col;

  if (u_transparent) outColor = vec4(ink, a);
  else outColor = vec4(mix(u_bg, ink, a), 1.0);
}
`;

// ---------- settings ----------

function cells(p: Params) { return Math.round(Math.max(4, Math.min(400, num(p, "count")))); }
function shapeOf(p: Params): Shape {
  const s = str(p, "shape") as Shape;
  return SHAPES.includes(s) ? s : "circle";
}
function shapeIndex(s: Shape) { return SHAPES.indexOf(s); }
function dotSize(p: Params) { return Math.max(0.05, Math.min(1, num(p, "size") / 100)); }
function dirMode(p: Params): 0 | 1 | 2 | 3 {
  const d = str(p, "wave");
  return d === "radial" ? 1 : d === "point" ? 2 : d === "breathe" ? 3 : 0;
}
function waveLen(p: Params) { return Math.max(0.02, num(p, "waveLen") / 100); }
function period(p: Params) { return Math.max(0.2, num(p, "period")); }
function sharpness(p: Params) { return str(p, "waveShape") === "sharp" ? 6 : 1; }
function strength(p: Params) { return Math.max(0, Math.min(1, num(p, "strength"))); }
function inkMode(p: Params) { return str(p, "color") === "ink"; }
function rot(p: Params): [number, number] {
  const a = (num(p, "angle") * Math.PI) / 180;
  return [Math.cos(a), Math.sin(a)];
}
function waveDir(p: Params): [number, number] {
  const a = (num(p, "waveAngle") * Math.PI) / 180;
  return [Math.cos(a), Math.sin(a)];
}

/** The wave's value (dot scale) at wave position u in [0, 1): 1 at the crest. */
function waveScale(u: number, sharp: number, s: number) {
  const f = Math.pow(0.5 + 0.5 * Math.cos(TAU * u), sharp);
  return 1 - s * (1 - f);
}

// ---------- per-cell numbers ----------

/**
 * The grid covers every cell that can reach the image, plus two spare cells round the
 * edge. Cells are indexed from the centre cell (0, 0), which sits on the image's centre;
 * the grid is (2Mx + 1) × (2My + 1) so the shader can find M from the texture's size.
 */
function gridHalf(N: number, c: number, s: number, asp: number) {
  const hx = 0.5, hy = 0.5 * asp;
  let mx = 0, my = 0;
  for (const [x, y] of [[hx, hy], [hx, -hy], [-hx, hy], [-hx, -hy]]) {
    mx = Math.max(mx, Math.abs(c * x + s * y) * N);
    my = Math.max(my, Math.abs(-s * x + c * y) * N);
  }
  return { mx: Math.ceil(mx) + 2, my: Math.ceil(my) + 2 };
}

type Cells = { gw: number; gh: number; mx: number; my: number; amt: Float32Array; r: Float32Array; g: Float32Array; b: Float32Array };

function cellKey(p: Params) {
  return `${cells(p)}|${r3(num(p, "angle"))}|${str(p, "tone")}`;
}

/** Average ink amount and color per cell, from the image's pixels. */
function makeCells(src: RGBA, p: Params): Cells {
  const N = cells(p);
  const [c, s] = rot(p);
  const W = src.width, H = src.height, asp = H / W;
  const { mx, my } = gridHalf(N, c, s, asp);
  const gw = 2 * mx + 1, gh = 2 * my + 1, n = gw * gh;
  const sa = new Float32Array(n), st = new Float32Array(n);
  const sr = new Float32Array(n), sg = new Float32Array(n), sb = new Float32Array(n);
  const tone = str(p, "tone");
  const cx = 0.5, cy = 0.5 * asp;
  // Sub-sample big images so this stays quick; each sample stands for step² pixels.
  const cellPx = W / N;
  const step = Math.max(1, Math.floor(cellPx / 6));
  const data = src.data;
  for (let y = 0; y < H; y += step) {
    const dy = (y + step / 2) / W - cy;
    for (let x = 0; x < W; x += step) {
      const i = (y * W + x) * 4;
      const a = data[i + 3] / 255;
      if (a <= 0) continue;
      const dx = (x + step / 2) / W - cx;
      const lx = Math.round((c * dx + s * dy) * N), ly = Math.round((-s * dx + c * dy) * N);
      const k = (ly + my) * gw + (lx + mx);
      if (k < 0 || k >= n) continue;
      const R = data[i] / 255, G = data[i + 1] / 255, B = data[i + 2] / 255;
      const lum = 0.2126 * R + 0.7152 * G + 0.0722 * B;
      sa[k] += a;
      st[k] += tone === "dark" ? a * (1 - lum) : tone === "light" ? a * lum : a;
      sr[k] += R * a; sg[k] += G * a; sb[k] += B * a;
    }
  }
  const per = (step * step) / (cellPx * cellPx); // share of a cell one sample covers
  const amt = new Float32Array(n), r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    amt[k] = Math.min(1, st[k] * per);
    if (sa[k] > 0) { r[k] = sr[k] / sa[k]; g[k] = sg[k] / sa[k]; b[k] = sb[k] / sa[k]; }
  }
  return { gw, gh, mx, my, amt, r, g, b };
}

/** Each cell's place in the wave, 0..1. Positions in image widths from the image's centre. */
function wavePos(p: Params, asp: number) {
  const mode = dirMode(p);
  const [wx, wy] = waveDir(p);
  const len = waveLen(p);
  const rev = bool(p, "reverse") ? -1 : 1;
  const ptx = num(p, "pointX") / 100 - 0.5, pty = (num(p, "pointY") / 100 - 0.5) * asp;
  return (dx: number, dy: number) => {
    let dist = 0;
    if (mode === 0) dist = dx * wx + dy * wy;
    else if (mode === 1) dist = Math.hypot(dx, dy);
    else if (mode === 2) dist = Math.hypot(dx - ptx, dy - pty);
    const v = (dist * rev) / len;
    return v - Math.floor(v);
  };
}

// ---------- snippet images ----------

/** Extra margin round the image the snippet's images cover, in image widths. */
function margin(N: number) { return 1.5 / N; }

function bakeSize(N: number, W: number, H: number) {
  const m = margin(N);
  const bw = Math.max(16, Math.min(MAX_BAKE, Math.round((1 + 2 * m) * N * BAKE_PX_PER_CELL)));
  const bh = Math.max(16, Math.round((bw * (H / W + 2 * m)) / (1 + 2 * m)));
  return { bw, bh, m };
}

function snippetKey(p: Params) {
  const d = dirMode(p);
  return [
    cellKey(p), shapeOf(p), r3(dotSize(p)), d,
    d === 0 ? r3(num(p, "waveAngle")) : "", d === 2 ? `${r3(num(p, "pointX"))},${r3(num(p, "pointY"))}` : "",
    d === 3 ? "" : r3(waveLen(p)), d === 3 ? "" : bool(p, "reverse") ? 1 : 0, inkMode(p) ? "ink" : "img",
  ].join("|");
}

/** The snippet's map (R = D, G = rFull, B = wave position) and, with image colors, each cell's color. */
function bake(src: RGBA, p: Params): Record<string, RGBA> {
  const cl = makeCells(src, p);
  const N = cells(p);
  const [c, s] = rot(p);
  const asp = src.height / src.width;
  const { bw, bh, m } = bakeSize(N, src.width, src.height);
  const shape = shapeOf(p);
  const dmax = DMAX[shape];
  const size = dotSize(p);
  const wave = wavePos(p, asp);
  const withColors = !inkMode(p);
  const map = new Uint8ClampedArray(bw * bh * 4);
  const col = withColors ? new Uint8ClampedArray(bw * bh * 4) : null;
  // Cell-centre values are the same for every pixel of a cell: work them out once.
  const n = cl.gw * cl.gh;
  const rFull = new Float32Array(n), wp = new Float32Array(n);
  for (let j = 0; j < cl.gh; j++) for (let i = 0; i < cl.gw; i++) {
    const k = j * cl.gw + i;
    const a = Math.max(0, Math.min(1, cl.amt[k]));
    rFull[k] = (size * 0.5 / dmax) * (shape === "line" ? a : Math.sqrt(a));
    const lx = (i - cl.mx) / N, ly = (j - cl.my) / N;
    wp[k] = wave(c * lx - s * ly, s * lx + c * ly);
  }
  const ux = (1 + 2 * m) / bw, uy = (asp + 2 * m) / bh;
  for (let y = 0; y < bh; y++) {
    const dy = -m + (y + 0.5) * uy - 0.5 * asp;
    for (let x = 0; x < bw; x++) {
      const dx = -m + (x + 0.5) * ux - 0.5;
      const Lx = (c * dx + s * dy) * N, Ly = (-s * dx + c * dy) * N;
      const cx = Math.round(Lx), cy = Math.round(Ly);
      const lx = Lx - cx, ly = Ly - cy;
      const D = shape === "circle" ? Math.hypot(lx, ly) / dmax
        : shape === "square" ? Math.max(Math.abs(lx), Math.abs(ly)) / dmax
        : shape === "diamond" ? (Math.abs(lx) + Math.abs(ly)) / dmax
        : Math.abs(ly) / dmax;
      const gi = cx + cl.mx, gj = cy + cl.my;
      const k = gi >= 0 && gj >= 0 && gi < cl.gw && gj < cl.gh ? gj * cl.gw + gi : -1;
      const o = (y * bw + x) * 4;
      map[o] = Math.round(Math.min(1, D) * 255);
      map[o + 1] = k >= 0 ? Math.round(rFull[k] * 255) : 0;
      map[o + 2] = k >= 0 ? Math.round(wp[k] * 255) : 0;
      map[o + 3] = 255;
      if (col) {
        if (k >= 0) {
          col[o] = Math.round(cl.r[k] * 255);
          col[o + 1] = Math.round(cl.g[k] * 255);
          col[o + 2] = Math.round(cl.b[k] * 255);
        }
        col[o + 3] = 255;
      }
    }
  }
  const out: Record<string, RGBA> = { map: { width: bw, height: bh, data: map } };
  if (col) out.colors = { width: bw, height: bh, data: col };
  return out;
}

/** The snippet's wave table: entry k is the dot scale at q = k / (TABLE - 1), q = (1 - p + t/T) / 2. */
function waveTable(p: Params) {
  const sharp = sharpness(p), s = strength(p);
  const v: string[] = [];
  for (let k = 0; k < TABLE; k++) {
    const u = (2 * k) / (TABLE - 1);
    v.push(String(r4(waveScale(u - Math.floor(u), sharp, s))));
  }
  return v.join(" ");
}

// ---------- helpers ----------

function r3(n: number) { return Math.round(n * 1000) / 1000; }
function r4(n: number) { return Math.round(n * 10000) / 10000; }
function bgColor(p: Params): string {
  const m = str(p, "bg");
  if (m === "white") return "#ffffff";
  if (m === "green") return "#00b140";
  if (m === "custom") return safeColor(str(p, "bgCustom"), "#000000");
  return "#000000";
}
function escapeAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
function safeColor(s: string, fallback = "#ffffff") {
  return /^#[0-9a-f]{6}$/i.test(s.trim()) ? s.trim() : fallback;
}
function cellsTex(cl: Cells, a: Float32Array): DataTexture {
  return { width: cl.gw, height: cl.gh, data: a };
}

export const halftone: EffectDef = {
  id: "halftone",
  name: "Halftone pulse",
  blurb: "Rebuilds the image as a halftone dot screen, then sends a wave across it so the dots grow and shrink as it passes, in a line, out from the middle or from any point.",
  controls: [
    { kind: "section", label: "Dots" },
    { kind: "slider", key: "count", label: "Dots across the image", min: 12, max: 200, step: 1 },
    { kind: "slider", key: "size", label: "Biggest dot (share of the spacing)", min: 20, max: 100, step: 1, unit: "%" },
    {
      kind: "select", key: "shape", label: "Dot shape", options: [
        { value: "circle", label: "Round" },
        { value: "square", label: "Square" },
        { value: "diamond", label: "Diamond" },
        { value: "line", label: "Lines" },
      ],
    },
    { kind: "slider", key: "angle", label: "Screen angle", min: 0, max: 180, step: 1, unit: "°" },
    {
      kind: "select", key: "tone", label: "Dot size follows", options: [
        { value: "shape", label: "The art's shape (solid inside)" },
        { value: "dark", label: "Darkness (dark = big dots)" },
        { value: "light", label: "Lightness (light = big dots)" },
      ],
    },
    { kind: "section", label: "Wave" },
    {
      kind: "select", key: "wave", label: "Wave moves", options: [
        { value: "linear", label: "In a straight line" },
        { value: "radial", label: "Out from the middle" },
        { value: "point", label: "Out from a point" },
        { value: "breathe", label: "All together (breathing)" },
      ],
    },
    { kind: "slider", key: "waveAngle", label: "Wave direction", min: 0, max: 360, step: 5, unit: "°", showIf: "wave=linear" },
    { kind: "slider", key: "pointX", label: "Point across", min: 0, max: 100, step: 1, unit: "%", showIf: "wave=point" },
    { kind: "slider", key: "pointY", label: "Point down", min: 0, max: 100, step: 1, unit: "%", showIf: "wave=point" },
    { kind: "toggle", key: "reverse", label: "Run it the other way", showIf: "wave!=breathe" },
    { kind: "slider", key: "waveLen", label: "Wave length (share of the image width)", min: 5, max: 200, step: 1, unit: "%", showIf: "wave!=breathe" },
    { kind: "slider", key: "period", label: "Time per pulse (lower is faster)", min: 0.4, max: 8, step: 0.1, unit: "s" },
    { kind: "slider", key: "strength", label: "Wave strength", min: 0, max: 1, step: 0.01 },
    {
      kind: "select", key: "waveShape", label: "Wave shape", options: [
        { value: "smooth", label: "Smooth swell" },
        { value: "sharp", label: "Sharp ripple" },
      ],
    },
    { kind: "section", label: "Color" },
    {
      kind: "select", key: "color", label: "Dot color", options: [
        { value: "image", label: "The image's own colors" },
        { value: "ink", label: "One ink" },
      ],
    },
    { kind: "color", key: "ink", label: "Ink", showIf: "color=ink" },
    { kind: "section", label: "Layout" },
    { kind: "slider", key: "pad", label: "Margin around the image", min: 0, max: 160, step: 1, unit: "px" },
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
    count: 64, size: 95, shape: "circle", angle: 45, tone: "shape",
    wave: "linear", waveAngle: 0, pointX: 50, pointY: 50, reverse: false,
    waveLen: 50, period: 2, strength: 0.7, waveShape: "smooth",
    color: "image", ink: "#ffffff",
    pad: 16,
    bg: "black", bgCustom: "#1a1420",
  },
  presets: [
    { name: "Oh! Signs logo", params: {} },
    { name: "Ripple from the middle", params: { wave: "radial", waveShape: "sharp", waveLen: 30, period: 1.6, strength: 0.75 } },
    { name: "Breathing", params: { wave: "breathe", period: 2.4, strength: 0.6 } },
    { name: "Comic print", params: { count: 90, angle: 15, size: 100, strength: 0.5, waveLen: 80, period: 3 } },
    { name: "Newsprint photo", params: { count: 110, tone: "dark", color: "ink", ink: "#111111", bg: "white", strength: 0.4, waveAngle: 90, period: 3 } },
    { name: "Big pop dots", params: { count: 32, size: 100, waveShape: "sharp", waveLen: 40, period: 1.4, strength: 1 } },
    { name: "Scan lines", params: { shape: "line", angle: 0, count: 70, wave: "linear", waveAngle: 90, waveLen: 40, strength: 0.9 } },
    { name: "Diamonds from a corner", params: { shape: "diamond", size: 100, wave: "point", pointX: 0, pointY: 0, waveLen: 35, period: 2.2 } },
  ],
  loopSeconds(p) { return period(p); },
  fragment: FRAG,
  textures: {
    cacheKey: cellKey,
    make(src, p) {
      const cl = makeCells(src, p);
      return { amt: cellsTex(cl, cl.amt), cr: cellsTex(cl, cl.r), cg: cellsTex(cl, cl.g), cb: cellsTex(cl, cl.b) };
    },
  },
  snippetImages: {
    noun: "halftone map images",
    names: (p) => inkMode(p)
      ? [{ key: "map", suffix: "halftone-map" }]
      : [{ key: "map", suffix: "halftone-map" }, { key: "colors", suffix: "halftone-colors" }],
    cacheKey: snippetKey,
    make: bake,
  },
  uniforms(p, ctx) {
    const shape = shapeOf(p);
    const [c, s] = rot(p);
    const asp = ctx.imageHeight / ctx.imageWidth;
    return {
      u_N: cells(p),
      u_rot: [c, s],
      u_size: dotSize(p),
      u_shape: shapeIndex(shape),
      u_dmax: DMAX[shape],
      u_dir: dirMode(p),
      u_wdir: waveDir(p),
      u_pt: [num(p, "pointX") / 100, (num(p, "pointY") / 100) * asp],
      u_len: waveLen(p),
      u_rev: bool(p, "reverse") ? -1 : 1,
      u_phase: ctx.time / ctx.loop,
      u_str: strength(p),
      u_sharp: sharpness(p),
      u_ink: inkMode(p),
      u_inkCol: hexToRgb(safeColor(str(p, "ink"))),
      u_pad: num(p, "pad"),
      u_bg: hexToRgb(bgColor(p)),
      u_live: !!ctx.stacked,
      u_tone: str(p, "tone") === "dark" ? 1 : str(p, "tone") === "light" ? 2 : 0,
    };
  },
  css(p, o) {
    const c = o.className;
    const W = Math.round(o.width), H = Math.round(o.height);
    const pad = Math.max(0, Math.min(num(p, "pad"), W / 2 - 1, H / 2 - 1));
    const fit = Math.min((W - 2 * pad) / W, (H - 2 * pad) / H);
    const bw = W * fit, bh = H * fit;
    const bx = (W - bw) / 2, by = (H - bh) / 2;
    const N = cells(p);
    const m = margin(N);
    // The map covers the image plus a margin, so dots on the edge aren't cut off.
    const mx = r3(bx - m * bw), my = r3(by - m * bw), mw = r3(bw * (1 + 2 * m)), mh = r3(bh + 2 * m * bw);
    const box = `x="${mx}" y="${my}" width="${mw}" height="${mh}"`;
    const mapUrl = escapeAttr((o.images?.map ?? "").replace(/["\\\n]/g, ""));
    const colUrl = escapeAttr((o.images?.colors ?? "").replace(/["\\\n]/g, ""));
    const ink = inkMode(p);
    const shape = shapeOf(p);
    const K = r3(DMAX[shape] * (bw / N)); // one CSS pixel in D units
    const T = r3(period(p));
    const region = `filterUnits="userSpaceOnUse" ${box}`;
    const embedded = o.images?.map?.startsWith("data:");
    const fill = ink
      ? `<rect ${box} fill="${safeColor(str(p, "ink"))}"/>`
      : `<use href="#${c}-col"/>`;

    return `<style>
/* ${(o.alt || "Image").replace(/\*\//g, "")}: Halftone pulse, made with tools.ohsigns.shop/effects.
   An inline SVG animated with SVG's own <animate>, so no scripts. The background is
   see-through: only the dots show. The ${embedded ? "embedded " : ""}"halftone map" image holds each pixel's
   distance from its dot's centre (red), the dot's full size (green) and its place in the
   wave (blue); the filters below turn that into the dots.${ink ? "" : ` The "halftone colors" image
   holds each dot's color.`} */
.${c} {
  width: min(100%, ${W}px);
  aspect-ratio: ${W} / ${H};
}
.${c} > svg { display: block; width: 100%; height: 100%; }
.${c}__still { display: none; }
@media (prefers-reduced-motion: reduce) {
  .${c}__live { display: none; }
  .${c}__still { display: inline; }
}
</style>
<div class="${c}" role="img" aria-label="${escapeAttr(o.alt)}">
  <svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
    <defs>
      <image id="${c}-map" ${box} preserveAspectRatio="none" href="${mapUrl}"/>${ink ? "" : `
      <image id="${c}-col" ${box} preserveAspectRatio="none" href="${colUrl}"/>`}
      <filter id="${c}-f" color-interpolation-filters="sRGB" ${region}>
        <feComponentTransfer>
          <feFuncB type="linear" slope="-0.5" intercept="0.5"><animate attributeName="intercept" dur="${T}s" repeatCount="indefinite" calcMode="linear" keyTimes="0;1" values="0.5;1"/></feFuncB>
        </feComponentTransfer>
        <feComponentTransfer>
          <feFuncB type="table" tableValues="${waveTable(p)}"/>
        </feComponentTransfer>
        <feColorMatrix type="matrix" values="0 0 0 0 1  0 0 1 0 0  0 0 0 0 0  0 0 0 0 1" result="w"/>
        <feComposite in="SourceGraphic" in2="w" operator="arithmetic" k1="1" k2="0" k3="0" k4="0"/>
        <feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ${-K} ${K} 0 0 0"/>
      </filter>
      <filter id="${c}-s" color-interpolation-filters="sRGB" ${region}>
        <feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  ${-K} ${K} 0 0 0"/>
      </filter>
      <mask id="${c}-m" mask-type="alpha" style="mask-type: alpha" maskUnits="userSpaceOnUse" ${box}>
        <use href="#${c}-map" filter="url(#${c}-f)"/>
      </mask>
      <mask id="${c}-ms" mask-type="alpha" style="mask-type: alpha" maskUnits="userSpaceOnUse" ${box}>
        <use href="#${c}-map" filter="url(#${c}-s)"/>
      </mask>
    </defs>
    <g class="${c}__live" mask="url(#${c}-m)">${fill}</g>
    <g class="${c}__still" mask="url(#${c}-ms)">${fill}</g>
  </svg>
</div>`;
  },
};
