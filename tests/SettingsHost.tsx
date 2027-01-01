import { cleanup, mount, signal, Text, View } from "nsh";
import activate from "../Plugin";
import type { MusicSource, SettingsKit } from "../source";

// A small NSH host renders the actual plugin settings with no saved account.
const kit: SettingsKit = {
  c: () => ({ ink: "#111111", text: "#222222", dim: "#444444", accent: "#BB3322", rule: "#EEEEEE" }),
  row: { flexDirection: "row", alignItems: "center" },
  Option(props) {
    return <View><Text>{props.text}</Text><Text>{props.detail}</Text>{props.children}</View>;
  },
  Pill(props) {
    return <View role="button" testID={props.id} onPress={props.onPress}
      style={{ height: props.height ?? 32, justifyContent: "center" }}>
      <Text>{props.text}</Text>
    </View>;
  },
};

function App() {
  const online = signal(true);
  let plugin!: MusicSource;
  const uninstall = activate({
    runtime: "sources", services() { throw new Error("Unexpected service access"); },
    register(source) {
      plugin = source;
      return () => source.account?.disconnect();
    },
    online: key => key === plugin.key && online(),
    settingsOpen: key => key === plugin.key && online(),
    changed() {},
  });
  cleanup(uninstall);
  function Panel() { return plugin.settings!(kit); }
  return <View>
    <View role="button" testID="toggle-online" style={{ height: 32 }} onPress={() => {
      online.set(!online());
      if (!online()) plugin.account?.disconnect();
    }}>
      <Text>{online() ? "联网" : "离线"}</Text>
    </View>
    <If when={online()}><Panel /></If>
  </View>;
}
mount(App);
