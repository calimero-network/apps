# @calimero-apps/connect

Where a component app's frontend connects, from the build's environment: the
`merod local` nodes on the dev server, a Calimero Cloud cluster (by name,
through the cloud's node directory, with failover) in a production build, both
through mero-js's `CalimeroClient`.

```ts
import { browserPasskey } from "@calimero-network/mero-js";
import { appSource, connectTarget, createClient, SessionStore } from "@calimero-apps/connect";

const target = await connectTarget(import.meta.env, { app: "my-app" });
const client = await createClient(target);
const sessions = new SessionStore("my-app", target);
if (!sessions.restore(client)) await client.signIn(browserPasskey());
sessions.sync(client);
const app = await client.createApp("my-app", appSource(import.meta.env, "com.calimero.my-app"));
```

| | local | cloud | node |
|---|---|---|---|
| chosen when | `vite` (`DEV`), or `VITE_CALIMERO_TARGET=local` | `vite build`, or `VITE_CALIMERO_TARGET=cloud` | `VITE_CALIMERO_TARGET=node` |
| nodes | `VITE_CALIMERO_NODES`, default `127.0.0.1:2501-2503` | the cluster serving the page; else `VITE_CALIMERO_CLUSTER` (optional override) via the node directory; else the primary cluster running the app's package (`GET {directory}/package/{package}`); `VITE_CALIMERO_ZONE`, `VITE_CALIMERO_DIRECTORY` | `VITE_CALIMERO_NODES` (required, `https`), no directory |
| trust | mock quotes (`allowMock`) | signed mero-tee release `>= VITE_CALIMERO_MIN_RELEASE` (required), `locked-read-only`; on staging any of its image profiles (below) | the same as cloud |
| instances from | `VITE_CALIMERO_BUNDLE` (written by `pnpm dev:local`) | the package (`VITE_CALIMERO_PACKAGE`, `VITE_CALIMERO_VERSION`) | the same as cloud |

The target is fixed when the service starts, from its build's environment. The
person using the app never chooses a cloud, a cluster or a node: they sign in
or up with a passkey on the one target the service was built for. A `node`
target is a `cloud` target with `direct: true`, its `nodes` set and `cluster`
naming the first node's host, so code that handles `local` and `cloud` handles
it unchanged.

On a page the cluster serves from the app's bundle (the production frontend:
the only origin a Cloud node trusts for an app's passkey ceremonies besides its
own), `connectTarget` takes the cluster's API URLs from
`/.well-known/calimero.json` instead of the directory, which that page's CSP
does not allow. That frontend is built once and served by every cluster it is
deployed to, so it needs no `VITE_CALIMERO_CLUSTER`: on a served page a build
without one connects to the nodes that serve it, keyed by the page's host
(`{label}.{apps_domain}`, one per package and cluster). A build that does name
one (`VITE_CALIMERO_CLUSTER`) uses it only off a served page: on a served page
the cluster is the one the manifest names (`cluster`, merod's `--cluster`;
`servedCluster()`), else the page's host, so one signed bundle staged and then
promoted to production keys its sessions and finds Home on whichever cluster
serves it. Only *where* is read at runtime: `VITE_CALIMERO_MIN_RELEASE`
is required everywhere and compiled in: it is the attestation floor. Off a served page, a build
without a cluster asks the directory where the app's package runs
(`GET {VITE_CALIMERO_DIRECTORY or mero-js's DEFAULT_DIRECTORY}/package/{package}`,
the package from `VITE_CALIMERO_PACKAGE` or `connectTarget`'s `package` option)
and connects to its primary cluster's nodes, the build's zone first, then
heaviest first: a frontend the developer hosts needs no cluster name.
Staging is recognised from the served page's own hostname (under
`apps.relay.staging.cloud.calimero.network`, mero-js's `cloudEnvironment()`),
never from the manifest, or off a served page from `VITE_CALIMERO_ENV=staging`
(a Vercel preview). A staging target asks staging's directory (unless
`VITE_CALIMERO_DIRECTORY` names another) and trusts any of staging's image
profiles, debug ones included (mero-js's `CLOUD_ENVIRONMENTS.staging.trust`):
the node's own, whose signed image its quote must still be. Production trusts
`locked-read-only` alone. On a page a cluster serves, the hostname alone
decides, whatever the bundle was built with (`VITE_CALIMERO_ENV`,
`VITE_CALIMERO_CLUSTER`): a bundled frontend served on production, a custom
domain included, trusts `locked-read-only` only, and one served on staging
trusts any of staging's profiles. Every web app connects through `createClient` (directly or
through `@calimero-apps/passkey`'s session), so this policy is the only one:
`src/oneTrustPath.test.ts` fails when an app or package makes a
`CalimeroClient` of its own.
When nothing runs the package (404), or the build has no floor or package,
it throws `NotServedError` (a `ConfigError`), which an app shows as "open the app
from Calimero Cloud" with a link to `CLOUD_CONSOLE`. Any other misconfigured
production build throws `ConfigError` instead of connecting anywhere.
`resolveTarget` and `withServedNodes`, which `connectTarget` is built on, are
still exported for code that only reads the build's environment. Sessions are stored per app and per target. See
[docs/COMPONENT-APPS.md](../../docs/COMPONENT-APPS.md).

Signing up follows the cluster's sign-up policy (core's `GET /sign-up`):
`readSignUpPolicy(client)` reads it (`null` on a node without the route, which
blocks nothing), `signUpAccess(policy, hasInviteToken)` says whether this page
may create an account (`allowed`, `needs-invite`, `closed`, `unknown`),
`signUpNotice` says why not, and `signUpInvite(policy, token)` is the invite to
send with `signUp` where the policy requires one. `describeSignInError(error,
access)` answers a passkey the cluster does not know with the way in for that
policy, and a refused sign-up (`SignUpRefused`) by its reason.

## Invites

One invite flow for every app (`invite.ts`), so no app keeps its own copy of
capture, storage, the spent check or the membership pre-check:

```ts
import { createInviteStore, inviteLink, isSpentInvite, canCreateIn } from "@calimero-apps/connect";

export const invites = createInviteStore("my-app", { keep: ["forum"] }); // module level
invites.capture(window.location, { basename }); // main.tsx, before React mounts

// Minting a link: at the origin's root, never the inviter's `/{version}/`.
inviteLink(token, { org, team, doc, route: "/forums/42", extra: { forum } });
```

- **The link** is `/?invite=<token>&org=&team=&doc=&to=<route>&<the app's own>`.
  A served host's root redirects to the newest release with the query kept
  (core's `fix/served-redirect-query`). Until every cluster runs that fix, pass
  `root: basename` to pin the link as before. `capture` reads both forms: the
  route from `to`, else from a version-pinned path relative to `basename`. It
  never takes a route that leaves the app (`//host`, a scheme).
- **The store** keeps one pending invite per app: `pending()` (the same object
  until it changes, for `useSyncExternalStore`), `token()`, `drop()`, `put()`,
  `subscribe()` (also told of changes in another tab). `bind(target)` keeps it
  under that cluster's key from then on. `signedIn(account)` holds it for that
  account and drops it when another account signs in; `signedOut()` drops it.
  `usePasskeySession({ invites })` makes all of those calls.
- **Spent or not**: `inviteRefusal(error)` is the node's word that the invite
  is done (`unknown-invite`, `expired-invite`, `org-gone`), at a sign-up
  (`SignUpRefused`) or a redemption (`400 REJECTED`). It reads core's old and
  rc.12 sentences. `isSpentInvite` is its boolean. Anything else keeps the
  token: 401 (the session lapsed), 408, 429, a 5xx or a network failure.
  `describeRedeemFailure(error)` says which, with the next step.
- **Membership**: `memberOf(client, org)` before redeeming a link that names
  its org (a member would spend a use for nothing), `joinedOrg(redeemed)` for
  the org a redemption joined.
- **Who may add an instance**: `canCreateIn(client, org, team?)` applies core's
  `CREATE_APP` rule (`Org::may`) to `getOrg`. Admins and owners may, as do a
  team's leads (also of a team above it) and members granted it on the team's
  row or org-wide. A plain member may not by default. `null` when it cannot
  tell. `mayCreateIn(org, account, team?)` is the same on an org already read,
  and `askAnOwnerCopy("a calendar")` is what to show instead of the button.

## Serving each instance its own release

An app's frontend ships in its signed `.mpk` and works only with that
release's backend, so each instance is served the frontend of the release it
runs (`release.ts`). Call it where a person enters an instance:

```ts
import { followInstanceRelease } from "@calimero-apps/connect";

// true: the page is moving to the instance's release; stop here.
if (await followInstanceRelease({ client, app: appId })) return;
```

React apps use `useInstanceRelease(client, appId)` from `@calimero-apps/passkey`.

New instances: `appSource` names the package, usually without a version, and a
create without one takes the newest release the account sees. A signed-in app
that reviews or pins what it creates calls
`resolveSource(client, source, location.href)` once: the `source` with that
release (`GET /packages/{package}`), else the one the page is served from, else
unchanged; a raw bundle and a named version are never asked about, and a read
slower than a few seconds falls through. It never throws.

- **When it moves**: on a page a node serves (`{label}.{apps domain}/{version}/`,
  `servedRelease(href)`) whose release is not the one the instance runs, as its
  scope's version report says (`instanceRelease(client, app)`:
  `package.version`, exact once core records each instance's release). Never in
  development or on a static host.
- **Reading it**: `instancePackage(client, app)` is the whole reference, `null`
  only when no package runs the instance (a raw bundle); a failed read throws,
  and `instanceRelease` answers `null` for it.
- **Where to**: `/app/{app}/{route}?{query}#{fragment}` (`instanceReleaseUrl`),
  which core redirects to `/{version}/{route}` of the instance's release, so
  the person lands in the same place. Apps that keep the open instance in
  storage rather than the route reopen it from there. `location.replace`, so
  Back does not return to the old release.
- **Never a loop**: the tab notes the release it went for
  (`RELEASE_FOLLOW_KEY`, `sessionStorage`) and stays on a page that still
  differs after the move (a core without the record redirecting to another
  release of the same WASM); arriving clears the note. With no storage for
  the note it never moves.

## Checking the node runs the app's code

`checkAppCode(client, app, source)` (`appCode.ts`) asks whether the attested
node reports this instance's code as the release it lists. It attests the
instance (`client.attestApp(app)`), so the hash it gets is the bundle hash the
node bound from its own record of the instance, and compares it with the
bundle hash the node lists for the release the instance runs
(`packageCapabilities(package, version).bundle`, the release from the
instance's own report, never `VITE_CALIMERO_VERSION`) or, in development,
the raw `VITE_CALIMERO_BUNDLE` hash. It never throws.
Both sides come from the same attested node: `match` is a consistency check
inside the TEE, not an independent registry check and not a signature check
made by this client.

| status | meaning |
|---|---|
| `match` | both hashes present and equal (`appHash`, `checkedAt`, and the `package` and `version` the instance runs, none for a dev bundle) |
| `mismatch` | the node reports different code for this app than its release lists (`appHash`, `expected`) |
| `unknown` | not checked: attestation refused or failed, a mock quote (test server), no hash bound, the instance's release, package or service not known or not the source's, a compute-only instance (`reason`) |

`policyFor` stays the node-level policy: a client connects before any
instance exists, and an `appHash` it pinned would only be echoed back by the
node, so the app check is made per instance, after `createApp`.

## Organizations

An account is in organizations made for other apps (a Mero Blocks world, a
chat workspace). An app lists, resumes and enters only its own (`orgs.ts`):

```ts
import { appSource, orgsWithApp, otherOrgs } from "@calimero-apps/connect";

const source = appSource(import.meta.env, "com.calimero.my-app");
const mine = await orgsWithApp(client, source);   // the default list: orgs holding this app
const others = await otherOrgs(client, source);   // "Connect to an existing organization"
await client.createApp(name, source, { org: others[0].orgId }); // only on the person's choice
```

- **The default list** is `orgsWithApp(client, source)`: the account's
  organizations (`/me`) that hold an instance of this app (`listApps` by
  package, or by bundle in development). Nothing outside it is preselected or
  entered automatically. With none, the primary action is creating a new
  organization for the app.
- **Connecting an existing organization** is a separate, secondary choice:
  `otherOrgs(client, source)` lists the rest, where the account may create
  apps (`CREATE_APP`, as `canCreateIn` decides it; `{ includeNotAllowed: true }`
  keeps the others with `canCreate: false`). Each carries `holds` (the
  instances it holds that the account reaches) and `label`, what it holds in
  words. On a node with app teams (core#4890) the label is the org's apps by
  name from `listAppTeams` ("Mero Blocks, Hyperfeed Chat (not yours)"), so an org
  whose apps are closed to the account no longer reads "No apps yet"; `apps`
  and `mode` carry the teams. A node without the route (404), or a legacy org
  with no app teams, keeps the instance label: "Mero Blocks: overworld". In
  an org that has app teams, only its owners and admins may add an app that
  has no team there (core#4890), so `canCreate` is `false` for anyone else.
  `<ConnectExistingOrg>` in
  `@calimero-apps/passkey` is the list every React app shows for it.
- **Organizations that start empty**: an app that creates its org first and
  its instances later (a forum space, a password team) records it with
  `markOrgFor(client, org, source)` (`{ createdFor: <package> }` merged into
  the org's metadata) and lists with `orgsWithApp(client, source, { marked:
  true })`, so a space made there stays listed before it holds anything.
  `otherOrgs` leaves those out.
- `myOrgs(client)` is `/me`'s organizations, sorted; `appFilter(source)` the
  `listApps` filter for a source; `packageTitle`, `holdingsLabel` and
  `appTeamsLabel` the words.

## Grants: who reaches an instance

Core 1.0.0-rc.33 (core#5194) replaced an instance's single `access` mode with a
list of **grants** (`grants.ts`), in requests and answers alike: `POST /apps`
takes `grants` (absent: `[{ kind: "org" }]`; `[]`: the owner alone), `POST
/apps/{app}/access` takes `{ grants }`, and `GET /apps/{app}` and a move answer
`grants`. A request still carrying `access` is refused `400 ACCESS_REMOVED`.

| before (`access`) | now (`grants`) |
|---|---|
| `owner` | `[]` |
| `org` | `[{ kind: "org" }]` |
| `accounts { accounts }` | `accountGrants(accounts)`: one `{ kind: "account", account }` each (a member, or a guest; optional app-defined `scope`) |
| `team { team }` | `[{ kind: "team", team }]` |
| `public` | `[{ kind: "anyone" }]`: any **signed-in** account. Nobody signed out is admitted by a grant (that is public links, core#5195). |

```ts
import { accountGrants, grantPeople, grantedTeam, grantsOf } from "@calimero-apps/connect";

await client.apps.create({ name, ...appTarget(source), org, grants: [{ kind: "team", team }] });
await client.apps.access({ app, grants: accountGrants([bob]) });
const grants = grantsOf(await client.apps.get({ app }));
grantedTeam(grants); // the instance's one team, or null
grantPeople(owner, grants, { org: () => orgPeople, team: (t) => teamPeople(t) }); // who it names
```

`grantsOf` reads a record's `grants` (also a public link, `{ kind: "link" }`,
read-only here); `grantedTeams`, `grantedAccounts`, `grantsOrg` and
`grantsAnyone` read one kind each. `Grant` (what is sent) and `ReadGrant`
(what a record answers, a link included) are mero-js's own `Grant` schema, so an
instance is made and its grants replaced with mero-js's `client.apps.create` and
`client.apps.access` directly.

## App teams

One organization, many apps, separate access (`appTeams.ts`; core#4890,
#4891). Each app installed in an org has its own **app team** (a top-level
team marked with its package), its instances have a team grant on it, and an
in-app invite names it, so the person gets that app and no other. The node
derives the org's mode: `legacy` (no app teams: organization access, as
before), `standalone` (open app teams: the org is one app's, members may
invite) or `shared` (closed app teams: each app lists who is in it; leads and
admins invite unless "members may invite" is on for that app). Calimero Home
(`apps/mero-home`) is where a shared org's people, invites and apps are managed.

```ts
import { appAccess, ensureAppTeam, inviteToApp } from "@calimero-apps/connect";

const access = await appAccess(client, org, PACKAGE); // { mode, team, member, manages, mayInvite }
if (access.mayInvite) {
  const { token } = await inviteToApp(client, org, PACKAGE, { role: "member", passkey });
  inviteLink(token, { org });
}
await ensureAppTeam(client, org, PACKAGE, passkey); // admin: the app's team, made if missing
```

- `appTeams(client, org)` is `listAppTeams`, or `null` when the node cannot
  say (404: a node before core#4890, or an account outside the org).
  `appTeamOf(client, org, pkg)` picks one package's team out of it.
- `createAppTeam(client, org, pkg, passkey, { name, instances, shared })` is
  core's `ScopeApps` for one package (owner or admin, one passkey): the team is
  found or made, everyone who reaches the package's org-access instances keeps
  them, and they move onto the team. `instances: []` for a fresh install;
  `shared: true` closes every app team. `ensureAppTeam` reads first and only
  creates when there is none.
- `inviteToApp(client, org, pkg | pkgs, { role, passkey, teams, ttlSecs, uses })`
  names the app teams. In a legacy org, or on an older node, it is the
  org-wide invite apps send today; in an org with app teams a package without
  one throws `NoAppTeamError` instead of widening to the whole org.
- `appTeamMembers(orgView, teamId, mode)` is who is in an app team, from
  `getOrg` alone, as core decides it: its rows, and for an open team every org
  member not taken out of it who joins open teams (not a guest once the org
  has app teams). An app's member list reads it instead of the org's roster.
- `appAccess(client, org, pkg)` is what an app's invite button and member
  menu decide on: `manages` (owner, admin, the team's lead) and `mayInvite`
  (a manager, or someone in the app whose own row, or the org's caps with the
  team's default, hold `INVITE_MEMBERS`). `membersMayInvite(team)` reads the
  per-app switch and `setMembersMayInvite(client, org, team, on, passkey)`
  flips it (`setTeamDefaultCapabilities`, other bits kept).
- `appTeamInstances(client, org, teamId)` lists every instance on an app team
  and the teams below it (`getTeam`, walking `children`): what `deleteTeam`
  deletes. It reads without starting a delete, since a team with no instance
  is deleted without a confirm.
- `openAppTeam(client, org, team)` / `openAppTeams(client, org, teams)` open
  app teams to everyone in the org (`updateTeam` with `join: "everyone"`, no
  passkey; the team's managers). It only widens: rows stay, and whoever was
  taken out of an app stays out. `keepAppsApart(client, org, passkey)` closes
  every app team in one `ScopeApps` (owner or admin, one passkey), and core
  writes everyone inside each open team in as a row of their own, so nobody
  loses an app. There is no per-app close: core has none that keeps people.

### The org-app module (`orgApp.ts`)

Every org app (one that keeps its people in an organization) reaches the
organization through this one module, and `scripts/check-org-app-module.py`
fails CI when one calls `createOrg`, `scopeApps`/`createAppTeam`, `invite`,
`removeMember` or `removeTeamMember` itself. Each call takes the app's
`AppSource`; a raw bundle (`pnpm dev:local`) has no package, so it behaves
as legacy throughout. Orgs stay **open** ("everyone gets every app") until an
admin keeps their apps apart in Calimero Home: a team made here passes
`shared: false`, or `shared: true` only in an org that is shared already.

```ts
import { appInvite, appPeople, createAppOrg, getOrgAll, leaveApp, orgInstanceOptions, removeFromApp } from "@calimero-apps/connect";

const { orgId } = await createAppOrg(client, "Acme", source, passkey, { capabilities: MEMBER_DEFAULTS });
await client.createApp("Main", source, await orgInstanceOptions(client, orgId, source, passkey, "Hyperfeed CRM"));
const { token, appOnly } = await appInvite(client, orgId, source, passkey); // appOnly: show appOnlyInviteNote()
const people = appPeople(await getOrgAll(client, orgId), PACKAGE); // getOrg is paged: getOrgAll follows `next`
await removeFromApp(client, orgId, source, account, passkey); // "app" in a shared org, else "org"
const { left, lastApp } = await leaveApp(client, orgId, source, passkey); // lastApp: offer leaveOrg()
```

| Call | Does |
|---|---|
| `createAppOrg(client, name, source, passkey, { capabilities, mark })` | `createOrg`, marked for the app, member defaults (`capabilitiesError` when declined), and the app's open team. Without the team (declined, an older node) the org is legacy. |
| `orgWideAccess` / `orgInstanceOptions(client, org, source, passkey, appName)` | The one grant of a new org-wide instance, which is also how the app is added to an existing org: its team; in an org whose apps have teams but none for this one, the team is made first in the org's mode (owners and admins; anyone else gets `AppTeamAdminError`); organization access in a legacy org. `orgInstanceOptions` is `{ org, grants: [team] }`, or `{ org }` alone for organization access (core's default), as before. |
| `adoptAppTeam(client, org, source, passkey)` | The app's team in the org's mode, `shared` always passed. |
| `appInvite(client, org, source, passkey, { teams })` | `inviteToApp` with `appOnly` (a shared org); org-wide in a legacy org. |
| `getOrgAll(client, org)` | `getOrg` with every page of its people merged (the node pages `members`, `capabilities`, `memberMetadata` and `allApps` by `next`). Read the view the helpers below take from it. |
| `appPeople(view, pkg)`, `isAppOnly`, `appTeamIdIn`, `orgModeOf` | Who has the app, from `getOrg`: its team, else the org (no guest once it has app teams). |
| `removeFromApp(client, org, source, account, passkey, { privateTeams })` | Shared org: off the app's team (and the private teams named), never out of the org. Elsewhere `removeMember`. |
| `removeFromPrivateTeam(client, org, team, account, passkey)` | Off a private list's team (a folder, a vault); refuses an app team. |
| `leaveApp(client, org, source, passkey)` / `leaveOrg(client, org, passkey)` | Shared org: leave the app's team, `lastApp` when it was the last one (offer `leaveOrg`). Elsewhere leave the org. |

`@calimero-apps/connect/testing` exports `orgCluster()`, an in-memory cluster
(orgs, teams, a mode derived as core derives it, instances, invites) that an
app's tests hand to its data layer; it records every call (`callsOf(name)`)
and needs no test runner.

For an app's own org screens (what mero-chat does by hand), taking the app's
`AppSource`, so a raw bundle (`pnpm dev:local`) has no package and behaves as
legacy throughout:

- `adoptAppTeam(client, org, source, passkey)` right after `createOrg`: the
  app's team, open (standalone). `shared` is always passed (true only in an
  org that is shared already), so another app's team is never closed. A caller
  that catches its failure (declined, an older node) keeps a legacy org.
- `orgWideAccess(client, org, source, passkey, appName)` is the one grant of a
  new org-wide instance: `{ kind: "team" }` on the app team; in an org whose
  apps have teams but none for this one, the team is made first (owners and
  admins; anyone else gets `AppTeamAdminError`); `{ kind: "org" }` in a legacy
  org.
- `appInvite(client, org, source, passkey)` is `inviteToApp` with `appOnly`
  (a shared org: the dialog shows `appOnlyInviteNote(appName)`).
- `appPeople(orgView, pkg)` is who has the app: its team, else every member
  (no guest once the org has app teams). `isAppOnly(orgView, pkg)`,
  `appTeamIdIn(orgView, pkg)` and `orgModeOf(orgView)` read the same `getOrg`.
- `removeFromApp(client, org, source, account, passkey, { privateTeams })`:
  in a shared org, off the app team (and the private teams named that the
  remover may change), never out of the org; elsewhere `removeMember`, as
  before.

### From the app's own frontend (`consent.ts`)

A session opened on the app's served origin is bound to its package
(`/auth/me`'s `app`; `isFrontendBound(client)`). It runs the app's own team
and the teams below it, and is refused everything organization-wide. On such
a session the org-app calls go to the node's consent page instead, and their
promise never settles while the page unloads:

| Call | Bound session |
|---|---|
| `createAppOrg` | consent `createOrg`; the node makes the app team in the same step |
| `appInvite`, `inviteToApp` | consent `createInvite`, same terms |
| `acceptAppInvite(client, token)` | consent `acceptInvite` (unbound: `redeemInvite`) |
| `removeFromApp`, `leaveApp` (standalone, legacy) | consent `removeMember`, or `leaveOrg` for oneself; a shared org's app team is still done here |
| `leaveOrg` | consent `leaveOrg` |
| `setMembersMayInvite` | consent `setCapabilities` on the team's default |
| `openAppTeam(s)`, `createAppTeam`, `adoptAppTeam`, `keepAppsApart` | `ManageInHomeError`: no consent kind, an admin does it in Calimero Home |

On load, the app finishes what it was doing:

```ts
setConsentDefaults({ returnTo: appRoot, confirm: (s) => askToContinue(s.code) }); // optional
const back = await resumeAppConsent(client); // null unless the consent page sent us here
if (back?.approved && back.kind === "createOrg") openWorkspace(back.created!.orgId);
if (back?.approved && back.kind === "createInvite") showLink(back.invite!.token);
```

The intent is kept in `sessionStorage`; what the approval made is read from
the node (`resumeConsent`), never from the return URL. `createOrg`'s member
defaults need their own approval: `created.capabilitiesError` is a
`ConsentNeededError` whose `intent` `startAppConsent` sends.

### An app's own organization changes (`orgTrip.ts`)

For a change an app starts itself (a role, a rename, permissions, leaving or
deleting an organization, a link's public access), `orgTrip` makes the trip and
the app supplies the words:

```ts
const trip = orgTrip<MyChange>({ key: "my-app:consent-intent", returnTo, confirm: handoffDialog });

await trip.ask(client, { kind: "setMemberRole", org, account, role }); // leaves the page on a bound session
await client.orgs.setMember({ org, account, role }, { confirm });      // an unbound one goes on to make it here

const back = await trip.resume(client); // on load: { intent, result, approved }, or null
```

`ask` throws `ConsentNotStarted` when the person stays: nothing changed.

## Shared helpers

- `describeAppError(error)` is a contract's refusal as one readable line (`Forbidden: only the owner can delete this`),
  whichever of the node's shapes it came in. `describeError` is for the client's own failures.
- `feedMethods(instance, after)` gives Hyperfeed's feed link the three calls an app's generated client has.
- `visibleInterval(fn, ms)` runs a poll only while the tab is on screen.

## Calimero Home

`home.ts` decides where an org app's "Manage people in Calimero Home →" link
goes, and whether it shows (the component is `ManageInHomeLink` in
`@calimero-apps/passkey`):

- **Where**: on a page the cluster serves (`{label}.{apps domain}`), Home is the
  same apps domain with Home's label (`HOME_PACKAGE`, `com.calimero.mero-home`):
  `appLabel`, or `appClusterLabel(cluster, package)` (core's
  `app_host::cluster_label`) when the build names its cluster, so the link
  stays on that cluster. `homeOrigin(href, cluster)`; `null` on a dev server, a
  static host or a custom domain.
- **Installed**: `findHome(client, target)` asks the cluster
  (`client.package(HOME_PACKAGE)`, `GET /packages/{package}`), once per client.
  No answer, or a failure: no link, so an app on a cluster without Home works on
  alone.
- **Link**: `homeUrl(origin, version, org)` is `{origin}/{version}/?org={org}`:
  the cluster's `/` redirects to the newest release without the query.
- **Who**: `showsHomeLink({ role, mode })`: owners and admins; members of a
  `shared` org. Never a guest, nor a member of a `legacy` or `standalone` org.

`homeLinkFor(client, target, org)` is all of it: the URL or `null`.
