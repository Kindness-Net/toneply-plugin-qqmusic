import type { Catalog, CollectionKind, CollectionRef, Link, Track } from "./source";
import {
  CatalogClient, CatalogError, chartID, chartNumber, describe, distinct, id,
  limitOf, offsetOf, row, rows, shareURL, text, type Row,
} from "./transport";

const base = "https://u.y.qq.com/cgi-bin/musicu.fcg";
const suggestions = "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg";
const web = "https://y.qq.com/n/ryqq/";
const paths = { song: "songDetail", playlist: "playlist", album: "albumDetail", artist: "singer" } as const;
const maxSongs = 100;
const sharedHosts = ["y.qq.com", "i.y.qq.com", "m.y.qq.com"];
const common = { ct: "19", cv: "1859", uin: "0", format: "json" };

function mid(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9]{14}$/.test(value) ? value : undefined;
}
function cover(value: unknown) {
  if (typeof value !== "string" || value.length > 1024) return;
  const match = /^https?:\/\/(y\.gtimg\.cn\/music\/[a-zA-Z0-9_/-]+\.(?:jpg|jpeg|webp|png)|qpic\.y\.qq\.com\/music_cover\/[a-zA-Z0-9_=-]+\/\d+)(?:\?[^#]*)?$/.exec(value);
  return match ? "https://" + match[1] : undefined;
}
function picture(value: unknown, kind: "album" | "artist") {
  if (typeof value !== "string" || !/^[a-zA-Z0-9]{14}(?:_\d{1,4})?$/.test(value)) return;
  return "https://y.gtimg.cn/music/photo_new/" + (kind === "album" ? "T002" : "T001") + "R300x300M000" + value + ".jpg";
}

function chart(item: Row): CollectionRef | undefined {
  const number = chartID(item.topId);
  const title = text(item.title);
  if (!number || !title) return;
  const first = Array.isArray(item.song) ? row(item.song[0]) : {};
  return { kind: "playlist", id: number, title, count: id(item.totalNum) ?? 0,
    subtitle: text(item.updateTime) || "QQ 音乐榜单", artwork: cover(item.frontPicUrl) ?? cover(item.headPicUrl),
    leader: [text(first.title), text(first.singerName)].filter(Boolean).join(" · ") || undefined };
}
function playlist(item: Row): CollectionRef | undefined {
  const number = id(item.content_id ?? item.id), title = text(item.title);
  if (!number || !title) return;
  return { kind: "playlist", id: number, title, count: id(item.songnum) ?? 0,
    subtitle: text(item.host_nick ?? item.username) || "QQ 音乐",
    artwork: cover(item.picurl) ?? cover(item.cover) };
}
function track(item: Row): Track | undefined {
  const number = id(item.id);
  const title = text(item.title) || text(item.name);
  if (!number || !title) return;
  const singers = Array.isArray(item.singer) ? item.singer.slice(0, 24).map(row) : [];
  const album = row(item.album);
  const artist = text(singers.map(part => text(part.name || part.title)).filter(Boolean).join(" / ")) || text(item.singer);
  const duration = id(item.interval) ?? 0;
  return { id: "qqmusic:" + number, title, artist: artist || "未知歌手", artistID: id(singers[0]?.id),
    album: text(album.title) || text(album.name), albumID: id(album.id), duration: duration <= 86400 ? duration : 0,
    artwork: picture(album.pmid, "album") ?? picture(album.mid, "album") };
}

function call(module: string, method: string, param: Row) { return { module, method, param }; }
function songRequest(token: number | string) {
  const param = typeof token === "number" ? { song_id: token } : { song_mid: token };
  return call("music.pf_song_detail_svr", "get_song_detail_yqq", param);
}
function checkCode(value: unknown) {
  if (value === 2001 || value === 403 || value === 401) throw new CatalogError("denied");
  if (value !== 0) throw new CatalogError();
}
function result(envelope: unknown) {
  const response = row(envelope);
  checkCode(response.code);
  if (!response.data || typeof response.data !== "object") throw new CatalogError();
  return row(response.data);
}

export class QQCatalog implements Catalog {
  readonly describe = describe;
  private readonly client: CatalogClient;
  // Keep only enough metadata to format official share links in this session.
  private readonly mids = new Map<string, string>();
  private lastSong?: Track;
  constructor(client: CatalogClient) { this.client = client; }
  clear() { this.mids.clear(); this.lastSong = undefined; }

  private remember(kind: Link["kind"], number: unknown, identifier: unknown) {
    const token = mid(identifier), numeric = id(number);
    if (!token || !numeric) return;
    const key = kind + ":" + numeric;
    this.mids.delete(key);
    this.mids.set(key, token);
    if (this.mids.size > 768) this.mids.delete(this.mids.keys().next().value!);
  }

  private project(item: Row) {
    const song = track(item);
    if (song) {
      this.remember("song", item.id, item.mid);
      this.remember("album", song.albumID, row(item.album).mid);
      if (Array.isArray(item.singer)) this.remember("artist", song.artistID, row(item.singer[0]).mid);
    }
    return song;
  }

  private tracks(items: Row[]) {
    // Keep share links consistent with the first displayed row for each ID.
    const seen = new Set<number>();
    const songs: Track[] = [];
    for (const item of items) {
      const number = id(item.id);
      if (!number || seen.has(number)) continue;
      const value = this.project(item);
      if (!value) continue;
      seen.add(number);
      songs.push(value);
    }
    return songs;
  }

  private async request(modules: Row, signal: AbortSignal) {
    const body = await this.client.get(base, { data: JSON.stringify({ comm: common, ...modules }) }, signal);
    checkCode(body.code);
    return body;
  }
  private async query(request: Row, signal: AbortSignal) {
    return result((await this.request({ req: request }, signal)).req);
  }

  async charts(signal: AbortSignal) {
    const data = await this.query(call("musicToplist.ToplistInfoServer", "GetAll", {}), signal);
    return distinct(rows(data.group, 32).flatMap(group => rows(group.toplist, 200).map(chart)));
  }
  async recommendations(limit: number, _category: string | undefined, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const size = limitOf(limit);
    if (!size) return [];
    const data = await this.query(call("playlist.HotRecommendServer", "get_hot_recommend", { async: 1, cmd: 2 }), signal);
    return distinct(rows(data.v_hot, 100).map(playlist)).slice(0, size);
  }

  private async suggest(keyword: string, kind: "artist" | "album" | "song", offset: number, limit: number, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const query = text(keyword, 128), start = offsetOf(offset), size = limitOf(limit);
    if (!query || !size || start >= 30) return [];
    const body = await this.client.get(suggestions, {
      format: "json", key: query, inCharset: "utf8", outCharset: "utf-8",
    }, signal);
    checkCode(body.code);
    const group = row(row(body.data)[kind === "artist" ? "singer" : kind]);
    return rows(group.itemlist ?? [], 100).slice(start, start + Math.min(30, size));
  }

  async searchSongs(keyword: string, offset: number, limit: number, signal: AbortSignal, partial?: (songs: Track[]) => void) {
    const epoch = this.client.epoch;
    const items = await this.suggest(keyword, "song", offset, limit, signal);
    this.client.assertOnline(signal, epoch);
    const songs = this.tracks(items);
    if (!songs.length) return [];
    partial?.(songs);
    this.client.assertOnline(signal, epoch);
    // The public suggestion list has no album or duration. Enrich its first
    // results with one bounded batch, preserving order even on partial errors.
    const batch: Row = {};
    songs.slice(0, 6).forEach((item, i) => { batch["r" + i] = songRequest(Number(item.id.slice(8))); });
    try {
      const response = await this.request(batch, signal);
      this.client.assertOnline(signal, epoch);
      return songs.map((item, i) => {
        const data = row(response["r" + i]);
        if (data.code !== 0) return item;
        const info = row(row(data.data).track_info);
        if (id(info.id) !== Number(item.id.slice(8))) return item;
        return this.project(info) ?? item;
      });
    } catch {
      this.client.assertOnline(signal, epoch);
      return songs;
    }
  }

  async searchCollections(keyword: string, kind: CollectionKind, offset: number, limit: number, signal: AbortSignal) {
    const epoch = this.client.epoch;
    if (kind === "playlist") {
      // The guest API returns no playlist search results. Search the public
      // editorial selection locally without transmitting a private query.
      this.client.assertOnline(signal);
      const query = text(keyword, 128).toLowerCase();
      const start = offsetOf(offset), size = limitOf(limit);
      if (!query || !size || start >= 100) return [];
      const picks = await this.recommendations(100, undefined, signal);
      this.client.assertOnline(signal, epoch);
      return picks.filter(list => (list.title + " " + list.subtitle).toLowerCase().includes(query)).slice(start, start + size);
    }
    const items = await this.suggest(keyword, kind, offset, limit, signal);
    this.client.assertOnline(signal, epoch);
    return distinct(items.map((item): CollectionRef | undefined => {
      const number = id(item.id), title = text(item.name);
      if (!number || !title) return;
      this.remember(kind, number, item.mid);
      return { kind, id: number, title, subtitle: kind === "artist" ? "歌手" : text(item.singer) || "专辑",
        count: 0, artwork: cover(item.pic) ?? picture(item.mid, kind) };
    }));
  }

  async songs(list: CollectionRef, signal: AbortSignal, details?: (list: CollectionRef) => void) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const rank = list.kind === "playlist" ? chartNumber(list.id) : undefined;
    if ((!rank && !id(list.id)) || (list.source && list.source !== "qqmusic")) throw new CatalogError("missing");
    let header: CollectionRef | undefined;
    let items: Row[];
    if (rank) {
      const response = await this.query(call("musicToplist.ToplistInfoServer", "GetDetail",
        { topid: rank, num: maxSongs, offset: 0 }), signal);
      header = chart(row(response.data));
      items = rows(response.songInfoList, 500);
    } else if (list.kind === "playlist") {
      const response = await this.query(call("music.srfDissInfo.DissInfo", "CgiGetDiss",
        { disstid: list.id, onlysong: 0, song_begin: 0, song_num: maxSongs, orderlist: 1, userinfo: 1, tag: 1 }), signal);
      checkCode(response.code);
      header = playlist(row(response.dirinfo));
      items = rows(response.songlist, 500);
    } else {
      const album = list.kind === "album";
      const request = album ? call("music.musichallAlbum.AlbumSongList", "GetAlbumSongList",
        { albumId: list.id, begin: 0, num: maxSongs, order: 2 }) :
        call("musichall.song_list_server", "GetSingerSongList", { singerId: list.id, begin: 0, num: maxSongs, order: 1 });
      const response = await this.query(request, signal);
      items = rows(response.songList, 500).map(item => row(item.songInfo));
      this.client.assertOnline(signal, epoch);
      const identifier = mid(album ? response.albumMid : response.singerMid);
      const known = this.mids.get(list.kind + ":" + list.id);
      if (identifier && known && identifier !== known) throw new CatalogError("missing");
      this.remember(list.kind, list.id, identifier);
      const first = items[0] ?? {};
      const artist = items.flatMap(item => Array.isArray(item.singer) ? item.singer.map(row) : [])
        .find(item => id(item.id) === list.id);
      const title = album && id(row(first.album).id) === list.id ? text(row(first.album).name) : text(artist?.name);
      header = { ...list, title: title || list.title, count: id(response.totalNum) ?? items.length,
        artwork: list.artwork ?? picture(identifier, list.kind) };
    }
    if (!header || header.id !== list.id) throw new CatalogError("missing");
    this.client.assertOnline(signal, epoch);
    details?.({ ...list, ...header, artwork: header.artwork ?? list.artwork });
    this.client.assertOnline(signal, epoch);
    return this.tracks(items.slice(0, maxSongs));
  }

  private async lookup(token: string | number, signal: AbortSignal) {
    const epoch = this.client.epoch;
    const data = await this.query(songRequest(token), signal);
    this.client.assertOnline(signal, epoch);
    const info = row(data.track_info);
    if (typeof token === "number" ? id(info.id) !== token : mid(info.mid) !== token) throw new CatalogError("missing");
    const found = this.project(info);
    if (!found) throw new CatalogError("missing");
    return found;
  }
  async song(number: number, signal: AbortSignal) {
    this.client.assertOnline(signal);
    if (!id(number)) throw new CatalogError("missing");
    if (this.lastSong?.id === "qqmusic:" + number) return { ...this.lastSong };
    return this.lookup(number, signal);
  }

  async resolveShare(value: string, signal: AbortSignal): Promise<Link | undefined> {
    this.client.assertOnline(signal);
    const url = shareURL(value, sharedHosts);
    if (!url) return;
    const match = /^\/n\/ryqq(?:_v2)?\/(songDetail|albumDetail|singer|playlist|toplist)\/([a-zA-Z0-9]+)\/?$/.exec(url.pathname);
    if (!match || url.searchParams.has("id") || url.hash) throw new CatalogError("link");
    const token = match[2];
    if (match[1] === "toplist") {
      const number = chartID(token);
      if (!number) throw new CatalogError("link");
      return { kind: "playlist", id: number };
    }
    const kind = match[1] === "songDetail" ? "song" : match[1] === "albumDetail" ? "album" :
      match[1] === "singer" ? "artist" : "playlist";
    const numeric = id(token);
    if (numeric) return { kind, id: numeric };
    if (!mid(token) || kind === "playlist") throw new CatalogError("link");
    const epoch = this.client.epoch;
    if (kind === "song") {
      const song = await this.lookup(token, signal);
      this.client.assertOnline(signal, epoch);
      this.lastSong = song;
      return { kind, id: Number(this.lastSong.id.slice(8)) };
    }
    const data = kind === "album" ?
      await this.query(call("music.musichallAlbum.AlbumInfoServer", "GetAlbumDetail", { albumMid: token }), signal) :
      await this.query(call("music.musichallSinger.SingerInfoInter", "GetSingerDetail", { singer_mids: [token] }), signal);
    this.client.assertOnline(signal, epoch);
    const info = kind === "album" ? row(data.basicInfo) : row(rows(data.singer_list, 10)[0]?.basic_info);
    const number = id(kind === "album" ? info.albumID : info.singer_id);
    if (!number || (kind === "album" ? info.albumMid : info.singer_mid) !== token) throw new CatalogError("missing");
    this.remember(kind, number, token);
    return { kind, id: number };
  }

  url(kind: Link["kind"], number: number) {
    const rank = kind === "playlist" ? chartNumber(number) : undefined;
    if (rank) return web + "toplist/" + rank;
    if (!id(number)) return;
    return web + paths[kind] + "/" + (this.mids.get(kind + ":" + number) ?? number);
  }
}
