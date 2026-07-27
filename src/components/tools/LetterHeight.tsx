import { useState } from "react";
import { Panel, SectionLabel, Note } from "../ui/Panel";
import { NumField } from "../ui/NumField";
import { SegmentedPicker } from "../ui/SegmentedPicker";
import { Stat, StatGrid } from "../ui/Stat";
import { fmtIn, fmtFt } from "../../lib/fmt";

const IMPACT = 10, MAXREAD = 30;
const HEIGHTS = [1, 2, 3, 4, 6, 8, 10, 12, 18, 24, 36, 48];

export default function LetterHeight() {
  const [mode, setMode] = useState<"dist" | "height">("dist");
  const [dist, setDist] = useState("150");
  const [height, setHeight] = useState("6");
  const [mph, setMph] = useState("45");
  const [secs, setSecs] = useState("3");

  const d = parseFloat(dist), h = parseFloat(height);
  const vizDist = mode === "dist" ? d : h * IMPACT;
  const vizLetter = mode === "dist" ? d / IMPACT : h;

  const mphN = parseFloat(mph), secsN = parseFloat(secs);
  const roadDist = mphN > 0 && secsN > 0 ? mphN * 1.467 * secsN : NaN;

  return (
    <Panel className="max-w-md">
      <SegmentedPicker ariaLabel="Calculation direction" value={mode} onChange={setMode}
        options={[{ value: "dist", label: "I know the distance" }, { value: "height", label: "I know the letter height" }]} />

      {mode === "dist"
        ? <NumField label="Viewing distance (ft)" value={dist} onChange={setDist} />
        : <NumField label="Letter height (in)" value={height} onChange={setHeight} />}

      <StatGrid>
        {mode === "dist" ? (<>
          <Stat variant="hero" label="Recommended height" value={fmtIn(d / IMPACT)} sub="best impact at this distance" />
          <Stat label="Bare minimum" value={fmtIn(d / MAXREAD)} sub="limit of legibility" />
        </>) : (<>
          <Stat variant="hero" label="Best impact within" value={fmtFt(h * IMPACT)} sub="strong readability zone" />
          <Stat label="Readable up to" value={fmtFt(h * MAXREAD)} sub="absolute maximum" />
        </>)}
      </StatGrid>

      {isFinite(vizDist) && vizDist > 0 && isFinite(vizLetter) && vizLetter > 0 && (
        <div className="border-2 border-dashed border-ink p-2">
          <Viz distFt={vizDist} letterIn={vizLetter} />
        </div>
      )}

      <SectionLabel>Roadside check</SectionLabel>
      <div className="flex gap-3">
        <NumField label="Traffic speed (mph)" value={mph} onChange={setMph} step="1" />
        <NumField label="Reading time (sec)" value={secs} onChange={setSecs} />
      </div>
      <Stat label="Driver needs to read from"
        value={isFinite(roadDist) ? Math.round(roadDist) + " ft away" : "\u2014"}
        sub={isFinite(roadDist) ? `so letters should be ${fmtIn(roadDist / MAXREAD)} minimum \u00B7 ${fmtIn(roadDist / IMPACT)} recommended` : "\u2014"} />

      <details className="border-2 border-ink bg-paper">
        <summary className="flex min-h-11 cursor-pointer items-center px-3 text-xs font-bold uppercase tracking-widest">Quick reference table</summary>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="text-[0.65rem] uppercase tracking-widest">
              <th className="border-t-2 border-ink px-3 py-1 text-left">Height</th>
              <th className="border-t-2 border-ink px-3 py-1 text-right">Best impact</th>
              <th className="border-t-2 border-ink px-3 py-1 text-right">Max readable</th>
            </tr>
          </thead>
          <tbody>
            {HEIGHTS.map((hh) => (
              <tr key={hh}>
                <td className="border-t-2 border-ink px-3 py-1">{hh}&Prime;</td>
                <td className="border-t-2 border-ink px-3 py-1 text-right">{hh * IMPACT} ft</td>
                <td className="border-t-2 border-ink px-3 py-1 text-right">{hh * MAXREAD} ft</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>

      <Note>Rule of thumb: 1&Prime; of letter height per 10 ft for impact, legible to ~30 ft. High-contrast colors and simple fonts extend range; scripts and low contrast shrink it.</Note>
    </Panel>
  );
}

function Viz({ distFt, letterIn }: { distFt: number; letterIn: number }) {
  const W = 400, H = 110, ground = H - 15;
  const personH = 60, pxPerFt = personH / 6;
  const letterPx = Math.max(4, (letterIn / 12) * pxPerFt * 4);
  const px = 30, sx = W - 70;
  const panelH = Math.min(70, letterPx + 20);
  const panelW = Math.min(60, letterPx + 24);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" xmlns="http://www.w3.org/2000/svg">
      <line x1={0} y1={ground} x2={W} y2={ground} stroke="#1a1a1a" strokeWidth={2} />
      <circle cx={px} cy={ground - personH + 8} r={8} fill="none" stroke="#1a1a1a" strokeWidth={2} />
      <line x1={px} y1={ground - personH + 16} x2={px} y2={ground - 18} stroke="#1a1a1a" strokeWidth={2} />
      <line x1={px} y1={ground - 18} x2={px - 8} y2={ground} stroke="#1a1a1a" strokeWidth={2} />
      <line x1={px} y1={ground - 18} x2={px + 8} y2={ground} stroke="#1a1a1a" strokeWidth={2} />
      <line x1={sx} y1={ground} x2={sx} y2={ground - 80} stroke="#1a1a1a" strokeWidth={3} />
      <rect x={sx - panelW / 2} y={ground - 80 - panelH} width={panelW} height={panelH} fill="#ffe014" stroke="#1a1a1a" strokeWidth={2} />
      <text x={sx} y={ground - 80 - panelH / 2} fontFamily="Space Mono, Courier New, monospace" fontWeight="bold"
        fontSize={Math.min(letterPx, panelH - 8)} fill="#1a1a1a" textAnchor="middle" dominantBaseline="central">E</text>
      <line x1={px + 15} y1={ground + 8} x2={sx - 15} y2={ground + 8} stroke="#00aeef" strokeWidth={2} />
      <text x={(px + sx) / 2} y={ground - 4} fontFamily="Space Mono, Courier New, monospace" fontSize={11} fill="#1a1a1a" textAnchor="middle">{Math.round(distFt)} ft</text>
    </svg>
  );
}
