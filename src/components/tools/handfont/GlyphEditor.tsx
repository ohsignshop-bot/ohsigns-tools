import { useEffect, useMemo, useRef, useState } from "react";
import { Panel, SectionLabel, Note } from "../../ui/Panel";
import { ActionButton } from "../../ui/ActionButton";
import { SegmentedPicker } from "../../ui/SegmentedPicker";
import { CHARS } from "../../../lib/handfont/charset";
import {
  bbox, cloneContours, contoursToD, nearestOnContour, splitSegment, type Contour, type Pt,
} from "../../../lib/handfont/geometry";
import { traceCell, type CellBitmap } from "../../../lib/handfont/trace";
import type { FontProject, GlyphData } from "../../../lib/handfont/project";
import { GlyphThumb, TextPreview } from "./common";

type Sel = { c: number; n: number } | null;
type Drag =
  | { kind: "node"; c: number; n: number; start: Pt; orig: Contour[] }
  | { kind: "handle"; c: number; n: number; which: "in" | "out"; orig: Contour[] }
  | { kind: "shape"; c: number; start: Pt; orig: Contour[] }
  | { kind: "left" | "right"; start: Pt; lsb: number; rsb: number }
  | null;

const X_HEIGHT_FALLBACK = 480;

export default function GlyphEditor({ project, setProject, cells, current, setCurrent }: {
  project: FontProject;
  setProject: (p: FontProject | ((p: FontProject) => FontProject)) => void;
  cells: Record<string, CellBitmap>;
  current: string;
  setCurrent: (ch: string) => void;
}) {
  const stored: GlyphData = project.glyphs[current] ?? { ch: current, contours: [], lsb: 60, rsb: 60, status: "empty", note: null, edited: false };
  const [draft, setDraft] = useState<GlyphData>(stored);
  const [sel, setSel] = useState<Sel>(null);
  const [selShape, setSelShape] = useState<number | null>(null);
  const [mode, setMode] = useState<"select" | "add">("select");
  const [past, setPast] = useState<GlyphData[]>([]);
  const [future, setFuture] = useState<GlyphData[]>([]);
  const [search, setSearch] = useState("");
  const drag = useRef<Drag>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  // Reset local state when switching glyphs or when the project's copy changes from elsewhere.
  useEffect(() => { setDraft(stored); setSel(null); setSelShape(null); setPast([]); setFuture([]); }, [current]); // eslint-disable-line
  useEffect(() => { if (!drag.current) setDraft(stored); }, [project.glyphs[current]]); // eslint-disable-line

  function commit(next: GlyphData, history = true) {
    const g = { ...next, edited: true, status: next.contours.length ? "ok" as const : "empty" as const, note: null };
    if (history) { setPast((p) => [...p.slice(-60), draft]); setFuture([]); }
    setDraft(g);
    setProject((p) => ({ ...p, glyphs: { ...p.glyphs, [current]: g } }));
  }
  function undo() {
    if (!past.length) return;
    const prev = past[past.length - 1];
    setPast(past.slice(0, -1)); setFuture((f) => [draft, ...f]);
    setDraft(prev); setProject((p) => ({ ...p, glyphs: { ...p.glyphs, [current]: prev } }));
  }
  function redo() {
    if (!future.length) return;
    const nx = future[0];
    setFuture(future.slice(1)); setPast((p) => [...p, draft]);
    setDraft(nx); setProject((p) => ({ ...p, glyphs: { ...p.glyphs, [current]: nx } }));
  }

  const b = bbox(draft.contours) ?? { xMin: 0, xMax: 500, yMin: 0, yMax: 700 };
  const leftX = b.xMin - draft.lsb, rightX = b.xMax + draft.rsb;
  const xh = useMemo(() => bbox(project.glyphs["x"]?.contours ?? [])?.yMax ?? X_HEIGHT_FALLBACK, [project.glyphs]);
  const vbX = leftX - 220, vbW = Math.max(rightX - leftX + 440, 1100);
  const d = useMemo(() => contoursToD(draft.contours), [draft.contours]);

  function toFont(e: { clientX: number; clientY: number }): Pt {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const q = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: q.x, y: -q.y };
  }

  function onPointerMove(e: React.PointerEvent) {
    const dr = drag.current;
    if (!dr) return;
    const p = toFont(e);
    if (dr.kind === "node") {
      const dx = p.x - dr.start.x, dy = p.y - dr.start.y;
      const cs = cloneContours(dr.orig);
      const o = dr.orig[dr.c][dr.n], nd = cs[dr.c][dr.n];
      nd.x = o.x + dx; nd.y = o.y + dy; nd.ix = o.ix + dx; nd.iy = o.iy + dy; nd.ox = o.ox + dx; nd.oy = o.oy + dy;
      setDraft((g) => ({ ...g, contours: cs }));
    } else if (dr.kind === "handle") {
      const cs = cloneContours(dr.orig);
      const nd = cs[dr.c][dr.n];
      if (dr.which === "in") { nd.ix = p.x; nd.iy = p.y; } else { nd.ox = p.x; nd.oy = p.y; }
      if (nd.smooth) {
        // Keep the opposite handle on the same line, at its own length.
        const ax = dr.which === "in" ? nd.ix : nd.ox, ay = dr.which === "in" ? nd.iy : nd.oy;
        const vx = nd.x - ax, vy = nd.y - ay, vl = Math.hypot(vx, vy) || 1;
        const ol = dr.which === "in" ? Math.hypot(nd.ox - nd.x, nd.oy - nd.y) : Math.hypot(nd.ix - nd.x, nd.iy - nd.y);
        if (ol > 0.5) {
          if (dr.which === "in") { nd.ox = nd.x + (vx / vl) * ol; nd.oy = nd.y + (vy / vl) * ol; }
          else { nd.ix = nd.x + (vx / vl) * ol; nd.iy = nd.y + (vy / vl) * ol; }
        }
      }
      setDraft((g) => ({ ...g, contours: cs }));
    } else if (dr.kind === "shape") {
      const dx = p.x - dr.start.x, dy = p.y - dr.start.y;
      const cs = cloneContours(dr.orig);
      cs[dr.c] = cs[dr.c].map((n) => ({ ...n, x: n.x + dx, y: n.y + dy, ix: n.ix + dx, iy: n.iy + dy, ox: n.ox + dx, oy: n.oy + dy }));
      setDraft((g) => ({ ...g, contours: cs }));
    } else if (dr.kind === "left") {
      setDraft((g) => ({ ...g, lsb: Math.round(Math.max(-200, b.xMin - p.x)) }));
    } else if (dr.kind === "right") {
      setDraft((g) => ({ ...g, rsb: Math.round(Math.max(-200, p.x - b.xMax)) }));
    }
  }

  function onPointerUp() {
    const dr = drag.current;
    drag.current = null;
    if (!dr) return;
    const same = draft.lsb === stored.lsb && draft.rsb === stored.rsb && JSON.stringify(draft.contours) === JSON.stringify(stored.contours);
    if (same) return;
    const before = "orig" in dr ? { ...stored, contours: dr.orig } : { ...stored };
    setPast((p) => [...p.slice(-60), before]); setFuture([]);
    commit(draft, false);
  }

  function onBackgroundDown(e: React.PointerEvent) {
    if (mode === "add") {
      const p = toFont(e);
      let best = { c: -1, seg: 0, t: 0, dist: Infinity };
      draft.contours.forEach((c, ci) => { const r = nearestOnContour(c, p); if (r.dist < best.dist) best = { c: ci, ...r }; });
      if (best.c >= 0 && best.dist < 60) {
        const cs = draft.contours.slice();
        cs[best.c] = splitSegment(cs[best.c], best.seg, Math.max(0.02, Math.min(0.98, best.t)));
        commit({ ...draft, contours: cs });
        setSel({ c: best.c, n: best.seg + 1 });
      }
      return;
    }
    setSel(null); setSelShape(null);
  }

  function deletePoint() {
    if (!sel) return;
    const cs = draft.contours.map((c) => c.slice());
    cs[sel.c].splice(sel.n, 1);
    const next = cs[sel.c].length < 3 ? cs.filter((_, i) => i !== sel.c) : cs;
    commit({ ...draft, contours: next });
    setSel(null);
  }
  function deleteShape() {
    const ci = selShape ?? sel?.c;
    if (ci === undefined || ci === null) return;
    commit({ ...draft, contours: draft.contours.filter((_, i) => i !== ci) });
    setSel(null); setSelShape(null);
  }
  function toggleSmooth() {
    if (!sel) return;
    const cs = cloneContours(draft.contours);
    const nd = cs[sel.c][sel.n];
    if (nd.smooth) nd.smooth = false;
    else {
      nd.smooth = true;
      const a = cs[sel.c][(sel.n - 1 + cs[sel.c].length) % cs[sel.c].length], c = cs[sel.c][(sel.n + 1) % cs[sel.c].length];
      let tx = c.x - a.x, ty = c.y - a.y; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      const li = Math.hypot(nd.x - a.x, nd.y - a.y) * 0.3, lo = Math.hypot(c.x - nd.x, c.y - nd.y) * 0.3;
      nd.ix = nd.x - tx * li; nd.iy = nd.y - ty * li; nd.ox = nd.x + tx * lo; nd.oy = nd.y + ty * lo;
    }
    commit({ ...draft, contours: cs });
  }
  function straighten() {
    if (!sel) return;
    const cs = cloneContours(draft.contours);
    const nd = cs[sel.c][sel.n];
    nd.ix = nd.x; nd.iy = nd.y; nd.ox = nd.x; nd.oy = nd.y; nd.smooth = false;
    commit({ ...draft, contours: cs });
  }
  function transform(f: (p: Pt) => Pt) {
    const map = (x: number, y: number) => f({ x, y });
    const cs = draft.contours.map((c) => c.map((n) => {
      const a = map(n.x, n.y), i = map(n.ix, n.iy), o = map(n.ox, n.oy);
      return { ...n, x: a.x, y: a.y, ix: i.x, iy: i.y, ox: o.x, oy: o.y };
    }));
    commit({ ...draft, contours: cs });
  }
  function nudge(dx: number, dy: number) {
    if (sel) {
      const cs = cloneContours(draft.contours);
      const nd = cs[sel.c][sel.n];
      nd.x += dx; nd.y += dy; nd.ix += dx; nd.iy += dy; nd.ox += dx; nd.oy += dy;
      commit({ ...draft, contours: cs });
    } else if (selShape !== null) {
      const cs = cloneContours(draft.contours);
      cs[selShape] = cs[selShape].map((n) => ({ ...n, x: n.x + dx, y: n.y + dy, ix: n.ix + dx, iy: n.iy + dy, ox: n.ox + dx, oy: n.oy + dy }));
      commit({ ...draft, contours: cs });
    }
  }
  function retrace(scope: "one" | "all") {
    if (scope === "one") {
      const bmp = cells[current];
      if (!bmp) return;
      commit({ ...draft, contours: traceCell(bmp, project.trace) });
      return;
    }
    setProject((p) => {
      const glyphs = { ...p.glyphs };
      for (const [ch, bmp] of Object.entries(cells)) {
        const g = glyphs[ch];
        if (!g || g.edited || g.status === "empty") continue;
        glyphs[ch] = { ...g, contours: traceCell(bmp, p.trace) };
      }
      return { ...p, glyphs };
    });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const step = e.shiftKey ? 50 : 10;
    if ((e.key === "z" || e.key === "Z") && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); sel ? deletePoint() : deleteShape(); return; }
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (moves[e.key] && (sel || selShape !== null)) { e.preventDefault(); nudge(...moves[e.key]); }
  }

  const list = CHARS.filter((ch) => !search || ch.includes(search));
  const selNode = sel ? draft.contours[sel.c]?.[sel.n] : null;
  const hasCell = !!cells[current];
  const sample = /[a-z]/.test(current) ? `n${current}n o${current}o ${current}${current}` : /[A-Z]/.test(current) ? `H${current}H O${current}O` : `n${current} H${current}`;

  return (
    <div className="flex flex-wrap gap-5">
      <Panel className="w-full max-w-[15rem] !p-3">
        <label className="text-[0.7rem] uppercase tracking-widest" htmlFor="hf-search">Find a glyph</label>
        <input id="hf-search" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={2}
          className="min-h-11 border-2 border-ink bg-white px-2 text-base" />
        <div className="grid max-h-[32rem] grid-cols-4 gap-1 overflow-y-auto pr-1">
          {list.map((ch) => {
            const g = project.glyphs[ch];
            return (
              <button key={ch} type="button" onClick={() => setCurrent(ch)} aria-label={`Glyph ${ch}`} aria-current={ch === current}
                className={`flex flex-col items-center bg-white p-0.5 cursor-pointer ${ch === current ? "bg-ink text-white" : ""} ${g?.status === "check" ? "border-2 border-magentab" : "border border-ink/40"}`}>
                <span className="self-start text-[0.6rem] leading-none">{ch}</span>
                {g?.contours.length ? <GlyphThumb glyph={g} size={34} /> : <span className="h-[34px]" />}
              </button>
            );
          })}
        </div>
      </Panel>

      <Panel className="min-w-0 flex-[999_1_28rem]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-bold">
            {current} <span className="text-xs font-normal">U+{current.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")} · width {Math.round(rightX - leftX)} · {draft.contours.reduce((s, c) => s + c.length, 0)} points</span>
          </h2>
          <div className="flex flex-wrap gap-2">
            <SegmentedPicker ariaLabel="Tool" value={mode} onChange={(v) => setMode(v)} options={[{ value: "select", label: "Select" }, { value: "add", label: "Add point" }]} />
            <ActionButton small onClick={undo}>Undo</ActionButton>
            <ActionButton small onClick={redo}>Redo</ActionButton>
          </div>
        </div>
        {draft.status === "check" && draft.note && <p className="text-xs font-bold text-magentab">The scan of this box looks {draft.note}. Check the shape.</p>}
        <div tabIndex={0} onKeyDown={onKeyDown} aria-label="Glyph canvas. Arrow keys move the selection, Delete removes it." className="border-2 border-ink bg-white outline-offset-2 focus-visible:outline-2 focus-visible:outline-cyanb">
          <svg
            ref={svgRef}
            viewBox={`${vbX} -1000 ${vbW} 1360`}
            className="block h-[30rem] w-full touch-none select-none"
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={onPointerUp}
          >
            <rect x={vbX} y={-1000} width={vbW} height={1360} fill="white" onPointerDown={onBackgroundDown} style={{ cursor: mode === "add" ? "crosshair" : "default" }} />
            <rect x={leftX} y={-1000} width={rightX - leftX} height={1360} fill="#f2f0eb" pointerEvents="none" />
            {[
              { y: 700, label: "cap height", dash: true },
              { y: xh, label: "x-height", dash: true },
              { y: 0, label: "baseline", dash: false },
              { y: -250, label: "descender", dash: true },
            ].map((m) => (
              <g key={m.label} pointerEvents="none">
                <line x1={vbX} x2={vbX + vbW} y1={-m.y} y2={-m.y} stroke={m.dash ? "#9ab" : "#1a1a1a"} strokeWidth={m.dash ? 2 : 3} strokeDasharray={m.dash ? "12 10" : undefined} />
                <text x={vbX + 12} y={-m.y - 10} fontSize={26} fill="#556">{m.label} {Math.round(m.y)}</text>
              </g>
            ))}
            {(["left", "right"] as const).map((side) => (
              <g key={side} style={{ cursor: "ew-resize" }}
                onPointerDown={(e) => { e.stopPropagation(); drag.current = { kind: side, start: toFont(e), lsb: draft.lsb, rsb: draft.rsb }; (e.target as Element).setPointerCapture?.(e.pointerId); }}>
                <line x1={side === "left" ? leftX : rightX} x2={side === "left" ? leftX : rightX} y1={-1000} y2={360} stroke="#ec4899" strokeWidth={4} />
                <line x1={side === "left" ? leftX : rightX} x2={side === "left" ? leftX : rightX} y1={-1000} y2={360} stroke="transparent" strokeWidth={40} />
                <text x={(side === "left" ? leftX : rightX) + (side === "left" ? 10 : -10)} y={340} fontSize={26} textAnchor={side === "left" ? "start" : "end"} fill="#b0156b">
                  {side === "left" ? `left ${draft.lsb}` : `right ${draft.rsb}`}
                </text>
              </g>
            ))}
            <path d={d} fill="#1a1a1a" fillOpacity={0.85} fillRule="nonzero" pointerEvents="none" />
            {mode === "select" && draft.contours.map((c, ci) => (
              <path key={ci} d={contoursToD([c])} fill={selShape === ci ? "rgba(0,174,239,0.35)" : "transparent"} stroke={selShape === ci ? "#00aeef" : "none"} strokeWidth={3}
                style={{ cursor: "move" }}
                onPointerDown={(e) => {
                  e.stopPropagation(); setSelShape(ci); setSel(null);
                  drag.current = { kind: "shape", c: ci, start: toFont(e), orig: cloneContours(draft.contours) };
                  (e.target as Element).setPointerCapture?.(e.pointerId);
                }} />
            ))}
            {selNode && sel && (
              <g>
                {([["in", selNode.ix, selNode.iy], ["out", selNode.ox, selNode.oy]] as const).map(([which, hx, hy]) =>
                  hx === selNode.x && hy === selNode.y ? null : (
                    <g key={which}>
                      <line x1={selNode.x} y1={-selNode.y} x2={hx} y2={-hy} stroke="#ec4899" strokeWidth={3} pointerEvents="none" />
                      <circle cx={hx} cy={-hy} r={13} fill="#ec4899" style={{ cursor: "pointer" }}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          drag.current = { kind: "handle", c: sel.c, n: sel.n, which, orig: cloneContours(draft.contours) };
                          (e.target as Element).setPointerCapture?.(e.pointerId);
                        }} />
                    </g>
                  ))}
              </g>
            )}
            {draft.contours.map((c, ci) => c.map((n, ni) => {
              const on = sel?.c === ci && sel?.n === ni;
              const s = on ? 26 : 18;
              const down = (e: React.PointerEvent) => {
                e.stopPropagation();
                setSel({ c: ci, n: ni }); setSelShape(null);
                drag.current = { kind: "node", c: ci, n: ni, start: toFont(e), orig: cloneContours(draft.contours) };
                (e.target as Element).setPointerCapture?.(e.pointerId);
              };
              return n.smooth
                ? <circle key={`${ci}-${ni}`} cx={n.x} cy={-n.y} r={s / 2} fill={on ? "#00aeef" : "white"} stroke="#0077b6" strokeWidth={4} style={{ cursor: "pointer" }} onPointerDown={down} />
                : <rect key={`${ci}-${ni}`} x={n.x - s / 2} y={-n.y - s / 2} width={s} height={s} fill={on ? "#00aeef" : "white"} stroke="#0077b6" strokeWidth={4} style={{ cursor: "pointer" }} onPointerDown={down} />;
            }))}
          </svg>
        </div>
        <div className="flex flex-wrap gap-2">
          <ActionButton small onClick={toggleSmooth}>{selNode?.smooth ? "Make corner" : "Make smooth"}</ActionButton>
          <ActionButton small onClick={straighten}>Remove handles</ActionButton>
          <ActionButton small onClick={deletePoint}>Delete point</ActionButton>
          <ActionButton small onClick={deleteShape}>Delete shape</ActionButton>
        </div>
        <Note>Drag points and pink handles to reshape. Drag a shape to move it, like the dot on an i. Drag the pink side lines to change spacing. In Add point, click on the outline.</Note>
        <div className="border-t-2 border-dashed border-ink pt-3">
          <TextPreview project={project} text={sample} height={72} />
        </div>
      </Panel>

      <Panel className="w-full max-w-[17rem]">
        <SectionLabel first>Tracing</SectionLabel>
        {(["detail", "smoothness", "weight"] as const).map((k) => (
          <div key={k} className="flex flex-col gap-1">
            <div className="flex justify-between text-sm"><label htmlFor={`hf-${k}`}>{k === "weight" ? "Stroke weight" : k[0].toUpperCase() + k.slice(1)}</label><span>{project.trace[k]}</span></div>
            <input id={`hf-${k}`} type="range" min={0} max={100} value={project.trace[k]} className="accent-ink"
              onChange={(e) => setProject((p) => ({ ...p, trace: { ...p.trace, [k]: Number(e.target.value) } }))} />
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <ActionButton small onClick={() => retrace("one")}>Retrace this</ActionButton>
          <ActionButton small onClick={() => retrace("all")}>Retrace unedited</ActionButton>
        </div>
        {!hasCell && <Note>No scan saved for this box. Read its page again on the Scan step to retrace.</Note>}

        <SectionLabel>Position and spacing</SectionLabel>
        <div className="grid grid-cols-2 gap-2">
          {([["lsb", "Left side"], ["rsb", "Right side"]] as const).map(([k, label]) => (
            <label key={k} className="flex flex-col gap-1 text-[0.7rem] uppercase tracking-widest">
              {label}
              <input type="number" value={draft[k]} className="min-h-11 border-2 border-ink bg-white px-2 text-base normal-case"
                onChange={(e) => commit({ ...draft, [k]: Math.round(Number(e.target.value) || 0) })} />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <ActionButton small onClick={() => transform((p) => ({ x: p.x, y: p.y + 10 }))}>Up 10</ActionButton>
          <ActionButton small onClick={() => transform((p) => ({ x: p.x, y: p.y - 10 }))}>Down 10</ActionButton>
          <ActionButton small onClick={() => { const cx = (b.xMin + b.xMax) / 2; transform((p) => ({ x: cx + (p.x - cx) * 1.05, y: p.y * 1.05 })); }}>Bigger 5%</ActionButton>
          <ActionButton small onClick={() => { const cx = (b.xMin + b.xMax) / 2; transform((p) => ({ x: cx + (p.x - cx) * 0.95, y: p.y * 0.95 })); }}>Smaller 5%</ActionButton>
        </div>
        <Note>Scaling keeps the letter on the baseline.</Note>
      </Panel>
    </div>
  );
}
