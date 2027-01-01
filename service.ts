import { batch, signal } from "nsh";
import { client } from "./client";
import { ServiceError, type Client, type Channel, type Issue, type Operation, type Session } from "./connection";
import { randomBytes } from "crypto";
import { allowedRequest } from "./endpoints";
import type { AccountStatus, SourceHost, SourceProfile } from "./source";
import { text } from "./transport";

export const sourceKey = "qqmusic";
export { ServiceError };
const initial = "扫码后请在手机上确认。";
const loggedOut = "已断开连接。";
const limit = 4 * 1024 * 1024;
const free = new Set<Operation>(["stream", "lyrics", "stations"]);

function issue(error: unknown) {
  return error instanceof ServiceError ? error : new ServiceError("network");
}

async function limited(response: Response, signal: AbortSignal) {
  if (!response.body || response.status === 204 || response.status === 304) return response;
  const reader = response.body.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (Number(response.headers.get("content-length")) > limit) throw new ServiceError("limit");
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const part = await reader.read();
      if (signal.aborted) throw new ServiceError("interrupted");
      if (part.done) break;
      length += part.value.length;
      if (length > limit) throw new ServiceError("limit");
      chunks.push(part.value);
    }
    const body = new Uint8Array(length);
    let p = 0;
    for (const chunk of chunks) { body.set(chunk, p); p += chunk.length; }
    return new Response(body, { status: response.status, headers: response.headers });
  } catch (error) {
    stop();
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
    reader.releaseLock();
  }
}

type Scan = { controller: AbortController; method: Channel };

export class Service {
  readonly status = signal<AccountStatus>("disconnected");
  readonly image = signal("");
  readonly notice = signal(initial);
  private scan?: Scan;
  private session?: Session;
  private deviceID = "";
  private user?: SourceProfile;
  private stopped = false;
  private running = new Set<AbortController>();
  private epoch = 0;
  private readonly cleanup = new Set<() => void>();

  constructor(private api: Pick<SourceHost, "online" | "settingsOpen" | "changed">,
    private build: Client = client, private network: typeof fetch = fetch) {}

  profile() { return this.user ? { ...this.user } : null; }
  connected() { return this.status() === "member"; }
  generation() { return this.epoch; }
  onReset(action: () => void) { this.cleanup.add(action); }

  private online() { return !this.stopped && this.api.online(sourceKey); }

  cancelScan() {
    const scan = this.scan;
    if (!scan) return;
    this.scan = undefined;
    scan.controller.abort();
    batch(() => {
      this.image.set("");
      this.notice.set(initial);
      this.status.set("disconnected");
    });
  }

  private reset(message: string) {
    this.cancelScan();
    this.epoch++;
    for (const clear of this.cleanup) clear();
    for (const job of this.running) job.abort();
    this.running.clear();
    this.session = undefined;
    this.deviceID = "";
    this.user = undefined;
    batch(() => {
      this.status.set("disconnected");
      this.image.set("");
      this.notice.set(message);
    });
  }

  disconnect(expired = false) {
    const active = this.connected();
    this.reset(expired ? "登录已过期，请重新扫码。" : loggedOut);
    if (active && !this.stopped) this.api.changed(sourceKey, expired);
  }

  deactivate() { this.reset(initial); }
  dispose() { this.stopped = true; this.deactivate(); }

  async startScan(method: Channel) {
    if (!this.online() || this.connected() || !this.api.settingsOpen(sourceKey)) return;
    this.cancelScan();
    const scan = { controller: new AbortController(), method };
    this.scan = scan;
    batch(() => {
      this.status.set("connecting");
      this.notice.set("正在获取二维码…");
    });
    try {
      const data = await this.invoke("signIn", {}, scan.controller.signal, scan) as Session;
      if (scan !== this.scan || !this.online() || !this.api.settingsOpen(sourceKey)) return;
      const name = text(data.name, 80);
      if (!name || data.channel !== method || !/^[1-9]\d{0,19}$/.test(data.uid) ||
        !/^[^\s;,\x00-\x1f\x7f]{1,4096}$/.test(data.ticket) || (data.expires && data.expires <= Date.now()))
        throw new ServiceError("format");
      const device = this.deviceID;
      this.scan = undefined;
      this.reset(initial);
      this.deviceID = device;
      this.session = Object.freeze(data);
      this.user = { name };
      batch(() => { this.notice.set(name); this.status.set("member"); });
      this.api.changed(sourceKey);
    } catch (e) {
      if (this.scan !== scan) return;
      this.cancelScan();
      const reason = issue(e).reason;
      this.notice.set(reason === "limit" ? "请求过于频繁，请稍后重试。" :
        reason === "denied" ? "服务未确认登录，请在手机上检查账号状态。" :
        "未能完成登录，请检查网络或重新扫码。");
    } finally {
      if (this.scan === scan) this.cancelScan();
    }
  }

  async call(method: Operation, params: Record<string, unknown>, signal: AbortSignal) {
    if (!free.has(method) && !this.connected()) throw new ServiceError("signIn");
    return this.invoke(method, params, signal);
  }

  private async invoke(method: Operation | "signIn", params: Record<string, unknown>, signal: AbortSignal, scan?: Scan) {
    if (!this.online()) throw new ServiceError("offline");
    if (signal.aborted) throw new ServiceError("interrupted");
    const session = this.session;
    if (!this.deviceID) this.deviceID = randomBytes(16).toString("hex");
    const member = !scan && this.connected();
    const controller = new AbortController();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const started = this.epoch;
    let failure: ServiceError | undefined;
    let finished = false;
    const stop = (reason: Issue) => {
      failure ??= new ServiceError(reason);
      controller.abort();
    };
    const abort = () => stop("interrupted");
    const check = () => {
      if (failure) throw failure;
      if (finished || started !== this.epoch || controller.signal.aborted ||
        (scan && (scan !== this.scan || !this.api.settingsOpen(sourceKey)))) throw new ServiceError("interrupted");
      if (!this.online()) throw new ServiceError("offline");
      if (session?.expires && session.expires <= Date.now()) throw new ServiceError("expired");
    };
    const request: typeof fetch = async (input, options = {}) => {
      check();
      const url = String(input);
      const verb = options.method ?? "GET";
      if (!allowedRequest(url, verb)) { stop("denied"); throw failure; }
      const manual = options.redirect === "manual" && !!scan;
      const response = await this.network(url, { ...options, credentials: "omit", cache: "no-store",
        redirect: manual ? "manual" : "error", signal: controller.signal });
      check();
      if (response.status === 401 || response.status === 403 || response.status === 429 ||
        (!manual && response.status >= 300 && response.status < 400)) {
        void response.body?.cancel().catch(() => {});
        stop(response.status === 401 && member ? "expired" : response.status === 429 ? "limit" : "denied");
        throw failure;
      }
      if (!response.ok && !(manual && response.status === 302)) {
        void response.body?.cancel().catch(() => {});
        throw new ServiceError("network");
      }
      return limited(response, controller.signal);
    };
    this.running.add(controller);
    const interrupted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(failure ?? new ServiceError("interrupted")), { once: true });
    });
    signal.addEventListener("abort", abort, { once: true });
    const deadline = setTimeout(() => stop("network"), scan ? 180_000 : 18_000);
    try {
      const run = async () => {
        check();
        const actions = this.build({
          session, deviceID: this.deviceID, request,
          wait: delay => new Promise<void>((resolve, reject) => {
            check();
            const cancel = () => reject(new ServiceError("interrupted"));
            const timer = setTimeout(() => {
              timers.delete(timer);
              controller.signal.removeEventListener("abort", cancel);
              resolve();
            }, delay);
            timers.add(timer);
            controller.signal.addEventListener("abort", cancel, { once: true });
          }),
          show: value => {
            check();
            if (!scan) throw new ServiceError("denied");
            if (!/^data:image\/(?:png|jpeg);base64,/.test(value)) throw new ServiceError("format");
            this.image.set(value);
            this.notice.set(scan.method === "wechat" ? "请使用微信扫码。" : "请使用手机 QQ 扫码。");
          },
          scanned: () => {
            check();
            if (!scan) throw new ServiceError("denied");
            this.notice.set("已扫码，请在手机上确认。");
          },
        });
        const action = method === "signIn" ? () => actions.signIn(scan!.method) : actions[method];
        if (!action) throw new ServiceError("unavailable");
        const value = await action(params);
        check();
        return value;
      };
      return await Promise.race([run(), interrupted]);
    } catch (error) {
      const reason = failure ?? issue(error);
      if (member && session === this.session && (reason.reason === "expired" || reason.reason === "signIn")) {
        this.disconnect(true);
        throw new ServiceError("expired");
      }
      throw reason;
    } finally {
      finished = true;
      this.running.delete(controller);
      signal.removeEventListener("abort", abort);
      clearTimeout(deadline);
      for (const timer of timers) clearTimeout(timer);
      controller.abort();
    }
  }
}
