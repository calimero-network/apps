#!/usr/bin/env bash
# Writes each native app's typed contract client from its committed ABI
# (`apps/<app>/logic/res/abi.json`) with core's `meroctl app codegen`: `<Name>Client.swift`
# over the Swift SDK's MeroKit for iOS, `<Name>Client.kt` over the Kotlin SDK's mero-core
# for Android. `--check` (CI: .github/workflows/mobile-clients.yml) regenerates them and
# fails when a committed client differs or is missing.
#
#   scripts/mobile-codegen.sh            # regenerate every client below
#   scripts/mobile-codegen.sh --check    # regenerate, then fail on any difference
#   scripts/mobile-codegen.sh --install  # put the pinned meroctl in $MEROCTL_ROOT/bin first
#
# The generator is core's `meroctl` at the release scripts/install-meroctl.sh
# pins (which `--install` runs), the same one the web apps' `codegen` uses.
# Moving that pin changes what every client looks like, so regenerate them all
# in the same PR.
#
# Every Android module applies the kotlinx.serialization compiler plugin, so the
# Kotlin clients are generated with `--kotlin-serialization-plugin` (core
# 1.0.0-rc.21): the plugin writes each type's `serializer()`, and a hand-written
# one would clash with it.
#
# The web apps' clients are the frontend job's (`pnpm -r codegen`, ci.yml).
set -euo pipefail

ROOT="${MEROCTL_ROOT:-$HOME/.local}"

# app | lang | output directory | client name | Kotlin package
CLIENTS=(
  "mero-ar|swift|apps/mero-ar/mobile/ios/MeroARCore/Sources/MeroARCore/Generated|mero-ar|"
  "mero-chess|swift|apps/mero-chess/mobile/ios/ChessCore/Sources/ChessCore/Generated|mero-chess|"
  "mero-chess|kotlin|apps/mero-chess/mobile/android/app/src/main/kotlin/network/calimero/chess/generated|mero-chess|network.calimero.chess.generated"
  "mero-kombat|swift|apps/mero-kombat/mobile/ios/KombatCore/Sources/KombatCore/Generated|kombat|"
  "mero-kombat|kotlin|apps/mero-kombat/mobile/android/app/src/main/kotlin/network/calimero/kombat/generated|kombat|network.calimero.kombat.generated"
  "merraria|swift|apps/merraria/mobile/ios/MerrariaCore/Sources/MerrariaCore/Generated|merraria|"
  "merraria|kotlin|apps/merraria/mobile/android/app/src/main/kotlin/network/calimero/merraria/generated|merraria|network.calimero.merraria.generated"
  "mero-blocks|swift|apps/mero-blocks/mobile/ios/BlocksCore/Sources/BlocksCore/Generated|blocks|"
  "mero-blocks|kotlin|apps/mero-blocks/mobile/android/app/src/main/kotlin/network/calimero/blocks/generated|blocks|network.calimero.blocks.generated"
  "battleships|swift|apps/battleships/mobile/ios/BattleshipsCore/Sources/BattleshipsCore/Generated|battleships|"
  "battleships|kotlin|apps/battleships/mobile/android/app/src/main/kotlin/network/calimero/battleships/generated|battleships|network.calimero.battleships.generated"
  "mero-crm|swift|apps/hyperfeed/products/mero-crm/mobile/ios/CrmCore/Sources/CrmGenerated|crm|"
  "mero-crm|kotlin|apps/hyperfeed/products/mero-crm/mobile/android/app/src/main/kotlin/network/calimero/crm/generated/client|crm|network.calimero.crm.generated.client"
  "mero-design|swift|apps/hyperfeed/products/mero-design/mobile/ios/DesignCore/Sources/DesignCore/Generated|design|"
  "mero-design|kotlin|apps/hyperfeed/products/mero-design/mobile/android/app/src/main/kotlin/network/calimero/design/generated/client|design|network.calimero.design.generated.client"
  "mero-models|swift|apps/mero-models/mobile/ios/ModelsCore/Sources/ModelsCore/Generated|models|"
  "mero-models|kotlin|apps/mero-models/mobile/android/app/src/main/kotlin/network/calimero/models/generated/client|models|network.calimero.models.generated.client"
  "mero-pass|swift|apps/hyperfeed/products/mero-pass/mobile/ios/PassCore/Sources/PassGenerated|pass|"
  "mero-pass|kotlin|apps/hyperfeed/products/mero-pass/mobile/android/app/src/main/kotlin/network/calimero/pass/generated/client|pass|network.calimero.pass.generated.client"
  "mero-pixart|swift|apps/mero-pixart/mobile/ios/PixartCore/Sources/PixartCore/Generated|pixart|"
  "mero-pixart|kotlin|apps/mero-pixart/mobile/android/app/src/main/kotlin/network/calimero/pixart/generated/client|pixart|network.calimero.pixart.generated.client"
  "mero-sign|swift|apps/hyperfeed/products/mero-sign/mobile/ios/SignCore/Sources/SignCore/Generated|sign|"
  "mero-sign|kotlin|apps/hyperfeed/products/mero-sign/mobile/android/app/src/main/kotlin/network/calimero/sign/generated/client|sign|network.calimero.sign.generated.client"
  "mero-updates|swift|apps/mero-updates/mobile/ios/UpdatesCore/Sources/UpdatesCore/Generated|updates|"
  "mero-updates|kotlin|apps/mero-updates/mobile/android/app/src/main/kotlin/network/calimero/updates/generated/client|updates|network.calimero.updates.generated.client"
  "mero-vote|swift|apps/mero-vote/mobile/ios/VoteCore/Sources/VoteCore/Generated|vote|"
  "mero-vote|kotlin|apps/mero-vote/mobile/android/app/src/main/kotlin/network/calimero/vote/generated/client|vote|network.calimero.vote.generated.client"
  "mero-sheets|swift|apps/hyperfeed/products/mero-sheets/mobile/ios/SheetsCore/Sources/SheetsCore/Generated|sheets|"
  "mero-sheets|kotlin|apps/hyperfeed/products/mero-sheets/mobile/android/app/src/main/kotlin/network/calimero/sheets/generated/client|sheets|network.calimero.sheets.generated.client"
  "mero-stream|swift|apps/mero-stream/mobile/ios/StreamCore/Sources/StreamCore/Generated|stream|"
  "mero-stream|kotlin|apps/mero-stream/mobile/android/app/src/main/kotlin/network/calimero/stream/generated|stream|network.calimero.stream.generated"
  "mero-forum|swift|apps/mero-forum/mobile/ios/ForumCore/Sources/ForumCore/Generated|forum|"
  "mero-forum|kotlin|apps/mero-forum/mobile/android/app/src/main/kotlin/network/calimero/forum/generated|forum|network.calimero.forum.generated"
  "mero-issue-tracker|swift|apps/hyperfeed/products/mero-issue-tracker/mobile/ios/IssueTrackerCore/Sources/IssueTrackerCore/Generated|issue-tracker|"
  "mero-issue-tracker|kotlin|apps/hyperfeed/products/mero-issue-tracker/mobile/android/app/src/main/kotlin/network/calimero/issues/generated|issue-tracker|network.calimero.issues.generated"
  "mero-standup|swift|apps/mero-standup/mobile/ios/StandupCore/Sources/StandupCore/Generated|standup|"
  "mero-standup|kotlin|apps/mero-standup/mobile/android/app/src/main/kotlin/network/calimero/standup/generated|standup|network.calimero.standup.generated"
  "mero-calendar|swift|apps/hyperfeed/products/mero-calendar/mobile/ios/CalendarCore/Sources/CalendarContract/Generated|calendar|"
  "mero-calendar|kotlin|apps/hyperfeed/products/mero-calendar/mobile/android/app/src/main/kotlin/network/calimero/calendar/generated|calendar|network.calimero.calendar.generated"
  "mero-docs|swift|apps/hyperfeed/products/mero-docs/mobile/ios/DocsCore/Sources/DocsCore/Generated|docs|"
  "mero-docs|kotlin|apps/hyperfeed/products/mero-docs/mobile/android/app/src/main/kotlin/network/calimero/docs/generated|docs|network.calimero.docs.generated"
  "mero-tag|swift|apps/mero-tag/mobile/ios/TagCore/Sources/TagCore/Generated|tag|"
  "mero-chat|kotlin|apps/hyperfeed/products/mero-chat/mobile/android/app/src/main/kotlin/network/calimero/chat/generated/client|chat|network.calimero.chat.generated.client"
)

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$here"

check=false
for arg in "$@"; do
  case "$arg" in
    --check) check=true ;;
    --install)
      MEROCTL_ROOT="$ROOT" scripts/install-meroctl.sh
      export PATH="$ROOT/bin:$PATH"
      ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

command -v meroctl >/dev/null || { echo "meroctl is not on PATH (run with --install)" >&2; exit 1; }

outs=()
for entry in "${CLIENTS[@]}"; do
  IFS='|' read -r app lang out name package <<<"$entry"
  args=(app codegen --abi "$(python3 scripts/app_dirs.py "$app")/logic/res/abi.json" --lang "$lang" --name "$name" --no-openapi -o "$out")
  [ -n "$package" ] && args+=(--package "$package")
  [ "$lang" = kotlin ] && args+=(--kotlin-serialization-plugin)
  meroctl "${args[@]}"
  outs+=("$out")
done

if $check; then
  # Untracked output is invisible to `git diff`, so an uncommitted client would pass.
  git add --intent-to-add -- "${outs[@]}"
  if ! git diff --quiet -- "${outs[@]}"; then
    echo "::error::a generated mobile client is stale. Run 'scripts/mobile-codegen.sh --install' and commit."
    git --no-pager diff --stat -- "${outs[@]}"
    git --no-pager diff -- "${outs[@]}" | head -200
    exit 1
  fi
  echo "generated mobile clients match the committed ABIs"
fi
