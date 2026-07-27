const memory: Record<string, string> = {};
let ok: boolean | null = null;

export function storageAvailable(): boolean {
  if (ok !== null) return ok;
  try {
    localStorage.setItem("__t", "1");
    localStorage.removeItem("__t");
    ok = true;
  } catch { ok = false; }
  return ok;
}

export function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = storageAvailable() ? localStorage.getItem(key) : (memory[key] ?? null);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}

export function saveJSON(key: string, value: unknown): void {
  const raw = JSON.stringify(value);
  if (storageAvailable()) {
    try { localStorage.setItem(key, raw); } catch { /* full */ }
  } else memory[key] = raw;
}
