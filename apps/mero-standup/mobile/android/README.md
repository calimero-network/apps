# Hyperfeed Standup for Android

Jetpack Compose + Material3, minSdk 26. Same screens, copy and behaviour as the iOS app
(`../ios`): sign in to a Calimero 1.0 cluster, teams (start, join from an invitation link,
approvals), and per team the Standup, Week, Decisions and Team tabs.

## On Calimero 1.0

- **Sign-in** (`StandupViewModel`, `SignInScreen`): Calimero Cloud by cluster name (node directory,
  `CalimeroClient.connect`) or node URL, every node attested (`CloudPolicy.production`), then the
  device's passkey (Credential Manager), or "Create an account". **Development node**: a
  `merod local` URL (`http://10.0.2.2:2501` from the emulator), mock attestation, a software passkey
  kept on the device. The session and the cluster's nodes are kept encrypted and restored on launch.
- The Activity hands the session its passkey while it lives (`attach` → `session.passkey`), so
  invites and member changes get their passkey step-ups.
- **Invitations** are org invite links (`OrgInvitation`, with the team's app instance and name).
- **Approvals** on Teams: Review shows the confirmation code, then opens the node's consent page in
  a Custom Tab, which returns to `mero-standup://consent`.
- **Contract**: `generated/StandupClient.kt`, generated from the component ABI
  (`scripts/mobile-codegen.sh` at the repo root), with the answer types in `contract/StandupContract.kt`:
  camelCase methods, arguments and results, absent options as `null`, timestamps as decimal
  strings, error codes (`StandupAppCode`) put into words by `ErrorText`.

## Build

```bash
./gradlew ktlintCheck detekt testDebugUnitTest lint assembleDebug
```

Needs JDK 17 and an Android SDK (`ANDROID_HOME` or `local.properties`). The debug APK lands in
`app/build/outputs/apk/debug/`.

Gradle properties (`-P` or `gradle.properties`): `meroCluster` (the cluster name or node URL the
sign-in screen prefills), `meroDevNodeUrl` (default `http://10.0.2.2:2501`) and
`meroConsentCallback` (default `mero-standup://consent`; its scheme and host become the manifest's
intent filter). Plain http is allowed only to `10.0.2.2` and `localhost`.

## SDK pin

`meroSdk` in `gradle/libs.versions.toml` pins the Calimero Kotlin SDK (`network.calimero:mero-kotlin`,
`mero-kotlin-compose`, `mero-kotlin-testkit` on Maven Central), published from calimero-network/core on
core's version. Each core release opens a pull request that moves it.

## Layout

- `generated/StandupClient.kt`: the generated component-contract client; `contract/StandupContract.kt`: the answer types.
- `core/`: pure helpers ported from the web app's `lib/` (days, people, carry-forward, digest,
  tags, rich text), the invitation link format and `ErrorText`.
- `app/`: view models on `MeroInstanceBackend` (teams, team, board, week, decisions, approvals) and the
  `AndroidViewModel` holding the `MeroAppSession`.
- `ui/`: Compose screens.
- `app/src/test/`: JVM tests of the contract client, helpers and view models on
  `InMemoryAppBackend` + `RecordingInstanceContract`. No emulator.

### Staging (Android)

`-PmeroStaging=true` makes a debug build reach Calimero Cloud's staging: its node directory, and
its debug node images trusted (the SDK's `CloudEnvironment.STAGING`). A release build, the one
people install from Google Play, is always production, whatever is passed; a staging cluster's
name or node URL in it is refused. `scripts/check-mobile-staging.py` keeps it that way.
