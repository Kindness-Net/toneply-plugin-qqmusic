import { account, collection, fail, type Connection, type Actions } from "./connection";
import { queue, rpc } from "./music";
import { id } from "./transport";

const dayOf = (seconds: number) => Math.floor((seconds + 28800) / 86400);
const localDay = () => dayOf(Date.now() / 1000);

async function today(job: Connection) {
  account(job);
  const date = localDay();
  const data = await rpc(job, "music.recommend.RecommendFeed", "get_recommend_feed",
    { page: 1, v_cache: [], direction: 0, s_num: 0 }, "feed");
  if (data.retcode !== 0) fail("unavailable");
  const choices = new Set<number>();
  for (const shelf of collection(data.v_shelf)) {
    for (const group of collection(shelf.v_niche ?? [])) {
      for (const entry of collection(group.v_card ?? [])) {
        if (Number(entry.type) !== 500 || Number(entry.subtype) !== 510 || Number(entry.jumptype) !== 10014) continue;
        const target = id(entry.id);
        if (target && dayOf(Number(entry.time)) === date) choices.add(target);
      }
    }
  }
  if (date !== localDay() || choices.size !== 1) fail("unavailable");
  const [disstid] = choices;
  const page = await rpc(job, "music.srfDissInfo.DissInfo", "CgiGetDiss",
    { disstid, song_num: 50, tag: 1, dirid: 0, song_begin: 0 });
  if (date !== localDay() || page.code || page.subcode || Number(page.hasmore)) fail("unavailable");
  const result = queue(page.songlist);
  if (!result.length || Number(page.total_song_num) > result.length) fail("unavailable");
  return result;
}

export function discovery(job: Connection): Pick<Required<Actions>, "daily" | "stationNext" | "stations"> {
  return {
    daily: () => today(job),
    stations: () => [{ id: "personal-fm" }],
    async stationNext(input) {
      if (input.id !== "personal-fm") fail("unavailable");
      account(job);
      const data = await rpc(job, "music.radioProxy.MbTrackRadioSvr", "get_radio_track", { num: 15, id: 99, firstplay: 1 });
      return queue(data.tracks);
    },
  };
}
