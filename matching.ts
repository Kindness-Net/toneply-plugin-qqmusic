import type { MediaQuery, SourcePageRows, Track } from "./source";

type Search = (keyword: string, offset: number, limit: number, signal: AbortSignal) => Promise<SourcePageRows<Track>>;

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}
function artist(text: string) {
  const name = normalize(text).replace(/\s*(?:、|&|\/|;)\s*/g, "/");
  return /^(?:未知歌手|未知艺术家|unknown( artist)?)$/.test(name) ? "" : name;
}

// Inspect the normalized form before using either local metadata field in
// a public search. A single artist slash (AC/DC) is still a valid credit.
function safeField(value: string) {
  if (value.length > 128) return false;
  const s = value.normalize("NFKC").trim();
  return !!s && !/^[/.~]|[\\\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(s) &&
    !/(?:^[a-z]:\/|\w+:\/\/|(?:https?|file|data|mailto|javascript|smb):|\S\/\S.*\/\S|\/[^\s/]+\.[a-z0-9]{1,8}$)/i.test(s);
}

// Called only for an explicit host match. Keep version labels such as Live
// and Remix. Never submit a file path, source-specific ID or a share link.
export async function matchTrack(input: MediaQuery, signal: AbortSignal, search: Search) {
  signal.throwIfAborted();
  if (!safeField(input.title) || !safeField(input.artist)) return;
  const title = normalize(input.title), credit = artist(input.artist);
  if (!credit) return;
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
