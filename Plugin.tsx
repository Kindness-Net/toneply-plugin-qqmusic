import type { SourceHost } from "./source";
import { QQCatalog } from "./catalog";
import { CatalogClient } from "./transport";

export default function activate(api: SourceHost) {
  const key = "qqmusic";
  const client = new CatalogClient(() => api.online(key));
  const catalog = new QQCatalog(client);
  const unregister = api.register({
    key, name: "QQ 音乐",
    description: "浏览公开榜单和推荐歌单，通过搜索建议发现歌曲、专辑与歌手。听歌请在 QQ 音乐中打开。",
    playback: "catalog", externalLinks: true,
    deactivate() { client.cancelAll(); catalog.clear(); },
    catalog,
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
