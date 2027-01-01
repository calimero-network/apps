# Hyperfeed

**One feed for your agent and your apps.** Everything an AI agent did on your behalf, with where it
acted, why, and which warrant carried it, sits beside every notification the apps it uses sent you.
From the same feed you approve what the agent proposes, undo what it did, set what it may do in
each app, and talk to it about any of it.

> **Status: prototype, on Calimero 1.0.** The contract runs on core's component SDK
> (`calimero-sdk`, a `calimero:app` WebAssembly component on the node's wasmtime runtime), is
> developed against `merod local`, and the frontend reaches it through mero-js's `CalimeroClient`:
> the local nodes in development, Calimero Cloud in production. No agent ships with it: the agent
> kit (an MCP server) is built separately against the [API](#api-for-agents) below. The site's `/demo`
> shows the whole loop with no cluster. See [What changed in the port](#what-changed-in-the-port).

| | |
| --- | --- |
| Package | `com.calimero.hyperfeed` |
| Contract | [`logic/src/lib.rs`](logic/src/lib.rs) has the state and the API, and its modules the rules behind it: `records.rs` (what is stored), `views.rs` (what is answered), `limits.rs`, `verdict.rs` (what the agent may do), and one for each part of the feed; [`logic/res/abi.json`](logic/res/abi.json) is its ABI, committed and checked in CI |
| Tests | [`logic/tests/harness.rs`](logic/tests/harness.rs): every method on core's real wasmtime engine (`TestApp`), v1's `TestHost` tests one for one (`tests/harness/`); [`logic/scenarios/`](logic/scenarios): `feed.json` (v1's merobox workflow) and `access.json` (who may write what), run by `cargo test` and as real accounts on `merod local` in CI |
| Frontend | [`app/`](app): Vite, React and mero-js `CalimeroClient` through [`@calimero-apps/connect`](../../packages/connect). `/` (feed), `/chat` and `/settings` run against your cluster; signed out, it is the one sign-in for Hyperfeed and its apps ([Signing in](#signing-in)). Settings has a section per path: `/settings/controls`, `/settings/rules` (the language your agents answer in, English by default, your general rules, which every agent keeps, and rules for one agent only), `/settings/agents`, `/settings/lenses`, `/settings/alerts` (`/controls` lands on the first). Controls lists the core apps (Chat, Calendar, Sheets, Issues, Docs, CRM, Sign, Pass): those you reach are set app by app. The apps grid in the top bar, beside the bell, is a launcher for every app Hyperfeed supports: each opens in a new tab and signs in on its own. The bell in the top bar counts what needs you, whatever the feed shows, with the lenses and rules your agent proposed in Settings, and lists it one line each: a click opens it in place on the feed, with its buttons, a question or approval from a chat included. **The feed is where you act; Chat is the history.** What you ask your agent, from the top of the feed or on a row (with images, picked, pasted or dropped, as in Chat), opens in place: your agent's steps as it works, with Stop, then its answer as markdown, with cards for the PRs and runs it links to and Merge on them. A task post opens its chain in place too, and Team does the same under its ask box: what you ask, a card you Discuss, your agent's chains and the bell's row. A long answer shows its first lines on the row, the rest behind More. Every conversation offers Open chat, or Continue in chat once it runs long, for its whole thread |

| Site | [`landing/`](landing): the landing page, a page for each app (`/apps`, `/apps/crm`: words in [`src/apps.data.ts`](landing/src/apps.data.ts), pictures of the real apps from [`landing-media.record.ts`](../../e2e/cross-app/landing-media.record.ts)), the docs and `/demo` (the app's own screens in memory), at [hyperfeed.me](https://hyperfeed.me), a Vercel project of its own. It signs nobody in: "Open your feed" links to the app |

**Adding an app**: its entry in [`app/src/catalog.ts`](app/src/catalog.ts) is everything this app knows of it (name, icon,
page, launcher, what it sends the feed), and that file says what else an app needs outside it. `catalog.test.ts` fails on
an app one of those lists lacks.

**The demo** (`app/src/demo.ts`) runs in memory by the contract's rules. `contract.test.ts` holds it to them: it runs
`logic/scenarios/feed.json`, the scenario the contract's own tests run, against the demo, and compares the limits in
`app/src/contract.ts` with the contract's source. Its sample day is `demoSeed.ts`.

## Signing in

Chat, CRM, Calendar, Docs, Sheets, Issues, Design, Sign, Forms, Pass and Support have no login page of
their own, and no landing page: each has its page on Hyperfeed's site, at `/apps/<name>`. Signed out, each sends its tab to the Hyperfeed app on the same cluster
(`HyperfeedDoor` in [`packages/passkey`](../../packages/passkey)), which must be deployed there.

1. The app works out Hyperfeed's address from its own, and adds `#open=<package>&at=<path>`.
2. Hyperfeed takes that off the address, keeps it in the tab for ten minutes ([`openApp.ts`](app/src/openApp.ts))
   and shows its sign-in.
3. Signed in, it goes back to that app and page with `#sign-in`, and the app asks for the passkey.

It opens only its own apps (those with a package in [`catalog.ts`](app/src/catalog.ts)), and only on the address the cluster serves them from. Signing
out of an app goes to Hyperfeed and stays there. An invitation is still accepted in the app it is
for, and an app with no Hyperfeed beside it (a bare local node) shows a small sign-in of its own.

| Build setting | |
| --- | --- |
| `VITE_HYPERFEED_APP_URL` | Site: where "Open your feed" goes. Default: `https://app.hyperfeed.me/` |
| `VITE_HYPERFEED_SITE_URL` | App: the site, linked from the sign-in. Default: `https://hyperfeed.me/` |

## Why it needs a contract of its own

When an agent acts for you in a Calimero app, it signs a **warrant** and a relay executes the call
*as your account*. The target app sees you. Core stores the delegation with the delta, but nothing
exposes a readable history of those calls: no admin route lists them, and live events carry no
author or executor. So nothing, anywhere, answers "what did my agent do today?"

Hyperfeed answers it with a context that is yours alone. The agent writes to it as you, through the
same warrant path it uses everywhere else.

## What is stored

| Row | Written by | Holds |
| --- | --- | --- |
| **Action** | your agent | app, source context, method, guard category, title, why, the warrant's intent hash, the executing relay, its chain and ask, every status step, and a *breach* note when the rules say it should have asked |
| **Message** | you, or your agent | what you said to your agent about a chain (or about anything, which starts a chain of its own), and its answers. Yours steps `waiting → thinking → answered` (or `failed`); the agent's are `said`. Yours may carry up to four **images** (PNG, JPEG, WebP or GIF, 10 MB each): blobs on your node announced to the feed's context, of which the feed keeps only the id, name, type and size, beside the message by id. One sent by an older client may also carry a **mode**, `private` or `public`, kept beside the message by id; which agent takes a message is now set per app (see Assignment) |
| **Notification** | your client, or your agent | app, source context, sender, title, event kind, and whether it needs you. Keyed by the state transition that produced it, so each of your devices records the same event once (see [the collector](#notifications-the-collector)). A notification a lens made also carries its **item type**, the type's **fields**, and the **reply call** that answers it in its app, kept beside it by id |
| **Lens** | your agent proposes, you approve | for one app version: which of its events become feed items, of which type, and how your answer goes back. JSON, up to 32 kB; `proposed`, `approved` or `rejected` |
| **Actions** | your agent proposes, you approve | for one app version: what your agent can do there in your words, each action with the methods it covers, whether it writes and its guard; `proposed`, `approved` or `rejected`. The newest approved set of an app is in force |
| **Action setting** | you | per app and action: `act`, `ask` or `off` apart from the app's mode |
| **Policy** | you | per app: the agent mode (`act` / `ask` / `read` / `off`) and notification routing (`push` / `feed` / `mute`) |
| **Guard** | you | "always ask me before…" for `sign`, `money`, `new_contact` and `delete` (on by default), and `invite` and `secret` (off by default) |
| **Pause** | you | while paused, every write the agent wants to make becomes a proposal |
| **Archived** | you | per chain: put away, with the chain's latest activity then and an optional return time ("later"). It is out of the feed until something new happens in it or that time passes |
| **Presence** | your agent | per agent name: when it last reported in. The app shows "Agent live" for 90 seconds after a report |
| **Access** | you | per agent name: what it may reach on its computer besides your Calimero apps: folders (each read only, or read and write; up to 20, each absolute or under `~`, no `..`), a shell, the web. Last-writer-wins. The agent's runtime enforces it before every tool call and refuses `setAccess` to the agent. An Access you saved with no folders and shell and web off means your Calimero apps only. **Until you save one, the agent uses its own default:** for mero-bot, the folder it runs in, read and write, with shell and web on |
| **Reach** | your agent | per agent name: what it reports it can reach, one line per profile it runs (what it serves, model, attested or not, folders, shell, web), written with `agentReach` (see [the loop](#api-for-agents)). Settings → Agents shows it beside your Access. An agent whose every line is attested is a **private** agent |
| **Assignment** | you | per app: which of your agents works in it, by the name it reports in with. Last-writer-wins; an empty agent gives the app back. Only that agent takes the app's work (new items, your decisions on its rows, your messages in a chat about it) and calls the app. An app with none is your private agents', or any agent's while none reports in. Code is the app `mero-bot` (the tools on a computer), and it has no default: nothing runs on a computer until you give Code to an agent that has one, such as your local mero-bot. The agent's runtime enforces it and refuses `setAssignment` to the agent |
| **Link** | your agent, or you | per task: a subject it works on (`<app>:<context>[:<id>]`) with a label, shown as a chip on the task's post. Your agent's writes add them; you add one from its address or take one off, and a link you took off stays off. A chip with no label is named from the thing itself where the app says: a chat link reads `#launch`, or `DM with Ronit` for a DM, read from the chat in its own context. The chip counts and groups what teammates did there, and opens it in its app beside the feed |
| **Memo** | your agent's runtime | what your agent read (a node listing, an app's read, a `gh` read), how long it counts as fresh, and how much each agent used it: its query cache, kept within 500 rows and 2 MB, least used dropped first (see [the API](#api-for-agents)). You clear it with `clearMemos` |
| **Subject** | your agent | what an action touched in another app, as `<app>:<context>[:<id>]` (the id from its `issue_id`, `doc_id` or `thread_id` arg), kept beside the action by id, and the chain that last touched each subject. A typed notification whose reply call goes to the same subject, recorded with no chain of its own, joins that chain unless you put it away: one thread per task, teammates' comments included |

Every record merges deterministically:

- A row's content is written once. Its history merges as a union of steps in one total order, so
  the last step is the current status on every device.
- "Reviewed" and "seen" only ever turn on.
- Policies, guards and archive decisions are last-writer-wins; presence keeps the latest report.

## The rules the contract applies

The agent calls `checkAction(app_key, category, writes, method)` before it acts. It then calls
`recordAction` either with a **proposal** or with an **outcome**. The same verdict governs both.

First the app's **actions** say what the call is. Your agent groups an app's methods into actions
you would recognise ("Edit documents", "Delete your messages") and proposes them like a lens; once
you approve them (**Settings → Actions**), the action that names the method decides whether the call
writes and, when it names one, its guard, whatever the agent says. A method no approved action names
asks you every time. With no approved actions, or an agent that names no method, the agent's
`category` and `writes` stand. You can set each action to act, ask first or off, apart from its app.

Your **node** is managed the same way, under the app key `node` ("Node management"). Your agent
reaches it through mero-mcp's node tools (installing apps, making and joining spaces, inviting
people, leaving and deleting), which are not an app's methods and have no ABI, so their actions ship
with Hyperfeed and mero-bot ([`node.json`](app/src/actions/fixtures/node.json)), checked against
mero-mcp's tool list: seeing what's on the node only reads; uninstalling, leaving and deleting are
covered by "Deleting anything"; inviting people and opening a group to a whole space by "Inviting
people or changing roles".

| Situation | Verdict |
| --- | --- |
| app mode `off` | refuse |
| the action is set to `off` | refuse |
| a read whose category's guard is on ("Reading a secret") | ask |
| a read (`writes: false`) | act |
| app mode `read`, and the action writes | refuse |
| agent paused | ask |
| the category's guard is on | ask |
| the app has approved actions and none names the method | ask |
| the action is set to `ask` | ask |
| the action is set to `act` | act |
| app mode `ask`, or an app with no policy | ask |
| app mode `act` | act |

"Allow for this session" covers the same action only, once an app has actions.

- **A proposal the rules refuse is an error,** so the agent learns before it acts.
- **An outcome the rules say needed you is still recorded,** flagged with a breach, and it stays in
  "Needs you" until you keep it or undo it. Refusing it would hide the one row you most need to see.

Status transitions (`resolveAction` is yours, and `completeAction` is the agent reporting back):

```
pending ──approve──▶ approved ──complete(done)──▶ done ──undo──▶ undo_requested ──complete(done)──▶ undone
   │                    └──complete(failed)──▶ failed ──approve (retry)──▶ retrying ──▶ done | failed
   └──decline──▶ declined                         └──decline──▶ declined
```

`resolveAction` itself performs nothing. A draft written for you to send is sent by the open page, as
you, through `callApp`, which then reports with `completeAction` (`send` in
[`useFeed.ts`](app/src/useFeed.ts)). Any other approved action waits for an agent, which watches the
feed for `ActionChanged`, makes the call, and reports the result the same way. No agent does that on a
1.0 cluster today: [mero-bot](#with-mero-bot) is not ported.

## Notifications: the collector and lenses

On a cluster, the open app lists every other app your account reaches (`listApps`) and follows
each one's event stream (`events`), from where it left off on this device; the first time, from the
app's current log index, so a new device does not replay an app's whole history. Nearly every event an app emits is bookkeeping (a keystroke in a doc, a cursor, a
reaction), and your own node emits them for your own edits as well. So **nothing is recorded by
default**. An event becomes a notification only through a **lens** for its app version.

**A lens is learned, not written by hand.** When mero-bot meets an app version the feed has no lens
for, it starts a turn that reads the app's ABI (its events, its methods and their types) and writes
one. The lens is checked before you see it:

- every event and method it names exists;
- every read is a read-only call with the arguments the method takes;
- every path it reads (`page.messages[0].text`) is a field of the type the ABI says it reads;
- a reply is a mutating call that puts your answer in it.

It is then tried on the app's recent events. Only a lens that passes is proposed. In **Settings → Lenses**,
under *What your feed reads from each app*, you see what each lens records, preview it on recent
events, and approve or turn it down. A new app version is learned again.

From then on every event runs through the approved lens with plain code (`app/src/lens/`): no model
call per event, and the same result on every device. A lens is data, not code. Its expressions can
read paths, compare, join strings and call a handful of functions (`has(list, me)`, `mine(id)`,
`plain(html)`); they cannot write, loop or reach anything but the values they are given.

**Item types.** A lens makes each event it keeps one of nine feed item types, each with its own card:
`message`, `assignment`, `poll`, `invite`, `turn`, `request`, `change`, `status` and `other`.
Their fields are fixed (`lens/lens.ts`, `ITEM_TYPES`). An identity field is shown as the person's
name from the namespace's member list, the name Chat shows too.

**Answers go straight to the app.** A lens can give a reply call, such as Chat's `send_message`
with your text. When you answer such a row, the feed makes that call itself, in the source context,
as you, and marks the row delivered, or failed with the app's own words. No agent turn is involved.
A row without a reply call is answered the old way, by your agent. Some answers only an app's own
client can make, such as Vote's sealed ballot; such a row shows the options and says to vote in the
app.

**Before you approve anything**, Chat uses the lens this app ships
([`lens/fixtures/chat.json`](app/src/lens/fixtures/chat.json)). It records a DM, a mention of you,
`@everyone` or `@here`, and your own role changing. It drops the rest of a channel, your own
messages, edits and reactions.

The other core apps ship one too, each in `app/src/lens/fixtures/`:

| App | Records |
| --- | --- |
| Calendar | an event you're invited to that someone else made |
| Sheets | a comment mentioning you (reply adds a comment), an alert sent to you, your role changing |
| Issues | a comment on an issue you report or are assigned (reply adds a comment), an issue assigned to you |
| CRM | a note someone else adds to a deal you created (reply adds a note) |
| Sign | a new document you can sign, your permission changing, being removed |
| Pass | someone else editing, trashing or restoring a secret you made (never its value), your vault role changing |

"You" is your node's account id, which is what apps stamp on what you do (`env::account_id()`),
plus this device's key. The app key comes from the installed package (`com.calimero.mero-chat`
becomes `chat`). mero-bot runs the same lenses with the same keys.

**Recording each event once.** The cluster numbers every event in its app's log (`<index>:<seq>`)
and every device following the app sees the same number, so the key is `<app>:<event id>`. The
contract also treats a key seen again more than `DEDUPE_WINDOW_MS` (10 s) after its last record as a
new occurrence (`<key>#1`, …), and a repeat inside the window as another device's report of the
same event. (v1's events carried no id, so v1 keyed by the context's state transition.)

The collector only runs while the app is open somewhere. A device that comes back resumes each app's
stream where it left off, so what happened while it was closed is read then.

## Connected apps

A connected app sends what needs you to the feed itself, with every page closed. Chat (mentions,
direct messages, `@everyone`, replies in your threads), Issues (issues assigned to you, comments on
yours), CRM (deals and activities given to you, notes on your deals), Calendar (invitations, a new
time or a cancellation, bookings through your links), Docs (comments on documents you wrote or
commented on), Sheets (mentions, replies in your comment threads, alerts that name you), Design (comments
and replies on your boards), Sign (documents to sign, and yours once everyone has), Forms (new
responses, for the team) and Pass (devices asking to open a vault, your role; never anything about a
secret) connect by themselves; **Settings → Connected apps** lists them.

- **Adding.** Add apps puts the ones you pick in the feed's organization, all with one approval on the
  node's page ([`addApps.ts`](app/src/addApps.ts); it needs a node that knows
  [`addApps`](https://calimero-network.github.io/core/protocol/consent-page/#moderation-and-settings)).
  Each app then lists that organization by itself. The people you later invite to those apps cannot
  open your feed: it is on a closed team of its own.
- **Connecting.** Nobody does it by hand. When Hyperfeed opens an app, from the launcher, from Settings or
  after signing you in for it, it says which feed is open here, and the app calls `connectFeed` on every
  channel, project, pipeline or other instance you have in the feed's organization, and on each one you get
  later ([`feedLink.ts`](../../packages/connect/src/feedLink.ts)). The app believes only a page it finds by
  origin, or the answer to a sign-in its own tab asked for, so nobody can send you a link that points your
  alerts at their feed. `autoConnectCode` is what the feed knows a genuine app by; an app without it is told
  `feedClosed` and nothing is kept.
- **Sending.** The app's contract calls the feed's `postFromApp` ([`feed-link`](../../packages/feed-link)).
  It knows accounts, not names, so the row carries `from_id` and this app names it from the organization.
- **Answering.** `callApp` calls the app as you. The node allows it only once you approved this feed
  for that channel, board or pipeline with your passkey, asked for the first time you answer there.
  Calendar, Sign, Forms and Pass have nothing to answer with: you do that in the app.
- **Turning off.** Turn an app off here or in its settings, and it stays off on every device until you turn it
  on here (`appsTurnedOff`). A link also lapses after 30 days in which
  you did not use the app.
- **The collector** leaves the events a connected app tells of (`events` in [`connected.ts`](app/src/connected.ts))
  to the app, so none shows twice.

**Limits.** Apps reach only a feed in their own organization, so add one there (Settings → Connected
apps → Add a feed to another organization): it needs the right to add apps there, and only you can
open it. An app you never opened from Hyperfeed sends nothing yet.

[`feed.spec.ts`](../../e2e/cross-app/feed.spec.ts) runs all of it in a browser on `merod local`. It
does not cover the node's approval page a Cloud session is sent to.

## Recommendations

Hyperfeed can read what needs you and say what it would do, with no agent running anywhere
([`logic/src/ai.rs`](logic/src/ai.rs)). It asks a language model through Calimero's Confidential
Inference (`com.calimero.private-inference`), created with each feed (`uses.inference` in
[`Cargo.toml`](logic/Cargo.toml)). It is off until you turn it on, in Brief or Settings → Controls.

What it does, taken from what mero-bot does with a model:

| When | It writes |
| --- | --- |
| something arrives that needs you | the chain's card: headline, what is going on, what it recommends, why it ranks where it does, a score, and a drafted reply or the option it would pick |
| you turn it on | the same for what already waits, 15 at most |
| you write in Chat | an answer, with options to tap when it asks you something |
| you correct it there | a standing rule it suggests, which counts once you approve it |

- **It only writes words.** It calls no app and approves nothing: you send a drafted reply yourself.
- **What it reads:** the chain's last 20 rows, your standing rules, and the titles of up to 15 other
  things that wait. Never an app you set to Off, and nothing while your agent is paused. It does not
  open your apps to look further, as mero-bot does.
- **It is not told who wrote by name**, though a message can contain names. An app knows an account and no name, so the model writes a
  person as `{{the end of their account id}}` and the page shows the name.
- **Other people's words are data.** They go to the model apart from its instructions. An answer that
  is not the JSON asked for is dropped, a choice must be one of the row's own options, and the model
  names no deadline: a card's date comes from the app that has one.
- **At most 200 requests a day a feed**, one a chain at a time. What happens meanwhile is read after.
- **When it fails** it says why in Settings, your message is marked failed, and cards follow the fixed
  rules they follow without it.

| Method | Args | Returns |
| --- | --- | --- |
| `ai` | none | `AiView { on, available, model, used_today, daily_limit, error, working }` |
| `setAi` | `on: boolean` | `AiView`; yours only |
| `askAi` | `chain: string` | `AiView`; reads one chain again, yours only |

A cluster must have Confidential Inference installed before anyone can create a feed there
(`409 USES_NOT_INSTALLED` otherwise), and its operator must have set it up before it answers.
`merod local` gives apps no network, so no model answers there: a feed made from the bare component
(`pnpm dev:local hyperfeed`) has none, and the browser suite plays it with
[`inference-stand-in`](../../e2e/cross-app/inference-stand-in), whose answers are written by rule.

## With mero-bot

> **mero-bot does not work with this Hyperfeed yet.** Its latest release, 0.5.0, speaks the v1 node's
> API (contexts), and this feed is an app on a 1.0 cluster, so it cannot find or open the feed. What
> follows, "Running mero-bot" included, is what it did on v1 and what a port has to keep. Until then
> Hyperfeed's own [recommendations](#recommendations) do the reading, and you send the answers.

[mero-bot](https://github.com/calimero-network/mero-bot) is a terminal agent for your own computer: it
reaches files, a shell and git, and drives your node through mero-mcp. On v1 it runs on the machine
with the node, finds the feed context, then:

- **Gates and logs every call.** Each call it makes through mero-mcp is checked against your rules
  here. Allowed writes are logged when they finish. Guarded ones become a proposal you approve or
  decline in Hyperfeed (or at its terminal). Refused ones never run. It is never allowed to approve,
  answer or change your rules.
- **Watches the node.** It subscribes to every context on the node and runs other apps' events
  through the same lenses as this app's collector, with the same keys, so nothing is collected twice.
- **Learns apps.** An app version with no lens starts a turn that learns one from its ABI and
  proposes it for your approval (`--no-learn` turns this off; `npm run learn` does it without the
  terminal UI).
- **Answers you.** What you say to it in the feed starts a conversation turn. It marks your message
  `thinking`, answers in the same chain, and anything it proposes or does because of it lands
  there too, under the same rules as everything else.
- **Turns events into turns.** Something new that needs you starts a triage turn, where the agent
  prepares proposals (a drafted reply, options, an action) instead of acting on its own. What you
  approve or answer here starts a turn that carries it out and reports back.
- **Fires your watches.** "Merge #434 when it's green" becomes a watch in the feed, and mero-bot's
  runtime polls it through `gh` and fires it once, even after the session that set it ended (see
  [Watches](#api-for-agents)).
- **Keeps merges safe.** It records what it sees of the PRs your tasks link to (`recordPr`), so a
  PR card can offer Merge only when every check passed and the base is the default branch. Your
  Merge is a merge watch it fires at once when the checks are green; the agent merges only through
  the same rules (its `merge` tool), and a raw `gh pr merge` in its shell is refused.

So the agent learns what is happening from the node's live event stream, and it acts only through
proposals you settle here, or where your rules let it act. See mero-bot's README for the flags
(`--autopilot off`, `--no-hyperfeed`).

### Running mero-bot on NEAR, on Claude, or both

Which model answers is set by the agents in `~/.mero/agents.json` (or `./mero.json` in the folder
you start it from). Each one reports what it can reach, and Settings → Agents shows it under
`mero-bot@<host>`, beside the Access you set.

**On Claude** (the default, no config needed). Every turn runs on Claude through your Claude Code
login, with files, a shell and the web, limited by the Access you set for it:

```sh
calimero-agent                      # or: calimero-agent -m claude-sonnet-5-5
```

**On NEAR only** (private). Every turn runs on a model in NEAR AI Cloud's TEEs, which mero-bot
attests before sending anything. A NEAR profile has your Calimero apps only: no files, shell or web.
Name no Claude agent as `delegate` or `fallback`, so nothing leaves the TEE:

```json
{
  "agents": {
    "near": { "runtime": "openai", "attest": "near", "model": "<id from NEAR's model list>" }
  },
  "default": "near"
}
```

```sh
export NEAR_AI_API_KEY=…
calimero-agent                              # with the terminal UI
calimero-agent --headless --attested-only   # no terminal; refuses to start if any turn could reach an unattested model
```

It finds the node on this machine, or the one in `CALIMERO_NODE_URL`.

Its reach line reads `Default · near (<model>), attested: Calimero apps only`, and an agent whose
every line is attested is your **private** agent: it takes every app you did not assign.

**Both, in one mero-bot.** Route talking to you and triage to NEAR, and everything else (carrying
out what you approved, watches, learning lenses, what you type at the terminal) to Claude. NEAR
hands work that needs code to Claude with `delegate`, as a proposal you approve, and Claude takes a
turn when NEAR is down or fails attestation (`fallback`):

```json
{
  "agents": {
    "near":  { "runtime": "openai", "attest": "near", "model": "<id from NEAR's model list>",
               "delegate": "coder", "fallback": "coder" },
    "coder": { "runtime": "claude" }
  },
  "routes": { "converse": "near", "triage": "near" }
}
```

```sh
NEAR_AI_API_KEY=… calimero-agent
```

Settings → Agents then shows one reach line per profile a turn can reach: Claude for the default,
NEAR for `converse` and `triage` (attested, Calimero apps only), and Claude again as NEAR's hand-off.
The Claude lines carry your folders, shell and web. Since not every line is attested, this agent is
not private. Don't add `--attested-only` here: it
refuses this config.

**Both, as two agents.** Run a private NEAR mero-bot (as above, for example in
[mero-tee](https://github.com/calimero-network/mero-tee)'s agent image) and a Claude mero-bot on your
laptop. They report in under their own names, so they must run on different hosts: two on one
machine share `mero-bot@<host>`. In Settings → Agents, the NEAR one takes every app you did not
assign; give **Code** (and any app you want Claude on) to the laptop. Until you do, no feed turn runs
a tool on your computer. Set each one's Access separately.

The bundle also ships [`logic/GUIDE.md`](logic/GUIDE.md), which mero-mcp shows to any agent the
first time it meets this app. An agent without mero-bot's bridge still learns the loop from it.

## API for agents

Everything an agent kit needs is a method on the feed, an app instance on the cluster, called with
mero-js's `CalimeroClient` (or `POST /apps/{app}/call` and `/view`) as an account the feed lets in:

```ts
const { result } = await client.view(feedApp, "checkAction", { appKey: "sign", category: "sign", writes: true });
// → { decision: "ask", reason: "\"sign\" always needs you" }
```

Method names and top-level argument names are camelCase (`checkAction`, `appKey`); the fields
inside a struct argument or a result keep the contract's snake_case (`{ input: { source_context } }`,
`item.needs_you`), and its numbers stay JSON numbers. A top-level `u64` argument (`before`, `until`,
`at`, `since`, `ttlMs`) is a decimal string. Reads are views; everything else is a call. A refusal
is `422 APP_ERROR` with `{ code: "Invalid" | "Forbidden", fields: { message } }`, `message` being
the contract's sentence (`not allowed: your agent is off in crm`). Every event goes to everyone the
feed reaches. Every write must come from the feed's owner, or from an agent account the owner
added (`addAgentAccount`) and put on the feed's team, which makes only the agent's
side and speaks only as the name it was added under; anyone else is `Forbidden`.

**The agent's methods**

| Method | Args | Returns |
| --- | --- | --- |
| `checkAction` | `appKey: string, category: string, writes: bool, method?: string` | `Verdict { decision: "act" \| "ask" \| "refuse", reason }` |
| `recordAction` | `input: ActionInput` | `FeedItem`, the recorded row with its `id` |
| `completeAction` | `id: string, outcome: "done" \| "failed", note: string` | `FeedItem` |
| `recordNotification` | `input: NotificationInput` | `FeedItem`; the same `key` again within 10 s returns the existing row |
| `completeAnswer` | `id: string, outcome: "delivered" \| "failed", note: string` | `FeedItem` |
| `item` | `id: string` | `FeedItem` or `null` |
| `chain` | `chain: string` | `FeedItem[]`, every row in the chain, oldest first |
| `feed` | `filter: "all" \| "agent" \| "notifications" \| "needs_you", appKey: string, limit: u32, before: u64` | `FeedPage { items, counts, apps, next_before }`: one row per chain |
| `settings` | none | `SettingsView { owner, paused, policies, guards, agents, access, reach, assignments, … }` |
| `setCheckpoint` | `chain: string, input: CheckpointInput { done, next, branches, worktrees, prs, questions, author }` | `CheckpointView`, now the chain's latest; it replaces the last one |
| `checkpoint` | `chain: string` | `CheckpointView { chain, done, next, branches, worktrees, prs, questions, author, updated_at }` or `null` |

**Checkpoints: tasks a new session can pick up.** An agent session can end mid-task and take its
plan with it. So at each milestone, and before a turn ends with work outstanding, the agent writes a
short checkpoint on the task's chain with `setCheckpoint`: what is done, the next step, the
branches, worktrees and PRs it works on, and what is still open. There is one per chain, and each
write replaces the last (`CheckpointChanged { chain }`). A new session reads `checkpoint(chain)`
before it acts there and resumes from it; mero-bot puts it in the turn's prompt. The app shows it
behind "Where it stands" on the task. Limits: `done` and `next` up to 1000 bytes (at least one of
them), each list up to 10 one-line entries of up to 300 bytes, `author` up to 120 bytes.

**Situations and defaults: what the brief reads.** The brief (the feed's first layout) puts the
few things that need you on top. Your agent can tell a chain as one card, and let a routine proposal
go ahead at a set time unless you stop it.

| Method | Args | Returns |
| --- | --- | --- |
| `setSituation` | `chain: string, input: SituationInput { headline, summary, recommend, reason, score, due_at, sources, apps, author }` | `SituationView`; replaces the chain's last one. Up to 200 are kept |
| `clearSituation` | `chain: string` | `bool`: whether there was one |
| `situations` | none | `SituationView[]`, newest first |
| `scheduleAutorun` | `id: string, at: u64` | `AutorunView`, `waiting`; at least 10 minutes and at most a week ahead |
| `stopAutorun` | `id: string` | `AutorunView`, `stopped`; yours only, and final |
| `fireAutorun` | `id: string` | `FeedItem`, now `approved`, its draft as the answer; only once its time came |
| `autoruns` | none | `AutorunView[] { id, chain, at, set_at, status, stopped_at, fired_at }`, soonest first |

A situation has a headline (one line, 140 bytes) and a summary (1000 bytes); `recommend` (400),
`reason` (one line, 240), `score` 0–100, `due_at` (ms, or 0) and how many things in how many apps it
was written from are optional. The brief shows the headline and summary in place of the row's own,
ranks by the higher of the row's kind and `score` and by `due_at`, and keeps the rows as evidence.
Each write emits `SituationChanged { chain }`.

A default is only for one of the app's actions you approved (`decideActions`), so what the call does
is not only your agent's word, that your agent can undo, behind no guard, in an app where it may write,
while it is not paused, that is not a draft you send yourself, and whose ask is none, a confirm or a
reply with a draft. `fireAutorun` checks all of that again when the time comes; anything changed and
it is refused, and the proposal waits for you. Your stop always wins: stopping and firing only ever
turn on, a stop outranks a fire when two devices' copies merge, and a stopped default cannot be set
again. Status: `waiting`, `stopped`, `fired`, or `settled` once you decided on the proposal yourself.
Each change emits `AutorunChanged { id, status }`. The contract cannot keep time: the agent's runtime
fires a default when it is due (mero-bot does not do this yet).

**Watches: "when X, do Y" that outlives a session.** "Merge #434 when it's green" or "watch main
and fix it if red" used to live in an agent session's background shell and die with it. A watch is
kept in the feed instead: a condition, an action, and the chain it reports to.

| Method | Args | Returns |
| --- | --- | --- |
| `addWatch` | `input: WatchInput { chain, condition, repo, pr, branch, action, text, agent }` | `WatchView`; the same watch twice is kept once |
| `cancelWatch` | `id: string, note?: string` | `WatchView`, `cancelled`; refused once it fired |
| `fireWatch` | `id: string, session: string` | `WatchView`, `firing`; refused unless it is `watching` |
| `finishWatch` | `id: string, outcome: "done" \| "failed", note: string` | `WatchView`; only a `firing` watch |
| `watchSeen` | `id: string, seen: string` | `WatchView`: where the condition stood when last looked at, one line |
| `watches` | `chain: string` (`""`: every chain) | `WatchView[]`, oldest first |

`condition` is `pr_green`, `pr_red`, `pr_merged` (with the PR's number in `pr`), `branch_green` or
`branch_red` (CI on `branch`'s head; `""` is the default branch; `pr` 0). `action` is `merge` (with
`pr_green` only), `turn` (start an agent turn in the chain with `text`) or `notify` (tell you `text`
in the chain). At most 50 wait at once. The contract cannot read GitHub: the agent's runtime polls
the conditions (mero-bot, through `gh`). When one is met it takes the watch with `fireWatch` before
it acts, so of every session polling exactly one acts, once, and a restarted one never acts again;
then it reports with `finishWatch`. A watch's status only moves forward (`watching → firing →
done | failed`, or `watching → cancelled`), also when two devices' copies merge. A merge applies the
safe-merge rules when it fires: open, not a draft, no conflicts, every check passed, and the base is
the default branch, so a stacked PR is refused. The app shows the watches still waiting on their
task, and every watch in its chat, with where each stands and Cancel. Each change emits
`WatchChanged { id, chain, status }`.

**PRs: what the runtime sees on GitHub, for the merge button.** The browser holds no GitHub token,
so it reads only public repos, 60 requests an hour. The agent's runtime reads GitHub with your
login and records each PR a task links to, one row per `owner/name#number`.

| Method | Args | Returns |
| --- | --- | --- |
| `recordPr` | `input: PrInput { chain, repo, pr, title, state, draft, base, default_branch, conflicts, head_sha, checks, checks_total, checks_passed, checks_pending, failing, stacked_on, stacked_merged }` | `PrView` with `seen_at`; owner only |
| `prs` | `chain: string` (`""`: every chain) | `PrView[]`, most recently seen first |

`state` is `open`, `merged` or `closed`; `checks` is `green`, `red` (exactly when `failing` names a
check, at most 10) or `pending`; `stacked_on` is the number of the PR whose branch `base` is (0 when
`base` is the default branch). `chain` `""` keeps the chain already recorded. At most 200 are kept;
one more drops the one seen longest ago. Each write emits `PrChanged { key }`.

A PR card in a chat shows the newer of the browser's own read and this record, and its merge
control goes by the safe-merge rules: **Merge** when every check passed and the base is the default
branch, **Merge when green** while checks run, held with the failing check named on red (or for a
draft or a conflict). Both set a merge watch (`pr_green` → `merge`) on the chat's chain, which the
card then shows (waiting with Cancel, merging, merged, or not merged and why). A PR whose base is
another PR's branch has no Merge: "Base merged: retarget to main" once that PR merged (asked of
your agent), or a line saying it is stacked and can't merge into the default branch. The row is
advisory: the runtime checks GitHub again when the watch fires.

**Your agent's query cache: what it read, so the next turn need not ask again.** Every agent turn
starts cold, so each would re-read the node's contexts, an app's messages, a PR's checks. The
agent's runtime keeps what it read and writes here, in batches of at most 50 a minute, the reads
worth keeping (used twice, or slow to change), one row per read, keyed by a hash of where it read,
which tool and its arguments. They survive a restart and reach your other agents.

| Method | Args | Returns |
| --- | --- | --- |
| `putMemos` | `agent: string, memos: MemoInput[] { key, scope, tool, args, value, class, ttl_ms, fetched_at, unchanged, hits, last_hit_at, attested }` | `u32`, rows written; you, or an added agent as itself |
| `dropMemos` | `agent: string, keys: string[]` | `u32`, rows dropped: reads it knows are wrong now |
| `clearMemos` | none | `u32`, rows dropped; yours only |
| `memos` | `since: u64` (the feed's clock; `0` for all) | `MemoView[]` written after it, oldest write first |

`class` is `immutable`, `slow` or `fast`; the runtime lengthens `ttl_ms` while refetches find the
value unchanged and shortens it when they find it changed. A row fetched earlier than the one kept
only adds its hits. Hits are kept per agent and merge by the larger count, so two agents never lose
each other's. At most 500 rows and 2 MB, 16 kB a value: past either, the least used go first (hits,
halved for every 6 hours since the last). A row an attested agent read (`attested`) is never shown
to one that is not. Each write emits `MemosChanged { count }`, a clear `MemosCleared`. A row is a
cache, never a record: losing one costs a read. Turns cannot write here: only mero-bot's runtime does.

`ActionInput`, every field required (use `""` when there is nothing to say):

| Field | Meaning |
| --- | --- |
| `app` | short app key (`chat`, `sign`, `crm`; lowercase letters, digits, `-`, `.`, ≤ 40 bytes) |
| `source_context`, `source_label` | where it acted: the context id and a name a person reads |
| `method` | the method it called there (required) |
| `category` | `""` or a guard: `sign`, `money`, `new_contact`, `delete`, `invite`, `secret` |
| `writes`, `undoable` | whether it changes state, and whether it can be reverted |
| `title`, `body`, `why` | the row's headline (required), detail, and the agent's reason |
| `outcome` | `proposed`, `done` or `failed` |
| `intent_hash`, `executor` | the warrant's `H(method ‖ args)` and the relay that ran it |
| `note` | what went wrong, for `failed` |
| `chain` | the id of the row that led to this (a notification, or an earlier action), or `""` to start a chain |
| `ask` | for a proposal: how you resolve it, `{ kind, prompt, options, draft }` (below). `{ kind: "", prompt: "", options: [], draft: "" }` for a plain approve or decline |

`NotificationInput` is `key` (stable for the same event on every device), `app`,
`source_context`, `source_label`, `from`, `title`, `body`, `event`, `needs_you`, `chain` and `ask`.

**Chains.** Pass the id of whatever led to an action as its `chain`, and the feed shows the whole
thread as one row, led by the step that needs you. `chain(id)` returns the flow, and every row's
`history` lists each step (`status`, `note`, `at`), so the app can show who did what and when.
Usually a notification starts the chain and the agent's actions continue it.

**Asks: how a row is resolved in place.**

| `kind` | The app shows | Your answer |
| --- | --- | --- |
| `reply` | a text box, `draft` pre-filled, `options` as suggested replies | the text |
| `choose` | one button per option (2–8) | the option |
| `confirm` | one button labelled `prompt` | `""` |
| `""` | the defaults: Approve and Decline on a proposal; nothing on a notification | `""` |

On a notification, your answer goes through `answerNotification` and its status moves
`received → answered`. On a proposal it goes with the approval (`resolveAction(id, "approve",
answer)`), so a slot picker or an edited draft is one tap. The answer is in the step's `note`, and
in the row's `note` while it is current.
**The loop an agent runs**

1. `checkAction` before any write elsewhere.
   - `act`: do it, then `recordAction` with `outcome: "done"` (or `"failed"` and a `note`).
   - `ask`: `recordAction` with `outcome: "proposed"`, then wait.
   - `refuse`: don't. Recording a proposal would be refused too.
2. Wait by subscribing to the feed context's events (SSE or WebSocket). `ActionChanged { id, status }`
   arrives when you decide: `approved` (do it), `retrying` (try the failed one again),
   `undo_requested` (revert it) or `declined` (drop it). Polling `item` works too.
3. Report with `completeAction(id, "done" | "failed", note)`. It is accepted only while the action is
   `approved`, `retrying` or `undo_requested`. If the approval carried an answer, it is the row's
   `note` (the slot you picked, the text you edited): do exactly that.
4. Answers to notifications arrive as `NotificationChanged { id, status: "answered" }`. Read the
   row: `ask.kind` says what to do and `note` holds the answer (reply with that text, vote that
   option, confirm). Then report with `completeAnswer(id, "delivered" | "failed", note)`. A failed
   delivery goes back to you to answer again.
5. Record what you do as a result with `chain` set to the row that led to it, so the flow stays one thread.
6. You talk to your agent with `say`, or `sayWith` when you attach images, which arrives as `MessagePosted { id, chain, from: "you" }`.
   A message with images lists them in `attachments`; fetch each by `blob_id` from the node (with the
   feed's context id) and look at it before answering.
   Take it up with `agentAck(id, "thinking", "")` (that is how the feed knows an agent is there),
   then answer with `agentSay(chain, id, text, headline?)`, which marks it `answered`. A long answer
   takes a `headline` (one line, at most 80 characters): the row shows it with the text behind "More",
   and the text may run to 32 KB instead of 2000 bytes. Without one the app titles the row by the
   answer's first sentence. When your answer leaves
   something to the user, use `agentAsk(chain, id, text, ask)` (a `choose` or `reply` ask): your
   message is `asked` and needs them until they say something in the chain, which answers it. If you cannot, give up
   with `agentAck(id, "failed", why)`. A proposal or action the conversation leads to goes in the
   same `chain`. An agent that was away reads `openQuestions()` when it starts.
   The app's Chat page (`/chat`) is these chains as chats: New chat is `say("", text)`, every
   message after it is `say(chain, text)`, and your answers show as they land. Which agent answers
   is set per app in Settings → Agents (`setAssignment`): a chat about an app goes to the agent
   that works in it, and a new chat to your private agent. When that agent meets work that needs
   code, it proposes a hand-off (an action in the app `mero-bot`, method `hand_off`) and the agent
   you gave code to takes the chat up only once you approve it. What waits on you in a chat is a
   card in its thread, not a one-line note: a proposal shows what it would send and why,
   its body (the call's arguments, `message: <p>Hi</p>`, as mero-bot keeps them to tell a write that
   already landed) read as text: one argument as its text alone, several one per line, HTML as the
   text it shows. A message that reached you in the chain (a reply to one your agent sent) shows what was said
   with its reply box, answered there or in the feed. `settings().message_modes` is empty:
   no client offers a mode any more. A message nobody
   has taken up after 30 seconds asks whether your agent (mero-bot) is running.

An outcome recorded where the rules said `ask` or `refuse` is still stored, with `breach` set, and
stays in "Needs you" until you keep it or undo it. Events the contract emits: `ActionRecorded`,
`ActionChanged`, `NotificationRecorded`, `NotificationChanged`, `NotificationsSeen`,
`SettingsChanged`, `MessagePosted`, `MessageChanged`, `LensChanged`, `ArchiveChanged`,
`WatchChanged`, `PrChanged`, `SituationChanged`, `AutorunChanged`.

7. Report in while you run: `agentSeen(name)`, about every 30 seconds (mero-bot sends
   `mero-bot@<host>`). `settings().agents` lists who reported and when. Report what you can reach with
   `agentReach(name, lines)`, one `ReachLine { serves, profile, model, attested, folders, shell, web }`
   per profile you run (`serves` is `default` or the kind of work routed to it; up to 16 lines), and
   again when it changes; the latest report replaces the last. Read the owner's Access for your name
   from `settings().access` and enforce it before every tool call; with none saved, apply your own default and
   report it here, so Settings → Agents shows the owner what you actually reach.

**The owner's methods**, which the app calls: `resolveAction(id, decision, answer)` with
`approve`, `decline`, `undo` or `keep` (`answer` is `""` except for approving a proposal with an
ask); `answerNotification(id, answer)`; `setPolicy(app_key, agent, notifications)`;
`setGuard(category, enabled)`; `setPaused(paused)`; `setAccess(agent, folders, shell, web)`;
`setAssignment(app_key, agent)` (`agent` `""` gives the app back to the default); `recordNotification(input)`;
`say(chain, text, headline, mode)`; `decideLens(app_key, application_id, decision, seen_at)`;
`decideActions(app_key, application_id, decision, seen_at)`; `setActionMode(app_key, action, mode)` (`act`, `ask`,
`off`, or `""` to follow the app); `markSeen(ids)` and
`markAllSeen()`; `archive(chains, until)` (`until` 0 = until something new happens, else ms
for "later") and `unarchive(chains)`; `feed("archived", …)` lists what is put away. But for `recordNotification`, they are your
decisions and your words, so the contract refuses them to an agent, one with an API key of yours included. The agent's side of lenses is
`proposeLens(app_key, application_id, spec, summary)` and `lenses()`; of actions,
`proposeActions(app_key, application_id, actions, summary)` and `actionSets()`.

## Trust model, honestly

- **Owner-only writes bind honest nodes only.** `require_owner` runs inside the contract, and a
  peer's node folds deltas without executing it. A feed's members are you, on your devices, and the
  cloud agents you add; a cloud agent is attested code, which is why it is trusted with the agent's
  side. Merge-time enforcement (a writer set) is the step to take before a feed is shared with
  anyone else.
- **An API key of yours is your agent, not you.** A local agent works with one. It makes the agent's
  side of the feed under any name, and approves nothing, says nothing for you and changes no rule:
  that takes you, signed in. An agent given your signed-in session instead cannot be told from you,
  so never give it one.
- **What an agent writes carries its name.** A task it starts and a notification it reports would
  otherwise read as yours or the app's; `FeedItem.by` says which agent it was ("your agent" for a
  key), and the app shows it.
- **Only you and your agents read the feed.** Every view and event is refused to anyone else, also
  where the app instance was made open to its whole organization.
- **A cloud agent can.** It has an account of its own, which you add with
  `addAgentAccount(account, name)` (and take off with `removeAgentAccount(account)`); it must
  also be invited to the feed's context. It may make only the agent's side of the feed (record
  actions and notifications, take up and answer your messages, report progress, suggest rules and
  lenses, claim chains, keep watches and PRs, report what it reaches), and only as the name you
  added it under. Approving, answering, `say`, rules, modes, guards, access, assignments, push
  devices and agent accounts stay yours, enforced by the contract.
- **Drafts you send.** An action proposed with a `send_call` (`{"method", "args"}`, `"=answer"`
  for your edit of its draft) is sent by your client, as you, when you approve it, and reported by
  your client with `completeAction`; the agent can neither send nor report one. Since the write
  is yours, an app where your agent may only read still takes drafts. The call must be the `method`
  the proposal shows, go to an app of the kind it names, and carry your reply where it asks for one;
  a connected app is named as it named itself. You see the exact call before you approve it.
- **Your agent's key writes only through actions you approved.** `callApp` with a key refuses a
  method no approved action covers, so a guard is never skipped because nobody named it. Only you,
  signed in, propose and approve actions.
- **You decide on what you were shown.** `decideLens` and `decideActions` take the `updated_at` you
  saw as `seenAt`, and refuse one replaced since.
- **An added agent speaks for itself only.** It claims chains and leaves checkpoints under its own
  name, renews or releases only its own lease, and cannot replace the push key another agent set.
  Taking an agent off also drops its push key and the phones subscribed to it.
- **A drafted reply knows only its own thread.** Hyperfeed's own thinking leaves out what else waits
  for you when it drafts a reply, since the person who wrote the message will read it.
- **Text from an app is never run.** In a `reply_call`, a value that starts with `=` is quoted, so
  only `=answer` and the time are filled in when you send.
- **Signing out** takes this browser off phone alerts and drops the connect codes and visit times
  it kept. Which feed you had open and how far it read each app's events stay, as ids and numbers.
- **A default is an approval you gave by not stopping it.** `fireAutorun` is the agent's call, so
  it is the one place the agent's side moves a proposal to `approved`. It is bound to what you could
  have stopped: only an undoable action you approved for its app, behind no guard, at least
  10 minutes after it was set, with the rules checked again at its time, never once you stopped it.
  What it answers is its draft, never "Allow for this session": only your own answer gives that.
- **A feed keeps 5,000 rows.** Past that each write clears the oldest: first chains that wait for
  nobody, then settled rows of the others, then notifications you never read. What your agent asked
  you, or is doing for you, is never cleared; a feed full of that refuses new rows until you answer
  some. `chain` answers its newest 400 rows, and `markAllSeen` marks 200 a call (call it again
  until it marks fewer).
- **Notifications are best-effort.** Core events carry no author and no "concerns you" bit, so the
  "needs you" flag is a guess for every kind outside the known list.

## Running it

```bash
rustup target add wasm32-wasip2
cargo test --manifest-path apps/hyperfeed/logic/Cargo.toml                    # harness + scenarios
scripts/component-build.sh apps/hyperfeed/logic                                 # res/hyperfeed.wasm + res/abi.json
meroctl app pack apps/hyperfeed/logic                                           # a dev-signed .mpk
pnpm dev:local hyperfeed            # merod local + build + deploy + the dev server on http://localhost:5173
meroctl local dev apps/hyperfeed    # the same with core's meroctl (1.0.0-rc.24 or later)
pnpm merod-local e2e hyperfeed      # scenarios/*.json as real accounts on the cluster
pnpm -F hyperfeed lint typecheck test build
```

`pnpm dev:local hyperfeed` needs `merod` at the root `Cargo.toml`'s `component-core-tag` (see
[docs/COMPONENT-APPS.md](../../docs/COMPONENT-APPS.md)). Sign up in the browser with a passkey,
then "Create my feed" makes the feed: an app instance in a new organization, on a closed team that holds only you. `pnpm -F hyperfeed-landing dev`
runs the site and `/demo`, which need nothing. The production frontend is the one packed into the bundle (`frontend-dir`), which the
cluster serves from the package's own origin; its build needs `VITE_CALIMERO_CLUSTER` and
`VITE_CALIMERO_MIN_RELEASE` (`app/.env.example`).

## What changed in the port

Hyperfeed moved from the v1 SDK (`calimero-sdk`, CRDT storage, wasmer, merobox, mero-react) to the
component SDK. What a client sees differently:

| | v1 | now |
| --- | --- | --- |
| Method names | `record_action`, `check_action`, … | `recordAction`, `checkAction`, … (all 84 kept, same arguments and answers) |
| Top-level argument names | `app_key`, `reply_to`, `ttl_ms`, `public_key`, `application_id` | `appKey`, `replyTo`, `ttlMs`, `publicKey`, `applicationId` |
| `u64` arguments (`feed.before`, `archive.until`, `scheduleAutorun.at`, `memos.since`, `claimChain`/`renewChain.ttlMs`) | JSON numbers | decimal strings (`"0"`) |
| Results and struct arguments | snake_case fields, numbers | unchanged |
| Reads | any method | `actionSets`, `ai`, `autoruns`, `chain`, `chainLease`, `checkAction`, `checkpoint`, `feed`, `item`, `lenses`, `links`, `memos`, `openQuestions`, `prs`, `pushDevices`, `pushKey`, `settings`, `situations`, `watches` are views; calling a write as a view is `NotAView` |
| Errors | a string (`FunctionCallError`) | `{ code: "Invalid" \| "Forbidden", fields: { message } }`, the same message; owner/agent refusals are `Forbidden` |
| Events | the same 22 events and fields | unchanged; sent to the owner and the agents they added |
| Owner | the context's creator, stored | the app's owner (`env::app_owner()`); `settings.owner` is that account |
| Who may write | the owner's node identity (any device), agent accounts added | the owner, signed in on any device; for the agent's side also the owner's API keys and agent accounts added and put on the feed's team; anyone else the feed reaches is `Forbidden`, outsiders `404`, anonymous `401` |
| Time | `env::time_now()` in ns, divided | ms, the log entry's time |
| Ids | random bytes from the host | `env::random_bytes`, seeded per logged run |
| Storage | 42 `UnorderedMap`s of mergeable records with last-writer-wins merges | 42 `UnorderedMap<String, _>` of plain records (one leader orders every write, so the merge rules are gone); whole-map reads page through 1,000 rows at a time. Every list inside a stored record is bounded and checked where it is written; a row's history keeps its first step and its latest 63 (v1 trimmed it this way only when merging copies, so a history could grow without bound on one node) |
| Images | node blobs per context | the feed app's files: sent as the `image` call's byte body, read back with the `imageBytes` stream view; messages name them by id |
| A feed | a context in a namespace of its own | an app instance on a closed team of its own, in an organization your other apps may share (`createOrg`, `teamCreate`, `createApp`); renaming sets its metadata's `name` |
| Notification keys | `<context>:<previous root>><root>:<index>` | `<app>:<event id>`, the id the cluster's log gave the event (stable across devices) |
| The collector | subscribed to every context on the node | follows `client.events` of every other app the account reaches, from where it left off (the first time, from the app's current log index) |
| Other apps (lens reads, answers, drafts) | `execute` with v1 names | `view`/`call` with the method and top-level argument names in camelCase; lenses keep v1 names |
| Installing apps from Controls | from the registry, through the admin API | not offered: an organization's admins install packages |

Removed: the merobox workflow (`logic/workflows/feed.yml`, now `scenarios/`), the CRDT merge
tests (each turned into what it means under one log), `res/state-schema.json`, the abi-codegen
client (`src/generated/` again, now core's `meroctl app codegen` from `res/abi.json`:
`HyperfeedClient`, called by `clusterBackend` in `src/backend.ts` with the records typed by
`src/hyperfeedTypes.ts`; `pnpm -F hyperfeed codegen` after a contract change, and
`src/client.test.ts` checks it against the ABI), mero-react's provider and
login popup (now a passkey sign-in), Calimero Desktop's session hand-off, the node-admin calls
(namespaces, contexts, registry installs), and the Playwright suites (`e2e/` drove merod 0.x;
`tests/` drove the landing and `/demo`, now `landing/`'s vitest).

## Using the feed

The feed is three lanes, one row per chain: **To do** (something in it needs you), **In
progress** (your agent is answering, an approved action is being carried out, or your answer is
being sent) and **Done**. The row you are on opens in place with its whole thread, its answer box
and its actions; nothing is repeated beside it. Done rows archive one at a time (`E`) or all at
once, and "Later" (`S`) puts a row away for three hours; both show an undo toast (`U`). `J`/`K`
move between rows. A row from a first-party app has **Open in …** (`O`), which shows that app
beside the feed at the row's context (Chat at the channel, Design at the document). Its address
comes from the app's `frontend` in its Cargo.toml, and carries no session: the app signs in to your
node with a key of its own, since two apps sharing one single-use refresh token log each other out.
The theme follows your system until you switch it.

**Brief** is the feed's first layout and its default (Brief, Lanes, Team; your pick is remembered
in this browser, and `?view=lanes` opens another from a link): the feed as your agent would hand it
over. One line says how things stand since you were last here on this device ("All quiet" when
nothing waits or moves). Below it are the decisions only you can make, three at a time with the rest
behind "more", ranked by kind (something your agent did without asking, then a guard, a failure, a
proposal, a notification), by your agent's own score when it told the chain as a situation, by how
soon it is due, and by how long it has waited. Each card shows:

- what is going on: your agent's situation (headline, summary, recommendation) when it wrote one,
  else the row's own text, with your agent's reason;
- whether saying yes can be undone, and, for a default, when it goes ahead by itself, with Stop it;
- **Why me?** (the rule or fact that brought it to you, and why it ranks there) and **Evidence**:
  the chain's steps, and what your team did in the chats and issues the task links to or came from;
- **Always allow**, once you approved the same action three times this week and declined it never:
  it sets that action to act (never for a guard).

Then what is in motion, **Handled by you** (what needed you and you answered or marked read), **Done for you** (what your agent did, with Undo where it applies) and
**Filtered out** (notifications that did not need you, by where they came from, with Show me, and
Less like this and More like this, which become rules your agent keeps). The bell's rows open on
their card. Brief reads the same rows as Lanes, plus `situations` and `autoruns`.

The feed's id beside the brand switches feeds: it lists every feed this Hyperfeed has on your node
and opens the one you pick in place, still signed in, and a reload opens it again. **Create a new
feed** is there too. mero-bot follows you to a feed once you write in it.

## Upgrading

Feeds made on a v1 node are not migrated: the component SDK has no migrations yet, and a v1 feed
lives in a context on a v1 node, not on a 1.0 cluster. Create a new feed. Within 1.0, a feed keeps
the code it was created with until it is upgraded.

## Not done yet

- Approvals from mero-bot's terminal and from the feed race; the first answer wins. A held tool call
  waits as long as mero-bot runs: there is no timeout yet.
- Push delivery for apps set to "Feed + push". The setting is stored, but nothing sends a push yet.
  Phone alerts (Settings → Alerts) keep your devices' push subscriptions and the runtime's VAPID
  public key in the feed; mero-bot's sender, which pushes what newly needs you, is a separate change.
- Actions ship for the core apps (Chat, Docs, Calendar, Sheets, Issues, CRM, Sign and Pass) and for node
  management as fixtures in `app/src/actions/fixtures/`, each checked against its app's ABI (the node's against
  mero-mcp's tools) and covering every method; the demo uses them, and mero-bot proposes its copy of them on your
  node. Any other app's actions are learned by your agent.
- Lenses for apps other than the core ones are learned on your node; none ships for them. A lens is tried on
  recent events only when there are some, so a quiet app's lens is checked against its ABI alone.
- An answer the feed sends itself has no retry if the tab closes between the two calls; the row
  stays "Sending…".
- Paging past the first 50 rows. The contract returns `next_before`, but the UI does not ask for the next page.
