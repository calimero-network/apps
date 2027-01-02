# Hyperfeed Chat — native mobile apps

Native iOS and Android clients for Hyperfeed Chat, next to the web frontend (`../app`) and the
contract (`../logic`, package `com.calimero.chat`).

| | Folder | Stack | SDK (pinned) |
| --- | --- | --- | --- |
| iOS | [`ios/`](ios/README.md) | SwiftUI, iOS 16+ | [mero-swift](https://github.com/calimero-network/core/tree/master/sdks/clients/mero-swift) `MeroKit` + `MeroKitUI` at a commit, by SPM revision in `ios/project.yml` |
| Android | [`android/`](android/README.md) | Jetpack Compose + Material3, minSdk 26 | [mero-kotlin](https://github.com/calimero-network/core/tree/master/sdks/clients/mero-kotlin) `mero-core` + `mero-compose` from core's release (Maven Central), `meroSdk` in `android/gradle/libs.versions.toml` |

Both pins are core releases: the Swift SDK installs from calimero-network/core's tag, the Kotlin SDK from Maven Central. Each core release opens a pull request that moves them.
To bump: iOS, the `exactVersion` / `exact:` values; Android, `meroSdk` in `gradle/libs.versions.toml`.

## On Calimero 1.0

Both apps sign in to a Calimero 1.0 cluster with a passkey and talk to it over the SDKs' sealed
channel. They call the component contract the web port (#730) ships in `../logic/res/abi.json`.

- **Sign in:** **Calimero Cloud** opens Hyperfeed Chat's sign-in page in the system sheet (the web
  app's own sign-in), where the person signs in or creates an account with their passkey. **Development node** takes a
  `merod local` URL and trusts its mock attestation, with a software passkey kept per node.
- **Contract:** Android calls it through `ChatClient`, generated from the ABI by
  `scripts/mobile-codegen.sh`. iOS keeps `ComponentChatContract`, the one place that maps v1's
  method names and shapes to the ABI's (camelCase names and fields, `u64`s as decimal strings, as
  the web's `src/api/meroChat.ts` does), until it moves to the generated
  Swift client. Errors are `422 APP_ERROR` (`Invalid`, `Forbidden`,
  `NotFound`, `Banned`), shown with the contract's own message.
- **Workspaces** are orgs. **Channels** are app instances of chat: open ones in the org itself (as
  the web makes them), private ones in a team that admits by invitation. Accounts are the node's
  account ids (v1 used base58 `UserId`s).
- **Invitations** are org invite tokens (minting is a passkey step-up). Links are the SDKs'
  `OrgInvitation` form; the web app's `?invite=inv_…` links and bare tokens open too.
- **Approvals:** releases and Hyperfeed Chat upgrades that wait for the account. Review shows the
  request's confirmation code, then opens the node's consent page in the system browser, which
  returns to `mero-chat://consent`.
- **Live updates:** the app instance's event stream, with polling of the open channel as the
  fallback.

## What both apps do

Sign in / out with the session kept in the platform keystore; list, create and join workspaces
and share invitation links; approvals; list and create channels and join open ones; list and open existing DMs;
paged message history, send, edit and delete your own messages, reactions, your display name
(`set_profile`), unread counts and mark-as-read.

iOS also has the web app's phone design (light and dark), threads, mentions, search, drafts,
channel roles and moderation, image and file attachments, profile pictures, and reads and writes
message bodies as the web editor's HTML. Android does not have these yet.

Not yet on either: starting a DM, presence, push notifications. Each
README lists them with the reason.

## Open points

- **Sign-in on Calimero Cloud** runs on Hyperfeed Chat's served page in the system sign-in sheet
  (`#native-sign-in`), which returns an app-bound session to `mero-chat://signed-in`.
  - **iOS:** `MeroClient.signInWithServedPage` (MeroKit, pinned to a commit until the next core release).
  - **Android:** not wired yet (mero-kotlin, Custom Tabs).
  - Development nodes use software passkeys and need none of this.
- **Files** (attachments, avatars) go through the contract (`uploadFile` byte body, `downloadFile` stream), core `1.0.0-rc.41` on.
- **Links across clients:** the web app shares `?invite=` links to its own origin and does not
  read the `links.calimero.network` form the phones share.

## CI

`.github/workflows/mero-chat-ios.yml` (macOS: XcodeGen, simulator build + unit tests) and
`.github/workflows/mero-chat-android.yml` (fetch the SDK, ktlint, detekt, unit tests, Android
lint, `assembleDebug`), each path-filtered to its folder. `ci.yml` does not scope `mobile/`. The
live relay suites are gone: relays do not exist on 1.0.
