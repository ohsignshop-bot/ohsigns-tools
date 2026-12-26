import { useMemo, useState } from "react";
import { Panel, SectionLabel, Note } from "../../ui/Panel";
import { ActionButton } from "../../ui/ActionButton";
import { SegmentedPicker } from "../../ui/SegmentedPicker";
import { applySpacing, autoKern } from "../../../lib/handfont/spacing";
import { pairKey, splitPair, type FontProject } from "../../../lib/handfont/project";
import { TextPreview, layoutText } from "./common";

const SAMPLES = ["AVATAR Today WAVE", "¿Qué tal, Toño? ¡Hola!", "The quick brown fox jumps over the lazy dog.", "El veloz murciélago hindú comía feliz cardillo y kiwi."];

export default function SpacingStep({ project, setProject }: {
  project: FontProject; setProject: (p: FontProject | ((p: FontProject) => FontProject)) => void;
}) {
  const [text, setText] = useState(SAMPLES[0]);
  const [picked, setPicked] = useState<number | null>(null);
  const [filter, setFilter] = useState("");
  const [newPair, setNewPair] = useState("");

  const laid = useMemo(() => layoutText(project, text).glyphs, [project, text]);
  const pair = picked !== null && picked > 0 && laid[picked - 1]?.d && laid[picked]?.d ? [laid[picked - 1].ch, laid[picked].ch] as const : null;
  const pairVal = pair ? project.kerning[pairKey(pair[0], pair[1])] ?? 0 : 0;

  function setKern(a: string, b: string, v: number | null) {
    setProject((p) => {
      const kerning = { ...p.kerning }, kernSource = { ...p.kernSource };
      const k = pairKey(a, b);
      if (v === null) { delete kerning[k]; delete kernSource[k]; }
      else { kerning[k] = Math.round(v); kernSource[k] = "edited"; }
      return { ...p, kerning, kernSource };
    });
  }

  const pairs = Object.entries(project.kerning)
    .map(([k, v]) => { const [a, b] = splitPair(k); return { a, b, v, src: project.kernSource[k] ?? "auto" }; })
    .filter((r) => !filter || (r.a + r.b).includes(filter))
    .sort((x, y) => (x.a + x.b).localeCompare(y.a + y.b));

  return (
    <div className="flex flex-wrap gap-5">
      <Panel className="min-w-0 flex-[999_1_30rem]">
        <SectionLabel first>Test text</SectionLabel>
        <input value={text} onChange={(e) => { setText(e.target.value); setPicked(null); }} aria-label="Test text"
          className="min-h-11 border-2 border-ink bg-white px-2 text-base" />
        <div className="flex flex-wrap gap-2">
          {SAMPLES.map((s) => <button key={s} type="button" onClick={() => { setText(s); setPicked(null); }} className="min-h-9 border border-ink bg-white px-2 text-xs cursor-pointer">{s.slice(0, 18)}…</button>)}
        </div>
        <div className="border-2 border-ink bg-white p-3">
          <TextPreview project={project} text={text} height={110} highlight={picked} onPick={setPicked} />
          <TextPreview project={project} text={SAMPLES[2]} height={44} />
          <TextPreview project={project} text={SAMPLES[3]} height={44} />
        </div>
        {pair ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm">Pair <b className="text-base">{pair[0]}{pair[1]}</b>: {pairVal}</span>
            <ActionButton small onClick={() => setKern(pair[0], pair[1], pairVal - 10)}>Tighter −10</ActionButton>
            <ActionButton small onClick={() => setKern(pair[0], pair[1], pairVal + 10)}>Looser +10</ActionButton>
            <ActionButton small onClick={() => setKern(pair[0], pair[1], null)}>Clear</ActionButton>
          </div>
        ) : <Note>Click the second letter of any pair in the big line to adjust the space between them.</Note>}

        <SectionLabel>Spacing</SectionLabel>
        <div className="flex flex-wrap items-end gap-5">
          <div className="flex flex-col gap-1">
            <span className="text-[0.7rem] uppercase tracking-widest">Side bearings for every glyph</span>
            <SegmentedPicker ariaLabel="Spacing" value={project.spacing} onChange={(v) => setProject((p) => applySpacing(p, v))}
              options={[{ value: "tight", label: "Tight" }, { value: "normal", label: "Normal" }, { value: "loose", label: "Loose" }]} />
          </div>
          <div className="flex min-w-48 flex-1 flex-col gap-1">
            <div className="flex justify-between text-sm"><label htmlFor="hf-track">Overall tracking</label><span>{project.tracking}</span></div>
            <input id="hf-track" type="range" min={-80} max={120} step={2} value={project.tracking} className="accent-ink"
              onChange={(e) => setProject((p) => ({ ...p, tracking: Number(e.target.value) }))} />
          </div>
        </div>
        <Note>Picking a spacing preset resets every glyph's left and right side.</Note>
      </Panel>

      <Panel className="w-full max-w-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionLabel first>Kerning pairs ({Object.keys(project.kerning).length})</SectionLabel>
          <ActionButton small onClick={() => setProject((p) => autoKern(p))}>Auto kern</ActionButton>
        </div>
        <Note>Auto kern keeps pairs you've edited and redoes the rest.</Note>
        <div className="flex gap-2">
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter, like T" aria-label="Filter pairs" maxLength={2}
            className="min-h-11 w-28 border-2 border-ink bg-white px-2 text-base" />
          <input value={newPair} onChange={(e) => setNewPair(e.target.value)} placeholder="New pair" aria-label="New pair, two characters" maxLength={2}
            className="min-h-11 w-28 border-2 border-ink bg-white px-2 text-base" />
          <ActionButton small onClick={() => { const c = [...newPair]; if (c.length === 2) { setKern(c[0], c[1], project.kerning[pairKey(c[0], c[1])] ?? -20); setNewPair(""); setFilter(c.join("")); } }}>Add</ActionButton>
        </div>
        <div className="max-h-[28rem] overflow-y-auto border-2 border-ink">
          <table className="w-full border-collapse bg-white text-sm">
            <thead>
              <tr className="text-left text-[0.7rem] uppercase tracking-widest">
                <th className="border-b-2 border-ink px-2 py-1">Pair</th>
                <th className="border-b-2 border-ink px-2 py-1">Value</th>
                <th className="border-b-2 border-ink px-2 py-1">Source</th>
                <th className="border-b-2 border-ink px-2 py-1"><span className="sr-only">Remove</span></th>
              </tr>
            </thead>
            <tbody>
              {pairs.slice(0, 400).map((r) => (
                <tr key={r.a + r.b} className="border-b border-ink/20">
                  <td className="px-2 py-1 text-base font-bold">{r.a}{r.b}</td>
                  <td className="px-2 py-1">
                    <input type="number" value={r.v} step={5} aria-label={`Kerning for ${r.a}${r.b}`} className="w-20 border border-ink px-1 text-base"
                      onChange={(e) => setKern(r.a, r.b, Number(e.target.value) || 0)} />
                  </td>
                  <td className="px-2 py-1 text-xs">{r.src === "edited" ? "Edited" : "Auto"}</td>
                  <td className="px-2 py-1"><button type="button" onClick={() => setKern(r.a, r.b, null)} className="min-h-9 px-2 text-xs underline cursor-pointer" aria-label={`Remove ${r.a}${r.b}`}>remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pairs.length > 400 && <Note>Showing 400 of {pairs.length}. Filter to find the rest.</Note>}
      </Panel>
    </div>
  );
}
