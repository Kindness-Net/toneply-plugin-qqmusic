import type { CollectionKind, CollectionRef, Link, SourceCatalog, Track } from "./source";
import { matchingLabels, suggestionText } from "./suggestions";
import { CommentReader, songID } from "./comments";
import { timedLyrics } from "./qqLyrics";
import { collectSongs, pageSize } from "./collection";
import {
  CatalogClient, CatalogError, chartID, chartNumber, describe, distinct, id,
  limitOf, offsetOf, row, rows, shareURL, text, type Row,
} from "./transport";

const base = "https://u.y.qq.com/cgi-bin/musicu.fcg";
const suggestions = "https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg";
const web = "https://y.qq.com/n/ryqq/";
const paths = { song: "songDetail", playlist: "playlist", album: "albumDetail", artist: "singer" } as const;
export const shareHosts = ["y.qq.com", "i.y.qq.com", "m.y.qq.com"] as const;
const common = { ct: "19", cv: "1859", uin: "0", format: "json" };

function mid(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9]{14}$/.test(value) ? value : undefined;
}
export function cover(value: unknown) {
  if (typeof value !== "string" || value.length > 1024) return;
  const match = /^https?:\/\/(y\.gtimg\.cn\/music\/[a-zA-Z0-9_/-]+\.(?:jpg|jpeg|webp|png)|qpic\.y\.qq\.com\/music_cover\/[a-zA-Z0-9_=-]+\/\d+)(?:\?[^#]*)?$/.exec(value);
  return match ? "https://" + match[1] : undefined;
}
function picture(value: unknown, kind: "album" | "artist") {
  if (typeof value !== "string" || !/^[a-zA-Z0-9]{14}(?:_\d{1,4})?$/.test(value)) return;
  return "https://y.gtimg.cn/music/photo_new/" + (kind === "album" ? "T002" : "T001") + "R300x300M000" + value + ".jpg";
}

function chart(item: Row): CollectionRef | undefined {
  // The same endpoint also lists video rankings. Only songs have a track page.
  if (item.recType !== undefined && id(item.recType) !== 10005) return;
  const number = chartID(item.topId);
  const title = text(item.title);
  if (!number || !title) return;
  const first = Array.isArray(item.song) ? row(item.song[0]) : {};
  return { source: "qqmusic", kind: "playlist", id: number, title, count: id(item.totalNum) ?? 0,
    subtitle: text(item.updateTime) || "QQ 音乐榜单", artwork: cover(item.frontPicUrl) ?? cover(item.headPicUrl),
    leader: text([text(first.title), text(first.singerName)].filter(Boolean).join(" · "), 240) || undefined };
}
function playlist(item: Row): CollectionRef | undefined {
  const number = id(item.content_id ?? item.id), title = text(item.title);
  if (!number || !title) return;
  return { source: "qqmusic", kind: "playlist", id: number, title, count: id(item.songnum ?? item.song_num ?? item.song_count) ?? 0,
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

const searches = {
  song: [0, "song"], artist: [1, "singer"], album: [2, "album"], playlist: [3, "songlist"],
} as const;

export const categories = ["全部", "精选", "华语", "欧美", "日语", "韩语", "粤语", "国风", "流行", "摇滚", "民谣", "电子", "爵士", "古典", "轻音乐", "影视原声"] as const;

export class QQCatalog implements SourceCatalog {
  readonly describe = describe;
  private readonly client: CatalogClient;
  // Keep only enough metadata to format official share links in this session.
  private readonly mids = new Map<string, string>();
  private lastSong?: Track;
  private readonly reader = new CommentReader();
  constructor(client: CatalogClient) { this.client = client; }
  clear() { this.mids.clear(); this.reader.clear(); this.lastSong = undefined; }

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

  async recording(number: number, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    if (!id(number)) throw new CatalogError("missing");
    if (!this.mids.has("song:" + number)) {
      await this.lookup(number, signal);
      this.client.assertOnline(signal, epoch);
    }
    return this.mids.get("song:" + number);
  }

  async albumCode(number: number, signal: AbortSignal) {
    this.client.assertOnline(signal);
    if (!id(number)) throw new CatalogError("missing");
    const old = this.mids.get("album:" + number);
    if (old) return old;
    const epoch = this.client.epoch;
    const data = await this.query(call("music.musichallAlbum.AlbumInfoServer", "GetAlbumDetail", { albumId: number }), signal);
    this.client.assertOnline(signal, epoch);
    const info = row(data.basicInfo), token = mid(info.albumMid);
    if (id(info.albumID) !== number || !token) throw new CatalogError("missing");
    this.remember("album", number, token);
    return token;
  }

  async lyrics(trackId: string, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const token = await this.recording(songID(trackId), signal);
    this.client.assertOnline(signal, epoch);
    if (!token) return;
    const data = await this.query(call("music.musichallSong.PlayLyricInfo", "GetPlayLyricInfo", {
      songMID: token, interval: 0, songName: "", singerName: "", albumName: "",
      ct: 19, cv: 2111, type: 0, crypt: 0, qrc: 0, trans: 1, roma: 0,
      lrc_t: 0, qrc_t: 0, trans_t: 0, roma_t: 0,
    }), signal);
    this.client.assertOnline(signal, epoch);
    return timedLyrics(data, token);
  }

  async comments(trackId: string, offset: number, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const token = /^qqmusic-open:([a-zA-Z0-9]{14})$/.exec(trackId)?.[1];
    if (token) {
      const remembered = Array.from(this.mids).find(([key, value]) => key.startsWith("song:") && value === token);
      trackId = remembered ? "qqmusic:" + remembered[0].slice(5) : (await this.lookup(token, signal)).id;
      this.client.assertOnline(signal, epoch);
    }
    return this.reader.read(trackId, offset,
      params => this.query(call("music.globalComment.CommentRead", "GetNewCommentList", params), signal),
      () => this.client.assertOnline(signal, epoch));
  }

  private async chartGroups(signal: AbortSignal) {
    const epoch = this.client.epoch;
    const data = await this.query(call("musicToplist.ToplistInfoServer", "GetAll", {}), signal);
    this.client.assertOnline(signal, epoch);
    const seen = new Set<number>();
    return rows(data.group, 32).flatMap(group => {
      const lists: CollectionRef[] = [];
      for (const item of rows(group.toplist, 200)) {
        const value = chart(item);
        if (!value || seen.has(value.id)) continue;
        seen.add(value.id);
        lists.push(value);
      }
      return lists.length ? [{ title: text(group.groupName, 48) || "歌曲榜单", lists }] : [];
    });
  }

  async charts(signal: AbortSignal) {
    return (await this.chartGroups(signal)).flatMap(section => section.lists);
  }

  async chartHome(signal: AbortSignal, page: "charts" | "global" = "charts") {
    const groups = await this.chartGroups(signal);
    const global = page === "global";
    const sections = groups.filter(group => (group.title === "全球榜") === global)
      .slice(0, 3).map(({ title, lists }) => ({ title, lists: lists.slice(0, 12) }));
    return { title: global ? "全球榜" : "歌曲榜单", sections };
  }
  async featuredArtists(signal: AbortSignal) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const data = await this.query(call("music.musichallSinger.SingerList", "GetSingerListIndex",
      { area: -100, sex: -100, genre: -100, index: -100, sin: 0, cur_page: 1 }), signal);
    this.client.assertOnline(signal, epoch);
    const artists = new Map<number, CollectionRef>();
    for (const item of rows(data.singerlist, 200)) {
      const number = id(item.singer_id), title = text(item.singer_name), token = mid(item.singer_mid);
      if (!number || !title || artists.has(number)) continue;
      this.remember("artist", number, token);
      artists.set(number, { source: "qqmusic", kind: "artist", id: number, title, count: 0,
        subtitle: text(item.country, 80) || "歌手", artwork: picture(token, "artist") });
      if (artists.size === 80) break;
    }
    return Array.from(artists.values());
  }

  async recommendations(limit: number, category: string | undefined, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const size = limitOf(limit);
    if (!size) return [];
    if (category === "精选") {
      const feed = await this.query(call("music.playlist.PlaylistSquare", "GetRecommendFeed",
        { From: 0, Size: Math.min(size, 60) }), signal);
      return distinct(rows(feed.List, 100).map(item => {
        const basic = row(row(item.Playlist).basic), image = row(basic.cover);
        return playlist({ id: basic.tid, title: basic.title, username: row(basic.creator).nick, songnum: basic.song_cnt,
          cover: cover(image.default_url) ?? cover(image.medium_url) ?? cover(image.small_url) });
      })).slice(0, size);
    }
    if (category && category !== "全部") {
      if (!categories.some(value => value === category)) throw new CatalogError("missing");
      return (await this.searchCollections(category, "playlist", 0, size, signal)).rows;
    }
    const data = await this.query(call("playlist.HotRecommendServer", "get_hot_recommend", { async: 1, cmd: 2 }), signal);
    return distinct(rows(data.v_hot, 100).map(playlist)).slice(0, size);
  }

  private async smartbox(query: string, signal: AbortSignal) {
    const body = await this.client.get(suggestions, {
      format: "json", key: query, inCharset: "utf8", outCharset: "utf-8",
    }, signal);
    checkCode(body.code);
    return row(body.data);
  }

  async suggest(keyword: string, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch, query = suggestionText(keyword);
    if (!query) return [];
    const data = await this.smartbox(query, signal);
    this.client.assertOnline(signal, epoch);
    // One smartbox response contains all three groups. Never resolve MIDs or
    // send a full search while the user is typing.
    const records = ["song", "singer", "album"].flatMap(kind =>
      rows(row(data[kind]).itemlist ?? [], 100).slice(0, 8)
        .map(item => [text(item.name) || text(item.title), text(item.singer)]));
    return matchingLabels(query, records);
  }

  private async searchItems(keyword: string, kind: Link["kind"], offset: number, limit: number, signal: AbortSignal) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const query = text(keyword, 128), start = offsetOf(offset), size = Math.min(limitOf(limit), 30);
    if (!query || !size) return { rows: [] as Row[], nextOffset: start, more: false };
    const [type, group] = searches[kind];
    const read = async (page: number) => {
      const data = await this.query(call("music.search.SearchCgiService", "DoSearchForQQMusicDesktop",
        { query, search_type: type, page_num: page, num_per_page: size }), signal);
      this.client.assertOnline(signal, epoch);
      if (data.code != null) checkCode(data.code);
      const meta = row(data.meta);
      if (meta.curpage != null && id(meta.curpage) !== page) throw new CatalogError();
      const values = row(row(data.body)[group]).list;
      if (values == null && Number(meta.sum) !== 0) throw new CatalogError();
      const entries = rows(values ?? [], 100).slice(0, size);
      const total = id(meta.sum);
      const more = !!entries.length && (meta.nextpage != null ? Number(meta.nextpage) > page :
        total ? (page - 1) * size + entries.length < total : entries.length === size);
      return { entries, more };
    };
    const page = Math.floor(start / size) + 1;
    const first = await read(page);
    const items = first.entries.slice(start % size);
    let more = first.more;
    // A caller may change the requested page length. Fill a split range with
    // at most one adjacent request, never by reissuing it under a new identity.
    if (more && start % size && first.entries.length === size) {
      const second = await read(page + 1);
      const need = size - items.length;
      items.push(...second.entries.slice(0, need));
      more = second.entries.length > need || second.more;
    }
    const nextOffset = start + items.length;
    return { rows: items, nextOffset, more: items.length > 0 && more && nextOffset <= 100_000 };
  }

  async searchSongs(keyword: string, offset: number, limit: number, signal: AbortSignal, partial?: (songs: Track[]) => void) {
    const epoch = this.client.epoch;
    const { rows, ...cursor } = await this.searchItems(keyword, "song", offset, limit, signal);
    this.client.assertOnline(signal, epoch);
    const songs = this.tracks(rows);
    if (songs.length) partial?.(songs);
    this.client.assertOnline(signal, epoch);
    return { rows: songs, ...cursor };
  }

  async searchCollections(keyword: string, kind: CollectionKind, offset: number, limit: number, signal: AbortSignal) {
    const epoch = this.client.epoch;
    const { rows, ...cursor } = await this.searchItems(keyword, kind, offset, limit, signal);
    this.client.assertOnline(signal, epoch);
    const lists = distinct(rows.map((item): CollectionRef | undefined => {
      if (kind === "playlist") return playlist({ id: item.dissid, title: item.dissname, cover: item.imgurl,
        username: row(item.creator).name, songnum: item.song_count });
      const prefix = kind === "artist" ? "singer" : "album";
      const number = id(item[prefix + "ID"]), title = text(item[prefix + "Name"]);
      const token = mid(item[prefix + "MID"]);
      if (!number || !title) return;
      this.remember(kind, number, token);
      return { source: "qqmusic", kind, id: number, title, subtitle: kind === "artist" ? "歌手" : text(item.singerName) || "专辑",
        count: id(item.song_count ?? item.songNum) ?? 0, artwork: picture(token, kind) ?? cover(item[prefix + "Pic"]) };
    }));
    return { rows: lists, ...cursor };
  }

  async songs(list: CollectionRef, signal: AbortSignal, details?: (list: CollectionRef) => void) {
    this.client.assertOnline(signal);
    const epoch = this.client.epoch;
    const rank = list.kind === "playlist" ? chartNumber(list.id) : undefined;
    if ((!rank && !id(list.id)) || (list.source !== undefined && list.source !== "qqmusic")) throw new CatalogError("missing");
    const current = () => this.client.assertOnline(signal, epoch);
    const result = await collectSongs(async (offset, seen) => {
      let header: CollectionRef | undefined;
      let total: number | undefined;
      let items: Row[];
      if (rank) {
        const response = await this.query(call("musicToplist.ToplistInfoServer", "GetDetail",
          { topid: rank, num: pageSize, offset }), signal);
        header = chart(row(response.data));
        total = header?.count;
        items = rows(response.songInfoList, 500);
      } else if (list.kind === "playlist") {
        const response = await this.query(call("music.srfDissInfo.DissInfo", "CgiGetDiss",
          { disstid: list.id, onlysong: 0, song_begin: offset, song_num: pageSize, orderlist: 1, userinfo: 1, tag: 1 }), signal);
        checkCode(response.code);
        header = playlist(row(response.dirinfo));
        total = header?.count;
        items = rows(response.songlist, 500);
      } else {
        const album = list.kind === "album";
        const request = album ? call("music.musichallAlbum.AlbumSongList", "GetAlbumSongList",
          { albumId: list.id, begin: offset, num: pageSize, order: 2 }) :
          call("musichall.song_list_server", "GetSingerSongList", { singerId: list.id, begin: offset, num: pageSize, order: 1 });
        const response = await this.query(request, signal);
        const received = album ? response.albumId : response.singerId;
        if (received != null && id(received) !== list.id) throw new CatalogError("missing");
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
        total = id(response.totalNum ?? response.total);
        header = { ...list, title: title || list.title, count: total ?? (list.count || Math.min(items.length, pageSize)),
          artwork: list.artwork ?? picture(identifier, list.kind) };
      }
      if (!header || header.id !== list.id) throw new CatalogError("missing");
      this.client.assertOnline(signal, epoch);
      if (!offset) {
        details?.({ ...list, ...header, source: "qqmusic", artwork: header.artwork ?? list.artwork });
        current();
      }
      const entries = items.slice(0, pageSize);
      return { raw: items.length, total, tracks: this.tracks(entries.filter(item => !seen.has("qqmusic:" + id(item.id)))) };
    }, current);
    current();
    return result;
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
    const url = shareURL(value, shareHosts);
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
