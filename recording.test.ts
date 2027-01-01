import { client } from "./client";
import { expect, test } from "nsh/test";
import { QQCatalog as Catalog } from "./catalog";
import { Recordings, trackFrom, streamFrom, timedDocument } from "./recording";
import { Service, ServiceError } from "./service";
import { CatalogClient } from "./transport";

const code = "0000TestMid123";
const origin = "https://isure.stream.qqmusic.qq.com";
const source = "qqmusic";
const track = trackFrom({
  id: code, name: "测试音频", artists: [{ name: "甲" }, { name: "乙" }], duration: 128500,
  album: { id: "141", name: "测试集", imageUrl: "https://example.com/private?x=1" },
  url: origin + "/unused", request: "private",
});
const environment = { online: () => true, settingsOpen: () => true, changed() {} };
const signal = () => new AbortController().signal;
const fail = (err: unknown) => err instanceof ServiceError ? err.reason : "other";
const unused = async () => { throw Error("unexpected request"); };
const unusedCatalog = () => new Catalog(new CatalogClient(() => true, unused));

test("portable recording IDs contain no account, artwork query or playback URL", async () => {
  expect(track.id).toBe(source + "-open:" + code);
  expect(track.duration).toBe(128.5);
  expect(track.artist).toBe("甲 / 乙");
  expect(JSON.stringify(track).includes("private")).toBe(false);
  expect(JSON.stringify(track).includes(origin)).toBe(false);
  const r = new Recordings(new Service(environment, undefined, unused), unusedCatalog());
  expect(await r.key(track, signal())).toBe(code);
  for (const key of ["foreign-open:" + code, source + "-open:foo", track.id + "?url=bad", "local:77"]) {
    expect(await r.key(key, signal()).catch(fail)).toBe("unmatched");
  }
});

test("a saved public edition can recover its exact reference with no title matching", async () => {
  let mismatch = false, calls = 0;
  const catalog = new Catalog(new CatalogClient(() => true, async url => {
    calls++;
    const number = mismatch ? 78 : 77;
    const body = JSON.parse(new URL(url).searchParams.get("data")!);
    expect(body.req.method).toBe("get_song_detail_yqq");
    return new Response(JSON.stringify({ code: 0, req: { code: 0, data: {
      track_info: { mid: code, id: number, title: "测试音频", interval: 129 },
    } } }));
  }));
  const recording = new Recordings(new Service(environment, undefined, unused), catalog);
  const saved = { ...track, id: source + ":77", albumID: 141 };
  expect(await recording.key(saved, signal())).toBe(code);
  expect(await recording.key(saved, signal())).toBe(code);
  expect(calls).toBe(1);
  catalog.clear();
  mismatch = true;
  expect(await recording.key(saved, signal()).then(() => "wrong version", () => "blocked")).toBe("blocked");
  expect(calls).toBe(2);
});

test("the player receives only the selected quality from an HTTPS provider CDN", async () => {
  const actual = { url: origin.replace("https:", "http:") + "/audio.ogg", quality: "high", type: "ogg", bitRate: 320 };
  expect(streamFrom(actual, "high")).toEqual({ url: origin + "/audio.ogg", format: "ogg", quality: "high", bitrate: 320000 });
  expect(() => streamFrom(actual, "lossless")).toThrow();
  expect(() => streamFrom({ ...actual, quality: "lossless" }, "lossless")).toThrow();
  for (const url of ["file:///tmp", "https://unrelated.example/path", origin + ".invalid/a", origin + ":9443/a",
    origin.replace("//", "//person@") + "/a", origin + "/a#fragment"]) {
    expect(() => streamFrom({ ...actual, url }, "high")).toThrow();
  }
  const sent: unknown[] = [];
  const service = new Service(environment, () => ({
    signIn(channel) { return { channel, uid: "123", ticket: "fixture", name: "测试" }; },
    stream(input: unknown) { sent.push(input); return { url: origin + "/audio.flac", type: "flac", quality: "lossless" }; }
  }), unused);
  const recordings = new Recordings(service, unusedCatalog());
  expect(await recordings.resolve(track, signal(), "lossless").catch(fail)).toBe("signIn");
  await service.startScan("qq");
  expect((await recordings.resolve(track, signal(), "lossless")).format).toBe("flac");
  expect(await recordings.resolve(track, signal(), "standard").catch(fail)).toBe("unavailable");
  expect(await recordings.resolve(track, signal(), "bogus").catch(fail)).toBe("unavailable");
  expect(sent).toEqual([{ id: code, quality: "lossless" }, { id: code, quality: "standard" }]);
});

test("the platform API requests one rendition and respects a refusal", async () => {
  const calls: string[] = [];
  let denied = false;
  const service = new Service(environment, undefined, async (url, options) => {
    const method = JSON.parse(String(options?.body)).req_0.method as string;
    calls.push(method);
    const data = method === "get_song_detail_yqq" ? { track_info: { mid: code, file: {} } } :
      { midurlinfo: denied ? [] : [{ songmid: code, purl: "/mock.mp3" }], sip: [origin + "/"] };
    return new Response(JSON.stringify({ code: 0, req_0: { code: 0, data } }));
  });
  const recordings = new Recordings(service, unusedCatalog());
  const stream = await recordings.resolve(track, signal(), "standard");
  expect(stream.url).toBe(origin + "/mock.mp3");
  expect(stream.quality).toBe("standard");
  denied = true;
  expect(await recordings.resolve(track, signal(), "standard").catch(fail)).toBe("signIn");
  expect(calls.length).toBe(4);
  expect(calls[0]).toBe("get_song_detail_yqq");
  expect(calls.slice(0, 2)).toEqual(calls.slice(2));
});

test("word timing, gaps, translations and ordinary LRC stay in track seconds", () => {
  const doc = timedDocument({ lines: [
    { start: 1230, end: 2310, text: "a b", translation: "甲乙", words: [
      { start: 1230, end: 1570, text: "a " }, { start: 1650, end: 2310, text: "b" },
    ] },
    { start: 2800, end: 3200, text: "c", words: [{ start: 5000, end: 5500, text: "c" }] },
  ] })!;
  expect(doc.index(1.22)).toBe(-1);
  expect(doc.index(1.23)).toBe(0);
  expect(doc.nextBoundary(1.4)).toBe(1.57);
  expect(doc.lines[0].translation).toBe("甲乙");
  expect(doc.index(2.31)).toBe(-1);
  expect(doc.lines[1].words).toEqual([]);
  expect(timedDocument({ lrc: "[00:01.00]a", translation: "[00:01.00]甲" })?.lines[0].translation).toBe("甲");
  expect(timedDocument({ lines: [{ start: -1, end: 1, text: "invalid" }] })).toBeUndefined();
});

test("account playback emits just one requested file and rejects downgraded replies", async () => {
  const names: string[] = [];
  let bad = false;
  const service = new Service(environment, job => ({ ...client(job),
    signIn(channel) { return { channel, uid: "101", ticket: "local", name: "A" }; },
  }), async (_, options) => {
    const body = JSON.parse(String(options?.body));
    const req = body.req_0;
    if (body.comm.qq !== "101" || !new Headers(options?.headers).has("cookie")) throw Error("guest");
    const reply = (data: unknown) => new Response(JSON.stringify({ code: 0, req_0: { code: 0, data } }));
    if (req.method === "get_song_detail_yqq") return reply({ track_info: { mid: code, file: { media_mid: code } } });
    if (req.method !== "UrlGetVkey" || req.param.filename.length !== 1) throw Error("unexpected request");
    const file = req.param.filename[0];
    names.push(file);
    return reply({ midurlinfo: [{ songmid: code, purl: bad ? "/M500other.mp3" : "/" + file }], sip: [origin + "/"] });
  });
  await service.startScan("qq");
  const api = new Recordings(service, unusedCatalog());
  expect((await api.resolve(track, signal(), "lossless")).format).toBe("flac");
  expect((await api.resolve(track, signal(), "high")).bitrate).toBe(320000);
  bad = true;
  expect(await api.resolve(track, signal(), "high").catch(fail)).toBe("unavailable");
  expect(names).toEqual(["F000" + code + code + ".flac", ...Array(2).fill("M800" + code + code + ".mp3")]);
});
test("plain UTF-8, Base64 and XML time fields stay bound to the requested recording", async () => {
  let n = 0;
  const service = new Service(environment, undefined, async (_, options) => {
    const { param } = JSON.parse(String(options?.body)).req_0;
    if (param.crypt !== 0 || param.songMID !== code || param.qrc !== 1) throw Error("wrong request");
    const data = [
      { songMID: code, lyric: '<Lyric_1 LyricContent="[1000,750]a(1000,400)b(1400,350)" />', trans: btoa("[00:01.00]test") },
      { songMID: code, lyric: btoa("[00:00.25]z") },
      { songMID: "mismatch", lyric: "[00:00.25]z" },
      { songMID: code, crypt: 1, lyric: "redacted" },
    ][n++];
    return new Response(JSON.stringify({ code: 0, req_0: { code: 0, data } }));
  });
  const api = new Recordings(service, unusedCatalog());
  const doc = (await api.lyrics(track, signal()))!;
  expect(doc.lines[0].words[1]).toEqual({ start: 1.4, end: 1.75, text: "b" });
  expect(doc.lines[0].translation).toBe("test");
  expect((await api.lyrics(track, signal()))?.lines[0].start).toBe(0.25);
  expect(await api.lyrics(track, signal()).catch(fail)).toBe("unmatched");
  expect(await api.lyrics(track, signal()).catch(fail)).toBe("unavailable");
  expect(n).toBe(4);
});
