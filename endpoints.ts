// This second check restricts the service client to its exact operation paths.
// The NSH manifest also contains the public catalog and image capabilities.
const routes = new Set([
  "POST u.y.qq.com/cgi-bin/musicu.fcg",
  "GET c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg",
  "GET c6.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg",
  "GET xui.ptlogin2.qq.com/ssl/ptqrshow",
  "GET xui.ptlogin2.qq.com/ssl/ptqrlogin",
  "GET ssl.ptlogin2.graph.qq.com/check_sig",
  "GET graph.qq.com/oauth2.0/login_jump",
  "POST graph.qq.com/oauth2.0/authorize",
  "GET open.weixin.qq.com/connect/qrconnect",
  "GET open.weixin.qq.com/connect/qrcode/",
  "GET lp.open.weixin.qq.com/connect/l/qrconnect",
]);

export function allowedRequest(input: string, method: string) {
  if (!input.startsWith("https://") || /[\\\u0000-\u0020\u007f#]/.test(input)) return false;
  const target = input.split("?", 1)[0].slice(8);
  if (method === "GET" && /^open\.weixin\.qq\.com\/connect\/qrcode\/[\w-]{1,160}$/.test(target)) return true;
  return routes.has(method + " " + target);
}
