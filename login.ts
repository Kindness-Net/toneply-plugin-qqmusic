import { Buffer } from "buffer";
import { randomUUID } from "crypto";
import { encode, fail, type Channel, type Connection, type Session } from "./connection";
import { row, text } from "./transport";

const portal = "https://y.qq.com/portal/wx_redirect.html";
const oauth = "https://graph.qq.com/oauth2.0/";
const picture = "https://xui.ptlogin2.qq.com/ssl/";
const wechat = "https://open.weixin.qq.com/connect/";
const webApp = 100497308;
const wxApp = "wx48db31d50e334801";
const redirect = (kind: 1 | 2) => portal + "?login_type=" + kind + "&surl=https://y.qq.com/";

// Codes are images supplied by the sign-in service. Render locally and keep
// only the short-lived data URI. Never interpret HTML, SVG or remote scripts.
async function showImage(job: Connection, response: Response) {
  if (!response.ok) fail("denied");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < 24 || bytes.length > 131072) fail("format");
  const header = Buffer.from(bytes.subarray(0, 8)).toString("hex");
  const type = header === "89504e470d0a1a0a" ? "png" : header.startsWith("ffd8ff") ? "jpeg" : fail("format");
  if (type === "png") {
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const w = size.getUint32(16), h = size.getUint32(20);
    if (w < 21 || w > 1024 || h !== w) fail("format");
  }
  job.show("data:image/" + type + ";base64," + bytes.toString("base64"));
}

function requirePage(raw: string | null, page: string) {
  if (!raw || raw.length > 4096 || !raw.startsWith(page + "?") || /[\s\\#]/.test(raw)) fail("denied");
  const parsed = new URL(raw);
  if (parsed.origin + parsed.pathname !== page || parsed.username || parsed.password) fail("denied");
  return parsed;
}

function cookieFor(response: Response, domain: string, name: string) {
  let result = "";
  for (const entry of response.headers.getSetCookie()) {
    const [pair, ...attributes] = entry.split(";").map(s => s.trim());
    if (!pair.startsWith(name + "=")) continue;
    const parts = new Map(attributes.map(item => {
      const cut = item.indexOf("=");
      return cut < 0 ? [item.toLowerCase(), ""] : [item.slice(0, cut).toLowerCase(), item.slice(cut + 1)];
    }));
    const host = parts.get("domain")?.toLowerCase().replace(/^\./, "");
    if (host !== domain || (parts.has("max-age") && !(Number(parts.get("max-age")) > 0)) ||
      (!parts.has("max-age") && parts.has("expires") && !(Date.parse(parts.get("expires")!) > Date.now()))) continue;
    if (result) fail("denied");
    result = pair.slice(name.length + 1);
  }
  if (!/^[\x21-\x7e]{1,4096}$/.test(result) || /[",;\\]/.test(result)) fail("denied");
  return result;
}

function formNumber(value: string, base = 0) {
  let n = base;
  for (let p = 0; p < value.length; p++) n = (Math.imul(33, n) + value.charCodeAt(p)) & 0x7fffffff;
  return n;
}

export function scanReply(body: string) {
  if (body.length > 16384) fail("limit");
  const match = /^\s*ptuiCB\s*\(([^()\r\n]*)\)\s*;?\s*$/.exec(body);
  if (!match) fail("format");
  const fields: string[] = [];
  const token = /\s*'((?:[^'\\]|\\(?:['\\]|x[\da-fA-F]{2}|u[\da-fA-F]{4}))*)'\s*(,|$)/y;
  while (token.lastIndex < match[1].length) {
    const part = token.exec(match[1]);
    if (!part || fields.length > 12 || (part[2] && token.lastIndex === match[1].length)) fail("format");
    fields.push(part[1].replace(/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|(.))/g, (_, short, long, literal) =>
      literal ?? String.fromCharCode(Number.parseInt(short ?? long, 16))));
  }
  if (!fields.length) fail("format");
  return { state: fields[0], location: fields[2] };
}

async function authorize(job: Connection, url: string) {
  const check = requirePage(url, "https://ssl.ptlogin2.graph.qq.com/check_sig");
  const handoff = await job.request(check.href, { redirect: "manual" });
  if (handoff.status !== 302) fail("denied");
  const jump = requirePage(handoff.headers.get("location"), oauth + "login_jump");
  const cookies = ["p_uin", "p_skey", "pt_oauth_token"].map(name =>
    ({ name, value: cookieFor(handoff, "graph.qq.com", name) }));
  const ready = await job.request(jump.href, { redirect: "manual" });
  if (ready.status !== 200) fail("denied");
  const state = randomUUID();
  const body = encode({
    client_id: webApp, response_type: "code", state, redirect_uri: redirect(1),
    scope: "get_user_info", from_ptlogin: 1, src: 1, update_auth: 1, switch: "", openapi: "1010_1030",
    auth_time: Date.now(), ui: randomUUID(), g_tk: formNumber(cookies[1].value, 5381),
  });
  const answer = await job.request(oauth + "authorize", {
    method: "POST", body, redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookies.map(c => c.name + "=" + c.value).join("; ") },
  });
  if (answer.status !== 302) fail("denied");
  const query = requirePage(answer.headers.get("location"), portal).searchParams;
  const once = (key: string) => query.getAll(key).length === 1 ? query.get(key)! : fail("denied");
  if (once("state") !== state || !/^[a-fA-F0-9]{32}$/.test(once("code"))) fail("denied");
  return once("code");
}

async function qqCode(job: Connection) {
  const common = { daid: 383, pt_3rd_aid: webApp, u1: oauth + "login_jump" };
  const appid = 716027609;
  const start = await job.request(picture + "ptqrshow?" + encode({
    ...common, appid, s: 3, e: 2, v: 4, l: "M", d: 72, t: Date.now(),
  }));
  const handle = cookieFor(start, "ptlogin2.qq.com", "qrsig");
  await showImage(job, start);
  const url = picture + "ptqrlogin?" + encode({ ...common, aid: appid, from_ui: 1, ptqrtoken: formNumber(handle) });
  for (let i = 0; i < 60; i++) {
    const poll = await job.request(url, { headers: { Cookie: "qrsig=" + handle } });
    const result = scanReply(await poll.text());
    switch (result.state) {
      case "0": return authorize(job, result.location);
      case "67": job.scanned(); break;
      case "66": break;
      case "65": fail("expired");
      default: fail("denied");
    }
    await job.wait(2000);
  }
  return fail("expired");
}

async function wechatCode(job: Connection) {
  const link = wechat + "qrconnect?" + encode({
    appid: wxApp, response_type: "code", redirect_uri: redirect(2), scope: "snsapi_login", state: randomUUID(),
  });
  const html = await (await job.request(link)).text();
  const uuid = /(?:\/connect\/qrcode\/|[?&]uuid=)([a-zA-Z0-9_-]{1,160})(?![\w-])/.exec(html)?.[1];
  if (!uuid) fail("format");
  await showImage(job, await job.request(wechat + "qrcode/" + uuid, { headers: { Referer: wechat + "qrconnect" } }));
  let scanned = false;
  for (let i = 0; i < 90; i++) {
    const query = encode(scanned ? { uuid, _: Date.now(), last: 404 } : { uuid, _: Date.now() });
    const answer = await job.request("https://lp.open.weixin.qq.com/connect/l/qrconnect?" + query,
      { headers: { Referer: "https://open.weixin.qq.com/" } });
    const payload = await answer.text();
    if (payload.length > 1024) fail("format");
    const status = /^\s*window\.wx_errcode\s*=\s*(\d+)\s*;\s*window\.wx_code\s*=\s*['"]([\w-]*)['"]\s*;?\s*$/.exec(payload);
    if (!status) fail("format");
    if (status[1] === "405" && status[2]) return status[2];
    if (status[1] === "404") { scanned = true; job.scanned(); }
    else if (status[1] !== "408") fail(status[1] === "402" ? "expired" : "denied");
    await job.wait(1250);
  }
  return fail("expired");
}

export async function login(job: Connection, channel: Channel): Promise<Session> {
  const qq = channel === "qq";
  const code = await (qq ? qqCode(job) : wechatCode(job));
  const comm = qq ? { platform: "yqq", ct: 24, cv: 0, g_tk: 5381 } :
    { ct: 11, cv: 14090008, tmeLoginType: 1, tmeAppID: "qqmusic" };
  const req = qq ? { method: "QQLogin", module: "QQConnectLogin.LoginServer", param: { code } } :
    { method: "Login", module: "music.login.LoginServer", param: { strAppid: wxApp, code } };
  const response = await job.request("https://u.y.qq.com/cgi-bin/musicu.fcg", {
    method: "POST", headers: { "Content-Type": qq ? "application/x-www-form-urlencoded" : "application/json",
      Referer: "https://y.qq.com/" }, body: JSON.stringify({ comm, req }),
  });
  const envelope = row(await response.json()), reply = row(envelope.req), values = row(reply.data);
  if (envelope.code !== 0 || reply.code !== 0 || reply.subcode || (values.loginType != null &&
    Number(values.loginType) !== (qq ? 2 : 1))) fail("denied");
  const raw = values.str_musicid ?? values.musicid;
  if ((typeof raw !== "string" && !Number.isSafeInteger(raw)) || !/^[1-9]\d{0,19}$/.test(String(raw)) ||
    typeof values.musickey !== "string" || !values.musickey) fail("format");
  const created = Number(values.musickeyCreateTime), ttl = Number(values.keyExpiresIn);
  const expires = ttl > 0 ? (created > 0 ? created * 1000 : Date.now()) + ttl * 1000 : undefined;
  if (expires !== undefined && (!Number.isSafeInteger(expires) || expires <= Date.now())) fail("expired");
  return { channel, uid: String(raw), ticket: values.musickey, expires,
    publicID: text(values.encryptUin, 220), name: text(values.nick, 80) || "QQ 音乐用户" };
}
