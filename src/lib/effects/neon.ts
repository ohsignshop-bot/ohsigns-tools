import { hexToRgb, num, str, type EffectDef, type Params, type RGBA } from "./types";

// Neon flicker.
//
// The image is lit like a neon sign: the letters glow, with a soft halo around them
// and an optional white-hot core in the middle of each stroke. The sign buzzes: now
// and then it flickers (whole steps of off / dim / on, the way a real tube does), it
// can sputter on at the start of each loop, and one part of it (a box you place, by
// default over the "!" of the Oh! Signs logo) is a bad tube that cuts out on its own.
// When a part is off you still see the unlit glass, dimmed, with no glow.
//
// Everything random comes from the "Shuffle" seed, so the preview, the PNG / video /
// GIF exports and the CSS snippet all flicker at the same moments.
//
// Model, per output pixel. s = premultiplied source sample, b = brightness of the part
// the pixel is in (main or the sputtering box), off = unlit brightness:
//   lit    = tube color (image or one color), whitened toward the core   (premult)
//   unlit  = lit * off
//   tube   = lit * b + unlit * (1 - b * s.a)       lit layer at opacity b over unlit
//   glow   = for each part: (tight blur over wide blur of the glow source) * gain,
//            clamped, times that part's brightness; the box's glow over the main glow
//   out    = tube over glow
// The CSS snippet stacks the same layers (glow images made in the browser, the unlit
// tube with filter: brightness(), then the lit tube in two clipped pieces) with the
// same opacities, so it matches the preview.

/** Core ring radius and tight glow size, as shares of the image height and of the glow size. */
const CORE_R = 0.03;
const TIGHT = 0.3;
/** Glow blurs are cut off at this many sigmas, in the shader and in the snippet images. */
const REACH = 2;
const TAPS = 3; // shader samples (2*TAPS+1)^2 points per blur

const FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform vec2 u_res;
uniform float u_scale;
uniform vec2 u_imgRes;
uniform bool u_transparent;

uniform float u_main;      // brightness of the sign, 0..1
uniform float u_dead;      // brightness of the sputtering part
uniform bool u_hasDead;
uniform vec4 u_rect;       // sputtering part: x0, y0, x1, y1 as shares of the image
uniform float u_off;       // unlit brightness
uniform float u_sigma;     // glow size, share of the image height
uniform float u_gain;
uniform bool u_tint;
uniform vec3 u_tubeColor;
uniform bool u_glowPick;
uniform vec3 u_glowColor;
uniform float u_core;
uniform float u_pad;
uniform vec3 u_bg;
out vec4 outColor;

const float CORE_R = ${CORE_R.toFixed(4)};
const float TIGHT = ${TIGHT.toFixed(4)};
const float REACH = ${REACH.toFixed(1)};
const int TAPS = ${TAPS};

vec2 g_origin;
vec2 g_size;
vec2 g_aspect; // converts a share of the image height to (share of width, share of height)

bool inDead(vec2 rel) {
  return u_hasDead && rel.x >= u_rect.x && rel.x < u_rect.z && rel.y >= u_rect.y && rel.y < u_rect.w;
}

// Premultiplied pixel at a spot in the image (shares), clear outside it.
vec4 at(vec2 rel, float lod) {
  if (rel.x < 0.0 || rel.y < 0.0 || rel.x > 1.0 || rel.y > 1.0) return vec4(0.0);
  return textureLod(u_img, rel, lod);
}

vec3 tubeColor(vec4 s) {
  if (u_tint) return u_tubeColor;
  return s.a > 0.0 ? s.rgb / s.a : vec3(0.0);
}

// Light the glow starts from, premultiplied.
vec4 glowSource(vec4 s) {
  if (u_glowPick) return vec4(u_glowColor * s.a, s.a);
  if (u_tint) return vec4(u_tubeColor * s.a, s.a);
  return s;
}

vec4 clampP(vec4 c) {
  float a = clamp(c.a, 0.0, 1.0);
  return vec4(clamp(c.rgb, vec3(0.0), vec3(a)), a);
}
vec4 over(vec4 top, vec4 bot) { return top + bot * (1.0 - top.a); }

// Gaussian blur of the glow source around rel, split by part, cut off at REACH sigmas.
void blur(vec2 rel, float sig, out vec4 mainSum, out vec4 deadSum) {
  mainSum = vec4(0.0);
  deadSum = vec4(0.0);
  float stepK = REACH / float(TAPS);
  float spacingTex = stepK * sig * u_imgRes.y;
  float lod = max(0.0, log2(max(spacingTex, 1.0)));
  float total = 0.0;
  for (int j = -TAPS; j <= TAPS; j++) {
    for (int i = -TAPS; i <= TAPS; i++) {
      vec2 k = vec2(float(i), float(j)) * stepK;
      float w = exp(-0.5 * dot(k, k));
      total += w;
      vec2 q = rel + k * sig * g_aspect;
      vec4 c = glowSource(at(q, lod)) * w;
      if (inDead(q)) deadSum += c; else mainSum += c;
    }
  }
  mainSum /= total;
  deadSum /= total;
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
  float pad = u_pad * u_scale;
  vec2 avail = max(u_res - 2.0 * pad, vec2(1.0));
  float sc = min(avail.x / u_imgRes.x, avail.y / u_imgRes.y);
  g_size = u_imgRes * sc;
  g_origin = (u_res - g_size) * 0.5;
  g_aspect = vec2(u_imgRes.y / u_imgRes.x, 1.0);
  vec2 rel = (px - g_origin) / g_size;

  // The tube, with a ~1px soft edge.
  vec2 d = min(px - g_origin, g_origin + g_size - px);
  float edge = clamp(min(d.x, d.y) + 0.5, 0.0, 1.0);
  vec4 s = texture(u_img, clamp(rel, 0.0, 1.0)) * edge;

  // White-hot core: deep inside a stroke, where a ring of samples is all covered.
  float ring = s.a;
  for (int i = 0; i < 8; i++) {
    float an = float(i) * 0.7853982;
    vec2 q = clamp(rel + vec2(cos(an), sin(an)) * CORE_R * g_aspect, 0.0, 1.0);
    ring += texture(u_img, q).a;
  }
  ring /= 9.0;
  float core = u_core * smoothstep(0.6, 1.0, ring);
  vec3 lit = mix(tubeColor(s), vec3(1.0), core);

  float b = inDead(rel) ? u_dead : u_main;
  vec4 litP = vec4(lit * s.a, s.a);
  vec4 unlitP = vec4(lit * u_off * s.a, s.a);
  vec4 tube = litP * b + unlitP * (1.0 - b * s.a);

  vec4 wm, wd, tm, td;
  blur(rel, u_sigma, wm, wd);
  blur(rel, u_sigma * TIGHT, tm, td);
  vec4 gMain = over(clampP(tm * u_gain), clampP(wm * u_gain)) * u_main;
  vec4 gDead = over(clampP(td * u_gain), clampP(wd * u_gain)) * u_dead;
  vec4 glow = over(gDead, gMain);

  vec4 o = over(tube, glow);
  if (u_transparent) outColor = o.a > 0.0 ? vec4(o.rgb / o.a, o.a) : vec4(0.0);
  else outColor = vec4(u_bg * (1.0 - o.a) + o.rgb, 1.0);
}
`;

// ---------- timeline ----------

/** Brightness from each time on, until the next entry. Starts at 0. */
export type Track = { t: number; v: number }[];
type Event = { start: number; end: number; v: number };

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

function loopLength(p: Params) { return Math.max(0.5, num(p, "cycle")); }
function hasDead(p: Params) { return str(p, "dead") !== "none"; }

/** Sputtering box as shares of the image: x0, y0, x1, y1. */
export function deadRect(p: Params): [number, number, number, number] {
  const c = (v: number) => Math.max(0, Math.min(1, v / 100));
  const x0 = c(num(p, "deadX")), y0 = c(num(p, "deadY"));
  return [x0, y0, Math.max(x0, c(num(p, "deadX") + num(p, "deadW"))), Math.max(y0, c(num(p, "deadY") + num(p, "deadH")))];
}

function flatten(base: number, events: Event[], T: number): Track {
  const at = (t: number) => {
    let v = base;
    for (const e of events) if (t >= e.start && t < e.end) v = e.v;
    return v;
  };
  const marks = new Set<number>([0]);
  for (const e of events) {
    if (e.start > 0 && e.start < T) marks.add(e.start);
    if (e.end > 0 && e.end < T) marks.add(e.end);
  }
  const out: Track = [];
  for (const t of [...marks].sort((a, b) => a - b)) {
    const v = at(t);
    if (!out.length || out[out.length - 1].v !== v) out.push({ t, v });
  }
  return out;
}

export function levelAt(track: Track, t: number): number {
  let v = track[0]?.v ?? 1;
  for (const e of track) { if (e.t <= t) v = e.v; else break; }
  return v;
}

const cache = new WeakMap<Params, { main: Track; dead: Track }>();

/** When the sign and the sputtering part are lit, over one loop. */
export function tracks(p: Params): { main: Track; dead: Track } {
  const hit = cache.get(p);
  if (hit) return hit;
  const T = loopLength(p);
  const speed = Math.max(0.2, num(p, "speed"));
  const step = 1 / (14 * speed); // one flicker step, ~70 ms at normal speed
  const rnd = mulberry32(Math.round(num(p, "seed")) * 7919 + 71);
  const dim = () => 0.3 + 0.35 * rnd();
  const mainEv: Event[] = [];

  // Sputter on at the start of the loop.
  let warm = 0;
  if (str(p, "start") === "poweron") {
    const dark = Math.min(T * 0.3, 0.3 / speed);
    mainEv.push({ start: 0, end: dark, v: 0 });
    let t = dark;
    const n = 6 + Math.floor(rnd() * 5);
    for (let k = 0; k < n && t < T * 0.7; k++) {
      const pOn = 0.25 + (0.6 * k) / n;
      const v = rnd() < pOn ? 1 : rnd() < 0.5 ? 0 : dim();
      const len = step * (1 + Math.floor(rnd() * 2));
      mainEv.push({ start: t, end: Math.min(t + len, T), v });
      t += len;
    }
    warm = Math.min(t, T);
  }

  // Quick flickers of the whole sign, spread over the rest of the loop.
  const N = Math.max(0, Math.round(num(p, "flickers")));
  if (N > 0 && T - warm > step * 2) {
    const slot = (T - warm) / N;
    for (let i = 0; i < N; i++) {
      const n = 3 + Math.floor(rnd() * 4);
      const L = Math.min(n * step, slot * 0.8);
      let t = warm + i * slot + rnd() * Math.max(0, slot - L);
      for (let k = 0; k < n && t < warm + (i + 1) * slot; k++) {
        const r = rnd();
        const v = k === 0 ? 0 : r < 0.45 ? 0 : r < 0.8 ? dim() : 1;
        mainEv.push({ start: t, end: Math.min(t + step, T), v });
        t += step;
      }
    }
  }
  const main = flatten(1, mainEv, T);

  // The bad tube, on its own schedule.
  const mode = str(p, "dead");
  const deadEv: Event[] = [];
  let deadBase = 1;
  if (mode === "sputter") {
    let t = (rnd() * 0.5) / speed;
    while (t < T) {
      t += (0.35 + rnd()) / speed; // stays on a while
      const n = 3 + Math.floor(rnd() * 6);
      for (let k = 0; k < n && t < T; k++) {
        const r = rnd();
        const v = k === 0 ? 0 : r < 0.55 ? 0 : r < 0.8 ? dim() : 1;
        deadEv.push({ start: t, end: Math.min(t + step, T), v });
        t += step;
      }
    }
  } else if (mode === "dying") {
    deadBase = 0;
    let t = (0.2 + 0.6 * rnd()) / speed;
    while (t < T) {
      const n = 1 + Math.floor(rnd() * 3);
      for (let k = 0; k < n && t < T; k++) {
        deadEv.push({ start: t, end: Math.min(t + step, T), v: rnd() < 0.6 ? 1 : dim() });
        t += step;
      }
      t += (0.4 + 1.2 * rnd()) / speed; // dark a while
    }
  } else if (mode === "off") {
    deadBase = 0;
  }
  const own = flatten(deadBase, deadEv, T);
  // The bad part can't be brighter than the sign's power.
  const marks = [...new Set([...main.map((e) => e.t), ...own.map((e) => e.t)])].sort((a, b) => a - b);
  const dead: Track = [];
  for (const t of marks) {
    const v = Math.min(levelAt(main, t), levelAt(own, t));
    if (!dead.length || dead[dead.length - 1].v !== v) dead.push({ t, v });
  }

  const out = { main, dead: hasDead(p) ? dead : main };
  cache.set(p, out);
  return out;
}

// ---------- snippet images ----------

type Look = {
  tint: [number, number, number] | null;
  glow: [number, number, number] | null; // picked glow color, else the tube's
  core: number;
  sigma: number;
  gain: number;
  rect: [number, number, number, number] | null;
};

function look(p: Params): Look {
  const tint = str(p, "tube") === "tint" ? hexToRgb(str(p, "tubeColor")) : null;
  return {
    tint,
    glow: str(p, "glowFrom") === "pick" ? hexToRgb(str(p, "glowColor")) : tint,
    core: Math.max(0, Math.min(1, num(p, "core"))),
    sigma: Math.max(0.005, num(p, "glow") / 100),
    gain: Math.max(0, num(p, "strength")),
    rect: hasDead(p) ? deadRect(p) : null,
  };
}

/** Bilinear alpha (0..1) at a pixel position, clamped to the edges. */
function alphaAt(src: RGBA, x: number, y: number) {
  const { width: w, height: h, data } = src;
  x = Math.max(0, Math.min(w - 1, x - 0.5));
  y = Math.max(0, Math.min(h - 1, y - 0.5));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const a = (xx: number, yy: number) => data[(yy * w + xx) * 4 + 3] / 255;
  return (a(x0, y0) * (1 - fx) + a(x1, y0) * fx) * (1 - fy) + (a(x0, y1) * (1 - fx) + a(x1, y1) * fx) * fy;
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** The lit tube: the image's colors (or one color), whitened toward the core. Straight RGBA. */
export function makeTube(src: RGBA, L: Look): RGBA {
  const { width: w, height: h, data } = src;
  const out = new Uint8ClampedArray(w * h * 4);
  const r = CORE_R * h;
  const ring = Array.from({ length: 8 }, (_, i) => [Math.cos(i * Math.PI / 4) * r, Math.sin(i * Math.PI / 4) * r]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const a = data[o + 3];
      out[o + 3] = a;
      if (a === 0) continue;
      let core = 0;
      if (L.core > 0) {
        let sum = a / 255;
        for (const [dx, dy] of ring) sum += alphaAt(src, x + 0.5 + dx, y + 0.5 + dy);
        core = L.core * smoothstep(0.6, 1, sum / 9);
      }
      for (let c = 0; c < 3; c++) {
        const base = L.tint ? L.tint[c] * 255 : data[o + c];
        out[o + c] = base + (255 - base) * core;
      }
    }
  }
  return { width: w, height: h, data: out };
}

/** 1D Gaussian weights, cut off at REACH sigmas. */
function kernel(sigma: number) {
  const r = Math.max(1, Math.ceil(REACH * sigma));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.abs(i) > REACH * sigma + 0.5 ? 0 : Math.exp(-0.5 * (i / sigma) ** 2);
    k[i + r] = v; s += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return { k, r };
}

/** Separable blur of 4-channel float pixels (premultiplied), clear outside. */
function blurF(px: Float32Array, w: number, h: number, sigma: number) {
  if (sigma < 0.3) return px.slice();
  const { k, r } = kernel(sigma);
  const tmp = new Float32Array(px.length);
  const out = new Float32Array(px.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0;
      const lo = Math.max(-r, -x), hi = Math.min(r, w - 1 - x);
      for (let i = lo; i <= hi; i++) {
        const wt = k[i + r];
        if (!wt) continue;
        const o = (y * w + x + i) * 4;
        a0 += px[o] * wt; a1 += px[o + 1] * wt; a2 += px[o + 2] * wt; a3 += px[o + 3] * wt;
      }
      const o = (y * w + x) * 4;
      tmp[o] = a0; tmp[o + 1] = a1; tmp[o + 2] = a2; tmp[o + 3] = a3;
    }
  }
  for (let y = 0; y < h; y++) {
    const lo = Math.max(-r, -y), hi = Math.min(r, h - 1 - y);
    for (let x = 0; x < w; x++) {
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0;
      for (let i = lo; i <= hi; i++) {
        const wt = k[i + r];
        if (!wt) continue;
        const o = ((y + i) * w + x) * 4;
        a0 += tmp[o] * wt; a1 += tmp[o + 1] * wt; a2 += tmp[o + 2] * wt; a3 += tmp[o + 3] * wt;
      }
      const o = (y * w + x) * 4;
      out[o] = a0; out[o + 1] = a1; out[o + 2] = a2; out[o + 3] = a3;
    }
  }
  return out;
}

/** How far the glow reaches past the image, as a share of the image height. */
export function glowReach(p: Params) {
  return REACH * Math.max(0.005, num(p, "glow") / 100);
}

/** Glow images are drawn at most this many pixels across the image itself; they're soft anyway. */
const GLOW_MAX = 520;

/**
 * Glow of one part of the image (the main sign or the sputtering box), at full
 * brightness: tight blur over wide blur, times strength, clamped. It covers the image
 * plus glowReach() on every side. Straight RGBA.
 */
export function makeGlow(src: RGBA, L: Look, part: "main" | "dead"): RGBA {
  const k = Math.min(1, GLOW_MAX / Math.max(src.width, src.height));
  const iw = Math.max(1, Math.round(src.width * k)), ih = Math.max(1, Math.round(src.height * k));
  const e = Math.ceil(REACH * L.sigma * ih);
  const w = iw + 2 * e, h = ih + 2 * e;
  const px = new Float32Array(w * h * 4);
  const { width: sw, height: sh, data } = src;
  const rect = L.rect;
  // Area-average the source down to the glow size, keeping only this part.
  for (let y = 0; y < ih; y++) {
    const sy0 = Math.floor((y / ih) * sh), sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) / ih) * sh));
    for (let x = 0; x < iw; x++) {
      const relX = (x + 0.5) / iw, relY = (y + 0.5) / ih;
      const inBox = !!rect && relX >= rect[0] && relX < rect[2] && relY >= rect[1] && relY < rect[3];
      if ((part === "dead") !== inBox) continue;
      const sx0 = Math.floor((x / iw) * sw), sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) / iw) * sw));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = sy0; yy < sy1; yy++) for (let xx = sx0; xx < sx1; xx++) {
        const o = (yy * sw + xx) * 4;
        const al = data[o + 3] / 255;
        r += (data[o] / 255) * al; g += (data[o + 1] / 255) * al; b += (data[o + 2] / 255) * al; a += al; n++;
      }
      r /= n; g /= n; b /= n; a /= n;
      if (L.glow) { r = L.glow[0] * a; g = L.glow[1] * a; b = L.glow[2] * a; }
      const o = ((y + e) * w + x + e) * 4;
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = a;
    }
  }
  const wide = blurF(px, w, h, L.sigma * ih);
  const tight = blurF(px, w, h, L.sigma * TIGHT * ih);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    const cl = (src: Float32Array) => {
      const a = Math.min(1, Math.max(0, src[o + 3] * L.gain));
      return [Math.min(a, src[o] * L.gain), Math.min(a, src[o + 1] * L.gain), Math.min(a, src[o + 2] * L.gain), a];
    };
    const T = cl(tight), W = cl(wide);
    const a = T[3] + W[3] * (1 - T[3]);
    out[o + 3] = Math.round(a * 255);
    if (a > 0) for (let c = 0; c < 3; c++) out[o + c] = Math.round(((T[c] + W[c] * (1 - T[3])) / a) * 255);
  }
  return { width: w, height: h, data: out };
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

export const neon: EffectDef = {
  id: "neon",
  name: "Neon flicker",
  blurb: "Lights your image like a neon sign: a soft glow and a hot core, a buzz now and then, and one bad tube that sputters on its own.",
  controls: [
    { kind: "section", label: "Tube" },
    {
      kind: "select", key: "tube", label: "Letter color", options: [
        { value: "own", label: "The image's own colors" },
        { value: "tint", label: "One neon color" },
      ],
    },
    { kind: "color", key: "tubeColor", label: "Neon color", showIf: "tube=tint" },
    { kind: "slider", key: "core", label: "White-hot core", min: 0, max: 1, step: 0.05 },
    { kind: "slider", key: "off", label: "Unlit brightness", min: 0, max: 0.6, step: 0.01 },
    { kind: "section", label: "Glow" },
    {
      kind: "select", key: "glowFrom", label: "Glow color", options: [
        { value: "tube", label: "Same as the letters" },
        { value: "pick", label: "Pick a color" },
      ],
    },
    { kind: "color", key: "glowColor", label: "Color", showIf: "glowFrom=pick" },
    { kind: "slider", key: "glow", label: "Glow size (share of image height)", min: 2, max: 30, step: 0.5, unit: "%" },
    { kind: "slider", key: "strength", label: "Glow strength", min: 0, max: 5, step: 0.1 },
    { kind: "section", label: "Flicker" },
    {
      kind: "select", key: "start", label: "Start of each loop", options: [
        { value: "lit", label: "Already lit" },
        { value: "poweron", label: "Buzzes on from dark" },
      ],
    },
    { kind: "slider", key: "flickers", label: "Flickers of the whole sign per loop", min: 0, max: 6, step: 1 },
    { kind: "slider", key: "speed", label: "Flicker speed", min: 0.4, max: 2.5, step: 0.05, unit: "x" },
    { kind: "slider", key: "cycle", label: "Loop length", min: 1, max: 10, step: 0.1, unit: "s" },
    { kind: "slider", key: "seed", label: "Shuffle", min: 1, max: 50, step: 1 },
    { kind: "section", label: "Bad tube" },
    {
      kind: "select", key: "dead", label: "One part", options: [
        { value: "sputter", label: "Sputters: mostly on, cuts out" },
        { value: "dying", label: "Dying: mostly off, flashes on" },
        { value: "off", label: "Burnt out: stays off" },
        { value: "none", label: "No bad tube" },
      ],
    },
    { kind: "slider", key: "deadX", label: "Part's left edge", min: 0, max: 100, step: 0.5, unit: "%", showIf: "dead!=none" },
    { kind: "slider", key: "deadW", label: "Part's width", min: 0, max: 100, step: 0.5, unit: "%", showIf: "dead!=none" },
    { kind: "slider", key: "deadY", label: "Part's top edge", min: 0, max: 100, step: 0.5, unit: "%", showIf: "dead!=none" },
    { kind: "slider", key: "deadH", label: "Part's height", min: 0, max: 100, step: 0.5, unit: "%", showIf: "dead!=none" },
    { kind: "section", label: "Layout" },
    { kind: "slider", key: "pad", label: "Margin (room for the glow)", min: 0, max: 160, step: 1, unit: "px" },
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
    tube: "own", tubeColor: "#ff4fb8", core: 0.45, off: 0.18,
    glowFrom: "tube", glowColor: "#ff2fa0", glow: 9, strength: 1.8,
    start: "lit", flickers: 2, speed: 1, cycle: 4, seed: 4,
    // Over the "!" of the Oh! Signs logo.
    dead: "sputter", deadX: 33, deadW: 7, deadY: 0, deadH: 100,
    pad: 48,
    bg: "black", bgCustom: "#1a1420",
  },
  presets: [
    { name: "Oh! Signs logo", params: {} },
    { name: "Power on", params: { start: "poweron", flickers: 1 } },
    { name: "Dying letter", params: { dead: "dying", flickers: 1 } },
    { name: "Pink diner sign", params: { tube: "tint", tubeColor: "#ff4fb8", core: 0.6, glow: 11, strength: 2.2 } },
    { name: "Steady glow", params: { flickers: 0, dead: "none", glow: 7, strength: 1.5 } },
    { name: "Big haze", params: { glow: 18, strength: 2.6, pad: 90, flickers: 1 } },
  ],
  loopSeconds(p) { return loopLength(p); },
  fragment: FRAG,
  uniforms(p, ctx) {
    const tr = tracks(p);
    const L = look(p);
    return {
      u_main: levelAt(tr.main, ctx.time),
      u_dead: levelAt(tr.dead, ctx.time),
      u_hasDead: !!L.rect,
      u_rect: new Float32Array(L.rect ?? [0, 0, 0, 0]),
      u_off: Math.max(0, Math.min(1, num(p, "off"))),
      u_sigma: L.sigma,
      u_gain: L.gain,
      u_tint: !!L.tint,
      u_tubeColor: L.tint ?? [1, 1, 1],
      u_glowPick: str(p, "glowFrom") === "pick",
      u_glowColor: hexToRgb(str(p, "glowColor")),
      u_core: L.core,
      u_pad: num(p, "pad"),
      u_bg: hexToRgb(bgColor(p)),
    };
  },
  snippetImages: {
    noun: "tube and glow images",
    names: (p) => [
      { key: "tube", suffix: "tube" },
      { key: "glow", suffix: "glow" },
      ...(hasDead(p) ? [{ key: "glowDead", suffix: "glow-part" }] : []),
    ],
    cacheKey: (p) => {
      const L = look(p);
      return JSON.stringify([L.tint, L.glow, L.core, L.sigma, L.gain, L.rect]);
    },
    make: (src, p) => {
      const L = look(p);
      const out: Record<string, RGBA> = { tube: makeTube(src, L), glow: makeGlow(src, L, "main") };
      if (L.rect) out.glowDead = makeGlow(src, L, "dead");
      return out;
    },
  },
  css(p, o) {
    const c = o.className;
    const W = Math.round(o.width), H = Math.round(o.height);
    const pad = Math.max(0, Math.min(num(p, "pad"), W / 2 - 1, H / 2 - 1));
    // The image's own box, fitted inside the margin like the preview does.
    const fit = Math.min((W - 2 * pad) / W, (H - 2 * pad) / H);
    const bw = W * fit, bh = H * fit;
    const bx = (W - bw) / 2, by = (H - bh) / 2;
    const ext = glowReach(p) * bh; // the glow images reach this far past the box
    const T = loopLength(p);
    const tr = tracks(p);
    const rect = hasDead(p) ? deadRect(p) : null;
    const off = Math.max(0, Math.min(1, num(p, "off")));
    const img = (k: string) => (o.images?.[k] ?? "").replace(/["\\\n]/g, "");
    const pc = (v: number, of: number) => `${r3((v / of) * 100)}%`;

    const keyframes: string[] = [];
    const frames = (name: string, track: Track) => {
      if (track.length <= 1) return "";
      const rows = track.map((e) => `  ${r3((e.t / T) * 100)}% { opacity: ${r3(e.v)}; }`);
      rows.push(`  100% { opacity: ${r3(track[0].v)}; }`);
      keyframes.push(`@keyframes ${c}-${name} {\n${rows.join("\n")}\n}`);
      return `${c}-${name}`;
    };
    const anim = `${r3(T)}s infinite steps(1, end)`;
    const mainAnim = frames("main", tr.main);
    const deadAnim = rect ? frames("part", tr.dead) : "";
    const rule = (sel: string, name: string, track: Track) =>
      name ? `${sel} { opacity: ${r3(track[0].v)}; animation: ${name} ${anim}; }` : `${sel} { opacity: ${r3(track[0]?.v ?? 1)}; }`;

    // Lit tube: the whole image minus the bad part, and the bad part alone.
    let mainClip = "";
    let deadClip = "";
    if (rect) {
      const [x0, y0, x1, y1] = rect.map((v) => `${r3(v * 100)}%`);
      const poly = `polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${x0} ${y0}, ${x0} ${y1}, ${x1} ${y1}, ${x1} ${y0}, ${x0} ${y0})`;
      const ins = `inset(${r3(rect[1] * 100)}% ${r3((1 - rect[2]) * 100)}% ${r3((1 - rect[3]) * 100)}% ${r3(rect[0] * 100)}%)`;
      mainClip = `-webkit-clip-path: ${poly}; clip-path: ${poly};`;
      deadClip = `-webkit-clip-path: ${ins}; clip-path: ${ins};`;
    }

    return `<style>
/* ${o.alt || "Image"}: Neon flicker, made with tools.ohsigns.shop/effects.
   The background is see-through. */
.${c} {
  position: relative;
  width: min(100%, ${W}px);
  aspect-ratio: ${W} / ${H};
  overflow: hidden;
}
.${c} > i {
  position: absolute;
  background-position: center;
  background-size: 100% 100%;
  background-repeat: no-repeat;
}
.${c}__glow {
  left: ${pc(bx - ext, W)};
  top: ${pc(by - ext, H)};
  width: ${pc(bw + 2 * ext, W)};
  height: ${pc(bh + 2 * ext, H)};
}
.${c}__tube {
  left: ${pc(bx, W)};
  top: ${pc(by, H)};
  width: ${pc(bw, W)};
  height: ${pc(bh, H)};
  background-image: url("${img("tube")}");
}
.${c}__glow-main { background-image: url("${img("glow")}"); }
${rect ? `.${c}__glow-part { background-image: url("${img("glowDead")}"); }\n` : ""}.${c}__unlit { filter: brightness(${r3(off)}); }
${mainClip ? `.${c}__lit-main { ${mainClip} }\n` : ""}${deadClip ? `.${c}__lit-part { ${deadClip} }\n` : ""}${rule(`.${c}__glow-main, .${c}__lit-main`, mainAnim, tr.main)}
${rect ? rule(`.${c}__glow-part, .${c}__lit-part`, deadAnim, tr.dead) + "\n" : ""}${keyframes.join("\n")}
@media (prefers-reduced-motion: reduce) {
  .${c} > i { animation: none !important; opacity: 1 !important; }
  .${c} > .${c}__unlit { opacity: 1 !important; }
}
</style>
<div class="${c}" role="img" aria-label="${escapeAttr(o.alt)}">
  <i class="${c}__glow ${c}__glow-main"></i>
${rect ? `  <i class="${c}__glow ${c}__glow-part"></i>\n` : ""}  <i class="${c}__tube ${c}__unlit"></i>
  <i class="${c}__tube ${c}__lit-main"></i>
${rect ? `  <i class="${c}__tube ${c}__lit-part"></i>\n` : ""}</div>`;
  },
};
