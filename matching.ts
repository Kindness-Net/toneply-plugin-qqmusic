import type { MediaQuery, SourcePageRows, Track } from "./source";

type Search = (keyword: string, offset: number, limit: number, signal: AbortSignal) => Promise<SourcePageRows<Track>>;

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}
function artist(text: string) {
  const name = normalize(text).replace(/\s*(?:、|&|\/|;)\s*/g, "/");
  return /^(?:未知歌手|未知艺术家|unknown( artist)?)$/.test(name) ? "" : name;
}

// Called only for an explicit host match. Keep version labels such as Live
// and Remix. Never submit a file path, source-specific ID or a share link.
export async function matchTrack(input: MediaQuery, signal: AbortSignal, search: Search) {
  signal.throwIfAborted();
  const title = normalize(input.title), credit = artist(input.artist);
  if (!title || !credit || /(?:https?:|file:|[\\\x00-\x1f]|\S\/\S.*\/\S)/i.test(input.title) ||
      /(?:https?:|file:|[\\\x00-\x1f])/i.test(input.artist) || /^[/.~]/.test(input.title.trim()) ||
      /^[/.~]/.test(input.artist.trim())) return;
  const query = input.title.trim() + " " + input.artist.trim();
  if (query.length > 128) return;
  const { rows } = await search(query, 0, 12, signal);
  signal.throwIfAborted();
  const album = normalize(input.album);
  const matches = new Map<string, Track>();
  for (const track of rows) {
    if (normalize(track.title) !== title || artist(track.artist) !== credit) continue;
    if (album && track.album && normalize(track.album) !== album) continue;
    if (input.duration > 0 && track.duration > 0 && Math.abs(track.duration - input.duration) > 2) continue;
    matches.set(track.id, track);
  }
  if (matches.size === 1) return matches.values().next().value;
  if (album) {
    const exact = Array.from(matches.values()).filter(song => normalize(song.album) === album);
    if (exact.length === 1) return exact[0];
  }
}
