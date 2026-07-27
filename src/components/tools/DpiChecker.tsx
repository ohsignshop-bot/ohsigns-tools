import { useMemo, useState } from "react";
import { Panel, SectionLabel, Note } from "../ui/Panel";
import { NumField } from "../ui/NumField";
import { SegmentedPicker } from "../ui/SegmentedPicker";
import { fmt } from "../../lib/fmt";

const USES = [
  { name: "Sticker / counter sign", need: 300, dist: "arm\u2019s length" },
  { name: "Poster / storefront", need: 150, dist: "2\u20134 ft" },
  { name: "Large poster / A-frame", need: 100, dist: "3\u20136 ft" },
  { name: "Banner", need: 50, dist: "6\u201315 ft" },
  { name: "Billboard / building", need: 20, dist: "30 ft +" },
];

export default function DpiChecker() {
  const [pw, setPw] = useState("900");
  const [ph, setPh] = useState("600");
  const [drive, setDrive] = useState<"w" | "h">("w");
  const [iwIn, setIw] = useState("48");
  const [ihIn, setIh] = useState("");

  const px = { w: parseFloat(pw), h: parseFloat(ph) };
  const valid = px.w > 0 && px.h > 0;

  const { iw, ih } = useMemo(() => {
    if (!valid) return { iw: NaN, ih: NaN };
    if (drive === "w") { const iw = parseFloat(iwIn); return { iw, ih: iw * px.h / px.w }; }
    const ih = parseFloat(ihIn); return { iw: ih * px.w / px.h, ih };
  }, [valid, drive, iwIn, ihIn, px.w, px.h]);

  const ok = iw > 0 && ih > 0;
  const dpi = ok ? px.w / iw : NaN;
  const minDistFt = 3438 / dpi / 12;
  const heroVariant = dpi >= 150 ? "good" : dpi >= 50 ? "ok" : "bad";
  const distTxt = !ok ? "\u2014" : minDistFt < 1 ? "sharp even at arm\u2019s length"
    : `looks sharp from ${minDistFt < 3 ? minDistFt.toFixed(1) : Math.round(minDistFt)} ft and beyond`;

  return (
    <Panel className="max-w-md">
      <div>
        <label className="mb-1 block text-[0.7rem] uppercase tracking-widest">Image size (pixels)</label>
        <div className="flex items-end gap-3">
          <NumField label="Width px" value={pw} onChange={setPw} step="1" />
          <div className="pb-3 font-bold">&times;</div>
          <NumField label="Height px" value={ph} onChange={setPh} step="1" />
        </div>
      </div>

      <div>
        <div className="mb-1 text-[0.7rem] uppercase tracking-widest">Print size driven by</div>
        <SegmentedPicker ariaLabel="Which print dimension you specify" value={drive} onChange={setDrive}
          options={[{ value: "w", label: "Width" }, { value: "h", label: "Height" }]} />
      </div>

      <div className="flex items-end gap-3">
        <NumField label="Print width (in)" value={drive === "w" ? iwIn : (ok ? fmt(iw) : "")} onChange={setIw} readOnly={drive !== "w"} derived={drive !== "w"} />
        <div className="pb-3 font-bold">&times;</div>
        <NumField label="Print height (in)" value={drive === "h" ? ihIn : (ok ? fmt(ih) : "")} onChange={setIh} readOnly={drive !== "h"} derived={drive !== "h"} />
      </div>

      <div className={`border-3 border-ink p-3 text-center ${heroVariant === "good" ? "bg-greensoft" : heroVariant === "ok" ? "bg-yellowb" : "bg-magentab/40"}`}>
        <div className="text-[0.65rem] uppercase tracking-widest">Effective resolution</div>
        <div className="text-4xl font-bold leading-tight">{ok ? Math.round(dpi) + " DPI" : "\u2014"}</div>
        <div className="text-xs">{distTxt}</div>
      </div>

      <div className="flex flex-col gap-1.5">
        {USES.map((u) => {
          const pass = dpi >= u.need;
          return (
            <div key={u.name} className={`flex items-center justify-between border-2 border-ink px-3 py-1.5 text-sm ${pass ? "border-l-8 border-l-green-600 bg-greensoft/20" : "border-l-8 border-l-magentab bg-paper opacity-85"}`}>
              <div>
                <div className="font-bold">{u.name}</div>
                <div className="text-[0.65rem]">needs {u.need} DPI &middot; viewed {u.dist}</div>
              </div>
              <div className="font-bold">{pass ? "OK" : "NO"}</div>
            </div>
          );
        })}
      </div>

      <SectionLabel>Max print size from this file</SectionLabel>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="text-[0.65rem] uppercase tracking-widest">
            <th className="border-t-2 border-ink px-2 py-1 text-left">Target</th>
            <th className="border-t-2 border-ink px-2 py-1 text-right">DPI</th>
            <th className="border-t-2 border-ink px-2 py-1 text-right">Max size</th>
          </tr>
        </thead>
        <tbody>
          {valid && USES.map((u) => (
            <tr key={u.name}>
              <td className="border-t-2 border-ink px-2 py-1">{u.name}</td>
              <td className="border-t-2 border-ink px-2 py-1 text-right">{u.need}</td>
              <td className="border-t-2 border-ink px-2 py-1 text-right">{fmt(px.w / u.need)}&Prime; &times; {fmt(px.h / u.need)}&Prime;</td>
            </tr>
          ))}
        </tbody>
      </table>

      <Note>Rule: sharpness depends on viewing distance. The eye resolves ~3438 &divide; distance(in) pixels per inch &mdash; a 50 DPI banner looks crisp from 6 ft away.</Note>
    </Panel>
  );
}
