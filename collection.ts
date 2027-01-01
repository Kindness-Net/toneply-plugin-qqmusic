import type { Track } from "./source";
import { CatalogError } from "./transport";

export const pageSize = 100;
export const maximum = 10_000;

// Count raw slots, including unavailable tracks. Hold just one page of the
// provider's response. A stale total must never cause unbounded requests.
export async function collectSongs(read: (offset: number, seen: ReadonlyMap<string, Track>) => Promise<{
  total?: number; raw: number; tracks: Track[];
}>, current: () => void) {
  const songs = new Map<string, Track>();
  let total = 0;
  for (let offset = 0; offset < maximum; offset += pageSize) {
    current();
    const page = await read(offset, songs);
    current();
    // An omitted count is unknown. Search-result counts may be snapshots,
    // so only a detail response can end a full page by count.
    if (!total && page.total) total = page.total;
    if (total > maximum) throw new CatalogError("size");
    const previous = songs.size;
    for (const song of page.tracks) if (!songs.has(song.id)) songs.set(song.id, song);
    // Extra rows outside the requested window are discarded. Without an
    // authoritative total an overfilled page cannot prove paging is supported.
    if (page.raw < pageSize || (total ? offset + pageSize >= total : page.raw !== pageSize)) break;
    if (offset && previous === songs.size) break;
    if (offset + pageSize >= maximum) throw new CatalogError("size");
  }
  return Array.from(songs.values());
}
