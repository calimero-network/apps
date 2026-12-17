# Hyperfeed Standup for iOS

SwiftUI, iOS 16+. See [../README.md](../README.md) for what the app does. This iOS app runs
on **Calimero 1.0** (below), as does its Android twin (`../android`).

```
StandupCore/                          local Swift package StandupCore (no UI): `swift test` on macOS
  Sources/StandupCore/
    StandupTypes.swift             the contract's answer types; Generated/StandupClient.swift is the client
    Days, People, Drafts, Digest, RichText, StandupInvitation, Support
    TeamsModel, TeamModel, BoardModel, WeekModel, DecisionsModel, ApprovalsModel   view models
  Tests/StandupCoreTests/      view-model and helper tests on MeroKitTestSupport's InMemoryAppBackend
Sources/App/                   SwiftUI screens, on MeroKitUI's MeroAppSession
project.yml                    XcodeGen spec (the .xcodeproj is not committed)
```

## On Calimero 1.0

The phone holds no node. It signs in to a Calimero 1.0 cluster with a passkey and talks to it over
the sealed channel (`calimero/sealed-http/v2`, opened only after the node's attestation is
verified). MeroKit's `CalimeroAppBackend` maps the app layer onto the 1.0 API:

| What | SDK | Wire |
| --- | --- | --- |
| Sign in / create account / restore / sign out | `MeroAppSession.connect(nodeURL:allowMock:)`, `signIn()` / `signUp(name:)` / `restore()` / `signOut()` | `/auth/passkey/{login,register}/{begin,finish}`, `/auth/refresh`; session in the Keychain (`network.calimero.standup`) |
| Teams | `listOrganizations()` + `listInstances(groupId:)` | the account's **orgs** running Hyperfeed Standup, and their **app instances** (one per team) |
| Start a team | `foundOrganization(name:)` + `createInstance(…)` | `POST /orgs` + org metadata, then `POST /apps {package, org}` |
| Invite / join | `createInvitation` / `joinOrganization` | `POST /orgs/{org}/invites` → invite token; `POST /invites/{token}/redeem` |
| Read / write | `StandupClient` (component ABI: camelCase, u64 as decimal strings) over `contract.bound(to:)` | `POST /apps/{app}/views` / `POST /apps/{app}/intents` |
| Live updates | `events(instanceId:)`, polling as a fallback | `GET /apps/{app}/events` (sealed SSE) |
| Approvals (an update of Hyperfeed Standup, a node release) | `session.pendingApprovals(org:)` + `session.requestConsent(_:)` (`ApprovalsModel`) | `POST /consent/requests` → the node's consent page in the system browser → `GET /consent/{id}/result` |

### Sign-in

- **Calimero Cloud**: enter the cluster's name (its nodes come from the node directory) or one of
  its node URLs (bake it in with `CalimeroClusterURL`), then **Sign in with passkey** or **Create an account**. The node's TDX
  attestation is verified (`CloudPolicy.production`). The device's passkey needs the cluster's
  relying party as an associated domain (`webcredentials:<rp-id>`, see `project.yml`).
- **Development node**: a `merod local` node URL (default `http://localhost:2501`,
  `DefaultNodeURL`). The client allows mock attestation (`allowMock`) and makes and keeps a
  software passkey for that node.

### Invitations

A link is `https://links.calimero.network/com.calimero.mero-standup/join?invitation=<token>`, the
token being `base58(deflate(json))` of
`{"invitation":"inv_…","orgId":"<org>","instanceId":"<team app instance>","name":"<team name>"}`,
which is the SDK's `OrgInvitation` (`name` is optional, a legacy `teamName` is read too, and
extra fields are ignored). The invite token is a bearer secret. Pre-1.0 links (signed group
invitations) are refused.
Links made with the old `namespaceId` and `contextId` keys no longer open.

### Approvals

Node releases and app upgrades are approved only on the node's own consent page. **Teams** shows
what waits for the signed-in person; **Review** first shows the request's confirmation code ("Check
the code"), then opens the page in the system browser, where the same code shows. The page returns
to `mero-standup://consent`.

### The contract client

`StandupCore/Sources/StandupCore/Generated/StandupClient.swift` is generated from the component contract's
ABI (`scripts/mobile-codegen.sh` at the repo root); `StandupTypes.swift` keeps the answer types it
answers as JSON until the logic derives `AbiType`, the twin of the web app's `app/src/standup.ts`
and Android's `contract/StandupContract.kt`: camelCase
methods, arguments and results, absent options sent as `null` (the contract refuses unknown keys),
timestamps as decimal strings, and the contract's error codes (`StandupAppCode`), which `ErrorText`
puts into words.

## Build

```bash
cd Core && swift test          # the core: contract client, helpers, view models
cd .. && xcodegen generate     # writes MeroStandup.xcodeproj
xcodebuild build -project MeroStandup.xcodeproj -scheme MeroStandup \
  -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO
open MeroStandup.xcodeproj
```

## SDK pin

`project.yml` and `StandupCore/Package.swift` pin the Swift SDK (MeroKit) to a calimero-network/core
release (`exactVersion` / `exact:`). Bump both together.

## Configuration

Info.plist keys set in `project.yml`:

| Key | Default |
| --- | --- |
| `CalimeroClusterURL` | empty: the sign-in screen asks for the cluster's name or a node URL |
| `DefaultNodeURL` | `http://localhost:2501`, the development node the sign-in screen prefills |
| `MeroPackageVersion` | empty: new teams run the latest Hyperfeed Standup |
| `StandupCallbackScheme` | `mero-standup` (the consent page returns to `mero-standup://consent`) |
| `StandupCallbackHost` / `StandupCallbackPath` | unset: set a host to use a verified https return |

Invitation links open the app as `calimero://com.calimero.mero-standup/join?invitation=…`; the
https form needs Associated Domains on `links.calimero.network`, which that host does not publish
for this app yet, so a pasted https link goes through **Join with an invitation** instead.

### Staging (iOS)

The **MeroStandup Staging** scheme runs the `Staging` configuration, a Debug build
with the `MERO_STAGING` compilation condition: it reaches Calimero Cloud's
staging, its node directory and its debug node images trusted (MeroKit's
`CloudEnvironment.staging`, chosen in `Sources/App/MeroCloud.swift`). Release,
the build people install from the App Store, is always production, and a
non-Debug build with `MERO_STAGING` does not compile.
