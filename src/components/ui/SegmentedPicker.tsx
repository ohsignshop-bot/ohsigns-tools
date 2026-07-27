export function SegmentedPicker<T extends string>({ options, value, onChange, ariaLabel }: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className="flex border-2 border-ink">
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`min-h-11 flex-1 whitespace-nowrap px-2 text-sm font-bold [touch-action:manipulation] cursor-pointer ${i > 0 ? "border-l-2 border-ink" : ""} ${value === o.value ? "bg-ink text-white" : "bg-white text-ink"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
