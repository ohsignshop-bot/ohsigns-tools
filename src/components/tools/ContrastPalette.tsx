/**
 * ContrastPaletteTool — 1/2/3-color contrast palette generator
 *
 * Drop-in for OH!BMS (React 19 + TypeScript + Tailwind).
 * No external deps. Self-contained state, no persistence.
 *
 * Behavior:
 * - 1 color: random, never repeats within the session
 * - 2 colors: pair clears >= 4.5:1 WCAG contrast (AA text)
 * - 3 colors: every pair clears >= 3:1 (AA large text / UI)
 * - Lock any color (padlock) to regenerate only the others around it
 * - Type a hex to set a slot manually (auto-locks; accepts #RRGGBB, RRGGBB, #RGB)
 * - Locks survive switching between modes (compacted when shrinking)
 *
 * Integration notes for the agent:
 * - Tailwind utilities only; swap border/shadow styling for the BMS ui/
 *   component library tokens where appropriate.
 * - Renders as a full-height panel; mount inside a route or modal.
 */

import { useCallback, useMemo, useState } from "react";
import { randomHex, contrastRatio, parseHex } from "../../lib/color";

type Mode = 1 | 2 | 3;

const THRESHOLDS: Record<Mode, number> = { 1: 0, 2: 4.5, 3: 3 };
const INITIAL = "#F2F0EB";

/* ---------- component ---------- */

type Slot = { color: string | null; locked: boolean };

export default function ContrastPalette() {
  const [mode, setMode] = useState<Mode>(1);
  const [slots, setSlots] = useState<Slot[]>([
    { color: INITIAL, locked: false },
    { color: null, locked: false },
    { color: null, locked: false },
  ]);
  const [used] = useState<Set<string>>(() => new Set([INITIAL]));
  const [message, setMessage] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<number, string>>({});

  const freshColor = useCallback(
    (exclude: string[]): string => {
      let c: string;
      do {
        c = randomHex();
      } while (used.has(c) || exclude.includes(c));
      return c;
    },
    [used],
  );

  const generatePalette = useCallback(
    (m: Mode, current: Slot[]): { palette: (string | null)[]; score: number } => {
      const threshold = THRESHOLDS[m];
      const lockedBase = (): (string | null)[] => {
        const p: (string | null)[] = new Array(m).fill(null);
        for (let i = 0; i < m; i++) {
          if (current[i].locked && current[i].color) p[i] = current[i].color;
        }
        return p;
      };
      const lockedFlags = current.slice(0, m).map((s) => !!(s.locked && s.color));

      // Min pairwise contrast, ignoring locked-locked pairs (user's choice)
      const scoreOf = (p: (string | null)[]): number => {
        let worst = Infinity;
        for (let i = 0; i < m; i++) {
          for (let j = i + 1; j < m; j++) {
            if (lockedFlags[i] && lockedFlags[j]) continue;
            if (p[i] && p[j]) worst = Math.min(worst, contrastRatio(p[i]!, p[j]!));
          }
        }
        return worst;
      };

      // Stage 1: fast greedy search for a palette that clears the threshold
      for (let attempt = 0; attempt < 300; attempt++) {
        const palette = lockedBase();
        let ok = true;
        for (let i = 0; i < m && ok; i++) {
          if (palette[i]) continue;
          let budget = 2000;
          let found = false;
          while (budget-- > 0) {
            const present = palette.filter(Boolean) as string[];
            const cand = freshColor(present);
            if (present.every((c) => contrastRatio(c, cand) >= threshold)) {
              palette[i] = cand;
              found = true;
              break;
            }
          }
          if (!found) ok = false;
        }
        if (ok) return { palette, score: scoreOf(palette) };
      }

      // Stage 2: threshold is unreachable (e.g. a locked mid-luminance color
      // makes pairwise 3:1 mathematically impossible). Best-effort: fill each
      // slot with the candidate that maximizes its minimum contrast.
      const palette = lockedBase();
      for (let i = 0; i < m; i++) {
        if (palette[i]) continue;
        let bestCand: string | null = null;
        let bestScore = -1;
        for (let k = 0; k < 600; k++) {
          const present = palette.filter(Boolean) as string[];
          const cand = freshColor(present);
          const s = present.length
            ? Math.min(...present.map((c) => contrastRatio(c, cand)))
            : Infinity;
          if (s > bestScore) {
            bestScore = s;
            bestCand = cand;
          }
        }
        palette[i] = bestCand;
      }
      return { palette, score: scoreOf(palette) };
    },
    [freshColor],
  );

  const generate = useCallback(
    (m: Mode = mode, current: Slot[] = slots) => {
      const visible = current.slice(0, m);
      if (visible.every((s) => s.color && s.locked)) {
        setMessage("all slots locked — unlock one to generate");
        return;
      }
      const { palette, score } = generatePalette(m, current);
      palette.forEach((c) => c && used.add(c));
      setSlots((prev) =>
        prev.map((s, i) => (i < m ? { ...s, color: palette[i] } : s)),
      );
      const threshold = THRESHOLDS[m];
      if (Number.isFinite(score) && score < threshold) {
        setMessage(
          `locked color limits contrast — best possible ${score.toFixed(2)}:1 (target ${threshold}:1)`,
        );
      } else {
        setMessage(null);
      }
      setDrafts({});
    },
    [mode, slots, generatePalette, used],
  );

  const handleModeSwitch = (newMode: Mode) => {
    let next = slots;
    if (newMode < mode) {
      // compact locked colors into visible slots so they survive
      const kept = slots.filter((s) => s.locked && s.color).map((s) => s.color!);
      next = slots.map((_, i) => ({
        color: i < kept.length && i < newMode ? kept[i] : slots[i].color,
        locked: i < kept.length && i < newMode,
      }));
    }
    setMode(newMode);
    setSlots(next);
    generate(newMode, next);
  };

  const toggleLock = (i: number) =>
    setSlots((prev) =>
      prev.map((s, j) => (j === i ? { ...s, locked: !s.locked } : s)),
    );

  const commitHex = (i: number) => {
    const raw = drafts[i];
    if (raw === undefined) return;
    const parsed = parseHex(raw);
    if (!parsed) {
      setMessage("invalid hex — use #RRGGBB");
      return;
    }
    used.add(parsed);
    setSlots((prev) =>
      prev.map((s, j) => (j === i ? { color: parsed, locked: true } : s)),
    );
    setDrafts((d) => {
      const nd = { ...d };
      delete nd[i];
      return nd;
    });
    setMessage(null);
  };

  const visibleColors = slots
    .slice(0, mode)
    .map((s) => s.color)
    .filter(Boolean) as string[];

  const minContrast = useMemo(() => {
    if (visibleColors.length < 2) return null;
    let worst = Infinity;
    for (let i = 0; i < visibleColors.length; i++) {
      for (let j = i + 1; j < visibleColors.length; j++) {
        worst = Math.min(worst, contrastRatio(visibleColors[i], visibleColors[j]));
      }
    }
    return worst;
  }, [visibleColors]);

  const background = useMemo(() => {
    const c = (i: number) => visibleColors[i] ?? visibleColors[0] ?? INITIAL;
    if (mode === 1) return c(0);
    if (mode === 2)
      return `linear-gradient(105deg, ${c(0)} 0%, ${c(0)} 50%, ${c(1)} 50%, ${c(1)} 100%)`;
    return `linear-gradient(105deg, ${c(0)} 0%, ${c(0)} 33.3%, ${c(1)} 33.3%, ${c(1)} 66.6%, ${c(2)} 66.6%, ${c(2)} 100%)`;
  }, [mode, visibleColors]);

  return (
    <div
      className="flex w-full max-w-2xl flex-col items-center justify-center gap-4 p-4 font-mono transition-[background] duration-500 motion-reduce:transition-none"
      style={{ background }}
    >
      {/* mode picker */}
      <div
        role="group"
        aria-label="Number of colors"
        className="flex w-full max-w-90 border-3 border-ink bg-white shadow-[6px_6px_0_var(--color-ink)] sm:w-auto"
      >
        {([1, 2, 3] as Mode[]).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => handleModeSwitch(m)}
            className={`min-h-11 flex-1 whitespace-nowrap px-3 py-2 text-sm font-bold sm:flex-none sm:px-5 ${
              mode === m ? "bg-ink text-white" : "bg-white text-ink"
            } ${m > 1 ? "border-l-3 border-ink" : ""}`}
          >
            {m} color{m > 1 ? "s" : ""}
          </button>
        ))}
      </div>

      {/* generate */}
      <button
        type="button"
        onClick={() => generate()}
        className="min-h-13 w-full max-w-90 border-3 border-ink bg-white px-8 py-3 text-lg font-bold uppercase tracking-widest text-ink shadow-[6px_6px_0_var(--color-ink)] transition-transform duration-100 [touch-action:manipulation] hover:translate-x-0.5 hover:translate-y-0.5 hover:shadow-[4px_4px_0_var(--color-ink)] active:translate-x-1.5 active:translate-y-1.5 active:shadow-none motion-reduce:transition-none sm:w-auto"
      >
        New Color{mode > 1 ? "s" : ""}
      </button>

      {/* swatches */}
      <div className="flex w-full max-w-90 flex-col gap-3 sm:max-w-2xl sm:flex-row sm:flex-wrap sm:justify-center">
        {slots.slice(0, mode).map((slot, i) => {
          if (!slot.color) return null;
          const draft = drafts[i] ?? slot.color;
          const invalid = draft.length > 0 && !parseHex(draft);
          return (
            <div
              key={i}
              className={`flex items-center justify-between gap-3 border-2 border-ink py-1 pl-3 pr-1 sm:justify-start ${
                slot.locked ? "bg-ink text-white" : "bg-white/90 text-ink"
              }`}
            >
              <span
                className={`inline-block h-4 w-4 shrink-0 border-2 ${slot.locked ? "border-white" : "border-ink"}`}
                style={{ backgroundColor: slot.color }}
              />
              <input
                aria-label={`Hex code for color ${i + 1}`}
                value={draft}
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="characters"
                onChange={(e) => setDrafts((d) => ({ ...d, [i]: e.target.value }))}
                onBlur={() => commitHex(i)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    commitHex(i);
                    e.currentTarget.blur();
                  }
                  if (e.key === "Escape") {
                    setDrafts((d) => {
                      const nd = { ...d };
                      delete nd[i];
                      return nd;
                    });
                    e.currentTarget.blur();
                  }
                }}
                className={`w-22 border-b-2 border-dashed bg-transparent text-base uppercase focus:border-solid focus:outline-none ${
                  invalid ? "border-red-600 text-red-600" : "border-current"
                }`}
              />
              <button
                type="button"
                aria-pressed={slot.locked}
                aria-label={`${slot.locked ? "Unlock" : "Lock"} ${slot.color}`}
                onClick={() => toggleLock(i)}
                className="flex min-h-11 min-w-11 items-center justify-center border-2 border-current [touch-action:manipulation]"
              >
                {slot.locked ? "\u{1F512}" : "\u{1F513}"}
              </button>
            </div>
          );
        })}
      </div>

      {/* meta */}
      <div className="max-w-2xl border-2 border-ink bg-white/90 px-3 py-1 text-center text-xs text-ink">
        {message ??
          `${minContrast ? `min contrast ${minContrast.toFixed(2)}:1 · ` : ""}${used.size - 1} colors used`}
      </div>
    </div>
  );
}
