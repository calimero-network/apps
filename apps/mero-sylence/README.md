# Sylence

Meeting transcripts and action items, written on your own laptop and kept in your team's workspace.

A browser extension (Chrome, Brave, any Chromium browser) records the call tab of Google Meet, Zoom
or Microsoft Teams, plus your microphone, and turns speech into text **on the laptop**: Whisper
large-v3-turbo on WebGPU where the laptop has a GPU for it, a small model (Moonshine, Whisper base)
on any CPU. Only the text is sent, a few lines at a time, to a Sylence workspace: an app instance in
your organization, on Calimero. Your team reads the transcript live, ticks off action items, and
searches past meetings. No bot joins the call.

```
apps/mero-sylence/
├── logic/       Rust → wasm32-wasip2: the `calimero:app` component (meetings, segments, action items)
│   ├── src/lib.rs
│   ├── tests/harness.rs     every method on core's engine (TestApp)
│   ├── scenarios/           steps also run on merod local (`pnpm merod-local e2e mero-sylence`)
│   └── res/abi.json         the component's ABI, committed and diffed in CI
├── app/         the served page: Vite + React + TypeScript on mero-js `CalimeroClient`
│   └── src/
│       ├── App.tsx          sign-in, the workspace picker, meetings, open action items
│       ├── MeetingPage.tsx  header, summary, live transcript, action items, export, delete
│       ├── native.ts        the extension's sign-in handoff (callbacks, pinned extension id)
│       ├── lib/transcript.ts  merging pages and live lines, formatting, the Markdown export
│       └── generated/       `meroctl app codegen` output for res/abi.json
└── extension/   the Chrome MV3 extension: capture, on-device speech to text, upload
```

## Privacy

- **Audio never leaves the laptop.** The extension transcribes in the browser; the node only ever
  receives text.
- A workspace is reached only by the members of its organization (core's grants), and its state is
  replicated only on the organization's nodes.
- Events carry ids, never text: a subscriber learns that lines changed and reads them with its own
  session.
- **Analyze** works out each person's tone, profile and key points with a **Local model** (in the
  browser, the default) or with **Cloud AI**. With Cloud AI the transcript is sent to Cloud AI.
- **Shared excerpts** are stored in the workspace and readable by anyone with their link until
  they are stopped or expire (below).

## Shared excerpts

On a meeting page, **Select** picks lines (Shift-click for a range) and **Share** stores a
snapshot of them in the workspace and gives a short link,
`<origin>/#/s/<workspace>/<token>/<share id>`. Anyone with it reads those lines, with names,
minutes, the meeting's title, platform and date, without an account. Nothing else of the meeting
is in it, and later edits to the transcript do not change it.

- **One public link per workspace.** Sharing uses one of core's public links of the app instance.
  The workspace's owner turns it on from the share dialog (a passkey step:
  `publicLinkCreate`, label "Sylence shared excerpts", 30 calls a minute per reader), and the
  contract records it (`setShareLink`). Only someone who may change the workspace's access can
  make it, and the organization must allow public links (otherwise core answers
  `409 PUBLIC_LINKS_OFF`, and the dialog says to allow them in Calimero Home). Turning it off
  (`clearShareLink`, then the link is revoked at core) stops every share at once.
- **Each share has its own random id** (16 bytes). The reader's page calls the workspace as the
  link's anonymous visitor (mero-js `useVisitor`, a seed kept in local storage), and can call only
  `sharedExcerpt` and `sharedLines`, which answer only through the recorded link. An unknown,
  stopped or expired share, or another link, gets the same "no longer works".
- **Who stops a share:** whoever made it, the meeting's recorder or the workspace's owner. Deleting
  a meeting removes its shares. A share lives 7 days, 30 days or until stopped. Views run on the
  workspace's latest change, so an expired share stops answering at the next write to the
  workspace; stopping it is immediate.
- **Limits:** 500 lines (250,000 characters) per share, 30 shares an hour and 500 kept at once per
  account (the contract); core limits each reader to 30 calls a minute (`429`), and the reader's
  page never retries on its own. The page reads a share in pages of 200 lines.

## Analyze with Cloud AI

Every analysis has two engines. **This laptop** (the default) runs the models in the browser and
sends nothing anywhere. **Cloud AI** asks a model through the workspace's Private Inference
(`com.calimero.private-inference`), which the release `uses` with `mode = "create"`: each
workspace gets its own endpoint, created with it, and Sylence is its admin. Sylence declares no
outbound host and holds no key; Private Inference sends the requests with Calimero's key.

The meeting page's Analyze card has a Model switch, Local model or Cloud AI, kept per account in
the browser. With Cloud AI the page calls `analyzeWithAi(meetingId, model)`; the contract groups
the transcript by speaker and starts one action per person and one for the meeting (a lens does
the same with `reviewWithAi` and `rankWithAi`). Each action hands one chat-completions request to
Private Inference's `complete` (at most 48 KiB of transcript, sampled across the meeting), naming
`aiAnswered` as the callback, and records what the answer is for, the meeting included. When the
answer lands, Private Inference calls `aiAnswered`; Sylence reads it with `result`, saves it
through `saveAiPerson` / `saveAiSummary` / `saveAiReview` / `saveAiReport` (only the app's own
actions reach them), and `forget`s it. Action items already on the meeting are not added twice.

`model` is one of the Cloud AI models in `logic/src/ai.rs` (`CLOUD_MODELS`), all offered by Private
Inference; Sylence allows them on its endpoint with `setModelsFromUnit` when the workspace is made,
and again if the endpoint refuses a model. `VITE_SYLENCE_AI_MODEL` names the model (default
`z-ai/glm-5.3-flash`).

A request Private Inference refuses (no endpoint linked, no access, over the monthly limit, ...)
fails its action (`ActionFailed`, its reason a `CloudAi` error); one that fails after it was taken
(the provider refused it, it expired, the answer does not read) is told to whoever asked as
`AiFailed`. Either way the failure carries a stable `code` and whether it is `fatal` (every later
request fails the same way until the setup changes): `FATAL_AI_CODES` in `logic/src/lib.rs` decides
that, and `extension/src/lib/cloudAi.ts` has one sentence per code. The pages stop sending on the
first fatal failure; the local models keep working.

On a cluster, Private Inference must be installable (its package in the registry) so a new
workspace gets its endpoint; the organization approves Private Inference's outbound host.
`calimero.lock` and `calimero/abi/inference.json` pin the release Sylence was built against:
`meroctl app uses update inference --from <its ABI, crate or .mpk>` updates both.

## The extension signs in through this page

A Cloud node trusts a passkey ceremony only from the frontend it serves from the bundle, so the
extension cannot sign in on its own origin. It opens this page with
`chrome.identity.launchWebAuthFlow` at `#native-sign-in&state=…&key=…`, the same handoff the iOS
apps use (`@calimero-apps/passkey/native`). Once you are signed in here, the page seals the session
to the extension's one-time key (ECDH P-256, HKDF, AES-GCM) and navigates to the extension's fixed
callback, `https://ljpjgindjakdpmbpjdcpadihhnaemocf.chromiumapp.org/signed-in`. The callback is a
constant (`src/native.ts`), never read from the URL, so a link cannot send a session anywhere else;
the extension's id is pinned by the `key` in its manifest. While a handoff is pending the page keeps
sessions in memory only: it neither restores yours nor keeps the one it hands over. Passkey
step-ups the extension needs go through `#native-approve` the same way.

## The contract

| Method | Kind | Who | What |
| --- | --- | --- | --- |
| `startMeeting(title, platform, url, model, language)` | call | anyone who reaches the app | starts a meeting; the caller is its recorder; returns its id |
| `appendSegments(meetingId, segments)` | call | the recorder | stores up to 100 segments; a number already stored is skipped, so a batch can be resent |
| `editSegment(meetingId, seq, text)` | call | the recorder | corrects one line (marked edited) |
| `endMeeting(meetingId, durationMs)` | call | the recorder | ends the recording; idempotent |
| `renameMeeting(meetingId, title)` | call | the recorder | |
| `setSummary(meetingId, summary)` | call | the recorder | free text, up to 20,000 characters |
| `deleteMeeting(meetingId)` | call | the recorder or the workspace's owner | hides the meeting at once, removes its action items and up to 1,000 lines; call again until `remaining` is 0 |
| `addAction(meetingId, text, assignee, sourceSeq)` | call | anyone who reaches the app | returns its id; `sourceSeq` links it to a line |
| `setActionDone(actionId, done)` | call | anyone who reaches the app | |
| `editAction(actionId, text, assignee)` | call | anyone who reaches the app | |
| `removeAction(actionId)` | call | its author, the meeting's recorder or the workspace's owner | |
| `getMeeting(meetingId)` | view | anyone who reaches the app | |
| `listMeetings()` | view | anyone who reaches the app | newest first |
| `transcript(meetingId, fromSeq, limit)` | view | anyone who reaches the app | up to 500 lines from `fromSeq`, and `next` |
| `listActions(meetingId)` | view | anyone who reaches the app | oldest first |
| `openActions()` | view | anyone who reaches the app | every item not done, across meetings |
| `myAccount()` | view | anyone signed in | |
| `setShareLink(link, token, expiresAt)` | call | the workspace's owner | records the workspace's public link (made at core first) |
| `clearShareLink()` | call | the workspace's owner | turns sharing off; returns the link's key to revoke at core |
| `shareLinkStatus()` | view | anyone who reaches the app | `{ enabled, token }` |
| `shareLines(meetingId, seqs, includeNames, includeTimes, youName, sharedBy, expiresInDays)` | call | anyone who reaches the app | stores a snapshot of up to 500 lines; returns its id |
| `stopSharing(shareId)` | call | its author, the meeting's recorder or the workspace's owner | |
| `listShares(meetingId)` | view | anyone who reaches the app | the meeting's live shares, newest first, without their lines |
| `sharedExcerpt(shareId)` | view, public | the share link's visitors | title, platform, date, sharer, speakers, line count |
| `sharedLines(shareId, offset, limit)` | view, public | the share link's visitors | up to 200 lines from `offset` |

Events: `MeetingChanged { id }`, `TranscriptChanged { meetingId, from, to }`,
`ActionChanged { id, meetingId }`, `SharesChanged { meetingId }`, `ShareLinkChanged { enabled }`. The page re-reads only the lines a `TranscriptChanged` names.

Limits: 10,000 segments per meeting (about eight hours), 4,000 characters per segment, 500 action
items per meeting. API keys act for their account; signed-out callers are refused, and link visitors reach only
`sharedExcerpt` and `sharedLines`.

## Run it

```bash
pnpm dev:local mero-sylence      # merod local, the contract deployed, Vite on :5173
pnpm -F mero-sylence test        # the page's unit tests
cd apps/mero-sylence/logic && cargo test   # the contract on core's engine
pnpm merod-local e2e mero-sylence          # the scenarios on three real nodes
```

After changing the contract: `scripts/component-build.sh apps/mero-sylence/logic` (writes
`res/abi.json`), then `pnpm -F mero-sylence codegen`.

[TESTING.md](TESTING.md): what the tests cover per call site (Meet, Zoom, Teams, any other tab) and
the manual pass on real calls.
