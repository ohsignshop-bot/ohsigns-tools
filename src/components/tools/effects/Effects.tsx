import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel, SectionLabel, Note, WarnBox } from "../../ui/Panel";
import { ActionButton } from "../../ui/ActionButton";
import { SegmentedPicker } from "../../ui/SegmentedPicker";
import { loadJSON, saveJSON } from "../../../lib/storage";
import { EFFECTS, getEffect, withDefaults } from "../../../lib/effects/registry";
import { EffectRenderer } from "../../../lib/effects/renderer";
import { openImage } from "../../../lib/effects/image";
import { snippetPage, download, type SourceImage } from "../../../lib/effects/exports";
import type { Params } from "../../../lib/effects/types";
import { EffectControls } from "./Controls";
import { ExportPanel } from "./ExportPanel";
import { useSnippetImages } from "./useSnippetImages";

const STORE_KEY = "ohfx:v1";
const SAMPLE = "/effects/sample-logo.png";
const PRESET_APP = "oh-tools-effects";

type Saved = { effect: string; params: Record<string, Params> };

export default function Effects() {
  const saved = useMemo(() => loadJSON<Saved>(STORE_KEY, { effect: EFFECTS[0].id, params: {} }), []);
  const [effectId, setEffectId] = useState(saved.effect);
  const effect = getEffect(effectId);
  const [allParams, setAllParams] = useState<Record<string, Params>>(saved.params ?? {});
  const params = useMemo(() => withDefaults(effect, allParams[effect.id]), [effect, allParams]);

  const [image, setImage] = useState<SourceImage | null>(null);
  const [designWidth, setDesignWidth] = useState(760);
  const [imgError, setImgError] = useState("");
  const [glError, setGlError] = useState("");
  const [playing, setPlaying] = useState(true);
  const [view, setView] = useState<"canvas" | "css">("canvas");
  const [zoom, setZoom] = useState<"fit" | "full">("fit");
  const [dragOver, setDragOver] = useState(false);
  const [presetMsg, setPresetMsg] = useState("");

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<EffectRenderer | null>(null);
  const timeRef = useRef(0);
  const [scrub, setScrub] = useState(0);
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const loop = effect.loopSeconds(params);
  const designHeight = image ? Math.round((designWidth * image.height) / image.width) : Math.round(designWidth / 3);

  // Save settings as they change.
  useEffect(() => { saveJSON(STORE_KEY, { effect: effectId, params: allParams }); }, [effectId, allParams]);

  const setParam = useCallback((key: string, value: Params[string]) => {
    setAllParams((all) => ({ ...all, [effect.id]: { ...withDefaults(effect, all[effect.id]), [key]: value } }));
  }, [effect]);

  const useImage = useCallback(async (blob: Blob, name: string) => {
    setImgError("");
    try {
      const img = await openImage(blob, name);
      setImage(img);
      setDesignWidth(Math.min(760, Math.round(img.width)));
    } catch (e) {
      setImgError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  // Start with the Oh! Signs logo so there's something to look at.
  useEffect(() => {
    fetch(SAMPLE).then((r) => r.blob()).then((b) => useImage(b, "Oh! Signs logo.png")).catch(() => setImgError("Couldn't load the sample image. Upload your own."));
  }, [useImage]);

  // Renderer on the preview canvas.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || rendererRef.current) return;
    try { rendererRef.current = new EffectRenderer(c); }
    catch (e) { setGlError(e instanceof Error ? e.message : String(e)); }
    return () => { rendererRef.current?.dispose(); rendererRef.current = null; };
  }, []);

  const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const pxW = Math.round(designWidth * dpr);
  const pxH = Math.round(designHeight * dpr);

  const draw = useCallback((t: number) => {
    const r = rendererRef.current;
    if (!r || !image) return;
    try { r.render(paramsRef.current, { time: t, scale: dpr }); }
    catch (e) { setGlError(e instanceof Error ? e.message : String(e)); }
  }, [image, dpr]);

  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    try { r.setEffect(effect); } catch (e) { setGlError(e instanceof Error ? e.message : String(e)); }
  }, [effect]);

  useEffect(() => {
    const r = rendererRef.current;
    if (r && image) r.setImage(image.bitmap, image.width, image.height);
  }, [image]);

  // Animation loop.
  useEffect(() => {
    if (view !== "canvas") return;
    if (!playing) { timeRef.current = scrub; draw(scrub); return; }
    let raf = 0, last = performance.now();
    const frame = (now: number) => {
      timeRef.current = (timeRef.current + (now - last) / 1000) % paramsLoop();
      last = now;
      draw(timeRef.current);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
    function paramsLoop() { return effect.loopSeconds(paramsRef.current); }
  }, [playing, scrub, draw, effect, view, pxW, pxH]);

  // Redraw on any change while paused.
  useEffect(() => { if (!playing && view === "canvas") draw(timeRef.current); }, [params, playing, draw, view, pxW, pxH]);

  const togglePlay = () => {
    if (playing) { setScrub(Math.round(timeRef.current * 100) / 100); setPlaying(false); }
    else { timeRef.current = scrub; setPlaying(true); }
  };

  const applyPreset = (p: Params) => {
    setAllParams((all) => ({ ...all, [effect.id]: withDefaults(effect, p) }));
  };

  const savePreset = () => {
    const body = { app: PRESET_APP, version: 1, effect: effect.id, params };
    download(new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }), `${effect.id}-preset.json`);
  };

  const loadPreset = async (file?: File) => {
    if (!file) return;
    setPresetMsg("");
    try {
      const data = JSON.parse(await file.text());
      if (data?.app !== PRESET_APP || typeof data.effect !== "string" || typeof data.params !== "object") throw new Error();
      const e = getEffect(data.effect);
      if (e.id !== data.effect) throw new Error();
      setEffectId(e.id);
      setAllParams((all) => ({ ...all, [e.id]: withDefaults(e, data.params) }));
      setPresetMsg(`Loaded ${file.name}.`);
    } catch {
      setPresetMsg("That file isn't an Effects preset.");
    }
  };

  const onDrop = (ev: React.DragEvent) => {
    ev.preventDefault();
    setDragOver(false);
    const f = ev.dataTransfer.files?.[0];
    if (f) useImage(f, f.name);
  };

  const extraImages = useSnippetImages(effect, image, params);
  const needsExtra = !!effect.snippetImages;

  // Live CSS snippet preview uses the embedded image.
  const cssPreview = useMemo(() => {
    if (view !== "css" || !image || (needsExtra && !extraImages)) return "";
    const snip = effect.css(params, { imageUrl: image.dataUrl, width: designWidth, height: designHeight, className: "ohfx-preview", alt: "Preview", images: extraImages?.urls });
    return snippetPage(snip, "Snippet preview", "#0b0b0b");
  }, [view, image, effect, params, designWidth, designHeight, needsExtra, extraImages]);

  return (
    <div className="flex w-full max-w-6xl flex-col gap-5 lg:flex-row lg:items-start">
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <Panel className="!p-0 overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b-3 border-ink bg-paper px-3 py-2">
            <SegmentedPicker ariaLabel="Preview type" value={view} onChange={setView}
              options={[{ value: "canvas", label: "Preview" }, { value: "css", label: "CSS snippet" }]} />
            {view === "canvas" && (
              <>
                <ActionButton small onClick={togglePlay}>{playing ? "Pause" : "Play"}</ActionButton>
                <SegmentedPicker ariaLabel="Zoom" value={zoom} onChange={setZoom}
                  options={[{ value: "fit", label: "Fit" }, { value: "full", label: "100%" }]} />
              </>
            )}
          </div>

          <div
            className={`relative flex min-h-64 items-center justify-center bg-[#0b0b0b] p-4 ${zoom === "full" ? "overflow-auto" : ""} ${dragOver ? "outline-4 outline-dashed outline-cyanb -outline-offset-8" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            <canvas
              ref={canvasRef} width={pxW} height={pxH}
              aria-label="Effect preview"
              className={view === "canvas" ? "block" : "hidden"}
              style={zoom === "fit" ? { width: designWidth, maxWidth: "100%", height: "auto" } : { width: designWidth, height: designHeight, maxWidth: "none" }}
            />
            {view === "css" && (
              <iframe title="CSS snippet preview" srcDoc={cssPreview} className="h-[min(70vh,560px)] w-full border-0 bg-[#0b0b0b]" sandbox="" />
            )}
            {!image && !imgError && <div className="absolute text-xs text-white">Loading…</div>}
          </div>

          {view === "canvas" && !playing && (
            <div className="flex items-center gap-3 border-t-3 border-ink px-3 py-2">
              <label htmlFor="fx-scrub" className="text-[0.7rem] uppercase tracking-widest">Frame</label>
              <input id="fx-scrub" type="range" min={0} max={loop} step={0.01} value={Math.min(scrub, loop)}
                onChange={(e) => setScrub(parseFloat(e.target.value))} className="w-full accent-ink" />
              <span className="w-14 text-right text-xs">{Math.min(scrub, loop).toFixed(2)}s</span>
            </div>
          )}
          {view === "css" && (
            <div className="border-t-3 border-ink px-3 py-2 text-[0.7rem]">
              {(effect.id === "marker" || effect.id === "halftone")
                ? "This is the paste-in snippet running on its own: an inline SVG that animates with no scripts. It moves the same way as the preview."
                : effect.id === "crt"
                ? "This is the paste-in snippet running on its own, CSS only. It looks close to the preview, but browsers draw the tiny dots a little differently."
                : "This is the paste-in snippet running on its own, CSS only. It moves the same way as the preview."}
            </div>
          )}
          {zoom === "fit" && view === "canvas" && effect.id === "crt" && <div className="border-t-3 border-ink px-3 py-2 text-[0.7rem]">If the preview is shrunk to fit, the dots can shimmer. Switch to 100% to see them true size.</div>}
        </Panel>

        {glError && <WarnBox>{glError}</WarnBox>}
        {imgError && <WarnBox>{imgError}</WarnBox>}

        <ExportPanel effect={effect} params={params} image={image} extraImages={extraImages} designWidth={designWidth} getTime={() => (playing ? timeRef.current : scrub)} />
      </div>

      <div className="flex w-full flex-col gap-4 lg:w-80 lg:shrink-0">
        <Panel>
          <SectionLabel first>Effect</SectionLabel>
          {EFFECTS.length > 1 ? (
            <select value={effect.id} onChange={(e) => setEffectId(e.target.value)} aria-label="Effect"
              className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base">
              {EFFECTS.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          ) : (
            <div className="font-bold uppercase tracking-wide">{effect.name}</div>
          )}
          <Note>{effect.blurb}</Note>

          <SectionLabel>Image</SectionLabel>
          <label className="flex min-h-12 cursor-pointer items-center justify-center border-3 border-ink bg-yellowb px-4 py-2 text-sm font-bold uppercase tracking-wider shadow-[4px_4px_0_var(--color-ink)] active:translate-x-1 active:translate-y-1 active:shadow-none">
            Upload logo or image
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" className="sr-only"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) useImage(f, f.name); e.target.value = ""; }} />
          </label>
          <Note>{image ? `${image.name} · ${image.width} × ${image.height}px` : "PNG with a see-through background works best. Or drop a file on the preview."}</Note>
          <div className="flex flex-col gap-1">
            <label htmlFor="fx-width" className="text-[0.7rem] uppercase tracking-widest">Display width (px)</label>
            <input id="fx-width" type="number" min={64} max={2400} step={1} value={designWidth}
              onChange={(e) => { const n = parseInt(e.target.value, 10); if (n >= 64 && n <= 2400) setDesignWidth(n); }}
              className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base" />
            <Note>How wide it shows on your site. Pixel sizes in the controls (dots, drift, margin) are measured at this width.</Note>
          </div>
        </Panel>

        <Panel>
          <SectionLabel first>Presets</SectionLabel>
          <div className="flex flex-wrap gap-2">
            {effect.presets.map((p) => (
              <button key={p.name} type="button" onClick={() => applyPreset(p.params)}
                className="min-h-9 cursor-pointer border-2 border-ink bg-white px-2 text-[0.7rem] font-bold uppercase tracking-wide hover:bg-paper">
                {p.name}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <ActionButton small onClick={savePreset}>Save preset</ActionButton>
            <label className="flex min-h-11 cursor-pointer items-center border-2 border-ink bg-white px-3 py-1 text-[0.7rem] font-bold uppercase tracking-wider shadow-[3px_3px_0_var(--color-ink)]">
              Load preset
              <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => { loadPreset(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
          </div>
          {presetMsg && <Note>{presetMsg}</Note>}
        </Panel>

        <Panel>
          <EffectControls controls={effect.controls} params={params} onChange={setParam} idPrefix={`fx-${effect.id}`} />
          <Note>One full loop is {loop.toFixed(1)}s. Video and GIF exports are made of whole loops, so they repeat smoothly.</Note>
        </Panel>
      </div>
    </div>
  );
}

