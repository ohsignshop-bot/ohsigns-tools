import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SectionLabel, Note, WarnBox } from "../../ui/Panel";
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

/** The phone has three tabs; on a computer Layers and Settings share one Edit tab. */
type Tab = "layers" | "settings" | "export";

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
  const [tab, setTab] = useState<Tab>("layers");
  /** Phone only: a smaller preview leaves more room for the settings below it. */
  const [compact, setCompact] = useState(false);
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // The preview's box, so the picture can be fitted inside it whatever the window size.
  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setStage({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stackCanvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<EffectRenderer | null>(null);
  const stackRendererRef = useRef<StackRenderer | null>(null);
  const timeRef = useRef(0);
  // The frame slider and clock follow the animation without re-rendering the page each frame.
  const scrubRef = useRef<HTMLInputElement>(null);
  const clockRef = useRef<HTMLSpanElement>(null);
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
      // The first frame's timestamp can be a little before `last`, so never step backwards.
      timeRef.current = (timeRef.current + Math.max(0, now - last) / 1000) % loopRef.current;
      last = now;
      draw(timeRef.current);
      if (scrubRef.current) scrubRef.current.value = String(timeRef.current);
      if (clockRef.current) clockRef.current.textContent = timeRef.current.toFixed(2);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, scrub, draw, effect, view, pxW, pxH, stackMode]);

  // Redraw on any change while paused.
  useEffect(() => { if (!playing && view === "canvas") draw(timeRef.current); }, [params, layers, settings, playing, draw, view, pxW, pxH]);

  // While paused, the frame slider shows the picked frame.
  useEffect(() => {
    if (!playing && scrubRef.current) scrubRef.current.value = String(Math.min(scrub, loop));
  }, [playing, scrub, loop]);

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

  // ---- Layout: the preview stays in view; the panel (or the phone's sheet) scrolls on its own. ----

  const fitW = Math.max(1, Math.min(
    designWidth,
    stage.w || designWidth,
    stage.h ? (stage.h * designWidth) / designHeight : designWidth,
  ));
  const canvasStyle = zoom === "fit"
    ? { width: fitW, height: (fitW * designHeight) / designWidth }
    : { width: designWidth, height: designHeight, maxWidth: "none" as const };

  const onScrub = (v: number) => {
    if (playing) setPlaying(false);
    timeRef.current = v;
    setScrub(v);
  };

  const pickLayer = (i: number, openSettings: boolean) => {
    setSel(i);
    if (openSettings) { setTab("settings"); setCompact(true); }
  };
  const showTab = (t: Tab) => { setTab(t); setCompact(t === "settings"); };

  // Drag a layer by its handle to reorder (works with touch, pen and mouse).
  const onHandleDown = (i: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ from: i, over: i });
  };
  const onHandleMove = (e: React.PointerEvent) => {
    if (!drag || !listRef.current) return;
    const rows = Array.from(listRef.current.children) as HTMLElement[];
    let shown = rows.findIndex((r) => e.clientY < r.getBoundingClientRect().bottom);
    if (shown < 0) shown = rows.length - 1;
    const over = layers.length - 1 - shown; // the list shows the top layer first
    if (over !== drag.over) setDrag({ ...drag, over });
  };
  const onHandleUp = () => {
    if (drag && drag.over !== drag.from) moveLayer(drag.from, drag.over);
    setDrag(null);
  };
  const closeMenu = (e: React.MouseEvent) => e.currentTarget.closest("details")?.removeAttribute("open");

  const uploadInput = (
    <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" className="sr-only"
      onChange={(e) => { const f = e.target.files?.[0]; if (f) useImage(f, f.name); e.target.value = ""; }} />
  );
  const tabBtn = (active: boolean, extra = "") =>
    `min-h-12 flex-1 cursor-pointer text-xs font-bold uppercase tracking-widest [touch-action:manipulation] ${active ? "bg-ink text-white" : "bg-white text-ink"} ${extra}`;
  const chip = "min-h-9 shrink-0 cursor-pointer whitespace-nowrap border-2 border-ink px-2.5 text-[0.7rem] font-bold uppercase tracking-wide [touch-action:manipulation]";
  const eye = (on: boolean) => (
    <svg width="20" height="14" viewBox="0 0 20 14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M1 7c2.5-4 5.5-6 9-6s6.5 2 9 6c-2.5 4-5.5 6-9 6S3.5 11 1 7Z" />
      {on ? <circle cx="10" cy="7" r="2.5" /> : <path d="M3 13 17 1" />}
    </svg>
  );

  const editShown = tab !== "export" ? "lg:flex" : "lg:hidden";
  const layersShown = `${tab === "layers" ? "flex" : "hidden"} ${editShown}`;
  const settingsShown = `${tab === "settings" ? "flex" : "hidden"} ${editShown}`;

  const previewBtns = (
    <SegmentedPicker ariaLabel="Preview type" value={view} onChange={setView}
      options={[{ value: "canvas", label: "Preview" }, { value: "css", label: "CSS snippet" }]} />
  );

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      {/* Desktop top bar */}
      <div className="hidden shrink-0 items-center gap-4 border-b-3 border-ink bg-white px-5 py-2.5 lg:flex">
        <div aria-hidden="true" className="border-b-3 border-ink pb-0.5 text-base font-bold uppercase tracking-widest">Effects</div>
        <div className="ml-2">{previewBtns}</div>
        <div className="flex-1" />
        <label className="flex min-h-10 cursor-pointer items-center border-2 border-ink bg-white px-3 text-[0.7rem] font-bold uppercase tracking-wider shadow-[3px_3px_0_var(--color-ink)] active:translate-x-1 active:translate-y-1 active:shadow-none">
          Upload image{uploadInput}
        </label>
        <span className="max-w-56 text-[0.7rem] leading-snug">
          {image ? `${image.name} · ${image.width} × ${image.height}px · shown ${designWidth}px wide` : "PNG with a see-through background works best."}
        </span>
        <button type="button" aria-pressed={tab === "export"} onClick={() => showTab(tab === "export" ? "layers" : "export")}
          className={`min-h-11 cursor-pointer border-3 border-ink px-4 text-xs font-bold uppercase tracking-wider ${tab === "export" ? "translate-x-1 translate-y-1 bg-ink text-white" : "bg-yellowb shadow-[4px_4px_0_var(--color-ink)]"}`}>
          Export ↓
        </button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Preview */}
        <section aria-label="Preview" className="flex shrink-0 flex-col lg:min-w-0 lg:flex-1 lg:shrink lg:p-5">
          <div
            className={`relative flex min-h-0 flex-col bg-[#0b0b0b] lg:flex-1 lg:border-3 lg:border-b-0 lg:border-ink ${compact ? "h-[24dvh] min-h-32" : "h-[36dvh] min-h-44"} lg:h-auto ${dragOver ? "outline-4 outline-dashed outline-cyanb -outline-offset-8" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
          >
            <div ref={stageRef} className={`flex min-h-0 flex-1 p-3 ${zoom === "full" && view === "canvas" ? "overflow-auto" : "items-center justify-center overflow-hidden"}`}>
              {[{ ref: canvasRef, on: !stackMode }, { ref: stackCanvasRef, on: stackMode }].map(({ ref, on }, i) => (
                <canvas
                  key={i} ref={ref} width={pxW} height={pxH}
                  aria-label="Effect preview"
                  className={`${view === "canvas" && on ? "block" : "hidden"} ${zoom === "full" ? "m-auto shrink-0" : ""}`}
                  style={canvasStyle}
                />
              ))}
              {view === "css" && snipEffect && (
                <iframe title="CSS snippet preview" srcDoc={cssPreview} className="h-full w-full border-0 bg-[#0b0b0b]" sandbox="" />
              )}
              {view === "css" && !snipEffect && (
                <div className="max-h-full max-w-md overflow-auto border-2 border-white/60 p-3 text-xs text-white">{noSnippetWhy}</div>
              )}
              {!image && !imgError && <div className="absolute inset-0 flex items-center justify-center text-xs text-white">Loading…</div>}
            </div>

            <div className="absolute left-2 top-2 lg:hidden">
              <div role="group" aria-label="Preview type" className="flex border-2 border-white text-[0.7rem] font-bold">
                {(["canvas", "css"] as const).map((v) => (
                  <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}
                    className={`min-h-8 cursor-pointer px-2 ${view === v ? "bg-white text-ink" : "bg-black/60 text-white"}`}>
                    {v === "canvas" ? "Preview" : "CSS"}
                  </button>
                ))}
              </div>
            </div>
            {stackMode && (
              <div className="absolute left-2 top-2 hidden border-2 border-ink bg-white px-2 py-0.5 text-[0.7rem] font-bold uppercase tracking-wide lg:block">
                {layers.length} layers · {tab === "export" ? "ready to export" : `editing ${effect.name}`}
              </div>
            )}
            {view === "canvas" && (
              <div role="group" aria-label="Zoom" className="absolute right-2 top-2 flex border-2 border-white text-[0.7rem] font-bold">
                {(["fit", "full"] as const).map((z) => (
                  <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)}
                    className={`min-h-8 cursor-pointer px-2.5 ${zoom === z ? "bg-white text-ink" : "bg-black/60 text-white"}`}>
                    {z === "fit" ? "Fit" : "100%"}
                  </button>
                ))}
              </div>
            )}
            {zoom === "fit" && view === "canvas" && crtShown && (
              <div className="absolute bottom-1 left-2 right-2 text-center text-[0.65rem] text-white/80">Shrunk to fit, the dots can shimmer. Try 100% to see them true size.</div>
            )}
          </div>

          {view === "canvas" ? (
            <div className="flex min-h-12 shrink-0 items-center gap-3 border-b-3 border-ink bg-white px-2.5 lg:min-h-14 lg:border-3 lg:px-3.5 lg:shadow-[6px_6px_0_var(--color-ink)]">
              <button type="button" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"}
                className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center border-2 border-ink bg-yellowb">
                {playing
                  ? <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><rect x="2" y="1" width="3.5" height="12" fill="currentColor" /><rect x="8.5" y="1" width="3.5" height="12" fill="currentColor" /></svg>
                  : <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1l10 6-10 6z" fill="currentColor" /></svg>}
              </button>
              <label htmlFor="fx-scrub" className="hidden text-[0.7rem] uppercase tracking-widest lg:block">Frame</label>
              <input id="fx-scrub" ref={scrubRef} type="range" min={0} max={loop} step={0.01} defaultValue={0}
                aria-label="Frame" onChange={(e) => onScrub(parseFloat(e.target.value))} className="min-h-8 w-full accent-ink" />
              <span className="shrink-0 whitespace-nowrap text-xs">
                {playing ? <span ref={clockRef}>0.00</span> : Math.min(scrub, loop).toFixed(2)} / {loop.toFixed(1)}s
              </span>
            </div>
          ) : (
            <div className="shrink-0 border-b-3 border-ink bg-white px-3 py-2 text-[0.7rem] lg:border-3 lg:shadow-[6px_6px_0_var(--color-ink)]">
              {snipEffect
                ? <>
                    {stackMode ? `Only ${snipEffect.name} is switched on, so this is its snippet, with the stack's margin and background. ` : ""}
                    {(snipEffect.id === "marker" || snipEffect.id === "halftone")
                      ? "The paste-in snippet running on its own: an inline SVG that animates with no scripts."
                      : snipEffect.id === "crt"
                      ? "The paste-in snippet running on its own, CSS only. Browsers draw the tiny dots a little differently."
                      : "The paste-in snippet running on its own, CSS only. It moves the same way as the preview."}
                  </>
                : "No snippet for this stack. Export the see-through WebM or GIF instead."}
            </div>
          )}
        </section>

        {/* Panel: tabs, then the part that scrolls */}
        <aside aria-label="Layers, settings and export" className="flex min-h-0 flex-1 flex-col bg-white lg:w-[400px] lg:flex-none lg:border-l-3 lg:border-ink">
          <button type="button" onClick={() => setCompact((c) => !c)} aria-label={compact ? "Make the preview bigger" : "Make the preview smaller"}
            className="flex h-5 shrink-0 cursor-pointer items-center justify-center lg:hidden">
            <span aria-hidden="true" className="h-1.5 w-11 bg-ink" />
          </button>
          <div role="tablist" aria-label="Panel" className="flex shrink-0 border-y-3 border-ink lg:hidden">
            {(["layers", "settings", "export"] as const).map((t, i) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => showTab(t)}
                className={tabBtn(tab === t, i ? "border-l-3 border-ink" : "")}>
                {t === "layers" ? "Layers" : t === "settings" ? "Settings" : "Export"}
              </button>
            ))}
          </div>
          <div role="tablist" aria-label="Panel" className="hidden shrink-0 border-b-3 border-ink lg:flex">
            <button type="button" role="tab" aria-selected={tab !== "export"} onClick={() => showTab("layers")} className={tabBtn(tab !== "export")}>Edit</button>
            <button type="button" role="tab" aria-selected={tab === "export"} onClick={() => showTab("export")} className={tabBtn(tab === "export", "border-l-3 border-ink")}>Export</button>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-3.5 py-3.5 lg:px-4.5 lg:py-4">
            {glError && <WarnBox>{glError}</WarnBox>}
            {imgError && <WarnBox>{imgError}</WarnBox>}

            {/* Layers */}
            <div className={`${layersShown} flex-col gap-2.5`}>
              <div className="flex items-center gap-2">
                <span className="flex-1 text-[0.7rem] font-bold uppercase tracking-widest">{stackMode ? "Layers · top first" : "Layers"}</span>
                {layers.length < MAX_LAYERS && (
                  <button type="button" onClick={addLayer}
                    className="min-h-10 cursor-pointer border-2 border-ink bg-white px-3 text-[0.7rem] font-bold uppercase tracking-wider shadow-[3px_3px_0_var(--color-ink)] active:translate-x-1 active:translate-y-1 active:shadow-none">
                    + Add effect
                  </button>
                )}
              </div>
              <div ref={listRef} className="flex flex-col gap-1.5" role="list" aria-label="Layers">
                {layers.map((l, i) => ({ l, i })).reverse().map(({ l, i }) => {
                  const name = layerEffect(l).name;
                  const selected = i === selIndex;
                  const dropHere = drag && drag.over === i && drag.from !== i;
                  return (
                    <div key={l.uid} role="listitem"
                      className={`flex min-h-12 items-center gap-1 border-2 border-ink pl-1 ${selected ? "bg-yellowb" : "bg-white"} ${drag?.from === i ? "opacity-60" : ""} ${dropHere ? "outline-3 outline-cyanb" : ""}`}>
                      {stackMode ? (
                        <span aria-hidden="true" onPointerDown={onHandleDown(i)} onPointerMove={onHandleMove} onPointerUp={onHandleUp} onPointerCancel={() => setDrag(null)}
                          title="Drag to reorder" className="flex h-11 w-6 shrink-0 cursor-grab touch-none select-none items-center justify-center text-sm opacity-60">⋮⋮</span>
                      ) : <span className="w-1" />}
                      {stackMode && (
                        <button type="button" onClick={() => toggleLayer(i)} aria-pressed={!l.on} aria-label={l.on ? `Hide ${name}` : `Show ${name}`}
                          className="flex h-11 w-9 shrink-0 cursor-pointer items-center justify-center">{eye(l.on)}</button>
                      )}
                      <button type="button" onClick={() => pickLayer(i, true)} aria-pressed={selected}
                        className={`flex min-h-11 flex-1 cursor-pointer items-center justify-between gap-2 px-1 text-left text-[0.75rem] font-bold uppercase tracking-wide ${l.on || !stackMode ? "" : "line-through opacity-50"}`}>
                        <span>{name}</span><span aria-hidden="true" className="pr-1 lg:hidden">›</span>
                      </button>
                      {stackMode && (
                        <details className="relative">
                          <summary aria-label={`More for ${name}`} className="flex h-11 w-9 cursor-pointer list-none items-center justify-center border-l-2 border-ink text-base font-bold [&::-webkit-details-marker]:hidden">⋯</summary>
                          <div className="absolute right-0 top-full z-20 mt-1 flex w-40 flex-col border-2 border-ink bg-white shadow-[3px_3px_0_var(--color-ink)]">
                            <button type="button" disabled={i === layers.length - 1} onClick={(e) => { moveLayer(i, i + 1); closeMenu(e); }}
                              className="min-h-11 cursor-pointer px-3 text-left text-[0.7rem] font-bold uppercase disabled:cursor-default disabled:opacity-30">Move up</button>
                            <button type="button" disabled={i === 0} onClick={(e) => { moveLayer(i, i - 1); closeMenu(e); }}
                              className="min-h-11 cursor-pointer border-t-2 border-ink px-3 text-left text-[0.7rem] font-bold uppercase disabled:cursor-default disabled:opacity-30">Move down</button>
                            <button type="button" onClick={(e) => { removeLayer(i); closeMenu(e); }}
                              className="min-h-11 cursor-pointer border-t-2 border-ink px-3 text-left text-[0.7rem] font-bold uppercase text-magentab">Remove</button>
                          </div>
                        </details>
                      )}
                    </div>
                  );
                })}
              </div>
              {stackMode
                ? <Note>Each layer works on the result of the ones under it. Tap a layer to change its settings; drag ⋮⋮ to reorder.</Note>
                : <Note>Add another effect to stack it on top, for example a glitch over the holographic foil.</Note>}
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

              <details className="group border-2 border-ink bg-paper px-2.5">
                <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-[0.7rem] font-bold uppercase tracking-widest [&::-webkit-details-marker]:hidden">
                  <span aria-hidden="true" className="inline-block w-3 transition-transform group-open:rotate-90">›</span>
                  <span className="flex-1">Ready-made stacks</span>
                </summary>
                <div className="flex flex-col gap-2 pb-3">
                  <div className="flex flex-wrap gap-1.5">
                    {STACK_PRESETS.map((p, i) => (
                      <button key={p.name} type="button" onClick={() => applyStackPreset(i)}
                        title={p.layers.map((x) => getEffect(x.effect).name).join(" + ")}
                        className={`${chip} bg-white hover:bg-yellowb`}>{p.name}</button>
                    ))}
                  </div>
                  <Note>A ready-made stack replaces the layers you have now. Save first to keep them.</Note>
                </div>
              </details>

              {stackMode && (
                <details className="group border-2 border-ink bg-paper px-2.5">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-[0.7rem] font-bold uppercase tracking-widest [&::-webkit-details-marker]:hidden">
                    <span aria-hidden="true" className="inline-block w-3 transition-transform group-open:rotate-90">›</span>
                    <span className="flex-1">Whole stack</span>
                    <span className="text-[0.7rem] font-normal normal-case tracking-normal">{settings.bg === "custom" ? "Color" : settings.bg[0].toUpperCase() + settings.bg.slice(1)} · {plan.loop.toFixed(1)}s · {margin}px</span>
                  </summary>
                  <div className="flex flex-col gap-3 pb-3">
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
                  </div>
                </details>
              )}
            </div>

            {/* Settings for the picked layer */}
            <div className={`${settingsShown} flex-col gap-3 lg:border-t-3 lg:border-ink lg:pt-3`}>
              <div className="flex gap-1.5 overflow-x-auto pb-0.5 lg:hidden" role="group" aria-label="Layer to edit">
                {layers.map((l, i) => ({ l, i })).reverse().map(({ l, i }) => (
                  <button key={l.uid} type="button" aria-pressed={i === selIndex} onClick={() => setSel(i)}
                    className={`min-h-11 shrink-0 cursor-pointer whitespace-nowrap px-2.5 text-[0.7rem] font-bold uppercase tracking-wide ${i === selIndex ? "border-3 border-ink bg-yellowb" : "border-2 border-ink bg-white"} ${l.on || !stackMode ? "" : "line-through opacity-50"}`}>
                    {layerEffect(l).name}
                  </button>
                ))}
                {layers.length < MAX_LAYERS && (
                  <button type="button" onClick={addLayer} aria-label="Add another effect on top"
                    className="min-h-11 min-w-11 shrink-0 cursor-pointer border-2 border-dashed border-ink bg-white text-base font-bold">+</button>
                )}
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="fx-effect" className="text-[0.7rem] uppercase tracking-widest">{stackMode ? "Effect on this layer" : "Effect"}</label>
                <select id="fx-effect" value={effect.id} onChange={(e) => setEffectId(e.target.value)}
                  className="min-h-11 w-full cursor-pointer border-2 border-ink bg-white px-2.5 py-2 text-base font-bold uppercase tracking-wide">
                  {EFFECTS.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
                <Note>{effect.blurb}</Note>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="flex-1 text-[0.7rem] uppercase tracking-widest">Presets</span>
                  <button type="button" onClick={savePreset} className={`${chip} min-h-8 bg-greensoft`}>{stackMode ? "Save stack" : "Save"}</button>
                  <label className={`${chip} flex min-h-8 items-center bg-white`}>
                    Load
                    <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => { loadPreset(e.target.files?.[0]); e.target.value = ""; }} />
                  </label>
                </div>
                <div className="flex gap-1.5 overflow-x-auto pb-1 lg:flex-wrap lg:overflow-visible lg:pb-0">
                  {effect.presets.map((p) => (
                    <button key={p.name} type="button" onClick={() => applyPreset(p.params)} className={`${chip} bg-white hover:bg-paper`}>{p.name}</button>
                  ))}
                </div>
                {stackMode && <Note>Save stack keeps every layer and the stack's settings in one file. An effect's own preset file loads onto this layer.</Note>}
                {presetMsg && <Note>{presetMsg}</Note>}
              </div>

              <EffectControls key={`${selLayer.uid}-${effect.id}`} controls={shownControls} params={params} onChange={setParam} idPrefix={`fx-${selLayer.uid}-${effect.id}`} />
              {stackMode
                ? <Note>The background is set for the whole stack. This layer's own loop is {effect.loopSeconds(params).toFixed(1)}s.</Note>
                : <Note>One full loop is {loop.toFixed(1)}s. Video and GIF exports are made of whole loops, so they repeat smoothly.</Note>}
            </div>

            {/* Image */}
            <div className={`${layersShown} flex-col gap-2.5 border-t-2 border-dashed border-ink pt-3`}>
              <SectionLabel first>Image</SectionLabel>
              <div className="flex items-center gap-3">
                <span className="flex-1 text-[0.7rem]">{image ? `${image.name} · ${image.width} × ${image.height}px` : "PNG with a see-through background works best. Or drop a file on the preview."}</span>
                <label className="flex min-h-11 shrink-0 cursor-pointer items-center border-2 border-ink bg-yellowb px-3 text-[0.7rem] font-bold uppercase tracking-wider shadow-[3px_3px_0_var(--color-ink)] active:translate-x-1 active:translate-y-1 active:shadow-none">
                  {image ? "Change image" : "Upload image"}{uploadInput}
                </label>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="fx-width" className="text-[0.7rem] uppercase tracking-widest">Display width (px)</label>
                <input id="fx-width" type="number" min={64} max={2400} step={1} value={designWidth}
                  onChange={(e) => { const n = parseInt(e.target.value, 10); if (n >= 64 && n <= 2400) setDesignWidth(n); }}
                  className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base" />
                <Note>How wide it shows on your site. Pixel sizes in the settings (dots, drift, margin) are measured at this width.</Note>
              </div>
            </div>

            {/* Export */}
            <div className={tab === "export" ? "flex flex-col" : "hidden"}>
              <ExportPanel
                snippet={snippet} noSnippetWhy={noSnippetWhy} job={job} loopS={loop} baseName={baseName}
                classDefault={`ohfx-${snipEffect?.id ?? "stack"}`} image={image} designWidth={designWidth}
                getTime={() => (playing ? timeRef.current : scrub)}
              />
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
