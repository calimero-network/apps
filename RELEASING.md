# Releasing

How an app in this repo reaches the two app registries. One signed file per version: it goes to
staging first, is tested there, and the same file is promoted to production.

| registry | what it holds |
| --- | --- |
| staging, https://apps.staging.cloud.calimero.network | every version a release PR recorded, signed once, before its e2e |
| production, https://apps.calimero.network | the same files, once their e2e passed |

## The release PR picks the version

Each app records the version it releases in `apps/<app>/logic/release-version` (one line,
`X.Y.Z`). A release is a reviewed pull request that changes that line, and nothing else picks a
number: not the registries, not the workflow. Code merged without a new number is built and tested
by CI but not released.

The number must be above production's newest version of the package. A retry takes the next
number: a version that reached staging and was never promoted is yanked and denied, and is never
used again. CI checks every recorded version against both registries on every pull request
(`python3 scripts/release-plan.py --check`).

`[package].version` in the app's `Cargo.toml` is not the release version; Cargo requires it and a
local `meroctl app pack` without `--app-version` uses it.

## What a merge does

`.github/workflows/release.yml` runs on a push to `main` (only `main`: `scripts/release-target.py`
refuses any other ref).

1. `plan` runs `scripts/release-plan.py`, which compares each app's recorded version with both
   registries:
   - in production already: nothing;
   - at or below production's newest, or yanked on staging: the run fails, naming the app;
   - on staging but not in production: **promote**;
   - on neither: **release**.
2. For each planned app, `publish-component.yml`:
   - **build** (release only, environment `apps-signing`, the only job with `MERO_SIGN_KEY`):
     builds the frontend and the wasm against `main`'s pins, which are production's core, and
     signs once as the recorded version. The frontend is built for production's cluster and
     attestation floor (`CALIMERO_CLUSTER`, `CALIMERO_MIN_RELEASE`).
   - **stage** (release only, environment `apps-publish`, staging key only): publishes that `.mpk`
     to the staging registry.
   - **staged** (no secrets): downloads the version back from the staging registry. It must
     verify, be the planned package and version, continue production's signer, not be yanked,
     and for a release have the bundleHash build signed.
   - **e2e** (no secrets): the app's scenarios on `merod local`, at production's core tag, on the
     wasm packed in that staged file. A fast pre-check.
   - **e2e-staging** (secret `STAGING_E2E_IDENTITY` only): the same scenarios on the staging
     cluster, `eu-shared-staging-1`. Each scenario's owner, the stored staging identity (a
     staging account with a deployer grant there), installs the version on the cluster from the
     staging registry; the cluster must run the staged wasm (its sha256), and the scenario's app
     is created from that release. The other accounts sign up fresh. Staging's nodes run the
     `debug` TEE image, trusted only under the debug profiles (meroctl's
     `--tee-profiles debug --allow-debug-profiles`) at the release the cluster runs now. Each
     scenario's app and organization are deleted afterwards.
   - **promote** (environment `apps-publish`, production key only): the same staged file, its
     hash checked again, uploaded to production. Promotion is automatic once both e2e jobs pass.
3. Runs are serialised per ref and never cancelled mid-publish. A run is idempotent: re-running
   it continues where the last one stopped (a version already on staging is promoted, not
   rebuilt).

Publishing on push is opt-in: with the repository variable `RELEASE_COMPONENTS_ON_PUSH` not `true`,
a push run prints the plan and does nothing; a release is then a dispatch
(`gh workflow run release.yml --ref main -f app=<app>`, or without `-f app` for every app whose
recorded version is not in production yet).

The environments, secrets and variables are an admin's settings:
[docs/RELEASE-SETTINGS.md](docs/RELEASE-SETTINGS.md).

## A version that is never promoted

If either e2e fails after a version reached staging, that version is never promoted. Add it to the signed
deny-list, `release/deny-list.json` (see `release/README.md`): on the merge it is signed and
uploaded to both registries, which yank it and refuse it, and nodes check the same list. Then open
a release PR with the next number. Until it is denied, a re-run of the Release workflow would try
to promote it again.

## Staging and the candidate core

A release is built only from `main`'s pins. `pins/staging/` (below) is still the candidate core's
pin set: CI builds and tests changed apps against it (`components.yml`), so a change that needs
the candidate core is tried on a branch, never released from it.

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
    `chore/core-staging-sdks-X` for npm. Merging it publishes nothing; CI's staging legs
    (`components.yml`) pick it up.
  - `mode: promotion` copies the staged set onto `main`'s committed pins and lockfiles, unchanged,
    then regenerates the committed ABIs and clients with `X`'s meroctl. Dispatch it in core with
    `mode: promotion`, `only: apps`, `surfaces: cargo`, `dry_run: false` and the version `X`, only
    once staging has run `X` and `eu-shared-1` (production) runs `X`. It opens `chore/core-X`;
    merging it publishes nothing: an app ships on the new core with its next release PR.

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

A release PR like any other: the fix and the next number in `release-version`. It is signed once,
staged, tested and promoted when it merges; with push releases off, dispatch `release.yml` on
`main` for the app.

## Rollback

A registry never takes a version twice and never lowers one. To roll an app back, a release PR
reverts the change and records the next number; that version goes through staging and is promoted
like any other.

## Landing this change

1. Wipe the staging registry once, with notice, and reseed it from production's numbers
   (app-registry `docs/runbooks/staging-registry-wipe.md`). Keep `RELEASE_COMPONENTS_ON_PUSH`
   off during the wipe.
2. Check each `release-version` is still production's newest: `python3 scripts/release-plan.py`
   prints `released` for every app and an empty plan. If the old pipeline published a newer
   version after this branch was cut, the recorded one still reads as released: set it to
   production's newest so the file says what production runs.
3. Merge. The push run's plan is empty: nothing is published.
4. The next release PR of one app proves the line: its run stages, tests and promotes one version,
   and `curl -s '<registry>/api/bundles/<package>/<version>'` on both registries returns the same
   `signature`.
