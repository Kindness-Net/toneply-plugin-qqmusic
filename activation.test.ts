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
      runtime: "sources", services() { throw new Error("Unexpected service access"); },
      settingsOpen: () => false, changed() {},
      register(item) { registered = item; return () => { removed++; }; },
      online(key) { return enabled && key === "qqmusic"; },
    });
    const provider = registered!;
    expect(provider.key).toBe("qqmusic");
    expect(provider.runtime).toBe("sources");
    expect(typeof provider.resolve).toBe("function");
    expect(provider.qualities?.map(q => q.id)).toEqual(["standard", "high", "lossless"]);
    expect(typeof provider.lyrics).toBe("function");
    expect(typeof provider.findLyrics).toBe("function");
    expect(provider.account?.status()).toBe("disconnected");
    expect(provider.account?.connected()).toBe(false);
    expect(typeof provider.settings).toBe("function");
    expect(await provider.actions?.profile?.({}, new AbortController().signal)).toBeNull();
    expect(provider.url?.("album", 42)).toBeDefined();
    expect(typeof provider.catalog?.suggest).toBe("function");
    expect(requests).toBe(0);
    const call = () => provider.catalog!.charts!(new AbortController().signal).catch(() => []);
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
      runtime: "sources", services() { throw new Error("Unexpected service access"); },
      settingsOpen: () => false, changed() {},
      register(item) { registered = item; return () => { registered = undefined; }; },
      online: () => current,
    });
    const provider = registered!;
    const signal = new AbortController().signal;
    for (let i = 0; i < 100; i++) {
      current = true;
      const ongoing = provider.catalog!.charts!(signal).then(() => true, () => false);
      expect(timers.size).toBe(1);
      current = false;
      provider.deactivate?.();
      expect(timers.size).toBe(0);
      expect(await ongoing).toBe(false);
      await provider.catalog!.charts!(signal).catch(() => {});
      expect(calls).toBe(i + 1);
    }
    current = true;
    const last = provider.catalog!.charts!(signal).then(() => true, () => false);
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

test("the source runtime guards registration before creating a provider", () => {
  let count = 0;
  expect(() => activate({
    runtime: "unknown" as "sources",
    register() { count++; return () => {}; },
    online: () => false, settingsOpen: () => false, changed() {},
    services() { throw new Error("Unexpected service access"); },
  })).toThrow();
  expect(count).toBe(0);
});

test("each localized navigation entry reads a single public catalog feed and labels the source", async () => {
  let provider!: MusicSource;
  const saved = globalThis.fetch;
  const calls: URL[] = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    calls.push(url);
    const method = JSON.parse(url.searchParams.get("data")!).req.method;
    const data = method === "GetAll"
      ? { group: [
        { groupName: "官方", toplist: [{ topId: 92, recType: 10005, title: "人气榜" }] },
        { groupName: "全球榜", toplist: [{ topId: 93, recType: 10005, title: "示例全球榜" }] },
      ] }
      : method === "GetSingerListIndex" ? { singerlist: [
        { singer_id: 12, singer_mid: "0000TestSinger", singer_name: "测试歌手", other_name: "private" },
        { singer_id: 12, singer_mid: "0000OtherToken", singer_name: "重复项" },
        { singer_id: 0, singer_name: "无效项" },
      ] }
      : method === "GetRecommendFeed" ? { List: [{ Playlist: { basic: { tid: "94", title: "精选", metadata: "private" } } }] }
      : { v_hot: [{ content_id: 91, title: "来自目录", internal: "private" }] };
    return Response.json({ code: 0, req: { code: 0, data } });
  };
  const cleanup = activate({
    runtime: "sources", services() { throw new Error("Unexpected service access"); },
    register(value) { provider = value; return () => {}; },
    online: key => key === "qqmusic", settingsOpen: () => false, changed() {},
  });
  try {
    expect(provider.permissions?.network?.map(rule => [rule.host, rule.pathPrefix, ...rule.methods]))
      .toEqual([["y.gtimg.cn","/music/","GET"],["qpic.y.qq.com","/music_cover/","GET"]]);
    expect(typeof provider.findCover).toBe("function");
    expect(provider.shareHosts).toEqual(["y.qq.com","i.y.qq.com","m.y.qq.com"]);
    expect(Object.keys(provider.actions!).sort()).toEqual([
      "fm", "stations", "stationNext",
      ...["comments", "home", "profile", "signOut"], "playlists", "playlist", "liked", "like",
      "createPlaylist", "renamePlaylist", "deletePlaylist", "addToPlaylist", "removeFromPlaylist",
      "savedAlbums", "saveAlbum",
    ].sort());
    expect(provider.locales?.en.home).toBeDefined();
    const home = provider.actions!.home!;
    const signal = new AbortController().signal;
    for (const page of [undefined, ...provider.pages!]) {
      const before = calls.length;
      const content = await home({ page: page?.id }, signal);
      expect(calls.length).toBe(before + 1);
      if (page) {
        expect(content.title).toBe(page.title);
        expect(provider.locales?.en["page." + page.id]).toBeDefined();
      }
      const lists = content.sections.flatMap(section => section.lists ?? []);
      expect(lists.length).toBe(1);
      expect(lists[0].source).toBe(provider.key);
      if (page?.id === "artists") {
        expect(lists[0]).toMatchObject({ kind: "artist", id: 12, title: "测试歌手" });
        expect(lists[0].artwork).toContain("0000TestSinger");
        expect(provider.url!("artist", 12)).toContain("0000TestSinger");
      }
      expect(JSON.stringify(content)).not.toContain("private");
    }
    const stopped = new AbortController();
    stopped.abort();
    await expect(home({}, stopped.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(await home({ page: "unknown" }, signal).then(() => true, () => false)).toBe(false);
    expect(calls.map(url => JSON.parse(url.searchParams.get("data")!).req.method))
      .toEqual(["get_hot_recommend", "GetRecommendFeed", "GetSingerListIndex", "GetAll", "GetAll"]);
    cleanup();
    const count = calls.length;
    expect(await home({}, signal).then(() => true, () => false)).toBe(false);
    expect(calls.length).toBe(count);
  } finally { cleanup(); globalThis.fetch = saved; }
});
