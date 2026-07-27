import { useMemo, useState } from "react";
import { Panel, SectionLabel } from "../ui/Panel";
import { NumField, SelectField } from "../ui/NumField";
import { Stat, StatGrid } from "../ui/Stat";

const PRESETS = [
  { value: "8.5x11", label: "Letter \u2014 8.5 \u00D7 11" },
  { value: "8.27x11.69", label: "A4 \u2014 8.27 \u00D7 11.69" },
  { value: "11x17", label: "Tabloid \u2014 11 \u00D7 17" },
  { value: "13x19", label: "Super B \u2014 13 \u00D7 19 (P800 max)" },
  { value: "custom", label: "Custom\u2026" },
];

function countFor(stW: number, stH: number, bleed: number, gap: number, uW: number, uH: number) {
  const cellW = stW + 2 * bleed, cellH = stH + 2 * bleed;
  if (cellW <= 0 || cellH <= 0) return { cols: 0, rows: 0, n: 0, cellW, cellH };
  const cols = Math.max(0, Math.floor((uW + gap) / (cellW + gap)));
  const rows = Math.max(0, Math.floor((uH + gap) / (cellH + gap)));
  return { cols, rows, n: cols * rows, cellW, cellH };
}

export default function ImpositionCalculator() {
  const [sw, setSw] = useState("3");
  const [sh, setSh] = useState("3");
  const [bleed, setBleed] = useState("0.125");
  const [gap, setGap] = useState("0.25");
  const [margin, setMargin] = useState("0.25");
  const [preset, setPreset] = useState("13x19");
  const [shw, setShw] = useState("13");
  const [shh, setShh] = useState("19");
  const [qty, setQty] = useState("100");

  const r = useMemo(() => {
    const stW = parseFloat(sw), stH = parseFloat(sh);
    const b = parseFloat(bleed) || 0, g = parseFloat(gap) || 0, m = parseFloat(margin) || 0;
    const q = parseInt(qty) || 0;
    const [shW, shH] = preset === "custom"
      ? [parseFloat(shw), parseFloat(shh)]
      : preset.split("x").map(Number) as [number, number];
    if (!(stW > 0 && stH > 0 && shW! > 0 && shH! > 0)) return null;
    const uW = shW! - 2 * m, uH = shH! - 2 * m;
    const normal = countFor(stW, stH, b, g, uW, uH);
    const rotated = countFor(stH, stW, b, g, uW, uH);
    const useRotated = rotated.n > normal.n;
    const best = useRotated ? rotated : normal;
    const sheets = best.n > 0 && q > 0 ? Math.ceil(q / best.n) : 0;
    return { stW, stH, shW: shW!, shH: shH!, m, g, q, normal, rotated, best, useRotated, sheets, square: stW === stH };
  }, [sw, sh, bleed, gap, margin, preset, shw, shh, qty]);

  return (
    <div className="flex w-full max-w-4xl flex-wrap justify-center gap-5">
      <Panel className="max-w-md">
        <div>
          <label className="mb-1 block text-[0.7rem] uppercase tracking-widest">Sticker size (in)</label>
          <div className="flex items-end gap-3">
            <NumField label="Width" value={sw} onChange={setSw} />
            <div className="pb-3 font-bold">&times;</div>
            <NumField label="Height" value={sh} onChange={setSh} />
          </div>
        </div>
        <div className="flex gap-3">
          <NumField label="Bleed (in)" value={bleed} onChange={setBleed} />
          <NumField label="Spacing (in)" value={gap} onChange={setGap} />
          <NumField label="Sheet margin (in)" value={margin} onChange={setMargin} />
        </div>
        <SectionLabel>Sheet</SectionLabel>
        <SelectField label="Preset" value={preset} onChange={setPreset} options={PRESETS} />
        {preset === "custom" && (
          <div className="flex items-end gap-3">
            <NumField label="Sheet width" value={shw} onChange={setShw} />
            <div className="pb-3 font-bold">&times;</div>
            <NumField label="Sheet height" value={shh} onChange={setShh} />
          </div>
        )}
        <SectionLabel>Job</SectionLabel>
        <NumField label="Quantity needed" value={qty} onChange={setQty} step="1" />

        <StatGrid>
          <Stat variant="hero" wide big label="Per sheet" value={r ? r.best.n : "\u2014"} />
          <Stat label="Grid" value={r ? `${r.best.cols} \u00D7 ${r.best.rows}` : "\u2014"} />
          <Stat label="Sheets needed" value={r && r.sheets ? r.sheets : "\u2014"} />
          <Stat label="Total on sheets" value={r && r.sheets ? r.sheets * r.best.n : "\u2014"} />
          <Stat label="Extras" value={r && r.sheets ? "+" + (r.sheets * r.best.n - r.q) : "\u2014"} />
        </StatGrid>

        {r && (
          <div className={`border-2 px-3 py-2 text-xs ${r.useRotated && !r.square ? "border-magentab bg-magentab/15" : "border-ink bg-paper"}`}>
            {r.square ? "square sticker \u2014 orientation doesn\u2019t matter"
              : r.useRotated ? `\u21BB stickers rotated 90\u00B0 on the sheet: ${r.rotated.n} vs ${r.normal.n} upright`
              : `upright wins: ${r.normal.n} vs ${r.rotated.n} rotated`}
          </div>
        )}
      </Panel>

      <Panel className="max-w-sm flex-1 items-center" >
        {r && r.best.n > 0 && <SheetPreview r={r} />}
        <div className="text-[0.7rem] uppercase tracking-widest">
          {r ? `${r.shW}\u2033 \u00D7 ${r.shH}\u2033 sheet \u00B7 ${r.best.n} up` : "sheet preview"}
        </div>
      </Panel>
    </div>
  );
}

function SheetPreview({ r }: { r: NonNullable<ReturnType<typeof useImposition>> }) {
  const S = 30;
  const W = r.shW * S, H = r.shH * S;
  const gridW = r.best.cols * r.best.cellW + (r.best.cols - 1) * r.g;
  const gridH = r.best.rows * r.best.cellH + (r.best.rows - 1) * r.g;
  const ox = (r.shW - gridW) / 2, oy = (r.shH - gridH) / 2;
  const rot = r.useRotated && !r.square;
  const cells = [];
  for (let row = 0; row < r.best.rows; row++)
    for (let c = 0; c < r.best.cols; c++)
      cells.push(
        <rect key={`${row}-${c}`}
          x={(ox + c * (r.best.cellW + r.g)) * S} y={(oy + row * (r.best.cellH + r.g)) * S}
          width={r.best.cellW * S} height={r.best.cellH * S}
          fill={rot ? "#ec489933" : "#00aeef33"} stroke={rot ? "#ec4899" : "#00aeef"} strokeWidth={2} />
      );
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" xmlns="http://www.w3.org/2000/svg">
      <rect x={0} y={0} width={W} height={H} fill="#fff" stroke="#1a1a1a" strokeWidth={3} />
      <rect x={r.m * S} y={r.m * S} width={(r.shW - 2 * r.m) * S} height={(r.shH - 2 * r.m) * S}
        fill="none" stroke="#1a1a1a" strokeWidth={1} strokeDasharray="4 4" />
      {cells}
    </svg>
  );
}

// type helper for SheetPreview props
function useImposition() {
  return null as null | {
    shW: number; shH: number; m: number; g: number; square: boolean; useRotated: boolean;
    best: { cols: number; rows: number; n: number; cellW: number; cellH: number };
  };
}
