import type { Control, Params } from "../../../lib/effects/types";
import { SectionLabel } from "../../ui/Panel";

// Draws an effect's controls from its `controls` list, so a new effect needs no UI code.

export function EffectControls({ controls, params, onChange, idPrefix }: {
  controls: Control[];
  params: Params;
  onChange: (key: string, value: Params[string]) => void;
  idPrefix: string;
}) {
  let first = true;
  return (
    <div className="flex flex-col gap-3">
      {controls.map((c, i) => {
        if (c.kind === "section") {
          const el = <SectionLabel key={i} first={first}>{c.label}</SectionLabel>;
          first = false;
          return el;
        }
        if (c.showIf && params[c.showIf] !== true) return null;
        const id = `${idPrefix}-${c.key}`;
        if (c.kind === "slider") {
          const v = Number(params[c.key]);
          return (
            <div key={c.key} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor={id} className="text-[0.7rem] uppercase tracking-widest">{c.label}</label>
                <input
                  type="number" aria-label={`${c.label} value`} value={v} step={c.step} min={c.min} max={c.max}
                  onChange={(e) => { const n = parseFloat(e.target.value); if (!Number.isNaN(n)) onChange(c.key, n); }}
                  className="w-20 border-2 border-ink bg-white px-1.5 py-0.5 text-right text-xs"
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  id={id} type="range" min={c.min} max={c.max} step={c.step} value={v}
                  onChange={(e) => onChange(c.key, parseFloat(e.target.value))}
                  className="min-h-8 w-full accent-ink"
                />
                {c.unit && <span className="w-5 text-[0.7rem]">{c.unit}</span>}
              </div>
            </div>
          );
        }
        if (c.kind === "toggle") {
          return (
            <label key={c.key} htmlFor={id} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border-2 border-ink bg-white px-3">
              <span className="text-[0.75rem] uppercase tracking-widest">{c.label}</span>
              <input id={id} type="checkbox" checked={params[c.key] === true} onChange={(e) => onChange(c.key, e.target.checked)} className="h-5 w-5 accent-ink" />
            </label>
          );
        }
        if (c.kind === "color") {
          const v = String(params[c.key]);
          return (
            <div key={c.key} className="flex items-center justify-between gap-3">
              <label htmlFor={id} className="text-[0.7rem] uppercase tracking-widest">{c.label}</label>
              <div className="flex items-center gap-2">
                <input id={id} type="color" value={v} onChange={(e) => onChange(c.key, e.target.value)} className="h-9 w-12 cursor-pointer border-2 border-ink bg-white p-0.5" />
                <input
                  key={v} type="text" aria-label={`${c.label} hex`} defaultValue={v} spellCheck={false}
                  onChange={(e) => { if (/^#[0-9a-f]{6}$/i.test(e.target.value)) onChange(c.key, e.target.value.toLowerCase()); }}
                  className="w-24 border-2 border-ink bg-white px-1.5 py-1 text-xs uppercase"
                />
              </div>
            </div>
          );
        }
        return (
          <div key={c.key} className="flex flex-col gap-1">
            <label htmlFor={id} className="text-[0.7rem] uppercase tracking-widest">{c.label}</label>
            <select id={id} value={String(params[c.key])} onChange={(e) => onChange(c.key, e.target.value)}
              className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base">
              {c.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
        );
      })}
    </div>
  );
}
