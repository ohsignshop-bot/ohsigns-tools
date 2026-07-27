import { useEffect, useMemo, useRef, useState } from "react";
import { Panel, SectionLabel, Note, WarnBox } from "../ui/Panel";
import { NumField, TextField, SelectField } from "../ui/NumField";
import { Stat, StatGrid } from "../ui/Stat";
import { ActionButton } from "../ui/ActionButton";
import { loadJSON, saveJSON, storageAvailable } from "../../lib/storage";

type Win = { name: string; sqft: number; on: boolean };
type Saved = { label: string; makeDisplay: string; modelDisplay: string; saved: string; windows: Win[] };
type Garage = Record<string, Saved>;

const STORE_KEY = "ohsigns-tint-garage-v1";
const COMMON_MAKES = ["Acura","Audi","BMW","Buick","Cadillac","Chevrolet","Chrysler","Dodge","Ford","GMC","Honda","Hyundai","Infiniti","Jeep","Kia","Lexus","Lincoln","Mazda","Mercedes-Benz","Mini","Mitsubishi","Nissan","Ram","Subaru","Tesla","Toyota","Volkswagen","Volvo"];

const PRESETS: Record<string, Win[]> = {
  coupe: [
    { name: "Front doors (pair)", sqft: 6, on: true }, { name: "Quarter windows (pair)", sqft: 3, on: true },
    { name: "Rear windshield", sqft: 9, on: true }, { name: "Windshield (full)", sqft: 12, on: false },
    { name: "Visor strip", sqft: 1.5, on: false }, { name: "Sunroof", sqft: 3, on: false },
  ],
  sedan: [
    { name: "Front doors (pair)", sqft: 5.5, on: true }, { name: "Rear doors (pair)", sqft: 5, on: true },
    { name: "Rear windshield", sqft: 8.5, on: true }, { name: "Windshield (full)", sqft: 12, on: false },
    { name: "Visor strip", sqft: 1.5, on: false }, { name: "Sunroof", sqft: 3, on: false },
  ],
  suv: [
    { name: "Front doors (pair)", sqft: 6, on: true }, { name: "Rear doors (pair)", sqft: 5.5, on: true },
    { name: "Cargo / quarter glass (pair)", sqft: 4, on: true }, { name: "Rear windshield", sqft: 10, on: true },
    { name: "Windshield (full)", sqft: 13, on: false }, { name: "Visor strip", sqft: 1.5, on: false },
    { name: "Sunroof", sqft: 3.5, on: false },
  ],
  truck: [
    { name: "Front doors (pair)", sqft: 6, on: true }, { name: "Rear window", sqft: 7, on: true },
    { name: "Windshield (full)", sqft: 13, on: false }, { name: "Visor strip", sqft: 1.5, on: false },
  ],
  minivan: [
    { name: "Front doors (pair)", sqft: 6, on: true }, { name: "Sliding doors (pair)", sqft: 6, on: true },
    { name: "Quarter glass (pair)", sqft: 5, on: true }, { name: "Rear windshield", sqft: 10, on: true },
    { name: "Windshield (full)", sqft: 13, on: false }, { name: "Visor strip", sqft: 1.5, on: false },
    { name: "Sunroof", sqft: 3.5, on: false },
  ],
};

export default function TintEstimator() {
  const [year, setYear] = useState("2015");
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [body, setBody] = useState("sedan");
  const [windows, setWindows] = useState<Win[]>(PRESETS.sedan!);
  const [garage, setGarage] = useState<Garage>({});
  const [models, setModels] = useState<string[]>([]);
  const [waste, setWaste] = useState("30");
  const [rollW, setRollW] = useState("40");
  const [rollPrice, setRollPrice] = useState("");
  const [rollLen, setRollLen] = useState("100");
  const [storageOk, setStorageOk] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setGarage(loadJSON<Garage>(STORE_KEY, {}));
    setStorageOk(storageAvailable());
  }, []);

  const key = useMemo(() => {
    const y = year.trim(), mk = make.trim().toLowerCase(), md = model.trim().toLowerCase();
    return y && mk && md ? `${y}|${mk}|${md}` : null;
  }, [year, make, model]);

  const label = `${year} ${make} ${model}`.trim();
  const exact = key !== null && garage[key] !== undefined;

  // load exact measurements or preset when identity/body changes
  useEffect(() => {
    if (key && garage[key]) setWindows(garage[key]!.windows.map((w) => ({ ...w })));
    else setWindows(PRESETS[body]!.map((w) => ({ ...w })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, exact, body, garage]);

  // vPIC model lookup, debounced
  useEffect(() => {
    const mk = make.trim(), y = parseInt(year);
    if (!mk || !(y > 1950)) return;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`https://vpic.nhtsa.dot.gov/api/vehicles/GetModelsForMakeYear/make/${encodeURIComponent(mk)}/modelyear/${y}?format=json`);
        const data = await res.json();
        setModels([...new Set((data.Results ?? []).map((r: { Model_Name: string }) => r.Model_Name))].sort() as string[]);
      } catch { /* offline: free text still works */ }
    }, 400);
    return () => clearTimeout(t);
  }, [make, year]);

  const area = windows.reduce((sum, w) => sum + (w.on && w.sqft > 0 ? w.sqft : 0), 0);
  const wasteN = (parseFloat(waste) || 0) / 100;
  const film = area * (1 + wasteN);
  const rollWft = parseFloat(rollW) / 12;
  const linearFt = rollWft > 0 ? film / rollWft : 0;
  const priceN = parseFloat(rollPrice), lenN = parseFloat(rollLen);
  const perLinFt = priceN > 0 && lenN > 0 ? priceN / lenN : NaN;

  function updateWin(i: number, patch: Partial<Win>) {
    setWindows((prev) => prev.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  }

  function saveVehicle() {
    if (!key) { alert("Enter year, make, and model first."); return; }
    const next: Garage = {
      ...garage,
      [key]: { label, makeDisplay: make.trim(), modelDisplay: model.trim(), saved: new Date().toLocaleDateString(), windows },
    };
    setGarage(next);
    saveJSON(STORE_KEY, next);
  }

  return (
    <Panel className="max-w-lg">
      {!storageOk && <WarnBox>Heads up: this browser is blocking local storage, so saved vehicles won&rsquo;t persist. Everything still works for this session.</WarnBox>}

      <SectionLabel first>Vehicle</SectionLabel>
      <div className="flex gap-3">
        <NumField className="flex-[0.6]" label="Year" value={year} onChange={setYear} step="1" min="1950" max="2027" />
        <TextField label="Make" value={make} onChange={setMake} placeholder="Honda" list="makesList" />
        <datalist id="makesList">{COMMON_MAKES.map((m) => <option key={m} value={m} />)}</datalist>
      </div>
      <TextField label="Model" value={model} onChange={setModel} placeholder="Civic" list="modelsList" />
      <datalist id="modelsList">{models.map((m) => <option key={m} value={m} />)}</datalist>

      <div className={`border-2 border-ink px-3 py-2 text-xs font-bold ${exact ? "bg-greensoft" : "bg-yellowb"}`}>
        {exact ? `EXACT \u2014 your measurements for ${label} (saved ${garage[key!]!.saved})`
          : key ? `ESTIMATE \u2014 ${label} not in your garage yet, using body-style preset`
          : "no vehicle selected \u2014 using body-style preset"}
      </div>

      {!exact && (
        <SelectField label="Body style (for estimates)" value={body} onChange={setBody} options={[
          { value: "coupe", label: "Coupe (2-door)" }, { value: "sedan", label: "Sedan" },
          { value: "suv", label: "SUV / Crossover" }, { value: "truck", label: "Truck (reg cab)" },
          { value: "minivan", label: "Minivan" },
        ]} />
      )}

      <SectionLabel>Windows in this job</SectionLabel>
      <div className="flex flex-col gap-1.5">
        {windows.map((w, i) => (
          <div key={i} className={`flex items-center gap-2 border-2 border-ink bg-paper px-2.5 py-1 ${w.on ? "" : "opacity-45"}`}>
            <input type="checkbox" checked={w.on} onChange={(e) => updateWin(i, { on: e.target.checked })}
              className="h-5 w-5 shrink-0 accent-ink" aria-label={`Include ${w.name}`} />
            <input type="text" value={w.name} onChange={(e) => updateWin(i, { name: e.target.value })}
              placeholder="window name" aria-label="Window name"
              className="min-h-10 flex-1 border-none bg-transparent text-sm font-bold" />
            <input type="number" value={w.sqft || ""} min={0} step="any" inputMode="decimal"
              onChange={(e) => updateWin(i, { sqft: parseFloat(e.target.value) || 0 })}
              aria-label="Square feet" className="min-h-10 w-20 border-2 border-ink bg-white px-1.5 py-1 text-base" />
            <span className="text-[0.7rem]">sq ft</span>
            <button type="button" aria-label="Remove window"
              onClick={() => setWindows((prev) => prev.filter((_, j) => j !== i))}
              className="min-h-10 min-w-9 border-2 border-ink bg-white font-bold active:bg-magentab active:text-white">&times;</button>
          </div>
        ))}
      </div>
      <div className="flex gap-3">
        <ActionButton small onClick={() => setWindows((p) => [...p, { name: "", sqft: 0, on: true }])}>+ add window</ActionButton>
        <ActionButton small variant="save" onClick={saveVehicle}>Save to my garage</ActionButton>
      </div>

      <SectionLabel>Film</SectionLabel>
      <div className="flex gap-3">
        <NumField label="Waste factor (%)" value={waste} onChange={setWaste} />
        <SelectField label="Roll width" value={rollW} onChange={setRollW} options={[
          { value: "36", label: "36\u2033" }, { value: "40", label: "40\u2033" }, { value: "60", label: "60\u2033" },
        ]} />
      </div>
      <div className="flex gap-3">
        <NumField label="Roll price ($)" value={rollPrice} onChange={setRollPrice} placeholder="e.g. 180" />
        <NumField label="Roll length (ft)" value={rollLen} onChange={setRollLen} min="1" />
      </div>

      <StatGrid>
        <Stat variant="hero" wide big label="Film needed" value={film.toFixed(1) + " sq ft"}
          sub={`${area.toFixed(1)} sq ft + ${Math.round(wasteN * 100)}% waste`} />
        <Stat label="Window area" value={area.toFixed(1) + " sq ft"} sub="before waste" />
        <Stat label="Off the roll" value={linearFt.toFixed(1) + " ft"} sub={`of the ${rollW}\u2033 roll`} />
        {isFinite(perLinFt) && (<>
          <Stat variant="cost" label="Material cost" value={"$" + (linearFt * perLinFt).toFixed(2)} sub={`$${perLinFt.toFixed(2)} / linear ft`} />
          <Stat label="Jobs per roll" value={linearFt > 0 ? Math.floor(lenN / linearFt) : "\u2014"} sub="like this one" />
        </>)}
      </StatGrid>

      <details className="border-2 border-ink bg-paper">
        <summary className="flex min-h-11 cursor-pointer items-center px-3 text-xs font-bold uppercase tracking-widest">
          My garage ({Object.keys(garage).length} saved)
        </summary>
        <div className="flex flex-col gap-1.5 p-3 pt-0">
          {Object.entries(garage).sort().map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-2 border-2 border-ink bg-white px-2.5 py-1 text-sm">
              <span>{v.label}</span>
              <span className="flex gap-1.5">
                <button type="button" className="min-h-9 border-2 border-ink bg-white px-2 text-xs font-bold"
                  onClick={() => { const [y] = k.split("|"); setYear(y!); setMake(v.makeDisplay); setModel(v.modelDisplay); }}>load</button>
                <button type="button" className="min-h-9 border-2 border-ink bg-white px-2 text-xs font-bold"
                  onClick={() => {
                    if (!confirm(`Delete ${v.label} from your garage?`)) return;
                    const next = { ...garage }; delete next[k];
                    setGarage(next); saveJSON(STORE_KEY, next);
                  }}>&times;</button>
              </span>
            </div>
          ))}
          <div className="flex gap-3 pt-1">
            <ActionButton small onClick={() => {
              const blob = new Blob([JSON.stringify(garage, null, 2)], { type: "application/json" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob); a.download = "tint-garage.json"; a.click();
              URL.revokeObjectURL(a.href);
            }}>Export JSON</ActionButton>
            <ActionButton small onClick={() => fileRef.current?.click()}>Import JSON</ActionButton>
            <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => {
                try {
                  const incoming = JSON.parse(String(reader.result)) as Garage;
                  const next = { ...garage, ...incoming };
                  setGarage(next); saveJSON(STORE_KEY, next);
                } catch { alert("That file is not valid garage JSON."); }
              };
              reader.readAsText(file);
              e.target.value = "";
            }} />
          </div>
        </div>
      </details>

      <WarnBox>NC check: front sides &amp; windshield have legal tint limits (AS-1 line / VLT rules with exemptions). Confirm current NC rules before quoting front glass.</WarnBox>
      <Note>Estimates are generic body-style placeholders. Measure real glass on every job, hit &ldquo;save to my garage,&rdquo; and that exact vehicle is dialed in forever. Export JSON periodically as backup &mdash; measurements are hard-won.</Note>
    </Panel>
  );
}
