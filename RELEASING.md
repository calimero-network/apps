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

## First release after this lands

The first push to `main` after this change selects **all 30 apps for both targets**: the release
machinery (workflows and scripts) is itself an input of every app, and it changed. Apply the admin
checklist in [docs/RELEASE-SETTINGS.md](docs/RELEASE-SETTINGS.md) **first**; until the environments
exist the first run creates them unprotected.

## `pins/staging/` and who writes it

Core's `fleet-bump` workflow writes the pins. It has two modes:

- `mode: cut` writes `pins/staging/` (a candidate core release, published to staging only);
- `mode: promotion` writes `main`'s committed pins (the same set, now production's).

**Until that core change lands, a cut still bumps `main`'s committed pins**, which publishes to both
registries. `main`'s committed pins move only at a promotion.

To see or try the staging set by hand:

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
release is on, dispatch `release.yml` for the app.

## Rollback

Revert the change on `main`. The revert is a normal merge: it publishes a **new** version (a registry
never reuses or lowers a version) to both registries. Withdrawing a published version from a registry
is a registry operation, not something this repository does; none of its workflows or scripts do it.

## Why staging and production versions differ

Each registry owns its version numbers: the next version is the highest published `X.Y.Z` there plus a
patch (`scripts/registry-release.sh next-version`). The two registries are published independently, a
failed or skipped publish on one does not move the other, and a bundle identical to a registry's latest
is not republished there, so the same app is routinely at different versions in each. Each target builds its own bundle (its pins, its cluster and release floor), so the two
bundle hashes differ even for the same source. Staging bundles carry the same signing key as production's;
what separates the registries is the registry, its API key and the staging build's pins, cluster and
mero-tee release floor.
