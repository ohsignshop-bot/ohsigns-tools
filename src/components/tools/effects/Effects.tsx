import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Panel, SectionLabel, Note, WarnBox } from "../../ui/Panel";
import { ActionButton } from "../../ui/ActionButton";
import { SegmentedPicker } from "../../ui/SegmentedPicker";
import { loadJSON, saveJSON } from "../../../lib/storage";
import { EFFECTS, getEffect, withDefaults } from "../../../lib/effects/registry";
import { EffectRenderer, StackRenderer } from "../../../lib/effects/renderer";
import { openImage } from "../../../lib/effects/image";
import { snippetPage, download, slug, type Job, type SourceImage } from "../../../lib/effects/exports";
import type { Control, EffectDef, Params } from "../../../lib/effects/types";
import {
  DEFAULT_STACK, LOOP_MAX, LOOP_MIN, MAX_LAYERS, STACK_PRESETS, bgHex, bgRgb, cleanLayers, layerEffect, layerParams,
  layerTime, newLayer, planStack, presetLayers, settingsWithDefaults, stackMargin, stackWarnings,
  type BgMode, type Layer, type StackSettings,
} from "../../../lib/effects/stack";
import { EffectControls } from "./Controls";
import { ExportPanel, type SnippetSource } from "./ExportPanel";
import { useSnippetImages } from "./useSnippetImages";

const STORE_KEY = "ohfx:v1";
const SAMPLE = "/effects/sample-logo.png";
const PRESET_APP = "oh-tools-effects";

/** What's kept in the browser. Older saves only have `effect` and `params` (one effect). */
type Saved = {
  effect?: string;
  params?: Record<string, Params>;
  layers?: unknown;
  sel?: number;
  stack?: Partial<StackSettings>;
};

function initialLayers(saved: Saved): Layer[] {
  return cleanLayers(saved.layers)
    ?? cleanLayers([{ effect: saved.effect ?? EFFECTS[0].id, on: true, params: saved.params ?? {} }])
    ?? [newLayer(EFFECTS[0].id)];
}

/** In a stack the background belongs to the stack, so each effect's own background controls are hidden. */
function stackControls(controls: Control[]): Control[] {
  const kept = controls.filter((c) =>
    c.kind === "section" ? !/^background/i.test(c.label) : c.key !== "bg" && c.key !== "bgCustom");
  // Drop sections left with nothing under them.
  return kept.filter((c, i) => c.kind !== "section" || (i + 1 < kept.length && kept[i + 1].kind !== "section"));
}

/** A layer's params with the stack's margin and background, for its CSS snippet. */
function withStackLook(effect: EffectDef, params: Params, margin: number, s: StackSettings): Params {
  const out: Params = { ...params };
  if ("pad" in effect.defaults) out.pad = margin;
  const bgControl = effect.controls.find((c) => c.kind !== "section" && c.key === "bg");
  if (bgControl?.kind === "color") out.bg = bgHex(s);
  else if (bgControl) { out.bg = "custom"; out.bgCustom = bgHex(s); }
  return out;
}

/** An effect's background setting as the stack's, so adding a second layer keeps the look. */
function bgFrom(p: Params): Pick<StackSettings, "bg" | "bgCustom"> {
  const v = String(p.bg ?? "");
  const custom = /^#[0-9a-f]{6}$/i.test(String(p.bgCustom)) ? String(p.bgCustom) : DEFAULT_STACK.bgCustom;
  if (/^#[0-9a-f]{6}$/i.test(v)) return { bg: "custom", bgCustom: v };
  if (v === "black" || v === "white" || v === "green" || v === "custom") return { bg: v, bgCustom: custom };
  return { bg: DEFAULT_STACK.bg, bgCustom: DEFAULT_STACK.bgCustom };
}

export default function Effects() {
  const saved = useMemo(() => loadJSON<Saved>(STORE_KEY, {}), []);
  const [layers, setLayers] = useState<Layer[]>(() => initialLayers(saved));
  const [sel, setSel] = useState(() => Math.max(0, Math.min((saved.sel ?? 0) | 0, MAX_LAYERS - 1)));
  const [settings, setSettings] = useState<StackSettings>(() => settingsWithDefaults(saved.stack));
  const selIndex = Math.min(sel, layers.length - 1);
  const selLayer = layers[selIndex];
  const effect = layerEffect(selLayer);
  const params = useMemo(() => layerParams(selLayer), [selLayer]);
  const stackMode = layers.length >= 2;

  const plan = useMemo(() => planStack(layers, settings), [layers, settings]);
  const margin = useMemo(() => stackMargin(layers, settings), [layers, settings]);
  const warnings = useMemo(() => stackWarnings(layers), [layers]);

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
  const stackCanvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<EffectRenderer | null>(null);
  const stackRendererRef = useRef<StackRenderer | null>(null);
  const timeRef = useRef(0);
  const [scrub, setScrub] = useState(0);
  const frameRef = useRef({ stackMode, params, plan, margin, settings });
  frameRef.current = { stackMode, params, plan, margin, settings };

  const loop = stackMode ? plan.loop : effect.loopSeconds(params);
  const loopRef = useRef(loop);
  loopRef.current = loop;
  const designHeight = image ? Math.round((designWidth * image.height) / image.width) : Math.round(designWidth / 3);

  // Save settings as they change.
  useEffect(() => { saveJSON(STORE_KEY, { layers, sel: selIndex, stack: settings }); }, [layers, selIndex, settings]);

  const updateLayer = useCallback((i: number, fn: (l: Layer) => Layer) => {
    setLayers((all) => all.map((l, j) => (j === i ? fn(l) : l)));
  }, []);

  const setParam = useCallback((key: string, value: Params[string]) => {
    updateLayer(selIndex, (l) => {
      const e = layerEffect(l);
      return { ...l, params: { ...l.params, [e.id]: { ...withDefaults(e, l.params[e.id]), [key]: value } } };
    });
  }, [selIndex, updateLayer]);

  const setEffectId = (id: string) => updateLayer(selIndex, (l) => ({ ...l, effect: getEffect(id).id }));
  const setStack = <K extends keyof StackSettings>(k: K, v: StackSettings[K]) => setSettings((s) => ({ ...s, [k]: v }));

  const addLayer = () => {
    if (layers.length >= MAX_LAYERS) return;
    const used = new Set(layers.map((l) => l.effect));
    const next = EFFECTS.find((e) => !used.has(e.id) && e.id !== "crt") ?? EFFECTS[1];
    // Going from one effect to a stack: keep the background it had.
    if (layers.length === 1) setSettings((s) => ({ ...s, ...bgFrom(params) }));
    setLayers((all) => [...all, newLayer(next.id)]);
    setSel(layers.length);
  };
  const removeLayer = (i: number) => {
    if (layers.length <= 1) return;
    setLayers((all) => all.filter((_, j) => j !== i));
    setSel((s) => (s > i ? s - 1 : s === i ? Math.max(0, i - 1) : s));
  };
  /** Moves layer i to index `to` (bottom = 0). */
  const moveLayer = (i: number, to: number) => {
    if (i < 0 || to < 0 || to >= layers.length || to === i) return;
    setLayers((all) => {
      const out = [...all];
      const [l] = out.splice(i, 1);
      out.splice(to, 0, l);
      return out;
    });
    setSel(to);
  };
  const toggleLayer = (i: number) => updateLayer(i, (l) => ({ ...l, on: !l.on }));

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

  // One renderer per preview canvas: a single effect, or a stack.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || rendererRef.current) return;
    try { rendererRef.current = new EffectRenderer(c); }
    catch (e) { setGlError(e instanceof Error ? e.message : String(e)); }
    return () => { rendererRef.current?.dispose(); rendererRef.current = null; };
  }, []);
  useEffect(() => {
    if (!stackMode) return;
    const c = stackCanvasRef.current;
    if (!c || stackRendererRef.current) return;
    try {
      stackRendererRef.current = new StackRenderer(c);
      if (image) stackRendererRef.current.setImage(image.bitmap, image.width, image.height);
    } catch (e) { setGlError(e instanceof Error ? e.message : String(e)); }
  }, [stackMode, image]);
  useEffect(() => () => { stackRendererRef.current?.dispose(); stackRendererRef.current = null; }, []);

  const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const pxW = Math.round(designWidth * dpr);
  const pxH = Math.round(designHeight * dpr);

  const draw = useCallback((t: number) => {
    if (!image) return;
    const f = frameRef.current;
    try {
      if (f.stackMode) {
        const r = stackRendererRef.current;
        if (!r) return;
        r.render(
          f.plan.layers.map((lp) => ({ effect: lp.effect, params: lp.params, time: layerTime(f.plan, lp, t) })),
          { scale: dpr, margin: f.margin, bg: bgRgb(f.settings) },
        );
      } else {
        rendererRef.current?.render(f.params, { time: t, scale: dpr });
      }
    } catch (e) { setGlError(e instanceof Error ? e.message : String(e)); }
  }, [image, dpr]);

  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    try { r.setEffect(effect); } catch (e) { setGlError(e instanceof Error ? e.message : String(e)); }
  }, [effect]);

  useEffect(() => {
    if (!image) return;
    rendererRef.current?.setImage(image.bitmap, image.width, image.height);
    stackRendererRef.current?.setImage(image.bitmap, image.width, image.height);
  }, [image]);

  // Animation loop.
  useEffect(() => {
    if (view !== "canvas") return;
    if (!playing) { timeRef.current = scrub; draw(scrub); return; }
    let raf = 0, last = performance.now();
    const frame = (now: number) => {
      timeRef.current = (timeRef.current + (now - last) / 1000) % loopRef.current;
      last = now;
      draw(timeRef.current);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, scrub, draw, effect, view, pxW, pxH, stackMode]);

  // Redraw on any change while paused.
  useEffect(() => { if (!playing && view === "canvas") draw(timeRef.current); }, [params, layers, settings, playing, draw, view, pxW, pxH]);

  const togglePlay = () => {
    if (playing) { setScrub(Math.round(timeRef.current * 100) / 100); setPlaying(false); }
    else { timeRef.current = scrub; setPlaying(true); }
  };

  const applyPreset = (p: Params) => {
    updateLayer(selIndex, (l) => ({ ...l, params: { ...l.params, [effect.id]: withDefaults(effect, p) } }));
  };

  const applyStackPreset = (i: number) => {
    const p = STACK_PRESETS[i];
    if (!stackMode) setSettings((s) => ({ ...s, ...bgFrom(params) }));
    setLayers(presetLayers(p));
    setSettings((s) => settingsWithDefaults({ ...s, fit: DEFAULT_STACK.fit, loopAuto: true, marginAuto: true, ...p.settings }));
    setSel(p.layers.length - 1);
  };

  const savePreset = () => {
    if (stackMode) {
      const body = {
        app: PRESET_APP, version: 2, kind: "stack",
        layers: layers.map((l) => ({ effect: l.effect, on: l.on, params: { [l.effect]: layerParams(l) } })),
        settings,
      };
      download(new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }), `stack-${layers.map((l) => l.effect).join("-")}.json`);
      return;
    }
    const body = { app: PRESET_APP, version: 1, effect: effect.id, params };
    download(new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }), `${effect.id}-preset.json`);
  };

  const loadPreset = async (file?: File) => {
    if (!file) return;
    setPresetMsg("");
    try {
      const data = JSON.parse(await file.text());
      if (data?.app !== PRESET_APP) throw new Error();
      if (data.kind === "stack") {
        const ls = cleanLayers(data.layers);
        if (!ls) throw new Error();
        setLayers(ls);
        setSettings(settingsWithDefaults(data.settings));
        setSel(ls.length - 1);
        setPresetMsg(`Loaded ${file.name}, ${ls.length} layer${ls.length === 1 ? "" : "s"}.`);
        return;
      }
      if (typeof data.effect !== "string" || typeof data.params !== "object") throw new Error();
      const e = getEffect(data.effect);
      if (e.id !== data.effect) throw new Error();
      // One effect's preset goes on the picked layer.
      updateLayer(selIndex, (l) => ({ ...l, effect: e.id, params: { ...l.params, [e.id]: withDefaults(e, data.params) } }));
      setPresetMsg(stackMode ? `Loaded ${file.name} on the picked layer.` : `Loaded ${file.name}.`);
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

  // The CSS snippet: one effect only. In a stack, it's there when exactly one layer is on.
  const onLayers = layers.filter((l) => l.on);
  const snipLayer = stackMode ? (onLayers.length === 1 ? onLayers[0] : null) : selLayer;
  const snipEffect = snipLayer ? layerEffect(snipLayer) : null;
  const snipParams = useMemo(() => {
    if (!snipLayer || !snipEffect) return {};
    const p = layerParams(snipLayer);
    return stackMode ? withStackLook(snipEffect, p, margin, settings) : p;
  }, [snipLayer, snipEffect, stackMode, margin, settings]);
  const extraImages = useSnippetImages(snipEffect, image, snipParams);
  const needsExtra = !!snipEffect?.snippetImages;
  const snippet: SnippetSource | null = snipEffect ? { effect: snipEffect, params: snipParams, extraImages } : null;
  const noSnippetWhy = stackMode && !snipEffect
    ? onLayers.length === 0
      ? "Every layer is switched off, so there's nothing to make a snippet of."
      : "A stack of two or more effects can't be one CSS snippet. Each effect's snippet redraws your image from its own picture files, so the effect on top can't reach the one underneath with CSS alone. For a website, use the see-through WebM or GIF below. To get one layer's snippet, switch the other layers off."
    : "";

  // Live CSS snippet preview uses the embedded image.
  const cssPreview = useMemo(() => {
    if (view !== "css" || !image || !snipEffect || (needsExtra && !extraImages)) return "";
    const snip = snipEffect.css(snipParams, { imageUrl: image.dataUrl, width: designWidth, height: designHeight, className: "ohfx-preview", alt: "Preview", images: extraImages?.urls });
    return snippetPage(snip, "Snippet preview", "#0b0b0b");
  }, [view, image, snipEffect, snipParams, designWidth, designHeight, needsExtra, extraImages]);

  const job: Job | null = image
    ? stackMode ? { kind: "stack", layers, settings, image } : { effect, params, image }
    : null;
  const baseName = image
    ? `${slug(image.name)}-${stackMode ? onLayers.map((l) => l.effect).join("-") || "stack" : effect.id}`
    : effect.id;
  const shownControls = stackMode ? stackControls(effect.controls) : effect.controls;
  const crtShown = stackMode ? onLayers.some((l) => l.effect === "crt") : effect.id === "crt";
  const retimed = plan.layers.filter((lp) => lp.repeats > 1 || Math.abs(lp.speed - 1) > 0.005);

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
            {[{ ref: canvasRef, on: !stackMode }, { ref: stackCanvasRef, on: stackMode }].map(({ ref, on }, i) => (
              <canvas
                key={i} ref={ref} width={pxW} height={pxH}
                aria-label="Effect preview"
                className={view === "canvas" && on ? "block" : "hidden"}
                style={zoom === "fit" ? { width: designWidth, maxWidth: "100%", height: "auto" } : { width: designWidth, height: designHeight, maxWidth: "none" }}
              />
            ))}
            {view === "css" && snipEffect && (
              <iframe title="CSS snippet preview" srcDoc={cssPreview} className="h-[min(70vh,560px)] w-full border-0 bg-[#0b0b0b]" sandbox="" />
            )}
            {view === "css" && !snipEffect && (
              <div className="max-w-md border-2 border-white/60 p-4 text-xs text-white">{noSnippetWhy}</div>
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
          {view === "css" && snipEffect && (
            <div className="border-t-3 border-ink px-3 py-2 text-[0.7rem]">
              {stackMode ? `Only ${snipEffect.name} is switched on, so this is its snippet, with the stack's margin and background. ` : ""}
              {(snipEffect.id === "marker" || snipEffect.id === "halftone")
                ? "This is the paste-in snippet running on its own: an inline SVG that animates with no scripts. It moves the same way as the preview."
                : snipEffect.id === "crt"
                ? "This is the paste-in snippet running on its own, CSS only. It looks close to the preview, but browsers draw the tiny dots a little differently."
                : "This is the paste-in snippet running on its own, CSS only. It moves the same way as the preview."}
            </div>
          )}
          {zoom === "fit" && view === "canvas" && crtShown && <div className="border-t-3 border-ink px-3 py-2 text-[0.7rem]">If the preview is shrunk to fit, the dots can shimmer. Switch to 100% to see them true size.</div>}
        </Panel>

        {glError && <WarnBox>{glError}</WarnBox>}
        {imgError && <WarnBox>{imgError}</WarnBox>}

        <ExportPanel
          snippet={snippet} noSnippetWhy={noSnippetWhy} job={job} loopS={loop} baseName={baseName}
          classDefault={`ohfx-${snipEffect?.id ?? "stack"}`} image={image} designWidth={designWidth}
          getTime={() => (playing ? timeRef.current : scrub)}
        />
      </div>

      <div className="flex w-full flex-col gap-4 lg:w-80 lg:shrink-0">
        <Panel>
          <SectionLabel first>{stackMode ? "Layers" : "Effect"}</SectionLabel>
          {stackMode && (
            <>
              <Note>Top layer first. Each layer works on the result of the ones under it. Pick a layer to change its settings.</Note>
              <div className="flex flex-col gap-1.5" role="list" aria-label="Layers">
                {layers.map((l, i) => ({ l, i })).reverse().map(({ l, i }) => {
                  const name = layerEffect(l).name;
                  const selected = i === selIndex;
                  return (
                    <div key={l.uid} role="listitem" className={`flex items-center gap-1 border-2 border-ink pl-2 ${selected ? "bg-yellowb" : "bg-white"}`}>
                      <input type="checkbox" checked={l.on} onChange={() => toggleLayer(i)} aria-label={`Show ${name}`} className="h-5 w-5 shrink-0 accent-ink" />
                      <button type="button" onClick={() => setSel(i)} aria-pressed={selected}
                        className={`min-h-11 flex-1 cursor-pointer px-1 text-left text-[0.75rem] font-bold uppercase tracking-wide ${l.on ? "" : "line-through opacity-50"}`}>
                        {name}
                      </button>
                      <button type="button" onClick={() => moveLayer(i, i + 1)} disabled={i === layers.length - 1} aria-label={`Move ${name} up`}
                        className="min-h-11 w-8 cursor-pointer text-sm disabled:cursor-default disabled:opacity-25">↑</button>
                      <button type="button" onClick={() => moveLayer(i, i - 1)} disabled={i === 0} aria-label={`Move ${name} down`}
                        className="min-h-11 w-8 cursor-pointer text-sm disabled:cursor-default disabled:opacity-25">↓</button>
                      <button type="button" onClick={() => removeLayer(i)} aria-label={`Remove ${name}`}
                        className="min-h-11 w-8 cursor-pointer border-l-2 border-ink text-sm">✕</button>
                    </div>
                  );
                })}
              </div>
              {warnings.map((w) => {
                const i = layers.findIndex((l) => l.uid === w.uid);
                return (
                  <WarnBox key={w.uid}>
                    <div className="flex flex-col gap-2">
                      <span>{w.text}</span>
                      <button type="button" onClick={() => moveLayer(i, w.moveTo)}
                        className="min-h-9 cursor-pointer self-start border-2 border-ink bg-white px-2 text-[0.7rem] font-bold uppercase tracking-wide">{w.moveLabel}</button>
                    </div>
                  </WarnBox>
                );
              })}
            </>
          )}
          {EFFECTS.length > 1 ? (
            <div className="flex flex-col gap-1">
              {stackMode && <label htmlFor="fx-effect" className="text-[0.7rem] uppercase tracking-widest">Effect on the picked layer</label>}
              <select id="fx-effect" value={effect.id} onChange={(e) => setEffectId(e.target.value)} aria-label="Effect"
                className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base">
                {EFFECTS.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </div>
          ) : (
            <div className="font-bold uppercase tracking-wide">{effect.name}</div>
          )}
          <Note>{effect.blurb}</Note>
          {layers.length < MAX_LAYERS && (
            <ActionButton small onClick={addLayer}>{stackMode ? "Add a layer on top" : "Add another effect on top"}</ActionButton>
          )}
          {!stackMode && <Note>Stack effects like layers, for example a glitch over the holographic foil.</Note>}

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

        {stackMode && (
          <Panel>
            <SectionLabel first>Stack</SectionLabel>
            <div className="flex flex-col gap-1">
              <label htmlFor="fx-stack-bg" className="text-[0.7rem] uppercase tracking-widest">Background (preview, MP4, solid GIF)</label>
              <select id="fx-stack-bg" value={settings.bg} onChange={(e) => setStack("bg", e.target.value as BgMode)}
                className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base">
                <option value="black">Black</option>
                <option value="white">White</option>
                <option value="green">Green, for keying out</option>
                <option value="custom">Pick a color</option>
              </select>
            </div>
            {settings.bg === "custom" && (
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="fx-stack-bgc" className="text-[0.7rem] uppercase tracking-widest">Color</label>
                <input id="fx-stack-bgc" type="color" value={bgHex(settings)} onChange={(e) => setStack("bgCustom", e.target.value)}
                  className="h-9 w-12 cursor-pointer border-2 border-ink bg-white p-0.5" />
              </div>
            )}

            <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border-2 border-ink bg-white px-3">
              <span className="text-[0.75rem] uppercase tracking-widest">Loop length: automatic</span>
              <input type="checkbox" checked={settings.loopAuto} onChange={(e) => setStack("loopAuto", e.target.checked)} className="h-5 w-5 accent-ink" />
            </label>
            {!settings.loopAuto && (
              <div className="flex flex-col gap-1">
                <div className="flex items-baseline justify-between">
                  <label htmlFor="fx-stack-loop" className="text-[0.7rem] uppercase tracking-widest">Loop length</label>
                  <span className="text-xs">{settings.loop.toFixed(1)}s</span>
                </div>
                <input id="fx-stack-loop" type="range" min={LOOP_MIN} max={LOOP_MAX} step={0.1} value={settings.loop}
                  onChange={(e) => setStack("loop", parseFloat(e.target.value))} className="min-h-8 w-full accent-ink" />
              </div>
            )}
            <div className="flex flex-col gap-1">
              <span className="text-[0.7rem] uppercase tracking-widest">Shorter layers</span>
              <SegmentedPicker ariaLabel="How shorter layers fit the loop" value={settings.fit} onChange={(v) => setStack("fit", v)}
                options={[{ value: "repeat", label: "Repeat" }, { value: "stretch", label: "Play once" }]} />
            </div>
            <Note>
              One full loop is {plan.loop.toFixed(1)}s.{" "}
              {retimed.length === 0
                ? "Every layer plays once, at its own speed."
                : retimed.map((lp) => {
                    const pct = Math.round((lp.speed - 1) * 100);
                    const speed = pct === 0 ? "" : pct > 0 ? `, ${pct}% faster` : `, ${-pct}% slower`;
                    return `${lp.effect.name} plays ${lp.repeats}×${speed}.`;
                  }).join(" ")}
            </Note>

            <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border-2 border-ink bg-white px-3">
              <span className="text-[0.75rem] uppercase tracking-widest">Margin: automatic</span>
              <input type="checkbox" checked={settings.marginAuto} onChange={(e) => setStack("marginAuto", e.target.checked)} className="h-5 w-5 accent-ink" />
            </label>
            {!settings.marginAuto && (
              <div className="flex flex-col gap-1">
                <div className="flex items-baseline justify-between">
                  <label htmlFor="fx-stack-margin" className="text-[0.7rem] uppercase tracking-widest">Margin</label>
                  <span className="text-xs">{settings.margin}px</span>
                </div>
                <input id="fx-stack-margin" type="range" min={0} max={200} step={1} value={settings.margin}
                  onChange={(e) => setStack("margin", parseInt(e.target.value, 10))} className="min-h-8 w-full accent-ink" />
              </div>
            )}
            <Note>The image gets one margin of {margin}px for the whole stack{settings.marginAuto ? ", the biggest of the layers' own Margin settings" : ""}, so glows and tilts have room and margins don't add up.</Note>
          </Panel>
        )}

        <Panel>
          <SectionLabel first>{stackMode ? `Presets for ${effect.name}` : "Presets"}</SectionLabel>
          <div className="flex flex-wrap gap-2">
            {effect.presets.map((p) => (
              <button key={p.name} type="button" onClick={() => applyPreset(p.params)}
                className="min-h-9 cursor-pointer border-2 border-ink bg-white px-2 text-[0.7rem] font-bold uppercase tracking-wide hover:bg-paper">
                {p.name}
              </button>
            ))}
          </div>
          <SectionLabel>Ready-made stacks</SectionLabel>
          <div className="flex flex-wrap gap-2">
            {STACK_PRESETS.map((p, i) => (
              <button key={p.name} type="button" onClick={() => applyStackPreset(i)}
                title={p.layers.map((x) => getEffect(x.effect).name).join(" + ")}
                className="min-h-9 cursor-pointer border-2 border-ink bg-white px-2 text-[0.7rem] font-bold uppercase tracking-wide hover:bg-paper">
                {p.name}
              </button>
            ))}
          </div>
          <Note>A ready-made stack replaces the layers you have now. Save first to keep them.</Note>
          <div className="flex flex-wrap gap-2">
            <ActionButton small onClick={savePreset}>{stackMode ? "Save stack" : "Save preset"}</ActionButton>
            <label className="flex min-h-11 cursor-pointer items-center border-2 border-ink bg-white px-3 py-1 text-[0.7rem] font-bold uppercase tracking-wider shadow-[3px_3px_0_var(--color-ink)]">
              Load preset
              <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => { loadPreset(e.target.files?.[0]); e.target.value = ""; }} />
            </label>
          </div>
          {stackMode && <Note>Save stack keeps every layer, its settings and the stack's settings in one file. An effect's own preset file loads onto the picked layer.</Note>}
          {presetMsg && <Note>{presetMsg}</Note>}
        </Panel>

        <Panel>
          {stackMode && <SectionLabel first>{effect.name} settings</SectionLabel>}
          <EffectControls controls={shownControls} params={params} onChange={setParam} idPrefix={`fx-${selLayer.uid}-${effect.id}`} />
          {stackMode
            ? <Note>The background is set for the whole stack. This layer's own loop is {effect.loopSeconds(params).toFixed(1)}s.</Note>
            : <Note>One full loop is {loop.toFixed(1)}s. Video and GIF exports are made of whole loops, so they repeat smoothly.</Note>}
        </Panel>
      </div>
    </div>
  );
}
