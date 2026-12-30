// Shared types for the Effects tool. Each effect is a plain object registered in
// registry.ts: its controls are drawn from `controls`, the canvas preview and the
// PNG / video / GIF exports run its WebGL2 fragment shader, and `css()` writes the
// paste-in HTML/CSS snippet.

export type ParamValue = number | boolean | string;
export type Params = Record<string, ParamValue>;

// showIf: "key" shows the control when that toggle is on; "key=value" when a select has that
// value; "key!=value" when it doesn't.
export type Control =
  | { kind: "section"; label: string }
  | { kind: "slider"; key: string; label: string; min: number; max: number; step: number; unit?: string; showIf?: string }
  | { kind: "toggle"; key: string; label: string; showIf?: string }
  | { kind: "color"; key: string; label: string; showIf?: string }
  | { kind: "select"; key: string; label: string; options: { value: string; label: string }[]; showIf?: string };

/** Everything the shader needs besides the effect's own params. */
export type RenderContext = {
  /** Seconds since the loop started, already wrapped to [0, loop). */
  time: number;
  /** Loop length in seconds (from effect.loopSeconds). */
  loop: number;
  /** Output pixels per design (CSS) pixel. Preview uses devicePixelRatio. */
  scale: number;
  /** Output size in pixels. */
  width: number;
  height: number;
  /** Source image size in pixels. */
  imageWidth: number;
  imageHeight: number;
  /** True when exporting a PNG with a see-through background. */
  transparent: boolean;
  /**
   * True when the effect is one layer of a stack. Its u_img is then the layer below's
   * result (already placed with the stack's margin, so the effect's own margin is 0),
   * and it can change every frame.
   */
  stacked?: boolean;
};

/** A Float32Array is sent as an array of vec4 (4 floats per entry). */
export type Uniform = number | boolean | [number, number] | [number, number, number] | Float32Array;

export type SnippetOptions = {
  /** What goes inside url(...): a data: URI or a path on his site. */
  imageUrl: string;
  /** Size the snippet shows at, in CSS pixels. */
  width: number;
  height: number;
  /** Class name prefix, so two snippets on one page don't clash. */
  className: string;
  /** Accessible name for the image. */
  alt: string;
  /** URLs of the effect's extra images (see EffectDef.snippetImages), by key. */
  images?: Record<string, string>;
};

/** Straight (not premultiplied) RGBA pixels, like ImageData. */
export type RGBA = { width: number; height: number; data: Uint8ClampedArray };

/** One float per pixel, row 0 at the top. Sent to the shader as a filtered single-channel texture. */
export type DataTexture = { width: number; height: number; data: Float32Array };

/** Extra textures an effect's shader needs, worked out from the source image in the browser. */
export type DataTextures = {
  /** Changes when the textures need remaking. */
  cacheKey(p: Params): string;
  /** Each key becomes a sampler2D uniform named u_<key>; read its .r channel. */
  make(src: RGBA, p: Params): Record<string, DataTexture>;
};

/** Extra images an effect's snippet needs, made from the source image in the browser. */
export type SnippetImages = {
  /** What to call them in the export panel, plural (default "plate images"). */
  noun?: string;
  /** Which images these params use, and the file-name suffix for each. */
  names(p: Params): { key: string; suffix: string }[];
  /** Changes when the images need remaking. */
  cacheKey(p: Params): string;
  make(src: RGBA, p: Params): Record<string, RGBA>;
};

export type Preset = { name: string; params: Params };

export interface EffectDef {
  id: string;
  name: string;
  blurb: string;
  controls: Control[];
  defaults: Params;
  presets: Preset[];
  /** Seconds in one seamless loop for these params. */
  loopSeconds(p: Params): number;
  /** GLSL ES 3.00 fragment shader. Gets u_img, u_res, u_scale, u_imgRes, u_time, u_loop, u_transparent plus its own uniforms. */
  fragment: string;
  uniforms(p: Params, ctx: RenderContext): Record<string, Uniform>;
  /** Optional: data textures the shader reads besides u_img (e.g. a per-pixel time map). */
  textures?: DataTextures;
  /** Optional: images the snippet uses instead of the original (e.g. one per ink plate). */
  snippetImages?: SnippetImages;
  /** Paste-in snippet: one <style> block and the markup. */
  css(p: Params, o: SnippetOptions): string;
}

export function num(p: Params, k: string): number {
  const v = p[k];
  return typeof v === "number" ? v : parseFloat(String(v)) || 0;
}
export function bool(p: Params, k: string): boolean {
  return p[k] === true || p[k] === "true";
}
export function str(p: Params, k: string): string {
  return String(p[k] ?? "");
}
/** Whether a control's showIf condition holds. */
export function shown(showIf: string | undefined, p: Params): boolean {
  if (!showIf) return true;
  const ne = showIf.indexOf("!=");
  if (ne >= 0) return String(p[showIf.slice(0, ne)]) !== showIf.slice(ne + 2);
  const i = showIf.indexOf("=");
  if (i < 0) return p[showIf] === true;
  return String(p[showIf.slice(0, i)]) === showIf.slice(i + 1);
}

/** "#rrggbb" → [r,g,b] in 0..1. */
export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
