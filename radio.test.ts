import { client } from "./client";
import { expect, test } from "nsh/test";
import { daily, radio } from "./radio";
import { Service, ServiceError } from "./service";

const env = { online: () => true, settingsOpen: () => true, changed() {} };
const signal = () => new AbortController().signal;
const reason = (err: unknown) => err instanceof ServiceError ? err.reason : "unexpected";
const personal = "personal-fm";

test("the plugin lists stations offline and rejects unrelated station IDs", async () => {
  let calls = 0;
  const service = new Service(env, undefined, async () => { calls++; throw Error("offline"); });
  const api = radio(service);
  const data = await api.stations!({ offset: 0 }, signal());
  expect(data.rows.map(item => item.id)).toEqual([personal]);
  expect(await api.stationNext!({ id: "__proto__" }, signal()).catch(reason)).toBe("unavailable");
  expect(await daily(service, signal()).catch(reason)).toBe("signIn");
  expect(await api.fm!({}, signal()).catch(reason)).toBe("signIn");
  expect(calls).toBe(0);
});

test("daily and FM only pull the requested shelf with source-specific recording IDs", async () => {
  const calls: string[] = [];
  const tracks = Array.from({ length: 101 }, (_, i) => ({
    name: "记录 " + i, id: String(i).padStart(14, "b"), duration: 32000,
  }));
  const service = new Service(env, () => ({
    signIn(channel) { return { channel, uid: "123", ticket: "fixture", name: "测试" }; },
    daily() { calls.push("daily"); return [...tracks, tracks[0]]; },
    stationNext({ id }) { calls.push(String(id)); return [tracks[9], tracks[9], tracks[1]]; }
  }), async () => { throw Error("unexpected network"); });
  await service.startScan("qq");
  expect(calls).toEqual([]);
  const home = await daily(service, signal());
  expect(home.sections.map(s => s.tracks!.length)).toEqual([100, 1]);
  const api = radio(service);
  const fm = await api.fm!({}, signal());
  expect(fm.map(t => t.id)).toEqual([9, 1].map(i => "qqmusic-open:" + tracks[i].id));
  await api.stationNext!({ id: personal }, signal());
  expect(calls).toEqual(["daily", personal, personal]);
  service.disconnect();
  expect(await daily(service, signal()).catch(reason)).toBe("signIn");
});

test("daily shelves are date-bound and a failed recommendation never starts a radio request", async () => {
  const calls: string[] = [];
  let stale = false;
  const track = { mid: "00TestCase0001", title: "合成数据", singer: [{ name: "测试" }] };
  const service = new Service(env, job => ({
    ...client(job), signIn(channel) { return { uid: "101", ticket: "local", name: "A", channel }; },
  }), async (_, init) => {
    const { method, param } = JSON.parse(String(init?.body)).req_0;
    calls.push(method);
    const card = { type: 500, subtype: 510, jumptype: 10014, id: 37,
      time: Math.floor(Date.now() / 1000) - (stale ? 86400 : 0) };
    const data = method === "get_recommend_feed"
      ? { retcode: 0, v_shelf: [{ v_niche: [{ v_card: [{ ...card, subtype: 0 }, card] }] }] }
      : method === "CgiGetDiss" && param.disstid === 37 ? { songlist: [track] }
      : method === "get_radio_track" && param.id === 99 ? { tracks: [track] } : {};
    return new Response(JSON.stringify({ code: 0, req_0: { code: 0, data } }));
  });
  await service.startScan("qq");
  expect((await daily(service, signal())).sections[0].tracks?.[0].title).toBe("合成数据");
  stale = true;
  expect(await daily(service, signal()).catch(reason)).toBe("unavailable");
  expect(calls).toEqual(["get_recommend_feed", "CgiGetDiss", "get_recommend_feed"]);
  expect((await radio(service).fm!({}, signal()))[0].artist).toBe("测试");
  expect(calls.at(-1)).toBe("get_radio_track");
});
