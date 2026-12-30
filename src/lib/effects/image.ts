import type { SourceImage } from "./exports";

const MAX_SIDE = 4096;

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result));
    fr.onerror = () => rej(new Error("Couldn't read that file."));
    fr.readAsDataURL(blob);
  });
}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("That file isn't an image this browser can open."));
    img.src = src;
  });
}

/** Opens an uploaded (or fetched) image: decoded for WebGL, plus the original as a data URI for the snippet. */
export async function openImage(blob: Blob, name: string): Promise<SourceImage> {
  const dataUrl = await readDataUrl(blob);
  const img = await loadImg(dataUrl);
  const isSvg = blob.type.includes("svg") || /\.svg$/i.test(name);
  let w = img.naturalWidth, h = img.naturalHeight;
  if (!w || !h) { w = 1200; h = 1200; } // SVG with no size of its own

  // SVGs are drawn bigger so the dots sample a sharp picture; huge images are scaled down.
  const target = isSvg ? Math.max(w, 1600) : w;
  let scale = target / w;
  if (Math.max(w, h) * scale > MAX_SIDE) scale = MAX_SIDE / Math.max(w, h);

  if (scale === 1 && !isSvg) return { bitmap: img, width: w, height: h, dataUrl, name };

  const cw = Math.round(w * scale), ch = Math.round(h * scale);
  const c = document.createElement("canvas");
  c.width = cw; c.height = ch;
  c.getContext("2d")!.drawImage(img, 0, 0, cw, ch);
  return { bitmap: c, width: cw, height: ch, dataUrl, name };
}
