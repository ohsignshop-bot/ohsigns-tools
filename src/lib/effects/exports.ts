import { GIFEncoder, quantize, applyPalette } from "gifenc";
import { EffectRenderer } from "./renderer";
import type { EffectDef, Params } from "./types";

export type SourceImage = {
  /** Decoded image for WebGL. */
  bitmap: ImageBitmap | HTMLImageElement | HTMLCanvasElement;
  width: number;
  height: number;
  /** The original file as a data: URI, for the snippet's embedded image. */
  dataUrl: string;
  name: string;
};

export type Job = { effect: EffectDef; params: Params; image: SourceImage };

/** Design size (CSS px) → pixel size at a given width, keeping the aspect ratio. */
export function sizeFor(image: SourceImage, designWidth: number, outWidth: number, even = false) {
  let w = Math.max(16, Math.round(outWidth));
  let h = Math.max(16, Math.round((w * image.height) / image.width));
  if (even) { w -= w % 2; h -= h % 2; }
  return { w, h, scale: w / designWidth };
}

function makeRenderer(job: Job, w: number, h: number, attach = false) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  if (attach) {
    // Some browsers only stream a canvas that's in the page.
    Object.assign(canvas.style, { position: "fixed", left: "-99999px", top: "0", pointerEvents: "none" });
    document.body.appendChild(canvas);
  }
  const r = new EffectRenderer(canvas, { preserve: true });
  r.setEffect(job.effect);
  r.setImage(job.image.bitmap, job.image.width, job.image.height);
  return r;
}

function canvasBlob(c: HTMLCanvasElement, type = "image/png"): Promise<Blob> {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't make the image."))), type));
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

export async function exportPng(job: Job, designWidth: number, scale: number, time: number, transparent: boolean) {
  const { w, h } = sizeFor(job.image, designWidth, designWidth * scale);
  const r = makeRenderer(job, w, h);
  try {
    r.render(job.params, { time, scale: w / designWidth, transparent });
    return await canvasBlob(r.canvas);
  } finally { r.dispose(); }
}

export async function exportGif(
  job: Job, designWidth: number, outWidth: number, fps: number,
  onProgress: (f: number) => void, signal?: AbortSignal,
) {
  const { w, h, scale } = sizeFor(job.image, designWidth, outWidth);
  const r = makeRenderer(job, w, h);
  const c2 = document.createElement("canvas");
  c2.width = w; c2.height = h;
  const ctx = c2.getContext("2d", { willReadFrequently: true })!;
  const loop = job.effect.loopSeconds(job.params);
  const frames = Math.max(1, Math.round(loop * fps));
  const grab = (i: number) => {
    r.render(job.params, { time: (i / frames) * loop, scale });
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
        pool[o++] = d[p * 4]; pool[o++] = d[p * 4 + 1]; pool[o++] = d[p * 4 + 2]; pool[o++] = 255;
      }
    }
    const palette = quantize(pool.subarray(0, o), 256);
    const gif = GIFEncoder();
    const delay = Math.round(1000 / fps);
    for (let i = 0; i < frames; i++) {
      if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
      const idx = applyPalette(grab(i), palette);
      gif.writeFrame(idx, w, h, i === 0 ? { palette, delay, repeat: 0 } : { delay });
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

/** Records the loop in real time (the browser's video encoder only works live). */
export async function exportVideo(
  job: Job, designWidth: number, outWidth: number, fmt: VideoFormat, loops: number,
  onProgress: (f: number) => void, signal?: AbortSignal,
) {
  const { w, h, scale } = sizeFor(job.image, designWidth, outWidth, true);
  const r = makeRenderer(job, w, h, true);
  const loop = job.effect.loopSeconds(job.params);
  const total = loop * loops;
  try {
    r.render(job.params, { time: 0, scale });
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
        r.render(job.params, { time: Math.min(t, total), scale });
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
