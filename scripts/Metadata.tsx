import { Text, mount, signal } from "nsh";
import activate from "../Plugin";
import type { CollectionRef, MusicSource } from "../source";

const status = signal("loading");

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function run() {
  let source: MusicSource | undefined;
  const cleanup = activate({
    register(value) { source = value; return () => { source = undefined; }; },
    online: key => key === "qqmusic",
  });
  try {
    const provider = source!;
    check(provider.key === "qqmusic", "wrong provider");
    const catalog = provider.catalog;
    const signal = new AbortController().signal;
    const metrics: string[] = [];
    async function sample<T>(label: string, task: Promise<T[]>) {
      const result = await task.catch((error: unknown) => {
        throw new Error(label + " failed (" + (catalog.describe?.(error) ?? "unknown error") + ")");
      });
      check(result.length, "empty " + label);
      metrics.push(label + "=" + result.length);
      return result;
    }
    async function collection(label: string, list: CollectionRef) {
      const url = provider.url?.(list.kind, list.id);
      check(url, label + " has no URL");
      const link = await catalog.resolveShare(url, signal);
      check(link?.id === list.id && link.kind === list.kind, label + " link mismatch");
      let header: CollectionRef | undefined;
      const request = catalog.songs(list, signal, value => { header = value; });
      const data = await sample(label, request);
      check(header?.id === list.id && header.kind === list.kind, label + " header mismatch");
      check(data.every(item => item.id.startsWith(provider.key + ":") && item.title), label + " track mismatch");
    }
    const charts = await sample("charts", catalog.charts(signal));
    const picks = await sample("picks", catalog.recommendations(12, undefined, signal));
    const hits = await sample("songs", catalog.searchSongs("古典", 0, 10, signal));
    const track = hits[0], number = Number(track.id.split(":")[1]);
    check(track.id.startsWith(provider.key + ":") && number > 0 && track.duration > 0 && track.artwork, "track fields");
    const url = provider.url?.("song", number);
    check(url, "missing song link");
    const link = await catalog.resolveShare(url, signal);
    check(link?.kind === "song" && link.id === number, "wrong song link");
    check((await catalog.song(number, signal)).id === track.id, "wrong song edition");
    await collection("chart", charts[0]);
    await collection("featured", picks[0]);
    for (const kind of ["album", "artist"] as const) {
      const keyword = kind === "artist" ? "周杰伦" : "古典";
      const rows = await sample(kind, catalog.searchCollections(keyword, kind, 0, 5, signal));
      await collection(kind + "Tracks", rows[0]);
    }
    status.set("PASS " + metrics.join(" "));
  } finally { cleanup(); }
}

function App() {
  void run().catch((error: unknown) => status.set("FAIL " + String(error).slice(0, 200)));
  return <Text>{status()}</Text>;
}
mount(App);
