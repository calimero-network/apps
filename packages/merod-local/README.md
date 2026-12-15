# @calimero-apps/merod-local

Local development and e2e for component apps on core's `merod local` (three
nodes on `127.0.0.1:2501-2503` in one process, mock attestation). Replaces
merobox for component apps. Node >= 22.18 runs it as TypeScript, no build step.

```bash
pnpm dev:local <app>              # merod local + build + deploy + the app's Vite dev server on :5173
pnpm merod-local up [--fresh]     # the cluster alone, in this terminal
pnpm merod-local deploy <app>     # build, upload, write apps/<app>/app/.env.development.local
pnpm merod-local e2e <app>        # the app's scenarios/*.json on the cluster
```

`MEROD_BIN` names the merod binary (default `merod` on the PATH); `--wasm FILE`
skips the build. State and the cluster log live in `.merod-local/`.

`e2e` runs the same neutral scenario files `cargo test` runs in core's harness
(`crates/sdk/src/testing/scenario.rs`), on the cluster: per file a fresh
org (`owner`, and the admins, members and guests its `.org.json` lists, each
invited and redeemed; `outsiders` sign up without joining), a fresh app from
the uploaded bundle in that org, every account on a different node, an event
stream per account. `ok`, `error` (+ `fields`), `trap`, `confirmRequired` and
`refused` expectations, `$saved` and `@account` substitution, `confirmed: true`
(the step's passkey answers the 412) and `removeMember` are supported; a file
that ticks a timer, advances the clock, calls as `@system` or needs teams is
skipped with the reason (the harness covers it).

### On the staging cluster

```bash
CALIMERO_MIN_RELEASE=<mero-tee> CALIMERO_E2E_IDENTITY=<json> \
  pnpm merod-local e2e <app> --cluster staging --package <pkg> --version <v> --wasm <staged wasm>
pnpm merod-local identity --cluster staging --name <name>   # once: the stored identity (prints it)
```

The release pipeline's `e2e-staging` job (`publish-component.yml`): the same
scenarios on `eu-shared-staging-1` (nodes from the staging directory, the
`debug` TEE image trusted at `CALIMERO_MIN_RELEASE`). Its deployments are
`granted`, so each scenario's `owner` is the stored identity
(`CALIMERO_E2E_IDENTITY`, the `STAGING_E2E_IDENTITY` secret: a staging
account with a deployer grant, as a software passkey whose counter stays 0).
The owner installs `<pkg>@<v>` for the scenario's org from the cluster's
registry (staging's), the install must run `--wasm`'s sha256, and the app is
created from that release. Other accounts sign up fresh; the passkeys claim
`https://staging.cloud.calimero.network` (`CALIMERO_E2E_ORIGIN`) under the
relying party `calimero.network`. Each scenario's app and org are deleted
afterwards (best effort). See [`src/staging.ts`](src/staging.ts).

See [docs/COMPONENT-APPS.md](../../docs/COMPONENT-APPS.md).
