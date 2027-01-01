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
    if (!offset) total = page.total ?? 0;
    if (total > maximum) throw new CatalogError("size");
    const previous = songs.size;
    for (const song of page.tracks) if (!songs.has(song.id)) songs.set(song.id, song);
    if (offset + page.raw >= total || page.raw < pageSize) break;
    if (offset && previous === songs.size) break;
  }
  return Array.from(songs.values());
}
