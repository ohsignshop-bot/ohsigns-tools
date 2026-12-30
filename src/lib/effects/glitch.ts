import { hexToRgb, num, str, type EffectDef, type Params, type RGBA } from "./types";

// Glitch / RGB split.
//
// Most of the loop the image sits still. A few times per loop it "jolts" like a bad
// signal: for a fraction of a second its red, green and blue channels tear apart
// sideways, a few horizontal slices jump left or right, and the whole picture
// shakes. Inside a jolt the values jump in steps (a few per second), not smoothly,
// and some steps snap back clean, so it flickers.
//
// Everything random comes from the "Shuffle" seed, so the preview, the PNG / video /
// GIF exports and the CSS snippet all show the same jolts at the same moments.
//
// Model, per output pixel (premultiplied samples of the image):
//   p        = pixel - shake, then moved by the tear of the slice it sits in
//   R, G, B  = samples at p - split, p (or p + split for red / cyan), p + split
//   P        = (R.r, G.g, B.b)          color light in each channel
//   A        = (R.a, G.a, B.a)          coverage in each channel
//   a        = max(A)
//   light:   rgb = P / a                missing channels read as black (red, green, blue fringes)
//   ink:     rgb = (P + a - A) / a      missing channels read as white (cyan, magenta, yellow fringes)
// When the split is zero all samples match, so the result is the original image.

type Vec = [number, number];
export const MAX_SLICES = 8;

export type Slice = { lo: number; hi: number; shift: number };
/** What the picture looks like at one moment. Distances in design px, y down. */
export type GlitchState = { split: Vec; shake: Vec; slices: Slice[] };
type Step = { start: number; end: number; state: GlitchState };

const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform vec2 u_res;
uniform float u_scale;
uniform vec2 u_imgRes;
uniform bool u_transparent;

uniform vec2 u_split;      // red channel offset, design px, y down
uniform vec2 u_shake;      // whole picture offset, design px
uniform vec2 u_axis;       // (1,0) sideways, (0,1) up and down
uniform bool u_redCyan;    // green moves with blue
uniform vec4 u_slices[${MAX_SLICES}]; // (from, to) as a share of the image, tear in design px
uniform float u_sliceCount;
uniform bool u_ink;
uniform float u_pad;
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

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  float pad = u_pad * u_scale;
  vec2 avail = max(u_res - 2.0 * pad, vec2(1.0));
  float s = min(avail.x / u_imgRes.x, avail.y / u_imgRes.y);
  g_size = u_imgRes * s;
  g_origin = (u_res - g_size) * 0.5;

  vec2 p = px - u_shake * u_scale;

  // Which torn slice this pixel is in. Slices are bands across the tear direction.
  vec2 rel = (p - g_origin) / g_size;
  float band = dot(rel, u_axis.yx);
  float tear = 0.0;
  for (int i = 0; i < ${MAX_SLICES}; i++) {
    if (float(i) >= u_sliceCount) break;
    vec4 sl = u_slices[i];
    if (band >= sl.x && band < sl.y) tear = sl.z;
  }
  p -= u_axis * tear * u_scale;

  vec2 o = u_split * u_scale;
  vec4 sr = tex(p - o);
  vec4 sb = tex(p + o);
  vec4 sg = u_redCyan ? sb : tex(p);

  vec3 P = vec3(sr.r, sg.g, sb.b);
  vec3 A = vec3(sr.a, sg.a, sb.a);
  float a = max(A.r, max(A.g, A.b));
  vec3 col = vec3(0.0);
  if (a > 0.0) col = clamp(u_ink ? (P + a - A) / a : P / a, 0.0, 1.0);

  if (u_transparent) outColor = vec4(col, a);
  else outColor = vec4(mix(u_bg, col, a), 1.0);
}
`;

// ---------- timeline ----------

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

function axis(p: Params): Vec {
  return str(p, "direction") === "updown" ? [0, 1] : [1, 0];
}
function sliceCount(p: Params) {
  return Math.max(0, Math.min(MAX_SLICES, Math.round(num(p, "slices"))));
}
function loopLength(p: Params) {
  return Math.max(0.3, num(p, "cycle"));
}

/**
 * The calm state between jolts: no tears, only the resting split. The slices sit flat
 * past the bottom edge, so in the snippet one strip holds the whole picture and there
 * are no seams while it rests.
 */
export function restState(p: Params): GlitchState {
  const [ax, ay] = axis(p);
  const r = num(p, "rest");
  const n = sliceCount(p);
  return {
    split: [ax * r, ay * r],
    shake: [0, 0],
    slices: Array.from({ length: n }, () => ({ lo: 3, hi: 3, shift: 0 })),
  };
}

const cache = new WeakMap<Params, Step[]>();

/** Every glitched step in one loop, in time order. Outside these the picture is at rest. */
export function steps(p: Params): Step[] {
  const hit = cache.get(p);
  if (hit) return hit;
  const T = loopLength(p);
  const N = Math.max(1, Math.round(num(p, "jolts")));
  const slot = T / N;
  const L = Math.min(Math.max(0.02, num(p, "joltLen")), slot * 0.9);
  const fps = Math.max(1, num(p, "fps"));
  const stepLen = 1 / fps;
  const [ax, ay] = axis(p);
  const n = sliceCount(p);
  const zone = n > 0 ? 1 / n : 1;
  const split = num(p, "split");
  const tear = num(p, "tear");
  const shake = num(p, "shake");
  const thick = Math.max(0.005, num(p, "sliceH") / 100);
  const flicker = Math.max(0, Math.min(0.95, num(p, "flicker")));
  const rest = restState(p);
  const rnd = mulberry32(Math.round(num(p, "seed")) * 7919 + 131);
  const sign = () => (rnd() < 0.5 ? -1 : 1);

  const out: Step[] = [];
  for (let i = 0; i < N; i++) {
    const start = i * slot + rnd() * (slot - L);
    const count = Math.max(1, Math.ceil(L * fps - 1e-6));
    for (let k = 0; k < count; k++) {
      const s0 = start + k * stepLen;
      const s1 = Math.min(start + (k + 1) * stepLen, start + L);
      // Always draw the same number of random values per step, so changing one
      // setting doesn't reshuffle the rest of the loop more than it has to.
      const clean = k > 0 && rnd() < flicker;
      const sAmt = split * (0.45 + 0.55 * rnd()) * sign() + num(p, "rest");
      const sCross = split * 0.2 * (rnd() * 2 - 1);
      const kx = shake * (rnd() * 2 - 1), ky = shake * 0.5 * (rnd() * 2 - 1);
      const slices: Slice[] = [];
      for (let j = 0; j < n; j++) {
        const skip = rnd() < 0.2;
        const h = Math.min(zone * 0.9, thick * (0.5 + rnd()));
        const lo = j * zone + rnd() * (zone - h);
        const sh = tear * (0.35 + 0.65 * rnd()) * sign();
        slices.push(skip ? { lo: j * zone, hi: j * zone, shift: 0 } : { lo, hi: lo + h, shift: sh });
      }
      if (clean) { out.push({ start: s0, end: s1, state: rest }); continue; }
      out.push({
        start: s0, end: s1,
        state: {
          // along the split axis, plus a little across it
          split: [ax * sAmt - ay * sCross, ay * sAmt + ax * sCross],
          shake: [ax * kx - ay * ky, ay * kx + ax * ky],
          slices,
        },
      });
    }
  }
  cache.set(p, out);
  return out;
}

/** The picture's state at a moment in the loop. */
export function stateAt(p: Params, time: number): GlitchState {
  const T = loopLength(p);
  const t = ((time % T) + T) % T;
  for (const s of steps(p)) if (t >= s.start && t < s.end) return s.state;
  return restState(p);
}

// ---------- channel images, for the CSS snippet ----------

type Channel = "r" | "g" | "b" | "gb";
const CH_NAME: Record<Channel, string> = { r: "red", g: "green", b: "blue", gb: "cyan" };

function channels(p: Params): Channel[] {
  return str(p, "channels") === "redcyan" ? ["r", "gb"] : ["r", "g", "b"];
}

/** One image per color channel. Light: the channel's own color on black. Ink: on white. */
export function splitChannels(src: RGBA, which: Channel[], ink: boolean): Record<string, RGBA> {
  const { width, height, data } = src;
  const n = width * height;
  const fill = ink ? 255 : 0;
  const out: Record<string, RGBA> = {};
  for (const ch of which) {
    const d = new Uint8ClampedArray(n * 4);
    const keep = [ch === "r", ch === "g" || ch === "gb", ch === "b" || ch === "gb"];
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      d[o] = keep[0] ? data[o] : fill;
      d[o + 1] = keep[1] ? data[o + 1] : fill;
      d[o + 2] = keep[2] ? data[o + 2] : fill;
      d[o + 3] = data[o + 3];
    }
    out[ch] = { width, height, data: d };
  }
  return out;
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

export const glitch: EffectDef = {
  id: "glitch",
  name: "Glitch / RGB split",
  blurb: "Quick jolts like a bad signal: the red, green and blue channels tear apart sideways, slices of the image jump, then it snaps back clean.",
  controls: [
    { kind: "section", label: "Color split" },
    { kind: "slider", key: "split", label: "Split distance", min: 0, max: 40, step: 0.5, unit: "px" },
    {
      kind: "select", key: "channels", label: "Colors that split", options: [
        { value: "rgb", label: "Red one way, blue the other" },
        { value: "redcyan", label: "Red and cyan, like 3D glasses" },
      ],
    },
    {
      kind: "select", key: "direction", label: "Direction", options: [
        { value: "sideways", label: "Sideways" },
        { value: "updown", label: "Up and down" },
      ],
    },
    { kind: "slider", key: "rest", label: "Split between jolts", min: 0, max: 10, step: 0.5, unit: "px" },
    { kind: "section", label: "Tearing" },
    { kind: "slider", key: "slices", label: "Torn slices", min: 0, max: MAX_SLICES, step: 1 },
    { kind: "slider", key: "sliceH", label: "Slice thickness", min: 2, max: 30, step: 1, unit: "%" },
    { kind: "slider", key: "tear", label: "Tear distance", min: 0, max: 80, step: 1, unit: "px" },
    { kind: "slider", key: "shake", label: "Shake", min: 0, max: 20, step: 0.5, unit: "px" },
    { kind: "section", label: "Timing" },
    { kind: "slider", key: "cycle", label: "Loop length", min: 0.5, max: 8, step: 0.1, unit: "s" },
    { kind: "slider", key: "jolts", label: "Jolts per loop", min: 1, max: 6, step: 1 },
    { kind: "slider", key: "joltLen", label: "Jolt length", min: 0.05, max: 1.5, step: 0.01, unit: "s" },
    { kind: "slider", key: "fps", label: "Jumps per second", min: 4, max: 30, step: 1 },
    { kind: "slider", key: "flicker", label: "Clean flashes in a jolt", min: 0, max: 0.8, step: 0.05 },
    { kind: "slider", key: "seed", label: "Shuffle", min: 1, max: 50, step: 1 },
    { kind: "section", label: "Look" },
    {
      kind: "select", key: "fringe", label: "Fringe colors (see-through exports and snippet)", options: [
        { value: "light", label: "Red, green, blue: for dark pages" },
        { value: "ink", label: "Cyan, magenta, yellow: for light pages" },
      ],
    },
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
    split: 9, channels: "rgb", direction: "sideways", rest: 0,
    slices: 3, sliceH: 12, tear: 18, shake: 3,
    cycle: 3, jolts: 2, joltLen: 0.35, fps: 12, flicker: 0.25, seed: 3,
    fringe: "light", pad: 24,
    bg: "black", bgCustom: "#f4ecd8",
  },
  presets: [
    { name: "Oh! Signs logo", params: {} },
    { name: "Quick blip", params: { split: 5, slices: 2, tear: 10, shake: 1.5, jolts: 1, joltLen: 0.18, cycle: 2.5, flicker: 0 } },
    { name: "Bad VHS", params: { split: 14, rest: 1.5, slices: 7, sliceH: 5, tear: 40, shake: 4, jolts: 3, joltLen: 0.55, fps: 18, flicker: 0.35, pad: 40 } },
    { name: "3D glasses", params: { channels: "redcyan", split: 8, rest: 3, slices: 0, shake: 2, jolts: 2, joltLen: 0.3 } },
    { name: "Vertical tear", params: { direction: "updown", slices: 5, sliceH: 7, tear: 26 } },
    { name: "For light pages", params: { fringe: "ink", bg: "white" } },
  ],
  loopSeconds(p) { return loopLength(p); },
  fragment: FRAG,
  uniforms(p, ctx) {
    const s = stateAt(p, ctx.time);
    const sl = new Float32Array(MAX_SLICES * 4);
    s.slices.forEach((x, i) => { sl[i * 4] = x.lo; sl[i * 4 + 1] = x.hi; sl[i * 4 + 2] = x.shift; });
    return {
      u_split: s.split,
      u_shake: s.shake,
      u_axis: axis(p),
      u_redCyan: str(p, "channels") === "redcyan",
      u_slices: sl,
      u_sliceCount: s.slices.length,
      u_ink: str(p, "fringe") === "ink",
      u_pad: num(p, "pad"),
      u_bg: hexToRgb(bgColor(p)),
    };
  },
  snippetImages: {
    noun: "color channel images",
    names: (p) => channels(p).map((k) => ({ key: k, suffix: CH_NAME[k] })),
    cacheKey: (p) => `${str(p, "channels")}|${str(p, "fringe")}`,
    make: (src, p) => splitChannels(src, channels(p), str(p, "fringe") === "ink"),
  },
  css(p, o) {
    const c = o.className;
    const W = Math.round(o.width), H = Math.round(o.height);
    const pad = Math.max(0, Math.min(num(p, "pad"), W / 2 - 1, H / 2 - 1));
    // The image's own box, fitted inside the margin like the preview does.
    const fit = Math.min((W - 2 * pad) / W, (H - 2 * pad) / H);
    const bw = W * fit, bh = H * fit;
    const bx = (W - bw) / 2, by = (H - bh) / 2;
    const T = loopLength(p);
    const ink = str(p, "fringe") === "ink";
    const ups = str(p, "direction") === "updown";
    const chs = channels(p);
    const n = sliceCount(p);
    const img = (k: string) => (o.images?.[k] ?? "").replace(/["\\\n]/g, "");

    // Moments where something changes, and the state from each one on.
    const marks = new Set<number>([0]);
    for (const s of steps(p)) { marks.add(s.start); if (s.end < T) marks.add(s.end); }
    const byPct = new Map<number, GlitchState>();
    for (const t of [...marks].sort((a, b) => a - b)) byPct.set(r3((t / T) * 100), stateAt(p, t));
    const times = [...byPct.keys()];
    const states = [...byPct.values()];
    const rest = restState(p);

    /** Keyframes holding each value until the next change, dropping repeats. */
    const frames = (name: string, value: (s: GlitchState) => string) => {
      const rows: string[] = [];
      let last = "";
      times.forEach((pc, i) => {
        const v = value(states[i]);
        if (v === last) return;
        rows.push(`  ${pc}% { ${v} }`);
        last = v;
      });
      if (rows.length <= 1) return "";
      rows.push(`  100% { ${value(states[0])} }`);
      return `@keyframes ${c}-${name} {\n${rows.join("\n")}\n}`;
    };
    const tr = (x: number, y: number, w: number, h: number) => `transform: translate(${r3((x / w) * 100)}%, ${r3((y / h) * 100)}%);`;

    // Strips that tile the image: gap, slice, gap, slice, ..., gap. Each holds the
    // channel layers; a slice strip moves its content by the tear distance.
    const stripBounds = (s: GlitchState, k: number): [number, number] => {
      const sl = s.slices;
      if (k % 2 === 1) { const x = sl[(k - 1) / 2]; return [x.lo, x.hi]; }
      const j = k / 2;
      const lo = j === 0 ? -2 : sl[j - 1].hi;
      const hi = j === n ? 3 : sl[j].lo;
      return [lo, Math.max(lo, hi)];
    };
    const clip = (lo: number, hi: number) => {
      // An empty strip is a zero-height band at the bottom, so the two insets never add past 100%.
      const a = hi > lo ? `${r3(lo * 100)}%` : "100%", b = hi > lo ? `${r3((1 - hi) * 100)}%` : "0%";
      const v = ups ? `inset(-200% ${b} -200% ${a})` : `inset(${a} -200% ${b} -200%)`;
      return `-webkit-clip-path: ${v}; clip-path: ${v};`;
    };
    const stripCount = 2 * n + 1;

    const keyframes: string[] = [];
    const animated = new Map<string, string>(); // css selector → animation-name
    const add = (sel: string, name: string, kf: string) => { if (kf) { keyframes.push(kf); animated.set(sel, `${c}-${name}`); } };

    add(`.${c}__shake`, "shake", frames("shake", (s) => tr(s.shake[0], s.shake[1], W, H)));
    // Red goes one way, blue (or cyan) the other, green stays.
    const chOff = (ch: Channel, s: GlitchState): Vec => ch === "r" ? s.split : ch === "g" ? [0, 0] : [-s.split[0], -s.split[1]];
    for (const ch of chs) add(`.${c}__${ch}`, `ch-${ch}`, frames(`ch-${ch}`, (s) => { const [x, y] = chOff(ch, s); return tr(x, y, bw, bh); }));
    for (let k = 0; k < stripCount; k++) {
      add(`.${c}__s${k}`, `clip-${k}`, frames(`clip-${k}`, (s) => { const [lo, hi] = stripBounds(s, k); return clip(lo, hi); }));
      if (k % 2 === 1) {
        const j = (k - 1) / 2;
        add(`.${c}__t${k}`, `tear-${k}`, frames(`tear-${k}`, (s) => {
          const d = s.slices[j].shift;
          return ups ? tr(0, d, bw, bh) : tr(d, 0, bw, bh);
        }));
      }
    }
    // The calm state, used where nothing animates and with reduced motion.
    const statics = [
      ...Array.from({ length: stripCount }, (_, k) => { const [lo, hi] = stripBounds(rest, k); return `.${c}__s${k} { ${clip(lo, hi)} }`; }),
      ...chs.map((ch) => { const [x, y] = chOff(ch, rest); return x || y ? `.${c}__${ch} { ${tr(x, y, bw, bh)} }` : ""; }),
    ].filter(Boolean).join("\n");

    const layer = chs.map((ch) => `<i class="${c}__ch ${c}__${ch}"></i>`).join("");
    const strips = Array.from({ length: stripCount }, (_, k) =>
      `    <div class="${c}__strip ${c}__s${k}"><div class="${c}__tear ${c}__t${k}">${layer}</div></div>`).join("\n");

    const anim = `${r3(T)}s infinite steps(1, end)`;
    const rules = [...animated.entries()].map(([sel, name]) => `${sel} { animation: ${name} ${anim}; }`).join("\n");
    const blend = ink ? "multiply" : "screen";

    return `<style>
/* ${o.alt || "Image"}: Glitch / RGB split, made with tools.ohsigns.shop/effects.
   The background is see-through. Fringes are ${ink ? "cyan, magenta and yellow, for light pages" : "red, green and blue, for dark pages"}. */
.${c} {
  position: relative;
  width: min(100%, ${W}px);
  aspect-ratio: ${W} / ${H};
  overflow: hidden;
}
.${c}__shake { position: absolute; inset: 0; }
.${c}__strip {
  position: absolute;
  left: ${r3((bx / W) * 100)}%;
  top: ${r3((by / H) * 100)}%;
  width: ${r3((bw / W) * 100)}%;
  height: ${r3((bh / H) * 100)}%;
}
.${c}__tear { position: absolute; inset: 0; isolation: isolate; }
.${c}__ch {
  position: absolute;
  inset: 0;
  background: center / 100% 100% no-repeat;
  mix-blend-mode: ${blend};
}
.${c}__ch:first-child { mix-blend-mode: normal; }
${chs.map((ch) => `.${c}__${ch} { background-image: url("${img(ch)}"); }`).join("\n")}
${statics}
${rules}
${keyframes.join("\n")}
@media (prefers-reduced-motion: reduce) {
  .${c} * { animation: none !important; }
}
</style>
<div class="${c}" role="img" aria-label="${escapeAttr(o.alt)}">
  <div class="${c}__shake">
${strips}
  </div>
</div>`;
  },
};
