import { cover, type QQCatalog } from "./catalog";
import { LyricDocument, type LyricWord } from "./lyrics";
import { ServiceError, type Service } from "./service";
import type { Quality, Stream, Track } from "./source";
import { id, row, text } from "./transport";

export const qualities: readonly Quality[] = [
  { id: "standard", label: "标准" }, { id: "high", label: "高品质" },
  { id: "lossless", label: "无损", lossless: true },
];
const prefix = "qqmusic-open:";
function validCode(value: string) {
  return /^[a-zA-Z0-9]{14}$/.test(value);
}

// A media URL is never a track identifier. Only the provider's recording
// reference and display fields may enter a queue, history or local playlist.
export function trackFrom(value: unknown): Track {
  const data = row(value), album = row(data.album);
  const code = typeof data.id === "string" ? data.id : "";
  const title = text(data.name, 256);
  if (!validCode(code) || !title) throw new ServiceError("unmatched");
  const artists = Array.isArray(data.artists) ? data.artists.slice(0, 24).map(row) : [];
  const artist = text(artists.map(a => text(a.name, 100)).filter(Boolean).join(" / "), 256) || "未知歌手";
  const seconds = Number(data.duration) / 1000;
  const artwork = cover(album.imageUrl);
  return {
    id: prefix + code, title, artist, album: text(album.name, 256),
    duration: seconds > 0 && seconds <= 86400 ? seconds : 0, ...(artwork && { artwork }),
  };
}

function millisecond(raw: unknown) {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= 86_400_000
    ? raw / 1000 : undefined;
}
function span(raw: unknown): LyricWord | undefined {
  const part = row(raw), start = millisecond(part.start), end = millisecond(part.end);
  if (start === undefined || end === undefined || end <= start || typeof part.text !== "string" ||
    !part.text || part.text.length > 450 || /[\x00-\x1f\x7f]/.test(part.text)) return;
  return { start, end, text: part.text };
}
export function timedDocument(value: unknown): LyricDocument | undefined {
  const data = row(value);
  if (!Array.isArray(data.lines)) {
    if (typeof data.lrc !== "string" || !data.lrc || data.lrc.length > 1_048_576) return;
    const doc = new LyricDocument(data.lrc, typeof data.translation === "string" ? data.translation : undefined);
    return doc.lines.length ? doc : undefined;
  }
  if (data.lines.length > 2000) throw new ServiceError("limit");
  const doc = new LyricDocument("");
  let remaining = 50_000;
  for (const item of data.lines) {
    const line = span(item);
    if (!line || !line.text.trim() || line.start <= (doc.lines.at(-1)?.start ?? -1)) continue;
    const raw = row(item), translation = text(raw.translation, 450);
    const words: LyricWord[] = [];
    if (Array.isArray(raw.words) && raw.words.length <= 450) {
      remaining -= raw.words.length;
      if (remaining < 0) throw new ServiceError("limit");
      for (const part of raw.words) {
        const word = span(part);
        if (!word || word.start < (words.at(-1)?.end ?? line.start) || word.end! > line.end!) {
          words.length = 0;
          break;
        }
        words.push(word);
      }
    }
    if (words.map(word => word.text).join("").trim() !== line.text.trim()) words.length = 0;
    doc.lines.push({ ...line, words, ...(translation && translation !== "//" && { translation }) });
  }
  return doc.lines.length ? doc : undefined;
}

export function streamFrom(raw: unknown, quality: string): Stream {
  const data = row(raw);
  if (typeof data.url !== "string" || data.url.length > 8192 || /[\s\\#]/.test(data.url) ||
    !/^https?:\/\//.test(data.url)) throw new ServiceError("format");
  let url: URL;
  try { url = new URL(data.url); } catch { throw new ServiceError("format"); }
  if (url.username || url.password || url.port || !/^(?:[a-z0-9-]+\.)*stream\.qqmusic\.qq\.com$/.test(url.hostname))
    throw new ServiceError("denied");
  const format = data.type;
  if (format !== "mp3" && format !== "ogg" && format !== "flac") throw new ServiceError("format");
  const rate = Number(data.bitRate);
  const bitrate = Number.isSafeInteger(rate) && rate > 0 && rate <= 10000 ? rate * 1000 : undefined;
  if (data.quality !== quality || (quality === "lossless") !== (format === "flac") ||
    (quality === "high" && bitrate && bitrate < 300000)) throw new ServiceError("unavailable");
  // Some responses supply an HTTP origin. The player must only try TLS.
  return { url: url.href.replace(/^http:/, "https:"), quality, format, ...(bitrate && { bitrate }) };
}

export class Recordings {
  constructor(private service: Service, private catalog: QQCatalog) {}
  async key(target: Track | string, signal: AbortSignal) {
    if (signal.aborted) throw new ServiceError("interrupted");
    const key = typeof target === "string" ? target : target.id;
    if (key.startsWith(prefix)) {
      const code = key.slice(prefix.length);
      if (validCode(code)) return code;
    }
    const number = id(/^qqmusic:([1-9]\d{0,15})$/.exec(key)?.[1]);
    if (number) {
      const token = await this.catalog.recording(number, signal);
      if (token && validCode(token)) return token;
    }
    throw new ServiceError("unmatched");
  }

  async resolve(track: Track, signal: AbortSignal, quality = "standard") {
    if (!qualities.some(q => q.id === quality)) throw new ServiceError("unavailable");
    if (quality !== "standard" && !this.service.connected()) throw new ServiceError("signIn");
    const epoch = this.service.generation();
    const id = await this.key(track, signal);
    if (epoch !== this.service.generation()) throw new ServiceError("interrupted");
    return streamFrom(await this.service.call("stream", { id, quality }, signal), quality);
  }

  async lyrics(track: Track, signal: AbortSignal) {
    const epoch = this.service.generation();
    const id = await this.key(track, signal);
    if (epoch !== this.service.generation()) throw new ServiceError("interrupted");
    return timedDocument(await this.service.call("lyrics", { id }, signal));
  }
}
