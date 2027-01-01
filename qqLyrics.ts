import { LyricDocument } from "./lyrics";
import { CatalogError, type Row } from "./transport";

function plain(value: unknown) {
  if (typeof value !== "string" || !value) return;
  if (value.length > 1_048_576) throw new CatalogError("size");
  let data = value.trim();
  // Accept timed text, either UTF-8 in a standard Base64 field or plain LRC.
  // Do not request a second representation when one is unavailable.
  if (!data.startsWith("[")) {
    if (!/^[a-zA-Z0-9+/=\r\n]+$/.test(data)) return;
    try {
      const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
      data = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch { return; }
  }
  if (!/^\s*\[\d{1,4}:\d\d(?:[.:]\d{1,3})?\]/m.test(data)) return;
  return data.replace(/[\u202a-\u202e\u2066-\u2069]/g, "");
}

export function timedLyrics(data: Row, expected: string) {
  const received = data.songMID ?? data.songMid;
  if (received != null && received !== expected) throw new CatalogError("missing");
  if (data.crypt || data.qrc === 1) return;
  const lrc = plain(data.lyric);
  if (!lrc) return;
  const doc = new LyricDocument(lrc, plain(data.trans));
  return doc.lines.length ? doc : undefined;
}
