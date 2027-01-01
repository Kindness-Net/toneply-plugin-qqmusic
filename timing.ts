import { fail } from "./connection";
import { LyricDocument } from "./lyrics";

function decoded(input: unknown) {
  if (typeof input !== "string" || !input) return "";
  if (input.length > 1_048_576) fail("limit");
  if (input.includes("[") || input.startsWith("<")) return input;
  if (!/^[a-zA-Z0-9+/=\r\n]+$/.test(input)) return "";
  try {
    const bytes = Uint8Array.from(atob(input), ch => ch.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch { return ""; }
}

function clean(value: string) {
  return value.replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/&(?:amp|lt|gt|quot|apos|#39|#10|#13);/g, key =>
      ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&#39;": "'",
        "&#10;": "\n", "&#13;": "\r" }[key] ?? key));
}
type Part = { start: number; end: number; text: string };
type Line = Part & { words: Part[]; translation?: string };

function segments(source: string, _base: number) {
  const words: Part[] = [];
  let position = 0;
  for (const mark of source.matchAll(/\((\d{1,9}),(\d{1,8})\)/g)) {
    const start = Number(mark[1]);
    const text = source.slice(position, mark.index);
    words.push({ text, start, end: start + Number(mark[2]) });
    position = mark.index! + mark[0].length;
  }
  return { words, text: words.map(w => w.text).join("") + source.slice(position) };
}

function lines(input: string) {
  const result: Line[] = [];
  const source = clean(input).replace(/\r/g, "\n");
  for (const element of source.split("\n")) {
    if (element.length > 16384) continue;
    const timed = /^\s*\[(\d{1,9}),(\d{1,8})\](.*)$/.exec(element);
    if (!timed) continue;
    const start = Number(timed[1]), end = start + Number(timed[2]);
    if (end <= start || end > 86400000 || start < (result.at(-1)?.start ?? 0)) continue;
    const parts = segments(timed[3], start);
    if (parts.text.trim()) result.push({ start, end, ...parts });
    if (result.length > 2000) fail("limit");
  }
  return result;
}

export function readTimedText(raw: unknown, second?: unknown) {
  const original = decoded(raw), translation = decoded(second);
  const body = /LyricContent="([^"]*)"/.exec(original)?.[1] ?? original;
  const timeline = lines(body);
  if (!timeline.length) {
    if (!/\[\d{1,4}:\d\d/.test(body)) return;
    return { lrc: clean(body), translation: clean(translation) };
  }
  if (translation) {
    const plain = new LyricDocument(clean(translation));
    const pairs = new Map(plain.lines.map(item => [Math.round(item.start * 1000), item.text]));
    for (const item of lines(/LyricContent="([^"]*)"/.exec(translation)?.[1] ?? translation))
      pairs.set(item.start, item.text);
    for (const item of timeline) item.translation = pairs.get(item.start);
  }
  return { lines: timeline };
}
