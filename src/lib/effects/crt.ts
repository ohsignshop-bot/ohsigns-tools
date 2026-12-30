import { bool, hexToRgb, num, str, type EffectDef, type Params } from "./types";

// CRT / old-TV phosphor effect.
//
// The picture is rebuilt from a shadow mask of tiny red, green and blue dots
// (triads). Each dot shows only its own color channel of the image, sampled at
// the dot's centre, so up close you see separate R/G/B dots and from a distance
// their brightness and mix form the picture. On top: an optional soft glow, a band
// of light that drifts across, faint scanlines and a two-step flicker.
//
// Dot layout inside one square triad cell (cell units, y down), matching the
// CSS prototype: top row R G B at x = 1/6, 3/6, 5/6, y = 1/4; bottom row shifted
// half a cell. So each channel is a lattice with basis (1,0) and (0.5,0.5).

const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform vec2 u_res;
uniform float u_scale;
uniform vec2 u_imgRes;
uniform bool u_transparent;

uniform float u_pitch;      // triad cell size, design px
uniform float u_dot;        // dot radius, cell units
uniform float u_soft;       // 0 hard edge .. 1 fully soft
uniform float u_glow;
uniform float u_bright;
uniform float u_base;
uniform float u_band;       // band strength (0 when band is off)
uniform vec2  u_bandDir;
uniform float u_bandCenter; // px from the middle, along u_bandDir
uniform float u_bandHalf;   // px, half width of the band
uniform float u_scan;
uniform float u_scanGap;    // design px
uniform float u_flick;      // brightness multiplier this frame
uniform vec3  u_bg;
out vec4 outColor;

float lodFor(float cellPx) {
  float texPerPx = u_imgRes.x / u_res.x;
  return max(0.0, log2(max(1.0, cellPx * texPerPx * 0.5)));
}

// Nearest dot of one channel's lattice: returns centre in cell units, and distance.
vec3 nearestDot(vec2 q, vec2 o) {
  vec2 a = q - o;
  vec2 c1 = floor(a + 0.5) + o;
  vec2 c2 = floor(a - 0.5 + 0.5) + 0.5 + o;
  float d1 = length(q - c1);
  float d2 = length(q - c2);
  return d1 < d2 ? vec3(c1, d1) : vec3(c2, d2);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  float cell = u_pitch * u_scale;
  vec2 q = px / cell;
  float lod = lodFor(cell);

  float edge = 0.75 / cell; // keep at least ~1px of anti-aliasing
  float r = u_dot;
  float inner = min(r * (1.0 - u_soft), r - edge);

  vec3 nr = nearestDot(q, vec2(1.0 / 6.0, 0.25));
  vec3 ng = nearestDot(q, vec2(3.0 / 6.0, 0.25));
  vec3 nb = nearestDot(q, vec2(5.0 / 6.0, 0.25));

  float sr = 1.0 - smoothstep(inner, r, nr.z);
  float sg = 1.0 - smoothstep(inner, r, ng.z);
  float sb = 1.0 - smoothstep(inner, r, nb.z);

  vec3 light = vec3(
    textureLod(u_img, nr.xy * cell / u_res, lod).r * sr,
    textureLod(u_img, ng.xy * cell / u_res, lod).g * sg,
    textureLod(u_img, nb.xy * cell / u_res, lod).b * sb
  ) * u_bright;

  if (u_glow > 0.0) {
    vec3 halo = textureLod(u_img, px / u_res, lod + 2.5).rgb;
    light += halo * u_glow * u_bright * 0.5;
  }

  // Base level, raised toward full by the drifting band.
  float s = dot(px - u_res * 0.5, u_bandDir);
  float t = abs(s - u_bandCenter) / max(u_bandHalf, 1.0);
  float band = clamp((1.0 - t) / 0.75, 0.0, 1.0);
  light *= mix(u_base, 1.0, band * u_band);

  light = clamp(light * u_flick, 0.0, 1.0);

  // Scanlines: a 1 design-px dark line every u_scanGap design px.
  float row = px.y / u_scale;
  float f = mod(row, u_scanGap);
  float aa = 0.5 / u_scale;
  float dark = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, f);
  dark = max(dark, smoothstep(u_scanGap - aa, u_scanGap, f));
  float scan = 1.0 - u_scan * dark;

  if (u_transparent) {
    float a = max(max(light.r, light.g), light.b);
    vec3 col = a > 0.0 ? light / a : vec3(0.0);
    outColor = vec4(col, a * scan);
  } else {
    vec3 col = 1.0 - (1.0 - u_bg) * (1.0 - light); // screen blend
    outColor = vec4(col * scan, 1.0);
  }
}
`;

function bandTravel(p: Params, w: number, h: number) {
  const a = (num(p, "bandAngle") * Math.PI) / 180;
  const dx = Math.cos(a), dy = Math.sin(a);
  return { dx, dy, travel: w * dx * dx + h * dy * dy, extent: Math.abs(w * dx) + Math.abs(h * dy) };
}

function r3(n: number) { return Math.round(n * 1000) / 1000; }
function pct(n: number) { return `${r3(n * 100)}%`; }

export const crt: EffectDef = {
  id: "crt",
  name: "CRT phosphor",
  blurb: "Rebuilds the image from tiny red, green and blue dots like an old TV, with a drifting light band, scanlines and flicker.",
  controls: [
    { kind: "section", label: "Dots" },
    { kind: "slider", key: "pitch", label: "Triad size", min: 3, max: 24, step: 0.5, unit: "px" },
    { kind: "slider", key: "dot", label: "Dot size", min: 0.08, max: 0.35, step: 0.01 },
    { kind: "slider", key: "soft", label: "Dot softness", min: 0, max: 1, step: 0.05 },
    { kind: "slider", key: "glow", label: "Glow", min: 0, max: 1, step: 0.05 },
    { kind: "section", label: "Light" },
    { kind: "slider", key: "bright", label: "Brightness", min: 0.5, max: 5, step: 0.1 },
    { kind: "slider", key: "base", label: "Base level", min: 0, max: 1, step: 0.05 },
    { kind: "color", key: "bg", label: "Background" },
    { kind: "section", label: "Light band" },
    { kind: "toggle", key: "band", label: "Moving light band" },
    { kind: "slider", key: "bandStrength", label: "Band strength", min: 0, max: 1, step: 0.05, showIf: "band" },
    { kind: "slider", key: "bandWidth", label: "Band width", min: 0.04, max: 0.4, step: 0.01, showIf: "band" },
    { kind: "slider", key: "bandAngle", label: "Band direction", min: 0, max: 360, step: 5, unit: "°", showIf: "band" },
    { kind: "slider", key: "sweep", label: "Sweep time", min: 1, max: 20, step: 0.5, unit: "s" },
    { kind: "section", label: "Old TV" },
    { kind: "slider", key: "scan", label: "Scanlines", min: 0, max: 0.6, step: 0.01 },
    { kind: "slider", key: "scanGap", label: "Scanline gap", min: 2, max: 8, step: 1, unit: "px" },
    { kind: "slider", key: "flicker", label: "Flicker", min: 0, max: 0.5, step: 0.01 },
    { kind: "slider", key: "flickerRate", label: "Flicker every", min: 0.2, max: 6, step: 0.1, unit: "s" },
  ],
  defaults: {
    pitch: 6, dot: 0.18, soft: 0.4, glow: 0.1,
    bright: 2.4, base: 0.7, bg: "#050505",
    band: true, bandStrength: 1, bandWidth: 0.12, bandAngle: 45, sweep: 8,
    scan: 0.18, scanGap: 3, flicker: 0.08, flickerRate: 1.5,
  },
  presets: [
    { name: "Oh! Signs logo", params: {} },
    { name: "Big phosphor", params: { pitch: 12, dot: 0.24, soft: 0.5, bright: 2.6, glow: 0.15 } },
    { name: "Fine and subtle", params: { pitch: 4, dot: 0.2, soft: 0.3, scan: 0.1, flicker: 0.03, bright: 2.2 } },
    { name: "Arcade glow", params: { pitch: 7, dot: 0.22, soft: 0.6, glow: 0.5, bright: 2.9, bandStrength: 0.8, bandWidth: 0.2, sweep: 5, flicker: 0.12, flickerRate: 0.6 } },
    { name: "Still (no motion)", params: { band: false, base: 1, flicker: 0 } },
  ],
  loopSeconds(p) {
    const sweep = Math.max(0.5, num(p, "sweep"));
    return bool(p, "band") ? sweep * 2 : sweep;
  },
  fragment: FRAG,
  uniforms(p, ctx) {
    const { dx, dy, travel, extent } = bandTravel(p, ctx.width, ctx.height);
    const phase = 0.5 - 0.5 * Math.cos((2 * Math.PI * ctx.time) / ctx.loop);
    const gradLen = 3 * extent; // the CSS mask is 300% of the box
    const flick = num(p, "flicker");
    const cycles = Math.max(1, Math.round(ctx.loop / (2 * Math.max(0.1, num(p, "flickerRate")))));
    const inCycle = ((ctx.time / ctx.loop) * cycles) % 1;
    return {
      u_pitch: num(p, "pitch"),
      u_dot: num(p, "dot"),
      u_soft: num(p, "soft"),
      u_glow: num(p, "glow"),
      u_bright: num(p, "bright"),
      u_base: num(p, "base"),
      u_band: bool(p, "band") ? num(p, "bandStrength") : 0,
      u_bandDir: [dx, dy],
      u_bandCenter: -travel + 2 * travel * phase,
      u_bandHalf: num(p, "bandWidth") * gradLen,
      u_scan: num(p, "scan"),
      u_scanGap: num(p, "scanGap"),
      u_flick: inCycle < 0.5 ? 1 : 1 - flick,
      u_bg: hexToRgb(str(p, "bg")),
    };
  },
  css(p, o) {
    const c = o.className;
    const P = r3(num(p, "pitch"));
    const rOuter = num(p, "dot") * P;
    const rInner = Math.min(rOuter * (1 - num(p, "soft")), rOuter - 0.3);
    const dot = (x: number, y: number) =>
      `radial-gradient(circle at ${pct(x)} ${pct(y)}, #000 ${r3(Math.max(0, rInner))}px, transparent ${r3(rOuter)}px)`;
    const masks = {
      r: [dot(1 / 6, 0.25), dot(4 / 6, 0.75)],
      g: [dot(3 / 6, 0.25), dot(0, 0.75), dot(1, 0.75)],
      b: [dot(5 / 6, 0.25), dot(2 / 6, 0.75)],
    };
    const maskRule = (list: string[]) => {
      const v = list.join(",\n    ");
      return `-webkit-mask-image:\n    ${v};\n  mask-image:\n    ${v};`;
    };

    const band = bool(p, "band");
    const angle = num(p, "bandAngle");
    const a = (angle * Math.PI) / 180;
    const dx = Math.cos(a), dy = Math.sin(a);
    const w = num(p, "bandWidth");
    const sweep = r3(Math.max(0.5, num(p, "sweep")));
    const from = `${pct(0.5 + 0.5 * dx)} ${pct(0.5 + 0.5 * dy)}`;
    const to = `${pct(0.5 - 0.5 * dx)} ${pct(0.5 - 0.5 * dy)}`;
    const bandGrad = `linear-gradient(${r3(90 + angle)}deg, transparent ${pct(0.5 - w)}, #000 ${pct(0.5 - w / 4)}, #000 ${pct(0.5 + w / 4)}, transparent ${pct(0.5 + w)})`;

    const flick = num(p, "flicker");
    const flickDur = r3(2 * Math.max(0.1, num(p, "flickerRate")));
    const scan = num(p, "scan");
    const gap = num(p, "scanGap");
    const glow = num(p, "glow");
    const bright = r3(num(p, "bright"));

    const channels = `<i class="${c}__ch ${c}__r"></i><i class="${c}__ch ${c}__g"></i><i class="${c}__ch ${c}__b"></i>`;

    return `<style>
/* ${o.alt || "Image"}: CRT phosphor effect, made with tools.ohsigns.shop/effects */
.${c} {
  --img: url("${o.imageUrl}");
  position: relative;
  width: min(100%, ${Math.round(o.width)}px);
  aspect-ratio: ${Math.round(o.width)} / ${Math.round(o.height)};
  background: ${str(p, "bg")};
  overflow: hidden;
}
.${c}__tube {
  position: absolute;
  inset: 0;
  background: #000;
  mix-blend-mode: screen;${flick > 0 ? `\n  animation: ${c}-flicker ${flickDur}s linear infinite;` : ""}
}
.${c}__screen {
  position: absolute;
  inset: 0;
  isolation: isolate;
  background: #000;
  filter: brightness(${bright});
}
.${c}__base { opacity: ${r3(num(p, "base"))}; }
.${c}__ch {
  position: absolute;
  inset: 0;
  isolation: isolate;
  mix-blend-mode: screen;
  -webkit-mask-size: ${P}px ${P}px;
  mask-size: ${P}px ${P}px;
}
.${c}__ch::before {
  content: "";
  position: absolute;
  inset: 0;
  background: var(--img) center / contain no-repeat, #000;
}
.${c}__ch::after {
  content: "";
  position: absolute;
  inset: 0;
  mix-blend-mode: multiply;
}
.${c}__r::after { background: #f00; }
.${c}__g::after { background: #0f0; }
.${c}__b::after { background: #00f; }
.${c}__r {
  ${maskRule(masks.r)}
}
.${c}__g {
  ${maskRule(masks.g)}
}
.${c}__b {
  ${maskRule(masks.b)}
}${band ? `
.${c}__lit {
  opacity: ${r3(num(p, "bandStrength"))};
  -webkit-mask-image: ${bandGrad};
  mask-image: ${bandGrad};
  -webkit-mask-size: 300% 300%;
  mask-size: 300% 300%;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  animation: ${c}-drift ${sweep}s ease-in-out infinite alternate;
}` : ""}${glow > 0 ? `
.${c}__glow {
  position: absolute;
  inset: 0;
  background: var(--img) center / contain no-repeat;
  filter: blur(${r3(P * 1.5)}px) brightness(${r3(num(p, "bright") * 0.5)});
  opacity: ${r3(glow)};
  mix-blend-mode: screen;
}` : ""}${scan > 0 ? `
.${c}::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: repeating-linear-gradient(to bottom, rgba(0, 0, 0, ${r3(scan)}) 0 1px, transparent 1px ${gap}px);
}` : ""}${band ? `
@keyframes ${c}-drift {
  from { -webkit-mask-position: ${from}; mask-position: ${from}; }
  to   { -webkit-mask-position: ${to}; mask-position: ${to}; }
}` : ""}${flick > 0 ? `
@keyframes ${c}-flicker {
  0%, 49.9% { opacity: 1; }
  50%, 100% { opacity: ${r3(1 - flick)}; }
}` : ""}
@media (prefers-reduced-motion: reduce) {
  .${c}__tube, .${c}__lit { animation: none; }
}
</style>
<div class="${c}" role="img" aria-label="${escapeAttr(o.alt)}">
  <div class="${c}__tube">
    <div class="${c}__screen ${c}__base">${channels}</div>${band ? `
    <div class="${c}__screen ${c}__lit">${channels}</div>` : ""}${glow > 0 ? `
    <div class="${c}__glow"></div>` : ""}
  </div>
</div>`;
  },
};

function escapeAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
