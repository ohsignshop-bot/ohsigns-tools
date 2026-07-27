import type { ReactNode } from "react";

export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`flex w-full flex-col gap-4 border-3 border-ink bg-white p-5 shadow-[6px_6px_0_var(--color-ink)] ${className}`}>
      {children}
    </div>
  );
}

export function SectionLabel({ children, first = false }: { children: ReactNode; first?: boolean }) {
  return (
    <div className={`text-[0.7rem] uppercase tracking-widest ${first ? "" : "border-t-2 border-dashed border-ink pt-3"}`}>
      {children}
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <div className="px-0.5 text-[0.7rem]">{children}</div>;
}

export function WarnBox({ children }: { children: ReactNode }) {
  return <div className="border-2 border-magentab bg-magentab/15 px-3 py-2 text-xs">{children}</div>;
}
