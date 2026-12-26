// Builds OTF, TTF and WOFF2 files from a project, with kerning written as both GPOS and kern tables.
import * as opentype from "opentype.js";
import { createFont, woff2 } from "fonteditor-core";
import { isLine, orientContours, segments, type Contour } from "./geometry";
import { advanceOf, familyName, outputChars, placedContours, spaceWidth, verticalMetrics } from "./metrics";
import { splitPair, type FontProject } from "./project";

export interface BuiltFonts { otf: ArrayBuffer; ttf: ArrayBuffer; woff2: ArrayBuffer | null; glyphCount: number; kernPairs: number }

function toPath(cs: Contour[]): any {
  const path = new opentype.Path();
  for (const c of orientContours(cs)) {
    if (c.length < 2) continue;
    path.moveTo(Math.round(c[0].x), Math.round(c[0].y));
    for (const s of segments(c)) {
      if (isLine(s)) path.lineTo(Math.round(s[3].x), Math.round(s[3].y));
      else path.curveTo(Math.round(s[1].x), Math.round(s[1].y), Math.round(s[2].x), Math.round(s[2].y), Math.round(s[3].x), Math.round(s[3].y));
    }
    path.close();
  }
  return path;
}

function glyphName(ch: string): string {
  const cp = ch.codePointAt(0)!;
  if (/[A-Za-z0-9]/.test(ch)) return ch === "." ? "period" : ch;
  return "uni" + cp.toString(16).toUpperCase().padStart(4, "0");
}

function buildOtf(p: FontProject): ArrayBuffer {
  const fam = familyName(p);
  const { ascender, descender } = verticalMetrics(p);
  const glyphs: any[] = [
    new opentype.Glyph({ name: ".notdef", unicode: 0, advanceWidth: 500, path: notdefPath(ascender) }),
    new opentype.Glyph({ name: "space", unicode: 32, advanceWidth: spaceWidth(p), path: new opentype.Path() }),
  ];
  for (const [ch, src] of outputChars(p)) {
    const g = p.glyphs[src];
    const placed = placedContours(g.contours, g.lsb);
    glyphs.push(new opentype.Glyph({
      name: glyphName(ch), unicode: ch.codePointAt(0)!, advanceWidth: advanceOf(p, src), path: toPath(placed.contours),
    }));
  }
  // NBSP shares the space width.
  glyphs.push(new opentype.Glyph({ name: "uni00A0", unicode: 0xa0, advanceWidth: spaceWidth(p), path: new opentype.Path() }));
  const font = new opentype.Font({
    familyName: fam, styleName: "Regular", unitsPerEm: 1000, ascender, descender, glyphs,
    designer: "Made with Oh! Tools", manufacturer: "Oh! Tools", version: "1.000",
  } as any);
  return font.toArrayBuffer() as ArrayBuffer;
}

function notdefPath(asc: number): any {
  const p = new opentype.Path();
  p.moveTo(50, 0); p.lineTo(450, 0); p.lineTo(450, asc * 0.9); p.lineTo(50, asc * 0.9); p.close();
  p.moveTo(100, 50); p.lineTo(100, asc * 0.9 - 50); p.lineTo(400, asc * 0.9 - 50); p.lineTo(400, 50); p.close();
  return p;
}

// ---------- sfnt helpers ----------

interface Table { tag: string; data: Uint8Array }

function readTables(buf: ArrayBuffer): { flavor: number; tables: Table[] } {
  const dv = new DataView(buf);
  const flavor = dv.getUint32(0);
  const num = dv.getUint16(4);
  const tables: Table[] = [];
  for (let i = 0; i < num; i++) {
    const o = 12 + i * 16;
    const tag = String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
    const off = dv.getUint32(o + 8), len = dv.getUint32(o + 12);
    tables.push({ tag, data: new Uint8Array(buf.slice(off, off + len)) });
  }
  return { flavor, tables };
}

function checksum(d: Uint8Array): number {
  let sum = 0;
  const n = Math.ceil(d.length / 4) * 4;
  for (let i = 0; i < n; i += 4) {
    const v = ((d[i] ?? 0) << 24) | ((d[i + 1] ?? 0) << 16) | ((d[i + 2] ?? 0) << 8) | (d[i + 3] ?? 0);
    sum = (sum + (v >>> 0)) >>> 0;
  }
  return sum;
}

function writeTables(flavor: number, tables: Table[]): ArrayBuffer {
  tables = tables.slice().sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const num = tables.length;
  const es = Math.floor(Math.log2(num));
  const sr = 2 ** es * 16;
  let size = 12 + num * 16;
  for (const t of tables) size += Math.ceil(t.data.length / 4) * 4;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, flavor); dv.setUint16(4, num); dv.setUint16(6, sr); dv.setUint16(8, es); dv.setUint16(10, num * 16 - sr);
  let off = 12 + num * 16;
  let headOff = -1;
  tables.forEach((t, i) => {
    const data = t.data;
    if (t.tag === "head") { new DataView(data.buffer, data.byteOffset).setUint32(8, 0); headOff = off; }
    const r = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[r + k] = t.tag.charCodeAt(k);
    dv.setUint32(r + 4, checksum(data)); dv.setUint32(r + 8, off); dv.setUint32(r + 12, data.length);
    out.set(data, off);
    off += Math.ceil(data.length / 4) * 4;
  });
  if (headOff >= 0) dv.setUint32(headOff + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out.buffer;
}

class Bytes {
  a: number[] = [];
  u16(v: number) { this.a.push((v >> 8) & 255, v & 255); }
  i16(v: number) { this.u16(v < 0 ? v + 65536 : v); }
  u32(v: number) { this.u16((v >>> 16) & 65535); this.u16(v & 65535); }
  tag(s: string) { for (let i = 0; i < 4; i++) this.a.push(s.charCodeAt(i)); }
  get length() { return this.a.length; }
  set16(at: number, v: number) { this.a[at] = (v >> 8) & 255; this.a[at + 1] = v & 255; }
  bytes() { return new Uint8Array(this.a); }
}

type GidPair = { l: number; r: number; v: number };

function kernTable(pairs: GidPair[]): Uint8Array {
  const sorted = pairs.slice().sort((a, b) => a.l - b.l || a.r - b.r).slice(0, 10920);
  const n = sorted.length;
  const es = n ? Math.floor(Math.log2(n)) : 0;
  const sr = n ? 2 ** es * 6 : 0;
  const b = new Bytes();
  b.u16(0); b.u16(1);
  b.u16(0); b.u16(14 + n * 6); b.u16(1); // version, length, coverage: horizontal
  b.u16(n); b.u16(sr); b.u16(es); b.u16(n * 6 - sr);
  for (const p of sorted) { b.u16(p.l); b.u16(p.r); b.i16(p.v); }
  return b.bytes();
}

function gposTable(pairs: GidPair[]): Uint8Array {
  const byFirst = new Map<number, GidPair[]>();
  for (const p of pairs) { if (!byFirst.has(p.l)) byFirst.set(p.l, []); byFirst.get(p.l)!.push(p); }
  const firsts = [...byFirst.keys()].sort((a, b) => a - b);

  // PairPos format 1 subtable
  const sub = new Bytes();
  sub.u16(1); // format
  const covAt = sub.length; sub.u16(0);
  sub.u16(0x0004); sub.u16(0); // valueFormat1 = XAdvance, valueFormat2 = none
  sub.u16(firsts.length);
  const setOffAt = sub.length;
  firsts.forEach(() => sub.u16(0));
  firsts.forEach((f, i) => {
    sub.set16(setOffAt + i * 2, sub.length);
    const recs = byFirst.get(f)!.sort((a, b) => a.r - b.r);
    sub.u16(recs.length);
    for (const r of recs) { sub.u16(r.r); sub.i16(r.v); }
  });
  sub.set16(covAt, sub.length);
  sub.u16(1); sub.u16(firsts.length); for (const f of firsts) sub.u16(f);
  const subBytes = sub.a;

  // Lookup list (1 lookup, type 2, 1 subtable)
  const lookup = new Bytes();
  lookup.u16(2); lookup.u16(0); lookup.u16(1); lookup.u16(8); // type, flag, count, offset to subtable
  const lookupBytes = lookup.a.concat(subBytes);
  const lookupList = new Bytes(); lookupList.u16(1); lookupList.u16(4);
  const lookupListBytes = lookupList.a.concat(lookupBytes);

  // Feature list: one 'kern' feature using lookup 0
  const featList = new Bytes();
  featList.u16(1); featList.tag("kern"); featList.u16(8);
  featList.u16(0); featList.u16(1); featList.u16(0); // feature table: params, count, lookup index

  // Script list: DFLT and latn, default LangSys with feature 0
  const scripts = new Bytes();
  scripts.u16(2);
  scripts.tag("DFLT"); scripts.u16(2 + 2 * 6);
  scripts.tag("latn"); scripts.u16(2 + 2 * 6 + 12);
  for (let i = 0; i < 2; i++) {
    scripts.u16(4); scripts.u16(0); // script table: default LangSys offset, LangSys count
    scripts.u16(0); scripts.u16(0xffff); scripts.u16(1); scripts.u16(0); // LangSys
  }

  const head = new Bytes();
  head.u32(0x00010000);
  const sOff = 10, fOff = sOff + scripts.length, lOff = fOff + featList.length;
  head.u16(sOff); head.u16(fOff); head.u16(lOff);
  return new Uint8Array(head.a.concat(scripts.a, featList.a, lookupListBytes));
}

function cmapLookup(buf: ArrayBuffer): (ch: string) => number {
  const f = opentype.parse(buf);
  return (ch: string) => f.charToGlyphIndex(ch);
}

function withKerning(buf: ArrayBuffer, p: FontProject): { buf: ArrayBuffer; count: number } {
  const gid = cmapLookup(buf);
  const derivedFrom: Record<string, string[]> = {};
  for (const [ch, src] of outputChars(p)) (derivedFrom[src] ??= []).push(ch);
  const pairs: GidPair[] = [];
  for (const [k, v] of Object.entries(p.kerning)) {
    if (!v) continue;
    const [a, b] = splitPair(k);
    for (const ca of derivedFrom[a] ?? []) for (const cb of derivedFrom[b] ?? []) {
      const l = gid(ca), r = gid(cb);
      if (l > 0 && r > 0) pairs.push({ l, r, v: Math.round(v) });
    }
  }
  if (!pairs.length) return { buf, count: 0 };
  const { flavor, tables } = readTables(buf);
  const rest = tables.filter((t) => t.tag !== "kern" && t.tag !== "GPOS");
  rest.push({ tag: "kern", data: kernTable(pairs) }, { tag: "GPOS", data: gposTable(pairs) });
  return { buf: writeTables(flavor, rest), count: pairs.length };
}

let woff2Ready: Promise<unknown> | null = null;

export async function buildFonts(p: FontProject, wasmUrl?: string): Promise<BuiltFonts> {
  const otfPlain = buildOtf(p);
  const otf = withKerning(otfPlain, p);
  const ttfFont = createFont(otfPlain, { type: "otf" } as any);
  const ttfPlain = ttfFont.write({ type: "ttf", toBuffer: false } as any) as ArrayBuffer;
  const ttf = withKerning(ttfPlain, p);
  let w2: ArrayBuffer | null = null;
  try {
    woff2Ready ??= woff2.init(wasmUrl as any);
    await woff2Ready;
    const enc = woff2.encode(ttf.buf) as Uint8Array;
    w2 = enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength) as ArrayBuffer;
  } catch {
    w2 = null;
  }
  return { otf: otf.buf, ttf: ttf.buf, woff2: w2, glyphCount: outputChars(p).length, kernPairs: otf.count };
}
