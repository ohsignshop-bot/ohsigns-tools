import type { ReactNode } from "react";

type Variant = "default" | "hero" | "cost" | "good" | "ok" | "bad";
const BG: Record<Variant, string> = {
  default: "bg-paper",
  hero: "bg-yellowb",
  cost: "bg-greensoft",
  good: "bg-greensoft",
  ok: "bg-yellowb",
  bad: "bg-magentab/40",
};

export function Stat({ label, value, sub, variant = "default", wide = false, big = false }: {
  label: string; value: ReactNode; sub?: ReactNode; variant?: Variant; wide?: boolean; big?: boolean;
}) {
  return (
    <div className={`border-2 border-ink px-3 py-2 ${BG[variant]} ${wide ? "col-span-full" : ""}`}>
      <div className="text-[0.65rem] uppercase tracking-widest">{label}</div>
      <div className={`font-bold ${big ? "text-2xl" : "text-xl"}`}>{value}</div>
      {sub && <div className="text-[0.65rem]">{sub}</div>}
    </div>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2">{children}</div>;
}
