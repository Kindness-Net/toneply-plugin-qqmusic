#!/bin/sh
# Exercise a complete local build with a disposable signing root.
set -eu
cd "$(dirname "$0")/.."
umask 077
nsh --offline check
nsh --offline test
nsh --offline test --release
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
trap 'exit 1' HUP INT TERM
host=io.github.kiritoxdone.toneply
nsh --offline keygen "$work/root"
nsh --offline keygen "$work/publisher"
nsh --offline certify --root "$work/root.secret" --key "$work/publisher.pub" \
  --apps "$host.qqmusic" --days 1 --out "$work/publisher.cert"
nsh --offline publish Plugin.tsx --extension --host "$host" --api 1.0 \
  --key "$work/publisher.secret" --cert "$work/publisher.cert" \
  --source-map none --strip-debug --out "$work/qqmusic.nshpkg"
nsh --offline verify "$work/qqmusic.nshpkg" --root "$work/root.pub"
test "$(wc -c < "$work/qqmusic.nshpkg")" -le 2097152
