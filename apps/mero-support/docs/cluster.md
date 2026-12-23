# Running on a real Calimero cluster

Everything here runs on a local 3-node cluster of **core 1.0.0-rc.47** (`meroctl local up --local`):
- the support-desk app;
- the Python client playing agents and website visitors;
- the **web UI in Chromium through mero-js 1.0.0-rc.47**: agents sign in with passkeys, and every
  request is attested and sealed.

The desk was first built on rc.37; [Moving to 1.0.0-rc.47](#moving-to-100-rc47) lists what that
changed.

Commands below run from `apps/mero-support`. The scripts build the frontend with the
workspace's Vite (`pnpm install` at the repository root first).

## Prerequisites

`merod` and `meroctl` from core 1.0.0-rc.47, on PATH:

```sh
git clone https://github.com/calimero-network/core && cd core
git checkout 1.0.0-rc.47                 # 37b7f81c768174e96ac85f359c3ee956076aa849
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

## 2. The console and the widget in a browser

```sh
scripts/cluster-web-up.sh                   # after cluster-up.sh; writes ~/.support-on-calimero-cluster/web.env
. ~/.support-on-calimero-cluster/web.env    # APP, CONSOLE, SERVED, TOKEN, ORG
INVITE=$(meroctl --home ~/.support-on-calimero-cluster/ada org invite "$ORG" --role admin \
          --dev-passkey ~/.support-on-calimero-cluster/ada/dev-passkey.json | jq -r .token)
INVITE2=$(meroctl --home ~/.support-on-calimero-cluster/ada org invite "$ORG" --role member \
          --dev-passkey ~/.support-on-calimero-cluster/ada/dev-passkey.json | jq -r .token)   # optional: a second agent, for presence
node scripts/cluster-browser-test.cjs ~/.support-on-calimero-cluster "$INVITE" "$INVITE2"
```

`cluster-web-up.sh` does five things:

1. **Packs the app with its web UI as the package's frontend.** the scripts build the UI (Vite, a local target), and
   `meroctl app pack logic/ --frontend` packs it into a signed `.mpk`
   (`com.calimero.mero-support`, signed with the development key). The script then creates an
   instance of the package in Acme and turns bytes egress on. The cluster serves the console
   from the package's own origin, `http://{label}.localhost:2501/`, under the node's content
   security policy.
2. **Serves the widget on `http://localhost:5173`.** That is one of the dev cluster's
   `--origins`, so the node answers the widget's CORS requests. On a real deployment it is your
   support subdomain, registered with `meroctl package origins add`. A served frontend carries
   `frame-ancestors 'self'`, so another site cannot frame it.
3. **Serves the console on `http://localhost:3000` too,** for passkeys (see the findings below).
4. **Makes a public link and sets the identity secret.**
5. **Runs the demo website on `http://127.0.0.1:8090`** (`scripts/site_server.py`).

```
  ok  an invited agent signs up in the console with a passkey (attested, sealed: mero-js)
  ok  and the desk knows them by the name they gave
  ok  and the organization's member metadata holds it, for other apps
  ok  the agent publishes a help-center article
  ok  the widget reaches the desk as a visitor through the public link, and shows the agent online
  ok  the help center finds the article
  ok  and suggests it while the customer writes
  ok  the customer starts a chat and attaches a screenshot
  ok  the agent opens it: suggested answer, and the screenshot
  ok  a second agent: each sees who else has it open and who is writing a note (presence, no log writes)
  ok  the agent sees the customer typing
  ok  the customer sees "Dee is typing"
  ok  the reply reaches the widget; the customer downloads the agent's file (a streamed view, bytes egress on)
  ok  solved and rated
  ok  an admin makes a public link and embed code (passkey step-up)
  ok  the cluster serves the same console from the signed package, under its content security policy
all passed
```

With `--role member`, the step-up line reads "a member (not an admin) sees settings read-only";
that run passes too.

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
| **No "any word" search** (#26), **frontends cannot be framed** (#28). | Search left core altogether, which supersedes #26; #28 is open. | The desk's own index; a separately hosted widget. |
| A cluster account is an opaque id. | | Agents set a display name; customers never see an account id. |

Visitors' `vis1` credentials, from the Python client's pure-Python Ed25519 and from mero-js in
the browser, are accepted as they are. `meroctl proxy` passes a request's own `Authorization`
through unchanged, so a visitor's credential travels through any proxy.
