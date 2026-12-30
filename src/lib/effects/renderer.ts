import type { DataTexture, EffectDef, Params, RGBA, Uniform } from "./types";

const VERT = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

export type FrameOptions = { time: number; scale: number; transparent?: boolean };

/** Draws one effect onto one canvas with WebGL2. Make a separate instance per export canvas. */
export class EffectRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram | null = null;
  private effect: EffectDef | null = null;
  private tex: WebGLTexture;
  private imgW = 1;
  private imgH = 1;
  private locs = new Map<string, WebGLUniformLocation | null>();
  private src: TexImageSource | null = null;
  private dataTex = new Map<string, WebGLTexture>();
  private dataKey = "";

  constructor(canvas: HTMLCanvasElement, opts: { preserve?: boolean } = {}) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      preserveDrawingBuffer: !!opts.preserve,
    });
    if (!gl) throw new Error("This browser doesn't support WebGL2, which the Effects tool needs.");
    this.gl = gl;

    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  }

  setEffect(effect: EffectDef) {
    if (this.effect === effect) return;
    const gl = this.gl;
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, effect.fragment);
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, "a_pos");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error("Effect shader didn't link: " + gl.getProgramInfoLog(prog));
    }
    if (this.program) gl.deleteProgram(this.program);
    this.program = prog;
    this.effect = effect;
    this.locs.clear();
    this.dataKey = "";
  }

  /** Upload the source image. Colors are premultiplied, so see-through areas give no light. */
  setImage(src: TexImageSource, width: number, height: number) {
    const gl = this.gl;
    this.imgW = width;
    this.imgH = height;
    this.src = src;
    this.dataKey = "";
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  render(params: Params, f: FrameOptions) {
    const gl = this.gl;
    const effect = this.effect;
    if (!effect || !this.program) return;
    const w = this.canvas.width, h = this.canvas.height;
    const loop = effect.loopSeconds(params);
    const time = ((f.time % loop) + loop) % loop;

    gl.viewport(0, 0, w, h);
    gl.useProgram(this.program);
    this.bindQuad();

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    this.set("u_img", 0, true);
    if (effect.textures) {
      this.ensureDataTextures(effect, params);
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
    this.set("u_imgRes", [this.imgW, this.imgH]);
    this.set("u_time", time);
    this.set("u_loop", loop);
    this.set("u_transparent", !!f.transparent);

    const u = effect.uniforms(params, {
      time, loop, scale: f.scale, width: w, height: h,
      imageWidth: this.imgW, imageHeight: this.imgH, transparent: !!f.transparent,
    });
    for (const [k, v] of Object.entries(u)) this.set(k, v);

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Makes (or reuses) the effect's data textures for the current image and params. */
  private ensureDataTextures(effect: EffectDef, params: Params) {
    const spec = effect.textures;
    if (!spec || !this.src) return;
    const key = `${effect.id}|${spec.cacheKey(params)}`;
    if (key === this.dataKey) return;
    const made = cachedDataTextures(this.src, this.imgW, this.imgH, key, () => spec.make(sourceRGBA(this.src!, this.imgW, this.imgH), params));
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
    const ext = this.gl.getExtension("WEBGL_lose_context");
    ext?.loseContext();
  }

  private quad: WebGLBuffer | null = null;
  private bindQuad() {
    const gl = this.gl;
    if (!this.quad) {
      this.quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  private set(name: string, v: Uniform, isSampler = false) {
    const gl = this.gl;
    if (!this.locs.has(name)) this.locs.set(name, gl.getUniformLocation(this.program!, name));
    const loc = this.locs.get(name);
    if (!loc) return; // the shader doesn't use it
    if (v instanceof Float32Array) gl.uniform4fv(loc, v);
    else if (isSampler || typeof v === "boolean") gl.uniform1i(loc, Number(v));
    else if (typeof v === "number") gl.uniform1f(loc, v);
    else if (v.length === 2) gl.uniform2f(loc, v[0], v[1]);
    else gl.uniform3f(loc, v[0], v[1], v[2]);
  }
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
