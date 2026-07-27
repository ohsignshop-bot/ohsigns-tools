export function fmt(n: number): string {
  if (!isFinite(n)) return "\u2014";
  return Math.abs(n - Math.round(n)) < 0.005 ? String(Math.round(n)) : n.toFixed(2).replace(/0$/, "");
}
export function fmtMoney(n: number): string {
  return "$" + (isFinite(n) ? n.toFixed(2) : "0.00");
}
export function fmtIn(n: number): string {
  if (!isFinite(n) || n <= 0) return "\u2014";
  if (n < 1) return Math.round(n * 4) / 4 + "\u2033";
  return Math.round(n * 2) / 2 + "\u2033";
}
export function fmtFt(n: number): string {
  if (!isFinite(n) || n <= 0) return "\u2014";
  return Math.round(n) + " ft";
}
