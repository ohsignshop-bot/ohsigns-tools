import { GIFEncoder, quantize, applyPalette } from "gifenc";
import { EffectRenderer, StackRenderer, sourceRGBA } from "./renderer";
import type { EffectDef, Params, SnippetImages } from "./types";
import { bgRgb, layerTime, planStack, stackMargin, type Layer, type StackSettings } from "./stack";

export type SourceImage = {
  /** Decoded image for WebGL. */
  bitmap: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
  width: number;
  height: number;
  /** The original file as a data: URI, for the snippet's embedded image. */
  dataUrl: string;
  name: string;
};

/** One effect, or a stack of them (two or more layers). */
export type Job =
  | { kind?: "single"; effect: EffectDef; params: Params; image: SourceImage }
  | { kind: "stack"; layers: Layer[]; settings: StackSettings; image: SourceImage };

/** Seconds in one seamless loop of the job. */
export function jobLoop(job: Job): number {
  return job.kind === "stack" ? planStack(job.layers, job.settings).loop : job.effect.loopSeconds(job.params);
}

/** Something that draws the job's frames onto its canvas. */
type Drawer = { canvas: HTMLCanvasElement; render(time: number, scale: number, transparent: boolean): void; dispose(): void };

/** Design size (CSS px) → pixel size at a given width, keeping the aspect ratio. */
export function sizeFor(image: SourceImage, designWidth: number, outWidth: number, even = false) {
  let w = Math.max(16, Math.round(outWidth));
  let h = Math.max(16, Math.round((w * image.height) / image.width));
  if (even) { w -= w % 2; h -= h % 2; }
  return { w, h, scale: w / designWidth };
}

function makeRenderer(job: Job, w: number, h: number, attach = false): Drawer {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  if (attach) {
    // Some browsers only stream a canvas that's in the page.
    Object.assign(canvas.style, { position: "fixed", left: "-99999px", top: "0", pointerEvents: "none" });
    document.body.appendChild(canvas);
  }
  if (job.kind === "stack") {
    const r = new StackRenderer(canvas, { preserve: true });
    r.setImage(job.image.bitmap, job.image.width, job.image.height);
    const plan = planStack(job.layers, job.settings);
    const margin = stackMargin(job.layers, job.settings);
    const bg = bgRgb(job.settings);
    return {
      canvas,
      render(time, scale, transparent) {
        r.render(plan.layers.map((lp) => ({ effect: lp.effect, params: lp.params, time: layerTime(plan, lp, time) })), { scale, transparent, margin, bg });
      },
      dispose: () => r.dispose(),
    };
  }
  const r = new EffectRenderer(canvas, { preserve: true });
  r.setEffect(job.effect);
  r.setImage(job.image.bitmap, job.image.width, job.image.height);
  return {
    canvas,
    render: (time, scale, transparent) => r.render(job.params, { time, scale, transparent }),
    dispose: () => r.dispose(),
  };
}

function canvasBlob(c: HTMLCanvasElement, type = "image/png"): Promise<Blob> {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't make the image."))), type));
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export async function exportPng(job: Job, designWidth: number, scale: number, time: number, transparent: boolean) {
  const { w, h } = sizeFor(job.image, designWidth, designWidth * scale);
  const r = makeRenderer(job, w, h);
  try {
    r.render(time, w / designWidth, transparent);
    return await canvasBlob(r.canvas);
  } finally { r.dispose(); }
}

/**
 * Looping GIF. With `transparent`, see-through areas stay see-through: GIF only has
 * on/off transparency, so pixels under half opaque become clear and the rest solid.
 */
export async function exportGif(
  job: Job, designWidth: number, outWidth: number, fps: number,
  onProgress: (f: number) => void, signal?: AbortSignal, transparent = false,
) {
  const { w, h, scale } = sizeFor(job.image, designWidth, outWidth);
  const r = makeRenderer(job, w, h);
  const c2 = document.createElement("canvas");
  c2.width = w; c2.height = h;
  const ctx = c2.getContext("2d", { willReadFrequently: true })!;
  const loop = jobLoop(job);
  const frames = Math.max(1, Math.round(loop * fps));
  const grab = (i: number) => {
    r.render((i / frames) * loop, scale, transparent);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(r.canvas, 0, 0);
    return ctx.getImageData(0, 0, w, h).data;
  };
  try {
    // One palette for the whole loop, from a few frames, so colors don't jump.
    const samples = Math.min(6, frames);
    const step = 3;
    const per = Math.ceil((w * h) / step);
    const pool = new Uint8Array(per * 4 * samples);
    let o = 0;
    for (let s = 0; s < samples; s++) {
      const d = grab(Math.floor((s * frames) / samples));
      for (let p = 0; p < w * h; p += step) {
        if (transparent && d[p * 4 + 3] < 128) continue;
        pool[o++] = d[p * 4]; pool[o++] = d[p * 4 + 1]; pool[o++] = d[p * 4 + 2]; pool[o++] = 255;
      }
    }
    // With transparency, the last palette entry is kept for "clear".
    const colors = o > 0 ? quantize(pool.subarray(0, o), transparent ? 255 : 256) : [[0, 0, 0]];
    const tIdx = colors.length;
    const palette = transparent ? [...colors, [0, 0, 0]] : colors;
    const clear = transparent ? { transparent: true, transparentIndex: tIdx } : {};
    const gif = GIFEncoder();
    const delay = Math.round(1000 / fps);
    for (let i = 0; i < frames; i++) {
      if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
      const px = grab(i);
      const idx = applyPalette(px, colors);
      if (transparent) for (let p = 0; p < w * h; p++) if (px[p * 4 + 3] < 128) idx[p] = tIdx;
      gif.writeFrame(idx, w, h, i === 0 ? { palette, delay, repeat: 0, ...clear } : { delay, ...clear });
      onProgress((i + 1) / frames);
      if (i % 2 === 0) await tick();
    }
    gif.finish();
    return new Blob([gif.bytes()], { type: "image/gif" });
  } finally { r.dispose(); }
}

export type VideoFormat = { label: string; mime: string; ext: "webm" | "mp4" };

export function videoFormats(): VideoFormat[] {
  if (typeof MediaRecorder === "undefined") return [];
  const out: VideoFormat[] = [];
  const mp4 = ["video/mp4;codecs=avc1.42E01E", "video/mp4;codecs=avc1", "video/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
  const webm = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m));
  if (mp4) out.push({ label: "MP4", mime: mp4, ext: "mp4" });
  if (webm) out.push({ label: "WebM", mime: webm, ext: "webm" });
  return out;
}

/**
 * Records the loop in real time (the browser's video encoder only works live).
 * `transparent` keeps see-through areas, which only WebM (VP8/VP9) can carry, and
 * only Chrome and Edge record it; other browsers fill it in.
 */
export async function exportVideo(
  job: Job, designWidth: number, outWidth: number, fmt: VideoFormat, loops: number,
  onProgress: (f: number) => void, signal?: AbortSignal, transparent = false,
) {
  const clear = transparent && fmt.ext === "webm";
  const { w, h, scale } = sizeFor(job.image, designWidth, outWidth, true);
  const r = makeRenderer(job, w, h, true);
  const loop = jobLoop(job);
  const total = loop * loops;
  try {
    r.render(0, scale, clear);
    const stream = r.canvas.captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: fmt.mime, videoBitsPerSecond: 8_000_000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const done = new Promise<void>((res) => { rec.onstop = () => res(); });
    rec.start(250);
    const t0 = performance.now();
    await new Promise<void>((res, rej) => {
      const frame = () => {
        if (signal?.aborted) { rec.stop(); rej(new DOMException("Stopped", "AbortError")); return; }
        const t = (performance.now() - t0) / 1000;
        r.render(Math.min(t, total), scale, clear);
        onProgress(Math.min(1, t / total));
        if (t >= total) { rec.stop(); res(); } else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await done;
    stream.getTracks().forEach((t) => t.stop());
    return new Blob(chunks, { type: fmt.mime.split(";")[0] });
  } finally {
    r.canvas.remove();
    r.dispose();
  }
}

export type MadeImages = {
  /** data: URIs by key, for the embedded snippet and the preview. */
  urls: Record<string, string>;
  /** PNG files by key, for "Download plate images". */
  blobs: Record<string, Blob>;
};

/** Makes an effect's extra snippet images (e.g. ink plates) from the source image. */
export async function makeSnippetImages(spec: SnippetImages, image: SourceImage, params: Params): Promise<MadeImages> {
  const made = spec.make(sourceRGBA(image.bitmap, image.width, image.height), params);
  const c = document.createElement("canvas");
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  const urls: Record<string, string> = {}, blobs: Record<string, Blob> = {};
  for (const [key, m] of Object.entries(made)) {
    // Images can be a different size from the source (e.g. a glow that reaches past it).
    c.width = m.width; c.height = m.height; // also clears the canvas
    const id = ctx.createImageData(m.width, m.height);
    id.data.set(m.data);
    ctx.putImageData(id, 0, 0);
    blobs[key] = await canvasBlob(c);
    urls[key] = await blobDataUrl(blobs[key]);
  }
  return { urls, blobs };
}

function blobDataUrl(b: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(new Error("Couldn't read one of the snippet images."));
    fr.readAsDataURL(b);
  });
}

/** A whole page around the snippet, for the "download .html" button and the live preview. */
export function snippetPage(snippet: string, title: string, bg = "#111") {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title.replace(/</g, "&lt;")}</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: ${bg}; }
  body > div { margin: 16px; }
</style>
</head>
<body>
${snippet}
</body>
</html>
`;
}

export function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export function slug(s: string) {
  return s.toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "image";
}
