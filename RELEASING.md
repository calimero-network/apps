# Releasing

How an app in this repo reaches the two app registries:

| target | registry | core it is built and tested against |
| --- | --- | --- |
| staging | https://apps.staging.cloud.calimero.network | `pins/staging/` (1.0.0-rc.43 on 2026-12-09, what `eu-shared-staging-1` runs) |
| production | https://apps.calimero.network | `main`'s committed pins (1.0.0-rc.44 on 2026-12-09, what `eu-shared-1` runs) |

## One branch

Every app PR merges to `main`. There is no production branch and no staging branch:
`scripts/release-target.py` releases only `refs/heads/main`, to both targets, and refuses any other ref.

`main`'s committed pins and lockfiles are production's. The staging set lives beside them in
`pins/staging/`: `pins.toml` (every pin, keyed as `scripts/pins.py` names it) plus a copy of every
lockfile. The two sets are separate inputs to the same source tree.

## What a merge builds

`.github/workflows/release.yml` runs on a push to `main`:

1. `select` asks `scripts/release-select.py` which (app, target) pairs changed **since the last
   successful push release run** of `main` (not since the push's own parent, so a failed or
   superseded run's apps are retried by the next merge). An app is selected for both targets when
   its own files, a package its frontend imports, or the shared release inputs changed. Pin changes
   are per target: a change to `main`'s committed pins or lockfiles selects production only, a
   change under `pins/staging/` selects staging only. A merge that touches nothing an app builds
   from skips that app.
2. For each selected pair, `publish-component.yml` runs **check, build, e2e, publish**:
   - **build** applies the target's pins (`python3 scripts/apply-pins.py staging`, or verifies the
     committed tree for production), builds the wasm and the frontend, then signs. It runs in
     environment `apps-signing` and is the only job that reads `MERO_SIGN_KEY`, written to disk after the
     wasm and frontend builds.
   - **e2e** has no secrets. It runs the app's scenarios on `merod local`, at the target's core tag,
     against the very `.mpk` and wasm build produced (their hashes are checked first).
   - **publish** runs in environment `apps-publish` with only that target's registry key. It checks the
     hash again, skips a bundle identical to the registry's latest, refuses a re-run of an older run
     that `main` has moved past (`scripts/release-stale-gate.sh`), and uploads.
3. Runs are serialised per ref and never cancelled mid-publish.

Publishing on push is opt-in: with the repository variable `RELEASE_COMPONENTS_ON_PUSH` not `true`,
a push run reports what it would have released and cancels itself, so that it never becomes the base
the next push measures from. A release is then a dispatch (`gh workflow run release.yml -f app=<app>`,
or without `-f app` for every app; both targets).

The environments, secrets and variables are an admin's settings:
[docs/RELEASE-SETTINGS.md](docs/RELEASE-SETTINGS.md). The mechanics, job by job, are in
[docs/COMPONENT-APPS.md](docs/COMPONENT-APPS.md#release-to-the-app-registry).

## `pins/staging/` and who writes it

Core's `fleet-bump` workflow (`.github/workflows/fleet-bump.yml` in calimero-network/core) writes
both sets. Which behaviour a run gets depends on two things: whether core's fleet-bump change
(branch `ci/fleet-bump-apps-pins`) has merged, and whether `main` here has `pins/staging/`.

- **Old fleet-bump (core before that change), any `main`.** It has no modes: every core release
  opens `chore/core-X` (cargo) and `chore/core-sdks-X` (npm), which rewrite `main`'s committed
  pins and lockfiles straight to `X` and never touch `pins/staging/`. On a `main` with
  `pins/staging/` such a pull request is **red**: the `pins` job's promotion guard
  (`scripts/apply-pins.py --check-promotion`, below) refuses every committed pin that moves to a
  value `pins/staging/pins.toml` does not hold. Close it unmerged; do not hand-sync
  `pins/staging/` to make it pass.
- **New fleet-bump, `main` without `pins/staging/`.** Both modes fall back to the old rewrite of
  the committed pins, with a warning. That is today's behaviour, unchanged.
- **New fleet-bump, `main` with `pins/staging/`** (this repository once this change lands):
  - `mode: cut` (what core's `release.yml` runs on every release) moves `pins/staging/` only:
    `pins.toml` and the lockfiles beside it, on the branch `chore/core-staging-X` for cargo and
    `chore/core-staging-sdks-X` for npm. Merging it publishes nothing to production; staging
    builds pick it up. Its staging builds are only meaningful once `eu-shared-staging-1` runs `X`.
  - `mode: promotion` copies the staged set onto `main`'s committed pins and lockfiles, unchanged,
    then regenerates the committed ABIs and clients with `X`'s meroctl. Dispatch it in core with
    `mode: promotion`, `only: apps`, `surfaces: cargo`, `dry_run: false` and the version `X`, only
    once staging has run `X` and `eu-shared-1` (production) runs `X`. It opens `chore/core-X`;
    merging it publishes every app to production.

So `main`'s committed pins move only at a promotion, and the guard enforces it: on every pull
request, every committed pin whose value changed since the base must now equal its
`pins/staging/pins.toml` value, and when any pin moved, every changed lockfile must be
byte-identical to its `pins/staging/` copy. A pull request that moves no pin may change lockfiles
(an app adding a dependency); `--check staging` then requires the staged copy to follow. New keys
(a new app) are exempt. On failure the job names each pin with its old, new and staged value.

```bash
python3 scripts/apply-pins.py --check-promotion --base origin/main   # what the pins job runs
```

A pull request that moves a value in both sets at once (a non-core package bumped in `main` and
in `pins/staging/` together) passes the guard. A core version reaches `pins/staging/` through a
cut, and `main` through a promotion, never by hand.

Every npm pin in `pins/staging/pins.toml` names one exact version (`1.0.0-rc.43`, not
`^1.0.0-rc.43`): the version `pins/staging/pnpm-lock.yaml` resolves. A range there lets the next
lock refresh pick any later version it covers (an abandoned candidate included), and core's cut
moves only pins it can read as a version. `apply-pins.py --check staging` refuses a range.

## Landing this change

This change and core's fleet-bump change land together, in this order. The order matters
because the release machinery has never run in Actions: the first push run after the merge
would select every app for both targets (60 legs) and publish them unsupervised, and an
old-style bump merged after it would move production's pins with no staging gate.

`main` reached rc.44 through apps pull requests #1117 and #1118 (the old one-set rc.44 bumps of
the Rust SDK and of the JS SDKs and components), merged on 2026-12-09 before this change landed.

1. Merge core's fleet-bump change (`ci/fleet-bump-apps-pins`). Nothing changes here until step 4:
   without `pins/staging/` on `main`, a cut still falls back to the old rewrite.
2. Set the repository variable `RELEASE_COMPONENTS_ON_PUSH` to `false`.
3. Apply steps 1 and 2 of [docs/RELEASE-SETTINGS.md](docs/RELEASE-SETTINGS.md) (the environments
   and their secrets).
4. Merge this branch. Its push run lists the 60 legs it would release and cancels itself.
5. Dispatch one app: `gh workflow run release.yml --ref main -f app=kv-store`. Check both targets:
   the run's staging and production legs are green, and each registry lists the new version
   (`curl -s 'https://apps.staging.cloud.calimero.network/api/bundles?package=com.calimero.kv-store'`
   and the same on `https://apps.calimero.network`).
6. Set `RELEASE_COMPONENTS_ON_PUSH` back to `true`. The next push run then selects all 60 legs (30
   apps × 2 targets), measured from the base below.

If a core release is cut between steps 1 and 4, it opens an old-shape `chore/core-X` (no
`pins/staging/` on `main` yet): close it unmerged, and after step 4 re-dispatch core's `fleet-bump` with
`mode: cut`, `only: apps` and that version.

**The selection base across the switch.** `select` measures from the last *successful push* run of
`release.yml` on `main`. A push run with the variable not `true` cancels itself, and a cancelled
run never becomes a base; a dispatch is not a push run and never becomes one either. So steps 4
and 5 leave the base where it was (the last green push release before this change: on 2026-12-09 that was e010b1981, the #1118
merge, or 7282a333a once the #1117 run goes green), and
the first push after step 6 selects every app for both targets, because the release machinery is
itself an input of every app. Every later push measures from that run once it is fully green.

**A failed leg.** One red leg keeps the base where it was, so the next merge rebuilds all 60 legs
again until one push run is fully green. Re-run the failed jobs (`gh run rerun <run-id> --failed`)
while that run's commit is still `main`'s tip; once `main` has moved past it,
`scripts/release-stale-gate.sh` refuses its publish, and the next push run retries instead.

## Trying the staging set by hand

```bash
python3 scripts/apply-pins.py --check staging      # its lockfiles agree with its pins and manifests
python3 scripts/apply-pins.py --check production    # the same for the committed set
python3 scripts/apply-pins.py staging               # swap the staging set into your working tree
```

`apply-pins.py staging` rewrites tracked pin files and lockfiles; run it on a throwaway branch or
discard the changes after (`git restore .`). `apply-pins.py production` changes nothing and fails if
the tree is not the committed state. Both sets are checked on every pull request by the `pins` job in `ci.yml`.

## A change that needs an SDK API production does not have

Keep it on a branch. It must not merge to `main` while production's pins lack the API: `main` builds
against production's core too, so the build would break or publish a bundle the production fleet's
nodes cannot run. To try it against the staging core, apply the staging set on the branch
(`python3 scripts/apply-pins.py staging`), build and run the app there, then rebase onto `main` once
the promotion has landed. A PR's `components.yml` run builds and tests the changed apps on both
sets, so the staging legs show whether it works on the candidate core.

## Hotfix

A normal PR to `main`. There is no faster lane: it is built and tested against both sets and
published to both registries as soon as it merges. If a hotfix must go out before the push
release is on, dispatch `release.yml` on `main` for the app (`gh workflow run release.yml --ref main
-f app=<app>`; a dispatch from any other ref is refused). Adding `-f version=X.Y.Z` forces that
version and is never skipped as identical to the registry's latest; it applies to both targets, so
use it only when both registries are free at that number.

## Rollback

There is no yank, unpublish or withdraw in this repository or in `meroctl`. The only rollback is to
revert the change on `main`. The revert is a normal merge: it publishes a **new** version (a registry
never reuses or lowers a version) to **both** registries. Reverting a production promotion is the
change that moves production's pins back.

## Why staging and production versions differ

Each registry owns its version numbers: the next version is the highest published `X.Y.Z` there plus a
patch (`scripts/registry-release.sh next-version`). The two registries are published independently, a
failed or skipped publish on one does not move the other, and a bundle identical to a registry's latest
is not republished there, so the same app is routinely at different versions in each. Each target builds its own bundle (its pins, its cluster and release floor), so the two
bundle hashes differ even for the same source. Staging bundles carry the same signing key as production's;
what separates the registries is the registry, its API key and the staging build's pins, cluster and
mero-tee release floor.
