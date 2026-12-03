# Sylence pricing: Free and Cloud AI credits

Internal. How Sylence charges for Cloud AI, why the numbers are what they are, and
what Calimero Cloud must provide before the feature can be turned on for real.

## Plans

| | Free | Cloud AI credits |
|---|---|---|
| What runs | Local models on the laptop: speech to text, Smart notes, people insights | Same, plus Cloud AI (`analyzeWithAi`): summary, key points, action items, people insights |
| Price | $0, unlimited | Prepaid packs: $10, $25, $50 |
| Renewal | none | none: no subscription |
| When it runs out | n/a | Cloud AI stops before anything is sent; local models keep working |

Policy, as the landing page states it:

- **No subscription.** People pay only when they buy a pack. Nothing renews, so there
  is no monthly drain on either side.
- **Credits never expire.** Simple to explain, and expiry would mostly create support
  tickets at this price point. Revisit only if unspent balances become a liability on
  the books.
- **A failed run is refunded** in full, automatically (see metering below).
- **1 credit = $0.01** of list value.

## What a Cloud AI run costs us

### Provider price

The model is `Qwen/Qwen3.6-35B-A3B-FP8` (`DEFAULT_AI_MODEL` in
`app/src/lib/analyzeWith.ts`), served by the Cloud AI provider. Its published list
price, checked 2026-12-03 [^src]:

| | per 1M tokens |
|---|---|
| Input | $0.17 |
| Output | $1.10 |
| Cached input | $0.056 (not counted below) |

Context window 262,144 tokens; at most 8,192 output tokens.

### Tokens per run

From `logic/src/ai.rs` and `analyze_with_ai` in `logic/src/lib.rs`, one run is
**one request per person** (up to 50) **plus one summary request**:

- Summary request: the summary instructions (~800 tokens) plus the whole transcript,
  shortened to at most `MAX_AI_TEXT` = 48 KB.
- Person request: the person instructions (~550 tokens) plus that person's lines, each
  person also capped at 48 KB. Together the people's lines are about one more copy of
  the transcript.
- Every answer is capped at `MAX_AI_ANSWER_TOKENS` = 1,500 tokens (any reasoning the
  model writes counts against this cap).

Assumptions: speech at ~150 words a minute gives ~870 bytes of `Speaker: text` lines a
minute; English at ~4 bytes a token. So a 30-minute transcript is ~26 KB (~6.5k
tokens), and anything over ~56 minutes hits the 48 KB cap (~12.3k tokens).
"Typical" assumes answers of 700 tokens; "worst" assumes every answer uses the full
1,500. "Dense" also assumes 3 bytes a token (non-English text), so the 48 KB cap holds
more tokens.

| Meeting | Input tokens | Typical | Worst | Dense, worst |
|---|---|---|---|---|
| 15 min, 2 people | 8.5k | $0.0037 | $0.0064 | $0.0068 |
| 30 min, 2 people | 15.0k | $0.0049 | $0.0075 | $0.0082 |
| 30 min, 4 people | 16.1k | $0.0066 | $0.0110 | $0.0117 |
| 30 min, 6 people | 17.2k | $0.0083 | $0.0145 | $0.0152 |
| 60 min, 2 people | 27.3k | $0.0069 | $0.0096 | $0.0110 |
| 60 min, 4 people | 28.4k | $0.0087 | $0.0131 | $0.0145 |
| 60 min, 6 people | 29.5k | $0.0104 | $0.0166 | $0.0180 |
| 90 min, 6 people | 36.0k | $0.0115 | $0.0177 | $0.0195 |
| 60 min, 10 people | 31.7k | $0.0139 | $0.0235 | $0.0250 |

Output dominates the worst case: each extra person adds up to 1,500 output tokens
(~$0.0017) plus ~550 input tokens of instructions. Length matters less, because the
transcript is capped at 48 KB a request.

## Price

### Per run

| Transcript | Credits |
|---|---|
| up to 30 minutes | 5 |
| up to 60 minutes | 8 |
| longer | 10 |
| each person past 6 | +1 |

Implemented as `runCredits()` in `app/src/lib/billing.ts`. Length tiers are what a
person can predict; the per-person add-on keeps a 20-person all-hands from running
at a loss (output cost grows with people, not minutes).

### Packs

| Pack | Credits | Bonus | One-hour meetings (8 credits) |
|---|---|---|---|
| $10 | 1,000 | n/a | ~125 |
| $25 | 2,600 | +4% | ~325 |
| $50 | 5,400 | +8% | ~675 |

No pack under $10: Stripe's fixed $0.30 is 3% of a $10 top-up but 6% of a $5 one.

### Margin

Stripe fee per top-up: 2.9% + $0.30 (US cards). Revenue we keep per credit:

| Pack | Stripe fee | Kept | Kept per credit |
|---|---|---|---|
| $10 | $0.59 | $9.41 | 0.941¢ |
| $25 | $1.03 | $23.98 | 0.922¢ |
| $50 | $1.75 | $48.25 | 0.894¢ |

Gross margin per run, priced at the least we keep per credit (the $50 pack, 0.894¢):

| Meeting | Price | Kept | Margin, typical | Margin, worst | Margin, dense worst |
|---|---|---|---|---|---|
| 30 min, 2 people | 5 | $0.0447 | 89% | 83% | 82% |
| 30 min, 6 people | 5 | $0.0447 | 81% | 68% | 66% |
| 60 min, 4 people | 8 | $0.0715 | 88% | 82% | 80% |
| 60 min, 6 people | 8 | $0.0715 | 85% | 77% | 75% |
| 60 min, 10 people | 12 | $0.1072 | 87% | 78% | 77% |
| 90 min, 6 people | 10 | $0.0894 | 87% | 80% | 78% |

Even when every answer uses its full token cap, margin stays at 66% or more. A
typical run comes in at 80–90%.

Sensitivity:

- International cards (+1.5%) and currency conversion (+1%) add ~$0.25 to a $10 fee.
  The tightest case (30 min, 6 people, worst) drops to ~67%.
- A provider price rise of 1.5× takes the tightest case to ~50%. Re-price, or raise
  the 30-minute tier to 6 credits, if the provider's price goes up.
- Re-running (Re-analyze, Regenerate with Cloud AI) is a full run and costs the same.
  The automatic summary after a call is also a full run.
- Not counted: refunds for failed runs (the provider should not bill a request that
  fails before an answer), chargebacks, and the cost of running the billing service.

## Billing API (Calimero Cloud must provide this)

The manager (mdma) already has Stripe for **developers**: subscription checkout
(`POST /api/billing/checkout`, `mode="subscription"`), operator-issued credit grants
on the Stripe customer balance (`app/v2/credits.py`, `GET /api/billing/credits`), and
hourly usage meter events. None of it fits an **app's end users**:

- it is keyed to a developer (`require_cloud_auth`, a Calimero Cloud console session),
  while a Sylence user signs in to the node with a passkey;
- the credits are post-paid invoice credits, not a prepaid balance that is spent per
  run.

So the web app's client (`app/src/lib/billing.ts`) is written against the contract
below. Until it exists the app uses a mock (see "What is mocked").

### Endpoints

Base: `VITE_SYLENCE_BILLING_API`, for example
`https://manager.cloud.calimero.network/api/app-billing/com.calimero.sylence`.
JSON in and out; CORS must allow the app's origins and the extension
(`chrome-extension://<id>`).

| Method and path | Body | Answer |
|---|---|---|
| `GET /balance` | | `{ credits: int, recent: [{ id, at, kind: "purchase" \| "run" \| "refund", credits: int (signed), note }] }`, newest first, about 20 |
| `GET /packs` | | `{ packs: [{ id, priceCents, credits }] }` |
| `POST /checkout` | `{ packId, returnUrl }`, header `Idempotency-Key` | `{ url }`: a Stripe Checkout Session URL (`mode="payment"`) |

The plan is derived: `cloud` while `credits > 0`, else `free`.

### Authentication

`Authorization: Bearer <node session token>` (`client.session.sessionToken`) and
`X-Calimero-Node: <node URL>`. The manager checks the token against the cluster it
operates (it already holds every cluster's operator token) and keys the balance to
**(cluster, account id)**. A token from a cluster the manager does not operate is
refused. `returnUrl` must be on an origin that serves the package.

### Checkout and webhooks

- `POST /checkout` creates the Stripe customer for the account if there is none, then
  a Checkout Session in `payment` mode with one line item (the pack's Stripe price,
  looked up by key as `stripe_setup.py` does). The account, pack and credits go in
  the session's metadata. The `Idempotency-Key` is passed to Stripe.
- Credits are granted **only** from the `checkout.session.completed` webhook
  (`payment_status == "paid"`), keyed by the session id, so a webhook delivered twice
  grants once. The existing `stripe_webhook.py` route gets a branch for these
  sessions.
- `charge.refunded` or a lost dispute takes back up to the pack's credits not yet
  spent. A balance never goes negative.

### Metering a run (the real enforcement)

The page's check is for the person only: a changed page, or the contract called
directly, skips it. **The node must refuse an unpaid run.** Proposed flow:

1. `analyzeWithAi` asks the node to run the requests. Before it sends the first one,
   the node (or a gateway on the outbound path that holds the Cloud AI key) calls
   the manager: `POST /internal/runs/reserve { account, meetingId, runId, credits }`.
   `credits` comes from the same table (`runCredits`), worked out on the node from
   the transcript it sends. The manager debits the balance in one transaction
   (`UPDATE … SET credits = credits - :c WHERE credits >= :c`) and records the
   reservation under `runId` (idempotent).
2. If the reservation fails, the node sends nothing and every request fails with
   `ActionFailed` reason `NoCredits: …`. The page shows its "Out of Cloud AI credits"
   callout for that reason too.
3. After the requests: `POST /internal/runs/settle { runId, ok: [..], failed: [..] }`.
   If every request failed before the provider answered, the reservation is
   refunded in full. If only some failed, the share for the failed requests is
   refunded. A reservation never settled within 15 minutes is refunded by a sweeper.
4. Each reserve, settle and refund is a row in the account's history (`recent`).

The provider bills per token. Our price is per run, so a run's provider cost is
logged next to its reservation (from the answer's `usage` field). That is how the
margin table above gets checked against real traffic.

## What is built in this change

- `VITE_SYLENCE_BILLING` (web app) and `VITE_SYLENCE_BILLING` (extension build) are
  off by default. With them off, nothing changes: no Pricing section, no Plan &
  credits card, and no checks before Cloud AI.
- With them on:
  - the landing page shows Pricing and a nav link;
  - Profile shows "Plan & credits" (`#/credits`): the plan, the balance, recent
    history, and the packs;
  - Analyze with Cloud AI, Regenerate with Cloud AI and the automatic summary check
    the balance before starting. If it is short, the request is never started and
    the page shows an "Out of Cloud AI credits" callout with Buy credits. The
    automatic summary waits quietly and runs once there are credits;
  - the extension's Settings shows the plan and balance with a "Buy credits" button
    (it opens the web app's `#/credits`). Cloud AI can't be picked for Smart notes
    while the balance is zero.
- If the balance can't be read (service down), the run goes ahead and the server
  decides.

### What is mocked

With the flag on and no `VITE_SYLENCE_BILLING_API`, the web app uses `mockBilling()`.
**MOCK: it takes no money and protects nothing.** It is a pretend balance in the
browser's localStorage that starts at 0. "Buy" adds the pack's credits at once, and an
allowed Cloud AI run takes its credits. The Profile card says "Preview". The extension
can't read the page's storage, so its preview answer is always Free with no credits.

[^src]: The Cloud AI provider's public model price list, read 2026-12-03. The links
are kept out of this repo and are in the pull request's notes for reviewers.
