import { Buffer } from "buffer";
import { expect, test } from "nsh/test";
import { scanReply } from "./login";
import { Service } from "./service";

const host = { online: () => true, settingsOpen: () => true, changed() {} };
// Locally generated QR fixture for https://example.org/fixture.
const image = "iVBORw0KGgoAAAANSUhEUgAAAJQAAACUCAAAAABQV18IAAABgklEQVR42u3aURKDIAxFUfe/absBkveCZQbC9UfrWHqYoZBEnnfD4wEFChQoUKBAgToY9SRH9Fx0b3St2gXVEzUcfAOU87z7HKj+qNGgnTm77YICFTYY/CAoUA5qtNAqIKh7URWsCtqWRwmgtkdlAf6X87JsBtTWKFl8MMBRsrqs6gJqa5Q7KapihtMZUPegokRSNZ59zjoHqjfKLbJWJ9uow/aMDupYlDPQ3YKrGyCC6o9yrytFM9VxUH1R0WCNFlxnsVXBIqg7UBWYWxCZThxAHY1ykstswKuiv3rhBKonytlUo/4MbjIB6k6UM6m+xU1c5ZeQoI5GVRLUmYKH+h6onignqHMKHA4Q1D0oJ5BzO5Ut7KB6o9zJ7y1syqm+jATVC1XaKGMOZqfABqo3SgVnKgmtFF7/unsR1NaoSvKYFS2WRAmg2qGcwr9T6J8u7oNqh1ITqlrY5YZ6UC1R6r6zqVkt0qDuQamivLPpy51IQfVH7XCAAgUKFChQoEAdhPoBDQlI56oHIBwAAAAASUVORK5CYII=";
function png(cookie = true) {
  const headers = new Headers();
  if (cookie) headers.append("Set-Cookie", "qrsig=local-scan; Domain=.ptlogin2.qq.com; Secure");
  return new Response(Buffer.from(image, "base64"), { headers });
}

function exchange(mode = "ok") {
  const calls: string[] = [];
  const submit: string[] = [];
  const service = new Service(host, undefined, async (input, options) => {
    const url = new URL(String(input)), path = url.pathname, headers = new Headers(options?.headers);
    calls.push(path);
    if (path === "/ssl/ptqrshow") return png();
    if (path === "/ssl/ptqrlogin") {
      if (!service.image().startsWith("data:image/png;base64,") || headers.get("cookie") !== "qrsig=local-scan")
        throw Error("missing scan");
      const page = mode === "foreign" ? "https://bad.example/" : "https://ssl.ptlogin2.graph.qq.com/check_sig?ticket=test";
      return new Response("ptuiCB('0','0','" + page + "','0','ok');");
    }
    if (path === "/check_sig") {
      const out = new Headers({ Location: "https://graph.qq.com/oauth2.0/login_jump?token=local" });
      for (const name of ["p_uin", "p_skey", "pt_oauth_token"])
        out.append("Set-Cookie", name + "=mock; Domain=.graph.qq.com; Secure");
      return new Response(null, { status: 302, headers: out });
    }
    if (path === "/oauth2.0/login_jump") return new Response("");
    if (path === "/oauth2.0/authorize") {
      const state = mode === "wrong-state" ? "incorrect" : new URLSearchParams(String(options?.body)).get("state");
      const link = "https://y.qq.com/portal/wx_redirect.html?code=" + "A".repeat(32) + "&state=" + state;
      return new Response(null, { status: 302, headers: { Location: link } });
    }
    if (path === "/connect/qrconnect") return new Response("img src='/connect/qrcode/mock-token'");
    if (path === "/connect/qrcode/mock-token") return png(false);
    if (path === "/connect/l/qrconnect") {
      if (!service.image().startsWith("data:image/png;base64,")) throw Error("missing image");
      return new Response("window.wx_errcode=405;window.wx_code='local';");
    }
    if (path !== "/cgi-bin/musicu.fcg") throw Error("unexpected request");
    const request = JSON.parse(String(options?.body));
    submit.push(request.req.method);
    const data = { musicid: 101, nick: "本地测试", musickey: "test-only", loginType: request.req.method === "QQLogin" ? 2 : 1,
      ...(mode === "expired" && { musickeyCreateTime: 1, keyExpiresIn: 1 }) };
    return new Response(JSON.stringify({ code: 0, req: { code: 0, data } }));
  });
  return { calls, service, submit };
}

for (const channel of ["qq", "wechat"] as const) {
  test(channel + " shows the platform image and exchanges one code only on the selected channel", async () => {
    const { service, calls, submit } = exchange();
    await service.startScan(channel);
    expect(calls).toEqual(channel === "qq" ? ["/ssl/ptqrshow", "/ssl/ptqrlogin", "/check_sig",
      "/oauth2.0/login_jump", "/oauth2.0/authorize", "/cgi-bin/musicu.fcg"] :
      ["/connect/qrconnect", "/connect/qrcode/mock-token", "/connect/l/qrconnect", "/cgi-bin/musicu.fcg"]);
    expect(submit).toEqual([channel === "qq" ? "QQLogin" : "Login"]);
    expect(service.image()).toBe("");
    expect(service.profile()).toEqual({ name: "本地测试" });
    service.disconnect();
    expect(service.profile()).toBe(null);
  });
}
test("a callback cannot evaluate code, redirect credentials, repeat the exchange or change state", async () => {
  expect(scanReply("ptuiCB('66','','');").state).toBe("66");
  expect(() => scanReply("ptuiCB('0','a',run());")).toThrow();
  expect(() => scanReply("ptuiCB('0','a','b');other()")).toThrow();
  for (const mode of ["foreign", "wrong-state", "expired"]) {
    const { service, submit } = exchange(mode);
    await service.startScan("qq");
    expect(submit).toEqual(mode === "expired" ? ["QQLogin"] : []);
    expect(service.profile()).toBe(null);
    expect(service.image()).toBe("");
  }
});

test("cancelling while the sign-in response is in flight never starts polling", async () => {
  let count = 0;
  let finish!: (r: Response) => void;
  const service = new Service(host, undefined, () => {
    count++;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  const job = service.startScan("qq");
  service.cancelScan();
  finish(png());
  await job;
  expect(count).toBe(1);
  expect(service.image()).toBe("");
  expect(service.status()).toBe("disconnected");
});
