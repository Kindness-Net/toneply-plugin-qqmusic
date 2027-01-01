import { account, collection, encode, fail, type Actions, type Connection } from "./connection";
import { cookies, details, mid, queue, rpc } from "./music";
import { id, row, text, type Row } from "./transport";

const directory = "music.musicasset.PlaylistBaseWrite";
const songs = "music.musicasset.PlaylistDetailWrite";
const tracks = "music.srfDissInfo.DissInfo";
type Folder = { id: string; name: string; mine: boolean; fixed: boolean; trackCount: number; number: number };
function numeric(value: unknown) { return id(value) ?? fail("unmatched"); }
function page(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > 1000000) fail("format");
  return value;
}
function folder(item: Row, owner?: string): Folder {
  const name = text(item.dirName || item.title || item.dissname || item.name);
  const number = id(item.dirId) ?? 0;
  const mine = !!owner && (item.uin == null || String(item.uin) === owner);
  const fixed = !mine || number < 1 || number >= 200 || !!Number(item.dirType) || !!Number(item.invalid);
  return { name, number, id: String(numeric(item.tid || item.dissid || item.id)), mine, fixed,
    trackCount: id(item.songNum ?? item.songnum ?? item.total_song_num) ?? 0 };
}
function verify(target: Folder, answer: Row) {
  if (target.id !== String(answer.tid) || Number(answer.dirId) !== target.number) fail("unmatched");
}

class Collections {
  constructor(private job: Connection) {}
  get owner() { return account(this.job); }

  private async web(url: string, params: Record<string, number | string>, authenticated = false) {
    const headers = new Headers({ Referer: "https://y.qq.com/" });
    if (authenticated) headers.set("Cookie", cookies(this.owner));
    const query = encode({ userid: this.owner.uid, ct: 20, format: "json", outCharset: "utf-8", ...params });
    const body = row(await (await this.job.request(url + "?" + query, { headers })).json());
    if (Number(body.code) !== 0 || Number(body.subcode ?? 0)) fail("denied");
    return row(body.data);
  }
  private async publicID() {
    if (this.owner.publicID) return this.owner.publicID;
    const profile = await this.web("https://c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg",
      { cv: 4747474, cid: 205360838 });
    return text(row(profile.creator).encrypt_uin, 220) || fail("unavailable");
  }
  private async owned() {
    const uin = this.owner.uid;
    const list = await rpc(this.job, "music.musicasset.PlaylistBaseRead", "GetPlaylistByUin", { uin });
    return collection(list.v_playlist, 10000).filter(x => x.tid).map(item => folder(item, uin));
  }
  private async editable(value: unknown) {
    const entries = await this.owned();
    const same = entries.filter(x => x.id === String(numeric(value)));
    if (same.length !== 1 || same[0].fixed || entries.some(f => f.id !== same[0].id && f.number === same[0].number))
      fail("denied");
    return same[0];
  }
  async lists() {
    const result = await this.owned();
    const known = new Set(result.map(x => x.id));
    const uin = await this.publicID();
    const pages = new Set<string>();
    for (let offset = 0; offset < 10000;) {
      const data = await rpc(this.job, "music.musicasset.PlaylistFavRead", "CgiGetPlaylistFavInfo",
        { offset, size: 100, uin });
      const saved = collection(data.v_list, 100).map(item => folder(item));
      for (const entry of saved) if (!known.has(entry.id)) { known.add(entry.id); result.push(entry); }
      if (!Number(data.hasmore)) return result;
      const signature = saved.map(item => item.id).join(",");
      if (!saved.length || pages.has(signature)) fail("format");
      pages.add(signature);
      offset += saved.length;
    }
    return fail("limit");
  }
  private async readSongs(share: string, value: number, offset: number) {
    const data = await rpc(this.job, tracks, "CgiGetDiss", {
      enc_host_uin: share, song_begin: offset, song_num: value ? 100 : 20, userinfo: true,
      orderlist: true, tag: true, dirid: value ? 0 : 201, disstid: value,
    });
    if (data.code || data.subcode) fail("denied");
    const key = row(data.dirinfo).tid;
    if (key && value && numeric(key) !== value) fail("unmatched");
    const batch = queue(data.songlist);
    const more = !!Number(data.hasmore) || Number(data.total_song_num) > offset + batch.length;
    if (!batch.length && more) fail("format");
    return { batch, more };
  }
  async hearts(start: unknown) {
    const { batch, more } = await this.readSongs(await this.publicID(), 0, page(start));
    return { tracks: batch, more };
  }
  async open(value: unknown) {
    const key = numeric(value), share = await this.publicID();
    const all: ReturnType<typeof queue> = [];
    const unique = new Set<string>();
    while (all.length < 10000) {
      const { batch, more } = await this.readSongs(share, key, all.length);
      const fingerprint = JSON.stringify(batch.map(t => t.id));
      if (unique.has(fingerprint)) fail("format");
      unique.add(fingerprint);
      all.push(...batch);
      if (all.length > 10000) fail("limit");
      if (!more) return { id: String(key), tracks: all };
    }
    return fail("limit");
  }
  private async change(method: string, values: Row, list?: Folder) {
    const payload = await rpc(this.job, values.v_songInfo ? songs : directory, method, values);
    if (payload.retCode !== 0 || !payload.result || typeof payload.result !== "object") fail("denied");
    const result = row(payload.result);
    if (list) verify(list, result);
    return result;
  }
  async create(name: unknown) {
    const receipt = await this.change("AddPlaylist", { dirName: name });
    const result = await this.editable(receipt.tid);
    verify(result, receipt);
    if (result.name !== name) fail("unmatched");
    return result;
  }
  async remove(value: unknown) {
    const item = await this.editable(value);
    const res = await this.change("DelPlaylist", { dirId: item.number }, item);
    if (Number(res.updateTime) !== 0 || (await this.owned()).some(x => x.id === item.id)) fail("unmatched");
  }
  async rename(key: unknown, name: unknown) {
    const target = await this.editable(key);
    const dirId = target.number;
    const load = async () => {
      const data = await rpc(this.job, "music.srfDissInfo.aiDissInfo", "uniform_get_Dissinfo",
        { dirid: dirId, tag: 1, pic_dpi: 300, userinfo: 0, optype: 3 });
      const info = row(data.dirinfo);
      if (data.code || Number(info.dirid) !== dirId || ![1, 2].includes(Number(info.dir_show)) ||
        ["title", "picurl", "desc", "picurl2"].some(field => typeof info[field] !== "string")) fail("unmatched");
      return { title: info.title, dirNewDesc: info.desc, dirNewPicUrl: info.picurl, dirNewPicUrl2: info.picurl2,
        dirShow: Number(info.dir_show), dirNewtaglist: collection(info.tag, 3).map(t => numeric(t.id)).join(",") };
    };
    const { title, ...attributes } = await load();
    if (title !== target.name) fail("unmatched");
    await this.change("EditPlaylist", { ...attributes, dirId, mask: 95, dirNewName: name }, target);
    const after = await load();
    if (after.title !== name || Object.entries(attributes).some(([k, v]) => row(after)[k] !== v)) fail("unmatched");
  }
  private async song(key: unknown) {
    const item = await details(this.job, mid(key));
    return { songId: numeric(item.id ?? item.songid), songType: 0 };
  }
  async edit(params: Row, include: boolean) {
    const list = await this.editable(params.id);
    if (!Array.isArray(params.trackIds) || params.trackIds.length !== 1) fail("format");
    const song = await this.song(params.trackIds[0]);
    await this.change(include ? "AddSonglist" : "DelSonglist", { dirId: list.number, v_songInfo: [song] }, list);
  }
  async heart(value: unknown, on: unknown) {
    const key = mid(value);
    if (typeof on !== "boolean") fail("format");
    const read = async () => {
      const data = await rpc(this.job, "music.musicasset.SongFavRead", "IsSongFanByMid", { v_songMid: [key] });
      const flag = row(data.m_fan)[key];
      return typeof flag === "boolean" ? flag : fail("format");
    };
    if (await read() === on) return;
    const song = await this.song(key);
    await this.change(on ? "AddSonglist" : "DelSonglist", { dirId: 201, v_songInfo: [song] });
    if (await read() !== on) fail("unmatched");
  }
  async albums(start: unknown) {
    const sin = page(start);
    const data = await this.web("https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg",
      { reqtype: 2, cid: 205360956, sin, ein: sin + 19 }, true);
    const albums = collection(data.albumlist, 20).map(raw => {
      const key = mid(raw.albummid || raw.album_mid || raw.albumMID || raw.albumMid || raw.mid);
      const people = raw.singers || raw.singer;
      const artists = Array.isArray(people) ?
        collection(people).map(p => ({ name: text(p.name || p.singername) })) :
        [{ name: text(raw.singerName || raw.singername || raw.singer_name) }];
      return { id: key, artists, name: text(raw.albumname || raw.albumName || raw.album_name || raw.name || raw.title),
        imageUrl: "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + key + ".jpg" };
    });
    return { albums, more: sin + albums.length < Number(data.totalalbum) };
  }
  async collect(value: unknown, on: unknown) {
    const key = mid(value), uin = this.owner.uid;
    if (typeof on !== "boolean") fail("format");
    const query = { v_albumMid: [key] };
    const state = async () => {
      const result = await rpc(this.job, "music.musicasset.AlbumFavRead", "IsAlbumFan", { ...query, uin: id(uin) ?? uin });
      const flag = row(result.m_fan)[key];
      return typeof flag === "boolean" ? flag : fail("format");
    };
    if (await state() === on) return;
    const response = await rpc(this.job, "music.musicasset.AlbumFavWrite", on ? "FavAlbum" : "CancelFavAlbum",
      { ...query, uin });
    if (response.result !== 0 || !Array.isArray(response.v_failedAlbumId) || response.v_failedAlbumId.length ||
      !Array.isArray(response.v_failedAlbumMid) || response.v_failedAlbumMid.length || await state() !== on)
      fail("unmatched");
  }
}

export function cloud(job: Connection) {
  const shelf = new Collections(job);
  return {
    playlists: () => shelf.lists(), playlist: p => shelf.open(p.id),
    liked: p => shelf.hearts(p.offset), like: p => shelf.heart(p.id, p.on),
    savedAlbums: p => shelf.albums(p.offset), saveAlbum: p => shelf.collect(p.id, p.on),
    createPlaylist: p => shelf.create(p.name), renamePlaylist: p => shelf.rename(p.id, p.name),
    deletePlaylist: p => shelf.remove(p.id), addToPlaylist: p => shelf.edit(p, true),
    removeFromPlaylist: p => shelf.edit(p, false),
  } satisfies Partial<Actions>;
}
