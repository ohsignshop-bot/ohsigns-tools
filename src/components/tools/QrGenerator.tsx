import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { Panel, SectionLabel, Note } from "../ui/Panel";
import { NumField, TextField, SelectField } from "../ui/NumField";
import { Stat } from "../ui/Stat";
import { ActionButton } from "../ui/ActionButton";

type ECL = "L" | "M" | "Q" | "H";

export default function QrGenerator() {
  const [content, setContent] = useState("https://ohsigns.shop");
  const [ecl, setEcl] = useState<ECL>("H");
  const [fg, setFg] = useState("#1a1a1a");
  const [whiteBg, setWhiteBg] = useState(false);
  const [sizeIn, setSizeIn] = useState("2");
  const [quiet, setQuiet] = useState("4");

  const built = useMemo(() => {
    const text = content.trim();
    if (!text) return null;
    let qr;
    try {
      qr = qrcode(0, ecl);
      qr.addData(text);
      qr.make();
    } catch {
      return { error: "content too long for this error-correction level \u2014 shorten it or drop to L/M" } as const;
    }
    const n = qr.getModuleCount();
    const q = parseInt(quiet) || 0;
    const total = n + q * 2;
    const size = parseFloat(sizeIn) || 2;
    let rects = "";
    for (let r = 0; r < n; r++) {
      let c = 0;
      while (c < n) {
        if (qr.isDark(r, c)) {
          let run = 1;
          while (c + run < n && qr.isDark(r, c + run)) run++;
          rects += `<rect x="${c + q}" y="${r + q}" width="${run}" height="1"/>`;
          c += run;
        } else c++;
      }
    }
    const bg = whiteBg ? `<rect x="0" y="0" width="${total}" height="${total}" fill="#ffffff"/>` : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}in" height="${size}in" shape-rendering="crispEdges">${bg}<g fill="${fg}">${rects}</g></svg>`;
    const moduleMm = (size / total) * 25.4;
    return { error: null, svg, n, total, size, moduleMm } as const;
  }, [content, ecl, fg, whiteBg, sizeIn, quiet]);

  function download(name: string, blob: Blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const okBuilt = built && !built.error ? built : null;

  return (
    <div className="flex w-full max-w-4xl flex-wrap justify-center gap-5">
      <Panel className="max-w-md">
        <TextField label="Content (URL or text)" value={content} onChange={setContent} />
        <div className="flex gap-3">
          <SelectField label="Error correction" value={ecl} onChange={(v) => setEcl(v as ECL)} options={[
            { value: "L", label: "L \u2014 7% (dense data)" }, { value: "M", label: "M \u2014 15% (default)" },
            { value: "Q", label: "Q \u2014 25%" }, { value: "H", label: "H \u2014 30% (print/cut safe)" },
          ]} />
          <div className="flex flex-1 flex-col gap-1">
            <label className="text-[0.7rem] uppercase tracking-widest">Color</label>
            <input type="color" value={fg} onChange={(e) => setFg(e.target.value)}
              className="h-11 w-full cursor-pointer border-2 border-ink bg-white p-1" />
          </div>
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={whiteBg} onChange={(e) => setWhiteBg(e.target.checked)} className="h-5 w-5 accent-ink" />
          White background (off = transparent)
        </label>
        <SectionLabel>Output size</SectionLabel>
        <div className="flex gap-3">
          <NumField label="Printed size (in)" value={sizeIn} onChange={setSizeIn} min="0.25" />
          <NumField label="Quiet zone (modules)" value={quiet} onChange={setQuiet} step="1" max="10" />
        </div>
        <Stat label="Scannability check"
          value={okBuilt ? `scans from ~${okBuilt.size * 10 < 12 ? (okBuilt.size * 10).toFixed(0) + " in" : (okBuilt.size * 10 / 12).toFixed(1) + " ft"}` : "\u2014"}
          sub={okBuilt && okBuilt.moduleMm < 0.5
            ? "\u26A0 modules under 0.5mm \u2014 risky for print. Increase size or reduce content."
            : "rule of thumb: scan distance \u00F7 10 = minimum QR width"} />
        {built?.error && <div className="border-2 border-magentab bg-magentab/15 px-3 py-2 text-xs">{built.error}</div>}
        <Note>Always test a printed QR with a real phone before production. Keep the quiet zone &mdash; codes fail without breathing room. H correction survives scuffs, laminate glare, and small logo knockouts.</Note>
      </Panel>

      <Panel className="max-w-[340px] flex-1 items-center">
        <div className="w-full max-w-[260px] border-2 border-dashed border-ink p-2"
          style={{ background: "repeating-conic-gradient(#e5e2da 0% 25%, #fff 0% 50%) 0 0 / 16px 16px" }}
          dangerouslySetInnerHTML={{ __html: okBuilt?.svg ?? "" }} />
        <Stat label="Module grid" value={okBuilt ? `${okBuilt.n} \u00D7 ${okBuilt.n} modules` : "\u2014"}
          sub={okBuilt ? `module = ${okBuilt.moduleMm.toFixed(2)} mm at ${okBuilt.size}\u2033` : undefined} />
        <div className="flex w-full flex-col gap-2">
          <ActionButton onClick={() => okBuilt && download("qr-code.svg", new Blob([okBuilt.svg], { type: "image/svg+xml" }))}>
            Download SVG
          </ActionButton>
          <ActionButton onClick={() => {
            if (!okBuilt) return;
            const pxSize = Math.round(okBuilt.size * 600);
            const img = new Image();
            const url = URL.createObjectURL(new Blob([okBuilt.svg], { type: "image/svg+xml" }));
            img.onload = () => {
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = pxSize;
              const ctx = canvas.getContext("2d")!;
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(img, 0, 0, pxSize, pxSize);
              URL.revokeObjectURL(url);
              canvas.toBlob((b) => b && download("qr-code.png", b), "image/png");
            };
            img.src = url;
          }}>
            Download PNG (600 dpi)
          </ActionButton>
        </div>
      </Panel>
    </div>
  );
}
