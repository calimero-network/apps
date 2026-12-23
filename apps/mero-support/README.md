# Mero Support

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
  tags, saved replies, search, customer profiles, first-response targets, business
  hours, a knowledge-base editor, reports and satisfaction, and widget settings.
- **Your website can vouch for signed-in users.** Its server signs the user's id with a secret
  only the desk holds, so agents see a *verified* customer with the right name and email.

```
your website (any origin)                        support origin (the cluster)
┌───────────────────────────────┐               ┌────────────────────────────────────────┐
│ <script src=".../widget.js"   │  iframe  ───▶ │ widget: a visitor with its own Ed25519 │
│   data-desk data-link>        │  postMessage  │ key, through the desk's public link ───┼──┐
└───────────────────────────────┘               └────────────────────────────────────────┘  │
                                                                                             ▼
agents (the organization's members) ── console ─── meroctl proxy / mero-js ──▶  Mero Support    
                                                    attested, sealed            (one instance per company)
```

## What is in here

| Path | What it is |
| --- | --- |
| `logic/` | **The desk** (`calimero:app` component, Rust, `calimero-sdk` at `component-core-tag`). Conversations, messages, attachments, tags, customers, knowledge-base articles, uploads and typing state are tables with indexes; search is the desk's own word index (core keeps none since 1.0.0-rc.38). Customer methods are `#[app::public]`: visitors reach only those, and only their own conversations. Agent methods need a member of the organization; settings need an admin. `cargo test`: 14 tests on core's engine and `scenarios/desk.json`, which CI also runs as real accounts on `merod local`. |
| `app/` | **The frontend** (Vite, plain JavaScript; the pure helpers are TypeScript, `src/shared/util.ts`, with tests). `console/` is the agent console, which the package carries and the cluster serves: inbox views, conversation and customer panes, suggested answers, presence, live updates, the knowledge base, reports, settings, embed code. `widget/frame.*` is the messenger inside the website widget's iframe, and `public/widget/widget.js` the loader a website includes. `src/shared/backend.js` is how both reach the desk: `@calimero-apps/connect` (a local cluster under `vite`, Calimero Cloud in a production build, the serving cluster on a served page), or the devserver in a `build:devserver` build. `src/shared/session.ts` connects, shows the node shield (`@calimero-apps/passkey`, the fleet's gate in `nodeShield.gate.test.ts`) and keeps an agent's session in `SessionStore`. |
| `demo-site/` | **A demo company website** ("Acme Backups") that embeds the widget from another origin and has a "Sign in" to show identity verification. |
| `devserver/` | **A stand-in for a cluster**, for working on the desk with no node: the real component on the SDK's test harness behind the node's routes (intents, views, byte-body calls, streamed views, events, presence), public links and `vis1` credentials checked as a node checks them, the devserver build of `app/` and the demo website. No attestation, no sealing: keep it on loopback. Not built by CI. |
| `client/` | `mero_support.py`, a Python client for agents and visitors (standard library only; `ed25519.py` signs visitor proofs). |
| `scripts/` | `test-all.sh` (the contract's tests, an HTTP end to end and a Chromium run, on the devserver); `seed_demo.py`; for a real cluster `cluster-up.sh`, `cluster_e2e.py`, `cluster-web-up.sh`, `cluster-browser-test.cjs` and `site_server.py` ([docs/cluster.md](docs/cluster.md)). |
| `docs/` | The design document (PDF), [cluster.md](docs/cluster.md) (running on real nodes, browser included), [core-feedback.md](docs/core-feedback.md) (issues for core, with their status on 1.0.0-rc.47) and `core-patches/`. |

## Develop

As every app here (the repository's README, "Working in here"):

```sh
cargo test --manifest-path apps/mero-support/logic/Cargo.toml   # TestApp harness + scenarios
scripts/component-build.sh apps/mero-support/logic               # component + res/abi.json
pnpm -F mero-support build                                        # the frontend the package carries
pnpm merod-local e2e mero-support                                 # the scenarios on merod local
```

### Without a cluster: the devserver

For the whole loop (website, widget, console) on one machine, with no node. You need Rust
with `wasm32-wasip2`, Python 3.8+ and a browser; the first build takes a few minutes.

```sh
cd apps/mero-support
pnpm -F mero-support build:devserver           # the frontend, pointed at the devserver (app/dist-devserver)
cd devserver && cargo run --release            # desk "acme"; agents: owner, ada (admin), bob, cy
python3 ../scripts/seed_demo.py                # in another terminal: a public link, the widget's look, five customers
```

- **The website:** http://127.0.0.1:8080/. Click the chat button in the corner: search the help
  center, or write (articles are suggested as you type) and attach a screenshot with the
  paperclip. Use "Sign in as Jane" to see identity verification.
- **The agent console:** http://127.0.0.1:7878/console/. Pick an agent at the top right, tick
  *Available* to get new chats, then answer from the inbox. The widget shows the reply within
  two seconds; solve it and the customer is asked for a rating. Next to each conversation are
  suggested answers from the knowledge base ("Use as draft", "Send the article"). The
  *Knowledge base* page edits the articles, and *Settings* holds business hours.

To put the widget on another page, open Settings in the console as ada (an admin) and use
"Create a public link and embed code":

```html
<script src="http://127.0.0.1:7878/widget/widget.js" data-desk="acme" data-link="TOKEN" async></script>
<script>
  // Optional: vouch for a signed-in user. Your server computes the hash: HMAC-SHA256(secret, userId), hex.
  MeroSupport.identify({ userId: "user-7", name: "Jane Cooper", email: "jane@example.com", hash: "…" });
</script>
```

## How it works

| Concern | How |
| --- | --- |
| Who is a customer | An anonymous visitor through one of the instance's public links. The widget makes an Ed25519 key per browser (kept in the support origin's storage, not the website's) and signs every request: `Authorization: Bearer vis1.<token>.<key>.<at>.<signature>`. The node lets visitors call only `#[app::public]` methods; the app shows each visitor only the conversations its key started. |
| Who is an agent | A member of the instance's organization (the SDK's `require_member`); admins change settings. On a cluster, agents sign in with passkeys. |
| Internal notes | Messages of kind `note`: returned to agents, filtered out of every customer view. |
| Identity verification | Your server signs `userId` with the desk's secret. `identify` checks the HMAC in constant time and marks the visitor verified; a verified customer's name and email can't be changed from the browser. The secret is write-only: `settings` says only whether it is set. |
| Live updates | Agents use the node's event stream (events go to the organization only) and presence. Visitors cannot use the event route (the node refuses `/events` to a visitor, live-view watches included), so the widget polls its open conversation every 2 s, and its unread count every 15 s when closed. |
| Attachments | Every attachment is a file of the app; state holds its `BlobRef`, so the node keeps it. Agents upload theirs as the byte body of `uploadFile` (`POST /apps/{app}/methods/uploadFile`, up to 16 MB), and `reply` names it. The node takes no byte body from a visitor, and a call's arguments are at most 512 KiB. So the widget sends small files inline (base64, 256 KiB a message), and a larger one, up to **10 MB**, in pieces of 256 KiB: `beginUpload`, one `uploadPart` call per piece, then `send` names the upload. The desk writes each piece as a file, and the download streams the pieces back as one (a streamed answer joins up to 1,024 files). Each piece is a log entry carrying its bytes, so this is for screenshots, logs and PDFs, not video; an unfinished upload is dropped after an hour, and a visitor holds at most three. Downloads are streamed views (`attachment` for agents, `myAttachment` for the customer). The node streams file bytes to a visitor only while the release declares **bytes egress** (`logic/Cargo.toml`) and the desk's owner switches it on (`meroctl app egress APP on`, or Settings in the console); it is off on every new desk. A note's attachments never reach the customer. Only PNG, JPEG, GIF and WebP show inline; everything else downloads. |
| Knowledge base | Articles (title, body, category, published or draft) in the desk's word index. The widget lists and searches published ones (prefix search as you type), and `kbSuggest` finds articles for what a customer is writing before they send it. Customers mark articles helpful or not. |
| Suggested answers | `suggest(id)` takes the customer's latest messages, drops common words, looks each keyword up in the word index (near forms count: "files" finds "file", "restore" finds "restoring"), and ranks articles by keywords matched (title matches count double). This is the provider-free stand-in for AI-drafted replies: no model, no outside service, nothing leaves the nodes. Agents use an article as a draft, or send it as a link the widget opens. |
| Typing and presence | **Agents** follow each other through the node's **presence** channel (in memory, never in the log), as Mero Chat does. Every console announces the conversation it has open and whether its agent is writing a reply or a note. Other agents see "👀 Eli" on the conversation and in the inbox, and "Eli · writing a note", which avoids two agents answering the same customer. **Customers** cannot read presence, and visitors cannot publish it. So a customer's typing and an agent's typing of a *reply* still go through the desk: `typing(id)` holds "typing" for 6 s, and clients call it at most every 4 s. Notes never do. Views return `until` and the client compares it with its own clock, because a view's clock is the app's last entry (see [cluster.md](docs/cluster.md)). |
| Business hours | Per-weekday windows in the desk's UTC offset. Outside them the widget is offline even with an agent available, and says when the desk is back. The widget sends its clock to `widgetInfo`, for the same reason. Customers can still write. |
| Agent names | Names live where Mero Chat and Calimero Home keep them: the organization's **member metadata** (`{ name }`). An agent who signs up in the console writes their name there. The console reads everyone's from there, and copies the agent's own into the desk (`setMyName`) when the desk has none, because customers cannot read the organization and the app cannot see names itself. Customers see that name, or "Support"; a cluster account is an opaque id and is never shown to them. |
| Routing | New chats go round robin to agents who marked themselves available. Tickets start unassigned. |
| Statuses | `open` (waiting for an agent), `pending` (waiting for the customer), `solved`, `closed`. An agent's reply sets `pending` by default; the customer's next message reopens it. |
| First-response targets | Per priority (urgent 15 min, high 1 h, normal 8 h, low 24 h, editable). The inbox shows when a reply is due and flags breaches; reports count them. |
| Abuse | Node limits: the public link's `ratePerMinute` per visitor (the desk's links take 120 to 300), visitors kept to public methods, and each public method's declared `rate`, which since 1.0.0-rc.47 the node enforces as **one budget for every visitor together**, on each node (`429 TOO_MANY_CALLS`); the desk's rates are sized for a whole website's traffic (`start` 120/min, `send` 1,200/min, `typing` and `markRead` 2,400/min). App limits: 20 open conversations per visitor key, and a **desk-wide cap of 30 new conversations a minute** across all nodes. |
| Search | The desk keeps its own word index (`Term`): the words of subjects, customers, every message (notes included) and articles, each a row keyed by the word, so a prefix is a range read in key order. Agents' search finds conversations holding every word, the last as a prefix. Core removed its full-text search in 1.0.0-rc.38 (it moved to Confidential Docs, a separate store this desk cannot reach). |
| Reports | Open, pending and solved counts, new per day, median first reply and resolution, satisfaction, SLA breaches, load per agent. |

## Tests

CI runs the contract's (`components.yml`: fmt, clippy on the host and on `wasm32-wasip2`,
`cargo test`, the ABI, a dev-signed pack, the scenarios on `merod local`) and the frontend's
(`ci.yml`: lint, typecheck, test, build). The rest runs by hand:

```sh
apps/mero-support/scripts/test-all.sh          # devserver: the contract's tests, the HTTP end to end, Chromium
```

| Suite | Checks |
| --- | --- |
| `cd app && cargo test` | 14 tests on the real engine. **Chats and tickets:** the whole chat loop, notes never reaching customers, one visitor never seeing another's conversation, visitors kept off agent methods, guests not agents, tickets needing a subject and email, rating only after solving. **Identity:** a forged signature, a correct one, the write-only secret, a verified email that can't be overwritten. **Desk:** round robin, search, tags, stats, the per-visitor and desk-wide caps, admin-only settings. **Business hours** (with the view clock), **the knowledge base and suggested answers**, **attachments** (inline files written by the desk, large files in pieces, agents' byte-body uploads, streamed downloads, bytes egress for visitors, limits, notes) and **typing**. |
| `scripts/e2e.py` | 44 checks over HTTP against a devserver, as a website and agents use it. |
| `scripts/browser-test.cjs` | The loop in Chromium, with no console errors. **Widget:** on the demo website (another origin); help center search and an article; suggestions while typing; a screenshot attached and shown inline; a 600 KB file sent in pieces. **Agent:** in the console, with suggested answers, the large file downloaded whole, typing on both sides, and a second agent seen through presence ("👀 cy · writing a note"). **Reply:** an article link and a downloaded file reach the widget, the note doesn't; then the rating and a verified customer. **Embed code:** stays on screen while customers write. **Pages:** reports, knowledge base, settings, and the phone layout. |
| On a real cluster: `scripts/cluster_e2e.py` | 32 checks through `meroctl proxy` with a real public link, every feature included (1.0.0-rc.47). |
| On a real cluster: `scripts/cluster-browser-test.cjs` | The console and the widget in Chromium through mero-js. **Agent:** signs up with a passkey and an organization invite (their name lands in the org's member metadata), writes an article. **A second agent:** seen through presence. **Customer:** finds the article, chats with an attachment. **Both:** typing on both sides, the agent's file downloaded as a streamed view, a rating. **Admin:** makes a public link with a passkey step-up. Also: the console served from the signed package ([docs/cluster.md](docs/cluster.md)). |

## What is not built

- **Email:** notifying customers of replies, and creating tickets from email. It needs a mail
  provider. The design is an `#[app::action]` that sends through an approved outbound host, with
  the provider's key bound as a secret.
- **AI-written replies:** they need a model provider in the same way, through an action with an
  approved outbound host, or a compute run with a model on a job node. The suggested answers
  above are the provider-free part: the desk's own search over its own articles.
- **Not built:** multiple brands per desk, data retention and export, satisfaction surveys by
  email, and visitor attachments over 10 MB (they would need an upload grant from core).
- **On a development cluster, agents sign in from `http://localhost:3000`,** not from the
  package's own origin: Chromium refuses passkeys there (see [cluster.md](docs/cluster.md)).
- **The devserver is not a cluster:** one process, no attestation, development accounts.

## Calimero version

`logic/` and `devserver/` pin core at `component-core-tag` (1.0.0-rc.47), as every app here;
the frontend takes mero-js from the workspace catalog (`catalog:component`).
[docs/cluster.md](docs/cluster.md) lists what moving from rc.37 to rc.47 changed in the desk.
