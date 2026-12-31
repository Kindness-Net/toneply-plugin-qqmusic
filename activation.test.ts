import { expect, test } from "nsh/test";
import activate from "./Plugin";
import type { MusicSource } from "./source";

test("activation is lazy, offline access is blocked, cleanup fully detaches the provider", async () => {
  let enabled = false, requests = 0, removed = 0;
  let registered: MusicSource | undefined;
  const saved = globalThis.fetch;
  globalThis.fetch = async () => { requests++; return new Response("{}"); };
  try {
    const uninstall = activate({
      register(item) { registered = item; return () => { removed++; }; },
      online(key) { return enabled && key === "qqmusic"; },
    });
    const provider = registered!;
    expect(provider.key).toBe("qqmusic");
    expect(provider.playback).toBe("catalog");
    expect(provider.externalLinks).toBe(true);
    expect(requests).toBe(0);
    const call = () => provider.catalog.charts(new AbortController().signal).catch(() => []);
    await call();
    expect(requests).toBe(0);
    enabled = true;
    await call();
    expect(requests).toBe(1);
    enabled = false;
    provider.deactivate?.();
    provider.deactivate?.();
    await call();
    expect(requests).toBe(1);
    enabled = true;
    await call();
    expect(requests).toBe(2);
    uninstall();
    uninstall();
    expect(removed).toBe(1);
    await call();
    expect(requests).toBe(2);
  } finally { globalThis.fetch = saved; }
});

test("100 rapid switches leave no active requests or deadline timers", async () => {
  let current = false, calls = 0, cancelled = 0;
  let registered: MusicSource | undefined;
  const savedFetch = globalThis.fetch, schedule = globalThis.setTimeout, cancel = globalThis.clearTimeout;
  const timers = new Set<number>();
  globalThis.setTimeout = (handler, timeout, ...args) => {
    const timer = schedule(handler, timeout, ...args);
    timers.add(timer);
    return timer;
  };
  globalThis.clearTimeout = (timer) => {
    if (timer !== undefined) timers.delete(timer);
    cancel(timer);
  };
  globalThis.fetch = (_url, init) => new Promise<Response>((_, reject) => {
    calls++;
    init!.signal!.addEventListener("abort", () => {
      cancelled++;
      reject(new Error("aborted test request"));
    }, { once: true });
  });
  try {
    const cleanup = activate({
      register(item) { registered = item; return () => { registered = undefined; }; },
      online: () => current,
    });
    const provider = registered!;
    const signal = new AbortController().signal;
    for (let i = 0; i < 100; i++) {
      current = true;
      const ongoing = provider.catalog.charts(signal).then(() => true, () => false);
      expect(timers.size).toBe(1);
      current = false;
      provider.deactivate?.();
      expect(timers.size).toBe(0);
      expect(await ongoing).toBe(false);
      await provider.catalog.charts(signal).catch(() => {});
      expect(calls).toBe(i + 1);
    }
    current = true;
    const last = provider.catalog.charts(signal).then(() => true, () => false);
    cleanup();
    expect(await last).toBe(false);
    expect(calls).toBe(101);
    expect(cancelled).toBe(101);
    expect(timers.size).toBe(0);
  } finally {
    globalThis.fetch = savedFetch;
    globalThis.setTimeout = schedule;
    globalThis.clearTimeout = cancel;
    for (const timer of timers) cancel(timer);
  }
});
