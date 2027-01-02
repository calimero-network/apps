# Running on a real Calimero cluster

Everything here runs on a local 3-node cluster of **core 1.0.0-rc.47** (`meroctl local up --local`):
- the support-desk app;
- the Python client playing agents and website visitors;
- the **web UI in Chromium through mero-js 1.0.0-rc.47**: agents sign in with passkeys, and every
  request is attested and sealed.

The desk was first built on rc.37; [Moving to 1.0.0-rc.47](#moving-to-100-rc47) lists what that
changed. It now pins core 1.0.0-rc.48 for the visitor features of cluster version 1.0.3, so every
run here uses rc.48's `merod` and `meroctl` ([Visitors from cluster version 1.0.3](#visitors-from-cluster-version-103)).

Commands below run from `apps/hyperfeed/products/mero-support`. The scripts build the frontend with the
workspace's Vite (`pnpm install` at the repository root first).

## Prerequisites

`merod` and `meroctl` of core 1.0.0-rc.48, the release `logic/Cargo.toml` pins, on PATH (an
rc.47 node refuses the component: it imports `calimero:app` 1.1.1). The release's binaries, or:

```sh
git clone https://github.com/calimero-network/core && cd core
git checkout 1.0.0-rc.48
cargo build -p merod -p meroctl          # a debug build is enough
export PATH=$PWD/target/debug:$PATH
```

For the browser test: Node and Playwright with Chromium. A cluster state from a release
candidate before rc.47 does not carry over (1.0.0 is a hard cutover): start with
`FRESH=1 scripts/cluster-up.sh`.

## 1. The app and the Python client

```sh
APP=$(FRESH=1 scripts/cluster-up.sh)   # builds and packs the app, starts the cluster, signs up ada (owner),
                                       # bob and cy (members), deploys the desk, turns bytes egress on;
                                       # one meroctl proxy each: ada :7971, bob :7972, cy :7973
TOKEN=$(meroctl --home ~/.support-on-calimero-cluster/ada raw post "/apps/$APP/public-links" '{"label":"website","ratePerMinute":300}' \
          --dev-passkey ~/.support-on-calimero-cluster/ada/dev-passkey.json | jq -r .token)
python3 scripts/cluster_e2e.py "$APP" "$TOKEN"
```

- **Deploying from a signed package.** `cluster-up.sh` deploys the desk from a signed package
  (`meroctl app pack logic/`), not a plain `.wasm`, because only a release can declare bytes egress.
- **Turning egress on.** It then turns egress on with ada's passkey
  (`meroctl app egress APP on --dev-passkey ...`): visitors can download agents' files only while
  it is on.
- **Public links.** Making a public link takes the instance manager's passkey: the node asks for
  it with `412 CONFIRM_REQUIRED`, so on a development cluster the link is made with
  `meroctl raw --dev-passkey`.

```
  ok  a visitor loads the widget through the public link
  ok  the chat reaches the agents' inbox and is assigned
  ok  the customer sees the reply and never the note
  ok  another visitor cannot read it
  ok  the node keeps visitors to the desk's public methods
  ok  a wrong public link is refused by the node
  ok  a devserver-style token is refused (the proxy passes it through)
  ok  solved and rated
  ok  identity verification on the node
  ok  only an admin sets the secret
  ok  search, with the desk's own index
  ok  the help center lists published articles only
  ok  the help center searches as you type
  ok  what a customer is writing finds the article before they send it (deflection)
  ok  a draft is not served to customers
  ok  a customer marks the article helpful
  ok  agents get suggested answers from the conversation, drafts included
  ok  a customer attaches a screenshot inline
  ok  the agent streams it back intact
  ok  the widget's inline files are capped (256 KiB a message)
  ok  an agent uploads a file (a byte body) and attaches it
  ok  the customer downloads it (bytes egress on)
  ok  a customer sends a 1 MiB file in pieces; the agent streams it back whole
  ok  another visitor cannot see it
  ok  the agent sees the customer typing
  ok  the customer sees the agent typing, by the agent's display name
  ok  the reply ends it
  ok  only an admin sets business hours
  ok  outside business hours the widget is offline, though an agent is available, and says when it opens
  ok  hours off: online again
  ok  a flood from fresh keys hits the desk's per-minute cap (28 accepted, then Busy)
  ok  reports
all passed
```

With egress switched off (`meroctl app egress APP off`), the same download by a visitor is
`404 NOT_FOUND`, while agents still stream the file: checked on these nodes.

## Visitors from cluster version 1.0.3

Core 1.0.0-rc.48, from cluster version 1.0.3, lets a public link's visitor hear the events an app addresses
to its key, take part in presence, and send a byte body to a method that accepts one from
visitors ([Public links](https://calimero-network.github.io/core/protocol/organizations/#public-links)).
The release opts in (`[package.metadata.calimero.visitors]` in `logic/Cargo.toml`; `meroctl`
rc.47 drops it when it packs, rc.48 keeps it). On a cluster of core rc.48, after
`cluster-up.sh`, make one link that takes bodies and one that does not:

```sh
S=~/.support-on-calimero-cluster
link() { meroctl --home $S/ada raw post "/apps/$APP/public-links" "$1" --dev-passkey $S/ada/dev-passkey.json | jq -r .token; }
BODIES=$(link '{"label":"website","ratePerMinute":300,"maxBodyBytes":10485760}')
PLAIN=$(link '{"label":"plain","ratePerMinute":300}')
python3 scripts/cluster_visitors.py "$APP" "$BODIES" "$PLAIN"
```

```
  ok  a visitor opens the event stream (visitors.events, cluster version 1.0.3)
  ok  the customer hears the reply and the status live, never the note: ['message', 'status']
  ok  another visitor hears nothing of it
  ok  a visitor opens the presence stream (visitors.presence)
  ok  agents see the customer's presence (visitor:<key>)
  ok  an agent addresses their presence to the customer (to)
  ok  the customer sees it: the agent is typing
  ok  another visitor sees no one
  ok  a visitor addresses no one (400)
  ok  a customer sends a 3 MiB file as one byte body (uploadBody, maxBodyBytes)
  ok  the agent streams it back whole
  ok  and so does the customer (bytes egress on)
  ok  over the method's 10 MiB: 413 (413)
  ok  a link without maxBodyBytes takes no body (403 FORBIDDEN)
  ok  so the file goes in pieces, as before
  ok  the owner's list of links shows that one takes no bodies
  ok  the owner gives the existing link uploads (SetPublicLinkBodies, a passkey step-up)
  ok  now the 3 MiB file goes through the same link as one byte body
every visitor check passed
```

`cluster_e2e.py` passes unchanged on the same cluster (its pieces check sends in pieces on
purpose), and `cluster-browser-test.cjs` adds three checks: the widget follows its events and
presence and the customer's typing reaches the console through presence; "Sam is typing" reaches
the widget through the presence Sam addressed to that customer; a 400 KB file from the widget goes
as one byte body through the link Settings made (with `maxBodyBytes`).

The fallbacks, for a cluster below 1.0.3 or a link or release without the opt-ins:

| Refused | What the desk does |
| --- | --- |
| The widget's `/events` (`409 FEATURE_NOT_ACTIVE`, `403 VISITOR_ONLY` on rc.47) | Polls as before (2 s open, 15 s unread). The desk's `Audience::Visitors` emit is a soft error it ignores. |
| The widget's presence | Typing goes through `typing(id)` as before; an agent's typing reaches it through `myConversation`'s `agentTyping`. |
| `to` on an agent's presence (`409` below 1.0.3; an rc.47 node ignores it) | The console addresses no one and keeps calling `typing` until it sees the customer's own presence entry. |
| `maxBodyBytes` on a new link (`409` below 1.0.3, `400` on rc.47) | The console makes the link without it. |
| "Allow file uploads" on an existing link (`POST /apps/{app}/public-links/{link}`: `409` below 1.0.3, `405` on rc.47) | Settings says the cluster doesn't support it yet; the link keeps taking files in pieces. A `404` (link revoked) or `403` (not a manager) shows as a plain error. |
| The widget's byte body (`403`, `409`, `413`, `404`) | The file goes in pieces (`beginUpload`, `uploadPart`). |

The devserver models a cluster on version 1.0.3 for visitors: a visitor's `/events` carries the
events addressed to its key, presence goes both ways (`to` included), and a visitor's byte body
goes through a link whose `maxBodyBytes` admits it, so `scripts/browser-test.cjs` checks the
widget's live path. Run with `--no-visitor-features` it refuses all of that `409
FEATURE_NOT_ACTIVE`, as below 1.0.3; `test-all.sh` runs `e2e.py` against both.

The script above needs ada's development passkey for the last part (`meroctl raw`, as the links
are made); `SUPPORT_CLUSTER` names another cluster directory than
`~/.support-on-calimero-cluster`.

## 2. The console and the widget in a browser

```sh
scripts/cluster-web-up.sh                      # after cluster-up.sh; writes ~/.support-on-calimero-cluster/web.env
node scripts/cluster-browser-test.cjs          # NODE_PATH holding playwright; SHOTS=dir SCALE=2 for retina screenshots
```

`cluster-web-up.sh` does five things:

1. **Packs the app with its web UI as the package's frontend.** the scripts build the UI (Vite, a local target), and
   `meroctl app pack logic/ --frontend` packs it into a signed `.mpk`
   (`com.calimero.mero-support`, signed with the development key). The script then creates an
   instance of the package in Acme and turns bytes egress on. The cluster serves the console
   from the package's own origin, `http://{label}.localhost:2501/`, under the node's content
   security policy. That copy is built with `VITE_SUPPORT_WIDGET_ORIGIN=http://localhost:5173`, so
   the embed code it makes loads the widget from there (below).
2. **Serves the widget on `http://localhost:5173`.** That is one of the dev cluster's
   `--origins`, so the node answers the widget's CORS requests. On a real deployment it is your
   support subdomain, registered with `meroctl package origins add`. Below cluster version 1.0.13
   a served frontend carries `frame-ancestors 'self'` on every route, so another site cannot frame
   it: a console the node serves names the widget's host in `VITE_SUPPORT_WIDGET_ORIGIN` at build
   time, and without one its Settings say that the embed code made there will not open on a
   website. From 1.0.13 that host is the fallback only ([below](#websites-that-show-the-widget-core-1013)).
3. **Serves the console on `http://localhost:3000` too,** for passkeys (see the findings below), with
   `vite preview`: the console's routes are paths (`/app/inbox/open`), so every route must answer
   the entry page, as the node does for a package.
4. **Makes a public link and sets the identity secret.**
5. **Runs the demo website on `http://127.0.0.1:8090`** (`scripts/site_server.py`).

`cluster-browser-test.cjs` starts from a new account's first visit, on the console at
`http://localhost:3000`, in Chromium with a virtual passkey authenticator:

```
  ok  a new agent signs up at the front door with a passkey (attested, sealed: mero-js) and gets the welcome panel
  ok  "Create your help desk" makes the organization and its desk "Support" (a passkey approval), which opens
  ok  the desk knows the agent by the name given in the same dialog
  ok  the empty desk shows the get-started checklist
  ok  "Mark me available" from the checklist
  ok  the agent publishes a help-center article
  ok  Settings makes a public link and embed code (passkey step-up)
  ok  the widget reaches the desk as a visitor through that link, from another origin, and shows the agent online
  ok  the help center finds the article
  ok  and suggests it while the customer writes
  ok  the visitor starts a chat
  ok  it shows in the console inbox live
  ok  the agent opens it, with the article as a suggested answer
  ok  the agent sees the customer typing
  ok  the customer sees "Sam is typing"
  ok  the agent replies; the widget gets it
  ok  an invited agent signs up from the invitation link and lands in the desk
  ok  and gives the name customers and agents see
  ok  both agents see each other on the conversation (presence, no log writes)
  ok  and the first console counts two agents, with no reload
  ok  the cluster serves the same console from the signed package, under its content security policy
all passed
```

- **The package, per account.** `merod local` has no registry, and a package is installed per
  account: a new account's "Create your help desk" is refused (`400 VERSION_REQUIRED`) until it
  has a release. On Calimero Cloud the node installs the registry's release; here the test reads
  the browser's passkey out of the virtual authenticator and installs a dev-signed package as that
  account with meroctl (a version of its own: one another account installed is looked up in the
  registry), then moves the authenticator's signature counter past meroctl's.
- **The website.** The test pastes the embed code the console made into a page it serves itself
  on `http://127.0.0.1:8091`. A real server, not a Playwright route: Chromium lets a page load the
  loopback widget only from another loopback page (local network access).
- **The second agent.** Sam invites Dee from the console's invite dialog; Dee opens the link in
  another browser, signs up there and names herself in the organization.
- `docs/screens/onboarding.png`, `onboarding-create.png` and `empty-desk.png` are this run's
  screenshots (`SCALE=2`).

## Websites that show the widget (cluster version 1.0.13)

The release marks the widget's pages (`frontend-embed = ["widget/*"]` in `logic/Cargo.toml`), and
the desk's owner or an admin lists the websites that show it in Settings (`PUT
/apps/{app}/embed-sites`, a passkey step-up; mero-js rc.47 has no method for the route, so the
console sends it through the client's transport, as it does `POST /apps/{app}/public-links/{link}`).
From cluster version 1.0.13, with the organization's `allowEmbedding` on, the node serves
`widget/frame.html` and `widget/widget.js` on the desk's route,
`http://{label}.localhost:2501/app/{desk}/widget/…`, with `frame-ancestors 'self'` and those
websites, and the desk's well-known file (`/app/{desk}/.well-known/calimero.json`) names them
(`embedSites`); the embed code Settings make on the console the node serves then loads the
widget from there, and the frame answers only the listed website that frames it
([Pages other websites may frame](https://calimero-network.github.io/core/build/guides/frontends/#pages-other-websites-may-frame)).
The browser on a real cluster can only check this once the cluster runs core with
[core#6299](https://github.com/calimero-network/core/pull/6299) at cluster version 1.0.13; until
then `scripts/browser-test.cjs` checks it against the devserver, which models it.

| Where the cluster stops | What the desk does |
| --- | --- |
| `PUT /apps/{app}/embed-sites` refused `409 FEATURE_NOT_ACTIVE` (below 1.0.13), or no such route (`404`, `405`: rc.47) | Settings say the cluster needs to be newer; the embed code loads the widget from its own host (`VITE_SUPPORT_WIDGET_ORIGIN`), whose frame trusts the website the loader names, as before. |
| No website listed, or the organization's `allowEmbedding` off | The same embed code as before; Settings say which. |
| An installed release from a `meroctl` or node before `frontend.embed` | The node records the release without the mark, frames nothing from it, and the widget keeps its own host. A release that marks pages installs only on a cluster at 1.0.13 (`409 FEATURE_NOT_ACTIVE` on a node that knows the field below it). |

## Moving to 1.0.0-rc.47

| What changed in core | What changed in the desk |
| --- | --- |
| **Full-text search removed** (rc.38; "moved to Confidential Docs"): `#[table(search = ..)]` is a compile error and `Table::search` is gone. Confidential Docs is a separate store; nothing in this setup reaches it. | The desk keeps its own word index (`Term`): every word of subjects, customers, messages and articles is a row keyed by the word, so prefix search is a range read in key order. Agents' search, the help center's search-as-you-type, `kbSuggest` and suggested answers all run on it. |
| **Plain blobs, upload routes and download grants removed.** Files now come in as a call's byte body, at most 16 MiB, to an `#[app::accepts_body]` method, or are written by a run (`files::create`). They go out as views that answer a stream (`#[app::answers_stream]`, `files::stream`). | Agents upload with `uploadFile` (a byte body), and `reply` names the upload. The widget's inline files are written as files by the desk. Downloads are streamed views (`attachment`, `myAttachment`). |
| **Bytes egress.** A stream to a caller outside the organization (a website visitor) is served only while the release declares `bytes.egress` and the owner has switched it on. The switch is off on every new install. | `logic/Cargo.toml` declares it; `cluster-up.sh` and `cluster-web-up.sh` turn it on with a passkey. The console's Settings show it, and let an admin switch it. |
| **A visitor may not send a byte body** (`403`). | Widget attachments stay inline (256 KiB a message). |
| **A public method's `rate` is enforced,** as one budget for every caller without an account, on each node (`429 TOO_MANY_CALLS`). | The old rates (`send` at 30/min, `typing` at 20/min) would have choked a busy widget. They are now sized for a whole website: `start` 120/min, `send` 1,200/min, `typing` and `markRead` 2,400/min. |
| **A streamed view's answer is framed** (`application/vnd.calimero.stream`: a 4-byte length, a JSON record, the bytes, a SHA-256 trailer), and `meroctl proxy` passes the frames on. | The Python client unframes it and checks the length and the trailer; mero-js's `viewStream` does the same in the browser. |
| **The JSON and CLI vocabulary** (`org list` answers `orgs`, `GET /apps` answers `items`). The consent page gained `createPublicLink`. `meroctl local up` takes `--origins`, `--rp-id` and `--apps-domain`. | The scripts read the new names. The console reads both shapes of the app list and keeps only this package's instances. |
| **mero-js 1.0.0-rc.47.** | The frontend takes it from the apps repository's catalog (`catalog:component`) and Vite bundles it, as for every app here. |

Bugs the runs found and fixed:
- **An invited agent stayed an account id:** an agent opening a conversation before naming
  themselves (the console asks an invited agent's name once they are in) showed in the other
  consoles by account id for good, and the Agents count stayed at one: the names were re-read only
  when presence changed, and an agent who names themselves and stays put sends only heartbeats.
  While an agent present has no name, the console now re-reads the names and the organization's
  agents every 10 s (regression test in `app/src/desk/DeskProvider.test.tsx`).
- **The embed code of the console the node serves** loaded the widget from the package's own
  origin, which no website may frame. A build now names the widget's host
  (`VITE_SUPPORT_WIDGET_ORIGIN`), and Settings warn when a node-served console has none.
- **"Create workspace"** on the create dialog's review step now reads "Create help desk".
- **Live refreshes redrew Settings:** an event arriving while an admin made a public link wiped
  the embed code, whose token is shown once. Live refreshes now skip Settings and New ticket
  (regression check in `scripts/browser-test.cjs`).
- **A startup race:** a hash change before the desk had answered sent requests with no desk
  and no credential (`401`). The console routes only once the desk has answered.
- **New agents showed by account id:** a console showed an agent who joined after it loaded by
  their account id. It reads the names again when presence shows someone new.
- **A race in the console:** a late refresh (after an event) could redraw the page the agent had
  just left. Each page now checks that it is still the current route before drawing.
- **Too strict a match for short words:** "file" no longer found "files" once the old fuzzy
  search was gone. Four-letter words now match as prefixes.

## What the cluster showed

| Finding | Status on 1.0.0-rc.47 | What the desk does |
| --- | --- | --- |
| **A view's clock is the app's last entry, not now** (core feedback #20). | Now documented in the protocol chapter (a view sees "the timestamp of the newest entry applied"). `env::time_now()`'s rustdoc still says "the wall clock". | Views return deadlines (`typing[].until`, `dueAt`) that the client compares with its own clock, and `widgetInfo` takes the client's clock. |
| **Passkeys fail on `{label}.localhost`** (#21). | Still so in Chromium. rc.47's `--rp-id` and `--apps-domain` look like a way around it (`desk.localhost`), but `meroctl login --dev-passkey` then fails (`400 BAD_REGISTRATION: origin does not match`). So on a local cluster, browser passkeys on package frontends and meroctl's development passkeys exclude each other. | Agents sign in from the console on `http://localhost:3000`. The package-served copy is the same build. |
| **A served frontend answers a directory with its entry page** (#22). | Fixed: `console/` serves `console/index.html`. | Links name files all the same. |
| **A public method's declared rate is not enforced** (#19). | Fixed, as a budget shared by all visitors on each node. | Rates retuned (above). The desk keeps its own cap of 30 new conversations a minute, which holds across nodes. |
| **`meroctl local up` cannot set `--origins`** (#23). | Fixed. | |
| **No public-link consent for a served frontend** (#29). | Fixed (`createPublicLink` on the consent page). | The console on a cluster origin still makes links directly, with a passkey step-up. |
| **Visitors get no live updates** (#24). | Open. A visitor may add a live-view watch, but the stream that delivers it (`GET /apps/{app}/events`) refuses visitors. | The widget polls. Agents follow each other through presence (who has a conversation open, who is writing a note), with no log writes. |
| **No visitor uploads** (#25). | Open. Confidential Blob (mdma) does not help: the node's rule is the same there ("Only a person or an API key can send a body"). | Files up to 10 MB go in pieces of 256 KiB, one call each, written as files by the desk and streamed back as one. |
| **No caller names** (#27). | Open in the SDK. Mero Chat's convention fills the gap: the organization's member metadata `{ name }`. | The console writes an agent's name there at sign-up, reads everyone's from there, and copies it into the desk for customers. |
| **No "any word" search** (#26), **frontends cannot be framed** (#28). | Search left core altogether, which supersedes #26; #28 is fixed in core 1.0.0-rc.48, from cluster version 1.0.13 ([core#6288](https://github.com/calimero-network/core/pull/6288), [core#6299](https://github.com/calimero-network/core/pull/6299)). | The desk's own index; the widget framed from the package where the cluster is at 1.0.13 and the desk lists websites, else a separately hosted widget. |
| A cluster account is an opaque id. | | Agents set a display name; customers never see an account id. |

Visitors' `vis1` credentials, from the Python client's pure-Python Ed25519 and from mero-js in
the browser, are accepted as they are. `meroctl proxy` passes a request's own `Authorization`
through unchanged, so a visitor's credential travels through any proxy.
