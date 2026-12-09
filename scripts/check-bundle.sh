#!/usr/bin/env bash
# Checks that a downloaded .mpk is the one the build job signed, before e2e runs
# it or publish uploads it (publish-component.yml):
#
#   scripts/check-bundle.sh <mpk> <bundle-hash> [<wasm>] > inspect.json
#
# 1. `meroctl app inspect` opens the .mpk as a node does: the signature and
#    every hash in the manifest must verify, or it exits non-zero.
# 2. Its `bundleHash` must equal <bundle-hash>, the build job's output. An empty
#    expected hash is refused: a missing job output must not pass as a match.
# 3. With <wasm>: the file's sha256 must equal the manifest's `wasm.hash`, so
#    the wasm e2e runs is byte-for-byte the one packed into this bundle.
#
# Prints the inspect JSON on stdout; every message goes to stderr.
set -euo pipefail

if [ $# -lt 2 ] || [ $# -gt 3 ]; then
  echo "usage: $0 <mpk> <bundle-hash> [<wasm>]" >&2
  exit 2
fi
mpk=$1
want=$2
wasm=${3:-}

[ -n "$want" ] || { echo "::error::no expected bundle hash (the build job's bundle-hash output is empty)" >&2; exit 1; }
[ -f "$mpk" ] || { echo "::error::$mpk does not exist" >&2; exit 1; }

if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
else
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
fi

inspect=$(meroctl app inspect "$mpk") || { echo "::error::meroctl app inspect refused $mpk (signature or a hash does not verify)" >&2; exit 1; }
got=$(jq -er '.bundleHash' <<<"$inspect") || { echo "::error::inspect of $mpk printed no bundleHash" >&2; exit 1; }
if [ "$got" != "$want" ]; then
  echo "::error::$mpk has bundleHash $got, but the build signed $want" >&2
  exit 1
fi
echo "bundleHash $got matches the build" >&2

if [ -n "$wasm" ]; then
  [ -f "$wasm" ] || { echo "::error::$wasm does not exist" >&2; exit 1; }
  packed=$(jq -er '.manifest.wasm.hash' <<<"$inspect") || { echo "::error::$mpk declares no manifest.wasm.hash (a services package?)" >&2; exit 1; }
  have=$(sha256 "$wasm")
  if [ "$have" != "$packed" ]; then
    echo "::error::$wasm has sha256 $have, but the bundle packs wasm $packed" >&2
    exit 1
  fi
  echo "wasm $have is the one packed in the bundle" >&2
fi

printf '%s\n' "$inspect"
