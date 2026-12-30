import { hexToRgb, num, str, type EffectDef, type Params } from "./types";

// Holographic foil.
//
// The image turns into a holo sticker: bands of rainbow color lie across it at an
// angle, a bright streak of light sweeps over, and (by default) the whole sticker
// tilts back and forth in 3D while the rainbow slides with the tilt, the way a holo
// sticker shimmers when you turn it in your hand.
//
// It's built from the same layers the CSS snippet uses, so the preview, the PNG /
// video / GIF exports and the snippet match:
//   card    = the image's box, tilted with perspective(d) rotate3d(axis, angle)
//   base    = the image
//   foil    = a repeating rainbow gradient, masked by the image's alpha, at opacity
//             "strength", blended onto the base with hard-light / soft-light / normal
//   shine   = a white streak (linear gradient), masked by the image's alpha
// The foil and shine gradients sit on oversized children that slide along the sweep
// direction. The shader evaluates that flat stack at each point of the card (with the
// CSS compositing formula for a blend mode over a partly see-through backdrop), then
// projects the card the way the CSS 3D transform does. Only the image's own pixels get
// color, so the background stays see-through.
//
// Units: everything is measured in shares of the image box's width ("box widths").

/** Perspective distance, in multiples of the box's longer side. */
const DEPTH = 2;
/** CSS-style easing for the tilt (an ease-in-out-sine look). */
const EASE: [number, number, number, number] = [0.37, 0, 0.63, 1];
/** Max colors in a palette (shader array size). */
const MAX_STOPS = 8;
/** In "sweep" motion, the streak crosses during this share of the loop, then waits. */
const SWEEP_SHARE = 0.6;

const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform vec2 u_res;
uniform float u_scale;
uniform vec2 u_imgRes;
uniform bool u_transparent;

uniform vec2 u_dir;        // sweep direction (CSS gradient angle), y down
uniform vec2 u_axis;       // tilt axis, at right angles to u_dir
uniform float u_tilt;      // tilt angle, radians
uniform float u_band;      // rainbow repeat, box widths
uniform float u_shift;     // rainbow slide, in bands
uniform vec4 u_pal[${MAX_STOPS}];
uniform float u_n;         // colors in the palette
uniform float u_blend;     // 0 hard-light, 1 soft-light, 2 normal
uniform float u_strength;  // foil opacity
uniform float u_shine;     // streak brightness
uniform float u_shineW;    // streak half width, box widths
uniform float u_shinePos;  // streak center from the box center along u_dir, box widths
uniform float u_pad;
uniform vec3 u_bg;
out vec4 outColor;

const float DEPTH = ${DEPTH.toFixed(1)};

vec3 palette(float f) {
  int n = int(u_n + 0.5);
  float x = fract(f) * float(n);
  int i = int(floor(x));
  int j = i + 1 >= n ? 0 : i + 1;
  vec3 a = vec3(0.0), b = vec3(0.0);
  for (int k = 0; k < ${MAX_STOPS}; k++) {
    if (k == i) a = u_pal[k].rgb;
    if (k == j) b = u_pal[k].rgb;
  }
  return mix(a, b, fract(x));
}

// W3C blend functions, per channel. cb = backdrop, cs = source.
vec3 hardLight(vec3 cb, vec3 cs) {
  vec3 mul = cb * 2.0 * cs;
  vec3 s2 = 2.0 * cs - 1.0;
  vec3 scr = cb + s2 - cb * s2;
  return mix(mul, scr, vec3(greaterThan(cs, vec3(0.5))));
}
vec3 softLight(vec3 cb, vec3 cs) {
  vec3 d = mix(sqrt(cb), ((16.0 * cb - 12.0) * cb + 4.0) * cb, vec3(lessThanEqual(cb, vec3(0.25))));
  vec3 lo = cb - (1.0 - 2.0 * cs) * cb * (1.0 - cb);
  vec3 hi = cb + (2.0 * cs - 1.0) * (d - cb);
  return mix(hi, lo, vec3(lessThanEqual(cs, vec3(0.5))));
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  float pad = u_pad * u_scale;
  vec2 avail = max(u_res - 2.0 * pad, vec2(1.0));
  float sc = min(avail.x / u_imgRes.x, avail.y / u_imgRes.y);
  vec2 size = u_imgRes * sc;
  vec2 origin = (u_res - size) * 0.5;
  vec2 q = px - (origin + size * 0.5);

  // Undo the card's tilt: follow the ray from the eye through this pixel to the
  // card's plane. Same matrix as CSS rotate3d(axis.x, axis.y, 0, angle), and the
  // same projection as CSS perspective(d) about the card's center.
  float d = DEPTH * max(size.x, size.y);
  float sn = sin(u_tilt * 0.5), cs = cos(u_tilt * 0.5);
  float sq = sn * sn, scs = sn * cs;
  float x = u_axis.x, y = u_axis.y;
  float m11 = 1.0 - 2.0 * y * y * sq, m12 = 2.0 * x * y * sq, m13 = 2.0 * y * scs;
  float m21 = 2.0 * x * y * sq, m22 = 1.0 - 2.0 * x * x * sq, m23 = -2.0 * x * scs;
  float m31 = -2.0 * y * scs, m32 = 2.0 * x * scs, m33 = 1.0 - 2.0 * sq;
  float den = m13 * q.x + m23 * q.y - m33 * d;
  float lam = abs(den) < 1e-6 ? -1.0 : -m33 * d / den;
  float ok = lam > 0.0 ? 1.0 : 0.0;
  vec3 P = vec3(lam * q, d * (1.0 - lam));
  vec2 loc = vec2(m11 * P.x + m21 * P.y + m31 * P.z, m12 * P.x + m22 * P.y + m32 * P.z);
  vec2 rel = loc / size + 0.5;

  // Base image, with a ~1px soft edge. (Sampled outside any branch so mipmaps work.)
  vec2 e = min(loc + size * 0.5, size * 0.5 - loc);
  float edge = clamp(min(e.x, e.y) + 0.5, 0.0, 1.0) * ok;
  vec4 s = texture(u_img, clamp(rel, 0.0, 1.0)) * edge;
  float a = s.a;
  vec4 o = vec4(0.0);
  if (a > 0.0) {
    vec3 cb = s.rgb / a;
    float du = dot(loc, u_dir) / size.x; // box widths along the sweep

    // Foil: blend mode over a partly see-through backdrop (CSS compositing).
    vec3 rc = palette(du / u_band - u_shift);
    vec3 B = u_blend < 0.5 ? hardLight(cb, rc) : u_blend < 1.5 ? softLight(cb, rc) : rc;
    float af = u_strength * a;
    vec3 co = af * (1.0 - a) * rc + af * a * B + (1.0 - af) * s.rgb;
    float ao = af + a - af * a;

    // Shine: white streak, plain "over".
    float ah = a * u_shine * max(0.0, 1.0 - abs(du - u_shinePos) / max(u_shineW, 1e-4));
    co = co * (1.0 - ah) + ah;
    ao = ao * (1.0 - ah) + ah;
    o = vec4(co, ao);
  }
  if (u_transparent) outColor = o.a > 0.0 ? vec4(o.rgb / o.a, o.a) : vec4(0.0);
  else outColor = vec4(u_bg * (1.0 - o.a) + o.rgb, 1.0);
}
`;

// ---------- palettes ----------

export const PALETTES: Record<string, string[]> = {
  holo: ["#ff9bd2", "#9be7ff", "#b6ffb0", "#fff3a0", "#c9a8ff"],
  rainbow: ["#ff4040", "#ffb340", "#f5ff40", "#40ff7a", "#40d9ff", "#7040ff", "#ff40d9"],
  oil: ["#4b2a8a", "#1fa3b8", "#8fe08a", "#f2c95c", "#c23a7c"],
  gold: ["#ffe9a8", "#d9a441", "#fff6d8", "#f2a7c3", "#c8913a"],
  ice: ["#e8fbff", "#9fd8ff", "#d9c8ff", "#b8fff0", "#ffffff"],
};

function colors(p: Params): string[] {
  const k = str(p, "palette");
  if (k === "custom") return [str(p, "c1"), str(p, "c2"), str(p, "c3")].map((c) => (/^#?[0-9a-f]{6}$/i.test(c.trim()) ? c.trim() : "#ffffff"));
  return PALETTES[k] ?? PALETTES.holo;
}
function hex(c: string) {
  const [r, g, b] = hexToRgb(c);
  const h = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

// ---------- motion ----------

/** CSS cubic-bezier(x1, y1, x2, y2) timing function. */
export function cubicBezier([x1, y1, x2, y2]: [number, number, number, number], t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = (s: number) => ((ax * s + bx) * s + cx) * s;
  let lo = 0, hi = 1, s = t;
  for (let i = 0; i < 40; i++) {
    const v = X(s);
    if (Math.abs(v - t) < 1e-7) break;
    if (v < t) lo = s; else hi = s;
    s = (lo + hi) / 2;
  }
  return ((ay * s + by) * s + cy) * s;
}

function loopLength(p: Params) { return Math.max(0.5, num(p, "cycle")); }
function isRock(p: Params) { return str(p, "motion") !== "sweep"; }

/** Sweep direction for the CSS angle (0 = up, 90 = right), y down. */
export function dirOf(p: Params): [number, number] {
  const a = (num(p, "angle") * Math.PI) / 180;
  return [Math.sin(a), -Math.cos(a)];
}

type Geo = { band: number; shineW: number; E: number; travel: number; tilt: number; bands: number };
/** Sizes in box widths; aspect = box height / width. */
function geo(p: Params, aspect: number): Geo {
  const [ux, uy] = dirOf(p);
  const shineW = Math.max(0.005, num(p, "shineW") / 200);
  return {
    band: Math.max(0.02, num(p, "band") / 100),
    shineW,
    E: (Math.abs(ux) + Math.abs(uy) * aspect) / 2, // half the box, measured along the sweep
    travel: Math.max(0, num(p, "travel")),
    tilt: isRock(p) ? Math.max(0, num(p, "tilt")) : 0,
    bands: Math.max(1, Math.round(num(p, "bands"))),
  };
}

/** Where everything is at time t: tilt (degrees), rainbow slide (bands), streak center (box widths). */
export function stateAt(p: Params, aspect: number, t: number) {
  const T = loopLength(p);
  const g = geo(p, aspect);
  const reach = g.E + g.shineW; // streak fully off the box at +-reach
  const f = (((t / T) % 1) + 1) % 1;
  if (isRock(p)) {
    const m = f < 0.5 ? -1 + 2 * cubicBezier(EASE, f * 2) : 1 - 2 * cubicBezier(EASE, f * 2 - 1);
    return { tilt: m * g.tilt, shift: (m * g.travel) / 2, shine: m * reach };
  }
  const k = Math.min(1, f / SWEEP_SHARE);
  return { tilt: 0, shift: f * g.bands, shine: -reach + 2 * reach * k };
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
const BLENDS: Record<string, number> = { hardlight: 0, softlight: 1, normal: 2 };
const CSS_BLEND: Record<string, string> = { hardlight: "hard-light", softlight: "soft-light", normal: "normal" };
function blendKey(p: Params) { const b = str(p, "blend"); return b in BLENDS ? b : "hardlight"; }

export const holo: EffectDef = {
  id: "holo",
  name: "Holographic foil",
  blurb: "Turns your image into a holo sticker: rainbow foil bands and a streak of light shimmer across it as it tilts back and forth.",
  controls: [
    { kind: "section", label: "Foil" },
    {
      kind: "select", key: "palette", label: "Rainbow colors", options: [
        { value: "holo", label: "Holo sticker (pastel)" },
        { value: "rainbow", label: "Full rainbow" },
        { value: "oil", label: "Oil slick" },
        { value: "gold", label: "Gold and pink" },
        { value: "ice", label: "Silver ice" },
        { value: "custom", label: "Pick 3 colors" },
      ],
    },
    { kind: "color", key: "c1", label: "Color 1", showIf: "palette=custom" },
    { kind: "color", key: "c2", label: "Color 2", showIf: "palette=custom" },
    { kind: "color", key: "c3", label: "Color 3", showIf: "palette=custom" },
    {
      kind: "select", key: "blend", label: "How the foil sits on the image", options: [
        { value: "hardlight", label: "Over the colors (holo look)" },
        { value: "softlight", label: "Soft, keeps the colors" },
        { value: "normal", label: "Full foil, covers the colors" },
      ],
    },
    { kind: "slider", key: "strength", label: "Shimmer strength", min: 0, max: 1, step: 0.01 },
    { kind: "slider", key: "band", label: "Rainbow width (share of image width)", min: 10, max: 200, step: 1, unit: "%" },
    { kind: "slider", key: "angle", label: "Sweep angle (0 = up, 90 = right)", min: 0, max: 180, step: 1, unit: "°" },
    { kind: "section", label: "Shine" },
    { kind: "slider", key: "shine", label: "Light streak brightness", min: 0, max: 1, step: 0.01 },
    { kind: "slider", key: "shineW", label: "Streak width (share of image width)", min: 2, max: 60, step: 1, unit: "%" },
    { kind: "section", label: "Motion" },
    {
      kind: "select", key: "motion", label: "Movement", options: [
        { value: "rock", label: "Tilts back and forth" },
        { value: "sweep", label: "Shimmer sweeps one way" },
      ],
    },
    { kind: "slider", key: "tilt", label: "Tilt", min: 0, max: 30, step: 0.5, unit: "°", showIf: "motion=rock" },
    { kind: "slider", key: "travel", label: "Rainbow slide per tilt (bands)", min: 0, max: 3, step: 0.05, showIf: "motion=rock" },
    { kind: "slider", key: "bands", label: "Rainbow bands per loop", min: 1, max: 4, step: 1, showIf: "motion=sweep" },
    { kind: "slider", key: "cycle", label: "Loop length (lower is faster)", min: 1, max: 10, step: 0.1, unit: "s" },
    { kind: "section", label: "Layout" },
    { kind: "slider", key: "pad", label: "Margin (room for the tilt)", min: 0, max: 160, step: 1, unit: "px" },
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
    palette: "holo", c1: "#ff7ad9", c2: "#7ae8ff", c3: "#fff07a",
    blend: "hardlight", strength: 0.5, band: 60, angle: 115,
    shine: 0.55, shineW: 22,
    motion: "rock", tilt: 12, travel: 1, bands: 1, cycle: 3,
    pad: 32,
    bg: "black", bgCustom: "#1a1420",
  },
  presets: [
    { name: "Oh! Signs logo", params: {} },
    { name: "Full rainbow", params: { palette: "rainbow", strength: 0.5, band: 80 } },
    { name: "Oil slick", params: { palette: "oil", blend: "softlight", strength: 0.9, band: 45 } },
    { name: "Gold foil", params: { palette: "gold", blend: "normal", strength: 0.55, shine: 0.7 } },
    { name: "Quick sweep", params: { motion: "sweep", cycle: 2, bands: 1, shine: 0.7, shineW: 16 } },
    { name: "Subtle shimmer", params: { strength: 0.3, tilt: 5, travel: 0.5, shine: 0.35 } },
    { name: "Big tilt", params: { tilt: 22, travel: 1.6, pad: 60, cycle: 3.5 } },
  ],
  loopSeconds(p) { return loopLength(p); },
  fragment: FRAG,
  uniforms(p, ctx) {
    const aspect = ctx.imageHeight / Math.max(1, ctx.imageWidth);
    const g = geo(p, aspect);
    const st = stateAt(p, aspect, ctx.time);
    const [ux, uy] = dirOf(p);
    const cols = colors(p);
    const pal = new Float32Array(MAX_STOPS * 4);
    cols.slice(0, MAX_STOPS).forEach((c, i) => { const [r, gg, b] = hexToRgb(c); pal.set([r, gg, b, 1], i * 4); });
    return {
      u_dir: [ux, uy],
      u_axis: [-uy, ux],
      u_tilt: (st.tilt * Math.PI) / 180,
      u_band: g.band,
      u_shift: st.shift,
      u_pal: pal,
      u_n: Math.min(MAX_STOPS, cols.length),
      u_blend: BLENDS[blendKey(p)],
      u_strength: Math.max(0, Math.min(1, num(p, "strength"))),
      u_shine: Math.max(0, Math.min(1, num(p, "shine"))),
      u_shineW: g.shineW,
      u_shinePos: st.shine,
      u_pad: num(p, "pad"),
      u_bg: hexToRgb(bgColor(p)),
    };
  },
  css(p, o) {
    const c = o.className;
    const W = Math.round(o.width), H = Math.round(o.height);
    const pad = Math.max(0, Math.min(num(p, "pad"), W / 2 - 1, H / 2 - 1));
    // The image's own box, fitted inside the margin like the preview does.
    const fit = Math.min((W - 2 * pad) / W, (H - 2 * pad) / H);
    const bw = W * fit, bh = H * fit;
    const bx = (W - bw) / 2, by = (H - bh) / 2;
    const aspect = bh / bw;
    const g = geo(p, aspect);
    const T = loopLength(p);
    const [ux, uy] = dirOf(p);
    const angle = r3(num(p, "angle"));
    const rock = isRock(p);
    const cq = (boxWidths: number) => `${r3((boxWidths * bw * 100) / W)}cqw`; // box widths -> container units
    const pc = (v: number, of: number) => `${r3((v / of) * 100)}%`;
    const url = o.imageUrl.replace(/["\\\n]/g, "");
    const at = (f: number) => stateAt(p, aspect, f * T);

    // Rainbow child: a square big enough to cover the box at its furthest slide, sized
    // so its gradient line is a whole even number of bands long (bands then line up with
    // the box center, like the preview).
    const diag = Math.hypot(1, aspect);
    const maxShift = rock ? g.travel / 2 : g.bands;
    const k = Math.abs(ux) + Math.abs(uy);
    const need = diag + 2 * maxShift * g.band + 0.02;
    const S = Math.ceil((need * k) / (2 * g.band)) * (2 * g.band) / k;
    // Streak child: covers the box across the sweep, and holds the whole streak.
    const S2 = Math.max(diag, 2 * g.shineW) + 0.02;

    const cols = colors(p).slice(0, MAX_STOPS).map(hex);
    const n = cols.length;
    const stops = [...cols, cols[0]].map((col, i) => `${col} ${cq((g.band * i) / n)}`).join(", ");
    const shineA = r3(Math.max(0, Math.min(1, num(p, "shine"))));
    const strength = r3(Math.max(0, Math.min(1, num(p, "strength"))));
    const d = cq(DEPTH * Math.max(1, aspect));
    const ax = r3(-uy), ay = r3(ux);

    const move = (boxWidths: number) => `translate(${cq(boxWidths * ux)}, ${cq(boxWidths * uy)})`;
    const card = (deg: number) => `perspective(${d}) rotate3d(${ax}, ${ay}, 0, ${r3(deg)}deg)`;
    const ease = `cubic-bezier(${EASE.join(", ")})`;

    const frames: string[] = [];
    let cardRule = "", foilRule = "", shineRule = "";
    if (rock) {
      const lo = at(0), hi = at(0.5);
      if (g.tilt > 0) {
        frames.push(`@keyframes ${c}-tilt {\n  0%, 100% { transform: ${card(lo.tilt)}; }\n  50% { transform: ${card(hi.tilt)}; }\n}`);
        cardRule = `transform: ${card(lo.tilt)}; animation: ${c}-tilt ${r3(T)}s infinite ${ease};`;
      }
      if (g.travel > 0) {
        frames.push(`@keyframes ${c}-foil {\n  0%, 100% { transform: ${move(lo.shift * g.band)}; }\n  50% { transform: ${move(hi.shift * g.band)}; }\n}`);
        foilRule = `transform: ${move(lo.shift * g.band)}; animation: ${c}-foil ${r3(T)}s infinite ${ease};`;
      }
      frames.push(`@keyframes ${c}-shine {\n  0%, 100% { transform: ${move(lo.shine)}; }\n  50% { transform: ${move(hi.shine)}; }\n}`);
      shineRule = `transform: ${move(lo.shine)}; animation: ${c}-shine ${r3(T)}s infinite ${ease};`;
    } else {
      frames.push(`@keyframes ${c}-foil {\n  0% { transform: ${move(0)}; }\n  100% { transform: ${move(g.bands * g.band)}; }\n}`);
      foilRule = `animation: ${c}-foil ${r3(T)}s infinite linear;`;
      const s0 = at(0).shine, s1 = -s0;
      frames.push(`@keyframes ${c}-shine {\n  0% { transform: ${move(s0)}; }\n  ${r3(SWEEP_SHARE * 100)}%, 100% { transform: ${move(s1)}; }\n}`);
      shineRule = `transform: ${move(s0)}; animation: ${c}-shine ${r3(T)}s infinite linear;`;
    }

    const blend = CSS_BLEND[blendKey(p)];
    return `<style>
/* ${o.alt || "Image"}: Holographic foil, made with tools.ohsigns.shop/effects.
   The background is see-through. The image is also used as a mask, so if it lives
   on another site, that site has to allow it (CORS); your own site is fine. */
.${c} {
  position: relative;
  width: min(100%, ${W}px);
  aspect-ratio: ${W} / ${H};
  container-type: inline-size;
}
.${c}__card {
  position: absolute;
  left: ${pc(bx, W)};
  top: ${pc(by, H)};
  width: ${pc(bw, W)};
  height: ${pc(bh, H)};
  isolation: isolate;
  ${cardRule}
}
.${c}__base, .${c}__foil, .${c}__shine {
  position: absolute;
  inset: 0;
}
.${c}__base {
  background-image: url("${url}");
  background-position: center;
  background-size: 100% 100%;
  background-repeat: no-repeat;
}
.${c}__foil, .${c}__shine {
  overflow: hidden;
  -webkit-mask-image: url("${url}");
  mask-image: url("${url}");
  -webkit-mask-size: 100% 100%;
  mask-size: 100% 100%;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
}
.${c}__foil { mix-blend-mode: ${blend}; opacity: ${strength}; }
.${c}__foil > i, .${c}__shine > i {
  position: absolute;
  left: 50%;
  top: 50%;
}
.${c}__foil > i {
  width: ${cq(S)};
  height: ${cq(S)};
  margin: ${cq(-S / 2)} 0 0 ${cq(-S / 2)};
  background-image: repeating-linear-gradient(${angle}deg, ${stops});
  ${foilRule}
}
.${c}__shine > i {
  width: ${cq(S2)};
  height: ${cq(S2)};
  margin: ${cq(-S2 / 2)} 0 0 ${cq(-S2 / 2)};
  background-image: linear-gradient(${angle}deg, rgba(255, 255, 255, 0) calc(50% - ${cq(g.shineW)}), rgba(255, 255, 255, ${shineA}) 50%, rgba(255, 255, 255, 0) calc(50% + ${cq(g.shineW)}));
  ${shineRule}
}
${frames.join("\n")}
@media (prefers-reduced-motion: reduce) {
  .${c}__card, .${c}__foil > i { animation: none !important; transform: none !important; }
  .${c}__shine { display: none; }
}
</style>
<div class="${c}" role="img" aria-label="${escapeAttr(o.alt)}">
  <div class="${c}__card">
    <i class="${c}__base"></i>
    <i class="${c}__foil"><i></i></i>
    <i class="${c}__shine"><i></i></i>
  </div>
</div>`;
  },
};
