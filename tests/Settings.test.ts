import { expect, open, test } from "nsh/test";

for (const platform of ["macos", "windows", "linux"] as const) {
  test(platform + " exposes only native login choices and unmounts the settings without a request", async () => {
    const app = await open("./SettingsHost.tsx", { platform, width: 410, height: 600, network: {} });
    const controls = ["qq-login", "wechat-login"];
    for (const id of controls) expect(app.accessibility("id:" + id)).not.toBe(null);
    expect(app.accessibility("id:disconnect-music")).toBe(null);
    await app.press("id:toggle-online");
    for (const id of controls) expect(app.accessibility("id:" + id)).toBe(null);
    await app.press("id:toggle-online");
    for (const id of controls) expect(app.accessibility("id:" + id)).not.toBe(null);
    expect(app.openedUrls()).toEqual([]);
    expect(app.requests()).toEqual([]);
    expect(app.audio()).toEqual([]);
  });
}
