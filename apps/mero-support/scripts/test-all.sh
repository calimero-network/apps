#!/usr/bin/env bash
# Every test: the app's tests on the real engine, the devserver's own, the HTTP end to end against
# a fresh devserver (and against one standing in for a cluster below 1.0.3), and the browser test
# when Node and Playwright are available.
#   scripts/test-all.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$(mktemp -d)"; PIDS=(); FAILED=()
cleanup() { for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done; rm -rf "$DATA"; }
trap cleanup EXIT
section() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
run() { local name="$1"; shift; section "$name"; "$@" || FAILED+=("$name"); }

section "build"
(cd "$HERE/app" && pnpm run -s build:devserver >/dev/null) || { echo "frontend build failed"; exit 1; }
(cd "$HERE/devserver" && cargo build --release -q) || { echo "devserver build failed"; exit 1; }
DS="${CARGO_TARGET_DIR:-$HERE/devserver/target}/release/devserver"
"$DS" --listen 127.0.0.1:7911 --site-listen 127.0.0.1:8091 --data "$DATA" --desk e2e > "$DATA/ds.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 300); do curl -sf http://127.0.0.1:7911/dev/desks >/dev/null && break; sleep 1; done

run "devserver tests" bash -c "cd '$HERE/devserver' && cargo test --release -q 2>&1 | grep -E 'test result|FAILED|panicked'; exit \${PIPESTATUS[0]}"
run "app tests (real engine)" bash -c "cd '$HERE/logic' && cargo test -q 2>&1 | grep -E 'test result|FAILED|panicked'; exit \${PIPESTATUS[0]}"
run "end to end over HTTP" env SITE=http://127.0.0.1:8091 python3 "$HERE/scripts/e2e.py" http://127.0.0.1:7911 e2e
# The same against a devserver standing in for a cluster below 1.0.3: visitors' features refused.
"$DS" --listen 127.0.0.1:7912 --site-listen 127.0.0.1:8092 --data "$DATA/old" --desk e2e --no-visitor-features > "$DATA/old.log" 2>&1 & PIDS+=($!)
for _ in $(seq 1 300); do curl -sf http://127.0.0.1:7912/dev/desks >/dev/null && break; sleep 1; done
run "end to end, below cluster version 1.0.3" env SITE=http://127.0.0.1:8092 VISITOR_FEATURES=0 python3 "$HERE/scripts/e2e.py" http://127.0.0.1:7912 e2e
if command -v node >/dev/null && node -e "require(process.env.PLAYWRIGHT || 'playwright')" 2>/dev/null; then
  section "browser (demo website + widget + console)"
  "$DS" --listen 127.0.0.1:7878 --site-listen 127.0.0.1:8080 --data "$DATA/browser" --desk acme > "$DATA/b.log" 2>&1 & PIDS+=($!)
  for _ in $(seq 1 300); do curl -sf http://127.0.0.1:7878/dev/desks >/dev/null && break; sleep 1; done
  python3 "$HERE/scripts/seed_demo.py" >/dev/null && node "$HERE/scripts/browser-test.cjs" || FAILED+=("browser")
else
  section "browser: skipped (needs node and playwright: npm i -g playwright && npx playwright install chromium)"
fi
echo
if [ ${#FAILED[@]} -eq 0 ]; then printf '\033[32mevery suite passed\033[0m\n'; else printf '\033[31mfailed: %s\033[0m\n' "${FAILED[*]}"; exit 1; fi
