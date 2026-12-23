#!/usr/bin/env bash
# A local Calimero dev cluster for the support desk, with three accounts and a proxy each:
#
#   scripts/cluster-up.sh [WASM] [STATE_DIR]
#
#   WASM       the Mero Support component (default: meroctl app build of ../logic into STATE_DIR)
#   STATE_DIR  account homes, passkeys, proxy logs (default: ~/.support-on-calimero-cluster)
#
# Needs merod and meroctl on PATH (core: cargo build -p merod -p meroctl; target/debug).
# Starts `meroctl local up --local --nodes 3` (127.0.0.1:2501-2503) unless it runs; signs up
# ada, bob and cy with dev passkeys, each in its own meroctl home (sessions are per home and
# node URL); ada creates the organization "Acme" and invites bob and cy as members; ada deploys
# the component as an instance of Acme, readable by the whole org; then one `meroctl proxy` per
# account: ada 127.0.0.1:7971, bob :7972, cy :7973. Prints the instance id last.
#
# Another instance later:  STATE_DIR=... scripts/cluster-up.sh WASM STATE_DIR   (reuses accounts)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
S="${2:-$HOME/.support-on-calimero-cluster}"
WASM="${1:-}"
NODE=http://127.0.0.1:2501/
mkdir -p "$S"
say() { echo "== $*" >&2; }
json() { python3 -c 'import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1], {}, {"d": d}))' "$1"; }

command -v merod >/dev/null && command -v meroctl >/dev/null || { echo "merod and meroctl must be on PATH" >&2; exit 1; }
if [ -z "$WASM" ]; then
  WASM="$S/mero_support.wasm"
  say "building $HERE/logic"
  meroctl app build "$HERE/logic" --out "$WASM" >&2
fi

say "cluster"
meroctl local up --local --nodes 3 ${FRESH:+--fresh} >&2

for who in ada bob cy; do
  H="$S/$who"; mkdir -p "$H"
  meroctl --home "$H" node list 2>/dev/null | grep -q '"local"' || meroctl --home "$H" node add local "$NODE" --allow-mock >/dev/null
  if ! meroctl --home "$H" whoami >/dev/null 2>&1; then
    say "sign in $who"
    if [ -f "$H/dev-passkey.json" ] && ! meroctl --home "$H" login --dev-passkey "$H/dev-passkey.json" >/dev/null 2>&1; then
      rm -f "$H/dev-passkey.json"   # a cluster that started over refuses the old passkey: sign up again
    fi
    meroctl --home "$H" whoami >/dev/null 2>&1 || meroctl --home "$H" login --dev-passkey "$H/dev-passkey.json" --name "$who" >/dev/null
  fi
done

ADA="meroctl --home $S/ada"
ORG=$($ADA org list | json 'next((o["orgId"] for o in d["orgs"] if o["name"] == "Acme" and o["role"] == "owner"), "")')
if [ -z "$ORG" ]; then
  say "organization Acme"
  ORG=$($ADA org create Acme | json 'd["orgId"]')
fi
for who in bob cy; do
  if ! meroctl --home "$S/$who" org list | grep -q "$ORG"; then
    say "invite $who"
    TOKEN=$($ADA org invite "$ORG" --role member --dev-passkey "$S/ada/dev-passkey.json" | json 'd["token"]')
    meroctl --home "$S/$who" org join "$TOKEN" >/dev/null
  fi
done

say "instance (a signed package that declares bytes egress, so visitors can download files)"
# The release declares `bytes.egress` (logic/Cargo.toml); a plain .wasm upload declares nothing.
meroctl app pack "$HERE/logic" --no-frontend --wasm "$WASM" --app-version "0.1.$(date +%s)" --out "$S/desk-plain.mpk" >&2
APP=$($ADA instance create --name "desk-$(date +%s)" --path "$S/desk-plain.mpk" --org "$ORG" | json 'd["appId"]')
$ADA instance access "$APP" --grant org >/dev/null
# Off on every new desk: the owner switches it on, with a passkey.
$ADA app egress "$APP" on --dev-passkey "$S/ada/dev-passkey.json" >/dev/null

port=7971
for who in ada bob cy; do
  if ! curl -sf "http://127.0.0.1:$port/auth/me" >/dev/null 2>&1; then
    say "proxy for $who on 127.0.0.1:$port"
    nohup meroctl --home "$S/$who" proxy --listen "127.0.0.1:$port" >"$S/proxy-$who.log" 2>&1 &
  fi
  port=$((port + 1))
done
for _ in $(seq 1 30); do curl -sf http://127.0.0.1:7973/auth/me >/dev/null 2>&1 && break; sleep 1; done
echo "$APP"
