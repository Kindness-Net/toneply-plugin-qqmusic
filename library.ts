import { cover, type QQCatalog } from "./catalog";
import { Recordings, trackFrom } from "./recording";
import { Service, ServiceError } from "./service";
import type { CloudList, SourceActions, SourceOperation, Track, CollectionRef } from "./source";
import { id, row, text } from "./transport";

type Mutation = "createPlaylist" | "renamePlaylist" | "deletePlaylist" | "addToPlaylist" | "removeFromPlaylist";

export const memberActions: readonly SourceOperation[] = [
  "playlists", "playlist", "liked", "like", "createPlaylist", "renamePlaylist", "deletePlaylist",
  "addToPlaylist", "removeFromPlaylist", "savedAlbums", "saveAlbum",
];

function index(n: number) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 100_000) throw new ServiceError("format");
  return n;
}
function title(raw: string) {
  const name = raw.trim();
  if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(raw)) throw new ServiceError("format");
  return name;
}
function listID(raw: unknown) {
  if (typeof raw !== "string" || !id(raw)) throw new ServiceError("format");
  return raw;
}
function cloudList(raw: unknown): CloudList {
  const p = row(raw), key = listID(p.id), name = text(p.name, 240);
  if (!name) throw new ServiceError("format");
  const owned = p.mine === true;
  return { id: key, title: name, count: id(p.trackCount) ?? 0, owned, fixed: !owned || p.fixed === true };
}
function array(raw: unknown): unknown[] {
  if (!Array.isArray(raw)) throw new ServiceError("format");
  if (raw.length > 10_000) throw new ServiceError("limit");
  return raw;
}
function page<T extends object>(all: T[], offset: number) {
  const rows = all.slice(index(offset), offset + 100).map(item => ({ ...item }));
  const nextOffset = offset + rows.length;
  return { rows, more: nextOffset < all.length, nextOffset };
}
type Snapshot<T> = { at: number; data: T[] };
function fresh<T>(snap?: Snapshot<T>) { return snap && Date.now() - snap.at < 60_000 ? snap.data : undefined; }

export class CloudLibrary {
  private lists?: Snapshot<CloudList>;
  private songs?: Snapshot<Track> & { id: string };
  private revision = 0;
  private writing = false;

  constructor(private service: Service, private recordings: Recordings, private catalog: QQCatalog) {
    service.onReset(() => { this.clear(); this.writing = false; });
  }

  private clear() {
    this.revision++;
    this.lists = this.songs = undefined;
  }

  private check(revision: number, signal: AbortSignal) {
    if (revision !== this.revision || signal.aborted) throw new ServiceError("interrupted");
    if (!this.service.connected()) throw new ServiceError("signIn");
  }

  private async listRows(signal: AbortSignal, refresh = false) {
    const revision = this.revision;
    this.check(revision, signal);
    const cached = fresh(this.lists);
    if (!refresh && cached) return cached;
    const result = array(await this.service.call("playlists", {}, signal)).map(cloudList);
    this.check(revision, signal);
    const seen = new Set<string>();
    const data = result.filter(list => {
      if (seen.has(list.id)) return false;
      seen.add(list.id);
      return true;
    });
    this.lists = { at: Date.now(), data };
    return data;
  }

  private async tracks(key: string, signal: AbortSignal, refresh = false) {
    const revision = this.revision;
    this.check(revision, signal);
    listID(key);
    const cached = this.songs?.id === key ? fresh(this.songs) : undefined;
    if (!refresh && cached) return cached;
    const result = row(await this.service.call("playlist", { id: key }, signal));
    this.check(revision, signal);
    if (result.id !== key) throw new ServiceError("unmatched");
    const data = array(result.tracks).map(trackFrom);
    this.songs = { id: key, at: Date.now(), data };
    return data;
  }

  private async edit<T>(signal: AbortSignal, apply: (revision: number) => Promise<T>) {
    this.check(this.revision, signal);
    if (this.writing) throw new ServiceError("limit");
    this.writing = true;
    const epoch = this.service.generation();
    this.clear();
    try {
      const value = await apply(this.revision);
      if (epoch !== this.service.generation() || signal.aborted) throw new ServiceError("interrupted");
      return value;
    } finally {
      if (epoch === this.service.generation()) { this.clear(); this.writing = false; }
    }
  }

  private async modify(op: Exclude<Mutation, "createPlaylist">, input: {
    id: string; title?: string; trackId?: string; index?: number; from?: number; to?: number;
  }, signal: AbortSignal) {
    return this.edit(signal, async revision => {
      const key = listID(input.id);
      const list = (await this.listRows(signal, true)).find(item => item.id === key);
      this.check(revision, signal);
      if (!list?.owned || list.fixed) throw new ServiceError("denied");
      const params: Record<string, unknown> = { id: key };
      if (op === "renamePlaylist") params.name = title(input.title ?? "");
      else if (op !== "deletePlaylist") {
        const token = await this.recordings.key(input.trackId ?? "", signal);
        this.check(revision, signal);
        const tracks = await this.tracks(key, signal, true);
        this.check(revision, signal);
        const expected = "qqmusic-open:" + token;
        if (op === "addToPlaylist") {
          if (tracks.some(track => track.id === expected)) return;
          params.trackIds = [token];
        } else {
          const position = index(input.index ?? input.from ?? -1);
          if (tracks[position]?.id !== expected) throw new ServiceError("unmatched");
          // Both services remove by recording ID, so ambiguous duplicates
          // cannot safely be addressed as a single occurrence.
          if (tracks.filter(t => t.id === expected).length !== 1) throw new ServiceError("unmatched");
          params.trackIds = [token];
        }
      }
      await this.service.call(op, params, signal);
    });
  }

  private async albums(offset: number, signal: AbortSignal) {
    const revision = this.revision;
    const result = row(await this.service.call("savedAlbums", { offset: index(offset) }, signal));
    const entries = array(result.albums);
    // The source returns album MIDs, while Toneply collections require a
    // numeric ID. Resolve only this page with bounded concurrency, in order.
    const rows: CollectionRef[] = [];
    let cursor = 0;
    const limit = Math.min(12, entries.length);
    const worker = async () => {
      while (cursor < limit) {
        this.check(revision, signal);
        const i = cursor++, item = row(entries[i]);
        if (typeof item.id !== "string" || !/^[A-Za-z0-9]{14}$/.test(item.id)) throw new ServiceError("format");
        const match = await this.catalog.resolveShare("https://y.qq.com/n/ryqq/albumDetail/" + item.id, signal);
        this.check(revision, signal);
        if (match?.kind !== "album" || !match.id || !text(item.name)) throw new ServiceError("unmatched");
        const artists = Array.isArray(item.artists) ? item.artists.slice(0, 16).map(row) : [];
        rows[i] = { kind: "album", id: match.id, title: text(item.name), source: "qqmusic",
          subtitle: text(artists.map(a => text(a.name, 64)).filter(Boolean).join(" / ")),
          count: id(item.trackCount) ?? 0, artwork: cover(item.imageUrl) };
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    return { rows, more: limit > 0 && (limit < entries.length || result.more === true), nextOffset: offset + limit };
  }

  readonly actions: SourceActions = {
    playlists: async ({ offset }, signal) => page(await this.listRows(signal, !offset), offset),
    playlist: async ({ id, offset }, signal) => page(await this.tracks(id, signal, !offset), offset),
    createPlaylist: ({ title: raw }, signal) => this.edit(signal, async () => {
      const list = cloudList(await this.service.call("createPlaylist", { name: title(raw) }, signal));
      if (!list.owned || list.fixed) throw new ServiceError("unmatched");
      return list;
    }),
    renamePlaylist: (input, signal) => this.modify("renamePlaylist", input, signal),
    deletePlaylist: (input, signal) => this.modify("deletePlaylist", input, signal),
    addToPlaylist: (input, signal) => this.modify("addToPlaylist", input, signal),
    removeFromPlaylist: (input, signal) => this.modify("removeFromPlaylist", input, signal),
    like: ({ id: key, on }, signal) => this.edit(signal, async revision => {
      if (typeof on !== "boolean") throw new ServiceError("format");
      const token = await this.recordings.key(key, signal);
      this.check(revision, signal);
      await this.service.call("like", { id: token, on }, signal);
    }),
    liked: async ({ offset }, signal) => {
      const result = row(await this.service.call("liked", { offset: index(offset) }, signal));
      const rows = array(result.tracks).map(trackFrom);
      return { rows, more: result.more === true && rows.length > 0, nextOffset: offset + rows.length };
    },
    savedAlbums: ({ offset }, signal) => this.albums(offset, signal),
    saveAlbum: ({ id: raw, on }, signal) => this.edit(signal, async revision => {
      const album = id(raw);
      if (!album || typeof on !== "boolean") throw new ServiceError("format");
      const token = await this.catalog.albumCode(album, signal);
      this.check(revision, signal);
      await this.service.call("saveAlbum", { id: token, on }, signal);
    }),
  };
}
