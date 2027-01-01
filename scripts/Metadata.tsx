import { Text, signal } from "nsh";
import activate from "../Plugin";
import type { CollectionRef, MusicSource } from "../source";

const status = signal("loading");

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

async function run(discoveryOnly: boolean) {
  let source: MusicSource | undefined;
  const cleanup = activate({
    runtime: "sources", services() { throw new Error("Unexpected service access"); },
    settingsOpen: () => false, changed() {},
    register(value) { source = value; return () => { source = undefined; }; },
    online: key => key === "qqmusic",
  });
  try {
    const provider = source!;
    check(provider.key === "qqmusic", "wrong provider");
    check(provider.runtime === "sources", "wrong runtime");
    const catalog = provider.catalog!;
    check(catalog.suggest && provider.actions?.home, "incomplete catalog");
    const signal = new AbortController().signal;
    const metrics: string[] = [];
    async function sample<T>(label: string, task: Promise<T[] | { rows: T[] }>) {
      const reply = await task.catch((error: unknown) => {
        throw new Error(label + " failed (" + (catalog.describe?.(error) ?? "unknown error") + ")");
      });
      const result = Array.isArray(reply) ? reply : reply.rows;
      check(result.length, "empty " + label);
      metrics.push(label + "=" + result.length);
      return result;
    }
    async function collection(label: string, list: CollectionRef) {
      const url = provider.url?.(list.kind, list.id);
      check(url, label + " has no URL");
      const link = await catalog.resolveShare!(url, signal);
      check(link?.id === list.id && link.kind === list.kind, label + " link mismatch");
      let header: CollectionRef | undefined;
      const request = catalog.songs!(list, signal, value => { header = value; });
      const data = await sample(label, request);
      check(header?.id === list.id && header.kind === list.kind, label + " header mismatch");
      check(data.every(item => item.id.startsWith(provider.key + ":") && item.title), label + " track mismatch");
    }
    const labels = await sample("suggest", catalog.suggest("古典", signal));
    check(labels.every(item => item.includes("古典")), "irrelevant completion");
    if (discoveryOnly) {
      for (const page of [undefined, ...(provider.pages ?? []).map(item => item.id)]) {
        const label = page ?? "home";
        const lists = await sample(label, provider.actions.home({ page }, signal)
          .then(value => value.sections.flatMap(section => section.lists ?? [])));
        check(lists.every(item => item.source === provider.key && item.title &&
          Number.isSafeInteger(item.id) && item.id > 0), label + " invalid metadata");
      }
      const first = await catalog.searchSongs!("古典", 0, 30, signal);
      check(!Array.isArray(first) && first.rows.length && first.nextOffset, "missing song cursor");
      const ids = new Set(first.rows.map(item => item.id));
      check(first.rows.every(item => item.id.startsWith(provider.key + ":")), "foreign song");
      metrics.push("songs=" + first.rows.length, "cursor=" + first.nextOffset);
      if (first.more) {
        const next = await catalog.searchSongs!("古典", first.nextOffset, 30, signal);
        check(!Array.isArray(next) && next.nextOffset && next.nextOffset > first.nextOffset &&
          next.rows.some(item => !ids.has(item.id)) && next.rows.every(item => item.id.startsWith(provider.key + ":")),
          "stalled song cursor");
        metrics.push("moreSongs=" + next.rows.length);
      }
      status.set("PASS " + metrics.join(" "));
      return;
    }
    const charts = await sample("charts", catalog.charts!(signal));
    const picks = await sample("picks", catalog.recommendations!(12, undefined, signal));
    const hits = await sample("songs", catalog.searchSongs!("古典", 0, 10, signal));
    const track = hits[0], number = Number(track.id.split(":")[1]);
    check(track.id.startsWith(provider.key + ":") && number > 0 && track.duration > 0 && track.artwork, "track fields");
    const url = provider.url?.("song", number);
    check(url, "missing song link");
    const link = await catalog.resolveShare!(url, signal);
    check(link?.kind === "song" && link.id === number, "wrong song link");
    check((await catalog.song!(number, signal)).id === track.id, "wrong song edition");
    check(provider.actions.comments, "missing public discussion");
    const comments = await provider.actions.comments({ trackId: track.id, offset: 0 }, signal);
    check(comments.rows.every(comment => comment.id && comment.author && comment.text &&
      Number.isSafeInteger(comment.likes) && comment.likes >= 0), "malformed comments");
    metrics.push("comments=" + comments.rows.length);
    if (comments.more) {
      check(comments.nextOffset && comments.nextOffset > 0, "missing comment cursor");
      const next = await provider.actions.comments({ trackId: track.id, offset: comments.nextOffset }, signal);
      const prior = new Set(comments.rows.map(item => item.id));
      check(next.rows.every(item => !prior.has(item.id)), "duplicate comment");
      metrics.push("moreComments=" + next.rows.length);
    }
    await collection("chart", charts[0]);
    await collection("featured", picks[0]);
    for (const kind of ["album", "artist"] as const) {
      const keyword = kind === "artist" ? "周杰伦" : "古典";
      const rows = await sample(kind, catalog.searchCollections!(keyword, kind, 0, 5, signal));
      await collection(kind + "Tracks", rows[0]);
    }
    status.set("PASS " + metrics.join(" "));
  } finally { cleanup(); }
}

export function App(props: { discoveryOnly: boolean }) {
  void run(props.discoveryOnly).catch((error: unknown) => status.set("FAIL " + String(error).slice(0, 200)));
  return <Text>{status()}</Text>;
}
