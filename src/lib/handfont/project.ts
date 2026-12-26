// The project: every glyph's outline and spacing, the font's metrics and kerning.
import type { Contour } from "./geometry";

export type GlyphStatus = "ok" | "check" | "empty";

export interface GlyphData {
  ch: string;
  contours: Contour[];
  lsb: number;  // left side bearing, font units
  rsb: number;  // right side bearing
  status: GlyphStatus;
  note: string | null;
  edited: boolean;
}

export interface FontProject {
  version: 1;
  name: string;
  glyphs: Record<string, GlyphData>;
  kerning: Record<string, number>; // "AV" -> -60 (pairs of two characters)
  kernSource: Record<string, "auto" | "edited">;
  tracking: number;   // added to every advance
  spacing: "tight" | "normal" | "loose";
  trace: { detail: number; smoothness: number; weight: number };
  updatedAt: number;
}

export function emptyProject(): FontProject {
  return {
    version: 1, name: "My Hand", glyphs: {}, kerning: {}, kernSource: {}, tracking: 0, spacing: "normal",
    trace: { detail: 55, smoothness: 65, weight: 50 }, updatedAt: Date.now(),
  };
}

export const pairKey = (a: string, b: string) => a + "\u0000" + b;
export const splitPair = (k: string) => k.split("\u0000") as [string, string];
