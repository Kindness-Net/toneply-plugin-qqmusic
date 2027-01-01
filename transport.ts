/** Public JSON catalog only. A response is data, even on hosts labelling it as HTML. */
export type Row = Record<string, unknown>;
export type Fetcher = (url: string, options: RequestInit) => Promise<Response>;
export type Query = Record<string, string | number>;

const messages = {
  offline: "该音乐来源已关闭。",
  invalid: "曲库返回的数据格式有误，请稍后再试。",
  missing: "暂时找不到这条内容，请在官方客户端查看。",
  denied: "该内容暂不对游客开放，请前往官方客户端。",
  busy: "请求过于频繁，请稍后再试。",
  network: "暂时无法连接曲库，请检查网络。",
  timeout: "曲库响应超时，请重试。",
  size: "返回内容过大，请改用更精确的关键词。",
  link: "暂不支持此分享链接，请搜索歌曲或歌单名称。",
} as const;

// Toneply translates extension errors by reason, not by constructor identity.
const reasons = {
  offline: "offline", denied: "denied", busy: "limit", network: "network", timeout: "network",
  missing: "unavailable", invalid: "format", size: "limit", link: "unmatched",
} as const;

export class CatalogError extends Error {
  readonly reason: typeof reasons[keyof typeof reasons];
  constructor(code: keyof typeof messages = "invalid") {
    super(messages[code]);
    this.name = "CatalogError";
    this.reason = reasons[code];
  }
}

export function describe(error: unknown) {
  return error instanceof CatalogError ? error.message : undefined;
}

export function row(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}

export function rows(value: unknown, max = 1000): Row[] {
  if (!Array.isArray(value)) throw new CatalogError();
  if (value.length > max) throw new CatalogError("size");
  return value.map(row);
}

export function text(value: unknown, limit = 256): string {
  return typeof value === "string" ? value.slice(0, limit * 4)
    .replace(/<\/?(?:em|strong|mark|emphasis)(?:\s[^<>]*)?>/gi, "")
    .replace(/&(?:amp|lt|gt|quot|apos|#39|nbsp);/g, entity =>
      ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'", "&#39;": "'", "&nbsp;": " " }[entity] ?? " "))
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, limit) : "";
}

// Charts and ordinary playlists share a host collection type, but use different
// provider namespaces. Reserve a reversible range within safe JS integers.
export const chartBase = 8_000_000_000_000_000;
export function id(value: unknown): number | undefined {
  const n = typeof value === "string" && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n < chartBase ? n : undefined;
}
export function chartID(value: unknown) {
  const n = id(value);
  return n && n <= 0xffffffff ? n + chartBase : undefined;
}
export function chartNumber(value: number) {
  const n = value - chartBase;
  return Number.isSafeInteger(n) && n > 0 && n <= 0xffffffff ? n : undefined;
}
export function limitOf(value: number) {
  return Number.isSafeInteger(value) ? Math.min(100, Math.max(0, value)) : 0;
}
export function offsetOf(value: number) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 100_000) throw new CatalogError();
  return value;
}
export function distinct<T extends { id: number | string }>(values: (T | undefined)[]): T[] {
  const seen = new Set<T["id"]>();
  return values.filter((item): item is T => {
    if (!item || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

/** Never navigate to a pasted URL. Only recognized paths can yield a provider ID. */
export function shareURL(input: string, allowed: readonly string[]): URL | undefined {
  if (input.length > 4096) return;
  const match = /https?:\/\/[^\s<>"“”‘’「」《》【】（）。，！？、]+/i.exec(input);
  if (!match || (match.index && /[a-z0-9+.:/@=?&]/i.test(input[match.index - 1]))) return;
  const raw = match[0].replace(/[),!.]+$/, "");
  const authority = /^https?:\/\/([a-z0-9.-]+)\//i.exec(raw)?.[1].toLowerCase();
  if (!authority || !allowed.includes(authority) || /[\\\x00-\x1f]|\/\.{1,2}(?:\/|$)|%2e/i.test(raw)) return;
  try { return new URL(raw); } catch { return; }
}

const maxBytes = 2 * 1024 * 1024;

async function jsonBody(response: Response, signal: AbortSignal): Promise<Row> {
  if (response.status === 404) throw new CatalogError("missing");
  if (response.status === 401 || response.status === 403) throw new CatalogError("denied");
  if (response.status === 429 || response.status === 503) throw new CatalogError("busy");
  if (!response.ok || response.redirected || !response.body) throw new CatalogError();
  const label = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (label && !["application/json", "text/plain", "text/html"].includes(label)) throw new CatalogError();
  if (Number(response.headers.get("content-length")) > maxBytes) throw new CatalogError("size");

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  let bytes = 0, raw = "";
  try {
    for (;;) {
      const next = await reader.read();
      signal.throwIfAborted();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > maxBytes) throw new CatalogError("size");
      raw += decoder.decode(next.value, { stream: true });
    }
    raw += decoder.decode();
  } finally {
    signal.removeEventListener("abort", stop);
    reader.releaseLock();
  }
  let value: unknown;
  try { value = JSON.parse(raw.replace(/^\uFEFF/, "")); } catch { throw new CatalogError(); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new CatalogError();
  return value as Row;
}

export class CatalogClient {
  private readonly pending = new Map<AbortController, number>();
  private generation = 0;
  private closed = false;
  private readonly enabled: () => boolean;
  private readonly fetcher: Fetcher;
  private readonly timeout: number;

  constructor(enabled: () => boolean, fetcher: Fetcher = fetch, timeout = 9000) {
    this.enabled = enabled;
    this.fetcher = fetcher;
    this.timeout = timeout;
  }

  get epoch() { return this.generation; }

  assertOnline(signal: AbortSignal, epoch = this.generation) {
    signal.throwIfAborted();
    if (this.closed || epoch !== this.generation || !this.enabled()) throw new CatalogError("offline");
  }

  cancelAll() {
    this.generation++;
    for (const [controller, timer] of this.pending) {
      clearTimeout(timer);
      controller.abort();
    }
    this.pending.clear();
  }

  dispose() {
    this.closed = true;
    this.cancelAll();
  }

  async get(endpoint: string, query: Query, signal: AbortSignal): Promise<Row> {
    this.assertOnline(signal);
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) params.set(key, String(value));
    const controller = new AbortController();
    const epoch = this.generation;
    const stop = () => controller.abort();
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, this.timeout);
    this.pending.set(controller, timer);
    let response: Response | undefined;
    try {
      response = await this.fetcher(endpoint + "?" + params.toString(), {
        method: "GET", credentials: "omit", cache: "no-store", redirect: "manual",
        signal: controller.signal, headers: { Accept: "application/json, text/plain" },
      });
      controller.signal.throwIfAborted();
      const value = await jsonBody(response, controller.signal);
      this.assertOnline(signal, epoch);
      controller.signal.throwIfAborted();
      return value;
    } catch (error) {
      this.assertOnline(signal, epoch);
      if (controller.signal.aborted) throw new CatalogError("timeout");
      if (error instanceof CatalogError) throw error;
      throw new CatalogError("network");
    } finally {
      clearTimeout(timer);
      this.pending.delete(controller);
      signal.removeEventListener("abort", stop);
      if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
    }
  }
}
