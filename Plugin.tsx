import { matchTrack } from "./matching";
import type { SourceHost } from "./source";
import { QQCatalog, shareHosts } from "./catalog";
import { CatalogClient, CatalogError } from "./transport";

const pages = [
  { id: "charts", title: "歌曲榜单" },
  { id: "global", title: "全球榜" },
] as const;

export default function activate(api: SourceHost) {
  if (api.runtime !== "sources") throw new Error("请使用支持多音源的 Toneply 客户端。");
  const key = "qqmusic";
  const client = new CatalogClient(() => api.online(key));
  const catalog = new QQCatalog(client);
  const unregister = api.register({
    runtime: "sources", key, name: "QQ 音乐", shareHosts, catalog, pages,
    description: "浏览公开榜单和推荐歌单，通过搜索建议发现歌曲、专辑与歌手。听歌请在 QQ 音乐中打开。",
    locales: { en: {
      name: "QQ Music", home: "QQ Music picks", "热门歌单": "Popular playlists",
      "page.charts": "Song charts", "page.global": "Global charts",
      "巅峰榜": "Top charts", "地区榜": "Regional charts", "特色榜": "Specialty charts", "全球榜": "Global charts",
    } },
    async findCover(query, signal) {
      return (await matchTrack(query, signal, catalog.searchSongs.bind(catalog)))?.artwork;
    },
    actions: {
      async home({ page }, signal) {
        if (page === "charts" || page === "global") return catalog.chartHome(signal, page);
        if (page !== undefined) throw new CatalogError("missing");
        const lists = await catalog.recommendations(12, undefined, signal);
        return { title: "QQ 音乐精选", sections: [{ title: "热门歌单", lists }] };
      },
    },
    deactivate() { client.cancelAll(); catalog.clear(); },
    url: (kind, id) => catalog.url(kind, id),
  });
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    client.dispose();
    catalog.clear();
    unregister();
  };
}
