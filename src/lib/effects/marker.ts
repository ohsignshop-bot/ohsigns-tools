import { hexToRgb, bool, num, str, type DataTexture, type EffectDef, type Params, type RGBA } from "./types";
import { strokeTimes, type StrokeOptions, type StrokeOrder } from "./strokes";

// Marker write-on.
//
// The lettering draws itself in, stroke by stroke, as if with a fat marker. A PNG has no
// pen strokes, so strokes.ts works them out from the ink's shape and makes a "time map":
// one number per pixel, the share of the drawing done when that pixel gets ink. Here the
// drawing's progress P runs from 0 to just past 1 and a pixel shows once P passes its
// number, so:
//   reveal = clamp((P - g) * K + 0.5, 0, 1)        g = the pixel's map value
//   tip    = clamp(1 - (P - g) / band, 0, 1)        the fresh ink just behind the front
// The tip is fresh ink: a lighter, shinier copy of the image's own colors, or one color,
// laid over the image at tipStr * tip and fading as the ink "dries". After the drawing
// P has passed every pixel by more than the band, so the held frame is exactly the image.
// The loop ends with a fade, a reverse "erase", or a cut back to empty.
//
// The CSS snippet is an inline SVG that does the same sums with filters on the map image,
// animated with SVG's own <animate> (no scripts), so it matches the preview.

/** Seconds of empty canvas before each drawing starts. */
const LEAD = 0.2;
/** Seconds the finished image fades out over, with end = fade. */
const FADE = 0.4;
/** The erase plays back at this share of the draw time. */
const ERASE_SHARE = 0.5;
/** Sharpness of the ink's front: 1 / (its width as a share of the drawing). One map level wide. */
const K = 255;
/** Wet-ink look: the image's own color made lighter, rgb * WET_GAIN + WET_LIFT. */
const WET_GAIN = 1.25;
const WET_LIFT = 0.15;

const ORDERS: StrokeOrder[] = ["ltr", "rtl", "ttb", "btt"];

const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform sampler2D u_map;   // time map: share of the drawing done when each pixel gets ink
uniform vec2 u_res;
uniform float u_scale;
uniform vec2 u_imgRes;
uniform bool u_transparent;

uniform float u_P;         // drawing progress
uniform float u_K;         // front sharpness
uniform float u_band;      // wet trail length, share of the drawing
uniform float u_tip;       // 0 none, 1 wet shine, 2 one color
uniform vec3 u_tipCol;
uniform float u_tipStr;
uniform float u_op;        // whole-image opacity (fade at the end)
uniform float u_pad;
uniform vec3 u_bg;
out vec4 outColor;

void main() {
  vec2 px2 = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  float pad = u_pad * u_scale;
  vec2 avail = max(u_res - 2.0 * pad, vec2(1.0));
  float sc = min(avail.x / u_imgRes.x, avail.y / u_imgRes.y);
  vec2 size = u_imgRes * sc;
  vec2 origin = (u_res - size) * 0.5;
  vec2 q = px2 - (origin + size * 0.5);
  vec2 uv = clamp(q / size + 0.5, 0.0, 1.0);

  // Image, with a ~1px soft edge. (Sampled outside any branch so mipmaps work.)
  vec2 e = size * 0.5 - abs(q);
  float edge = clamp(min(e.x, e.y) + 0.5, 0.0, 1.0);
  vec4 img = texture(u_img, uv) * edge;
  float g = texture(u_map, uv).r;

  float reveal = clamp((u_P - g) * u_K + 0.5, 0.0, 1.0);
  vec4 o = img;
  if (u_tip > 0.5) {
    float a = img.a;
    vec3 straight = a > 0.0 ? img.rgb / a : vec3(0.0);
    vec3 tc = u_tip < 1.5 ? clamp(straight * ${WET_GAIN.toFixed(3)} + ${WET_LIFT.toFixed(3)}, 0.0, 1.0) : u_tipCol;
    float s = u_tipStr * clamp(1.0 - (u_P - g) / u_band, 0.0, 1.0);
    o = vec4(tc * a * s, a * s) + img * (1.0 - a * s);
  }
  o *= reveal * u_op;

  if (u_transparent) outColor = o.a > 0.0 ? vec4(o.rgb / o.a, o.a) : vec4(0.0);
  else outColor = vec4(u_bg * (1.0 - o.a) + o.rgb, 1.0);
}
`;

// ---------- timing ----------

function drawTime(p: Params) { return Math.max(0.3, num(p, "draw")); }
function holdTime(p: Params) { return Math.max(0, num(p, "hold")); }
function endMode(p: Params): "fade" | "erase" | "cut" {
  const e = str(p, "end");
  return e === "erase" || e === "cut" ? e : "fade";
}
function endTime(p: Params) {
  const e = endMode(p);
  return e === "fade" ? FADE : e === "erase" ? ERASE_SHARE * drawTime(p) : 0;
}
function loopLength(p: Params) { return LEAD + drawTime(p) + holdTime(p) + endTime(p); }
function band(p: Params) { return Math.max(0.005, num(p, "tipLen") / 100); }

/** Progress before the drawing: below every ink pixel, above the always-shown paper (0). */
const P0 = 0.01;
/** Progress when done: past every pixel by more than the wet trail. */
function P1(p: Params) { return 1 + band(p) + 0.01; }

type Key = { at: number; P: number; op: number };

/** The loop as straight-line pieces of progress and opacity, times in seconds. */
function keys(p: Params): Key[] {
  const a = LEAD, b = a + drawTime(p), c = b + holdTime(p), T = loopLength(p), p1 = P1(p);
  const k: Key[] = [
    { at: 0, P: P0, op: 1 },
    { at: a, P: P0, op: 1 },
    { at: b, P: p1, op: 1 },
    { at: c, P: p1, op: 1 },
  ];
  const e = endMode(p);
  if (e === "fade") k.push({ at: T, P: p1, op: 0 });
  else if (e === "erase") k.push({ at: T, P: P0, op: 1 });
  else k.push({ at: T, P: p1, op: 1 });
  // Drop zero-length pieces (keep the later value).
  const out: Key[] = [];
  for (const x of k) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.at - x.at) < 1e-6) { if (out.length > 1) out[out.length - 1] = x; continue; }
    out.push(x);
  }
  return out;
}

export function stateAt(p: Params, t: number): { P: number; op: number } {
  const T = loopLength(p);
  const tt = ((t % T) + T) % T;
  const k = keys(p);
  for (let i = 1; i < k.length; i++) {
    if (tt <= k[i].at) {
      const f = (tt - k[i - 1].at) / Math.max(1e-6, k[i].at - k[i - 1].at);
      return { P: k[i - 1].P + (k[i].P - k[i - 1].P) * f, op: k[i - 1].op + (k[i].op - k[i - 1].op) * f };
    }
  }
  const last = k[k.length - 1];
  return { P: last.P, op: last.op };
}

// ---------- stroke map ----------

function strokeOptions(p: Params): StrokeOptions {
  const order = str(p, "order") as StrokeOrder;
  return {
    mode: str(p, "path") === "sweep" ? "sweep" : "trace",
    order: ORDERS.includes(order) ? order : "ltr",
    together: bool(p, "together"),
    gap: Math.max(0, num(p, "pause")) / drawTime(p),
  };
}
function mapKey(p: Params) {
  const o = strokeOptions(p);
  return `${o.mode}|${o.order}|${o.together ? 1 : 0}|${o.mode === "trace" ? o.gap.toFixed(3) : ""}`;
}
function makeMap(src: RGBA, p: Params): DataTexture {
  return strokeTimes(src, strokeOptions(p));
}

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
function tipMode(p: Params): 0 | 1 | 2 {
  const t = str(p, "tip");
  return t === "none" ? 0 : t === "color" ? 2 : 1;
}
function escapeAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
function safeColor(s: string) {
  return /^#[0-9a-f]{6}$/i.test(s.trim()) ? s.trim() : "#ffffff";
}

export const marker: EffectDef = {
  id: "marker",
  name: "Marker write-on",
  blurb: "Your lettering draws itself in, stroke by stroke, like a fat marker with wet ink at the tip. The strokes are traced from the image itself, so it works on any logo.",
  controls: [
    { kind: "section", label: "Drawing" },
    { kind: "slider", key: "draw", label: "Draw time (lower is faster)", min: 0.5, max: 8, step: 0.1, unit: "s" },
    {
      kind: "select", key: "path", label: "How it draws", options: [
        { value: "trace", label: "Follow the strokes" },
        { value: "sweep", label: "Straight sweep" },
      ],
    },
    {
      kind: "select", key: "order", label: "Stroke order", options: [
        { value: "ltr", label: "Left to right" },
        { value: "rtl", label: "Right to left" },
        { value: "ttb", label: "Top to bottom" },
        { value: "btt", label: "Bottom to top" },
      ],
    },
    { kind: "toggle", key: "together", label: "Draw every shape at once", showIf: "path=trace" },
    { kind: "slider", key: "pause", label: "Pause when the pen lifts", min: 0, max: 0.4, step: 0.01, unit: "s", showIf: "path=trace" },
    { kind: "slider", key: "hold", label: "Hold on the finished image", min: 0, max: 5, step: 0.1, unit: "s" },
    {
      kind: "select", key: "end", label: "Then", options: [
        { value: "fade", label: "Fade out" },
        { value: "erase", label: "Erase it in reverse" },
        { value: "cut", label: "Start over" },
      ],
    },
    { kind: "section", label: "Marker tip" },
    {
      kind: "select", key: "tip", label: "Tip look", options: [
        { value: "wet", label: "Wet ink shine" },
        { value: "color", label: "One color (paint marker)" },
        { value: "none", label: "No tip" },
      ],
    },
    { kind: "color", key: "tipColor", label: "Tip color", showIf: "tip=color" },
    { kind: "slider", key: "tipLen", label: "Wet trail length (share of the drawing)", min: 1, max: 20, step: 0.5, unit: "%", showIf: "tip!=none" },
    { kind: "slider", key: "tipStr", label: "Tip strength", min: 0, max: 1, step: 0.01, showIf: "tip!=none" },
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
    draw: 2.4, path: "trace", order: "ltr", together: false, pause: 0.06,
    hold: 1.5, end: "fade",
    tip: "wet", tipColor: "#ffffff", tipLen: 5, tipStr: 0.7,
    pad: 16,
    bg: "black", bgCustom: "#1a1420",
  },
  presets: [
    { name: "Oh! Signs logo", params: {} },
    { name: "Quick tag", params: { draw: 1.2, pause: 0.02, hold: 1 } },
    { name: "Slow signature", params: { draw: 4.5, pause: 0.12, hold: 2.2, tipLen: 4 } },
    { name: "Paint marker", params: { tip: "color", tipColor: "#ffffff", tipStr: 0.9, tipLen: 3 } },
    { name: "All at once", params: { together: true, draw: 1.6 } },
    { name: "Erase and redraw", params: { end: "erase", hold: 1 } },
    { name: "Top to bottom", params: { order: "ttb" } },
    { name: "Straight sweep", params: { path: "sweep", draw: 1.4, tipLen: 8 } },
  ],
  loopSeconds(p) { return loopLength(p); },
  fragment: FRAG,
  textures: {
    cacheKey: mapKey,
    make: (src, p) => ({ map: makeMap(src, p) }),
  },
  snippetImages: {
    noun: "stroke map image",
    names: () => [{ key: "map", suffix: "stroke-map" }],
    cacheKey: mapKey,
    make(src, p) {
      const m = makeMap(src, p);
      const data = new Uint8ClampedArray(m.width * m.height * 4);
      for (let i = 0; i < m.width * m.height; i++) {
        const v = Math.round(Math.min(1, Math.max(0, m.data[i])) * 255);
        data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v;
        data[i * 4 + 3] = 255;
      }
      return { map: { width: m.width, height: m.height, data } };
    },
  },
  uniforms(p, ctx) {
    const st = stateAt(p, ctx.time);
    return {
      u_P: st.P,
      u_K: K,
      u_band: band(p),
      u_tip: tipMode(p),
      u_tipCol: hexToRgb(safeColor(str(p, "tipColor"))),
      u_tipStr: Math.max(0, Math.min(1, num(p, "tipStr"))),
      u_op: st.op,
      u_pad: num(p, "pad"),
      u_bg: hexToRgb(bgColor(p)),
    };
  },
  css(p, o) {
    const c = o.className;
    const W = Math.round(o.width), H = Math.round(o.height);
    const pad = Math.max(0, Math.min(num(p, "pad"), W / 2 - 1, H / 2 - 1));
    const fit = Math.min((W - 2 * pad) / W, (H - 2 * pad) / H);
    const bw = r3(W * fit), bh = r3(H * fit);
    const bx = r3((W - bw) / 2), by = r3((H - bh) / 2);
    const url = escapeAttr(o.imageUrl.replace(/["\\\n]/g, ""));
    const mapUrl = escapeAttr((o.images?.map ?? "").replace(/["\\\n]/g, ""));
    const T = loopLength(p);
    const k = keys(p);
    const bd = band(p);
    const tip = tipMode(p);
    const tipStr = r3(Math.max(0, Math.min(1, num(p, "tipStr"))));
    const keyTimes = k.map((x) => r4(x.at / T)).join(";");
    // reveal = clamp(-K g + (K P + 0.5)); tip = clamp(g / band + (1 - P / band)).
    const revVals = k.map((x) => r3(K * x.P + 0.5)).join(";");
    const tipVals = k.map((x) => r4(1 - x.P / bd)).join(";");
    const fades = endMode(p) === "fade";
    const opVals = k.map((x) => r3(x.op)).join(";");
    const anim = (attr: string, values: string) =>
      `<animate attributeName="${attr}" dur="${r3(T)}s" repeatCount="indefinite" calcMode="linear" keyTimes="${keyTimes}" values="${values}"/>`;
    const box = `x="${bx}" y="${by}" width="${bw}" height="${bh}"`;
    // Moves the map's gray value into alpha, so the masks don't depend on how a browser weighs colors.
    const toAlpha = `<feColorMatrix type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0"/>`;
    const tipFilter = tip === 1
      ? `<filter id="${c}-wet" color-interpolation-filters="sRGB">
      <feComponentTransfer>
        <feFuncR type="linear" slope="${WET_GAIN}" intercept="${WET_LIFT}"/>
        <feFuncG type="linear" slope="${WET_GAIN}" intercept="${WET_LIFT}"/>
        <feFuncB type="linear" slope="${WET_GAIN}" intercept="${WET_LIFT}"/>
      </feComponentTransfer>
    </filter>`
      : `<filter id="${c}-wet" color-interpolation-filters="sRGB">
      <feFlood flood-color="${safeColor(str(p, "tipColor"))}"/>
      <feComposite in2="SourceAlpha" operator="in"/>
    </filter>`;

    return `<style>
/* ${(o.alt || "Image").replace(/\*\//g, "")}: Marker write-on, made with tools.ohsigns.shop/effects.
   An inline SVG animated with SVG's own <animate>, so no scripts. The background is
   see-through: only the ink shows. The ${o.images?.map?.startsWith("data:") ? "embedded gray" : "gray"} "stroke map" image says when each
   pixel gets ink (dark = early). */
.${c} {
  width: min(100%, ${W}px);
  aspect-ratio: ${W} / ${H};
}
.${c} > svg { display: block; width: 100%; height: 100%; }
@media (prefers-reduced-motion: reduce) {
  .${c}__ink { mask: none !important; }
  .${c}__fade { opacity: 1 !important; }
  .${c}__tip { display: none; }
}
</style>
<div class="${c}" role="img" aria-label="${escapeAttr(o.alt)}">
  <svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
    <defs>
      <image id="${c}-img" ${box} preserveAspectRatio="none" href="${url}"/>
      <image id="${c}-map" ${box} preserveAspectRatio="none" href="${mapUrl}"/>
      <filter id="${c}-rev" color-interpolation-filters="sRGB">
        ${toAlpha}
        <feComponentTransfer>
          <feFuncA type="linear" slope="${-K}" intercept="${r3(K * k[0].P + 0.5)}">${anim("intercept", revVals)}</feFuncA>
        </feComponentTransfer>
      </filter>
      <mask id="${c}-m" mask-type="alpha" style="mask-type: alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}">
        <use href="#${c}-map" filter="url(#${c}-rev)"/>
      </mask>${tip ? `
      <filter id="${c}-tipf" color-interpolation-filters="sRGB">
        ${toAlpha}
        <feComponentTransfer>
          <feFuncA type="linear" slope="${r4(1 / bd)}" intercept="${r4(1 - k[0].P / bd)}">${anim("intercept", tipVals)}</feFuncA>
        </feComponentTransfer>
      </filter>
      <mask id="${c}-tm" mask-type="alpha" style="mask-type: alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}">
        <use href="#${c}-map" filter="url(#${c}-tipf)"/>
      </mask>
      ${tipFilter}` : ""}
    </defs>
    <g class="${c}__fade">${fades ? anim("opacity", opVals) : ""}
      <g class="${c}__ink" mask="url(#${c}-m)">
        <use href="#${c}-img"/>${tip ? `
        <g class="${c}__tip" mask="url(#${c}-tm)" opacity="${tipStr}"><use href="#${c}-img" filter="url(#${c}-wet)"/></g>` : ""}
      </g>
    </g>
  </svg>
</div>`;
  },
};
