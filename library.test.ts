import { expect, test } from "nsh/test";
import { QQCatalog as Catalog } from "./catalog";
import { CloudLibrary } from "./library";
import { Recordings } from "./recording";
import { Service, ServiceError } from "./service";
import { CatalogClient, type Row } from "./transport";

const source = "qqmusic";
const login = "qq";
const songs = Array.from({ length: 142 }, (_, i) => ({
  id: String(i + 1).padStart(14, "A"),
  name: "单曲 " + i, artists: [{ name: "测试" }], duration: 180000,
}));
const key = (n: number) => source + "-open:" + songs[n].id;
const own = "12", fixed = "201";
const signal = () => new AbortController().signal;
const issue = (e: unknown) => e instanceof ServiceError ? e.reason : "other";

function setup() {
  const events: [string, Row][] = [];
  let rows = songs.slice(), reads = 0, name = "甲", lists = 0, likes = 0;
  const before = (event: string) => (input: Row) => { events.push([event, input]); };
  const service = new Service({ online: () => true, settingsOpen: () => true, changed() {} }, () => ({
    signIn(channel) { return { channel, uid: "123", ticket: "fixture", name }; },
    playlists() {
      lists++;
      return [
        { id: own, name: name + "的歌单", mine: true, trackCount: rows.length },
        { id: fixed, name: "系统", mine: true, fixed: true },
        { id: "777", name: "关注", mine: false },
        ...Array.from({ length: 98 }, (_, i) => ({ id: String(1001 + i), name: name + i })),
      ];
    },
    playlist({ id }: Row) { reads++; return { id, tracks: rows, mine: true }; },
    createPlaylist(input: Row) { before("new")(input); return { id: own, mine: true, name: input.name }; },
    renamePlaylist: before("rename"), deletePlaylist: before("delete"), addToPlaylist: before("add"),
    removeFromPlaylist: before("remove"), like: before("like"),
    liked({ offset }: Row) { likes++; return { tracks: songs.slice(Number(offset), Number(offset) + 100), more: offset === 0 }; },
    saveAlbum: before("album"), savedAlbums() { return { albums: [{ id: "0000AlbumId123", name: "测试集" }], more: false }; },
  }), async () => { throw Error("unexpected network"); });
  const catalog = new Catalog(new CatalogClient(() => true, async () => new Response(JSON.stringify({
    code: 0, req: { code: 0, data: { basicInfo: { albumID: 141, albumMid: "0000AlbumId123" } } },
  }))));
  const library = new CloudLibrary(service, new Recordings(service, catalog), catalog);
  return { service, events, actions: library.actions, setSongs(next: typeof rows) { rows = next; },
    change() { name = "乙"; }, counts: () => ({ reads, lists, likes }) };
}

test("cloud pages use provider positions and no snapshot survives logout", async () => {
  const { actions, service, counts, change } = setup();
  expect(await actions.playlists!({ offset: 0 }, signal()).catch(issue)).toBe("signIn");
  await service.startScan(login);
  const lists = await actions.playlists!({ offset: 0 }, signal());
  expect(lists.rows[0]).toEqual({ id: own, title: "甲的歌单", count: 142, owned: true, fixed: false });
  expect(lists.rows[1].fixed).toBe(true);
  expect(lists.rows[2].owned).toBe(false);
  expect((await actions.playlists!({ offset: lists.nextOffset! }, signal())).rows.length).toBe(1);
  const first = await actions.playlist!({ id: own, offset: 0 }, signal());
  expect(first.rows.length).toBe(100);
  expect(first.more).toBe(true);
  const last = await actions.playlist!({ id: own, offset: first.nextOffset! }, signal());
  expect(last.rows.length).toBe(42);
  expect(last.more).toBe(false);
  expect(last.rows[0].id).toBe(key(100));
  const hearts = await actions.liked!({ offset: 0 }, signal());
  expect((await actions.liked!({ offset: hearts.nextOffset! }, signal())).rows[0].id).toBe(key(100));
  expect(counts()).toEqual({ reads: 1, lists: 1, likes: 2 });
  service.disconnect();
  change();
  await service.startScan(login);
  expect((await actions.playlists!({ offset: 100 }, signal())).rows[0].title).toBe("乙97");
  expect(counts().lists).toBe(2);
});

test("edits recheck ownership, duplicate occurrences and stale positions before sending writes", async () => {
  const { actions, service, events, setSongs } = setup();
  await service.startScan(login);
  for (const id of [fixed, "777"]) {
    expect(await actions.deletePlaylist!({ id }, signal()).catch(issue)).toBe("denied");
    expect(await actions.renamePlaylist!({ id, title: "改名" }, signal()).catch(issue)).toBe("denied");
    expect(await actions.addToPlaylist!({ id, trackId: key(0) }, signal()).catch(issue)).toBe("denied");
  }
  const item = { id: own, trackId: key(0), index: 0 };
  await actions.playlist!({ id: own, offset: 0 }, signal());
  setSongs([songs[1], songs[0]]);
  expect(await actions.removeFromPlaylist!(item, signal()).catch(issue)).toBe("unmatched");
  setSongs([songs[0], songs[0]]);
  expect(await actions.removeFromPlaylist!(item, signal()).catch(issue)).toBe("unmatched");
  await actions.addToPlaylist!(item, signal());
  expect(events.length).toBe(0);
  setSongs([songs[0], songs[2]]);
  await actions.removeFromPlaylist!(item, signal());
  await actions.addToPlaylist!({ id: own, trackId: key(1) }, signal());
  await actions.like!({ id: key(1), on: true }, signal());
  await actions.like!({ id: key(1), on: false }, signal());
  expect(events).toEqual([
    ["remove", { id: own, trackIds: [songs[0].id] }], ["add", { id: own, trackIds: [songs[1].id] }],
    ["like", { id: songs[1].id, on: true }], ["like", { id: songs[1].id, on: false }],
  ]);
});

test("playlist writes preserve identity and pass the exact provider payload", async () => {
  const { actions, service, events } = setup();
  await service.startScan(login);
  expect(await actions.createPlaylist!({ title: "   " }, signal()).catch(issue)).toBe("format");
  const playlist = await actions.createPlaylist!({ title: "  通勤  " }, signal());
  expect(playlist.id).toBe(own);
  await actions.renamePlaylist!({ id: own, title: "周末" }, signal());
  await actions.deletePlaylist!({ id: own }, signal());
  expect(events).toEqual([
    ["new", { name: "通勤" }], ["rename", { id: own, name: "周末" }], ["delete", { id: own }],
  ]);
});

test("saved albums resolve MIDs to exact numeric collections before the user toggles them", async () => {
  const { actions, service, events } = setup();
  await service.startScan(login);
  const page = await actions.savedAlbums!({ offset: 0 }, signal());
  expect(page.rows[0].id).toBe(141);
  expect(page.rows[0].source).toBe("qqmusic");
  await actions.saveAlbum!({ id: "141", on: false }, signal());
  expect(events).toEqual([["album", { id: "0000AlbumId123", on: false }]]);
});
