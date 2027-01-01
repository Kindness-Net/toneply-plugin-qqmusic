import { test, expect } from "nsh/test";
import { matchTrack } from "./matching";

const input = { title: "风 Ａ", artist: "小海 & 小山", album: "白昼", duration: 182, id: "file:///private/name" };
const song = { id: "qqmusic:5", title: "风 a", artist: "小海 / 小山", album: "白昼", duration: 183, artwork: "fixture" };

test("an explicit metadata match never submits paths, rejects other editions and resolves repeated IDs", async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  const found = await matchTrack(input, signal, async (query, offset, limit, child) => {
    calls++;
    expect([query, offset, limit]).toEqual(["风 Ａ 小海 & 小山", 0, 12]);
    expect(child).toBe(signal);
    return { rows: [song, song, { ...song, id: "qqmusic:6", album: "别版" }] };
  });
  expect(found?.id).toBe(song.id);
  for (const title of ["", "https://example.org/foo", "/Users/example/file", "C:\\path\\song", "file:///song"]) {
    expect(await matchTrack({ ...input, title }, signal, async () => { calls++; return { rows: [song] }; })).toBeUndefined();
  }
  expect(calls).toBe(1);
  for (const other of [{ title: "风 A (Live)" }, { artist: "未知歌手" }, { album: "别版" }, { duration: 172 }]) {
    expect(await matchTrack(input, signal, async () => ({ rows: [{ ...song, ...other }] }))).toBeUndefined();
  }
  expect(await matchTrack(input, signal, async () => ({ rows: [song, { ...song, id: "qqmusic:6" }] }))).toBeUndefined();
});

test("ignores a late result after cancellation", async () => {
  const controller = new AbortController();
  const match = matchTrack(input, controller.signal, async () => {
    controller.abort();
    return { rows: [song] };
  });
  expect(await match.then(() => false, () => true)).toBe(true);
});

test("both searchable fields reject disguised URLs and paths before calling the catalog", async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  const search = async () => { calls++; return { rows: [song], more: false }; };
  for (const value of ["folder/subfolder/name", "share/name.flac", "C:/single", "Ｃ：／Music／demo", "ＦＩＬＥ：／／／home",
    "https：／／test.invalid", "smb://private", "a/../b", "folder\\name", "abc\u202eprivate", "data:text/plain,test"]) {
    for (const field of ["artist", "title"]) {
      expect(await matchTrack({ ...input, [field]: value }, signal, search)).toBeUndefined();
    }
  }
  expect(calls).toBe(0);
  await matchTrack({ ...input, artist: "AC/DC" }, signal, search);
  expect(calls).toBe(1);
});
