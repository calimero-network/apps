#!/usr/bin/env bash
# The console and the widget on a real cluster, after scripts/cluster-up.sh (same STATE_DIR):
#
#   scripts/cluster-web-up.sh [STATE_DIR]
#
# 1. Packs the app WITH its web UI as the package's frontend (a signed .mpk; the development key),
#    and creates an instance of it in Acme. The cluster serves the console from the package's own
#    origin, http://{label}.localhost:2501/ (merod local's --apps-domain localhost), with the
#    node's content security policy; agents sign in there with a passkey (mero-js).
# 2. Serves the widget on http://localhost:5173, one of the dev cluster's default --origins, so
#    the node answers its CORS requests (on a real deployment: your support subdomain, registered
#    with `meroctl app origins add`). A served frontend cannot be framed by another site
#    (frame-ancestors 'self'), so the widget's iframe cannot be the package's own origin.
#    Chromium refuses a passkey whose rp-id is `localhost` on `{label}.localhost` ("not a
#    registrable domain suffix"), so on this development cluster agents sign in from the console
#    on http://localhost:3000, the cluster's other default origin (an unbound session, which may
#    also make public links). The package-served console is the same build; it signs in where
#    the rp-id is a real domain (`--rp-id example.com --apps-domain apps.example.com`).
# 3. Makes a public link (ada's passkey), sets the identity secret, and serves the demo website
#    on http://127.0.0.1:8090 with that link.
# Prints: APP CONSOLE_URL TOKEN, and writes them to STATE_DIR/web.env.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
S="${1:-$HOME/.support-on-calimero-cluster}"
ADA="meroctl --home $S/ada"
PKG=com.calimero.mero-support
say() { echo "== $*" >&2; }
json() { python3 -c 'import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1], {}, {"d": d}))' "$1"; }

[ -f "$S/mero_support.wasm" ] || { echo "run scripts/cluster-up.sh first" >&2; exit 1; }
say "web build (the package's frontend: a local target, mock attestation; a served page uses the cluster's own node list)"
NODES=http://127.0.0.1:2501,http://127.0.0.1:2502,http://127.0.0.1:2503
build() { (cd "$HERE/app" && VITE_CALIMERO_TARGET=local VITE_CALIMERO_NODES=$NODES pnpm exec vite build --outDir "$1" --emptyOutDir >&2); }
# The package's copy names the widget's own host (step 2): its embed code must not load the
# widget from the package's origin, which no website may frame.
VITE_SUPPORT_WIDGET_ORIGIN=http://localhost:5173 build "$S/web-pkg"
VERSION="0.1.$(date +%s)"
say "pack $PKG $VERSION with its frontend"
meroctl app pack "$HERE/logic" --wasm "$S/mero_support.wasm" --frontend "$S/web-pkg" --app-version "$VERSION" --out "$S/desk.mpk" >&2

ORG=$($ADA org list | json 'next((o["orgId"] for o in d["orgs"] if o["name"] == "Acme" and o["role"] == "owner"), "")')
say "instance of the package in Acme"
APP=$($ADA instance create --name "desk-web-$(date +%s)" --path "$S/desk.mpk" --org "$ORG" | json 'd["appId"]')
$ADA instance access "$APP" --grant org >/dev/null
$ADA app egress "$APP" on --dev-passkey "$S/ada/dev-passkey.json" >/dev/null

LABEL=$(python3 -c 'import base64,hashlib,sys; print(base64.b32encode(hashlib.sha256(b"calimero.app-host.v1\0"+sys.argv[1].encode()).digest()).decode().lower().rstrip("="))' "$PKG")
SERVED="http://$LABEL.localhost:2501/app/$APP/?app=$APP"
CONSOLE="http://localhost:3000/?app=$APP"
curl -sf "http://$LABEL.localhost:2501/.well-known/calimero.json" -o "$S/well-known.json" || { echo "the cluster does not serve $PKG's frontend" >&2; exit 1; }

say "public link and identity secret"
TOKEN=$($ADA raw post "/apps/$APP/public-links" '{"label":"website","ratePerMinute":120}' --dev-passkey "$S/ada/dev-passkey.json" | json 'd["token"]')
curl -sf -X POST http://127.0.0.1:7971/apps/$APP/intents -H 'Content-Type: application/json' \
  -d '{"method":"setIdentitySecret","args":{"secret":"demo-identity-secret-0123456789"}}' >/dev/null

say "widget on http://localhost:5173, demo website on http://127.0.0.1:8090"
build "$S/web-site"
pkill -f "http.server 5173" 2>/dev/null || true
pkill -f "vite preview --outDir $S/web-site" 2>/dev/null || true
pkill -f "site_server.py 8090" 2>/dev/null || true
nohup python3 -m http.server 5173 --bind 127.0.0.1 --directory "$S/web-site" >"$S/widget-host.log" 2>&1 &
# The console for agents, on the cluster's other default origin (see the header: passkeys).
# `vite preview`, not a plain file server: the console's routes are paths (`/app/inbox/open`),
# so every route answers the entry page, and a deep route's relative assets resolve
# (`servedAssetsFallback`), as the node serves a package's frontend.
nohup pnpm --dir "$HERE/app" exec vite preview --outDir "$S/web-site" --host localhost --port 3000 --strictPort >"$S/console-host.log" 2>&1 &
nohup python3 "$HERE/scripts/site_server.py" 8090 http://localhost:5173 "$APP" "$TOKEN" >"$S/site.log" 2>&1 &
for _ in $(seq 1 20); do curl -sf http://127.0.0.1:8090/embed.json >/dev/null 2>&1 && curl -sf http://localhost:5173/widget/widget.js >/dev/null 2>&1 && curl -sf http://localhost:3000/app >/dev/null 2>&1 && break; sleep 0.5; done

printf 'APP=%s\nCONSOLE=%s\nSERVED=%s\nTOKEN=%s\nORG=%s\n' "$APP" "$CONSOLE" "$SERVED" "$TOKEN" "$ORG" > "$S/web.env"
echo "$APP $CONSOLE $TOKEN"
