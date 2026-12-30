import { bool, hexToRgb, num, str, type EffectDef, type Params, type RGBA } from "./types";

// Off-Register wobble.
//
// The image is split into cyan, magenta, yellow and (optionally) black ink plates,
// like a print job. Each plate drifts away on its own path, wobbles, then snaps back
// into register with an optional bounce. When every plate is in register the result
// is the original image, pixel for pixel.
//
// Model, per output pixel:
//   d_i  = ink density of plate i (0..1, already times the image's alpha), sampled
//          where that plate has moved to.
//   a0   = the image's own alpha, unshifted, when "white base" is on. It stands for
//          the white paper/vinyl the inks sit on, so white parts of the art stay put.
//   a    = max(a0, d_c, d_m, d_y, d_k)               (coverage)
//   e_i  = d_i / a                                    (ink strength inside that coverage)
//   rgb  = (1 - e_c, 1 - e_m, 1 - e_y) * (1 - e_k)    (ideal subtractive inks on white)
// With all plates in register a = a0 and e_i is the plate value, so rgb is exact.
//
// Plates use the standard CMYK split: K = min(C, M, Y) and C' = (C - K) / (1 - K),
// so black outlines live on the black plate and can stay locked while colors drift.

type Plate = "c" | "m" | "y" | "k";
export const PLATES: Plate[] = ["c", "m", "y", "k"];
type Vec = [number, number];

const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform vec2 u_res;
uniform float u_scale;
uniform vec2 u_imgRes;
uniform bool u_transparent;

uniform vec2 u_offC;   // plate offsets, design px, y down
uniform vec2 u_offM;
uniform vec2 u_offY;
uniform vec2 u_offK;
uniform float u_pad;   // margin around the image, design px
uniform bool u_base;
uniform bool u_gcr;
uniform vec3 u_bg;
out vec4 outColor;

vec2 g_origin;
vec2 g_size;

// Premultiplied source pixel at output position px (y down), clear outside the image.
vec4 tex(vec2 px) {
  vec2 uv = (px - g_origin) / g_size;
  vec2 d = min(px - g_origin, g_origin + g_size - px);
  float w = clamp(min(d.x, d.y) + 0.5, 0.0, 1.0); // ~1px soft edge
  if (w <= 0.0) return vec4(0.0);
  return texture(u_img, clamp(uv, 0.0, 1.0)) * w;
}

// Ink densities (c, m, y, k), premultiplied by alpha.
vec4 plates(vec4 t) {
  float a = t.a;
  if (a <= 0.0) return vec4(0.0);
  vec3 cmy = 1.0 - clamp(t.rgb / a, 0.0, 1.0);
  float k = u_gcr ? min(min(cmy.r, cmy.g), cmy.b) : 0.0;
  vec3 p = k < 0.9999 ? (cmy - k) / (1.0 - k) : vec3(0.0);
  return vec4(p, k) * a;
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  float pad = u_pad * u_scale;
  vec2 avail = max(u_res - 2.0 * pad, vec2(1.0));
  float s = min(avail.x / u_imgRes.x, avail.y / u_imgRes.y);
  g_size = u_imgRes * s;
  g_origin = (u_res - g_size) * 0.5;

  float dc = plates(tex(px - u_offC * u_scale)).x;
  float dm = plates(tex(px - u_offM * u_scale)).y;
  float dy = plates(tex(px - u_offY * u_scale)).z;
  float dk = plates(tex(px - u_offK * u_scale)).w;
  float a0 = u_base ? tex(px).a : 0.0;

  float a = max(a0, max(max(dc, dm), max(dy, dk)));
  vec3 col = vec3(1.0);
  if (a > 0.0) {
    vec4 e = clamp(vec4(dc, dm, dy, dk) / a, 0.0, 1.0);
    col = vec3(1.0 - e.x, 1.0 - e.y, 1.0 - e.z) * (1.0 - e.w);
  }

  if (u_transparent) outColor = vec4(col, a);
  else outColor = vec4(mix(u_bg, col, a), 1.0);
}
`;

// ---------- motion ----------

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Direction (degrees) and distance factor for each plate. */
function plateDirs(p: Params): Record<Plate, { angle: number; amount: number }> {
  const a = num(p, "angle");
  const mode = str(p, "direction");
  const moveK = bool(p, "gcr") && bool(p, "moveK");
  if (mode === "line") {
    return {
      c: { angle: a, amount: 1 }, m: { angle: a, amount: -1 },
      y: { angle: a, amount: 0.5 }, k: { angle: a, amount: moveK ? -0.4 : 0 },
    };
  }
  if (mode === "random") {
    const rnd = mulberry32(Math.round(num(p, "seed")) * 7919 + 17);
    const pick = () => ({ angle: a + rnd() * 360, amount: 0.45 + 0.55 * rnd() });
    const c = pick(), m = pick(), y = pick(), k = pick();
    return { c, m, y, k: moveK ? { angle: k.angle, amount: k.amount * 0.6 } : { angle: 0, amount: 0 } };
  }
  // spread: cyan, magenta and yellow pull apart 120° from each other
  return {
    c: { angle: a, amount: 1 }, m: { angle: a + 120, amount: 1 },
    y: { angle: a + 240, amount: 1 }, k: { angle: a + 180, amount: moveK ? 0.6 : 0 },
  };
}

/** Timing of one loop, in seconds. */
function phases(p: Params) {
  const T = Math.max(0.2, num(p, "cycle"));
  const S = Math.min(Math.max(0.02, num(p, "snap")), T * 0.6);
  const H = Math.min(Math.max(0, num(p, "hold")), T - S - T * 0.1);
  const D = T - H - S;
  return { T, H, D, S };
}

/** How far out of register, 0 (in register) .. 1 (full drift). May go below 0 when bouncing. */
export function envelope(p: Params, time: number): number {
  const { T, H, D, S } = phases(p);
  const t = ((time % T) + T) % T;
  if (t < H) return 0;
  if (t < H + D) {
    const u = (t - H) / D;
    return 0.5 - 0.5 * Math.cos(Math.PI * u); // ease in-out
  }
  const s = Math.min(1, (t - H - D) / S);
  const waves = num(p, "bounce") * 3; // 0 = straight snap, 1 = 1.5 damped swings
  return (1 - s) * (1 - s) * Math.cos(Math.PI * s * waves);
}

const PHASE: Record<Plate, number> = { c: 0, m: 2.1, y: 4.2, k: 1.05 };

/** Each plate's offset at a moment, in design px (y down). */
export function plateOffsets(p: Params, time: number): Record<Plate, Vec> {
  const { T } = phases(p);
  const e = envelope(p, time);
  const drift = num(p, "drift");
  const wob = num(p, "wobble");
  const n = Math.max(1, Math.round(num(p, "wobbleCount")));
  const w = (2 * Math.PI * n * time) / T; // whole wobbles per loop, so it loops cleanly
  const dirs = plateDirs(p);
  const out = {} as Record<Plate, Vec>;
  for (const k of PLATES) {
    const { angle, amount } = dirs[k];
    if (amount === 0) { out[k] = [0, 0]; continue; }
    const r = (angle * Math.PI) / 180;
    const ux = Math.cos(r), uy = Math.sin(r);
    const along = drift * amount * e * (1 + 0.25 * wob * Math.cos(w + PHASE[k]));
    const side = drift * Math.abs(amount) * e * 0.45 * wob * Math.sin(w + PHASE[k]);
    out[k] = [ux * along - uy * side, uy * along + ux * side];
  }
  return out;
}

// ---------- plates as images, for the CSS snippet ----------

const INK: Record<Plate, [number, number, number]> = {
  c: [0, 255, 255], m: [255, 0, 255], y: [255, 255, 0], k: [0, 0, 0],
};

/** Splits an image (straight, not premultiplied, RGBA) into a white base and one image per ink. */
export function separate(src: RGBA, gcr: boolean): Record<"base" | Plate, RGBA> {
  const { width, height, data } = src;
  const n = width * height;
  const mk = () => ({ width, height, data: new Uint8ClampedArray(n * 4) });
  const out = { base: mk(), c: mk(), m: mk(), y: mk(), k: mk() };
  for (const k of PLATES) {
    const d = out[k].data, [r, g, b] = INK[k];
    for (let i = 0; i < n; i++) { d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; }
  }
  const base = out.base.data;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const a = data[o + 3] / 255;
    base[o] = base[o + 1] = base[o + 2] = 255;
    base[o + 3] = data[o + 3];
    if (a === 0) continue;
    const c = 1 - data[o] / 255, m = 1 - data[o + 1] / 255, y = 1 - data[o + 2] / 255;
    const k = gcr ? Math.min(c, m, y) : 0;
    const f = k < 0.9999 ? 1 / (1 - k) : 0;
    out.c.data[o + 3] = Math.round((c - k) * f * a * 255);
    out.m.data[o + 3] = Math.round((m - k) * f * a * 255);
    out.y.data[o + 3] = Math.round((y - k) * f * a * 255);
    out.k.data[o + 3] = Math.round(k * a * 255);
  }
  return out;
}

const PLATE_NAME: Record<Plate, string> = { c: "cyan", m: "magenta", y: "yellow", k: "black" };

function usedImages(p: Params): string[] {
  const keys: string[] = [];
  if (bool(p, "base")) keys.push("base");
  keys.push("c", "m", "y");
  if (bool(p, "gcr")) keys.push("k");
  return keys;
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

export const offRegister: EffectDef = {
  id: "offregister",
  name: "Off-Register wobble",
  blurb: "Splits the image into cyan, magenta, yellow and black print plates that drift apart, wobble and snap back into register.",
  controls: [
    { kind: "section", label: "Drift" },
    { kind: "slider", key: "drift", label: "Drift amount", min: 0, max: 40, step: 0.5, unit: "px" },
    {
      kind: "select", key: "direction", label: "How the plates move", options: [
        { value: "spread", label: "Spread apart, each color its own way" },
        { value: "line", label: "Slide along one line, like a slipped sheet" },
        { value: "random", label: "Random directions" },
      ],
    },
    { kind: "slider", key: "angle", label: "Direction", min: 0, max: 360, step: 5, unit: "°" },
    { kind: "slider", key: "seed", label: "Shuffle directions", min: 1, max: 50, step: 1, showIf: "direction=random" },
    { kind: "slider", key: "wobble", label: "Wobble", min: 0, max: 1, step: 0.05 },
    { kind: "slider", key: "wobbleCount", label: "Wobbles per loop", min: 1, max: 8, step: 1 },
    { kind: "section", label: "Timing" },
    { kind: "slider", key: "cycle", label: "Loop length", min: 0.5, max: 8, step: 0.1, unit: "s" },
    { kind: "slider", key: "hold", label: "Hold in register", min: 0, max: 6, step: 0.05, unit: "s" },
    { kind: "slider", key: "snap", label: "Snap-back time", min: 0.04, max: 1.5, step: 0.01, unit: "s" },
    { kind: "slider", key: "bounce", label: "Snap bounce", min: 0, max: 1, step: 0.05 },
    { kind: "section", label: "Plates" },
    { kind: "toggle", key: "gcr", label: "Black on its own plate" },
    { kind: "toggle", key: "moveK", label: "Black plate moves too", showIf: "gcr" },
    { kind: "toggle", key: "base", label: "White base stays put" },
    { kind: "slider", key: "pad", label: "Margin", min: 0, max: 80, step: 1, unit: "px" },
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
    drift: 8, direction: "spread", angle: 30, seed: 7, wobble: 0.35, wobbleCount: 2,
    cycle: 2.4, hold: 0.8, snap: 0.16, bounce: 0.45,
    gcr: true, moveK: false, base: true, pad: 12,
    bg: "black", bgCustom: "#f4ecd8",
  },
  presets: [
    { name: "Oh! Signs logo", params: {} },
    { name: "Gentle breathe", params: { drift: 4, wobble: 0.15, cycle: 3.2, hold: 0.6, snap: 0.9, bounce: 0 } },
    { name: "Hard jolt", params: { drift: 16, pad: 20, wobble: 0.1, cycle: 1.8, hold: 0.9, snap: 0.07, bounce: 0.7 } },
    { name: "Slipped sheet", params: { direction: "line", angle: 0, drift: 10, wobble: 0.2, snap: 0.12, bounce: 0.5 } },
    { name: "Jittery press", params: { direction: "random", drift: 6, wobble: 1, wobbleCount: 6, hold: 0.2, snap: 0.2, bounce: 0.3 } },
    { name: "Whole sheet shakes", params: { moveK: true, drift: 7, wobble: 0.6, wobbleCount: 4, bounce: 0.6 } },
  ],
  loopSeconds(p) { return phases(p).T; },
  fragment: FRAG,
  uniforms(p, ctx) {
    const o = plateOffsets(p, ctx.time);
    return {
      u_offC: o.c, u_offM: o.m, u_offY: o.y, u_offK: o.k,
      u_pad: num(p, "pad"),
      u_base: bool(p, "base"),
      u_gcr: bool(p, "gcr"),
      u_bg: hexToRgb(bgColor(p)),
    };
  },
  snippetImages: {
    names: (p) => usedImages(p).map((k) => ({ key: k, suffix: k === "base" ? "white-base" : PLATE_NAME[k as Plate] })),
    cacheKey: (p) => `gcr:${bool(p, "gcr")}`,
    make: (src, p) => separate(src, bool(p, "gcr")),
  },
  css(p, o) {
    const c = o.className;
    const W = Math.round(o.width), H = Math.round(o.height);
    const pad = Math.max(0, Math.min(num(p, "pad"), W / 2 - 1, H / 2 - 1));
    const boxW = W - 2 * pad, boxH = H - 2 * pad;
    const T = phases(p).T;
    const img = (k: string) => (o.images?.[k] ?? "").replace(/["\\\n]/g, "");
    const keys = usedImages(p).filter((k) => k !== "base");

    // Sample the motion so the snippet moves exactly like the preview.
    const steps = Math.max(24, Math.min(150, Math.round(T * 40)));
    const frames = (k: Plate) => {
      const pts: { at: number; x: number; y: number }[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * T;
        const [x, y] = plateOffsets(p, i === steps ? 0 : t)[k];
        pts.push({ at: (i / steps) * 100, x: (x / boxW) * 100, y: (y / boxH) * 100 });
      }
      // Drop points that sit between two identical ones (the held part).
      const same = (a: typeof pts[0], b: typeof pts[0]) => Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4;
      const kept = pts.filter((pt, i) => i === 0 || i === pts.length - 1 || !(same(pt, pts[i - 1]) && same(pt, pts[i + 1])));
      return kept.map((pt) => `  ${r3(pt.at)}% { transform: translate(${r3(pt.x)}%, ${r3(pt.y)}%); }`).join("\n");
    };
    const moving = keys.filter((k) => {
      const d = plateDirs(p)[k as Plate];
      return d.amount !== 0 && num(p, "drift") > 0;
    }) as Plate[];

    const layers = [
      ...(bool(p, "base") ? [`  <i class="${c}__plate ${c}__base"></i>`] : []),
      ...keys.map((k) => `  <i class="${c}__plate ${c}__${k}"></i>`),
    ].join("\n");

    return `<style>
/* ${o.alt || "Image"}: Off-Register wobble, made with tools.ohsigns.shop/effects.
   The background is see-through, so it sits on whatever is behind it. */
.${c} {
  position: relative;
  width: min(100%, ${W}px);
  aspect-ratio: ${W} / ${H};
  isolation: isolate;
}
.${c}__plate {
  position: absolute;
  top: ${r3((pad / H) * 100)}%;
  bottom: ${r3((pad / H) * 100)}%;
  left: ${r3((pad / W) * 100)}%;
  right: ${r3((pad / W) * 100)}%;
  background: center / contain no-repeat;
  mix-blend-mode: multiply;
  animation: ${r3(T)}s linear infinite;
}
${bool(p, "base") ? `.${c}__base { background-image: url("${img("base")}"); mix-blend-mode: normal; }\n` : ""}${keys.map((k) => `.${c}__${k} { background-image: url("${img(k)}");${moving.includes(k as Plate) ? ` animation-name: ${c}-${k};` : ""} }`).join("\n")}
${moving.map((k) => `@keyframes ${c}-${k} {\n${frames(k)}\n}`).join("\n")}
@media (prefers-reduced-motion: reduce) {
  .${c}__plate { animation: none; }
}
</style>
<div class="${c}" role="img" aria-label="${escapeAttr(o.alt)}">
${layers}
</div>`;
  },
};

function escapeAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
