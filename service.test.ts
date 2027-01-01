import { expect, test } from "nsh/test";
import type { Session } from "./connection";
import { Service, ServiceError } from "./service";

const channel = "qq";
const testUser: Session = { uid: "123", name: "A", ticket: "fixture", channel };
const env = { online: () => true, settingsOpen: () => true, changed() {} };
const route = "https://u.y.qq.com/cgi-bin/musicu.fcg";
const options = { method: "POST" };
const read = () => new AbortController().signal;
const why = (e: unknown) => e instanceof ServiceError ? e.reason : "unexpected";

test("an older login never overwrites a second scan or survives a hidden panel", async () => {
  let resolve!: (user: Session) => void;
  let first = true;
  let visible = true;
  const service = new Service({ ...env, settingsOpen: () => visible }, () => ({
    signIn() {
      if (!first) return { ...testUser, name: "B" };
      first = false;
      return new Promise<Session>(done => { resolve = done; });
    },
  }));
  const earlier = service.startScan(channel);
  await service.startScan(channel);
  resolve(testUser);
  await earlier;
  expect(service.profile()).toEqual({ name: "B" });
  service.disconnect();
  first = true;
  const hidden = service.startScan(channel);
  visible = false;
  resolve(testUser);
  await hidden;
  expect(service.profile()).toBeNull();
});

test("an expiry cancels concurrent work and cannot issue a guest retry", async () => {
  const changes: boolean[] = [];
  let requests = 0;
  const service = new Service({ ...env, changed(_source, expired) { changes.push(!!expired); } }, job => ({
    signIn: () => testUser,
    playlist() { return job.wait(60_000); },
    like() { return job.request(route, options); },
  }), async () => { requests++; return new Response("", { status: 401 }); });
  expect(await service.call("like", {}, read()).catch(why)).toBe("signIn");
  await service.startScan(channel);
  const pending = service.call("playlist", {}, read()).catch(why);
  expect(await service.call("like", {}, read()).catch(why)).toBe("expired");
  expect(await pending).toBe("interrupted");
  expect(service.profile()).toBeNull();
  expect(await service.call("like", {}, read()).catch(why)).toBe("signIn");
  expect(changes).toEqual([false, true]);
  expect(requests).toBe(1);
});

test("sensitive network errors, unexpected paths and large responses stay private", async () => {
  let calls = 0;
  const service = new Service(env, job => ({
    signIn: () => testUser,
    lyrics({ url }) { return job.request(String(url), options); },
  }), async () => {
    if (++calls === 1) throw Error("secret user information");
    return new Response("large", { headers: { "content-length": "10000000" } });
  });
  for (const url of ["http://bad.example/", route + "/other", route + "#test"]) {
    expect(await service.call("lyrics", { url }, read()).catch(why)).toBe("denied");
  }
  expect(calls).toBe(0);
  expect(await service.call("lyrics", { url: route }, read()).catch(why)).toBe("network");
  expect(await service.call("lyrics", { url: route }, read()).catch(why)).toBe("limit");
  expect(calls).toBe(2);
});

test("explicit cancellation and disposal abort in-flight I/O", async () => {
  let stopped = 0;
  const service = new Service(env, job => ({
    signIn: () => testUser, lyrics: () => job.request(route, options),
  }), async (_, init) => {
    init?.signal?.addEventListener("abort", () => stopped++);
    return new Promise<Response>(() => {});
  });
  const controller = new AbortController();
  const a = service.call("lyrics", {}, controller.signal).catch(why);
  controller.abort();
  expect(await a).toBe("interrupted");
  const b = service.call("lyrics", {}, read()).catch(why);
  service.dispose();
  expect(await b).toBe("interrupted");
  expect(stopped).toBe(2);
  expect(await service.call("lyrics", {}, read()).catch(why)).toBe("offline");
});
