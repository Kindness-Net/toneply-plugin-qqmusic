import { expect, test } from "nsh/test";
import {
  CatalogClient, CatalogError, chartBase, chartID, chartNumber, describe, id, shareURL, text,
} from "./transport";

const endpoint = "https://example.invalid/catalog";
const signal = () => new AbortController().signal;
async function rejected(promise: Promise<unknown>) {
  try { await promise; } catch (error) { return error; }
  throw new Error("Expected a request failure");
}

test("stable positive song ids and chart ids occupy disjoint exact ranges", () => {
  expect(id("9876543210")).toBe(9876543210);
  for (const bad of [0, -1, 1.2, Infinity, false, [], {}, "00", "1e2", "12.0", "1?", " 1", "01", chartBase, Number.MAX_SAFE_INTEGER + 1]) {
    expect(id(bad)).toBe(undefined);
  }
  expect(chartNumber(chartID(1234)!)).toBe(1234);
  expect(chartID(0x100000000)).toBe(undefined);
  expect(chartID(1.5)).toBe(undefined);
  expect(chartNumber(chartBase)).toBe(undefined);
  expect(chartNumber(chartBase + 0x100000000)).toBe(undefined);
  expect(chartNumber(1234)).toBe(undefined);
  expect(id(chartID(1234))).toBe(undefined);
});

test("share origin is exact, even for a pasted message with a nested URL", () => {
  const host = ["example.com"];
  expect(shareURL("分享《曲库》https://example.com/a。", host)?.pathname).toBe("/a");
  for (const bad of [
    "https://example.com.evil.invalid/a", "https://example.com@bad.invalid/a",
    "https://evil.invalid/?goto=https://example.com/a", "https://user@example.com/a",
    "https://example.com:99/a", "https://example.com/a/../b", "https://example.com/%2e%2e/a",
    "https://example.com/\\evil.invalid", "xxxhttps://example.com/a", "file:///ss",
    "https://example.com/" + "x".repeat(4096),
  ]) expect(shareURL(bad, host)).toBe(undefined);
});

test("normalize highlighted and multiline results without treating markup as code", () => {
  expect(text(" <em>光</em> &amp; 风\u0000声 \n")).toBe("光 & 风 声");
  expect(text("a".repeat(500)).length).toBe(256);
  expect(text({ url: "never" })).toBe("");
});

test("bounded JSON accepts metadata served as text/html, with encoding and no ambient identity", async () => {
  let called = false;
  const client = new CatalogClient(() => true, async (url, options) => {
    called = options.method === "GET" && options.credentials === "omit" && options.cache === "no-store"
      && options.redirect === "manual" && new URL(url).searchParams.get("q") === "早春 & 天空 + 1";
    return new Response('{"ok":true}', { headers: { "Content-Type": "text/html; charset=utf-8" } });
  });
  expect((await client.get(endpoint, { q: "早春 & 天空 + 1" }, signal())).ok).toBe(true);
  expect(called).toBe(true);
  client.dispose();
});

test("reject a non-JSON page, a redirect, oversized replies and unexpected media", async () => {
  for (const response of [
    new Response("<html>login</html>"), new Response("[]"), new Response("null"),
    new Response("{}", { status: 302, headers: { Location: "https://example.invalid/next" } }),
    new Response("{}", { headers: { "Content-Type": "audio/mpeg" } }),
    new Response("{}", { headers: { "Content-Length": "5555555" } }),
    new Response(" ".repeat(2 * 1024 * 1024 + 1) + "{}"),
  ]) {
    let calls = 0;
    const client = new CatalogClient(() => true, async () => { calls++; return response; });
    expect(await rejected(client.get(endpoint, {}, signal())) instanceof CatalogError).toBe(true);
    expect(calls).toBe(1);
  }
});

test("localized errors never expose network exceptions, remote error bodies, or query strings", async () => {
  for (const status of [0, 401, 403, 404, 429, 503, 500]) {
    const client = new CatalogClient(() => true, async () => {
      if (!status) throw new Error("private-value");
      return new Response("private-value", { status });
    });
    const error = await rejected(client.get(endpoint, { key: "private-value" }, signal()));
    const safe = describe(error);
    expect(!!safe && !safe.includes("private-value")).toBe(true);
  }
  expect(describe(new Error("private-value"))).toBe(undefined);
});

test("no request when inactive or already cancelled, caller cancellation propagates", async () => {
  let online = false, calls = 0;
  const client = new CatalogClient(() => online, async () => { calls++; return new Response("{}"); });
  await rejected(client.get(endpoint, {}, signal()));
  online = true;
  const cancelled = new AbortController();
  const reason = new Error("user cancelled");
  cancelled.abort(reason);
  expect(await rejected(client.get(endpoint, {}, cancelled.signal))).toBe(reason);
  expect(calls).toBe(0);
});

test("deactivation cancels pending work, excludes its late results and permits reactivation", async () => {
  let late: ((value: Response) => void) | undefined;
  let seen: AbortSignal | undefined;
  const client = new CatalogClient(() => true, async (_url, init) => {
    if (seen) return new Response('{"ok":true}');
    seen = init.signal!;
    return new Promise<Response>(done => { late = done; });
  });
  const first = client.get(endpoint, {}, signal());
  client.cancelAll();
  client.cancelAll();
  expect(seen?.aborted).toBe(true);
  late!(new Response('{"leak":true}'));
  expect(await rejected(first) instanceof CatalogError).toBe(true);
  expect((await client.get(endpoint, {}, signal())).ok).toBe(true);
  client.dispose();
  expect(await rejected(client.get(endpoint, {}, signal())) instanceof CatalogError).toBe(true);
});

test("a stalled response is cancelled once at the timeout", async () => {
  let aborts = 0;
  const client = new CatalogClient(() => true, (_, init) => new Promise((_, reject) => {
    init.signal!.addEventListener("abort", () => { aborts++; reject(new Error("late")); }, { once: true });
  }), 5);
  const error = await rejected(client.get(endpoint, {}, signal()));
  expect(describe(error)?.includes("超时")).toBe(true);
  expect(aborts).toBe(1);
});

test("the host can distinguish restrictions, limits and bad data without provider diagnostics", () => {
  expect(new CatalogError("denied").reason).toBe("denied");
  expect(new CatalogError("busy").reason).toBe("limit");
  expect(new CatalogError("invalid").reason).toBe("format");
  expect(new CatalogError("offline").reason).toBe("offline");
  expect(new CatalogError("missing").reason).toBe("unavailable");
});
