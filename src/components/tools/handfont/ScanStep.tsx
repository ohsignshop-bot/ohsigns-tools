import { useRef, useState } from "react";
import { Panel, SectionLabel, Note, WarnBox } from "../../ui/Panel";
import { ActionButton } from "../../ui/ActionButton";
import { SegmentedPicker } from "../../ui/SegmentedPicker";
import { CHARS, PAGES } from "../../../lib/handfont/charset";
import { toGray, readPageLayout, pageMap, extractCells, readPage, type Gray } from "../../../lib/handfont/scan";
import { traceCell, cellNotes, type CellBitmap } from "../../../lib/handfont/trace";
import { saveCells } from "../../../lib/handfont/cellStore";
import { applySpacing, autoKern } from "../../../lib/handfont/spacing";
import type { Pt } from "../../../lib/handfont/geometry";
import type { FontProject, GlyphData } from "../../../lib/handfont/project";
import { GlyphThumb } from "./common";

interface Sheet {
  id: number; name: string; url: string; w: number; h: number; gray: Gray;
  marks: Pt[]; page: number; message: string | null; done: boolean;
}

const MAX_SIDE = 2400;

async function loadImage(file: File): Promise<{ gray: Gray; url: string; w: number; h: number }> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h);
  const url = canvas.toDataURL("image/jpeg", 0.7);
  return { gray: toGray(data), url, w, h };
}

function defaultMarks(w: number, h: number): Pt[] {
  return [{ x: w * 0.08, y: h * 0.06 }, { x: w * 0.92, y: h * 0.06 }, { x: w * 0.92, y: h * 0.94 }, { x: w * 0.08, y: h * 0.94 }];
}

export default function ScanStep({ project, setProject, cells, setCells, openGlyph }: {
  project: FontProject;
  setProject: (p: FontProject | ((p: FontProject) => FontProject)) => void;
  cells: Record<string, CellBitmap>;
  setCells: (c: Record<string, CellBitmap>) => void;
  openGlyph: (ch: string) => void;
}) {
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [replaceEdited, setReplaceEdited] = useState(false);
  const idRef = useRef(1);

  async function addFiles(files: FileList | null) {
    if (!files?.length) return;
    setBusy("Finding the corner squares…");
    const added: Sheet[] = [];
    for (const file of Array.from(files)) {
      try {
        const { gray, url, w, h } = await loadImage(file);
        const r = readPageLayout(gray);
        if ("error" in r) {
          added.push({ id: idRef.current++, name: file.name, url, w, h, gray, marks: r.marks ?? defaultMarks(w, h), page: 1, message: r.error, done: false });
        } else {
          added.push({ id: idRef.current++, name: file.name, url, w, h, gray, marks: r.marks, page: r.page, message: null, done: false });
        }
      } catch {
        setBusy(null);
        alertLine(`Couldn't open ${file.name}. Try a JPG or PNG.`);
      }
    }
    setSheets((s) => [...s, ...added]);
    setBusy(null);
  }

  const [alert, setAlert] = useState<string | null>(null);
  const alertLine = (s: string) => setAlert(s);

  function moveMark(id: number, i: number, p: Pt) {
    setSheets((ss) => ss.map((s) => {
      if (s.id !== id) return s;
      const marks = s.marks.slice(); marks[i] = p;
      const detected = readPage(s.gray, pageMap(marks));
      return { ...s, marks, page: detected ?? s.page };
    }));
  }

  function readSheet(sheet: Sheet) {
    setBusy(`Tracing page ${sheet.page}…`);
    setTimeout(() => {
      const H = pageMap(sheet.marks);
      const got = extractCells(sheet.gray, H, sheet.page);
      const glyphs: Record<string, GlyphData> = { ...project.glyphs };
      const fresh: Record<string, GlyphData> = {};
      for (const [ch, bmp] of Object.entries(got)) {
        const old = glyphs[ch];
        if (old?.edited && !replaceEdited) continue;
        const n = cellNotes(bmp);
        if (n.empty) {
          if (!old?.contours.length) glyphs[ch] = { ch, contours: [], lsb: 0, rsb: 0, status: "empty", note: "empty", edited: false };
          continue;
        }
        const contours = traceCell(bmp, project.trace);
        fresh[ch] = { ch, contours, lsb: 0, rsb: 0, status: n.note ? "check" : "ok", note: n.note, edited: false };
      }
      const spaced = applySpacing({ ...project, glyphs: fresh }, project.spacing).glyphs;
      let next: FontProject = { ...project, glyphs: { ...glyphs, ...spaced } };
      next = autoKern(next);
      setProject(next);
      const merged = { ...cells, ...got };
      setCells(merged);
      saveCells(got);
      setSheets((ss) => ss.map((s) => (s.id === sheet.id ? { ...s, done: true, message: null } : s)));
      setBusy(null);
    }, 30);
  }

  const counts = CHARS.reduce((acc, ch) => {
    const g = project.glyphs[ch];
    const k = !g ? "missing" : g.status;
    acc[k] = (acc[k] ?? 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  return (
    <div className="flex flex-col gap-5">
      <Panel>
        <SectionLabel first>Add your scans or photos</SectionLabel>
        <label className="flex min-h-12 w-fit cursor-pointer items-center border-3 border-ink bg-white px-4 text-sm font-bold uppercase tracking-wider shadow-[4px_4px_0_var(--color-ink)]">
          Choose images
          <input type="file" accept="image/*" multiple className="sr-only" onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={replaceEdited} onChange={(e) => setReplaceEdited(e.target.checked)} className="h-5 w-5 accent-ink" />
          Replace glyphs I've already edited
        </label>
        {busy && <p className="text-sm font-bold" role="status">{busy}</p>}
        {alert && <WarnBox>{alert}</WarnBox>}
        <Note>Images stay in your browser. Nothing is uploaded.</Note>
      </Panel>

      {sheets.map((s) => (
        <Panel key={s.id}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <SectionLabel first>{s.name}</SectionLabel>
            {s.done && <span className="text-xs font-bold uppercase tracking-widest">Read ✓</span>}
          </div>
          {s.message && <WarnBox>{s.message}</WarnBox>}
          <div className="flex flex-wrap gap-5">
            <MarkEditor sheet={s} onMove={(i, p) => moveMark(s.id, i, p)} />
            <div className="flex min-w-56 flex-1 flex-col gap-3">
              <p className="text-sm">Check that the four numbered markers sit on the black corner squares: 1 top left, then clockwise. Drag any that are off.</p>
              <div className="flex flex-col gap-1">
                <span className="text-[0.7rem] uppercase tracking-widest">Template page</span>
                <SegmentedPicker
                  ariaLabel="Template page"
                  value={String(s.page)}
                  onChange={(v) => setSheets((ss) => ss.map((x) => (x.id === s.id ? { ...x, page: Number(v) } : x)))}
                  options={Array.from({ length: PAGES }, (_, i) => ({ value: String(i + 1), label: `Page ${i + 1}` }))}
                />
              </div>
              <ActionButton onClick={() => readSheet(s)}>{s.done ? "Read again" : "Read this page"}</ActionButton>
            </div>
          </div>
        </Panel>
      ))}

      <Panel>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <SectionLabel first>Traced glyphs</SectionLabel>
          <span className="text-xs">
            {(counts.ok ?? 0) + (counts.check ?? 0)} traced · {counts.check ?? 0} to check · {(counts.missing ?? 0) + (counts.empty ?? 0)} missing
          </span>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-2">
          {CHARS.map((ch) => {
            const g = project.glyphs[ch];
            const st = !g ? "missing" : g.status;
            return (
              <button
                key={ch}
                type="button"
                onClick={() => openGlyph(ch)}
                aria-label={`${ch}: ${st === "check" ? "check, " + g?.note : st}`}
                className={`flex flex-col items-center gap-0.5 bg-white p-1 cursor-pointer ${st === "check" ? "border-3 border-magentab" : st === "ok" ? "border-2 border-ink" : "border-2 border-dashed border-ink/40 text-ink/40"}`}
              >
                <span className="self-start text-[0.65rem] leading-none">{ch}</span>
                {g?.contours.length ? <GlyphThumb glyph={g} size={44} /> : <span className="flex h-11 items-center text-[0.65rem]">{st === "empty" ? "empty" : "—"}</span>}
                {st === "check" && <span className="text-[0.6rem] leading-none">{g?.note}</span>}
              </button>
            );
          })}
        </div>
      </Panel>
    </div>
  );
}

function MarkEditor({ sheet, onMove }: { sheet: Sheet; onMove: (i: number, p: Pt) => void }) {
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const r = Math.max(sheet.w, sheet.h) * 0.022;
  function toImg(e: React.PointerEvent): Pt {
    const svg = svgRef.current!;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const q = pt.matrixTransform(svg.getScreenCTM()!.inverse());
    return { x: Math.max(0, Math.min(sheet.w, q.x)), y: Math.max(0, Math.min(sheet.h, q.y)) };
  }
  return (
    <div className="relative w-full max-w-sm border-2 border-ink bg-paper">
      <img src={sheet.url} alt={`Scan of ${sheet.name}`} className="block h-auto w-full" />
      <svg
        ref={svgRef}
        viewBox={`0 0 ${sheet.w} ${sheet.h}`}
        className="absolute inset-0 h-full w-full touch-none"
        onPointerMove={(e) => { if (drag.current !== null) onMove(drag.current, toImg(e)); }}
        onPointerUp={() => { drag.current = null; }}
        onPointerLeave={() => { drag.current = null; }}
      >
        <polygon points={sheet.marks.map((m) => `${m.x},${m.y}`).join(" ")} fill="rgba(0,174,239,0.08)" stroke="#00aeef" strokeWidth={r * 0.15} />
        {sheet.marks.map((m, i) => (
          <g key={i} onPointerDown={(e) => { drag.current = i; (e.target as Element).setPointerCapture?.(e.pointerId); }} style={{ cursor: "grab" }}>
            <circle cx={m.x} cy={m.y} r={r} fill="rgba(236,72,153,0.35)" stroke="#ec4899" strokeWidth={r * 0.18} />
            <text x={m.x} y={m.y + r * 0.35} textAnchor="middle" fontSize={r} fontWeight="bold" fill="#1a1a1a">{i + 1}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}
