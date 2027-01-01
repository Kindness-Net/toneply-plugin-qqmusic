import { daily, radio } from "./radio";
import { CloudLibrary, memberActions } from "./library";
import { qualities, Recordings } from "./recording";
import { accountSettings } from "./Settings";
import { Service } from "./service";
import { matchTrack } from "./matching";
import type { SourceHost } from "./source";
import { categories, QQCatalog, shareHosts } from "./catalog";
import { CatalogClient, CatalogError } from "./transport";

const pages = [
  { id: "picks", title: "精选推荐" },
  { id: "artists", title: "热门歌手" },
  { id: "charts", title: "歌曲榜单" },
  { id: "global", title: "全球榜" },
] as const;

const memberPages = [{ id: "daily", title: "每日推荐" }, ...pages] as const;

export default function activate(api: SourceHost) {
  if (api.runtime !== "sources") throw new Error("请使用支持多音源的 Toneply 客户端。");
  const key = "qqmusic";
  const client = new CatalogClient(() => api.online(key));
  const catalog = new QQCatalog(client);
  const service = new Service(api);
  const recordings = new Recordings(service, catalog);
  const library = new CloudLibrary(service, recordings, catalog);
  const unregister = api.register({
    requiresAccount: [...memberActions, "fm", "stationNext"],
    account: {
      status: () => service.status(), connected: () => service.connected(),
      disconnect: () => service.disconnect(), cancelScan: () => service.cancelScan(),
    },
    settings: kit => accountSettings(service, kit),
    runtime: "sources", key, name: "QQ 音乐", shareHosts, catalog, categories,
    get pages() { return service.connected() ? memberPages : pages; },
    description: "搜索歌曲、歌单、专辑和歌手，浏览热门与分类歌单、地区榜和全球榜，在播放器中选择音质、查看逐字歌词和译文。",
    locales: { en: {
      "page.daily": "Daily recommendations", "每日推荐": "Daily recommendations",
      name: "QQ Music", home: "QQ Music picks", "热门歌单": "Popular playlists",
      "page.artists": "Top artists", "热门歌手": "Top artists",
      "page.picks": "Featured selections", "精选推荐": "Featured selections",
      "page.charts": "Song charts", "page.global": "Global charts",
      "巅峰榜": "Top charts", "地区榜": "Regional charts", "特色榜": "Specialty charts", "全球榜": "Global charts",
    } },
    // The host checks a matched cover against these exact image origins.
    permissions: { network: [
      { host: "y.gtimg.cn", pathPrefix: "/music/", methods: ["GET"] },
      { host: "qpic.y.qq.com", pathPrefix: "/music_cover/", methods: ["GET"] },
    ] },
    qualities,
    resolve: (track, signal, quality) => recordings.resolve(track, signal, quality),
    lyrics: (track, signal) => recordings.lyrics(track, signal),
    async findLyrics(query, signal) {
      const match = await matchTrack(query, signal, catalog.searchSongs.bind(catalog));
      if (match) return recordings.lyrics(match, signal);
    },
    async findCover(query, signal) {
      return (await matchTrack(query, signal, catalog.searchSongs.bind(catalog)))?.artwork;
    },
    actions: {
      ...radio(service),
      ...library.actions,
      async profile() { return service.profile(); },
      async signOut() { service.disconnect(); },
      comments: ({ trackId, offset }, signal) => catalog.comments(trackId, offset, signal),
      async home({ page }, signal) {
        if (page === "daily") return daily(service, signal);
        if (page === "charts" || page === "global") return catalog.chartHome(signal, page);
        if (page === "artists") {
          const lists = await catalog.featuredArtists(signal);
          return { title: "热门歌手", sections: [{ title: "热门歌手", lists }] };
        }
        if (page === "picks") {
          const lists = await catalog.recommendations(12, "精选", signal);
          return { title: "精选推荐", sections: [{ title: "精选推荐", lists }] };
        }
        if (page !== undefined) throw new CatalogError("missing");
        const lists = await catalog.recommendations(12, undefined, signal);
        return { title: "QQ 音乐精选", sections: [{ title: "热门歌单", lists }] };
      },
    },
    deactivate() { service.deactivate(); client.cancelAll(); catalog.clear(); },
    url: (kind, id) => catalog.url(kind, id),
  });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    service.dispose();
    client.dispose();
    catalog.clear();
    unregister();
  };
}
