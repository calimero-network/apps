# Feedback for core, found building mero support

Eleven issues, each in core's `technical_issue` template, ready to paste. They follow the 18 filed
from the git project, so they are numbered from 19. They were found on `merod` 1.0.0-rc.37 (core
`b3ba7ef1`) and mero-js 1.0.0-rc.37, then checked again on **1.0.0-rc.47** (core `37b7f81c`):

| # | Issue | On 1.0.0-rc.47 |
| --- | --- | --- |
| 19 | A public method's declared rate is not enforced | **Fixed**: one budget for every caller without an account, on each node (`429 TOO_MANY_CALLS`) |
| 20 | In a view, `env::time_now()` is the last entry's time | **Documented**: the protocol chapter, and since [core#6224](https://github.com/calimero-network/core/pull/6224) (`91388e58c`, the release after 1.0.0-rc.47) `time_now()`'s rustdoc, which said "the wall clock". The behaviour stays: views here take the client's clock, or answer the deadline |
| 21 | Passkeys fail on a `merod local` package frontend in Chromium | **Open**. `--rp-id desk.localhost --apps-domain desk.localhost` would suit the browser, but then `meroctl login --dev-passkey` fails with `400 BAD_REGISTRATION: origin does not match` |
| 22 | A served frontend answers a directory path with the entry page | **Fixed** |
| 23 | `meroctl local up` cannot set `--origins` | **Fixed** (`--origins`, `--rp-id`, `--apps-domain`) |
| 24 | Visitors get no live updates | **Fixed on core master** (`b98af2aa3`), shipping in 1.0.3 (cluster version 1.0.3): `Audience::Visitors(keys)`, visitors on `/events` and in presence where the release opts in, a member's presence addressed with `to`. The desk uses them, and polls below 1.0.3 |
| 25 | Visitors cannot upload files | **Fixed on core master** (`b98af2aa3`), shipping in 1.0.3: `#[app::accepts_body(visitors, max = ..)]` through a link with `maxBodyBytes`. The desk's `uploadBody` takes up to 10 MiB in one body, and falls back to pieces of 256 KiB below 1.0.3 or through a link without it |
| 26 | No "any of these words" search | **Superseded**: core removed full-text search (moved to Confidential Docs) |
| 27 | An app cannot learn a caller's name | **Open** in the SDK. The desk follows Mero Chat: names in the organization's member metadata `{ name }`, read by the console |
| 28 | A package's frontend can never be embedded | **Fixed on core master** ([core#6288](https://github.com/calimero-network/core/pull/6288), the release's `frontend.embed`), with the owner's websites still open ([core#6299](https://github.com/calimero-network/core/pull/6299), `PUT /apps/{app}/embed-sites`): cluster version 1.0.13. The desk marks `widget/*` and lists websites in Settings; below 1.0.13 its widget keeps a host of its own |
| 29 | A served frontend can never make a public link | **Fixed** (`createPublicLink` on the consent page) |

---

## 19. `#[app::public(rate = "...")]` is not enforced by the node

### Summary

A public method's declared rate (`#[app::public(rate = "10/min")]`) is recorded in the app's ABI
and shown on the consent page, but the node does not limit calls by it. The only visitor limit
applied is the public link's `ratePerMinute`, per visitor key.

### Impact

- Severity: security (abuse).
- Who hits it: every app that exposes writes to visitors and relies on the declared rate.
- Visitors choose their own keys, so a per-key limit does not stop a flood. A widget's
  `start` method, declared `10/min`, took 12 calls in a few seconds from one key, and any number
  from fresh keys. Apps must build their own global caps in state, which costs a log entry per
  check.

### Steps to reproduce

1. Deploy an app with `#[app::public(rate = "10/min")] pub fn start(...)`, and make a public link.
2. As one visitor, call `start` 12 times within 10 seconds.
3. Actual: all 12 are accepted. Expected: the 11th is refused `429` with `Retry-After`.

### Criteria for resolving

- [ ] The node enforces a public method's declared rate per visitor key and per link, before the
  run, with `429 RATE_LIMITED` and `Retry-After`.
- [ ] Or, if per-method rates are not meant to be enforced: the attribute is removed or
  documented as advisory, and the consent page stops presenting it as a limit.
- [ ] Regression test: a cluster test making N+1 calls inside the window.
- [ ] `cargo fmt --check`, `cargo clippy`, and `cargo test` pass.

---

## 20. In a view, `env::time_now()` is the time of the app's last entry, not the wall clock

### Summary

`calimero_sdk::env::time_now()` is documented as "The wall clock in milliseconds since the epoch.
Logged runs see the entry's timestamp." A view, though, runs with `entry_ts_ms` set to the app
head's `last_ts_ms` (`crates/node/src/node/component.rs`, the view invocation). It sees the time
of the app's last write, however long ago that was. The SDK test harness does the same
(`entry_ts_ms = self.last_entry_ms` for views).

### Impact

- Severity: correctness.
- Who hits it: every app whose views compare anything with "now". A quiet app's views can be
  hours behind.
- Seen in a help desk:
  - "is typing" (expires after 6 s) stayed on until the next write.
  - "within business hours" was judged at the last write's time.
  - "SLA breached" never turned on for an untouched conversation.
- Nothing warns the developer. Tests pass whenever a call runs just before the view.

### Steps to reproduce

1. In a view, return `env::time_now()`.
2. Make a call at T, wait 60 s with no other calls, then call the view.
3. Actual: the view answers T. Expected, per the doc: about T + 60 s. Or the doc says what a view
   sees.

### Criteria for resolving

- [ ] Either views see the node's clock, or a deterministic but current one (for example, the
  read index's time). Or `env::time_now()`'s doc says plainly that a view sees the last entry's
  time, and the SDK offers the request's time as a separate, explicitly untrusted value.
- [ ] The harness matches the node, with a test.
- [ ] `cargo fmt --check`, `cargo clippy`, and `cargo test` pass.

---

## 21. Passkeys fail on a `merod local` package frontend in Chromium (`{label}.localhost` with rp-id `localhost`)

### Summary

`merod local` (and so `meroctl local up`) serves package frontends under
`--apps-domain localhost`, with `--rp-id localhost`. From
`http://{label}.localhost:2501/`, mero-js's `signUp` and `signIn` fail in Chromium:
`SecurityError: The relying party ID is not a registrable domain suffix of, nor equal to the
current domain. Subsequently, an attempt to fetch the .well-known/webauthn resource of the
claimed RP ID failed.`

### Impact

- Severity: developer experience.
- Who hits it: every developer of an app with a frontend.
- The documented development loop for a packaged frontend ("Ship a frontend": served from the
  `.mpk`, sign in with mero-js passkeys) cannot sign anyone in on a local cluster in Chrome or
  Edge, so a package-bound session cannot be tried locally.
- The `merod` reference states that `--apps-domain` must be the rp-id or a subdomain of it. That
  holds here, yet browsers refuse it.

### Steps to reproduce

1. `meroctl local up --local`, then pack an app with `--frontend` and create an instance.
2. Open `http://{label}.localhost:2501/{version}/` in Chromium. Call
   `client.signUp(browserPasskey(), "x")`, with a platform or virtual authenticator.
3. Actual: `SecurityError` as above. Expected: a passkey and a package-bound session.

### Criteria for resolving

- [ ] A local cluster's package frontend can run a passkey ceremony in Chromium. For example:
  the node serves `/.well-known/webauthn` (related origins) for its rp-id, or `merod local` uses
  an rp-id and apps domain browsers accept (such as a `*.localtest.me`-style name), or the
  frontend host also answers on `localhost:{port}/apps/{label}/`.
- [ ] `merod local`'s documentation states what works and what does not.
- [ ] A Playwright check (virtual authenticator) of sign-up from a served frontend.

---

## 22. A served frontend answers a directory path with the entry page

### Summary

`/{version}/console/` on a package host serves the package's entry page, not
`console/index.html`. It falls under "any other path under the version is the entry, for
client-side routes" (`crates/node/src/app_host.rs`). A multi-page frontend whose entry redirects
to `console/` therefore loops forever (`/console/console/console/...`).

### Impact

- Severity: cosmetic to blocking.
- Who hits it: multi-page frontends, and any static build that links to directories (the default
  in most static site generators).
- The page that loads is not the one the link names, and nothing says so.

### Steps to reproduce

1. Pack a frontend with `index.html` (`<meta http-equiv="refresh" content="0; url=console/">`)
   and `console/index.html`.
2. Open the package host.
3. Actual: the URL grows by `console/` on every hop, forever. Expected: `console/` serves
   `console/index.html`.

### Criteria for resolving

- [ ] A path ending in `/` serves that directory's `index.html` when the frontend has one, and
  falls back to the entry only otherwise.
- [ ] Regression test in `app_host`'s tests.
- [ ] `cargo fmt --check`, `cargo clippy`, and `cargo test` pass.

---

## 23. `meroctl local up` cannot set the cluster's `--origins` (or rp-id / apps domain)

### Summary

`merod local` takes `--origins URL,...`, but `meroctl local up` exposes no such flag (its options
are `--nodes`, `--base-port`, `--dir`, `--fresh`, `--local`, `--image` and `--registry-url`). A
development cluster therefore accepts CORS and passkey ceremonies only from the defaults,
`http://localhost:3000` and `http://localhost:5173`.

### Impact

- Severity: developer experience.
- A frontend or embeddable widget developed on another port cannot reach a `meroctl local up`
  cluster from the browser, and the only way out is registering a package origin with a passkey,
  which needs a packaged app first.

### Steps to reproduce

1. `meroctl local up --local`.
2. Serve a page on `http://localhost:8080` that calls a node with mero-js.
3. Actual: the browser blocks the request (no `Access-Control-Allow-Origin`), and there is no
   `meroctl local up --origins`. Expected: a way to pass the origins (and the rp-id and apps
   domain) through to `merod local`.

### Criteria for resolving

- [ ] `meroctl local up` accepts `--origins` (and passes it to `merod local`, locally and in the
  image), remembered in `--dir` across restarts.
- [ ] `meroctl local up --help` and the meroctl docs list the default origins.
- [ ] A test that a cluster started with `--origins http://localhost:8080` answers CORS for it.

---

## 24. Visitors get no live updates: the event stream and presence refuse them

### Summary

A visitor (`Bearer vis1...`) is refused `403 VISITOR_ONLY` on every route but calls and views:
`GET /apps/{app}/events`, `GET /apps/{app}/presence/stream` and `POST /apps/{app}/presence`
included. An app has no way to push anything to a signed-out user.

### Impact

- Severity: performance and cost; every app with a public live surface (support chat, live
  comments, order tracking).
- A support widget polls its open conversation every 2 s per visitor, a strong view each time:
  1,000 open widgets make 500 views a second on the app's leader.
- "Is typing" from a visitor must be a logged call (a Raft entry every few seconds per typist),
  because presence refuses visitors.

### Steps to reproduce

1. Make a public link and a visitor credential (mero-js `useVisitor`).
2. As that visitor, open `GET /apps/{app}/events`, or `POST /apps/{app}/presence`.
3. Actual: `403 VISITOR_ONLY`. Expected: a visitor can receive events the app addresses to it,
   and publish presence the app allows.

### Criteria for resolving

- [ ] An app can emit an event to one visitor (e.g. `Audience::Visitor(key)`), and a visitor can
  stream only the events addressed to it.
- [ ] An app can opt visitors into presence, bounded like other presence authors.
- [ ] Both off for apps that do not opt in; the node's stream limits count visitors.
- [ ] Cluster tests: a visitor receives its own event and not another visitor's.

---

## 25. Visitors cannot upload files: an app has no upload grant to hand out

### Summary

Visitors may not send a byte body (`403`). Downloads have a way for them (a streamed view, under
bytes egress); uploads have none, so the only way for a visitor to give an app a file is base64
in a call's arguments: at most 512 KiB of arguments, about 380 KiB of file, and the bytes go
through the log entry.

### Impact

- Severity: missing capability; any app taking files from signed-out users (support
  attachments, job applications, forms).
- A help desk caps widget attachments at 256 KiB a message, which rules out most phone
  screenshots and every PDF of note.

### Steps to reproduce

1. As a visitor, `POST /apps/{app}/methods/{method}` with a 2 MB image as the byte body, to an
   `#[app::accepts_body]` `#[app::public]` method.
2. Actual: `403 FORBIDDEN`; the alternative is a call with the bytes in its arguments, refused
   `413 ARGS_TOO_LARGE` above 512 KiB.
3. Expected: the app can authorize one bounded upload for this visitor.

### Criteria for resolving

- [ ] An SDK call (e.g. `files::upload_grant(max_bytes, mime_allow, ttl)`) from a public method
  returns a single-use grant; the visitor uploads with it, and the app references the file.
- [ ] Bounded: size, count per grant, expiry, and the link's rate.
- [ ] Cluster test: a visitor uploads 5 MB with a grant; without one, or over the size, it is
  refused.

---

## 26. Full-text search has no "any of these words" mode

### Summary

`SearchMode` offered `Words` (every word must occur), `Prefix`, `Substring` and `Fuzzy`, none
matching documents that hold *some* of the query's words ranked by BM25. (Superseded in
1.0.0-rc.38, when core removed full-text search; kept for the record.)

### Impact

- Severity: performance and developer experience; every "related" or "suggested" lookup from
  free text.
- Suggesting help articles from a customer's message found nothing with `Words`, so the desk
  ran one search per keyword and merged the scores by hand.

### Steps to reproduce

1. A table with `search = ["title", "body"]` and an article titled "Reset your password".
2. In a view, `articles.search("my password reset email never came", SearchOpts::default())`.
3. Actual: no hits. Expected (in an "any" mode): the article, ranked first.

### Criteria for resolving

- [ ] `SearchMode::Any`, BM25-ranked, in the SDK, the host and the harness.

---

## 27. An app cannot learn a caller's name: accounts reach it only as opaque ids

### Summary

`env::caller()` gives `Caller::Account(id)`, an opaque account id, and the SDK has no way to read
the name the person gave at sign-up or in the organization. Any app that shows people to each
other must ask everyone to type a name again and keep its own profile table.

### Impact

- Severity: developer experience and product polish; every collaborative app.
- A help desk's widget said "MMOcSJ06nr4w3ONJxFl7cmZRPuVl7bjtHRJhXyMW7q0 is helping you" until
  the app added its own `setMyName`.

### Steps to reproduce

1. Sign up with `client.signUp(passkey, "Dee")` and join an organization.
2. In an app method, look for the caller's name.
3. Actual: only the account id. Expected: "Dee".

### Criteria for resolving

- [ ] An SDK call (e.g. `env::caller_name()`) backed by the system state at the run's read,
  within what the organization already shows its members.
- [ ] Defined for visitors (none), API keys and outside accounts; harness support and a test.

---

## 28. A package's frontend can never be embedded on another site (`frame-ancestors 'self'` is fixed)

### Summary

Every file a package host serves carries `frame-ancestors 'self'` (`CSP_HEAD`,
`crates/node/src/app_host.rs`), and a package cannot relax it for part of its frontend. An
embeddable widget cannot be served from the signed `.mpk`: it must be hosted elsewhere and that
origin registered, which loses "the page is exactly what the publisher signed" for the most
exposed part of the app.

### Impact

- Severity: missing capability, with a security cost; every app meant to be embedded on
  customers' websites.

### Steps to reproduce

1. Pack a frontend with `widget/frame.html` and install it.
2. On another site, `<iframe src="http://{label}.localhost:2501/{version}/widget/frame.html">`.
3. Actual: the browser refuses to frame it. Expected: the publisher can declare that path
   embeddable.

### Criteria for resolving

- [ ] The manifest can declare frameable paths (e.g. `frontend.embeddable: ["widget/*"]`),
  served with `frame-ancestors *` or a declared list; the rest keeps `'self'`.
- [ ] `meroctl app pack` checks the field; docs in "Ship a frontend"; a test in `app_host`.

---

## 29. A frontend the cluster serves can never make a public link

### Summary

`POST /apps/{app}/public-links` needs a passkey session not bound to an app's frontend, so a
package-bound session gets `403`, and the consent page had no kind for public links. An admin
using the app's own served console could not create the link its widget needs. (Fixed in
1.0.0-rc.47: `createPublicLink` and `revokePublicLink` on the consent page.)

### Criteria for resolving

- [ ] Consent kinds `createPublicLink` and `revokePublicLink`, scoped to instances of the
  frontend's package; a mero-js builder; the token handed back once.
