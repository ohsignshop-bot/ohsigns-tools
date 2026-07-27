type Props = {
  label: string;
  value: string;
  onChange: (v: string) => void;
  readOnly?: boolean;
  derived?: boolean;
  placeholder?: string;
  step?: string;
  min?: string;
  max?: string;
  className?: string;
};

export function NumField({ label, value, onChange, readOnly, derived, placeholder, step = "any", min = "0", max, className = "" }: Props) {
  return (
    <div className={`flex flex-1 flex-col gap-1 ${className}`}>
      <label className="text-[0.7rem] uppercase tracking-widest">{label}</label>
      <input
        type="number"
        inputMode="decimal"
        value={value}
        step={step}
        min={min}
        max={max}
        readOnly={readOnly}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`min-h-11 w-full border-2 border-ink px-2.5 py-2 text-base focus:outline-3 focus:outline-dashed focus:outline-offset-2 focus:outline-ink ${derived ? "bg-yellowb font-bold" : "bg-white"}`}
      />
    </div>
  );
}

export function TextField({ label, value, onChange, placeholder, list, className = "" }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; list?: string; className?: string;
}) {
  return (
    <div className={`flex flex-1 flex-col gap-1 ${className}`}>
      <label className="text-[0.7rem] uppercase tracking-widest">{label}</label>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        list={list}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base focus:outline-3 focus:outline-dashed focus:outline-offset-2 focus:outline-ink"
      />
    </div>
  );
}

export function SelectField({ label, value, onChange, options, className = "" }: {
  label: string; value: string; onChange: (v: string) => void;
  options: { value: string; label: string }[]; className?: string;
}) {
  return (
    <div className={`flex flex-1 flex-col gap-1 ${className}`}>
      <label className="text-[0.7rem] uppercase tracking-widest">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-11 w-full border-2 border-ink bg-white px-2.5 py-2 text-base focus:outline-3 focus:outline-dashed focus:outline-offset-2 focus:outline-ink"
      >
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}
