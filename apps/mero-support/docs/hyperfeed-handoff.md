# Handoff: integrate Mero Support into Hyperfeed

Goal: Mero Support (`com.calimero.mero-support`, `apps/mero-support/` in `calimero-network/apps`) becomes one of the Hyperfeed apps: one sign-in through Hyperfeed, in the launcher and Controls, and its events in the feed.

## Where things stand (28 Dec 2026)

Everything is merged and nothing is open.

**Mero Support in the apps repository (`main`)**
- [#1221](https://github.com/calimero-network/apps/pull/1221), [#1222](https://github.com/calimero-network/apps/pull/1222), [#1224](https://github.com/calimero-network/apps/pull/1224), [#1225](https://github.com/calimero-network/apps/pull/1225): the desk (contract, console in the productivity apps' design, onboarding that creates the desk).
- [#1227](https://github.com/calimero-network/apps/pull/1227): the live widget (visitor events, presence and file uploads; polls below cluster version 1.0.3).
- [#1231](https://github.com/calimero-network/apps/pull/1231): the widget's frame from the desk's signed package for the websites the desk lists (below cluster version 1.0.13, a host of its own).
- [#1228](https://github.com/calimero-network/apps/pull/1228) merged into #1227's branch by mistake; #1231 carries the same change to `main`.

**Core**
- Release [`1.0.0-rc.48`](https://github.com/calimero-network/core/releases/tag/1.0.0-rc.48) is cut (a pre-release), and rc.47 clusters roll onto it in place.
- Embed: [#6288](https://github.com/calimero-network/core/pull/6288), [#6299](https://github.com/calimero-network/core/pull/6299), [#6300](https://github.com/calimero-network/core/pull/6300).
- Visitors: [#6240](https://github.com/calimero-network/core/pull/6240), [#6241](https://github.com/calimero-network/core/pull/6241), [#6247](https://github.com/calimero-network/core/pull/6247), [#6259](https://github.com/calimero-network/core/pull/6259).
- Release prep: [#6308](https://github.com/calimero-network/core/pull/6308), [#6309](https://github.com/calimero-network/core/pull/6309), [#6318](https://github.com/calimero-network/core/pull/6318).

**Design docs**
- Visitors: https://claude.ai/artifact/HKmDw8HiZ9bEsX6ZEqPhFD
- Embed: https://claude.ai/artifact/M6rFdUG91FCr6fUG1UgMtU
- Compute: https://claude.ai/artifact/RSNzhhG1x7JXqmCmJK5p3v

## What to know about Mero Support

- **Pins:** it is the one app under `component-core-ahead` (root `Cargo.toml`). `logic/` and `devserver/` pin core `1.0.0-rc.48`, with `min-runtime-version` rc.48, because rc.47 refuses its `calimero:app` 1.1.1 imports. It moves back to `component-core-tag` when that tag reaches rc.48.
- **Frontend:** it stays on `catalog:component` (mero-js rc.47). rc.48's `CalimeroClient` type does not fit the shared `@calimero-apps/*` packages, which type against rc.47.
- **Who uses it:** agents are members of the desk's organization. Customers are public-link visitors on a website, and never Hyperfeed users.
- **The app:** `app/` has `/` (the landing page), `/app` (the agent console) and `widget/` (the messenger inside the website widget's iframe). Sign-in is `src/session.ts`, using `@calimero-apps/passkey` and `@calimero-apps/connect`.
- **Tests:** `apps/mero-support/scripts/test-all.sh` (devserver, contract, e2e, Chromium), and `cd logic && cargo test`. CI runs the E2E on `merod local` for both pin sets.
- **Docs:** `apps/mero-support/README.md` and `docs/cluster.md` (running it on real nodes).

## What integration needs (not started)

Hyperfeed does not know Mero Support yet:
- `apps/hyperfeed/app/src/apps.ts`: `KNOWN` has no `support` look, and `CORE_PACKAGES` has no `com.calimero.mero-support`. Line 70 maps a `support` key but no look.
- `apps/hyperfeed/app/src/connected.ts`: the apps Hyperfeed signs in for. mero-support is not listed.

Suggested steps:
1. **Sign-in.** Add mero-support to `connected.ts` and `CORE_PACKAGES`, and give it a `KNOWN` entry and an icon in `public/app-icons`. Make the console's signed-out path use `HyperfeedDoor` (`packages/passkey`), as Chat, CRM and the others do, instead of its own sign-in. The landing page at `/` and the widget must keep working without Hyperfeed.
2. **Feed.** Send Hyperfeed the agent-facing events: a new conversation, a customer's reply, a conversation assigned to you, a ticket due. Use whatever Hyperfeed's collector expects (see `collector.test.ts` and `useAttention.ts`).
3. **Agent controls.** Hyperfeed's per-app policy for its agent: which desk methods an agent may call (reply, note, assign, close) and which need approval. Notes never reach customers, and customer methods are `#[app::public]`.
4. **Branding.** #1226 renamed the fleet to Hyperfeed (for example "Hyperfeed Issues"). Decide whether this app becomes "Hyperfeed Support", and update `logic/Cargo.toml` metadata and the `App metadata` and live-frontend checks to match.
5. **Pins.** Decide whether Hyperfeed (on `component-core-tag`, rc.47) and Mero Support (rc.48) may run side by side on one cluster. Simplest is to move `component-core-tag` to rc.48 for everyone, then drop mero-support's `component-core-ahead` entry.

## Open items left by the earlier work

- **Releases:**
  - Promote rc.48.
  - Raise the cluster version: visitor features need 1.0.3, and framing needs 1.0.13.
  - Two rc.48 publish jobs (mero-kotlin to Maven Central, mero-py to PyPI) were waiting in the [release run](https://github.com/calimero-network/core/actions/runs/52286949301).
- **Production `VITE_SUPPORT_WIDGET_ORIGIN`:** the widget's own host, used below 1.0.13. Not set yet.
- **The embed design doc's defaults:** still to be confirmed.
- **Cursor Bugbot is paused on the apps repository** (spend limit reached).
