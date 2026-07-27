import type { ReactNode } from "react";

export function ActionButton({ children, onClick, small = false, variant = "default" }: {
  children: ReactNode; onClick: () => void; small?: boolean; variant?: "default" | "save";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`font-bold uppercase tracking-wider [touch-action:manipulation] border-ink cursor-pointer active:translate-x-1 active:translate-y-1 active:shadow-none ${variant === "save" ? "bg-greensoft" : "bg-white"} ${small ? "min-h-11 border-2 px-3 py-1 text-[0.7rem] shadow-[3px_3px_0_var(--color-ink)]" : "min-h-12 border-3 px-4 py-2 text-sm shadow-[4px_4px_0_var(--color-ink)]"}`}
    >
      {children}
    </button>
  );
}
