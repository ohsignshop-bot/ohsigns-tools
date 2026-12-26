// Builds the printable template as a small vector PDF (Letter, 2 pages).
import {
  MARK, MARK_CENTERS, ID_XS, ID_Y, ID_SIZE, PAGE_W, PAGE_H, PAGES, LAYOUT_ID, CHARS,
  cellsForPage, GUIDE_CAP, GUIDE_X, GUIDE_BASE, LABEL_H,
} from "./charset";

const PT = 72;
const X = (inch: number) => (inch * PT).toFixed(2);
const Y = (inch: number) => ((PAGE_H - inch) * PT).toFixed(2);

const WINANSI_EXTRA: Record<string, number> = { "€": 0x80, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "–": 0x96, "—": 0x97 };

function pdfString(s: string): string {
  let out = "(";
  for (const ch of s) {
    let c = ch.codePointAt(0)!;
    if (WINANSI_EXTRA[ch]) c = WINANSI_EXTRA[ch];
    else if (c > 255) c = 63; // ?
    if (ch === "(" || ch === ")" || ch === "\\") out += "\\" + ch;
    else if (c >= 32 && c < 127) out += String.fromCharCode(c);
    else out += "\\" + c.toString(8).padStart(3, "0");
  }
  return out + ")";
}

function text(x: number, y: number, size: number, s: string, bold = false): string {
  return `BT /${bold ? "F2" : "F1"} ${size} Tf ${X(x)} ${Y(y)} Td ${pdfString(s)} Tj ET\n`;
}

function rect(x: number, y: number, w: number, h: number, op: "f" | "S"): string {
  return `${X(x)} ${Y(y + h)} ${(w * PT).toFixed(2)} ${(h * PT).toFixed(2)} re ${op}\n`;
}

function pageContent(page: number, fontName: string): string {
  let s = "";
  // Corner marks
  s += "0 0 0 rg\n";
  for (const c of MARK_CENTERS) s += rect(c.x - MARK / 2, c.y - MARK / 2, MARK, MARK, "f");
  // Page ID squares: outline all, fill this page's.
  s += "0 0 0 RG 0.8 w\n";
  ID_XS.forEach((x, i) => { s += rect(x, ID_Y, ID_SIZE, ID_SIZE, i === page - 1 ? "f" : "S"); });
  // Heading
  s += "0 0 0 rg\n";
  s += text(0.9, 0.66, 11, "HANDWRITING FONT TEMPLATE", true);
  s += text(5.05, 0.66, 9, `PAGE ${page} OF ${PAGES} · LAYOUT ${LAYOUT_ID}`);
  s += text(0.9, 1.08, 8, "Dark felt-tip pen. One character per box, inside the lines. Sit capitals on the solid baseline and reach the top dotted line;");
  s += text(0.9, 1.22, 8, `lowercase reaches the middle line. Keep the four black corner squares visible when you scan or photograph the page. ${fontName ? "Font: " + fontName : ""}`);
  // Cells
  for (const c of cellsForPage(page)) {
    s += "0 0 0 rg\n";
    s += text(c.x, c.y - 0.05, 8, c.ch, true);
    // Box (light cyan, survives as "paper" when scanned)
    s += "0.55 0.82 0.95 RG 0.6 w [] 0 d\n";
    s += rect(c.x, c.y, c.w, c.h, "S");
    // Guides
    const line = (fy: number, dash: boolean, w: number) =>
      `${dash ? "[2 2] 0 d" : "[] 0 d"} ${w} w ${X(c.x + 0.03)} ${Y(c.y + c.h * fy)} m ${X(c.x + c.w - 0.03)} ${Y(c.y + c.h * fy)} l S\n`;
    s += "0.68 0.88 0.97 RG\n";
    s += line(GUIDE_CAP, true, 0.5);
    s += line(GUIDE_X, true, 0.5);
    s += "0.55 0.82 0.95 RG\n";
    s += line(GUIDE_BASE, false, 0.8);
  }
  void LABEL_H;
  // Footer
  s += "0 0 0 rg\n";
  s += text(0.9, 10.56, 7, `tools.ohsigns.shop · ${CHARS.length} characters · do not resize the corner squares`);
  return s;
}

/** The template PDF as bytes. */
export function templatePdf(fontName = ""): Uint8Array {
  const objs: string[] = [];
  const pageIds: number[] = [];
  // 1 catalog, 2 pages, 3 F1, 4 F2, then page/content pairs.
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  let id = 5;
  for (let p = 1; p <= PAGES; p++) {
    const content = pageContent(p, fontName);
    const pageId = id++, contentId = id++;
    pageIds.push(pageId);
    objs[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W * PT} ${PAGE_H * PT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
    objs[contentId] = `<< /Length ${content.length} >>\nstream\n${content}endstream`;
  }
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let out = "%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n";
  const offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = out.length;
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 255;
  return bytes;
}
