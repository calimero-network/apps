# @calimero-apps/passkey

Signing in to a component app: log in with a passkey and go. No cloud
account, nothing to install, no permissions to grant.

- `usePasskeySession(app, deps, { package })` connects to the build's target
  (`connectTarget` in `@calimero-apps/connect`: the cluster the build names,
  else the cluster serving the page, else the package's primary cluster in the
  directory), restores the app's stored session, and signs in or up with a
  passkey. A dismissed browser prompt is a quiet cancel, not an error. On a
  listing page no cluster serves (a static copy built without
  `VITE_CALIMERO_CLUSTER`), the session is `{ status: "listing" }`.
- `<PasskeySignIn api={api} joining="the team" />` is the one sign-in control
  every app shows, for every state a visitor arrives in:

  | State | Primary action | Then |
  | --- | --- | --- |
  | Invite, no account here (none seen in this browser) | "Create your account and join {joining}": one click starts the sign-up with the invite | "Already have an account here? Join with your passkey" as a link |
  | Invite, an account here | "Join {joining} with your passkey" | no passkey/account for this cluster (`PasskeyUnknownHere`, or the prompt closed with none chosen): switches in place to create-account, one sentence, invite kept |
  | No invite | "Sign in with passkey" | "New here? Create an account", disabled with the reason on an `invite` or `closed` cluster |
  | Signing up on a cluster | "Finish in the Calimero window…", with Cancel | the node's own page makes the passkey and hands the session back |
  | Signing up on `merod local` | "Create your passkey in the browser prompt…" | the approval prompt right after; "Approve with your new passkey" only when that prompt failed or was refused |

  "An account here" is a hint the hook keeps per cluster (`accountHintKey`)
  once this browser signs in or up. Errors are plain words with the next step;
  a dismissed prompt is a quiet cancel, except a sign-up's approval, which
  waits at Approve with `SIGN_UP_NOT_FINISHED`. Pass `askName` to offer an
  optional name.
- On a cluster an account is always made on the node's own page
  ([the account page](https://calimero-network.github.io/core/protocol/consent-page/#the-account-page)), never here.
  A passkey made on an app's page answers on that page alone, so an account made there is refused everything the node asks a passkey for on its own page, starting with its first workspace, and nothing can repair it.
  `signUpHere` opens that page in a popup, or sends the tab there on a phone or where the popup is blocked; call it from the click.
  It takes the app's `package` for that.
  An app that connects without the hook awaits `resumeSignUpHere(client, target, storage)` before it restores a stored session, so a tab that went there comes back signed in.
  `createClient` gives a cluster's client the browser's holder key, which the page's session is bound to.
- On `merod local`, and against a node older than the account page, sign-up happens here. It is two browser prompts since core rc.10: create the passkey, then
  approve once with it (core's `412 CONFIRM_REQUIRED` on the account it
  creates). The hook wraps the passkey (`signUpFlow`): the second prompt is
  asked right after the first, and waits for the person's click
  (`api.approve()`, `api.stage`) only when that ask failed or was refused.
- With `onJoinedAtSignUp` the invite goes with every sign-up the policy lets
  it, so the new account joins in that one step. The callback gets what the
  sign-up joined (`{ invite, org }`, `org` from the node's answer when it says
  it, else the new account's only org) and the whole pending invite (org,
  team, doc, route, the app's own parameters), so the app opens what the link
  pointed at. Without it, the token goes with a sign-up only on an `invite`
  cluster, as before.
- `<NodeShield />` is the header chip for the node the app talks to, with a
  popover that says in plain words what this browser's check of the node
  (`client.verify()`) verified.
  It renders `NodeShield` from `@calimero-network/mero-react/node-shield` with the bound client and cluster, coloured from the `--passkey-*` and glass tokens below.
  Place it just left of the account avatar.
  `<NodeShield compactBelow={1100} />` shows the icon alone, a 28px circle named by its label, when the window is 1100px wide or narrower, for a header with no room for the words; it follows the window as it resizes.
  An app that places none still gets a floating one in the page's bottom left
  corner, mounted by `usePasskeySession` (`data-testid="node-shield"`): there is
  no switch to turn it off.
  The states: "Verified node" (green: a real quote, the sealed
  `locked-read-only` profile), "Test server: not sealed" (grey: a mock, or any
  other profile, never green), "Node refused" (red, with the reason) and
  "Checking node…" (also an unreachable node, asked again with a backoff).
  The popover lists only facts the check established; the cluster is the one
  the app is configured for, not an attested fact.
  "Verify independently" opens the public verifier for the node, shown only for
  a real node a signed release judged.
  `useNodeShieldApp(appId, source)` tells the shield which instance and
  `AppSource` the page runs; with it the popover checks the node runs that exact
  code (`checkAppCode` against the node the popover verified), and without it leaves the app code out.
  `openNodeShield()` opens the popover from an account menu's "Connected to" row.
  An app that connects without the hook calls `bindNodeShield(client, describeTarget(target), target.kind === "local")`
  (`@calimero-apps/passkey/nodeShield`, no React in the app) where it connects.
  Every app has a `nodeShield.gate.test.tsx`: one `nodeShieldGate(app, mount)` call
  (`@calimero-apps/passkey/testing`) that mounts its real root (its session layer where the
  test project cannot hold the root) signed in and fails unless exactly one shield is on the page;
  `scripts/check-node-shield-gate.py` fails an app whose gate did not run and pass.
- `<WorkspaceReview release={{ package, version }} onBack={...} onCreate={...} />` is step 2 of creating a workspace, after the app's own "Name" step.
  It shows what the app is (name, version, publisher, code hash), what it can do, where it runs and what that means for the person's data.
  Everything comes from the release's signed capability card (`client.packageCapabilities`) and the node's own check, so it needs a session bound by `usePasskeySession`.
  Before the workspace exists the node cannot attest the app's code, so the code line says "from the signed release", never "attested by this node".
  "What it can do" has three levels: a summary (passkey-protected actions, public views, public calls, outside services, timers, other apps), "See all actions" in plain-word groups with filter chips and each action's technical facts, and the signed raw facts with a JSON download of the full ABI.
  The publisher's own description of an action is shown apart from the facts.
  "Your data" says "Only you control it." and "Only people invited to it can open it." for a node that passed its check, and "Calimero can't read it." only for a sealed one; a test server says "Test server: not sealed" in grey in its place.
  The amber lines under it (one per public view, public call and outside host) come from the card; only a method the node's call check can let a caller through counts, so a method for the app's own actions or a compute result is never listed as open.
  "Create workspace" is disabled, with the reason, while the node has refused its check.
  Back and Create stick to the bottom of whatever scrolls; a scrolling dialog with bottom padding sets `--passkey-review-inset` to that padding so the row sits flush with the edge.
  The card is asked for only after the node's own check verified the node; for a test server or an unsealed node its facts are labelled as that server's own listing, not the signed release.
  A card that cannot load is said in a plain sentence (never the node's raw error), with "Try again", and the workspace can still be created while a node is connected.
  The registry's review state and the SDK version are not in the card, so the review does not show them.
- `<WorkspaceTrust appId={...} source={...} subject="the repository web" />` repeats the review for a workspace that exists (a settings "Trust" tab).
  It reads the release the instance runs itself (`instancePackage` in `@calimero-apps/connect`) and keys what it read on the `appId` and session, so switching instance never shows the last one's release.
  While reading it says so; a failed read says "The release this app runs could not be read." with "Try again".
  When no package is reported for the instance, a package `source` says "not listed in the node's release report yet" with "Try again", and only a raw bundle `source` (a string) says the app "runs a local bundle".
  `subject` is what the review covers, in words that follow "for", and is optional.
  The review adds the node's check of the instance's code (`checkAppCode`): "attested by this node" only on a match for this card's own release; a match for another release or hash is shown as different code, and its "Only the workspace's owners control it." replaces "Only you control it." as the viewer may have joined later.
- `<WorkspaceUpdates appId={...} subject="the repository web" />` is a workspace's "Updates" settings: the release its instance runs, the release an upgrade would move it to now, and who approves it, from core's `GET /apps/{app}/update` (core#5192; `readAppUpdate` in `appUpdate.ts`).
  `available` is the deployment's offer for an instance created from a deployment ("Offered by the deployment…"), else the newest newer release the upgrade would take; "None" when there is none.
  Someone who may approve (`mayApprove`: since core#5192 an owner or admin of the workspace's organization) gets "Review and update", which opens the node's consent page for the upgrade (`startUpgrade`, as the in-app prompt does); the way back is the prompt's (`watchUpgrades`), which reads the decision and loads the new release.
  Everyone else sees the same facts read-only, with who approves (`approvers`: the organization's owner and admins, the cluster's operator, or on a cluster below 1.0.0-rc.32 the owner or whoever manages its apps).
  A refusal (`403`, `409 OUTSIDE_DEPLOYMENT`, `409 RELEASE_DEADLINE`) is said in plain words; a failed read offers "Try again".
  The route is sent through the client's transport until a published mero-js generates `client.apps.update` (the TODO in `appUpdate.ts`); a node without it (`404`, before core#5192) is answered from the version report, under the rule it applies.
- `useResolvedSource(client, accountId, base)` returns `{ source, pending }`: the `AppSource` new instances are created from.
  It reads the package's newest release once per client and account (`resolveSource` in `@calimero-apps/connect`) and gives `base` at that version.
  `pending` is true only while that read runs, and only for a package with no version; a raw bundle or a named version is never pending.
  Hold the create actions while `pending`, not the whole signed-in screen, and say `CHECKING_RELEASE` ("Checking the newest release…") where one waits.
- `createSessionContext({ appPackage, defaultDeps, useSession })` returns an app's `SessionProvider`, `useSessionApi`, `useMaybeSignedIn` and `useSignedIn`.
  Call it once at module scope.
  `resolveRelease` creates from the newest release (`useResolvedSource`), and `useOnSession` tells the app's own modules who is signed in before any screen reads it.
- `reviewRelease(source)` is the `ReviewRelease` to give `<WorkspaceReview>` for a resolved source: the package and version it names, or `null` for a raw bundle or an unversioned package, where there is nothing signed to review and the app creates straight from its form.
- `<ConnectExistingOrg appName="Hyperfeed Chat" load={() => otherOrgs(client, source)} onConnect={(org) => ...} />`
  is the secondary "Connect to an existing organization" choice
  (`otherOrgs` and `orgsWithApp` in `@calimero-apps/connect`): a button
  (`connect-existing-org`) that, only when pressed, lists the account's other
  organizations with what each holds ("overworld", "Mero Blocks: overworld"),
  one button each (`connect-org-<orgId>`). Nothing is preselected; `onConnect`
  creates the app's instance there. An app's default list stays the
  organizations that already hold it, and creating a new one stays primary.
- Pass the app's invite store (`invites: createInviteStore(...)` from
  `@calimero-apps/connect`) and the hook does the rest: the token is its
  `invite`, the store is bound to the cluster, and the invite is dropped
  after a sign-up joined with it, on sign-out, and when another account signs
  in. `usePendingInvite(invites)` re-renders on its changes.
- A sign-up refused because of its invite (unknown, used up, expired, its org
  gone) drops the token, never sends it again (also when the app keeps
  handing it over), sets `api.inviteRefused` (`{ reason, token, passkeyMade }`)
  and calls `onInviteRefused`. The error says why, and on a cluster that takes
  accounts without an invite, that the account can still be made without it;
  the control then offers "Create your account without the invite"
  (`signup-without-invite`). The node judges the invite at `register/begin`,
  before the browser makes a passkey, so no passkey is left behind; only when
  the invite went bad between the two halves (`passkeyMade: true`) does the
  error say the new passkey has no account.
- `<SignInPanel>`, `<InvitationSignIn>` and `<JoinInvitation>` are the screens
  around the control (title and copy, the cluster's state, "Not now", "Join
  {joining}?", or "Join {joining} as {account}?" with `account`, already a
  member, a spent invite). They take the app's class
  names per slot (`OnboardingClassNames`), so each app keeps its look.
  `<JoinInvitation>` reports where to go: `onJoined({ org })` (the org the
  redemption joined, else the one the link named) and `onClose({ member })`
  (the org the account was already in; `null` for "Not now" or a spent
  invite). `isSpent` defaults to `isSpentInvite`, so a lapsed session, a rate
  limit or a network failure keeps the token and says to try again.
  Show it from `useAskedInvite(invites, signedIn)`: `invite` stays on screen
  after `<JoinInvitation>` drops the token (so "already in" and "used up" can
  be said) until `close()`, called from `onJoined` and `onClose`. It follows
  the store during render; an app copying the pending invite into state from
  an effect brings the prompt back for good when "Not now" lands before that
  effect runs.
- The hook reads the cluster's sign-up policy once it connects
  (`readSignUpPolicy`, `api.signUpAccess`). On a `closed` cluster, or an
  `invite` one when the page holds no invite token (pass
  `{ invite: () => pendingToken }`), "Create an account" is disabled and says
  why (`signup-unavailable`). Sign-up always makes a new passkey: WebAuthn
  cannot carry one over from another cluster.
- A sign-up takes two prompts (core #4849): one makes the passkey, the second
  approves the account with it. The second is asked right away
  (`api.stage === "confirm"`). If that ask does not create the account, the
  session waits at `api.stage === "approve"` and the control shows "Approve
  with your new passkey" (`signup-approve`, `api.approve()`), with Cancel
  (`api.cancelSignUp()`), so the sign-up is never left with a passkey and no
  way to finish. A prompt the browser would not show (Safari has wanted a
  user gesture before a WebAuthn prompt: a `NotAllowedError` within 1 s; a
  prompt blocked by another one or a password manager's popup:
  `ConfirmPromptBlocked`, "A request is already pending") waits there with
  no error; any other failure (a prompt the person closed, a timeout) is
  shown with it, never a quiet cancel. After a click, a refusal within 1 s
  is asked again once. Cancel cannot close a prompt that is already open
  (mero-js's `PasskeyProvider.get` takes no `AbortSignal` yet).
- The ceremony itself has no framework (`@calimero-apps/passkey/ceremony`):
  the hook uses it, and so does an app that keeps its own session store or is
  not React (mero-chat's module store, the merraria and mero-blocks
  launchers). `signInHere` offers only the passkeys seen working on this
  cluster (`thisClusterPasskey`) and remembers the account here;
  `signUpFlowHere` + `signUpHere` make an account, carrying the page's invite
  with `join: true` and returning what it `joined`; `noAccountHereAfter`,
  `passkeyUnknownAfter`, `invitedFirst` and `describeCeremonyFailure` say what
  to show; `SIGN_IN_HINT` and `noAccountCopy` are the words. `signInHere` and
  `signUpHere` take an optional `signal` (`AbortSignal`) and pass it to
  mero-js, which closes an open prompt from the release that accepts it.
- `<AppListing name description package dir dev />` is the one listing page
  every app shows for `listing`: the app's name and one line on it, a primary
  "Open {name}" link to the copy Calimero Cloud serves,
  `https://{label}.apps.calimero.network/` (`appUrl` in
  `@calimero-apps/connect`, the same label core and mdma compute), a note that
  the link works once the app runs on Calimero Cloud, and "Deploy your own on
  Calimero Cloud". With `dev` (pass `import.meta.env.DEV`) it also shows
  `pnpm dev:local {dir}`. An app that is not React uses `renderListing(el,
  props)` from `@calimero-apps/passkey/listing`: the same markup and copy.

- "A new version is available" (`@calimero-apps/passkey/upgrade`): once a
  session is signed in, `usePasskeySession` (with `package`) checks once,
  never polls, and shows a small dismissible card, "Version X of {App} is
  available (you run Y). Update / Not now", for one instance of the package
  this account may upgrade. Who may, as core's `may_upgrade` judges an
  owner-held instance: its owner, or in an organization the owner, an admin,
  a team's lead or a member holding `MANAGE_PACKAGE` there (read from
  `GET /auth/me` and `GET /orgs/{org}`; unreadable means hidden). Nothing
  for anyone else, nor when `upgradesHeldBy` is `publisher` (the publisher
  upgrades from the developer console) or `operator` (the cluster's
  governance gives upgrades to the operator). The facts come from the
  version reports (`appsReportAll`: `availableVersions`, `upgradesHeldBy`);
  Update asks for a consent request (`upgradeConsent`) and sends the person
  to the node's consent page, which sends them back with the decision, read
  with `consentResult`. An approval on a page a node serves loads the
  instance's new release at once, through `/app/{app}/` with the route and
  query, where the card says it is updated; in development it says so and
  offers Reload. "Still runs Y" is said only when the report shows the
  instance on an older release than the one approved. A frontend-only release
  (the same WASM) is offered like any other: the report lists it in
  `availableVersions`. An instance from a deployment is offered only the
  release its deployment offers, as the node's `GET /apps/{app}/update` says.
  "Not now" is remembered
  per instance and version. `{ upgradePrompt: false }` turns it off;
  `appName` names the app (default: the page title's first part). An app not
  on the hook (the launchers, mero-chat's store) calls
  `watchUpgrades({ client, package, appName, accountId })` and the function
  it returns at sign-out; `upgradeOffer(client, appId)` and
  `startUpgrade(client, appId, version, returnTo)` are the parts.

- `useInstanceRelease(client, appId)`: where the app enters an instance,
  moves a page of another release to the frontend of the release that
  instance runs (`followInstanceRelease` in `@calimero-apps/connect`, which
  says when and how). Returns `true` while leaving.

- `<ManageInHomeLink session={api.session} org={orgId} />`: one line in an
  org app's account menu, "Manage people in Calimero Home →", opening Home on
  that org in a new tab. It renders nothing unless the cluster has Calimero
  Home and the viewer is the org's owner or an admin, or a member of a shared
  org (`homeLinkFor` in `@calimero-apps/connect`, which says how); never on a
  dev server or a static host. `useHomeLink(session, org)` is the URL alone.
  Styled by `.cp-home-link` (`passkey.css`) unless given a `className`.

```tsx
import { AppListing, PasskeySignIn, passkeyDeps, usePasskeySession } from "@calimero-apps/passkey";
import "@calimero-apps/passkey/passkey.css";

const deps = passkeyDeps(import.meta.env); // module level: the hook reconnects when deps change

function App() {
  const api = usePasskeySession("my-app", deps, { package: "com.example.my-app" });
  if (api.session.status === "listing") {
    return <AppListing name="My App" description="What it does." package="com.example.my-app" dir="my-app" dev={import.meta.env.DEV} />;
  }
  if (api.session.status === "signed-out") return <PasskeySignIn api={api} joining="the team" />;
  // ...
}
```

Theme it with `--passkey-*` custom properties on the control or any ancestor
(`--passkey-primary-bg`, `--passkey-primary-ink`, `--passkey-secondary-bg`,
`--passkey-secondary-ink`, `--passkey-line`, `--passkey-radius`,
`--passkey-font`, ...). Each falls back to the `@calimero-apps/glass` token,
then to the light Calimero default.
