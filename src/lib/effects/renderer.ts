import type { DataTexture, EffectDef, Params, RGBA, Uniform } from "./types";

const VERT = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

export type FrameOptions = { time: number; scale: number; transparent?: boolean };

/** A texture an effect reads as u_img, with the size it stands for. */
type Input = { tex: WebGLTexture; width: number; height: number };
/** What an effect's data textures are worked out from (the source image, or the stack's placed image). */
type TexSource = { src: TexImageSource; width: number; height: number };
type StageFrame = { time: number; scale: number; transparent: boolean; stacked: boolean };

/**
 * One effect's compiled shader and its data textures, on one WebGL2 context. Draws into
 * whatever framebuffer is bound.
 */
class EffectStage {
  readonly effect: EffectDef;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private locs = new Map<string, WebGLUniformLocation | null>();
  private dataTex = new Map<string, WebGLTexture>();
  private dataKey = "";

  constructor(gl: WebGL2RenderingContext, effect: EffectDef) {
    this.gl = gl;
    this.effect = effect;
    this.program = link(gl, effect.fragment, "Effect shader");
  }

  draw(params: Params, input: Input, texSrc: (() => TexSource) | null, f: StageFrame, w: number, h: number) {
    const gl = this.gl;
    const effect = this.effect;
    const loop = effect.loopSeconds(params);
    const time = ((f.time % loop) + loop) % loop;

    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);
    bindQuad(gl);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, input.tex);
    this.set("u_img", 0, true);
    if (effect.textures && texSrc) {
      this.ensureDataTextures(params, texSrc);
      let unit = 1;
      for (const [k, t] of this.dataTex) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, t);
        this.set(`u_${k}`, unit, true);
        unit++;
      }
      gl.activeTexture(gl.TEXTURE0);
    }
    this.set("u_res", [w, h]);
    this.set("u_scale", f.scale);
    this.set("u_imgRes", [input.width, input.height]);
    this.set("u_time", time);
    this.set("u_loop", loop);
    this.set("u_transparent", f.transparent);

    const u = effect.uniforms(params, {
      time, loop, scale: f.scale, width: w, height: h,
      imageWidth: input.width, imageHeight: input.height, transparent: f.transparent, stacked: f.stacked,
    });
    for (const [k, v] of Object.entries(u)) this.set(k, v);

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Makes (or reuses) the effect's data textures for the current image and params. */
  private ensureDataTextures(params: Params, texSrc: () => TexSource) {
    const spec = this.effect.textures!;
    const ts = texSrc();
    const key = `${this.effect.id}|${objectId(ts.src)}|${spec.cacheKey(params)}`;
    if (key === this.dataKey) return;
    const made = cachedDataTextures(ts.src, ts.width, ts.height, key, () => spec.make(sourceRGBA(ts.src, ts.width, ts.height), params));
    const gl = this.gl;
    for (const t of this.dataTex.values()) gl.deleteTexture(t);
    this.dataTex.clear();
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (const [k, d] of Object.entries(made)) {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      // R16F is filterable in WebGL2, so the map is smooth when scaled up.
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, d.width, d.height, 0, gl.RED, gl.FLOAT, d.data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.dataTex.set(k, t);
    }
    this.dataKey = key;
  }

  dispose() {
    const gl = this.gl;
    for (const t of this.dataTex.values()) gl.deleteTexture(t);
    this.dataTex.clear();
    gl.deleteProgram(this.program);
  }

  private set(name: string, v: Uniform, isSampler = false) {
    const gl = this.gl;
    if (!this.locs.has(name)) this.locs.set(name, gl.getUniformLocation(this.program, name));
    const loc = this.locs.get(name);
    if (!loc) return; // the shader doesn't use it
    if (v instanceof Float32Array) gl.uniform4fv(loc, v);
    else if (isSampler || typeof v === "boolean") gl.uniform1i(loc, Number(v));
    else if (typeof v === "number") gl.uniform1f(loc, v);
    else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
    else gl.uniform3f(loc, v[0], v[1], v[2]);
  }
}

function makeContext(canvas: HTMLCanvasElement, preserve: boolean) {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: false,
    antialias: false,
    preserveDrawingBuffer: preserve,
  });
  if (!gl) throw new Error("This browser doesn't support WebGL2, which the Effects tool needs.");
  return gl;
}

/** A texture for the source image. Colors are premultiplied, so see-through areas give no light. */
function uploadSource(gl: WebGL2RenderingContext, tex: WebGLTexture, src: TexImageSource) {
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

/** Draws one effect onto one canvas with WebGL2. Make a separate instance per export canvas. */
export class EffectRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private stage: EffectStage | null = null;
  private tex: WebGLTexture;
  private imgW = 1;
  private imgH = 1;
  private src: TexImageSource | null = null;

  constructor(canvas: HTMLCanvasElement, opts: { preserve?: boolean } = {}) {
    this.canvas = canvas;
    const gl = makeContext(canvas, !!opts.preserve);
    this.gl = gl;
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  }

  setEffect(effect: EffectDef) {
    if (this.stage?.effect === effect) return;
    const next = new EffectStage(this.gl, effect);
    this.stage?.dispose();
    this.stage = next;
  }

  /** Upload the source image. Colors are premultiplied, so see-through areas give no light. */
  setImage(src: TexImageSource, width: number, height: number) {
    this.imgW = width;
    this.imgH = height;
    this.src = src;
    uploadSource(this.gl, this.tex, src);
  }

  render(params: Params, f: FrameOptions) {
    if (!this.stage) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const src = this.src;
    this.stage.draw(
      params,
      { tex: this.tex, width: this.imgW, height: this.imgH },
      src ? () => ({ src, width: this.imgW, height: this.imgH }) : null,
      { time: f.time, scale: f.scale, transparent: !!f.transparent, stacked: false },
      this.canvas.width, this.canvas.height,
    );
  }

  dispose() {
    const ext = this.gl.getExtension("WEBGL_lose_context");
    ext?.loseContext();
  }
}

// ---------- stacks ----------

/** One layer of a stack, ready to draw: its params already have the stack's changes. */
export type StackLayerFrame = { effect: EffectDef; params: Params; time: number };
export type StackFrameOptions = {
  scale: number;
  transparent?: boolean;
  /** Margin round the image, design px (the stack's, used once at the bottom). */
  margin: number;
  /** Background, 0..1, when not see-through. */
  bg: [number, number, number];
};

const PLACE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_img;
uniform vec2 u_res;
uniform vec2 u_imgRes;
uniform float u_pad;
out vec4 outColor;
// Row 0 of the target is the top of the picture, like an uploaded image.
void main() {
  vec2 px = gl_FragCoord.xy;
  vec2 avail = max(u_res - 2.0 * u_pad, vec2(1.0));
  float s = min(avail.x / u_imgRes.x, avail.y / u_imgRes.y);
  vec2 size = u_imgRes * s;
  vec2 q = px - (u_res - size) * 0.5 - size * 0.5;
  vec2 e = size * 0.5 - abs(q);
  float edge = clamp(min(e.x, e.y) + 0.5, 0.0, 1.0);
  outColor = texture(u_img, clamp(q / size + 0.5, 0.0, 1.0)) * edge;
}
`;

const PREMUL_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_res;
out vec4 outColor;
// An effect's see-through output (straight alpha, row 0 at the bottom) becomes the next
// layer's input (premultiplied, row 0 at the top).
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(u_src, ivec2(p.x, int(u_res.y) - 1 - p.y), 0);
  outColor = vec4(s.rgb * s.a, s.a);
}
`;

const COMPOSITE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_res;
uniform bool u_transparent;
uniform vec3 u_bg;
out vec4 outColor;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(u_src, ivec2(p.x, int(u_res.y) - 1 - p.y), 0);
  if (u_transparent) outColor = s.a > 0.0 ? vec4(s.rgb / s.a, s.a) : vec4(0.0);
  else outColor = vec4(u_bg * (1.0 - s.a) + s.rgb, 1.0);
}
`;

type Target = { tex: WebGLTexture; fb: WebGLFramebuffer };

/**
 * Draws a stack of effects onto one canvas. The image is first placed on a canvas-sized
 * texture with the stack's margin; then each layer draws see-through into its own
 * texture, and the next layer reads that as its image. The last one is laid on the
 * background (or left see-through) on the canvas.
 */
export class StackRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private tex: WebGLTexture;
  private imgW = 1;
  private imgH = 1;
  private src: TexImageSource | null = null;
  private stages: EffectStage[] = [];
  private place: Pass;
  private premul: Pass;
  private composite: Pass;
  private tw = 0;
  private th = 0;
  private placed: Target | null = null;
  private raw: Target | null = null;
  private pm: Target[] = [];
  private placedKey = "";

  constructor(canvas: HTMLCanvasElement, opts: { preserve?: boolean } = {}) {
    this.canvas = canvas;
    const gl = makeContext(canvas, !!opts.preserve);
    this.gl = gl;
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    this.place = new Pass(gl, PLACE_FRAG);
    this.premul = new Pass(gl, PREMUL_FRAG);
    this.composite = new Pass(gl, COMPOSITE_FRAG);
  }

  setImage(src: TexImageSource, width: number, height: number) {
    this.imgW = width;
    this.imgH = height;
    this.src = src;
    this.placedKey = "";
    uploadSource(this.gl, this.tex, src);
  }

  render(layers: StackLayerFrame[], f: StackFrameOptions) {
    const gl = this.gl;
    const w = this.canvas.width, h = this.canvas.height;
    if (w < 1 || h < 1) return;
    this.ensureTargets(w, h);
    gl.disable(gl.BLEND);
    const padPx = Math.max(0, Math.min(f.margin * f.scale, w / 2 - 1, h / 2 - 1));

    // 1. The image, placed with the margin. Only redrawn when something changes.
    const key = `${padPx}|${objectId(this.src ?? this)}`;
    if (key !== this.placedKey) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.placed!.fb);
      this.place.run({ u_res: [w, h], u_imgRes: [this.imgW, this.imgH], u_pad: padPx }, this.tex, w, h);
      gl.bindTexture(gl.TEXTURE_2D, this.placed!.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.placedKey = key;
    }

    // Stages follow the layers' effects.
    for (let i = 0; i < layers.length; i++) {
      if (this.stages[i]?.effect !== layers[i].effect) {
        this.stages[i]?.dispose();
        this.stages[i] = new EffectStage(gl, layers[i].effect);
      }
    }
    while (this.stages.length > layers.length) this.stages.pop()!.dispose();

    // What shape-based effects (data textures) read: the image at rest, placed the same way.
    const src = this.src;
    const restSrc = src ? () => restImage(src, this.imgW, this.imgH, w, h, padPx) : null;

    // 2. Each layer reads the one below.
    let input: Input = { tex: this.placed!.tex, width: w, height: h };
    layers.forEach((layer, i) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.raw!.fb);
      this.stages[i].draw(layer.params, input, restSrc, { time: layer.time, scale: f.scale, transparent: true, stacked: true }, w, h);
      const out = this.pm[i % 2];
      gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
      this.premul.run({ u_res: [w, h] }, this.raw!.tex, w, h);
      gl.bindTexture(gl.TEXTURE_2D, out.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
      input = { tex: out.tex, width: w, height: h };
    });

    // 3. Onto the canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.composite.run({ u_res: [w, h], u_transparent: !!f.transparent, u_bg: f.bg }, input.tex, w, h);
  }

  private ensureTargets(w: number, h: number) {
    if (w === this.tw && h === this.th && this.placed) return;
    const gl = this.gl;
    for (const t of [this.placed, this.raw, ...this.pm]) {
      if (!t) continue;
      gl.deleteFramebuffer(t.fb);
      gl.deleteTexture(t.tex);
    }
    this.placed = target(gl, w, h, true);
    this.raw = target(gl, w, h, false);
    this.pm = [target(gl, w, h, true), target(gl, w, h, true)];
    this.tw = w; this.th = h;
    this.placedKey = "";
  }

  dispose() {
    const ext = this.gl.getExtension("WEBGL_lose_context");
    ext?.loseContext();
  }
}

/** A canvas-sized RGBA8 texture to draw into. Mipmapped ones can be read like an uploaded image. */
function target(gl: WebGL2RenderingContext, w: number, h: number, mip: boolean): Target {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  if (mip) gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mip ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fb = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error("This browser couldn't make the textures the layer stack needs.");
  }
  return { tex, fb };
}

/** A small full-screen shader pass that reads one texture (u_src or u_img on unit 0). */
class Pass {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private locs = new Map<string, WebGLUniformLocation | null>();
  constructor(gl: WebGL2RenderingContext, frag: string) {
    this.gl = gl;
    this.program = link(gl, frag, "Stack shader");
  }
  run(u: Record<string, number | boolean | number[]>, tex: WebGLTexture, w: number, h: number) {
    const gl = this.gl;
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);
    bindQuad(gl);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    this.uniform("u_src", 0, true);
    this.uniform("u_img", 0, true);
    for (const [k, v] of Object.entries(u)) this.uniform(k, v);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  private uniform(name: string, v: number | boolean | number[], sampler = false) {
    const gl = this.gl;
    if (!this.locs.has(name)) this.locs.set(name, gl.getUniformLocation(this.program, name));
    const loc = this.locs.get(name);
    if (!loc) return;
    if (sampler || typeof v === "boolean") gl.uniform1i(loc, Number(v));
    else if (typeof v === "number") gl.uniform1f(loc, v);
    else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
    else gl.uniform3f(loc, v[0], v[1], v[2]);
  }
}

/**
 * The image at rest on a canvas of the stack's shape, with its margin, at work size.
 * Shape-based layers (stroke map, sticker outline, halftone cells) are worked out from
 * it, so they line up with the stack's picture.
 */
const restCache = new WeakMap<object, Map<string, TexSource>>();
function restImage(src: TexImageSource, imgW: number, imgH: number, w: number, h: number, padPx: number): TexSource {
  let m = restCache.get(src as object);
  if (!m) { m = new Map(); restCache.set(src as object, m); }
  const k = `${(w / h).toFixed(4)}|${(padPx / w).toFixed(4)}`;
  let v = m.get(k);
  if (!v) {
    const s = Math.min(1, WORK_MAX_SIDE / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
    const pad = padPx * (cw / w);
    const c = document.createElement("canvas");
    c.width = cw; c.height = ch;
    const ctx = c.getContext("2d")!;
    const fit = Math.min(Math.max(1, cw - 2 * pad) / imgW, Math.max(1, ch - 2 * pad) / imgH);
    const dw = imgW * fit, dh = imgH * fit;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src as CanvasImageSource, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
    v = { src: c, width: cw, height: ch };
    if (m.size > 6) m.clear();
    m.set(k, v);
  }
  return v;
}

const quads = new WeakMap<WebGL2RenderingContext, WebGLBuffer>();
function bindQuad(gl: WebGL2RenderingContext) {
  let q = quads.get(gl);
  if (!q) {
    q = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, q);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    quads.set(gl, q);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, q);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
}

const ids = new WeakMap<object, number>();
let nextId = 1;
function objectId(o: object): number {
  let v = ids.get(o);
  if (!v) { v = nextId++; ids.set(o, v); }
  return v;
}

function link(gl: WebGL2RenderingContext, frag: string, what: string) {
  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, frag);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.bindAttribLocation(prog, 0, "a_pos");
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`${what} didn't link: ` + gl.getProgramInfoLog(prog));
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

/** Longest side the effects' CPU work (snippet images, data textures) runs at. */
export const WORK_MAX_SIDE = 1600;

/** The source image's pixels, scaled to at most WORK_MAX_SIDE on its longest side. */
export function sourceRGBA(src: CanvasImageSource | TexImageSource, width: number, height: number): RGBA {
  const s = Math.min(1, WORK_MAX_SIDE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * s)), h = Math.max(1, Math.round(height * s));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(src as CanvasImageSource, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

// Data textures are shared by every renderer drawing the same image (preview and exports).
const dataCache = new WeakMap<object, Map<string, Record<string, DataTexture>>>();
function cachedDataTextures(src: TexImageSource, w: number, h: number, key: string, make: () => Record<string, DataTexture>) {
  let m = dataCache.get(src as object);
  if (!m) { m = new Map(); dataCache.set(src as object, m); }
  const k = `${w}x${h}|${key}`;
  let v = m.get(k);
  if (!v) {
    v = make();
    if (m.size > 8) m.clear();
    m.set(k, v);
  }
  return v;
}

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error("Effect shader didn't compile: " + gl.getShaderInfoLog(s));
  }
  return s;
}
