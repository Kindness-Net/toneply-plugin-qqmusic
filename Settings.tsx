import { Image, cleanup, Text, View } from "nsh";
import type { SettingsKit } from "./source";
import type { Service } from "./service";

export function accountSettings(service: Service, kit: SettingsKit) {
  const { Option, c, row, Pill } = kit;
  cleanup(() => service.cancelScan());
  const waiting = () => service.status() === "connecting";
  return <>
    <Option text="QQ 音乐账号" last detail={service.notice()}>
      <If when={service.connected()} else={
        <If when={waiting()} else={
          <View style={{ ...row, gap: 6 }}>
            <Pill id="qq-login" height={29} font={12} text="QQ 扫码" primary onPress={() => void service.startScan("qq")} />
            <Pill id="wechat-login" height={29} font={12} text="微信扫码" onPress={() => void service.startScan("wechat")} />
          </View>
        }>
          <Pill id="cancel-login" height={29} font={12} text="取消扫码" onPress={() => service.cancelScan()} />
        </If>
      }>
        <Pill id="disconnect-music" height={29} font={12} text="退出登录" onPress={() => service.disconnect()} />
      </If>
    </Option>
    <If when={waiting() && !!service.image()}>
      <View style={{ ...row, paddingHorizontal: 15, paddingVertical: 12, justifyContent: "center" }}>
        <View style={{ padding: 8, backgroundColor: "#FFFFFF" }}>
          <Image src={service.image()} style={{ width: 150, height: 150 }} />
        </View>
      </View>
    </If>
    <Text style={{ fontSize: 12, lineHeight: 18, color: c().dim, paddingHorizontal: 15, paddingBottom: 11 }}>
      登录仅在本次运行中有效。退出登录、停用来源或关闭应用时会清除会话。
    </Text>
  </>;
}
