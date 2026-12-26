// Characters on the template and the template's page geometry (inches, Letter, y down).

export const LAYOUT_ID = "HF1";

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";
const PUNCT = ".,:;!?¿¡'\"-–()[]&@#$%/*+=_«»€°";
const SPANISH = "ÁÉÍÓÚÜÑáéíóúüñ";

/** The 106 drawn characters, in template order. */
export const CHARS: string[] = [...UPPER, ...LOWER, ...DIGITS, ...SPANISH, ...PUNCT];

/** Extra characters built from drawn ones (copies), so common typing works. */
export const DERIVED: Record<string, string> = { "‘": "'", "’": "'", "“": "\"", "”": "\"", "—": "–", "‑": "-" };

export const COLS = 8;
export const ROWS = 9;
export const PER_PAGE = COLS * ROWS;
export const PAGES = Math.ceil(CHARS.length / PER_PAGE);

export const PAGE_W = 8.5;
export const PAGE_H = 11;

// Corner marks: solid squares. Centers are what the scanner maps.
export const MARK = 0.35;
export const MARK_INSET = 0.4;
export const MARK_CENTERS = [
  { x: MARK_INSET + MARK / 2, y: MARK_INSET + MARK / 2 },
  { x: PAGE_W - MARK_INSET - MARK / 2, y: MARK_INSET + MARK / 2 },
  { x: PAGE_W - MARK_INSET - MARK / 2, y: PAGE_H - MARK_INSET - MARK / 2 },
  { x: MARK_INSET + MARK / 2, y: PAGE_H - MARK_INSET - MARK / 2 },
]; // TL, TR, BR, BL

// Page ID: three squares at top center; page n fills square n-1.
export const ID_SIZE = 0.2;
export const ID_Y = 0.5;
export const ID_XS = [3.82, 4.15, 4.48];

// Grid
export const GRID_X = 0.75;
export const GRID_Y = 1.35;
export const CELL_W = 7 / COLS;
export const CELL_H = 8.75 / ROWS;
export const LABEL_H = 0.2;
export const BOX_PAD_X = 0.06;

export interface CellGeom { ch: string; page: number; index: number; x: number; y: number; w: number; h: number }

/** Writing box of each character (inches from the page's top-left). */
export function cellsForPage(page: number): CellGeom[] {
  const out: CellGeom[] = [];
  for (let i = 0; i < PER_PAGE; i++) {
    const idx = (page - 1) * PER_PAGE + i;
    if (idx >= CHARS.length) break;
    const col = i % COLS, row = Math.floor(i / COLS);
    const x = GRID_X + col * CELL_W + BOX_PAD_X;
    const y = GRID_Y + row * CELL_H + LABEL_H;
    out.push({ ch: CHARS[idx], page, index: idx, x, y, w: CELL_W - 2 * BOX_PAD_X, h: CELL_H - LABEL_H - 0.04 });
  }
  return out;
}

// Guide lines inside each box, as fractions of the box height from its top.
export const GUIDE_CAP = 0.2;
export const GUIDE_X = 0.43;
export const GUIDE_BASE = 0.7;

// Font units: cap guide to baseline = 700 units.
export const CAP_UNITS = 700;
export const BOX_UNITS_H = CAP_UNITS / (GUIDE_BASE - GUIDE_CAP);
