/**
 * Nest asset bytes kept in memory after their first read (PO-2022).
 *
 * An asset's name is a uuid minted when it is stored, and nothing ever writes
 * new bytes under it, so a kept copy never goes stale. On a Cloud Storage
 * mount each read of the file cost 2.4–3.3 s to first byte in production,
 * whatever its size; a kept copy answers at once. Bounded: files over
 * MAX_ENTRY_BYTES are never kept (the caller streams them), and past
 * config.ASSET_CACHE_BYTES the least recently used go first.
 *
 * This holds bytes only. Who may read them is decided before the route runs
 * (the /nests access gate), on every request, cached or not.
 */
import { readFile, stat } from "node:fs/promises";
import { config } from "../config.js";

export const MAX_ENTRY_BYTES = 8 * 1024 * 1024;

// A Map keeps insertion order: the first key is the least recently used.
const kept = new Map<string, Buffer>();
let total = 0;

function remember(key: string, bytes: Buffer): void {
  const room = config.ASSET_CACHE_BYTES;
  if (bytes.length > MAX_ENTRY_BYTES || bytes.length > room) return;
  kept.set(key, bytes);
  total += bytes.length;
  while (total > room) {
    const [oldest, b] = kept.entries().next().value as [string, Buffer];
    kept.delete(oldest);
    total -= b.length;
  }
}

/**
 * The asset's bytes, from memory or read once from `path` and kept; null when
 * the file is too big to keep (stream it instead); undefined when there is no
 * such file.
 */
export async function assetBytes(key: string, path: string): Promise<Buffer | null | undefined> {
  const hit = kept.get(key);
  if (hit) {
    kept.delete(key);
    kept.set(key, hit);
    return hit;
  }
  let size: number;
  try {
    const st = await stat(path);
    if (!st.isFile()) return undefined;
    size = st.size;
  } catch {
    return undefined;
  }
  if (size > MAX_ENTRY_BYTES || config.ASSET_CACHE_BYTES === 0) return null;
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch {
    return undefined;
  }
  remember(key, bytes);
  return bytes;
}

/** Drop every kept asset (tests). */
export function clearAssetCache(): void {
  kept.clear();
  total = 0;
}
