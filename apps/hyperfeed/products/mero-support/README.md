# Hyperfeed Support

A confidential help desk for your website, in the style of Intercom or Zendesk: live chat,
tickets and a help center, with one difference. The conversations live inside attested Calimero
nodes, so the host never reads your customers' messages. A component app (Calimero 1.0) on
`calimero-sdk`, its frontend on mero-js `CalimeroClient` through `@calimero-apps/connect`;
package `com.calimero.mero-support`.

- **Customers** use a chat widget on your website. One `<script>` tag adds a launcher button and
  a messenger: search the help center, start a chat or submit a ticket, attach screenshots, see
  when an agent is typing, get replies live, and rate the help they got.
  Customers have no account. Each browser is an anonymous **visitor** with its own key, and sees
  only its own conversations.
- **Agents** use the console: a live inbox, replies and internal notes with attachments,
  suggested answers from the knowledge base, typing indicators, assignment, status, priority,
  tags, saved replies, search, deleting a conversation with its files, customer profiles, first-response targets, business
  hours, a knowledge-base editor, reports and satisfaction, and widget settings.
- **Your website can vouch for signed-in users.** Its server signs the user's id, name and
  email with a secret it shares with the desk, so agents see a *verified* customer with the
  details you signed. Until then agents see what the visitor typed, as not verified.

```
your website (one the desk lists)                the package's host (the cluster)
┌───────────────────────────────┐               ┌────────────────────────────────────────┐
│ <script src=".../app/DESK/    │  iframe  ───▶ │ /app/DESK/widget/frame.html, from the  │
│   widget/widget.js"           │  postMessage  │ signed release: a visitor with its own │
│   data-desk data-link>        │  (pinned)     │ Ed25519 key, through the public link ──┼──┐
└───────────────────────────────┘               └────────────────────────────────────────┘  │
                                                                                             ▼
agents (the organization's members) ── console ─── meroctl proxy / mero-js ──▶  Mero Support    
                                                    attested, sealed            (one instance per company)
```

## What is in here

| Path | What it is |
| --- | --- |
| `logic/` | **The desk** (`calimero:app` component, Rust, `calimero-sdk` at core 1.0.0-rc.48, ahead of the other apps: see [Calimero version](#calimero-version)). Conversations, messages, attachments, tags, customers, knowledge-base articles, uploads and typing state are tables with indexes; search is the desk's own word index (core keeps none since 1.0.0-rc.38). Customer methods are `#[app::public]`: visitors reach only those, and only their own conversations. Agent methods need a member of the organization; settings need an admin. `cargo test`: 16 tests on core's engine and `scenarios/desk.json`, which CI also runs as real accounts on `merod local`. |
| `app/` | **The frontend** (Vite, React and TypeScript, in the productivity apps' design: `@calimero-apps/glass`, `mero-design`, light and dark). `/` is Hyperfeed's front door, where a signed-out agent goes ([Signing in](../../../hyperfeed/README.md#signing-in)); what Support is, is told on Hyperfeed's site, at `/apps/support` ([`apps/hyperfeed/landing`](../../../hyperfeed/landing)); `/app` is the agent console, which the package carries and the cluster serves: on first sign-in a welcome panel creates the organization and its first desk (or opens a desk you have, or connects an organization from another app), then the inbox views with live counts, the conversation and its details (suggested answers, customer, tags), presence and live updates, the knowledge base, reports, settings with the embed code, and the agents page with invites (`src/pages/app`, `src/desk`). Old `console/index.html#/…` links land on `public/console/`, which sends them to the same place under `/app`. `widget/frame.*` is the messenger inside the website widget's iframe, and `public/widget/widget.js` the loader a website includes; the release marks both (`frontend-embed = ["widget/*"]`) as pages the desk's websites may frame ([The widget on your website](#the-widget-on-your-website)). `src/shared/backend.js` is how both reach the desk: the console's own signed-in client on a cluster (`agentBackendFor`), the visitor's public link in the widget, or the devserver in a `build:devserver` build, where the console signs in as a development account. `src/session.ts` signs agents in with a passkey and shows the node shield (`@calimero-apps/passkey`, the fleet's gate in `nodeShield.gate.test.tsx`). |
| `demo-site/` | **A demo company website** ("Acme Backups") that embeds the widget from another origin and has a "Sign in" to show identity verification. |
| `devserver/` | **A stand-in for a cluster**, for working on the desk with no node: the real component on the SDK's test harness behind the node's routes (intents, views, byte-body calls, streamed views, events, presence), public links (with `maxBodyBytes`, listed and changed in place) and `vis1` credentials checked as a node checks them, the devserver build of `app/` and the demo website. It is a cluster on version 1.0.13: for visitors, a visitor's `/events` carries the events addressed to its key, presence goes both ways (a visitor's entry, an agent's entry addressed `to` a visitor), and a byte body goes through a link that takes one; for the widget, the desk's websites (`/apps/{app}/embed-sites`), its well-known file, and the marked `widget/*` on the desk's route under the node's policy with `frame-ancestors` for those websites. `--no-visitor-features` refuses all of it `409 FEATURE_NOT_ACTIVE`, as below 1.0.3, `--no-embed-sites` only the websites, as below 1.0.13, to try the fallbacks. No attestation, no sealing: keep it on loopback. Not built by CI; `cargo test` runs its own tests. |
| `client/` | `mero_support.py`, a Python client for agents and visitors (standard library only; `ed25519.py` signs visitor proofs). |
| `scripts/` | `test-all.sh` (the contract's and the devserver's tests, an HTTP end to end on the devserver and on one standing in for a cluster below 1.0.3, and a Chromium run); `seed_demo.py`; for a real cluster `cluster-up.sh`, `cluster_e2e.py`, `cluster-web-up.sh`, `cluster-browser-test.cjs` and `site_server.py` ([docs/cluster.md](docs/cluster.md)). |
| `docs/` | The design document (PDF), `screens/` (the console's screenshots), [cluster.md](docs/cluster.md) (running on real nodes, browser included), [core-feedback.md](docs/core-feedback.md) (issues for core, with their status on 1.0.0-rc.47). |

## Develop

As every app here (the repository's README, "Working in here"):

```sh
cargo test --manifest-path apps/hyperfeed/products/mero-support/logic/Cargo.toml   # TestApp harness + scenarios
scripts/component-build.sh apps/hyperfeed/products/mero-support/logic               # component + res/abi.json
pnpm -F mero-support build                                        # the frontend the package carries
pnpm merod-local e2e mero-support                                 # the scenarios on merod local
```

### Without a cluster: the devserver

For the whole loop (website, widget, console) on one machine, with no node. You need Rust
with `wasm32-wasip2`, Python 3.8+ and a browser; the first build takes a few minutes.

```sh
cd apps/hyperfeed/products/mero-support
pnpm -F mero-support build:devserver           # the frontend, pointed at the devserver (app/dist-devserver)
cd devserver && cargo run --release            # desk "acme"; agents: owner, ada (admin), bob, cy
python3 ../scripts/seed_demo.py                # in another terminal: a public link, the widget's look, five customers
```

- **The website:** http://127.0.0.1:8080/. Click the chat button in the corner: search the help
  center, or write (articles are suggested as you type) and attach a screenshot with the
  paperclip. Use "Sign in as Jane" to see identity verification, and "Sign out" to see the
  widget start afresh.
- **The agent console:** http://127.0.0.1:7878/. Sign in as one of the development accounts,
  switch *Available* on in the top bar to get new chats, then answer from the inbox. The widget
  shows the reply as it is sent (its event stream) and "Bob is typing" while you write (presence
  addressed to that customer); solve it and the customer is asked for a rating. Next to each
  conversation are suggested answers from the knowledge base ("Use as draft", "Send the
  article"). The *Knowledge base* page edits the articles, and *Settings* holds business hours
  and the public links. Run the devserver with `--no-visitor-features` to see the widget's
  fallbacks instead (polling, typing through the desk, files in pieces). A desk's links from
  before this devserver kept `maxBodyBytes` take no bodies: give them uploads in Settings.

To put the widget on another page, open Settings in the console as ada (an admin): list the
page's origin under "Websites that show the widget" (`seed_demo.py` lists the demo website's,
`http://127.0.0.1:8080`; the devserver, unlike a node, takes a loopback origin over plain HTTP),
then "Create a public link and embed code":

```html
<script src="http://127.0.0.1:7878/app/acme/widget/widget.js" data-desk="acme" data-link="TOKEN" async></script>
<script>
  // Optional: vouch for a signed-in user, with what your server signed (below).
  MeroSupport.identify({ userId: "user-7", name: "Jane Cooper", email: "jane@example.com", expires: 1800000600, hash: "…" });
  // And when they sign out of your website:
  MeroSupport.logout();
</script>
```

Your server signs the user's id, name and email and a time the signature expires (Unix seconds, at
most a day ahead; ten minutes is plenty, as the page signs in on each load), one per line, with the
secret set under Settings, Identity verification. In Node.js:

```js
import { createHmac } from "node:crypto";

const expires = Math.floor(Date.now() / 1000) + 600;
const text = [userId, name, email, expires].join("\n");
const hash = createHmac("sha256", SECRET).update(text).digest("hex");
```

Hand the page exactly the values you signed. None may hold a line break; the email is required, the
name may be empty. `client/mero_support.py` has the same in Python (`signed_identity`).

- `MeroSupport.logout()` forgets this browser's visitor: the widget starts afresh, with none of their
  conversations on the page, in every tab. Those stay with the desk; the customer no longer sees them
  in this browser.
- `identify` for another user than the browser's visitor already is does the same first, so each user
  of your website has a visitor and conversations of their own.

Run the devserver with `--no-embed-sites` to see a desk on a cluster below 1.0.13 instead (the list
is refused, and the embed code loads `/widget/widget.js`, the widget's own host), or with
`--no-embedding` for an organization that switched embedding off.

## The widget on your website

The widget's frame is a page of the desk's signed package. The release marks `widget/*` (the
frame, `widget/frame.html`, and its loader, `widget/widget.js`) as pages other websites may frame
(`frontend-embed` in `logic/Cargo.toml`), and the desk's owner or an admin lists the websites
that show it, in Settings ("Websites that show the widget": `PUT /apps/{app}/embed-sites` with a
passkey; each `https://` and a domain name, `https://*.example.com` for every subdomain, at most
16). While the organization allows embedding, the node serves those two files on the desk's own
route of the package's host, `https://{label}.{apps domain}/app/{desk}/widget/…`, with
`frame-ancestors 'self'` and the listed websites; the frame's scripts and styles load from the
release by redirect ([Pages other websites may frame](https://calimero-network.github.io/core/build/guides/frontends/#pages-other-websites-may-frame)).
Any other website's browser refuses to show the frame.

- **The embed code** Settings makes then loads `https://{label}.{apps domain}/app/{desk}/widget/widget.js`.
  The loader sees it was loaded from the desk's route (or from a release on a `{label}` host) and
  frames `/app/{desk}/widget/frame.html` on the same host; its public shape (`data-desk`,
  `data-link`, `MeroSupport.open`, `.close`, `.identify`, `.logout`) is the same on either.
- **The frame talks only to the website that frames it.** It reads the desk's websites from the
  node (`/app/{desk}/.well-known/calimero.json`'s `embedSites`, same origin), acts on a message
  only from its own parent window on a listed origin (the loader's first message, `hello`, names
  it), and posts to that origin alone. It never reads a website from its URL.
- **Fallback, below cluster version 1.0.13.** The node refuses the list (`409
  FEATURE_NOT_ACTIVE`; a node without the route `404` or `405`) and frames nothing from the
  package, so Settings say the cluster needs to be newer and the embed code keeps loading the
  widget from its own host, exactly as before: `VITE_SUPPORT_WIDGET_ORIGIN` names that host when
  the node serves the console ([docs/cluster.md](docs/cluster.md)), and the loader frames
  `frame.html` beside itself, which trusts the website the loader names in its `host` query. The
  same happens while no website is listed or the organization has embedding off (Settings say
  so). An embed code made that way keeps working after the upgrade; make a new one (a new public
  link) to move a website onto the package's frame.
- A framed page's storage is partitioned by the website that frames it, so a customer is a new
  visitor on each website, as before.

## How it works

| Concern | How |
| --- | --- |
| Who is a customer | An anonymous visitor through one of the instance's public links. The widget makes an Ed25519 key per browser (kept in the support origin's storage, not the website's) and signs every request: `Authorization: Bearer vis1.<token>.<key>.<at>.<signature>`. The node lets visitors call only `#[app::public]` methods; the app shows each visitor only the conversations its key started. |
| Who is an agent | A member of the instance's organization (the SDK's `require_member`); admins change settings. On a cluster, agents sign in with passkeys. |
| Internal notes | Messages of kind `note`: returned to agents, filtered out of every customer view. |
| Identity verification | Your server signs `userId`, `name`, `email` and `expires` (HMAC-SHA256 over the four, one per line) with the desk's secret. `identify` checks it in constant time, refuses one past its expiry (`IdentityExpired`), and marks the visitor verified. Every conversation of theirs, earlier ones included, then shows the signed name and email, and search finds them by those; the browser can't change them. Until something is signed, agents see what the visitor typed, marked not verified. A visitor key stays one user's: `identify` for another is refused (`OtherUser`), and the widget makes a new key and asks again. The secret is write-only: `settings` says only whether it is set. |
| Live updates | Agents use the node's event stream and presence. From cluster version 1.0.3 the desk also addresses a `Customer` event (`{id, what}`, `what` being `message`, `status`, `typing` or `deleted`) to the customer's visitor key on every agent reply, status change and agent typing, never for a note ([Events addressed to visitors](https://calimero-network.github.io/core/protocol/reads/#events-addressed-to-visitors)); the release opts in with `[package.metadata.calimero.visitors]` in `logic/Cargo.toml`. The widget follows its `/events` and re-reads the conversation when one arrives, and stops polling. Where the node refuses that stream (a cluster below 1.0.3: `409 FEATURE_NOT_ACTIVE`, or `403 VISITOR_ONLY` on rc.47) the desk's emit is a soft error it ignores, and the widget polls as before: its open conversation every 2 s, its unread count every 15 s when closed. A stream that drops is retried with backoff, polling meanwhile. |
| Attachments | Every attachment is a file of the app; state holds its `BlobRef`, so the node keeps it. Agents upload theirs as the byte body of `uploadFile` (`POST /apps/{app}/methods/uploadFile`, up to 16 MB), and `reply` names it. The widget sends small files inline (base64, 256 KiB a message). From cluster version 1.0.3 a larger one, up to **10 MB**, goes as one byte body to `uploadBody` (`#[app::accepts_body(visitors, max = "10MiB")]`, [Bodies from visitors](https://calimero-network.github.io/core/protocol/blobs/#bodies-from-visitors)), through a public link whose owner set `maxBodyBytes` (the console sets 10 MiB when it makes a link, and makes it without on a cluster that refuses the field; Settings lists the links, shows which take uploads, and gives an existing one 10 MiB in place with "Allow file uploads", `POST /apps/{app}/public-links/{link}`, so a website keeps its embed code); `send` names the upload. Where the node refuses the body (a cluster below 1.0.3, a link made without `maxBodyBytes`: `403`, `409`, `413`), the widget falls back to pieces of 256 KiB, since a call's arguments are at most 512 KiB: `beginUpload`, one `uploadPart` call per piece, then `send` names the upload. The desk writes each piece as a file, and the download streams the pieces back as one (a streamed answer joins up to 1,024 files). Each piece is a log entry carrying its bytes, so this is for screenshots, logs and PDFs, not video; an upload no message took is dropped after an hour (when the next one on the desk starts, whoever began it), and a visitor holds at most three. Downloads are streamed views (`attachment` for agents, `myAttachment` for the customer). The node streams file bytes to a visitor only while the release declares **bytes egress** (`logic/Cargo.toml`) and the desk's owner switches it on (`meroctl app egress APP on`, or Settings in the console); it is off on every new desk. A note's attachments never reach the customer. Only PNG, JPEG, GIF and WebP show inline; everything else downloads. |
| Knowledge base | Articles (title, body, category, published or draft) in the desk's word index. The widget lists and searches published ones (prefix search as you type), and `kbSuggest` finds articles for what a customer is writing before they send it. Customers mark articles helpful or not. |
| Suggested answers | `suggest(id)` takes the customer's latest messages, drops common words, looks each keyword up in the word index (near forms count: "files" finds "file", "restore" finds "restoring"), and ranks articles by keywords matched (title matches count double). This is the provider-free stand-in for AI-drafted replies: no model, no outside service, nothing leaves the nodes. Agents use an article as a draft, or send it as a link the widget opens. |
| Typing and presence | **Agents** follow each other through the node's **presence** channel (in memory, never in the log), as Mero Chat does. Every console announces the conversation it has open and whether its agent is writing a reply or a note. Other agents see "👀 Eli" on the conversation and in the inbox, and "Eli · writing a note", which avoids two agents answering the same customer. **Customers** take part from cluster version 1.0.3 ([Visitors in presence](https://calimero-network.github.io/core/protocol/presence/#visitors)): the widget publishes `{conv, typing}` (agents see it as `visitor:<key>`), and an agent writing a *reply* addresses their entry to that customer's key (`to`), with their display name, so only that customer sees "Bob is typing"; notes are never addressed. Then no typing goes through the log. Below 1.0.3 the node refuses the widget's presence, and a node before 1.0.3 ignores `to`, so a customer's typing and an agent's typing of a reply go through the desk as before: `typing(id)` holds "typing" for 6 s, and clients call it at most every 4 s. The console keeps calling `typing` until it sees the customer's own presence entry, so a customer on the polling widget still sees the agent type. Views return `until` and the client compares it with its own clock, because a view's clock is the app's last entry (see [cluster.md](docs/cluster.md)). |
| Business hours | Per-weekday windows in the desk's UTC offset. Outside them the widget is offline even with an agent available, and says when the desk is back. The widget sends its clock to `widgetInfo`, for the same reason. Customers can still write. |
| Agent names | Names live where Mero Chat and Calimero Home keep them: the organization's **member metadata** (`{ name }`). An agent who signs up in the console writes their name there. The console reads everyone's from there, and copies the agent's own into the desk (`setMyName`) when the desk has none, because customers cannot read the organization and the app cannot see names itself. Customers see that name, or "Support"; a cluster account is an opaque id and is never shown to them. |
| Routing | New chats go round robin to agents who marked themselves available. Tickets start unassigned. |
| Statuses | `open` (waiting for an agent), `pending` (waiting for the customer), `solved`, `closed`. An agent's reply sets `pending` by default; the customer's next message reopens it. |
| First-response targets | Per priority (urgent 15 min, high 1 h, normal 8 h, low 24 h, editable). The inbox shows when a reply is due and flags breaches; reports count them. |
| Abuse | Node limits: the public link's `ratePerMinute` per visitor (the desk's links take 120 to 300), visitors kept to public methods, and each public method's declared `rate`, which since 1.0.0-rc.47 the node enforces as **one budget for every visitor together**, on each node (`429 TOO_MANY_CALLS`); the desk's rates are sized for a whole website's traffic (`start` 120/min, `send` 1,200/min, `typing` and `markRead` 2,400/min). App limits: 20 open conversations per visitor key, and a **desk-wide cap of 30 new conversations a minute** across all nodes. |
| Storage | What visitors store is bounded, and refused `LimitReached` with a sentence the widget shows. **A conversation:** 50 files, 100 MiB of files, 1 MiB of text. **A day** (UTC), all visitors together: 1,000 files, 512 MiB, 32 MiB of text. **The desk:** 10,000 files, 5 GiB, 256 MiB of text. A file counts from when its bytes arrive; one no message took gives its room back when it is dropped. Words still go when only files are full, and agents' replies and files are not counted. Settings show how much room files take. |
| Deleting | Any agent deletes a conversation (the bin in its header, `deleteConversation`): its messages, notes, files, tags and search words go, and the customer's details with their last one; its room is free again. A long one takes several calls, each inside a run's 10,000 writes: the call answers `{done}`, and the client calls until it is. The customer's widget goes back to its home page. |
| Search | The desk keeps its own word index (`Term`): the words of subjects, customers, every message (notes included) and articles, each a row keyed by the word, so a prefix is a range read in key order. Agents' search finds conversations holding every word, the last as a prefix. Core removed its full-text search in 1.0.0-rc.38 (it moved to Confidential Docs, a separate store this desk cannot reach). |
| Reports | Open, pending and solved counts, new per day, median first reply and resolution, satisfaction, SLA breaches, load per agent. |

## Tests

CI runs the contract's (`components.yml`: fmt, clippy on the host and on `wasm32-wasip2`,
`cargo test`, the ABI, a dev-signed pack, the scenarios on `merod local`) and the frontend's
(`ci.yml`: lint, typecheck, test, build). The rest runs by hand:

```sh
apps/hyperfeed/products/mero-support/scripts/test-all.sh          # devserver: the contract's and its own tests, the HTTP end to end (twice), Chromium
```

| Suite | Checks |
| --- | --- |
| `cd logic && cargo test` | 27 tests on the real engine. **Chats and tickets:** the whole chat loop, notes never reaching customers, one visitor never seeing another's conversation, visitors kept off agent methods, guests not agents, tickets needing a subject and email, rating only after solving. **Identity:** each signed detail and the expiry, the signed name and email on every conversation and in search, one user per visitor key, the write-only secret. **Limits:** files and text per conversation, files per day, uploads nobody sent, deleting a conversation with its files, a long one in steps. **Desk:** round robin, search, tags, stats, the per-visitor and desk-wide caps, admin-only settings. **Business hours** (with the view clock), **the knowledge base and suggested answers**, **attachments** (inline files written by the desk, large files in pieces, agents' byte-body uploads, streamed downloads, bytes egress for visitors, limits, notes), **visitor byte bodies** (`uploadBody`: own conversation only, the 10 MiB cap, refused by a method without `accepts_body(visitors)`), **events addressed to the customer** (replies, status and agent typing reach their key only, notes never) and **typing**. |
| `devserver/`: `cargo test` | 7 tests of what it models of a node: who sees a presence entry (a visitor only members' entries addressed to it), `to` checked as a node checks it, a link's `maxBodyBytes` (403 for none, 413 past it, 400 past 16 MiB), the links' listing shape, a desk's websites checked as a node checks them, `frame-ancestors` only on the marked pages of the desk's route (and the well-known file's `embedSites`), and that the pages it marks are `logic/Cargo.toml`'s `frontend-embed`. |
| `scripts/e2e.py` | 81 checks over HTTP against a devserver, as a website and agents use it, cluster version 1.0.3's visitor features and 1.0.13's framing included: the desk's websites (an admin's only, checked as a node checks them: `*`, `http://`, a port, a path, 17 of them, one twice), its well-known file's `embedSites`, the widget's frame and loader on the desk's route with `frame-ancestors` for them and the node's policy, the widget's own host unchanged, an empty list framing nothing; the links listed with their `maxBodyBytes`, an existing link given uploads in place (then a 3 MiB file goes as one body; 403, 404, 400 and 413 refusals), the customer hearing replies and status on `/events` but never the note, and presence both ways. With `VISITOR_FEATURES=0` against `--no-visitor-features`, 63 checks: each of those refused `409`, nothing framed, files in pieces. |
| `scripts/browser-test.cjs` | The loop in Chromium, with no console errors. **Widget:** on the demo website (another origin), framed from the desk's route of the package because the desk lists that website, and answering only it (a website it does not list cannot frame it); help center search and an article; suggestions while typing; a screenshot attached and shown inline; a 600 KB file sent as one byte body (the demo's link takes them); the widget follows its events and presence, as on cluster version 1.0.3. **Agent:** in the console, with suggested answers, the large file downloaded whole, typing on both sides (the agent's through presence addressed to the customer), and a second agent seen through presence ("👀 cy · writing a note"). **Reply:** an article link and a downloaded file reach the widget, the note doesn't; then the rating and a verified customer. **Embed code:** Settings list the website and the code loads the widget from the desk's route; it stays on screen while customers write; an old link without uploads gains them from the list of links. **Signing out** on the website starts the widget afresh, and so does another user signing in. **Deleting** a conversation from the console. **Pages:** reports, knowledge base, settings, and the phone layout. |
| On a real cluster: `scripts/cluster_e2e.py` | 32 checks through `meroctl proxy` with a real public link, every feature included (core rc.48, the visitor features of cluster version 1.0.3 on; a file in pieces is checked explicitly). |
| On a real cluster: `scripts/cluster_visitors.py` | 18 checks of cluster version 1.0.3's visitor features: the customer hears replies and status on `/events`, never the note, another visitor nothing; presence both ways, an agent's entry addressed to one customer only, a visitor addressing no one; a 3 MiB file as one byte body, 413 past 10 MiB, and a link without `maxBodyBytes` taking files in pieces until its owner gives it uploads in place. |
| On a real cluster: `scripts/cluster-browser-test.cjs` | The console and the widget in Chromium through mero-js, from a new account's first visit. **Onboarding:** sign-up with a passkey at the front door, "Create your help desk" (the organization and its desk "Support", a passkey approval), the empty desk's checklist, marked available and a first article from it. **Embed code:** a public link made in Settings with a passkey step-up, pasted into a page on another origin. **Customer:** finds the article, chats; the chat reaches the inbox live. **Both:** typing on both sides, through presence (the widget follows its events and presence, cluster version 1.0.3), the reply reaches the widget, a 400 KB file from the customer goes as one byte body. **A second agent:** invited from the console, signs up from the link, names themselves; both see each other through presence. Also: the console served from the signed package ([docs/cluster.md](docs/cluster.md)). |

## What is not built

- **Email:** notifying customers of replies, and creating tickets from email. It needs a mail
  provider. The design is an `#[app::action]` that sends through an approved outbound host, with
  the provider's key bound as a secret.
- **AI-written replies:** they need a model provider in the same way, through an action with an
  approved outbound host, or a compute run with a model on a job node. The suggested answers
  above are the provider-free part: the desk's own search over its own articles.
- **Not built:** multiple brands per desk, data retention and export, satisfaction surveys by
  email, and visitor attachments over 10 MB (the desk's own cap; core takes 16 MiB).
- **On a development cluster, agents sign in from `http://localhost:3000`,** not from the
  package's own origin: Chromium refuses passkeys there (see [cluster.md](docs/cluster.md)).
- **The devserver is not a cluster:** one process, no attestation, development accounts.

## Calimero version

`logic/` and `devserver/` pin core at release `1.0.0-rc.48`, ahead of `component-core-tag`
(1.0.0-rc.47), through `component-core-ahead` in the root `Cargo.toml`, with
`min-runtime-version` raised to it, for the visitor events, presence and byte bodies that are
active from cluster version 1.0.3. A component built there imports `calimero:app` 1.1.1, which an
rc.47 node refuses at install, and `meroctl` rc.47 drops the release's `visitors` opt-ins when it
packs; so the desk builds, packs and runs with rc.48's `merod` and `meroctl`
([docs/cluster.md](docs/cluster.md)). The frontend keeps mero-js from the workspace catalog
(`catalog:component`, rc.47), as the shared `@calimero-apps/*` packages it builds with do; rc.47
already has what it needs (`useVisitor`'s `events`, `presenceStream`, `callWithBody`).
[docs/cluster.md](docs/cluster.md) lists what moving from rc.37 to rc.47 changed in the desk.
