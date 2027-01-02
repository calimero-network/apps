#!/usr/bin/env bash
# Assert every app's `vercel.json` names the directory its build really writes.
# An app without one has no Vercel project.
#
# A mismatch here is invisible in code review and produces a deploy that
# succeeds and then serves nothing — Vercel uploads an empty output directory
# without complaining. mero-sign shipped that way: its `vercel.json` pointed at
# `apps/hyperfeed/products/mero-sign/build`, a path no build ever wrote.
#
#   scripts/check-vercel-output.sh                  # every app, existing builds
#   scripts/check-vercel-output.sh --build          # build each app first (slow)
#   scripts/check-vercel-output.sh apps/x/app ...   # only these (CI passes the
#                                                   # apps the frontend job built)
set -euo pipefail
cd "$(dirname "$0")/.."

BUILD=0
if [[ "${1:-}" == "--build" ]]; then BUILD=1; shift; fi

if (( $# )); then dirs=("${@%/}"); else dirs=(apps/*/app apps/*/landing apps/hyperfeed/products/*/app); fi

fail=0
for d in "${dirs[@]}"; do
  app="$(basename "$(dirname "$d")")"
  cfg="$d/vercel.json"

  if [[ ! -f "$cfg" ]]; then
    # Hyperfeed's apps: only a cluster serves them (docs/VERCEL.md).
    printf '  %-19s no vercel.json: not on Vercel\n' "$app"; continue
  fi

  out="$(python3 -c "import json,sys; print(json.load(open('$cfg')).get('outputDirectory') or 'dist')")"

  # Every app routes client-side, so a missing SPA rewrite means any non-root
  # path 404s on direct load — including an invite deep link.
  has_spa="$(python3 -c "
import json
c=json.load(open('$cfg'))
print(any(r.get('destination')=='/index.html' for r in c.get('rewrites') or []))")"

  # Without the ignore step Vercel rebuilds this app on every push to the repo,
  # whatever it touched (scripts/vercel-ignore-build.py).
  has_ignore="$(python3 -c "
import json
print(json.load(open('$cfg')).get('ignoreCommand') == 'python3 ../../../scripts/vercel-ignore-build.py')")"

  # Only main deploys. Without this Vercel starts a preview of the app on every
  # push to every PR branch (docs/VERCEL.md).
  main_only="$(python3 -c "
import json
print(json.load(open('$cfg')).get('git') == {'deploymentEnabled': {'**': False, 'main': True}})")"

  if (( BUILD )); then
    pnpm --filter "./$d" build >/tmp/vercel-check-$app.log 2>&1 || {
      printf '  %-19s BUILD FAILED (see /tmp/vercel-check-%s.log)\n' "$app" "$app"; fail=1; continue; }
  fi

  if [[ ! -f "$d/$out/index.html" ]]; then
    printf '  %-19s outputDirectory=%-6s but %s/index.html is MISSING\n' "$app" "$out" "$out"
    fail=1; continue
  fi

  n="$(find "$d/$out" -type f | wc -l | tr -d ' ')"
  printf '  %-19s outputDirectory=%-6s index.html ✓  %4s files  spa-rewrite=%s\n' \
    "$app" "$out" "$n" "$has_spa"
  [[ "$has_spa" == "True" ]] || { echo "      ^ missing SPA rewrite"; fail=1; }
  [[ "$has_ignore" == "True" ]] || { echo "      ^ missing ignoreCommand (scripts/vercel-ignore-build.py)"; fail=1; }
  [[ "$main_only" == "True" ]] || { echo "      ^ git.deploymentEnabled must be {\"**\": false, \"main\": true}"; fail=1; }
done

exit $fail
