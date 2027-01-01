#!/bin/sh
# Opt in to anonymous live metadata requests in an isolated NSH test project.
set -eu
cd "$(dirname "$0")/.."
umask 077
case "${1-}" in
  --discovery) discovery=true; budget=15000 ;;
  "") discovery=false; budget=105000 ;;
  *) echo "Usage: sh scripts/metadata.sh [--discovery]" >&2; exit 2 ;;
esac
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/scripts"
cp scripts/Metadata.tsx "$work/scripts/"
cp nsh.json tsconfig.json Plugin.tsx Settings.tsx radio.ts discovery.ts library.ts cloud.ts media.ts timing.ts recording.ts music.ts service.ts login.ts client.ts endpoints.ts connection.ts catalog.ts collection.ts comments.ts lyrics.ts qqLyrics.ts matching.ts suggestions.ts source.ts transport.ts "$work/"
cat > "$work/Probe.tsx" <<TS
import { mount } from "nsh";
import { App } from "./scripts/Metadata";
mount(() => <App discoveryOnly={$discovery} />);
TS
cat > "$work/metadata.test.ts" <<TS
import { expect, open, test } from "nsh/test";

test("read public metadata without playing or opening media", async () => {
  const app = await open("./Probe.tsx", { network: "live" });
  await app.waitUntil(() => !app.shows("text:loading"), { timeout: $budget });
  const result = app.texts().join(" ");
  console.log(result);
  expect(result.startsWith("PASS ")).toBe(true);
  expect(app.audio().length).toBe(0);
  expect(app.openedUrls().length).toBe(0);
}, $budget + 5000);
TS
(cd "$work" && nsh --offline test metadata.test.ts)
