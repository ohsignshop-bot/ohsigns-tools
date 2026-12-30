import { useState } from "react";
import { shown, type Control, type Params } from "../../../lib/effects/types";

// Draws an effect's controls from its `controls` list, so a new effect needs no UI code.
// Each `section` becomes a group that opens and closes, so the list stays short.

type Item = Exclude<Control, { kind: "section" }>;
type Group = { label: string; items: Item[] };

function groupControls(controls: Control[]): Group[] {
  const groups: Group[] = [];
  for (const c of controls) {
    if (c.kind === "section") groups.push({ label: c.label, items: [] });
    else {
      if (groups.length === 0) groups.push({ label: "Settings", items: [] });
      groups[groups.length - 1].items.push(c);
    }
  }
  return groups.filter((g) => g.items.length > 0);
}

export function EffectControls({ controls, params, onChange, idPrefix }: {
  controls: Control[];
  params: Params;
  onChange: (key: string, value: Params[string]) => void;
  idPrefix: string;
}) {
  const groups = groupControls(controls);
  // The first group starts open. Key this component by effect so each effect starts fresh.
  const [open, setOpen] = useState<Set<string>>(() => new Set(groups[0] ? [groups[0].label] : []));
  const toggle = (label: string, isOpen: boolean) => setOpen((o) => {
    const n = new Set(o);
    if (isOpen) n.add(label); else n.delete(label);
    return n;
  });

  return (
    <div className="flex flex-col">
      {groups.map((g) => {
        const items = g.items.filter((c) => shown(c.showIf, params));
        const isOpen = open.has(g.label);
        return (
          <details key={g.label} open={isOpen} onToggle={(e) => { const now = e.currentTarget.open; if (now !== isOpen) toggle(g.label, now); }}
            className="group border-t-2 border-dashed border-ink">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 text-[0.75rem] font-bold uppercase tracking-widest [&::-webkit-details-marker]:hidden">
              <span aria-hidden="true" className="inline-block w-3 transition-transform group-open:rotate-90">›</span>
              <span className="flex-1">{g.label}</span>
              <span className="text-[0.7rem] font-normal normal-case tracking-normal">{items.length} setting{items.length === 1 ? "" : "s"}</span>
            </summary>
            <div className="flex flex-col gap-3 pb-4">
              {items.map((c) => renderControl(c, params, onChange, `${idPrefix}-${c.key}`))}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function renderControl(c: Item, params: Params, onChange: (key: string, value: Params[string]) => void, id: string) {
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
}
