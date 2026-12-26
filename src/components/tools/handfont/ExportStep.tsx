import { useEffect, useRef, useState } from "react";
import { Panel, SectionLabel, Note, WarnBox } from "../../ui/Panel";
import { ActionButton } from "../../ui/ActionButton";
import { TextField } from "../../ui/NumField";
import { familyName, outputChars } from "../../../lib/handfont/metrics";
import type { BuiltFonts } from "../../../lib/handfont/fontBuild";
import { CHARS } from "../../../lib/handfont/charset";
import { clearCells } from "../../../lib/handfont/cellStore";
import { emptyProject, type FontProject } from "../../../lib/handfont/project";
import type { CellBitmap } from "../../../lib/handfont/trace";
import { download } from "./common";

const WASM_URL = "/handfont/woff2.wasm";

export default function ExportStep({ project, setProject, setCells }: {
  project: FontProject; setProject: (p: FontProject) => void; setCells: (c: Record<string, CellBitmap>) => void;
}) {
  const [built, setBuilt] = useState<BuiltFonts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tryText, setTryText] = useState("Type here to try your font. ¿Qué tal?");
  const [confirmReset, setConfirmReset] = useState(false);
  const fontFamily = useRef(`HandfontPreview${Date.now()}`);
  const missing = CHARS.filter((ch) => !project.glyphs[ch]?.contours.length);
  const fileBase = familyName(project).replace(/\s+/g, "") + "-Regular";

  async function build() {
    setBusy(true); setError(null);
    try {
      const { buildFonts } = await import("../../../lib/handfont/fontBuild");
      const b = await buildFonts(project, WASM_URL);
      setBuilt(b);
      const face = new FontFace(fontFamily.current, b.otf);
      await face.load();
      document.fonts.add(face);
    } catch (e) {
      setError(`The font couldn't be built: ${(e as Error).message}`);
    } finally { setBusy(false); }
  }
  useEffect(() => { setBuilt(null); }, [project]);

  function importProject(file: File | undefined) {
    if (!file) return;
    file.text().then((t) => {
      try {
        const p = JSON.parse(t) as FontProject;
        if (p.version !== 1 || typeof p.glyphs !== "object") throw new Error("not a project file");
        setProject({ ...emptyProject(), ...p });
      } catch { setError("That file isn't a font project from this tool."); }
    });
  }

  return (
    <div className="flex flex-wrap gap-5">
      <Panel className="max-w-md">
        <SectionLabel first>Font</SectionLabel>
        <TextField label="Font name" value={project.name} onChange={(v) => setProject({ ...project, name: v })} />
        <p className="text-sm">{outputChars(project).length} glyphs, {Object.keys(project.kerning).length} kerning pairs.</p>
        {missing.length > 0 && <WarnBox>Not drawn yet: {missing.join(" ")}</WarnBox>}
        <ActionButton variant="save" onClick={build}>{busy ? "Building…" : built ? "Rebuild font" : "Build font"}</ActionButton>
        {error && <WarnBox>{error}</WarnBox>}
        {built && (
          <div className="flex flex-col gap-2">
            <SectionLabel>Download</SectionLabel>
            <div className="flex flex-wrap gap-2">
              <ActionButton small onClick={() => download(`${fileBase}.otf`, built.otf, "font/otf")}>OTF</ActionButton>
              <ActionButton small onClick={() => download(`${fileBase}.ttf`, built.ttf, "font/ttf")}>TTF</ActionButton>
              {built.woff2 && <ActionButton small onClick={() => download(`${fileBase}.woff2`, built.woff2!, "font/woff2")}>WOFF2</ActionButton>}
            </div>
            <Note>OTF or TTF for Illustrator, Canva and your computer. WOFF2 for websites.{!built.woff2 && " WOFF2 couldn't be made in this browser."}</Note>
          </div>
        )}
        <SectionLabel>Project file</SectionLabel>
        <div className="flex flex-wrap gap-2">
          <ActionButton small onClick={() => download(`${fileBase}.handfont.json`, JSON.stringify(project), "application/json")}>Save project</ActionButton>
          <label className="flex min-h-11 cursor-pointer items-center border-2 border-ink bg-white px-3 text-[0.7rem] font-bold uppercase tracking-wider shadow-[3px_3px_0_var(--color-ink)]">
            Open project
            <input type="file" accept=".json,application/json" className="sr-only" onChange={(e) => { importProject(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
        </div>
        <Note>Your work also saves in this browser as you go. The project file keeps a copy you can move to another computer.</Note>
        <div className="border-t-2 border-dashed border-ink pt-3">
          {confirmReset ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              Start over and clear every glyph?
              <ActionButton small onClick={() => { setProject(emptyProject()); setCells({}); clearCells(); setConfirmReset(false); }}>Yes, clear</ActionButton>
              <ActionButton small onClick={() => setConfirmReset(false)}>Keep</ActionButton>
            </div>
          ) : <button type="button" className="min-h-9 text-xs underline cursor-pointer" onClick={() => setConfirmReset(true)}>Start a new font</button>}
        </div>
      </Panel>
      <Panel className="min-w-0 flex-[999_1_24rem]">
        <SectionLabel first>Try it</SectionLabel>
        {built ? (
          <>
            <textarea value={tryText} onChange={(e) => setTryText(e.target.value)} aria-label="Try your font" rows={6}
              style={{ fontFamily: `"${fontFamily.current}", monospace` }}
              className="w-full border-2 border-ink bg-white p-3 text-4xl leading-tight" />
            <Note>This box uses the real font file you just built.</Note>
          </>
        ) : <p className="text-sm">Build the font to type with it here.</p>}
      </Panel>
    </div>
  );
}
