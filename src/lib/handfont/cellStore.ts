// Keeps scanned box bitmaps in IndexedDB so "retrace" still works after a reload.
import type { CellBitmap } from "./trace";

const DB = "handfont", STORE = "cells";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCells(cells: Record<string, CellBitmap>): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      for (const [ch, c] of Object.entries(cells)) tx.objectStore(STORE).put(c, ch);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch { /* storage unavailable: cells live in memory only */ }
}

export async function loadCells(): Promise<Record<string, CellBitmap>> {
  try {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const out: Record<string, CellBitmap> = {};
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) { out[String(cur.key)] = cur.value as CellBitmap; cur.continue(); } else resolve(out);
      };
      req.onerror = () => reject(req.error);
    });
  } catch { return {}; }
}

export async function clearCells(): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* ignore */ }
}
