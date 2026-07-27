import { useMemo, useState } from "react";
import { Panel, SectionLabel } from "../ui/Panel";
import { NumField, SelectField } from "../ui/NumField";
import { Stat, StatGrid } from "../ui/Stat";

function layoutFor(w: number, h: number, usable: number, gap: number, qty: number) {
  if (w <= 0 || w > usable) return null;
  const across = Math.max(1, Math.floor((usable + gap) / (w + gap)));
  const rows = Math.ceil(qty / across);
  return { across, rows, length: rows * h + (rows - 1) * gap, w, h };
}

export default function VinylEstimator() {
  const [pw, setPw] = useState("8");
  const [ph, setPh] = useState("5");
  const [qty, setQty] = useState("30");
  const [gap, setGap] = useState("0.25");
  const [rollPreset, setRollPreset] = useState("24");
  const [rollWCustom, setRollWCustom] = useState("24");
  const [edge, setEdge] = useState("0.25");
  const [waste, setWaste] = useState("10");
  const [cpf, setCpf] = useState("");

  const r = useMemo(() => {
    const w = parseFloat(pw), h = parseFloat(ph);
    const q = parseInt(qty) || 0, g = parseFloat(gap) || 0, e = parseFloat(edge) || 0;
    const ws = (parseFloat(waste) || 0) / 100;
    const rollW = rollPreset === "custom" ? parseFloat(rollWCustom) : parseFloat(rollPreset);
    if (!(w > 0 && h > 0 && q > 0 && rollW > 0)) return null;
    const usable = rollW - 2 * e;
    const upright = layoutFor(w, h, usable, g, q);
    const rotated = w !== h ? layoutFor(h, w, usable, g, q) : null;
    let best = upright, useRotated = false;
    if (upright && rotated) { useRotated = rotated.length < upright.length; best = useRotated ? rotated : upright; }
    else best = upright || rotated;
    if (!best) return { noFit: true as const, rollW };
    const finalLen = best.length * (1 + ws);
    return { noFit: false as const, rollW, e, g, q, upright, rotated, best, useRotated: best === rotated, finalLen, ft: finalLen / 12, ws };
  }, [pw, ph, qty, gap, edge, waste, rollPreset, rollWCustom]);

  const cpfN = parseFloat(cpf);
  const cost = r && !r.noFit && cpfN > 0 ? r.ft * cpfN : NaN;

  return (
    <div className="flex w-full max-w-4xl flex-wrap justify-center gap-5">
      <Panel className="max-w-md">
        <div>
          <label className="mb-1 block text-[0.7rem] uppercase tracking-widest">Piece size (in)</label>
          <div className="flex items-end gap-3">
            <NumField label="Width" value={pw} onChange={setPw} />
            <div className="pb-3 font-bold">&times;</div>
            <NumField label="Height" value={ph} onChange={setPh} />
          </div>
        </div>
        <div className="flex gap-3">
          <NumField label="Quantity" value={qty} onChange={setQty} step="1" />
          <NumField label="Spacing (in)" value={gap} onChange={setGap} />
        </div>
        <SectionLabel>Roll</SectionLabel>
        <div className="flex gap-3">
          <SelectField label="Roll width" value={rollPreset} onChange={setRollPreset} options={[
            { value: "12", label: "12\u2033" }, { value: "15", label: "15\u2033" },
            { value: "24", label: "24\u2033 (CE8000-60 max)" }, { value: "30", label: "30\u2033" },
            { value: "custom", label: "Custom\u2026" },
          ]} />
          {rollPreset === "custom" && <NumField label="Custom width" value={rollWCustom} onChange={setRollWCustom} />}
          <NumField label="Edge margin (in)" value={edge} onChange={setEdge} />
        </div>
        <NumField label="Waste factor (%)" value={waste} onChange={setWaste} />

        <StatGrid>
          <Stat variant="hero" wide big label="Vinyl needed"
            value={r && !r.noFit ? r.ft.toFixed(1) + " linear ft" : "\u2014"}
            sub={r && !r.noFit ? `${Math.ceil(r.finalLen)}\u2033 total (${Math.ceil(r.best!.length)}\u2033 + ${Math.round(r.ws * 100)}% waste) \u00B7 ${(r.ft / 3).toFixed(1)} yd` : undefined} />
          <Stat label="Across roll" value={r && !r.noFit ? r.best!.across : "\u2014"} />
          <Stat label="Rows" value={r && !r.noFit ? r.best!.rows : "\u2014"} />
        </StatGrid>

        {r && (
          <div className={`border-2 px-3 py-2 text-xs ${r.noFit || (!r.noFit && r.useRotated) ? "border-magentab bg-magentab/15" : "border-ink bg-paper"}`}>
            {r.noFit ? "piece is wider than the usable roll in both orientations"
              : !r.rotated ? (parseFloat(pw) === parseFloat(ph) ? "square piece \u2014 orientation doesn\u2019t matter" : "only one orientation fits the roll")
              : r.useRotated ? `\u21BB pieces rotated 90\u00B0: ${(r.rotated.length / 12).toFixed(1)} ft vs ${(r.upright!.length / 12).toFixed(1)} ft upright`
              : `upright wins: ${(r.upright!.length / 12).toFixed(1)} ft vs ${(r.rotated.length / 12).toFixed(1)} ft rotated`}
          </div>
        )}

        <SectionLabel>Cost (optional)</SectionLabel>
        <NumField label="Vinyl cost ($ / linear ft)" value={cpf} onChange={setCpf} placeholder="e.g. 1.85" />
        {isFinite(cost) && r && !r.noFit && (
          <StatGrid>
            <Stat variant="cost" label="Material cost" value={"$" + cost.toFixed(2)} />
            <Stat variant="cost" label="Per piece" value={"$" + (cost / r.q).toFixed(2)} />
          </StatGrid>
        )}
      </Panel>

      <Panel className="max-w-[280px] flex-1 items-center">
        {r && !r.noFit && <RollPreview r={r} />}
        <div className="text-center text-[0.7rem] uppercase tracking-widest">
          {r ? (r.noFit ? "no fit" : `${r.rollW}\u2033 roll \u00B7 ${r.ft.toFixed(1)} ft with waste`) : "roll preview"}
        </div>
      </Panel>
    </div>
  );
}

function RollPreview({ r }: { r: { rollW: number; e: number; g: number; q: number; best: { across: number; rows: number; w: number; h: number } | null; useRotated: boolean } }) {
  const b = r.best!;
  const shownRows = Math.min(b.rows, 12);
  const shownLen = shownRows * b.h + (shownRows - 1) * r.g + 2;
  const S = Math.min(220 / r.rollW, 440 / shownLen);
  const W = r.rollW * S, H = shownLen * S;
  const cells = [];
  let placed = 0;
  for (let row = 0; row < shownRows && placed < r.q; row++)
    for (let c = 0; c < b.across && placed < r.q; c++, placed++)
      cells.push(
        <rect key={`${row}-${c}`} x={(r.e + c * (b.w + r.g)) * S} y={(1 + row * (b.h + r.g)) * S}
          width={b.w * S} height={b.h * S}
          fill={r.useRotated ? "#ec489933" : "#00aeef33"} stroke={r.useRotated ? "#ec4899" : "#00aeef"} strokeWidth={1.5} />
      );
  return (
    <svg viewBox={`0 0 ${W} ${H + (b.rows > shownRows ? 22 : 0)}`} className="max-h-[480px] w-full" xmlns="http://www.w3.org/2000/svg">
      <rect x={0} y={0} width={W} height={H} fill="#fff" stroke="#1a1a1a" strokeWidth={3} />
      {cells}
      {b.rows > shownRows && (
        <text x={W / 2} y={H + 15} fontFamily="Space Mono, Courier New, monospace" fontSize={11} fill="#1a1a1a" textAnchor="middle">
          + {b.rows - shownRows} more rows&hellip;
        </text>
      )}
    </svg>
  );
}
