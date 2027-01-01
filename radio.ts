import { trackFrom } from "./recording";
import { ServiceError, type Service } from "./service";
import type { SourceActions, SourceHome, Track } from "./source";
import { row } from "./transport";

const personal = "personal-fm";
const names: Record<string, string> = { "personal-fm": "私人 FM" };

function tracks(raw: unknown): Track[] {
  if (!Array.isArray(raw) || raw.length > 1000) throw new ServiceError("format");
  const seen = new Set<string>();
  const result: Track[] = [];
  for (const item of raw) {
    const track = trackFrom(item);
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    result.push(track);
  }
  return result;
}

export async function daily(service: Service, signal: AbortSignal): Promise<SourceHome> {
  const entries = tracks(await service.call("daily", {}, signal));
  const sections: SourceHome["sections"] = [];
  for (let i = 0; i < entries.length; i += 100) {
    sections.push({ title: i ? "每日推荐 · " + (i / 100 + 1) : "每日推荐", tracks: entries.slice(i, i + 100) });
  }
  return { title: "每日推荐", sections };
}

export function radio(service: Service): SourceActions {
  const next = async (id: string, signal: AbortSignal) => {
    if (!Object.hasOwn(names, id)) throw new ServiceError("unavailable");
    return tracks(await service.call("stationNext", { id }, signal)).slice(0, 100);
  };
  return {
    fm: (_, signal) => next(personal, signal),
    stations: async ({ offset }, signal) => {
      if (offset !== 0) return { rows: [], more: false };
      const stations = await service.call("stations", {}, signal);
      if (!Array.isArray(stations)) throw new ServiceError("format");
      const rows = stations.map(entry => {
        const { id } = row(entry);
        if (typeof id !== "string" || !Object.hasOwn(names, id)) throw new ServiceError("format");
        return { id, title: names[id] };
      });
      return { rows, more: false };
    },
    stationNext: ({ id }, signal) => next(id, signal),
  };
}
