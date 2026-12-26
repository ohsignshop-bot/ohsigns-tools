import { useCallback, useEffect, useRef, useState } from "react";
import { loadJSON, saveJSON } from "../../../lib/storage";
import { emptyProject, type FontProject } from "../../../lib/handfont/project";
import { loadCells } from "../../../lib/handfont/cellStore";
import type { CellBitmap } from "../../../lib/handfont/trace";
import TemplateStep from "./TemplateStep";
import ScanStep from "./ScanStep";
import GlyphEditor from "./GlyphEditor";
import SpacingStep from "./SpacingStep";
import ExportStep from "./ExportStep";

export type Step = "template" | "scan" | "glyphs" | "spacing" | "export";
const STEPS: { id: Step; label: string }[] = [
  { id: "template", label: "1 Template" },
  { id: "scan", label: "2 Scan" },
  { id: "glyphs", label: "3 Glyphs" },
  { id: "spacing", label: "4 Spacing" },
  { id: "export", label: "5 Export" },
];
const KEY = "handfont:project";

export default function HandFont() {
  const [project, setProjectRaw] = useState<FontProject>(() => loadJSON<FontProject>(KEY, emptyProject()));
  const [cells, setCells] = useState<Record<string, CellBitmap>>({});
  const [step, setStep] = useState<Step>(() => (Object.keys(loadJSON<FontProject>(KEY, emptyProject()).glyphs).length ? "glyphs" : "template"));
  const [current, setCurrent] = useState<string>("a");
  const saveTimer = useRef<number | null>(null);

  useEffect(() => { loadCells().then(setCells); }, []);

  const setProject = useCallback((up: FontProject | ((p: FontProject) => FontProject)) => {
    setProjectRaw((prev) => {
      const next = typeof up === "function" ? (up as (p: FontProject) => FontProject)(prev) : up;
      const stamped = { ...next, updatedAt: Date.now() };
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => saveJSON(KEY, stamped), 300);
      return stamped;
    });
  }, []);

  const openGlyph = (ch: string) => { setCurrent(ch); setStep("glyphs"); };

  return (
    <div className="flex w-full max-w-6xl flex-col gap-5">
      <nav aria-label="Steps" className="flex flex-wrap border-3 border-ink bg-white shadow-[4px_4px_0_var(--color-ink)]">
        {STEPS.map((s, i) => (
          <button
            key={s.id}
            type="button"
            aria-current={step === s.id ? "step" : undefined}
            onClick={() => setStep(s.id)}
            className={`min-h-11 flex-1 whitespace-nowrap px-3 text-sm font-bold uppercase tracking-wider cursor-pointer ${i > 0 ? "border-l-2 border-ink" : ""} ${step === s.id ? "bg-ink text-white" : "bg-white text-ink"}`}
          >
            {s.label}
          </button>
        ))}
      </nav>
      {step === "template" && <TemplateStep project={project} setProject={setProject} next={() => setStep("scan")} />}
      {step === "scan" && <ScanStep project={project} setProject={setProject} cells={cells} setCells={setCells} openGlyph={openGlyph} />}
      {step === "glyphs" && <GlyphEditor project={project} setProject={setProject} cells={cells} current={current} setCurrent={setCurrent} />}
      {step === "spacing" && <SpacingStep project={project} setProject={setProject} />}
      {step === "export" && <ExportStep project={project} setProject={setProject} setCells={setCells} />}
    </div>
  );
}
