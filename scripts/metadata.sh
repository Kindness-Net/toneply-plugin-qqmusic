#!/bin/sh
# Opt in to anonymous live metadata requests in an isolated NSH test project.
set -eu
cd "$(dirname "$0")/.."
umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/scripts"
cp scripts/Metadata.tsx "$work/scripts/"
cp nsh.json tsconfig.json Plugin.tsx catalog.ts source.ts transport.ts "$work/"
cat > "$work/metadata.test.ts" <<'TS'
import { expect, open, test } from "nsh/test";

test("read public metadata and round-trip official share links", async () => {
  const app = await open("./scripts/Metadata.tsx", { network: "live" });
  await app.waitUntil(() => !app.shows("text:loading"), { timeout: 105000 });
  const result = app.texts().join(" ");
  console.log(result);
  expect(result.startsWith("PASS ")).toBe(true);
  expect(app.audio().length).toBe(0);
  expect(app.openedUrls().length).toBe(0);
}, 110000);
TS
(cd "$work" && nsh --offline test metadata.test.ts)
