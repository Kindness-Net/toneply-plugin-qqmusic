import { expect, test } from "nsh/test";
import { QQCatalog } from "./catalog";
import { CatalogClient, CatalogError, chartID, type Row } from "./transport";
import type { CollectionRef } from "./source";

const signal = () => new AbortController().signal;
const songMID = "000000TestSong", singerMID = "0000TestSinger", albumMID = "00000TestAlbum";
const album: CollectionRef = { id: 301, kind: "album", title: "示例专辑", subtitle: "", count: 0 };
const singer = { name: "林甲", id: 102, mid: singerMID };
const item = {
  id: 77, mid: songMID, title: "一隅", interval: 207, file: { media_mid: "private" },
  singer: [singer, { name: "乙", id: 212 }], album: { id: 301, mid: albumMID, name: "风" },
  stream: "https://invalid.example/secret", account: "private",
};
const rank = { topId: 456, title: "测试榜", totalNum: 150, song: [{ title: "夏", singerName: "甲" }] };
const list = { content_id: 456, title: "夏夜", cover: "http://qpic.y.qq.com/music_cover/Ab_c-d/600?from=secret" };
const placeholder = { id: 77, mid: songMID, name: "预览", singer: "林甲" };
const success = (data: Row) => ({ code: 0, data });
const envelope = (data: Row) => ({ code: 0, req: success(data) });
const suggestions = (kind: string, itemlist: Row[]) => success({ [kind]: { itemlist } });
type Request = { method: string; module: string; param: Row };
function setup(respond: (url: URL, body: Record<string, Request>) => unknown) {
  const calls: URL[] = [];
  const client = new CatalogClient(() => true, async url => {
    const address = new URL(url);
    calls.push(address);
    const body = JSON.parse(address.searchParams.get("data") ?? "{}");
    return new Response(JSON.stringify(respond(address, body)), { headers: { "content-type": "application/json" } });
  });
  return { client, catalog: new QQCatalog(client), calls };
}
async function fails(job: Promise<unknown>) {
  const error = await job.then(() => null, reason => reason);
  expect(error instanceof CatalogError).toBe(true);
}

test("ranks and playlists with the same number use distinct IDs, methods and numeric parameters", async () => {
  const params: Row[] = [];
  const { catalog } = setup((_url, { req }) => {
    if (req.method === "GetAll") return envelope({ group: [{ toplist: [rank, rank] }] });
    if (req.method === "get_hot_recommend") return envelope({ v_hot: [list, list, { content_id: 0 }] });
    params.push(req.param);
    return req.method === "GetDetail" ? envelope({ data: rank, songInfoList: [item] })
      : envelope({ code: 0, dirinfo: { id: 456, title: list.title }, songlist: [item] });
  });
  const charts = await catalog.charts(signal());
  const picks = await catalog.recommendations(20, undefined, signal());
  expect(charts.length).toBe(1);
  expect(charts[0].id).toBe(chartID(456));
  expect(charts[0].leader).toBe("夏 · 甲");
  expect(picks.length).toBe(1);
  expect(picks[0].id).toBe(456);
  expect(picks[0].artwork).toBe("https://qpic.y.qq.com/music_cover/Ab_c-d/600");
  await catalog.songs(charts[0], signal());
  await catalog.songs(picks[0], signal());
  expect(params.map(value => value.topid ?? value.disstid)).toEqual([456,456]);
  expect(params[0].num).toBe(100);
  expect(params[1].song_num).toBe(100);
});

test("song suggestions arrive first with one bounded detail batch and stable ordering", async () => {
  let batch: number[] = [], preview = "";
  const { catalog, calls } = setup((url, body) => {
    if (url.host === "c.y.qq.com") return suggestions("song", Array.from({ length: 10 }, (_, i) => ({ ...placeholder, id: i + 77 })));
    batch = Object.keys(body).filter(k => /^r\d+$/.test(k)).map(k => Number(body[k].param.song_id));
    return { code: 0, r0: success({ track_info: item }), r1: { code: 2001 }, r2: success({ track_info: item }) };
  });
  const result = await catalog.searchSongs(" 春 & 夏 ",0,10,signal(), values => { preview = values[0].title; });
  expect(calls.length).toBe(2);
  expect(calls[0].searchParams.get("key")).toBe("春 & 夏");
  expect(calls[1].host).toBe("u.y.qq.com");
  expect(batch).toEqual([77,78,79,80,81,82]);
  expect(preview).toBe("预览");
  expect(result.length).toBe(10);
  expect(result[0].title).toBe("一隅");
  expect(result[0].artist).toBe("林甲 / 乙");
  expect(result[0].duration).toBe(207);
  expect(result[0].albumID).toBe(301);
  expect(result[0].artwork).toBe("https://y.gtimg.cn/music/photo_new/T002R300x300M000" + albumMID + ".jpg");
  expect(result[1].title).toBe("预览");
  expect(result[2].id).toBe("qqmusic:79");
  expect(/private|secret|media_mid|stream|account/.test(JSON.stringify(result))).toBe(false);
});

test("public playlist filtering stays local and no query reaches the editorial feed", async () => {
  const { catalog, calls } = setup(() => envelope({ v_hot: [list, { ...list, content_id: 457, title: "山海" }] }));
  const found = await catalog.searchCollections("夏夜","playlist",0,20,signal());
  expect(found.map(row => row.id)).toEqual([456]);
  expect(decodeURIComponent(calls[0].href).includes("夏夜")).toBe(false);
  expect(await catalog.searchCollections("","playlist",0,20,signal())).toEqual([]);
  expect(await catalog.searchSongs("词",30,10,signal())).toEqual([]);
  expect(calls.length).toBe(1);
});

test("guest restrictions on enrichment preserve suggestions but restrictions on search are reported", async () => {
  const { catalog } = setup(url => url.host === "c.y.qq.com" ? suggestions("song", [placeholder]) : { code: 2001 });
  expect((await catalog.searchSongs("山",0,20,signal()))[0].title).toBe("预览");
  const blocked = setup(() => ({ code: 2001, message: "private" })).catalog;
  const error = await blocked.searchSongs("海",0,20,signal()).catch(reason => reason);
  expect(blocked.describe(error)?.includes("游客")).toBe(true);
});

test("deactivation from the partial callback cannot trigger enrichment after rapid re-enable", async () => {
  const { client, catalog, calls } = setup(() => suggestions("song", [placeholder]));
  await fails(catalog.searchSongs("春",0,10,signal(), () => { client.cancelAll(); catalog.clear(); }));
  expect(calls.length).toBe(1);
  expect(catalog.url("song", 77)?.endsWith("/77")).toBe(true);
});

test("album and singer suggestions use separate namespaces and detail request types", async () => {
  const methods: string[] = [];
  const { catalog } = setup((url, { req }) => {
    if (url.host === "c.y.qq.com") return success({
      singer: { itemlist: [singer] }, album: { itemlist: [{ id: 301, name: "风", mid: albumMID, singer: "甲" }] },
    });
    methods.push(req.method);
    return envelope({ albumMid: albumMID, singerMid: singerMID, songList: [{ songInfo: item }], totalNum: 156 });
  });
  for (const kind of ["album","artist"] as const) {
    const found = await catalog.searchCollections("风",kind,0,20,signal());
    const list = found[0];
    expect(list.kind).toBe(kind);
    expect(catalog.url(kind,list.id)?.endsWith(kind === "album" ? albumMID : singerMID)).toBe(true);
    let header: CollectionRef | undefined;
    const tracks = await catalog.songs(list,signal(), value => { header = value; });
    expect(header?.count).toBe(156);
    expect(header?.title).toBe(list.title);
    expect(tracks[0].id).toBe("qqmusic:77");
  }
  expect(methods).toEqual(["GetAlbumSongList","GetSingerSongList"]);
});

test("shared MIDs require exact matches and reuse the resolved song once returned to the host", async () => {
  const { catalog, calls } = setup((_url, { req }) => {
    if (req.method === "GetAlbumDetail") return envelope({ basicInfo: { albumID: 301, albumMid: albumMID } });
    if (req.method === "GetSingerDetail") return envelope({ singer_list: [{ basic_info: { singer_id: 102, singer_mid: singerMID } }] });
    return envelope({ track_info: item });
  });
  for (const [path, token, kind, id] of [
    ["songDetail",songMID,"song",77], ["albumDetail",albumMID,"album",301], ["singer",singerMID,"artist",102],
  ] as const) {
    const link = await catalog.resolveShare("分享 https://y.qq.com/n/ryqq_v2/" + path + "/" + token + "?from=test。",signal());
    expect(link).toEqual({ kind, id });
    expect(catalog.url(kind,id)).toBe("https://y.qq.com/n/ryqq/" + path + "/" + token);
  }
  expect((await catalog.song(77,signal())).id).toBe("qqmusic:77");
  expect(calls.length).toBe(3);
  catalog.clear();
  expect(catalog.url("song",77)).toBe("https://y.qq.com/n/ryqq/songDetail/77");
  await catalog.song(77,signal());
  expect(calls.length).toBe(4);
  await fails(catalog.resolveShare("https://y.qq.com/n/ryqq/songDetail/" + albumMID,signal()));
  await fails(catalog.song(78,signal()));
  expect(calls.every(url => url.hostname === "u.y.qq.com")).toBe(true);
});

test("numeric links round-trip and ambiguous or foreign links never reach the network", async () => {
  const { catalog, calls } = setup(() => ({}));
  for (const kind of ["song","album","artist","playlist"] as const) {
    expect(await catalog.resolveShare(catalog.url(kind,72)!,signal())).toEqual({ kind, id: 72 });
  }
  const id = chartID(72)!;
  expect(await catalog.resolveShare(catalog.url("playlist",id)!,signal())).toEqual({ kind: "playlist", id });
  for (const path of ["playlist/1?id=2","songDetail/0","songDetail/a&b","singer/001","albumDetail/9#1","toplist/99999999999"]) {
    await fails(catalog.resolveShare("https://y.qq.com/n/ryqq/" + path,signal()));
  }
  expect(await catalog.resolveShare("https://evil.invalid/n/ryqq/playlist/1",signal())).toBe(undefined);
  await fails(catalog.songs({ ...album, source: "kugou" }, signal()));
  expect(calls.length).toBe(0);
});

test("mismatched collection response never populates the target page", async () => {
  const { catalog } = setup(() => envelope({ code: 0, dirinfo: { id: 223, title: "错误" }, songlist: [item] }));
  await fails(catalog.songs({ ...album, kind: "playlist" },signal()));
  const { catalog: wrongMID } = setup((url) => url.host === "c.y.qq.com"
    ? suggestions("album", [{ id: 301, mid: albumMID, name: "风" }])
    : envelope({ albumMid: singerMID, songList: [{ songInfo: item }] }));
  await wrongMID.searchCollections("风","album",0,2,signal());
  await fails(wrongMID.songs(album,signal()));
});

test("reject untrusted artwork and bound results and MID storage across multiple catalogs", async () => {
  let n = 0;
  const { catalog } = setup((_url, { req }) => req.method === "GetAlbumSongList"
    ? envelope({ songList: Array.from({ length: 120 }, () => ({ songInfo: { ...item, id: ++n } })) })
    : envelope({ v_hot: [{ ...list, cover: "https://evil.invalid/music_cover/test/300" }] }));
  expect((await catalog.recommendations(10,undefined,signal()))[0].artwork).toBe(undefined);
  for (let i=0; i<9; i++) expect((await catalog.songs(album,signal())).length).toBe(100);
  expect(catalog.url("song",1)?.endsWith("/1")).toBe(true);
  expect(catalog.url("song",1060)?.endsWith(songMID)).toBe(true);
  expect(catalog.url("song",1080)?.endsWith("/1080")).toBe(true);
});

test("switching sources inside a details callback leaves no song MID behind", async () => {
  const { catalog, client } = setup(() => envelope({ albumMid: albumMID, songList: [{ songInfo: item }] }));
  await fails(catalog.songs(album, signal(), () => { client.cancelAll(); catalog.clear(); }));
  expect(catalog.url("song",77)?.endsWith("/77")).toBe(true);
});
