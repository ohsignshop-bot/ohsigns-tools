import { useMemo } from "react";
import { bbox, contoursToD } from "../../../lib/handfont/geometry";
import { advanceOf, placedContours, spaceWidth } from "../../../lib/handfont/metrics";
import { DERIVED } from "../../../lib/handfont/charset";
import { pairKey, type FontProject, type GlyphData } from "../../../lib/handfont/project";

/** One glyph drawn in a square, scaled to fit the em box. */
export function GlyphThumb({ glyph, size = 48 }: { glyph?: GlyphData; size?: number }) {
  const d = useMemo(() => (glyph ? contoursToD(glyph.contours) : ""), [glyph]);
  const b = glyph ? bbox(glyph.contours) : null;
  const cx = b ? (b.xMin + b.xMax) / 2 : 0;
  return (
    <svg width={size} height={size} viewBox={`${cx - 560} -1000 1120 1300`} aria-hidden="true">
      {d && <path d={d} fill="currentColor" />}
    </svg>
  );
}

export interface LaidGlyph { ch: string; d: string; x: number; adv: number; kern: number }

/** Lay out a line of text with the project's spacing and kerning. */
export function layoutText(p: FontProject, text: string): { glyphs: LaidGlyph[]; width: number } {
  const out: LaidGlyph[] = [];
  let x = 0;
  let prev: string | null = null;
  for (const raw of text) {
    const ch = p.glyphs[raw]?.contours.length ? raw : DERIVED[raw] && p.glyphs[DERIVED[raw]]?.contours.length ? DERIVED[raw] : raw;
    const g = p.glyphs[ch];
    const kern = prev ? p.kerning[pairKey(prev, ch)] ?? 0 : 0;
    x += kern;
    if (raw === " " || !g || !g.contours.length) {
      const adv = raw === " " ? spaceWidth(p) : 400;
      out.push({ ch: raw, d: "", x, adv, kern });
      x += adv;
      prev = null;
      continue;
    }
    const placed = placedContours(g.contours, g.lsb).contours;
    const adv = advanceOf(p, ch);
    out.push({ ch, d: contoursToD(placed, true, x), x, adv, kern });
    x += adv;
    prev = ch;
  }
  return { glyphs: out, width: x };
}

/** A line of text set in the font being made. */
export function TextPreview({ project, text, height = 64, highlight, onPick }: {
  project: FontProject; text: string; height?: number; highlight?: number | null; onPick?: (i: number) => void;
}) {
  const { glyphs, width } = useMemo(() => layoutText(project, text), [project, text]);
  const w = Math.max(width, 200);
  return (
    <svg viewBox={`-20 -1000 ${w + 40} 1300`} style={{ height, width: "100%" }} preserveAspectRatio="xMinYMid meet" role="img" aria-label={text}>
      {glyphs.map((g, i) => (
        <g key={i} onClick={onPick ? () => onPick(i) : undefined} style={onPick ? { cursor: "pointer" } : undefined}>
          {onPick && <rect x={g.x} y={-1000} width={Math.max(g.adv, 1)} height={1300} fill={highlight === i ? "rgba(0,174,239,0.18)" : "transparent"} />}
          {g.d ? <path d={g.d} fill="currentColor" /> : null}
        </g>
      ))}
    </svg>
  );
}

export function download(name: string, data: BlobPart, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function StepNote({ children }: { children: React.ReactNode }) {
  return <p className="text-xs leading-relaxed">{children}</p>;
}
