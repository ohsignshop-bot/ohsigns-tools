import type { EffectDef, Params } from "./types";
import { hexToRgb } from "./types";
import { getEffect, withDefaults } from "./registry";

// Effect stacks: several effects on top of each other, like layers.
//
// Layers run bottom to top. The bottom one gets your image; every layer above gets the
// result of the ones under it as its image, so "Holographic foil, then Glitch" glitches
// the shimmering foil. The image is placed once with the stack's margin, and every layer
// then runs with no margin of its own, so the margins don't add up.
//
// Loops: each effect has its own loop length. The stack's loop is picked automatically
// (the longest layer's loop, or a multiple that lets every layer keep close to its own
// speed, at most 12s), or it's a length you pick. Every layer either repeats a whole
// number of times in it, a little faster or slower so it fits exactly, or is stretched
// to play once. Either way the combined animation loops seamlessly.

export type Layer = {
  /** Stable id for React keys. */
  uid: string;
  effect: string;
  on: boolean;
  /** Settings per effect, so switching a layer's effect and back keeps them. */
  params: Record<string, Params>;
};

export type BgMode = "black" | "white" | "green" | "custom";

export type StackSettings = {
  bg: BgMode;
  bgCustom: string;
  /** "repeat": each layer plays a whole number of times. "stretch": each plays once. */
  fit: "repeat" | "stretch";
  loopAuto: boolean;
  /** Seconds, when loopAuto is off. */
  loop: number;
  marginAuto: boolean;
  /** Design px, when marginAuto is off. */
  margin: number;
};

export const DEFAULT_STACK: StackSettings = {
  bg: "black", bgCustom: "#1a1420",
  fit: "repeat", loopAuto: true, loop: 4,
  marginAuto: true, margin: 40,
};

export const LOOP_MIN = 0.5;
export const LOOP_MAX = 30;

let uidCounter = 0;
export function newUid() {
  uidCounter++;
  return `l${Date.now().toString(36)}${uidCounter}`;
}

export function newLayer(effect: string, params?: Partial<Params>): Layer {
  const e = getEffect(effect);
  return { uid: newUid(), effect: e.id, on: true, params: params ? { [e.id]: withDefaults(e, params) } : {} };
}

export function layerEffect(l: Layer): EffectDef { return getEffect(l.effect); }
export function layerParams(l: Layer): Params { const e = getEffect(l.effect); return withDefaults(e, l.params[e.id]); }

export function settingsWithDefaults(s: Partial<StackSettings> | undefined): StackSettings {
  const out = { ...DEFAULT_STACK };
  if (!s) return out;
  for (const k of Object.keys(DEFAULT_STACK) as (keyof StackSettings)[]) {
    if (s[k] !== undefined && typeof s[k] === typeof DEFAULT_STACK[k]) (out as Record<string, unknown>)[k] = s[k];
  }
  if (!["black", "white", "green", "custom"].includes(out.bg)) out.bg = "black";
  if (out.fit !== "repeat" && out.fit !== "stretch") out.fit = "repeat";
  return out;
}

export function bgHex(s: StackSettings): string {
  if (s.bg === "white") return "#ffffff";
  if (s.bg === "green") return "#00b140";
  if (s.bg === "custom") return /^#[0-9a-f]{6}$/i.test(s.bgCustom) ? s.bgCustom : "#000000";
  return "#000000";
}
export function bgRgb(s: StackSettings) { return hexToRgb(bgHex(s)); }

function padOf(e: EffectDef, p: Params): number {
  return "pad" in e.defaults ? Math.max(0, Number(p.pad) || 0) : 0;
}

/** The stack's margin: the biggest of the switched-on layers' own margins, or the one you set. */
export function stackMargin(layers: Layer[], s: StackSettings): number {
  if (!s.marginAuto) return Math.max(0, s.margin);
  let m = 0;
  for (const l of layers) if (l.on) m = Math.max(m, padOf(layerEffect(l), layerParams(l)));
  return m;
}

export type LayerPlan = {
  layer: Layer;
  effect: EffectDef;
  /** Params as the layer draws them in the stack (no margin of its own). */
  params: Params;
  /** The effect's own loop, seconds. */
  own: number;
  /** Times it plays in one stack loop. */
  repeats: number;
  /** Playback speed: 1 is as set, 1.05 is 5% faster. */
  speed: number;
};

export type StackPlan = { loop: number; layers: LayerPlan[] };

/** The switched-on layers, bottom first, with their timing in the stack loop. */
export function planStack(layers: Layer[], s: StackSettings): StackPlan {
  const on = layers.filter((l) => l.on).map((l) => {
    const effect = layerEffect(l);
    const own = layerParams(l);
    const params: Params = "pad" in effect.defaults ? { ...own, pad: 0 } : own;
    return { layer: l, effect, params, own: Math.max(0.05, effect.loopSeconds(own)) };
  });
  const loop = s.loopAuto ? autoLoop(on.map((x) => x.own), s.fit) : Math.min(LOOP_MAX, Math.max(LOOP_MIN, s.loop));
  return {
    loop,
    layers: on.map((x) => {
      const repeats = s.fit === "stretch" ? 1 : Math.max(1, Math.round(loop / x.own));
      return { ...x, repeats, speed: (repeats * x.own) / loop };
    }),
  };
}

/** Most a layer's speed may change when the loop length is picked for you (15%). */
const AUTO_TOLERANCE = 0.15;
/** Longest loop picked for you, so GIFs and videos stay a sensible size. */
const AUTO_MAX = 12;

/**
 * The loop length picked for you: the longest layer's loop, or a whole multiple of one
 * of the layers' loops when that lets every layer repeat at close to its own speed
 * (e.g. 3s and 2s layers make a 6s loop, not a 3s one with the 2s layer 33% faster).
 */
function autoLoop(owns: number[], fit: StackSettings["fit"]): number {
  if (!owns.length) return 2;
  const longest = Math.min(LOOP_MAX, Math.max(...owns));
  if (fit === "stretch" || owns.length === 1) return longest;
  const worst = (L: number) => Math.max(...owns.map((o) => {
    const n = Math.max(1, Math.round(L / o));
    return Math.abs((n * o) / L - 1);
  }));
  const cands = new Set<number>([longest]);
  for (const o of owns) for (let k = 1; k * o <= AUTO_MAX + 1e-9; k++) if (k * o >= longest - 1e-9) cands.add(k * o);
  const sorted = [...cands].sort((a, b) => a - b);
  const fits = sorted.find((L) => worst(L) <= AUTO_TOLERANCE + 1e-9);
  if (fits !== undefined) return fits;
  return sorted.reduce((best, L) => (worst(L) < worst(best) - 1e-9 ? L : best), longest);
}

/** Where one layer is in its own loop at stack time t. */
export function layerTime(plan: StackPlan, lp: LayerPlan, t: number): number {
  const u = (((t % plan.loop) + plan.loop) % plan.loop) / plan.loop;
  const v = (u * lp.repeats) % 1;
  return v * lp.own;
}

// ---------- combinations that need care ----------

/**
 * Effects that work from your logo's outline, worked out once from the image at rest
 * (the stroke map, the sticker's die-cut shape). Above a layer that moves the picture,
 * they don't follow the movement.
 */
const SHAPE_BASED: Record<string, string> = {
  marker: "traces your logo's strokes where it sits at rest",
  sticker: "cuts its sticker outline from your logo where it sits at rest",
};
/** Effects that move or tilt the picture. */
const MOVES = new Set(["sticker", "holo", "glitch", "offregister"]);

export type StackWarning = {
  uid: string;
  text: string;
  /** Move the layer to this index (bottom = 0) to fix it. */
  moveTo: number;
  moveLabel: string;
};

export function stackWarnings(layers: Layer[]): StackWarning[] {
  const out: StackWarning[] = [];
  layers.forEach((l, i) => {
    if (!l.on || !SHAPE_BASED[l.effect]) return;
    const below = layers.slice(0, i).map((b, j) => ({ b, j })).filter(({ b }) => b.on && MOVES.has(b.effect) && b.effect !== l.effect);
    if (!below.length) return;
    const first = below[0];
    const name = layerEffect(l).name, under = below.map(({ b }) => layerEffect(b).name);
    const list = under.length === 1 ? under[0] : `${under.slice(0, -1).join(", ")} and ${under[under.length - 1]}`;
    out.push({
      uid: l.uid,
      text: `${name} ${SHAPE_BASED[l.effect]}, so on top of ${list} it won't follow the movement. It works best underneath.`,
      moveTo: first.j,
      moveLabel: `Move under ${layerEffect(first.b).name}`,
    });
  });
  return out;
}

// ---------- ready-made combinations ----------

export type StackPreset = { name: string; layers: { effect: string; params?: Partial<Params> }[]; settings?: Partial<StackSettings> };

export const STACK_PRESETS: StackPreset[] = [
  { name: "Foil with a glitch jolt", layers: [{ effect: "holo" }, { effect: "glitch", params: { jolts: 1, split: 7 } }] },
  { name: "Neon on an old TV", layers: [{ effect: "neon" }, { effect: "crt", params: { pitch: 5, bright: 2.8, sweep: 2 } }] },
  { name: "Write it, stick it", layers: [{ effect: "marker" }, { effect: "sticker" }] },
  { name: "Halftone foil", layers: [{ effect: "holo", params: { strength: 0.7 } }, { effect: "halftone", params: { count: 56 } }] },
  { name: "Misprinted dots", layers: [{ effect: "halftone", params: { period: 2.4 } }, { effect: "offregister", params: { drift: 6 } }] },
  { name: "Glitchy neon", layers: [{ effect: "neon", params: { flickers: 1 } }, { effect: "glitch", params: { rest: 1, cycle: 4 } }] },
];

export function presetLayers(p: StackPreset): Layer[] {
  return p.layers.map((x) => newLayer(x.effect, x.params ?? {}));
}

/** Layers from a saved file or storage, with anything unknown dropped. */
export function cleanLayers(raw: unknown): Layer[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Layer[] = [];
  for (const r of raw.slice(0, 8)) {
    if (!r || typeof r !== "object" || typeof (r as Layer).effect !== "string") continue;
    const e = getEffect((r as Layer).effect);
    if (e.id !== (r as Layer).effect) continue;
    const params: Record<string, Params> = {};
    const rp = (r as Layer).params;
    if (rp && typeof rp === "object") {
      for (const [k, v] of Object.entries(rp)) {
        const ek = getEffect(k);
        if (ek.id === k && v && typeof v === "object") params[k] = withDefaults(ek, v as Params);
      }
    }
    out.push({ uid: newUid(), effect: e.id, on: (r as Layer).on !== false, params });
  }
  return out.length ? out : null;
}

/** Most layers a stack can have. */
export const MAX_LAYERS = 6;
