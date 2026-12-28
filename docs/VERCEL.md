# Deploying the apps on Vercel

One Vercel project per app, all seventeen configured identically. Everything a
project needs is committed — there is **nothing to set in the dashboard beyond
the Root Directory**, and in particular **no environment variables** (mero-forms'
optional captcha is the one exception, below).

## The convention

| setting | value |
|---|---|
| Root Directory | `apps/<app>/app` |
| Framework preset | Vite (declared in `vercel.json`) |
| Build command | *(leave empty — zero-config)* |
| Output directory | `dist` (declared in `vercel.json`) |
| Install command | *(leave empty — zero-config)* |
| Environment variables | **none** |

`vercel.json` lives at `apps/<app>/app/vercel.json` and carries `framework`,
`outputDirectory`, the SPA rewrite and the cache headers, so the only thing the
dashboard has to know is the Root Directory. `scripts/check-vercel-output.sh`
(run by CI) asserts each declared `outputDirectory` is the directory the build
actually writes, and that the SPA rewrite is present.

**Hyperfeed's site** (`hyperfeed.me`) is the one project that is not an app: Root Directory
`apps/hyperfeed/landing`, everything else as above. It is the landing page, a
page for each app (`/apps/<name>`), the docs and the demo; the Hyperfeed app itself is served by Calimero Cloud. Set
`VITE_HYPERFEED_APP_URL` only to send "Open your feed" somewhere other than
production's address.

## Only `main` deploys, and only the apps it touches

Every project is linked to this one repository, so Vercel's Git integration
starts a build of **every** app on **every** push, to `main` and to each PR
branch. Two settings in each `vercel.json` cut that down.

**No previews.** Git deployments are off for every branch but `main`:

```json
"git": { "deploymentEnabled": { "**": false, "main": true } }
```

A branch matching several rules deploys if any of them is `true`, so `main`
deploys and nothing else does. Vercel does not even start a deployment for a PR
push, so there is no clone and no ignore step to pay for. A PR is checked by
CI (`ci.yml` builds and tests every app it reaches), not by a preview. To look
at a branch on Vercel, deploy it by hand from `apps/<app>/app` with
`vercel deploy -b VERCEL_FORCE_BUILD=1`, which the ignore step always builds.

**Only the apps a push reaches.** Each `vercel.json` also sets

```json
"ignoreCommand": "python3 ../../../scripts/vercel-ignore-build.py"
```

which diffs the push against the project's last successful deploy
(`VERCEL_GIT_PREVIOUS_SHA`) and skips the build unless the app's `app/`
directory, a workspace package it imports, its resolution in `pnpm-lock.yaml`
or the catalog, the root `package.json` (anything but scripts that no install runs),
`tsconfig.base.json`, `.npmrc`, `.pnpmfile.*` or `patches/` changed. It uses the same rules as CI's frontend scope
(`scripts/ci-scope.py`, `scripts/lockfile-fanout.py`), except that
`packages/test-setup`, the vitest setup only tests load,
reaches no app.
Editing the ignore and scope scripts themselves rebuilds nothing: after fixing a
wrongly skipped app, redeploy it from the dashboard. A skipped deploy shows as *Canceled* in the
dashboard, and the previous deploy keeps serving. Anything the script cannot
prove (no previous deploy, an unfetchable commit, an error) builds. It also
skips any ref other than `main`, in case a branch reaches it anyway.

Moving any catalog pin still rebuilds every app: mero-js, mero-react and vite
change every bundle, and a test-only pin (vitest, playwright) rewrites the
shared lockfile maps the same way, which the script cannot tell apart safely.
So does any dependency bump that drops a version from the lockfile's shared
`packages:`/`snapshots:` maps, even one only a single app used. That is the bulk
of what is left of the bill, one build per app per bump merged, so batching
dependency bumps into fewer merges is the next lever.

`check-vercel-output.sh` fails an app whose `vercel.json` lacks either setting.
The dashboard's own *Ignored Build Step* setting must stay at its default
(*Automatic*) so `vercel.json` wins.

Two dashboard settings are not expressible in the repo and must be checked by hand:

- **Include files outside the Root Directory** must be ON. This is a pnpm
  workspace: the lockfile, `pnpm-workspace.yaml` and the `catalog:` versions all
  live at the repo root, and an install scoped to `apps/<app>/app` alone cannot
  resolve `catalog:`.
- **Node version** ≥ 20 (`engines` in the root `package.json`); pnpm comes from
  the root `packageManager` field (`pnpm@9.6.0`), which Vercel honours.
  `catalog:` needs pnpm ≥ 9.5, so an older pnpm fails at install.

## Why no environment variables

Every `VITE_*` read in deployed code sits behind a committed default. In
particular `VITE_APPLICATION_ID` is needed nowhere: every consumer reads
`authApplicationId || ENV_APPLICATION_ID`, so the id mero-react resolves during
login always wins — and it must, because an ApplicationId is assigned *per
install*, so a value baked at build time is wrong on every node but the one it
was copied from.

What does matter is the pair that resolves it. mero-js only forwards them when
both are truthy:

```js
if (opts.packageName) {
  params.set("package-name", opts.packageName);
  if (opts.registryUrl) params.set("registry-url", opts.registryUrl);
}
```

so every app commits both a package default and the literal registry URL. See
PR #35.

⚠️ **mero-forms has three optional server variables.** Its `api/captcha.ts`
is a Vercel function: the captcha check for public links (see
`apps/mero-forms/README.md`, "Public links"). Without the variables the app
works and links work; only "Require a captcha" is unavailable.

| variable | what it is |
|---|---|
| `TURNSTILE_SITE_KEY` | the Cloudflare Turnstile widget's site key (public) |
| `TURNSTILE_SECRET_KEY` | the widget's secret key, for Cloudflare's `siteverify` |
| `CAPTCHA_SIGNING_SEED` | 32 random bytes in hex (`openssl rand -hex 32`): the ed25519 key the function signs passes with. Changing it means re-ticking "Require a captcha" on each form |

Mark the last two **Sensitive**. They are read by the function only, never
built into the page. `vercel.json` keeps `/api/` out of the SPA rewrite for
this reason.

⚠️ **mero-sign is the exception.** It does not use mero-react at all, and its
`VITE_APPLICATION_ID` / `VITE_APPLICATION_PATH` / `VITE_CONTEXT_ID` default to
stale ids pointing at a `.wasm` on S3. No environment variable will make it
work; it needs the frontend SDK port.

## ⚠️ The frontend URL is the OAuth redirect URI

Each app's `links.frontend` in its registry bundle is what authorizes the login
callback, and it is matched by **exact origin**. If a project is re-linked and
lands on a different domain (a `-git-` preview URL, a renamed project, a custom
domain), login breaks with the app looking fine. Repo metadata
(`[package.metadata.calimero.links] frontend` in `logic/Cargo.toml`) and the
published registry value currently agree for every app that has a project —
keep them that way, and republish the bundle if a domain changes.

## Per-app settings

| app | Vercel project | Root Directory | Output | Frontend URL (= redirect URI) |
|---|---|---|---|---|
| `battleships` | `battleships` | `apps/battleships/app` | `dist` | https://battleships.vercel.app |
| `hyperfeed` (the site) | `hyperfeed` | `apps/hyperfeed/landing` | `dist` | https://hyperfeed.me (www redirects here) |
| `kv-store` | `mero-kv-store` | `apps/kv-store/app` | `dist` | https://mero-kv-store.vercel.app |
| `mero-blocks` | `mero-blocks` | `apps/mero-blocks/app` | `dist` | https://mero-blocks.vercel.app/ |
| `mero-calendar` | `mero-calendar` | `apps/mero-calendar/app` | `dist` | https://mero-calendar.vercel.app |
| `mero-chat` | `mero-chat-pwa` | `apps/mero-chat/app` | `dist` | https://chat.hyperfeed.me |
| `mero-chess` | `mero-chess` | `apps/mero-chess/app` | `dist` | https://mero-chess.vercel.app ⚠️ not created yet |
| `mero-kombat` | `mero-kombat` | `apps/mero-kombat/app` | `dist` | https://mero-kombat.vercel.app ⚠️ not created yet |
| `mero-models` | `mero-models` | `apps/mero-models/app` | `dist` | https://mero-models.vercel.app ⚠️ not created yet |
| `mero-docs` | `mero-docs` | `apps/mero-docs/app` | `dist` | https://mero-docs.vercel.app |
| `mero-forms` | `mero-forms` (to create) | `apps/mero-forms/app` | `dist` | https://mero-forms.vercel.app |
| `mero-forum` | `mero-forum` | `apps/mero-forum/app` | `dist` | https://mero-forum.vercel.app |
| `mero-crm` | `mero-crm` (to create) | `apps/mero-crm/app` | `dist` | https://mero-crm.vercel.app |
| `mero-issue-tracker` | `mero-issue-tracker-app` | `apps/mero-issue-tracker/app` | `dist` | https://mero-issue-tracker-app.vercel.app |
| `mero-sign` | `mero-sign` | `apps/mero-sign/app` | `dist` | https://mero-sign.vercel.app |
| `mero-standup` | `mero-standup` | `apps/mero-standup/app` | `dist` | https://mero-standup.vercel.app ⚠️ not created yet |
| `mero-stream` | `mero-stream-neon` | `apps/mero-stream/app` | `dist` | https://mero-stream-neon.vercel.app |
| `mero-design` | `mero-design` | `apps/mero-design/app` | `dist` | https://mero-design.vercel.app/ |
| `mero-pass` | `mero-pass` | `apps/mero-pass/app` | `dist` | https://mero-pass.vercel.app |
| `mero-pixart` | `mero-pixart` | `apps/mero-pixart/app` | `dist` | https://mero-pixart.vercel.app/ |
| `merraria` | `merraria` | `apps/merraria/app` | `dist` | https://merraria.vercel.app/ |
| `mero-sheets` | `mero-sheets` | `apps/mero-sheets/app` | `dist` | https://mero-sheets.vercel.app |
| `scaffolding-e2e` | `scaffolding-e2e-application` | `apps/scaffolding-e2e/app` | `dist` | https://scaffolding-e2e-application.vercel.app/ |

The project names above are inferred from each published `links.frontend` host,
so they are what the URLs imply rather than what the dashboard says — confirm on
re-linking. Five do **not** match the directory:
`kv-store` → `mero-kv-store`, `mero-chat` → `mero-chat-pwa`,
`mero-issue-tracker` → `mero-issue-tracker-app`,
`mero-stream` → `mero-stream-neon`, `scaffolding-e2e` → `scaffolding-e2e-application`.

`mero-chat` keeps the project the standalone `mero-chat-pwa` repo deployed:
its origin is the published `links.frontend` and the login callback's
registered origin, so the project is relinked (Git repo `apps`, Root Directory
`apps/mero-chat/app`) rather than recreated.

### ⚠️ Four Root Directory settings changed

`merodesign`, `meropass`, `meropixart` and `p2p-sheets` were renamed to
`mero-design`, `mero-pass`, `mero-pixart` and `mero-sheets`. A Vercel project's
Root Directory is a dashboard setting the repo cannot carry, so **each of those
four projects deploys nothing until its Root Directory is updated** to the new
`apps/<app>/app` path.

`mero-pass` and `mero-sheets` need creating rather than editing: their old
origins (`meropass.vercel.app`, `p2p-sheets.vercel.app`) already returned
`DEPLOYMENT_NOT_FOUND`, so no project existed to rename. mero-forum is in the
same position.

`mero-drive` was later renamed to `mero-docs`, and its Vercel project with it:
the project is `mero-docs` (Root Directory `apps/mero-docs/app`), and
`mero-drive.vercel.app` redirects to `mero-docs.vercel.app` so old links keep working.

### ⚠️ mero-chess has no project yet

It is the first app written in this repo rather than migrated into it, so
nothing was ever linked for it. The repo side is complete and CI-checked —
`apps/mero-chess/app/vercel.json` carries the framework, the `dist` output, the
SPA rewrite and the cache headers, and the app commits both `packageName` and
`registryUrl` defaults, so there is nothing to set beyond the two dashboard
fields every app needs:

1. **New Project** → import `calimero-network/apps`.
2. **Project Name** `mero-chess` — the name decides the domain, and the domain
   is the redirect URI (see below), so anything else silently breaks hosted
   login.
3. **Root Directory** `apps/mero-chess/app`, with **Include files outside the
   Root Directory** ON. Leave the build, install and output settings empty:
   `vercel.json` carries them.
4. Node ≥ 20 (the root `package.json` `engines`), pnpm from the root
   `packageManager` field.

**Create it before the bundle is published, not after.** `release.yml` publishes
on a push to `main` touching `apps/*/logic/**`, and the published bundle carries
`frontend = "https://mero-chess.vercel.app"` as the origin that authorizes the
login callback. Publishing first would authorize a `vercel.app` subdomain nobody
has claimed — and those are first-come.

## Package ids

The registry package id is what the frontend sends at login. Since the `mero-`
rename, **every app's package id is `com.calimero.<directory>`** — with two
exceptions, noted below:

| app | package |
|---|---|
| `battleships` | `com.calimero.battleships` |
| `kv-store` | `com.calimero.kv-store` |
| `mero-blocks` | `com.calimero.mero-blocks` |
| `mero-calendar` | `com.calimero.mero-calendar` |
| `mero-chat` | `com.calimero.chat` ⚠️ |
| `mero-chess` | `com.calimero.mero-chess` |
| `mero-kombat` | `com.calimero.mero-kombat` |
| `mero-models` | `com.calimero.mero-models` |
| `mero-docs` | `com.calimero.mero-drive-docs` ⚠️ |
| `mero-forum` | `com.calimero.mero-forum` |
| `mero-crm` | `com.calimero.mero-crm` |
| `mero-issue-tracker` | `com.calimero.mero-issue-tracker` |
| `mero-sign` | `com.calimero.mero-sign` |
| `mero-standup` | `com.calimero.mero-standup` |
| `mero-stream` | `com.calimero.mero-stream` |
| `mero-design` | `com.calimero.mero-design` |
| `mero-pass` | `com.calimero.mero-pass` |
| `mero-pixart` | `com.calimero.mero-pixart` |
| `merraria` | `com.calimero.merraria` |
| `mero-sheets` | `com.calimero.mero-sheets` |
| `scaffolding-e2e` | `com.calimero.scaffolding-e2e` |

The first is **`mero-docs`, which publishes as
`com.calimero.mero-drive-docs`**, the id it had as `mero-drive`.
It was left alone in both renames: a new id is a new registry package, so
changing it would orphan existing installs and break every shared invite link.

The second is **`mero-chat`, which publishes as `com.calimero.chat`** — the id
it already held in the registry before it moved here. An ApplicationId is
hash(package, signer), so renaming the package would strand every installed copy
and every invite link; the directory (and crate) follow the fleet's naming, the
id does not.

⚠️ **The seven package ids renamed in this pass are NEW packages, not renamed
ones.** The node derives an ApplicationId from `(package, signer)` and the id is
also the deep-link slug, so the previous ids
(`com.calimero.meroblocks`, `merocalendar`, `meromeet`, `merostream`,
`merodesign`, `meropass`, `meropixart`) keep serving their old bundles, every
invite link ever shared under them stops resolving, and the version counter for
each new id restarts at 0.0.1.

A wrong package id is not a visible error: the login request names a package the
registry does not have, no applicationId comes back, and the app sits there
looking unauthenticated. `scripts/check-app-metadata.sh` holds the
directory/crate/package invariant for the repo side.
