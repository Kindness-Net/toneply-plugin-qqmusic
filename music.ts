import { account, collection, fail, type Connection, type Session } from "./connection";
import { id, row, text, type Row } from "./transport";

function credentials(user: Session) {
  return { qq: user.uid, authst: user.ticket, tmeLoginType: user.channel === "wechat" ? 1 : 2 };
}

export function cookies(user: Session) {
  return ["uin", "qqmusic_uin", "qm_keyst", "qqmusic_key"].map((label, i) =>
    label + "=" + (i < 2 ? user.uid : user.ticket)).join("; ");
}

export async function rpc(job: Connection, module: string, method: string, param: Row, kind: "feed" | "music" = "music") {
  const member = job.session && account(job);
  const headers = new Headers({ Referer: "https://y.qq.com/", "Content-Type": "application/json" });
  if (member) headers.set("Cookie", cookies(member));
  const client = kind === "feed" ? { cv: 13020008, ct: 20 } :
    { cv: 14090008, ct: 11, v: 14090008, tmeAppID: "qqmusic", chid: "10003505" };
  const comm = member ? { ...client, ...credentials(member) } : { ct: 24, cv: 0 };
  const response = await job.request("https://u.y.qq.com/cgi-bin/musicu.fcg", {
    headers, method: "POST", body: JSON.stringify({ req_0: { method, param, module }, comm }),
  });
  const result = row(await response.json());
  const item = row(result.req_0);
  for (const code of [result.code, item.code, item.subcode ?? 0]) {
    if (code === 0) continue;
    if (typeof code !== "number") fail("format");
    if (member && [401, 1000, 1001, 2001, 3000].includes(code)) fail("expired");
    fail(code === 429 ? "limit" : "denied");
  }
  if (!item.data || typeof item.data !== "object" || Array.isArray(item.data)) fail("format");
  return row(item.data);
}

export function mid(value: unknown) {
  if (typeof value !== "string" || !/^[\da-zA-Z]{14}$/.test(value)) fail("unmatched");
  return value;
}

export async function details(job: Connection, key: string) {
  const data = await rpc(job, "music.pf_song_detail_svr", "get_song_detail_yqq",
    { song_mid: key, song_id: "0", song_type: 0 });
  const info = row(data.track_info);
  if ((info.mid ?? info.songmid) !== key) fail("unmatched");
  return info;
}

export function recording(raw: Row) {
  const info = row(raw.songInfo ?? raw.track_info ?? raw);
  const key = mid(info.mid ?? info.songmid);
  const album = row(info.album);
  const cover = album.mid ?? info.albummid;
  const title = text(info.title ?? info.name ?? info.songname);
  if (!title) fail("format");
  return {
    id: key, name: title, duration: Number(info.interval ?? 0) * 1000,
    artists: collection(info.singer ?? [], 100).map(person => ({ name: text(person.name), id: id(person.id) })),
    album: { name: text(album.title ?? album.name ?? info.albumname),
      imageUrl: typeof cover === "string" && /^[a-zA-Z0-9]{14}$/.test(cover) ?
        "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + cover + ".jpg" : undefined },
  };
}

export function queue(entries: unknown) {
  return collection(entries, 10000).map(recording);
}
