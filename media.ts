import { randomInt } from "crypto";
import { collection, fail, type Connection } from "./connection";
import { details, mid, rpc } from "./music";
import { row, type Row } from "./transport";
import { readTimedText } from "./timing";

const files = {
  standard: { prefix: "M500", ext: "mp3", length: "size_128mp3", rate: 128 },
  high: { prefix: "M800", ext: "mp3", length: "size_320mp3", rate: 320 },
  lossless: { prefix: "F000", ext: "flac", length: "size_flac", rate: undefined },
};

export async function stream(job: Connection, args: Row) {
  const song = mid(args.id);
  const quality = args.quality;
  if (quality !== "standard" && quality !== "high" && quality !== "lossless") fail("unavailable");
  if (!job.session && quality !== "standard") fail("signIn");
  const track = await details(job, song);
  const file = row(track.file);
  const requested = files[quality];
  if (file[requested.length] != null && !Number(file[requested.length])) fail("unavailable");
  const media = mid(file.media_mid || track.strMediaMid || track.media_mid || song);
  const filename = requested.prefix + song + media + "." + requested.ext;
  const params = {
    songmid: [song], songtype: [0], filename: [filename], guid: String(randomInt(1000000000, 2147483647)),
    uin: job.session?.uid ?? "0",
  };
  const response = job.session
    ? await rpc(job, "music.vkey.GetVkey", "UrlGetVkey", { ...params, ctx: 0 })
    : await rpc(job, "vkey.GetVkeyServer", "CgiGetVkey", { ...params, platform: "20", loginflag: 1 });
  const entries = collection(response.midurlinfo, 20);
  const matches = entries.filter(item => item.songmid === song || (!item.songmid && entries.length === 1));
  if (matches.length !== 1) fail(job.session ? "unavailable" : "signIn");
  const item = matches[0];
  if (Number(item.result ?? 0) !== 0 || (item.filename && item.filename !== filename)) fail("unavailable");
  const address = item.purl || item.wifiurl;
  if (typeof address !== "string" || !address) fail(job.session ? "unavailable" : "signIn");
  if (/[\s\\#]/.test(address) || address.startsWith("//")) fail("denied");
  const base = Array.isArray(response.sip) && response.sip.find((v: unknown) =>
    typeof v === "string" && /^https?:\/\/(?:[\w-]+\.)*stream\.qqmusic\.qq\.com\/$/.test(v));
  if (!base && !/^https?:\/\//.test(address)) fail("unavailable");
  const result = base ? new URL(address, base) : new URL(address);
  const name = result.pathname.split("/").at(-1) ?? "";
  const found = /^(M500|M800|F000)/.exec(name);
  if ((found && found[1] !== requested.prefix) ||
    (/\.(ogg|aac|mp3|flac)$/i.test(name) && !name.toLowerCase().endsWith("." + requested.ext))) fail("unavailable");
  return { url: result.href, quality, type: requested.ext, bitRate: requested.rate };
}

export async function lyrics(job: Connection, args: Row) {
  const key = mid(args.id);
  const result = await rpc(job, "music.musichallSong.PlayLyricInfo", "GetPlayLyricInfo",
    { songMID: key, qrc: 1, crypt: 0, trans: 1, roma: 0, lver: 0, ct: 24, cv: 0 });
  if ((result.songMID ?? result.songMid ?? key) !== key) fail("unmatched");
  if (Number(result.crypt ?? 0)) fail("unavailable");
  return readTimedText(result.lyric, result.trans);
}
