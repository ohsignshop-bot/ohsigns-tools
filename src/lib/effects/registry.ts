import type { EffectDef, Params } from "./types";
import { crt } from "./crt";
import { offRegister } from "./offregister";
import { glitch } from "./glitch";
import { neon } from "./neon";
import { holo } from "./holo";
import { vinyl } from "./vinyl";
import { marker } from "./marker";
import { halftone } from "./halftone";
import { sticker } from "./sticker";

// Add new effects here. Each one brings its own controls, shader and snippet
// writer, and the tool picks them up with no other changes.
export const EFFECTS: EffectDef[] = [crt, offRegister, glitch, neon, holo, vinyl, marker, halftone, sticker];

export function getEffect(id: string): EffectDef {
  return EFFECTS.find((e) => e.id === id) ?? EFFECTS[0];
}

/** Effect defaults with any saved or preset values laid over them (unknown keys dropped). */
export function withDefaults(effect: EffectDef, params: Partial<Params> | undefined): Params {
  const out: Params = { ...effect.defaults };
  if (!params) return out;
  for (const k of Object.keys(effect.defaults)) {
    const v = params[k];
    if (v === undefined) continue;
    if (typeof effect.defaults[k] === typeof v) out[k] = v;
  }
  return out;
}
