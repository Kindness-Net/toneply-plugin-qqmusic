import { expect, test } from "nsh/test";
import { client } from "./client";
import { Service, ServiceError } from "./service";
import type { Row } from "./transport";

const env = { online: () => true, settingsOpen: () => true, changed() {} };
const key = "00TestCase0001";
const signal = () => new AbortController().signal;
const why = (e: unknown) => e instanceof ServiceError ? e.reason : "other";
const song = { mid: key, id: 71, title: "测试曲目", interval: 10 };
const own = { tid: 27, dirId: 14, dirName: "测试", uin: 122 };
function setup(reply: (method: string, input: Row) => Row) {
  return new Service(env, job => ({ ...client(job),
    signIn(channel) { return { uid: "122", name: "A", channel, publicID: "public", ticket: "test" }; },
  }), async (_, init) => {
    if (init?.method !== "POST" || !new Headers(init.headers).has("cookie")) throw Error("unauthenticated");
    const { req_0, comm } = JSON.parse(String(init.body));
    if (comm.qq !== "122") throw Error("wrong user");
    const data = reply(req_0.method, req_0.param);
    return new Response(JSON.stringify({ code: 0, req_0: { code: 0, data } }));
  });
}

test("public, system and editable folders stay distinct across cloud pages", async () => {
  const offsets: number[] = [];
  const service = setup((method, params) => {
    if (method === "GetPlaylistByUin") return { v_playlist: [own, { ...own, tid: 44, dirId: 201 }] };
    if (method === "CgiGetPlaylistFavInfo") {
      offsets.push(Number(params.offset));
      return { v_list: [{ tid: params.offset ? 76 : 75, title: "保存" }], hasmore: !params.offset };
    }
    if (method === "CgiGetDiss") return { songlist: [{ ...song, mid: params.song_begin ? "00TestCase0002" : key }],
      dirinfo: { tid: 27 }, total_song_num: 2, hasmore: !params.song_begin };
    throw Error("wrong request");
  });
  await service.startScan("qq");
  const entries = await service.call("playlists", {}, signal()) as Row[];
  expect(entries.map(item => [item.id, item.mine, item.fixed])).toEqual([
    ["27", true, false], ["44", true, true], ["75", false, true], ["76", false, true],
  ]);
  expect(offsets).toEqual([0, 1]);
  const page = await service.call("playlist", { id: "27" }, signal()) as { tracks: Row[] };
  expect(page.tracks.map(t => t.id)).toEqual([key, "00TestCase0002"]);
});

test("a different directory or an unconfirmed mutation cannot be reported as success", async () => {
  let writes = 0;
  let current = own;
  const service = setup(method => {
    if (method === "GetPlaylistByUin") return { v_playlist: [current] };
    if (method === "get_song_detail_yqq") return { track_info: song };
    if (method === "AddSonglist") { writes++; return { retCode: 0, result: { dirId: 77, tid: 27 } }; }
    throw Error("not expected");
  });
  await service.startScan("qq");
  const add = () => service.call("addToPlaylist", { id: "27", trackIds: [key] }, signal()).catch(why);
  expect(await add()).toBe("unmatched");
  current = { ...own, uin: 125 };
  expect(await add()).toBe("denied");
  expect(writes).toBe(1);
});

test("liked songs and saved albums read back every change and skip redundant writes", async () => {
  const writes: string[] = [];
  let songFlag = false, albumFlag = false, confirm = true;
  const service = setup((method, params) => {
    if (method === "IsSongFanByMid") return { m_fan: { [key]: songFlag } };
    if (method === "IsAlbumFan") return { m_fan: { [key]: albumFlag } };
    if (method === "get_song_detail_yqq") return { track_info: song };
    writes.push(method);
    if (method === "AddSonglist" || method === "DelSonglist") {
      if (params.dirId !== 201) throw Error("wrong list");
      if (confirm) songFlag = method === "AddSonglist";
      return { retCode: 0, result: { dirId: 201 } };
    }
    albumFlag = method === "FavAlbum";
    return { result: 0, v_failedAlbumId: [], v_failedAlbumMid: [] };
  });
  await service.startScan("qq");
  for (const on of [true, true, false]) {
    await service.call("like", { id: key, on }, signal());
    await service.call("saveAlbum", { id: key, on }, signal());
  }
  expect(writes).toEqual(["AddSonglist", "FavAlbum", "DelSonglist", "CancelFavAlbum"]);
  confirm = false;
  expect(await service.call("like", { id: key, on: true }, signal()).catch(why)).toBe("unmatched");
  expect(writes.length).toBe(5);
});

test("directory edits preserve metadata and require the post-write state", async () => {
  let present = false, name = "测试";
  const calls: string[] = [];
  const service = setup((method, params) => {
    if (method === "GetPlaylistByUin") return { v_playlist: present ? [{ ...own, dirName: name }] : [] };
    if (method === "uniform_get_Dissinfo") return { dirinfo: {
      dirid: 14, title: name, desc: "保留", picurl: "", picurl2: "", tag: [{ id: 1 }], dir_show: 1,
    } };
    if (method === "AddPlaylist") present = true;
    else if (method === "DelPlaylist") present = false;
    else if (method === "EditPlaylist") {
      if (params.dirNewDesc !== "保留" || params.dirNewtaglist !== "1" || params.dirShow !== 1) throw Error("lost data");
      name = String(params.dirNewName);
    } else throw Error("invalid");
    calls.push(method);
    return { retCode: 0, result: { dirId: 14, tid: 27, updateTime: 0 } };
  });
  await service.startScan("qq");
  await service.call("createPlaylist", { name }, signal());
  await service.call("renamePlaylist", { id: "27", name: "本地" }, signal());
  await service.call("deletePlaylist", { id: "27" }, signal());
  expect(calls).toEqual(["AddPlaylist", "EditPlaylist", "DelPlaylist"]);
});
