import type { SourceComment } from "./source";
import { CatalogError, id, offsetOf, row, rows, text, type Row } from "./transport";

const count = 25;
const opaque = (value: unknown) => typeof value === "string" && /^[a-zA-Z0-9_.!*/+=-]{1,256}$/.test(value) ? value : "";
type Cursor = { next: number; page: number; version: string; sequence: string; total: number; seen: string[] };

export function songID(value: string) {
  const number = id(/^qqmusic:([1-9]\d{0,15})$/.exec(value)?.[1]);
  if (!number) throw new CatalogError("missing");
  return number;
}

// Only the rolling cursor and recent public IDs are retained. Bodies, account
// identifiers, images, HTML links and nested replies stay out of the cache.
export class CommentReader {
  private readonly cursors = new Map<number, Cursor>();
  private readonly pending = new Map<number, object>();
  clear() { this.pending.clear(); this.cursors.clear(); }

  async read(trackId: string, offset: number, request: (params: Row) => Promise<Row>, current: () => void) {
    const number = songID(trackId);
    const start = offsetOf(offset);
    const prior = start ? this.cursors.get(number) : undefined;
    if (start && prior?.next !== start) throw new CatalogError("missing");
    const page = prior?.page ?? 0;
    // Only the most recent request for this song owns the next cursor.
    const marker = {};
    this.pending.set(number, marker);
    let result: Row;
    try {
      result = await request({
        BizType: 1, BizId: String(number), PageNum: page, PageSize: count,
        LastCommentSeqNo: prior?.sequence ?? "", LastTotal: prior?.total ?? 0,
        LastTotalVer: prior?.version ?? "", WithHot: 0, PicEnable: 0, FromCommentId: "",
      });
      current();
      if (this.pending.get(number) !== marker) throw new DOMException("请求已取消。", "AbortError");
    } finally {
      if (this.pending.get(number) === marker) this.pending.delete(number);
    }
    if (result.SubCode != null && result.SubCode !== 0) throw new CatalogError("denied");
    const section = row(result.CommentList);
    const entries = rows(section.Comments, 100);
    const seen = new Set(prior?.seen);
    const comments: SourceComment[] = [];
    for (const entry of entries) {
      if (entry.IsBlocked === 1 || entry.IsBlocked === true || (id(entry.SongId) && id(entry.SongId) !== number)) continue;
      const key = opaque(entry.CmId), body = text(entry.Content, 2000);
      if (!key || seen.has(key) || !body) continue;
      seen.add(key);
      comments.push({ id: key, text: body, author: text(entry.Nick, 80) || "匿名",
        likes: id(entry.PraiseNum) ?? 0, liked: entry.IsPraised === 1 || entry.IsPraised === true });
    }
    const nextOffset = start + entries.length;
    const total = id(section.Total) ?? id(result.TotalCmNum) ?? 0;
    const more = !!comments.length && nextOffset <= 100_000 && (section.HasMore == null
      ? (total ? nextOffset < total : entries.length === count) : section.HasMore === 1 || section.HasMore === true);
    this.cursors.delete(number);
    if (more) {
      this.cursors.set(number, { next: nextOffset, page: page + 1, total,
        version: opaque(result.TotalVer), sequence: opaque(entries[entries.length - 1]?.SeqNo),
        seen: Array.from(seen).slice(-250) });
      if (this.cursors.size > 16) this.cursors.delete(this.cursors.keys().next().value!);
    }
    return { rows: comments, nextOffset, more };
  }
}
