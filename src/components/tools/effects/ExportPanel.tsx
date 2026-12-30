import { useEffect, useMemo, useRef, useState } from "react";
import { SectionLabel, Note, WarnBox } from "../../ui/Panel";
import { ActionButton } from "../../ui/ActionButton";
import { SegmentedPicker } from "../../ui/SegmentedPicker";
import { exportGif, exportPng, exportVideo, snippetPage, download, slug, videoFormats, type Job, type MadeImages, type SourceImage, type VideoFormat } from "../../../lib/effects/exports";
import type { EffectDef, Params } from "../../../lib/effects/types";

type Busy = { kind: "png" | "gif" | "video"; progress: number } | null;
type Format = "png" | "video" | "gif" | "css";

/** "/images/logo.png" → "/images/logo-cyan.png". */
function siblingPath(path: string, suffix: string) {
  const clean = path.replace(/["\\\n]/g, "");
  const m = /^(.*?)(\.[a-z0-9]+)?$/i.exec(clean)!;
  return `${m[1]}-${suffix}.png`;
}

/** The one effect a CSS snippet is made from. */
export type SnippetSource = { effect: EffectDef; params: Params; extraImages: MadeImages | null };

export function ExportPanel({ snippet: snip, noSnippetWhy, job, loopS, baseName, classDefault, image, designWidth, getTime }: {
  /** Null when there's no snippet (a stack with two or more layers on); noSnippetWhy says why. */
  snippet: SnippetSource | null;
  noSnippetWhy: string;
  job: Job | null;
  /** Seconds in one loop of what's exported. */
  loopS: number;
  /** File name without the extension. */
  baseName: string;
  classDefault: string;
  image: SourceImage | null; designWidth: number; getTime: () => number;
}) {
  const [format, setFormat] = useState<Format>("png");
  const formats: { value: Format; label: string; sub: string }[] = [
    { value: "png", label: "PNG", sub: "This frame" },
    { value: "video", label: "Video", sub: "MP4 or WebM loop" },
    { value: "gif", label: "GIF", sub: "Loop, for stories" },
    { value: "css", label: "CSS", sub: snip ? "Paste-in snippet" : "One layer only" },
  ];
  return (
    <div className="flex flex-col gap-4">
      <SectionLabel first>What do you want to save?</SectionLabel>
      <div role="group" aria-label="Export format" className="grid grid-cols-4 gap-2 lg:grid-cols-2">
        {formats.map((f) => {
          const on = f.value === format;
          return (
            <button key={f.value} type="button" aria-pressed={on} onClick={() => setFormat(f.value)}
              className={`flex min-h-12 cursor-pointer flex-col items-start justify-center gap-0.5 px-2.5 py-1.5 text-left [touch-action:manipulation] lg:min-h-16 ${on ? "border-3 border-ink bg-yellowb shadow-[3px_3px_0_var(--color-ink)]" : f.value === "css" && !snip ? "border-2 border-dashed border-ink bg-paper" : "border-2 border-ink bg-white"}`}>
              <span className="text-xs font-bold uppercase tracking-wider">{f.label}</span>
              <span className="hidden text-[0.7rem] lg:block">{f.sub}</span>
            </button>
          );
        })}
      </div>
      {format === "css" && (snip
        ? <SnippetSection snip={snip} classDefault={classDefault} image={image} designWidth={designWidth} base={baseName} />
        : <Note>{noSnippetWhy}</Note>)}
      <MediaSection show={format} job={job} loopS={loopS} base={baseName} image={image} designWidth={designWidth} getTime={getTime} />
    </div>
  );
}

function SnippetSection({ snip, classDefault, image, designWidth, base }: {
  snip: SnippetSource; classDefault: string; image: SourceImage | null; designWidth: number; base: string;
}) {
  const { effect, params, extraImages } = snip;
  const [imgMode, setImgMode] = useState<"embed" | "path">("embed");
  const [imgPath, setImgPath] = useState("/images/logo.png");
  const [className, setClassName] = useState("ohfx-crt");
  const [alt, setAlt] = useState("Oh! Signs");
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => { setClassName(classDefault); }, [classDefault]);
  useEffect(() => { if (image) setAlt(image.name.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ")); }, [image]);

  const height = image ? Math.round((designWidth * image.height) / image.width) : 0;
  const safeClass = /^[a-z][a-z0-9-]*$/i.test(className) ? className : "ohfx";
  const extraNames = effect.snippetImages?.names(params) ?? [];
  const waitingExtra = !!effect.snippetImages && !extraImages;
  const noun = effect.snippetImages?.noun ?? "plate images";
  const snippet = useMemo(() => {
    if (!image || waitingExtra) return "";
    const images: Record<string, string> = {};
    for (const { key, suffix } of extraNames) {
      images[key] = imgMode === "embed" ? (extraImages?.urls[key] ?? "") : siblingPath(imgPath, suffix);
    }
    return effect.css(params, {
      imageUrl: imgMode === "embed" ? image.dataUrl : imgPath.replace(/["\\\n]/g, ""),
      width: designWidth, height, className: safeClass, alt, images,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effect, params, image, imgMode, imgPath, designWidth, height, safeClass, alt, extraImages, waitingExtra]);

  const embedSize = imgMode !== "embed" || !image ? 0
    : effect.snippetImages ? extraNames.reduce((n, { key }) => n + (extraImages?.urls[key]?.length ?? 0), 0)
    : image.dataUrl.length;
  const bigEmbed = embedSize > 1_000_000;

  const downloadPlates = async () => {
    if (!extraImages || !image) return;
    for (const { key, suffix } of extraNames) {
      const b = extraImages.blobs[key];
      if (!b) continue;
      download(b, `${slug(image.name)}-${suffix}.png`);
      await new Promise((r) => setTimeout(r, 350)); // browsers drop downloads fired all at once
    }
  };

  const copy = async () => {
    try { await navigator.clipboard.writeText(snippet); setCopied(true); setTimeout(() => setCopied(false), 1600); }
    catch { setErr("Couldn't copy. Select the text in the box and copy it yourself."); }
  };

  return (
    <>
      <SectionLabel first>HTML / CSS snippet</SectionLabel>
      <Note>{(effect.id === "marker" || effect.id === "halftone") ? "Paste it into any page. It's an inline SVG, so it animates with no scripts." : "Paste it into any page. It's CSS only, so it animates with no scripts."}</Note>
      <SegmentedPicker ariaLabel="Image in the snippet" value={imgMode} onChange={setImgMode}
        options={[{ value: "embed", label: "Embed image" }, { value: "path", label: "Link to file" }]} />
      {imgMode === "path" && (
        <div className="flex flex-col gap-1">
          <label htmlFor="fx-path" className="text-[0.7rem] uppercase tracking-widest">Image path or URL on your site</label>
          <input id="fx-path" type="text" value={imgPath} onChange={(e) => setImgPath(e.target.value)} spellCheck={false}
            className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base" />
        </div>
      )}
      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor="fx-class" className="text-[0.7rem] uppercase tracking-widest">Class name</label>
          <input id="fx-class" type="text" value={className} onChange={(e) => setClassName(e.target.value)} spellCheck={false}
            className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base" />
        </div>
        <div className="flex flex-1 flex-col gap-1">
          <label htmlFor="fx-alt" className="text-[0.7rem] uppercase tracking-widest">Alt text</label>
          <input id="fx-alt" type="text" value={alt} onChange={(e) => setAlt(e.target.value)}
            className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base" />
        </div>
      </div>
      {safeClass !== className && <Note>Class names need to start with a letter and use only letters, numbers and dashes, so this uses "ohfx".</Note>}
      {effect.snippetImages && <Note>This snippet uses {extraNames.length} {noun} made from yours{imgMode === "path" ? ", named after your path. Download them and put them next to it on your site." : ", embedded in the code."}</Note>}
      {effect.snippetImages && imgMode === "path" && (
        <ActionButton small onClick={downloadPlates}>{extraImages ? `Download ${extraNames.length} ${noun}` : `Making ${noun}…`}</ActionButton>
      )}
      {waitingExtra && image && <Note>Making the {noun}…</Note>}
      {bigEmbed && <WarnBox>The embedded image{effect.snippetImages ? "s are" : " is"} about {Math.round(embedSize / 1024)} KB of text. For a big image, "Link to file" keeps your page lighter.</WarnBox>}
      <textarea readOnly value={snippet} aria-label="Snippet code" rows={8} spellCheck={false}
        className="w-full resize-y border-2 border-ink bg-paper p-2 font-mono text-[0.7rem] leading-snug" onFocus={(e) => e.currentTarget.select()} />
      <div className="flex flex-wrap gap-2">
        <ActionButton small variant="save" onClick={copy}>{copied ? "Copied" : "Copy snippet"}</ActionButton>
        <ActionButton small onClick={() => download(new Blob([snippetPage(snippet, alt || "Effect")], { type: "text/html" }), `${base}.html`)}>Download .html</ActionButton>
      </div>

      {err && <WarnBox>{err}</WarnBox>}
    </>
  );
}

function MediaSection({ show, job, loopS, base, image, designWidth, getTime }: {
  /** Which format's settings to show. The section stays mounted so a recording keeps going. */
  show: Format;
  job: Job | null; loopS: number; base: string; image: SourceImage | null; designWidth: number; getTime: () => number;
}) {
  const [pngScale, setPngScale] = useState<"1" | "2" | "3">("2");
  const [pngClear, setPngClear] = useState(false);

  const formats = useMemo(() => (typeof window === "undefined" ? [] : videoFormats()), []);
  const [fmtExt, setFmtExt] = useState<string>("");
  const fmt: VideoFormat | undefined = formats.find((f) => f.ext === fmtExt) ?? formats[0];
  const [videoW, setVideoW] = useState("1080");
  const [loops, setLoops] = useState<"1" | "2" | "3">("1");

  const [videoClear, setVideoClear] = useState(false);

  const [gifW, setGifW] = useState("600");
  const [gifClear, setGifClear] = useState(false);
  const [gifFps, setGifFps] = useState<"10" | "20" | "25">("20");

  const [busy, setBusy] = useState<Busy>(null);
  const [err, setErr] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  const run = async (kind: "png" | "gif" | "video", fn: (signal: AbortSignal) => Promise<Blob>, name: string) => {
    if (busy) return;
    setErr("");
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy({ kind, progress: 0 });
    try {
      const blob = await fn(ac.signal);
      download(blob, name);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      abortRef.current = null;
    }
  };
  const progress = (p: number) => setBusy((b) => (b ? { ...b, progress: p } : b));

  const gifFrames = Math.round(loopS * Number(gifFps));
  const height = image ? Math.round((designWidth * image.height) / image.width) : 0;

  return (
    <>
      {show === "png" && (<>
      <SectionLabel>PNG (current frame)</SectionLabel>
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedPicker ariaLabel="PNG size" value={pngScale} onChange={setPngScale}
          options={[{ value: "1", label: "1×" }, { value: "2", label: "2×" }, { value: "3", label: "3×" }]} />
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[0.75rem] uppercase tracking-widest">
          <input type="checkbox" checked={pngClear} onChange={(e) => setPngClear(e.target.checked)} className="h-5 w-5 accent-ink" />
          See-through background
        </label>
      </div>
      <Note>{designWidth * Number(pngScale)} × {height * Number(pngScale)}px. Pause the preview to pick the exact frame.</Note>
      <ActionButton onClick={() => job && run("png", () => exportPng(job, designWidth, Number(pngScale), getTime(), pngClear), `${base}.png`)}>
        {busy?.kind === "png" ? "Making PNG…" : "Download PNG"}
      </ActionButton>
      </>)}

      {show === "video" && (<>
      <SectionLabel>Looping video</SectionLabel>
      {formats.length === 0 ? (
        <Note>This browser can't record video. Try Chrome, Edge, Firefox or Safari.</Note>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            {formats.length > 1 && (
              <SegmentedPicker ariaLabel="Video format" value={fmt?.ext ?? ""} onChange={setFmtExt}
                options={formats.map((f) => ({ value: f.ext, label: f.label }))} />
            )}
            <div className="flex w-28 flex-col gap-1">
              <label htmlFor="fx-vw" className="text-[0.7rem] uppercase tracking-widest">Width px</label>
              <input id="fx-vw" type="number" min={128} max={3840} step={2} value={videoW} onChange={(e) => setVideoW(e.target.value)}
                className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base" />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-[0.7rem] uppercase tracking-widest">Loops</span>
              <SegmentedPicker ariaLabel="Number of loops" value={loops} onChange={setLoops}
                options={[{ value: "1", label: "1" }, { value: "2", label: "2" }, { value: "3", label: "3" }]} />
            </div>
          </div>
          {formats.some((f) => f.ext === "webm") && (
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[0.75rem] uppercase tracking-widest">
              <input type="checkbox" checked={videoClear}
                onChange={(e) => { setVideoClear(e.target.checked); if (e.target.checked) setFmtExt("webm"); }}
                className="h-5 w-5 accent-ink" />
              See-through background (WebM)
            </label>
          )}
          {videoClear && fmt?.ext === "webm" && <Note>See-through WebM is for editing apps and keying. Chrome and Edge keep the clear background; other browsers fill it black. Instagram doesn't take WebM, so for a post or Reel use MP4 on a solid or green background.</Note>}
          {videoClear && fmt?.ext !== "webm" && <Note>MP4 can't be see-through, so this records on the background color.</Note>}
          <Note>{fmt?.label} · records in real time, so it takes {(loopS * Number(loops)).toFixed(1)}s. Keep this tab in front while it records.{formats.length === 1 && fmt?.ext === "webm" ? " This browser only records WebM; Safari and newer Chrome can record MP4." : ""}</Note>
          <ActionButton onClick={() => job && fmt && run("video", (s) => exportVideo(job, designWidth, Math.max(128, parseInt(videoW, 10) || 1080), fmt, Number(loops), progress, s, videoClear), `${base}.${fmt.ext}`)}>
            {busy?.kind === "video" ? `Recording… ${Math.round(busy.progress * 100)}%` : `Record ${fmt?.label}`}
          </ActionButton>
        </>
      )}
      </>)}

      {show === "gif" && (<>
      <SectionLabel>GIF</SectionLabel>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex w-28 flex-col gap-1">
          <label htmlFor="fx-gw" className="text-[0.7rem] uppercase tracking-widest">Width px</label>
          <input id="fx-gw" type="number" min={64} max={1600} step={1} value={gifW} onChange={(e) => setGifW(e.target.value)}
            className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base" />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[0.7rem] uppercase tracking-widest">Frames / sec</span>
          <SegmentedPicker ariaLabel="GIF frame rate" value={gifFps} onChange={setGifFps}
            options={[{ value: "10", label: "10" }, { value: "20", label: "20" }, { value: "25", label: "25" }]} />
        </div>
      </div>
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[0.75rem] uppercase tracking-widest">
        <input type="checkbox" checked={gifClear} onChange={(e) => setGifClear(e.target.checked)} className="h-5 w-5 accent-ink" />
        See-through background
      </label>
      {gifClear && <Note>Good for Instagram Story stickers. GIF transparency is on or off, so soft edges come out a little hard.</Note>}
      <Note>{gifFrames} frames, one loop. GIFs only have 256 colors, so tiny dots get grainy and the file can be big; a smaller width or the video is often better.</Note>
      <ActionButton onClick={() => job && run("gif", (s) => exportGif(job, designWidth, Math.max(64, parseInt(gifW, 10) || 600), Number(gifFps), progress, s, gifClear), `${base}.gif`)}>
        {busy?.kind === "gif" ? `Making GIF… ${Math.round(busy.progress * 100)}%` : "Make GIF"}
      </ActionButton>
      </>)}

      {busy && busy.kind !== "png" && show !== busy.kind && <Note>{busy.kind === "gif" ? "Making the GIF" : "Recording the video"}… {Math.round(busy.progress * 100)}%</Note>}
      {busy && busy.kind !== "png" && <ActionButton small onClick={() => abortRef.current?.abort()}>Stop</ActionButton>}
      {err && <WarnBox>{err}</WarnBox>}
      {!image && <Note>Exports turn on once an image has loaded.</Note>}
    </>
  );
}
