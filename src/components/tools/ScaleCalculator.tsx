import { useMemo, useState } from "react";
import { Panel, Note } from "../ui/Panel";
import { NumField } from "../ui/NumField";
import { SegmentedPicker } from "../ui/SegmentedPicker";
import { ActionButton } from "../ui/ActionButton";
import { fmt } from "../../lib/fmt";

type Drive = "w" | "h" | "p";

function gcd(a: number, b: number): number { return b < 0.0001 ? a : gcd(b, a % b); }

export default function ScaleCalculator() {
  const [ow, setOw] = useState("12");
  const [oh, setOh] = useState("8");
  const [drive, setDrive] = useState<Drive>("w");
  const [nwIn, setNw] = useState("30");
  const [nhIn, setNh] = useState("");
  const [pctIn, setPct] = useState("100");
  const [copied, setCopied] = useState(false);

  const o = { w: parseFloat(ow), h: parseFloat(oh) };
  const valid = o.w > 0 && o.h > 0;

  const r = useMemo(() => {
    if (!valid) return { nw: NaN, nh: NaN, pct: NaN };
    if (drive === "w") { const nw = parseFloat(nwIn); return { nw, nh: nw * o.h / o.w, pct: (nw / o.w) * 100 }; }
    if (drive === "h") { const nh = parseFloat(nhIn); return { nw: nh * o.w / o.h, nh, pct: (nh / o.h) * 100 }; }
    const pct = parseFloat(pctIn); return { nw: o.w * pct / 100, nh: o.h * pct / 100, pct };
  }, [valid, drive, nwIn, nhIn, pctIn, o.w, o.h]);

  const ratio = useMemo(() => {
    if (!valid) return "\u2014";
    const d = gcd(Math.max(o.w, o.h), Math.min(o.w, o.h));
    const rw = o.w / d, rh = o.h / d;
    return rw < 100 && Number.isInteger(rw) && Number.isInteger(rh) ? `${rw}:${rh}` : (o.w / o.h).toFixed(3) + ":1";
  }, [valid, o.w, o.h]);

  const ok = isFinite(r.nw) && isFinite(r.nh);
  const result = ok ? `${fmt(r.nw)} \u00D7 ${fmt(r.nh)}` : "\u2014";

  // preview scaling
  const previewH = 120;
  const previewW = 320;
  const maxW = Math.max(o.w, r.nw || 0), maxH = Math.max(o.h, r.nh || 0);
  const s = ok && valid ? Math.min(previewW / maxW, previewH / maxH) * 0.9 : 0;

  return (
    <Panel className="max-w-md">
      <div>
        <label className="mb-1 block text-[0.7rem] uppercase tracking-widest">Original size</label>
        <div className="flex items-end gap-3">
          <NumField label="Width" value={ow} onChange={setOw} />
          <div className="pb-3 font-bold">&times;</div>
          <NumField label="Height" value={oh} onChange={setOh} />
        </div>
      </div>

      <div>
        <div className="mb-1 text-[0.7rem] uppercase tracking-widest">Scale by</div>
        <SegmentedPicker<Drive>
          ariaLabel="Which value drives the scale"
          value={drive}
          onChange={setDrive}
          options={[{ value: "w", label: "New width" }, { value: "h", label: "New height" }, { value: "p", label: "Percent" }]}
        />
      </div>

      <div className="flex items-end gap-3">
        {drive !== "p" && (<>
          <NumField label="New width" value={drive === "w" ? nwIn : (ok ? fmt(r.nw) : "")} onChange={setNw} readOnly={drive !== "w"} derived={drive !== "w"} />
          <div className="pb-3 font-bold">&times;</div>
          <NumField label="New height" value={drive === "h" ? nhIn : (ok ? fmt(r.nh) : "")} onChange={setNh} readOnly={drive !== "h"} derived={drive !== "h"} />
        </>)}
        {drive === "p" && <NumField label="Percent" value={pctIn} onChange={setPct} />}
      </div>

      <div className="flex flex-wrap justify-between gap-2 border-2 border-ink bg-paper px-3 py-2 text-sm">
        <span>ratio <strong>{ratio}</strong></span>
        <span>scale <strong>{isFinite(r.pct) ? fmt(r.pct) + "%" : "\u2014"}</strong></span>
        <span>result <strong>{result}</strong></span>
      </div>

      <div className="relative flex min-h-[130px] items-center justify-center border-2 border-dashed border-ink p-2">
        {ok && valid && (<>
          <div className="absolute border-2 border-cyanb bg-cyanb/20" style={{ width: o.w * s, height: o.h * s }} />
          <div className="absolute border-2 border-magentab bg-magentab/20" style={{ width: r.nw * s, height: r.nh * s }} />
        </>)}
      </div>
      <div className="flex gap-4 text-[0.7rem]">
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 border-2 border-cyanb bg-cyanb/20" /> original</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 border-2 border-magentab bg-magentab/20" /> scaled</span>
      </div>

      <ActionButton onClick={async () => {
        try { await navigator.clipboard.writeText(result.replace("\u00D7", "x")); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch {}
      }}>{copied ? "Copied!" : "Copy result"}</ActionButton>
      <Note>Unit-agnostic: inches in, inches out (or cm, or px).</Note>
    </Panel>
  );
}
