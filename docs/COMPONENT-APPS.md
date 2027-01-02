# Component apps

How an app in this repo runs on Calimero 1.0: a contract on core's **component
SDK** (`calimero-sdk`, a `calimero:app` WebAssembly component on the node's
wasmtime runtime), developed against **`merod local`**, and a frontend that
talks to **Calimero Cloud** in production and to the local nodes in development
through mero-js's **`CalimeroClient`**.

The developer tool is core's **`meroctl`** (1.0.0-rc.24 or later):
`meroctl app new my-app` starts an app from this repo's `apps/kv-store` (the
default template), `meroctl local dev apps/<app>` runs it on a local cluster
with its frontend, and `meroctl app pack`, `app inspect` and `app codegen`
build, check and type it. Install it with core's installer (into
`~/.local/bin`, checked against the release's `SHA256SUMS`):

```bash
curl -fsSL https://raw.githubusercontent.com/calimero-network/core/master/scripts/install.sh | sh
```

Every app in this repo is now a component app: each moved in a PR of its own
from the v1 SDK (wasmer, merobox, `MeroJs`), and no v1 app remains.
[`apps/kv-store`](../apps/kv-store) was the first and is the template for a new
one; [Porting an app](#porting-an-app-the-checklist) is the checklist the ports
followed.

- [The pieces](#the-pieces)
- [Layout of a component app](#layout-of-a-component-app)
- [Build, test, bundle](#build-test-bundle)
- [Local development on merod local](#local-development-on-merod-local)
- [The frontend: local in dev, Cloud in production](#the-frontend-local-in-dev-cloud-in-production)
- [The app's typed client](#the-apps-typed-client)
- [CI](#ci)
- [Moving to a new core release](#moving-to-a-new-core-release)
- [Migration guide: v1 SDK to the component SDK](#migration-guide-v1-sdk-to-the-component-sdk)
- [Porting an app: the checklist](#porting-an-app-the-checklist)
- [What the component SDK does not have yet](#what-the-component-sdk-does-not-have-yet)

## The pieces

| | what | where |
|---|---|---|
| core pin | `component-core-tag` (now `1.0.0-rc.23`) and `component-min-runtime-version` | root `Cargo.toml`, `[workspace.metadata.mero-apps]` |
| developer CLI and CI builder | core's `meroctl`: `app new`, `app build`, `app pack`, `app inspect`, `app abi show`, `app codegen`, `local up \| dev \| test`, at the release `scripts/install-meroctl.sh` pins; CI builds, packs and signs every release with it | [core](https://github.com/calimero-network/core) releases |
| build script | `scripts/component-build.sh <logic>`: `meroctl app build` into `res/<lib>.wasm` and `meroctl app abi show` into `res/abi.json`, the file CI diffs | [`scripts/component-build.sh`](../scripts/component-build.sh) |
| local cluster | `meroctl local dev apps/<app>`; the repo's own `pnpm dev:local <app>`, `pnpm merod-local up \| deploy \| e2e` | [`packages/merod-local`](../packages/merod-local) |
| frontend helper | `@calimero-apps/connect`: target (local / cloud) from env, the client, the stored session | [`packages/connect`](../packages/connect) |
| CI | `Components` workflow | [`.github/workflows/components.yml`](../.github/workflows/components.yml) |
| JS client | `@calimero-network/mero-js` 33 via `"catalog:component"` | `pnpm-workspace.yaml` |

`meroctl app pack` writes the same `.mpk` a single-service v1 app got from
`cargo mero bundle` (`manifest.json` signed with core's own signer, `app.wasm`,
`frontend/…`), from the same `[package.metadata.calimero]` table, and the node
verifies it with the same `calimero-bundle`. The manifest has no `abi` artifact: a component carries
its ABI in its own `calimero:abi` section, which is what the node reads.

## Layout of a component app

A Hyperfeed product lives in `apps/hyperfeed/products/<app>/` instead, with the same
layout; where this page says `apps/<app>`, read that folder for one.

```
apps/<app>/
├── logic/                      a STANDALONE crate: its own [workspace] and Cargo.lock
│   ├── Cargo.toml              calimero-sdk @ component-core-tag; [package.metadata.calimero]
│   ├── src/lib.rs              #[app::state], #[app::logic], #[app::event], #[app::error]
│   ├── tests/common/mod.rs     builds the crate once per test run (core's calimero-app-build)
│   ├── tests/harness.rs        TestApp: the component on core's real wasmtime engine
│   ├── tests/scenarios.rs      every scenarios/*.json in the harness
│   ├── scenarios/<name>.json   neutral steps: run by cargo test AND on merod local (e2e)
│   ├── scenarios/<name>.org.json   the org the scenario needs
│   └── res/abi.json            the component's ABI, committed, diffed in CI
└── app/                        Vite + React; mero-js CalimeroClient via @calimero-apps/connect
```

The crate is excluded from the root Cargo workspace (`[workspace].exclude` in
the root `Cargo.toml`): the root's `apps/*/logic` glob would otherwise match a
manifest that is its own workspace root, which cargo refuses. Being out of that
workspace is also what takes the app out of the v1 pipeline, which finds its
apps through `cargo metadata` of the root workspace. The pin cannot be inherited
from `[workspace.dependencies]` either, so
`scripts/check-component-pins.py` asserts every component crate names
`component-core-tag`.

`Cargo.toml` of a component app:

```toml
[package]
name = "my-app"
version = "0.1.0"
edition = "2021"
publish = false

[lib]
crate-type = ["cdylib"]

[dependencies]
calimero-sdk = { git = "https://github.com/calimero-network/core", tag = "1.0.0-rc.10" }

[target.'cfg(not(target_arch = "wasm32"))'.dev-dependencies]
calimero-sdk       = { git = "https://github.com/calimero-network/core", tag = "1.0.0-rc.10", features = ["testing"] }
calimero-app-build = { git = "https://github.com/calimero-network/core", tag = "1.0.0-rc.10" }
serde_json = "1"

[package.metadata.calimero]
package = "com.calimero.my-app"
name = "My App"
min-runtime-version = "1.0.0-rc.10"
# … the same keys as a v1 app (icon, frontend, frontend-dir, tags, …)

[workspace]
```

## Build, test, bundle

```bash
rustup target add wasm32-wasip2

meroctl local test apps/<app>/logic                                       # harness + scenarios (cargo test)
scripts/component-build.sh apps/<app>/logic                                # res/<lib>.wasm + res/abi.json
meroctl app pack apps/<app>/logic                                         # logic/dist/<package>-<version>.mpk, dev key
meroctl app signer new key.json                                           # once: a production signing key
meroctl app pack apps/<app>/logic --key key.json --app-version 1.2.3
meroctl app inspect <file.mpk>                                            # verified manifest + signer
```

`meroctl app build` is core's `build_component`: `cargo build --release
--target wasm32-wasip2`, then the `calimero:abi` section lifted to the
component's top level; `scripts/component-build.sh` then writes the ABI to
`res/abi.json` (`meroctl app abi show`), the file CI diffs. `meroctl app pack
DIR` reads the crate's `[package.metadata.calimero]` (`package`,
`min-runtime-version`, `frontend-dir`) and `version`, builds the component
itself unless `--wasm` names one, and packs `frontend-dir` when it exists
(`--no-frontend` skips it). CI always passes `--wasm`: meroctl 1.0.0-rc.24's own
build ignores `CARGO_TARGET_DIR` (core#5064), and `scripts/component-build.sh`
hands it an absolute `--target-dir`.
Without `--key` it signs with the well-known development key (fine on `merod
local`, refused by the registry).

## Local development on merod local

`merod local` is core's development cluster in one process: three nodes on
`127.0.0.1:2501-2503`, mock attestation, a development storage key, passkey
ceremonies trusted from `http://localhost:3000` and `http://localhost:5173`. It
replaces merobox and Docker for component apps.

```bash
meroctl local dev apps/<app>     # cluster + build + upload + .env.development.local + pnpm dev on :5173, rebuilt on save
```

`meroctl local dev` starts the cluster unless one runs (`meroctl local up`,
saved as the node `local`; `meroctl local status`, `meroctl local down`), with
`merod` from the `PATH` or `MEROD`, or the release's image with `--docker`.
The repository's own runner does the same in its own way and stays the one CI
uses:

```bash
# merod at component-core-tag, once (either):
curl -fsSL https://github.com/calimero-network/core/releases/download/1.0.0-rc.10/merod_x86_64-unknown-linux-gnu.tar.gz | tar xz
cargo install --locked --git https://github.com/calimero-network/core --tag 1.0.0-rc.10 merod

pnpm dev:local <app>             # everything below in one command; Ctrl-C stops it all
```

`pnpm dev:local <app>`:

1. starts `merod local` (state and log in `.merod-local/`, kept across runs;
   `--fresh` starts over), or uses one already running on :2501;
2. builds the component (`scripts/component-build.sh`, meroctl app build);
3. signs up a throwaway deployer account with a software passkey and uploads
   the component as a raw bundle (`POST /bundles`, development clusters only);
4. writes `apps/<app>/app/.env.development.local` (gitignored):
   `VITE_CALIMERO_TARGET=local`, `VITE_CALIMERO_NODES`, `VITE_CALIMERO_BUNDLE`;
5. runs the app's Vite dev server on exactly `http://localhost:5173/` and prints it.

In the browser you sign up with a real passkey; the app creates **your own**
instance from that bundle. A raw bundle no package ships is visible to every
account on the cluster, which is why the deployer and you need not be the same
account. The pieces run separately too:

```bash
pnpm merod-local up [--fresh]         # the cluster in this terminal
pnpm merod-local deploy <app>         # build + upload + .env.development.local, against a running cluster
pnpm merod-local e2e <app>            # the app's scenarios on the cluster (fresh one if none runs)
```

`MEROD_BIN` names the merod binary; `--wasm FILE` uses a component built
elsewhere.

## The frontend: local in dev, Cloud in production

```ts
import { appSource, connectTarget, createClient, SessionStore } from "@calimero-apps/connect";
import { MyAppClient } from "./generated/client";      // see "The app's typed client"

// local in `vite`, cloud in `vite build`; on a page the cluster serves, its own node list
const target = await connectTarget(import.meta.env, { app: "my-app" });
const client = await createClient(target);              // CalimeroClient
const sessions = new SessionStore("my-app", target);    // per app and per target
sessions.restore(client);

await client.signUp(browserPasskey(), name);            // or signIn(browserPasskey())
sessions.sync(client);
const app = await client.createApp("my-app", appSource(import.meta.env, "com.calimero.my-app"));
const my = new MyAppClient(client, app, { after: () => sessions.sync(client) });
await my.set({ key: "a", value: "1" });
```

| env | local (dev server) | cloud (production build) |
|---|---|---|
| `VITE_CALIMERO_TARGET` | `local` (default under `vite`) | `cloud` (default under `vite build`), or `node` for an attested node reached by URL |
| `VITE_CALIMERO_NODES` | written by `dev:local`; default `127.0.0.1:2501-2503` | `node` only, **required**: the node's `https` URLs |
| `VITE_CALIMERO_BUNDLE` | written by `dev:local` | — (instances come from the package) |
| `VITE_CALIMERO_CLUSTER` | — | the cluster's name in the cloud's node directory: optional override: without it a served page connects to the cluster serving it, and any other page to the primary cluster running the app's package (`GET {directory}/package/{package}`); when none does, the page shows the shared listing (`<AppListing>`, `@calimero-apps/passkey`): "Open {App}" at the copy Calimero Cloud serves, `https://{label}.apps.calimero.network/`, and a link to deploy it on Calimero Cloud |
| `VITE_CALIMERO_MIN_RELEASE` | — | **required**: the lowest mero-tee release a node may run |
| `VITE_CALIMERO_ZONE`, `VITE_CALIMERO_DIRECTORY` | — | optional: zone first; another directory |
| `VITE_CALIMERO_ENV` | — | optional: `staging` for a build no cluster serves (a Vercel preview): staging's directory, and its debug images trusted. Ignored on a page a cluster serves: there the hostname alone decides, so a bundle served on production trusts `locked-read-only` only |
| `VITE_CALIMERO_PACKAGE`, `VITE_CALIMERO_VERSION` | — | optional: default the app's package, newest version |

- **Local**: `new CalimeroClient({ baseUrl, nodes, policy: { allowMock: true } })`,
  failing over across the three nodes. Mock quotes are trusted for a local
  target only.
- **One target, set at start.** The build's environment fixes where the
  service connects; there is no cloud/node picker, and the sign-in screen only
  offers a passkey sign-in or sign-up. Old flows that asked the person for a
  node URL or a "Cloud" tab are removed in every port.
- **Node** (`VITE_CALIMERO_TARGET=node`): an attested node the operator runs,
  reached by its `https` URLs with no directory, under the same release policy
  as the cloud. It is a cloud target with `direct: true`, so app code needs no
  case for it.
- **Cloud**: `CalimeroClient.connect({ cluster, policy: { release: { minReleaseVersion } } })`:
  the node list comes from the cloud's node directory, every node is attested
  under that policy before anything is sent, and calls fail over between nodes
  with the same idempotency key. A production build without a cluster or a
  release floor throws `ConfigError` at start instead of connecting anywhere.
- **Where the production frontend lives.** A Cloud node trusts passkey
  ceremonies from its configured origins and from the frontends **it serves
  from a package's bundle**, each on the package's own origin
  (`{label}.{apps_domain}`; core `crates/node/src/app_host.rs`). So the
  production frontend is the one packed into the `.mpk` (`frontend-dir`), not a
  copy on a static host: a page on another origin (a `*.vercel.app` deploy) is
  outside the relying party and cannot sign in. A session opened there is bound
  to the package, which is why production instances are created from
  `{ package }`.
- **On a served page** the node publishes the cluster's API URLs at
  `/.well-known/calimero.json`, and the page's CSP (`connect-src`) allows
  those origins only. `connectTarget` reads that list and the client uses it
  directly; the node directory is used everywhere else. The same file also
  names the serving cluster (merod's `--cluster`), and a served page takes its
  cluster from it at runtime (else from its own host), never from the build's
  `VITE_CALIMERO_CLUSTER`: one signed bundle staged and then promoted keys its
  sessions and finds Home on whichever cluster serves it. What it trusts stays
  compiled in: the floor is the build's `VITE_CALIMERO_MIN_RELEASE`, and the
  trust profile comes from the page's hostname alone.
- **Sessions** are stored per app and per target (`calimero-session:<app>:<target>`),
  so a dev session never reaches a cloud cluster. The client swaps the
  single-use refresh token on a `401`; `SessionStore.sync(client)` after a
  request keeps the stored copy current.
- **Passkey step-ups**: a `confirm` method answers `412 CONFIRM_REQUIRED`; the
  generated client's method takes the answer as `{ confirm: passkeyConfirm(passkey) }`
  (mero-js's other step-ups, `orgs.inviteCreate` and the rest, take the same option).
- **Errors** are typed (`AppError` with `appCode` and `fields`, `TrapError`,
  `LoginRequired`, `ConfirmRequired`, `NotFound`, …); `describeError(e)` is a
  one-line message for the UI.

## The app's typed client

A frontend calls its contract through the class core's `meroctl app codegen`
writes from the app's committed ABI, never through `client.apps.call` /
`client.apps.view` with method names in strings. [`apps/kv-store`](../apps/kv-store)
is the worked example; core's guide is `docs/src/content/docs/build/guides/typed-clients.mdx`
at the generator's tag.

```bash
scripts/install-meroctl.sh            # once: meroctl at its pinned release, into ~/.local/bin
pnpm -F <app> codegen                 # logic/res/abi.json -> app/src/generated/client.ts
```

How an app adopts it:

1. In `app/package.json`, a `codegen` script, with `--name` the app's directory
   (it names the class: `kv-store` gives `KvStoreClient`):

   ```json
   "codegen": "meroctl app codegen --abi ../logic/res/abi.json --lang ts --name <app> --no-openapi -o src/generated"
   ```

   Run it and **commit** `src/generated/client.ts`. It is generated from
   the committed ABI, so every build, `tsc -b`, Vercel and a fresh clone work
   without a Rust toolchain. Add `"src/generated/*.ts"` to `tsconfig.test.json`'s
   `include` (the test project compiles what the tests import).
2. Build the class where the app has a signed-in client and an instance, with
   `after` syncing the stored session (mero-js refreshes it without an event):

   ```ts
   const kv = useMemo(
     () => (client && opened ? new KvStoreClient(client, opened.appId, { after }) : null),
     [client, opened, after],
   );
   ```

   Components take the class (`kv: KvStoreClient`) and call its methods with
   the ABI's argument records (`kv.set({ key, value })`); the event stream is
   `kv.events(from, signal)`, typed by `AppEvent`. A `confirm` method takes
   `{ confirm: passkeyConfirm(passkey) }` as its last argument.
3. Delete the hand-written wrapper and its method lists. Its test becomes
   `src/client.test.ts` (copy kv-store's): the class has exactly the ABI's
   methods, sends each one as a call or a view with the ABI's parameter names,
   runs `after` on failures too, and a `CalimeroClient` still satisfies the
   generated `AppTransport` (a compile-time line, so a mero-js bump that breaks
   it fails `tsc -b`).
4. Screen tests build the real class over a fake transport
   (`{ apps: { call, view }, async *events() {} }`, or `withRoutes(...)` from
   `@calimero-apps/connect/testing`) rather than mocking the class: it has
   private fields, so an object literal does not type as it.

Kept fresh by CI: `ci.yml`'s `frontend` job installs `meroctl` with
`scripts/install-meroctl.sh`, runs every app's `codegen`, and fails when
`apps/*/app/src/generated` differs from what is committed; the `rust` job of
`components.yml` already fails when `logic/res/abi.json` differs from the
build. So a contract change is: build (`res/abi.json`, above), `pnpm -F <app>
codegen`, fix what `tsc -b` now reports, commit all three.

The generator has its own pin (`TAG="${MEROCTL_TAG:-…}"` in `scripts/install-meroctl.sh`, a
core release, which core's fleet bump moves), which may run ahead of
`component-core-tag`: moving it regenerates every app's client (and
`scripts/mobile-codegen.sh`'s native ones) in the same PR. A record or enum type in the ABI is an interface or a
union only when the contract derives `Record` or `AbiType` and was built at
`1.0.0-rc.18` or later; otherwise it is `unknown`, so cast it where it is used.
A plain serde record whose `u64` / `i64` / `Vec<u8>` fields travel as JSON
numbers and arrays (v1's shapes) derives `AbiType` with `#[abi(plain)]` on the
struct or the field (core 1.0.0-rc.21): the ABI then says `u64_number` /
`i64_number` / `byte_list` and the client types them `number` / `number[]`,
with the JSON unchanged. A field with `#[serde(default)]` is optional in the
ABI from the same release.

## CI

`.github/workflows/components.yml`, alongside `ci.yml`:

| job | runs (pull request) | what |
|---|---|---|
| `checks` | always | `check-component-pins.py` (+ its test); `packages/connect` and `packages/merod-local` typecheck and test |
| `rust` | per app whose contract changed (`logic/**`, or the icon its manifest packs) | `cargo fmt --check`; `cargo clippy -D warnings` on the host (tests included) and on `wasm32-wasip2`; `cargo test` (TestApp harness + scenarios); release build (`scripts/component-build.sh`); committed `res/abi.json` current; a dev-signed `.mpk` packed and verified (`meroctl app pack`, `meroctl app inspect`) |
| `e2e` | per app whose contract changed; every app when the JS that drives a node changed | core's release `merod` at `component-core-tag` (checked against its `SHA256SUMS`), `merod local`, then `pnpm merod-local e2e <app>`: every `scenarios/*.json` as real accounts on three nodes. A leg whose contract did not change builds its own release wasm instead of waiting on a `rust` leg |
| `browser` | per app with `app/playwright.config.ts` whose frontend, contract, imported packages or harness inputs changed | its Playwright suite on `merod local` |
| `cross-app` | Chat, Home or KV Store, `e2e/cross-app` or a package they import changed | the cross-app suite |
| `ok` | always | fails if any job above failed or was cancelled: the one check to require |

The frontend (`lint`, `typecheck`, `test`, `build`, and the generated client's
freshness: [The app's typed client](#the-apps-typed-client)) is `ci.yml`'s
`frontend` job, over the members a change reaches.

`python3 scripts/ci-scope.py components --explain <paths>` prints which jobs a
change runs and why. The workflow, meroctl's pin (`scripts/install-meroctl.sh`),
`scripts/component-build.sh`, the scope scripts
and the core pin in the root `Cargo.toml` run everything; `packages/merod-local`,
the root `package.json` and a moved catalog or lockfile pin run every `e2e`,
`browser` and `cross-app` leg without rebuilding every contract; an app's
`mobile/`, README or docs run nothing here. A push to `main` runs everything.

All Rust jobs share one cache entry (every app pins the same core), saved only
by `main`: one 1.1 GB entry per app overflowed the repository's 10 GB, so every
leg used to compile core from scratch.

### Release to the App Registry

One branch, two builds, two registries: [`RELEASING.md`](../RELEASING.md) is the whole story,
this is the mechanics. `.github/workflows/release.yml` runs `select`, which asks
`scripts/release-target.py` for the targets of the ref (`main`: staging and production; any
other ref is refused) and `scripts/release-select.py` for the (app, target) pairs to build, then
calls [`publish-component.yml`](../.github/workflows/publish-component.yml) once per pair (a v1
app is refused: `publish-bundle.yml` is unreachable from here). A dispatch is for a re-release:

```bash
gh workflow run release.yml -f app=kv-store          # one app, both targets
gh workflow run release.yml                          # every component app, both targets
gh workflow run release.yml -f app=kv-store -f version=1.0.0
```

`publish-component.yml` runs four jobs per (app, target):

1. **check**: resolves the package and, from the target's registry, the next version. The
   registry owns the version (the highest published `X.Y.Z` plus a patch,
   `scripts/registry-release.sh next-version`), and the two registries number independently.
2. **build** (environment `apps-signing`, the only job that reads `MERO_SIGN_KEY`): applies the
   target's pins (`scripts/apply-pins.py "$TARGET"`: production is the committed tree, staging
   swaps `pins/staging/` in). The frontend is built for the page the cluster serves from the
   bundle: `VITE_CALIMERO_TARGET=cloud`, the target's cluster (`CALIMERO_CLUSTER`, default
   `eu-shared-1`, or `CALIMERO_STAGING_CLUSTER`) and release floor (`CALIMERO_MIN_RELEASE` or
   `CALIMERO_STAGING_MIN_RELEASE`, required, no default). No Vercel deploy is involved. The key
   is written to a 0600 file only after the wasm and the frontend are built (meroctl refuses a
   key others can read), `meroctl app pack --key` signs, the file is removed,
   and `meroctl app inspect` verifies the signature and prints `{bundleHash, manifest}`. The
   signed manifest's `signerId` must be the package's published one
   (`scripts/registry-release.sh check-signer`). `scripts/pin-state.py` fails the job if a build
   step moved a pin or a lockfile.
3. **e2e** (no secrets): downloads that `.mpk`, checks its hash and wasm
   (`scripts/check-bundle.sh`), and runs the app's scenarios on `merod local` at the target's
   core tag (`scripts/core-tag.py`) against that same wasm.
4. **publish** (environment `apps-publish`, only the target's registry key): re-checks the hash,
   skips when the bundle equals the registry's latest (`scripts/registry-unchanged.py`; an
   explicit `version` is never skipped), refuses a re-run of an older run that `main` has moved
   past (`scripts/release-stale-gate.sh`), then `scripts/publish-bundle.sh` uploads it to
   <https://apps.staging.cloud.calimero.network> or <https://apps.calimero.network>
   (production).

A push to `main` releases the apps it reaches, measured from the last successful push release
run, only when the repository variable `RELEASE_COMPONENTS_ON_PUSH` is `true`; otherwise the run
lists what it would have released and cancels itself, so that it never counts as a release.
The environments, secrets and variables are set up by an admin from
[`RELEASE-SETTINGS.md`](RELEASE-SETTINGS.md).

## Moving to a new core release

Core's `fleet-bump` makes these edits: `mode: cut` in `pins/staging/` on every core release,
`mode: promotion` in `main`'s committed pins (a copy of the staged set) once production runs the
version. The `pins` CI job refuses any other move of a committed pin; see
[`RELEASING.md`](../RELEASING.md). The edits are the same in either set:

1. `component-core-tag` and `component-min-runtime-version` in the root `Cargo.toml`.
2. The tag in each component app's `Cargo.toml` (`python3
   scripts/check-component-pins.py` lists every one left), then `cargo update`
   in each. `meroctl` is pinned on its own, in `scripts/install-meroctl.sh`
   (core's fleet bump moves it).
3. `"@calimero-network/mero-js"` in the `component` catalog of
   `pnpm-workspace.yaml`, to the release that speaks that node's API.
4. Rebuild each app's `res/abi.json`; CI's e2e job downloads the new `merod`.

## Migration guide: v1 SDK to the component SDK

The v1 SDK runs an app on every node and merges replicas with CRDTs. The
component runtime runs each app on its cluster's leader, which applies every
write in one replicated log, so state is **plain data structures**: there is
nothing to merge, and a later write simply replaces an earlier one.

### Collections

| v1 (`calimero-storage`) | component SDK (`calimero_sdk::prelude::*`) | notes |
|---|---|---|
| `UnorderedMap<K, V>` | `UnorderedMap<K, V>` | `get`, `contains`, `insert`/`remove` (return the old value), `len`, `clear`; with `K: FromKey`: `page`, `range`, `prefix`, `starts_with`, `first`, `last` |
| `UnorderedMap<K, LwwRegister<V>>` | `UnorderedMap<K, V>` | the register is gone: the log already orders writes |
| `SortedMap<K, V>` | `UnorderedMap<K, V>` | keys are order-preserving tuples, so every map reads in key order |
| `NestedMap` | `UnorderedMap<(K1, K2), V>` | tuple keys; `prefix` reads one outer key |
| `LwwRegister<T>` | `Cell<T>` | `get`, `set`, `clear` |
| `Counter` / `GCounter` / `PNCounter` | `Counter` | `get`, `add`, `increment` |
| `UnorderedSet<T>` / `SortedSet<T>` | `Set<T>` | `insert`/`remove` return a bool; paged reads like the map |
| `Vector<T>` | `Vector<T>` | `push` returns the position; `set` past the end is `OutOfBounds` |
| `UserStorage<T>` | `PerUser<T>` | the caller's own value; `get_for(account)` |
| `FrozenStorage<T>` | `Frozen<T>` | content-addressed; `insert` returns the hex hash |
| `FugueText` / `RGA` | `Text` | still a sequence CRDT (Fugue): editors send edits against a stale view |
| `RichText` | `RichText` | `RichDocument`, undo and mark schemas are not carried over |
| records with secondary lookups | `Table<Record>` + `#[derive(Record)]`, `#[table(key = …)]` | indexes, unique constraints (SQL NULL semantics), maintained counts |

- **Iteration is paged.** `entries()`/`iter()` become `page(FindOpts::default().limit(n))`
  (at most 1,000 rows per page, with a cursor). A method that returned "every
  entry" now returns at most a page: say so in its doc comment.
- **Lengths are stored counts**, never a scan; `len()` returns `u64`.
- Keys over 1 KiB are refused (`KeyTooLong`).

### How state is stored: collections, not `Vec`

The collections exist for storage, not for merging. Each one keeps its
entries under their own keys in the node's store, so a call reads and writes
only the entries it touches:

| collection | keys | one call costs |
|---|---|---|
| `Vector<T>` | one per element, `(name, "e", position)`, plus a stored length | `push`/`get`/`set`/`pop`: one element; `page`: at most 1,000 |
| `UnorderedMap<K, V>`, `Set<T>`, `PerUser<T>` | one per entry | the entries it reads or writes |
| `Table<R>` | one per row, plus one per index entry | the row and its index entries |
| `Text` / `RichText` | one per character (and mark) | edits and reads load every node: keep documents in their own instance |
| `Cell<T>`, a map value, a table row | **one value**: `T` is CBOR-encoded whole | the whole value, on every read and write |

So a `Vec` (or `HashMap`, or a nested struct) **inside** a stored value is
read and rewritten in full every time that value is. That is fine for a short,
**bounded** list, and wrong for anything that grows with use:

- **Fine**: a few tags on a record, the 3 rounds of a match, the last
  `RECENT_HITS` blows (capped and cleared), a value written once and never
  changed.
- **Not fine**: comments on an issue, messages in a channel, members of a
  team, an append-only history, anything a user can add to without limit. Put
  these in their own `Vector`, `Table` (with an index on the parent id) or
  `UnorderedMap<(parent, child), V>`, and page them.
- A `Table` record's fields are key parts, so a list can't be a field at all:
  keep a short list in a map beside the record (`UnorderedMap<Id, Notes>`), a
  long one in its own table.
- `Vec` in a **view's or call's result** (`IssueDetail { comments: Vec<_> }`)
  is not stored: it is built per request from a page. Say in the method's doc
  comment that it returns at most a page.
- State fields themselves can only be collections (`#[app::state]` accepts
  types implementing `StateField`), so a top-level `Vec` field does not compile.

When a stored value holds a list, write its bound in the field's doc comment
(`/// at most RECENT_HITS, cleared each round`) and enforce it in the method
that appends to it.

### Attributes and API

| v1 | component SDK |
|---|---|
| `#[app::state(emits = for<'a> Event<'a>)]` + borsh derives | `#[app::state(version = 1)]`, fields are collection handles only |
| `#[app::init] fn init() -> Self { Self { items: UnorderedMap::new() } }` | `#[app::init] fn init() -> app::Result<Self> { Ok(Self::load()) }` |
| a `&self` method is a view | a view says so: `#[app::view]`. A `&mut self` method is a call (logged) |
| method names as written (`get_result`) | ABI names are camelCase (`getResult`), arguments too |
| `&str` arguments | `String` (arguments are a JSON object, unknown keys refused) |
| `usize` / `u64` results | `u64`, which travels as a **decimal string** (`"3"`), as do `i64`; `Vec<u8>` as base64url |
| `#[app::event] enum Event<'a> { Inserted { key: &'a str } }` | `#[app::event] enum Event { Inserted { key: String } }`, **inside** the `#[app::logic]` module |
| `app::emit!(Event::…)` | `env::emit(Event::…, Audience::All)?` (or `Caller`, `Org`, `Team`, named accounts) |
| `#[derive(Error, Serialize)] #[serde(tag = "kind", content = "data")] enum Error<'a> { NotFound(&'a str) }` + `app::bail!(…)` | `#[app::error] enum Error { NotFound { key: String } }`, inside the logic module; `return Err(Error::NotFound { key }.into())`. On the wire: `422 APP_ERROR`, `{ code: "NotFound", fields: { key } }` |
| `app::log!(…)` | `env::log(&format!(…))` |
| `env::executor_id()` | `env::caller()` (an account, `System`, or an app); `env::org_role`, `env::in_team` |
| permission wrappers (`Ownable`, `AccessControl`, `SharedStorage`, `Authored`…) | explicit checks against `env::caller()` / `env::org_role()` in each method, stated in its doc comment |
| `#[app::private]`, blobs, xcall, event handlers, TEE methods, migrations | not in this version (see below) |
| new: | `#[app::confirm]` (passkey step-up, 412), `#[app::public]` (anonymous callers on a public app), `#[app::every("5m")]` timers, `allow(system)` / `allow(app = …)` |

### Tests

| v1 | component SDK |
|---|---|
| `calimero_sdk::testing::TestHost` (native mock host) | `calimero_sdk::testing::TestApp`: the built component on core's real wasmtime engine, in an org (`Org::new().members([..]).guests([..])`), as named accounts, with the node's own access checks |
| `converge_app` / 3-replica convergence tests | gone: one leader orders every write, there is nothing to converge |
| merobox `workflows/*.yml` (Docker, two or three merod containers) | `scenarios/*.json`: neutral steps run by `cargo test` in the harness **and** by `pnpm merod-local e2e` on `merod local` |
| "forged write" checks (a node writing under another's key) | method checks: the same call as an account the method refuses (`expect: { error: "Forbidden" }`), or as an outsider (`refused: "NOT_FOUND"`) / anonymous (`refused: "UNAUTHENTICATED"`) |

### Frontend

| v1 | component |
|---|---|
| `MeroJs`, mero-react `MeroProvider` / `ConnectButton`, JSON-RPC `execute` | mero-js 28 `CalimeroClient` (`"catalog:component"`) through `@calimero-apps/connect` |
| a node URL + auth frontend login | passkeys: `client.signUp(browserPasskey(), name)` / `signIn(browserPasskey())` |
| application id + context | a **package** + an **app instance** (`createApp`, `listApps({ package })`) |
| namespace / group, namespace invitations | an **org** (`createOrg`, `invite`, `redeemInvite`), instances created `{ org }` |
| abi-codegen client from `res/abi.json` | `meroctl app codegen --lang ts` from `res/abi.json` into `src/generated/` (camelCase names, typed arguments, results, errors and events): [The app's typed client](#the-apps-typed-client) |
| SSE subscriptions | `client.events(app, from, signal)`, an async generator of `{ id, kind, data }` |

## Porting an app: the checklist

From moving `apps/kv-store`; its PR is the worked example to copy from. One PR
per app, branched off `main` once this groundwork has merged.

**Logic**

1. Read the app's `logic/src/lib.rs`; list every method, argument, result,
   event and error, and every collection and SDK feature it uses. Check each
   against the [migration tables](#migration-guide-v1-sdk-to-the-component-sdk)
   and [what the SDK does not have yet](#what-the-component-sdk-does-not-have-yet).
   If something is missing, stop and raise it: do not fake it.
2. Replace `logic/Cargo.toml` with the component shape above: `cdylib` only (the
   tests run the built component, so no `rlib`), `calimero-sdk` (+ the
   `testing` feature and `calimero-app-build` as host-only dev-dependencies) at
   `component-core-tag`, an empty `[workspace]`, and the same
   `[package.metadata.calimero]` with `min-runtime-version =
   component-min-runtime-version`. Keep `frontend-dir`: the production frontend
   is the bundled one.
3. Add `apps/<app>/logic` to `[workspace].exclude` in the root `Cargo.toml`;
   run `cargo metadata --format-version 1 > /dev/null` at the root (it drops the
   app from the root `Cargo.lock`) and `cargo generate-lockfile` in the crate.
4. Port `src/lib.rs` with the tables: the same method names (camelCase on the
   wire), arguments and events. Mark every read `#[app::view]`; return `u64`
   for counts. No unbounded `Vec` (or map) inside a `Cell`, map value or table
   row: anything that grows goes in its own `Vector`, `Table` or map (see
   [How state is stored](#how-state-is-stored-collections-not-vec)); a list
   that stays inside a value states and enforces its bound. Write down **every** change a client sees in the app's README
   (kv-store's "What changed in the port" table is the format).
5. Copy `tests/common/mod.rs` and `tests/scenarios.rs` from `apps/kv-store` as
   they are. Port the old `TestHost` tests into `tests/harness.rs` method for
   method; turn convergence tests into what they mean under one log (every
   member's write survives; one key holds the later write); add access tests
   (anonymous `Refused 401`, an outsider `Refused 404`, a guest, a member a
   method refuses) and `BadArgs` / `UnknownMethod` / `NotAView` checks.
6. Port each merobox workflow to `scenarios/<name>.json` (+ `.org.json`): each
   merobox node becomes an account (`owner`, `bob`, …); installs, `create_mesh`,
   joins and `wait_for_sync` disappear; assertions become `expect` and
   `events`. Add an `access.json` with what merobox could not express. Keep
   every step to `call`/`view`/`removeMember`, so the e2e runs it too (a `tick`,
   `advance` or `@system` step makes the cluster runner skip the file).
7. `rustup target add wasm32-wasip2` for the toolchain `cargo` uses (the tests
   build the crate for it), then `cargo fmt`, `cargo clippy --all-targets -D
   warnings`, `cargo clippy --target wasm32-wasip2 -D warnings`, `cargo test`,
   and `scripts/component-build.sh` to write `res/abi.json`; commit it. Delete
   `res/state-schema.json` (v1 only).

**Frontend**

8. `package.json`: drop mero-react, mero-platform(-react), abi-codegen,
   node-served, e2e-node, Playwright, the invitation codecs; add
   `"@calimero-network/mero-js": "catalog:component"` and
   `"@calimero-apps/connect": "workspace:*"` and
   `"@calimero-apps/passkey": "workspace:*"`; scripts `dev`, `build`,
   `typecheck`, `test`, `lint` (an `eslint.config.js` like kv-store's), and
   `codegen` running `meroctl app codegen` (not abi-codegen). Keep
   `vercel.json` if the app has a Vercel project (`docs/VERCEL.md`).
9. Replace the provider, node login and context picker with kv-store's
    `session.ts` (a few lines over `@calimero-apps/passkey`'s
    `usePasskeySession`: target → client → passkey sign-in/up, `SessionStore`),
    its `<PasskeySignIn>` sign-in screen, and its
    store picker (`listApps` by bundle in dev, by package in production;
    `createApp(name, appSource(…), { org })`). v1 contexts are app instances, v1
    namespaces are orgs, v1 invitations are org invites (`client.invite(org,
    role, passkey)` is a passkey step-up; the link carries the token and is
    redeemed after sign-in).
10. Call methods through the generated client (`src/generated/client.ts`,
    committed; [The app's typed client](#the-apps-typed-client)), with kv-store's
    `client.test.ts` checking it against the committed `res/abi.json`. Test the
    screens with a mocked client (`App.test.tsx`).
11. `.env.example` lists the `VITE_CALIMERO_*` variables; the production build
    needs `VITE_CALIMERO_MIN_RELEASE` where the bundle's frontend is built
    (publish-bundle passes the repository variable `CALIMERO_MIN_RELEASE`, or
    else the lowest mero-tee release the cluster's nodes run at publish time,
    and `CALIMERO_CLUSTER` when set, into it).

**Remove and verify**

12. Delete `logic/workflows/`, `tests/converge.rs` and other CRDT-merge tests,
    `res/state-schema.json`, `src/generated/`, the Playwright e2e that drove
    merobox or merod 0.x, the v1 invitation / deep-link / desktop-SSO code and
    helper scripts, and every reference to them (README tables).
    `grep -rn merobox apps/<app>` comes back empty.
13. Run the repo's guards (`python3 scripts/check-component-pins.py`, the v1
    `metadata` job's scripts: the desktop-SSO check skips an app with no
    `MeroProvider`),
    `pnpm -F <app> lint typecheck test build`, and `pnpm -r typecheck test`
    when the lockfile moved.
14. `meroctl local dev apps/<app>` (or `pnpm dev:local <app>`): sign up in the browser, exercise every method and
    an invitation between two browser profiles. `pnpm merod-local e2e <app>`:
    every scenario passes on the cluster.
15. Update the app's README (run, test, what changed and why, production) and
    its row in the root README.

## What the component SDK does not have yet

Since `1.0.0-rc.8` the component SDK has what most v1 apps reached for beyond
collections: **blobs** (`BlobRef` in state, `info`, download grants; core#4815),
**full-text search** (`#[table(search = [..])]`, `Table::search` from views;
core#4816), **cross-app calls** (`env::xcall` through the outbox, and
synchronous `env::xcall_call` / `env::xcall_view`, within one organization;
core#4816, core#4820), **actions** (`#[app::action]`, leader-run, with
`ctx.view`/`ctx.call`/`ctx.fetch`; core#4818) and **outbound HTTP** from
actions and from calls (`env::fetch`, recorded in the log, through the
manifest's `outbound` prefixes and the owner's approval; core#4818, core#4822).
See core's `crates/sdk/AGENTS.md` at the tag for each API.

Still missing at `1.0.0-rc.8`; an app that needs one stays on the v1 SDK, or
ports without it and says so in its PR:

- **Event handlers** (`#[app::on_*]`, reacting to another app's events).
- **TEE-decided methods** (`#[app::tee]`) and **private (node-local) storage**
  (`#[app::private]`).
- **Migrations** (`#[app::migrate]`, `upgrade_to` in the harness).
- **CRDT types beyond `Text`/`RichText`**: `RichDocument`, undo, deltas, RGA,
  custom `Mergeable` rules (a plain record is usually what they become).
- **Release attestation from a served page.** mero-js verifies a node's
  release against `cloud.calimero.network` (the signed `published-mrtds.json`
  and Intel collateral mirrors), but a bundle-served page's CSP `connect-src`
  lists only the cluster's API origins, so those fetches are refused there.
  Until core adds the mirror to that CSP (or the node proxies it), a production
  frontend needs `policy.fetchCollateral`/`verifyQuote` supplied some other way.
  `merod local` is unaffected (mock quotes, no fetch).
- **Typed app types in an older ABI.** The generated client types a record or
  enum only from an ABI built at `1.0.0-rc.18` or later (core#4997) whose type
  derives `Record` or `AbiType`; anything else is `unknown`.
