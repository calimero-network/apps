# mero-board

A private, real-time kanban board for any team, on
[Calimero](https://calimero.network) 1.0: a contract on core's **component
SDK** (`calimero-sdk`, a `calimero:app` WebAssembly component on the node's
wasmtime runtime), developed on **`merod local`**, with a frontend on mero-js's
**`CalimeroClient`** that talks to a **Calimero Cloud** cluster in production
and to the local nodes in development.

A workspace holds folders, a folder holds boards, a board holds the lists you
define, and a list holds cards you drag between them. A card has a title, a
description, an optional assignee and due date, labels, a checklist and a
comment thread. The app also ships an **MCP server** (`mcp/`) so an agent can
file cards, move them by position, tick checklist items and comment as you.

```
apps/mero-board/
├── logic/                   a standalone crate (own [workspace] + Cargo.lock)
│   ├── src/lib.rs           boards, lists, cards, checklist, labels, comments (Tables)
│   ├── src/rank.rs          the rank alphabet and its checks
│   ├── tests/harness.rs     TestApp: every method on core's real engine
│   ├── tests/scenarios.rs   every scenarios/*.json in the harness
│   ├── scenarios/           smoke, permissions (+ .org.json): harness AND merod local
│   ├── res/abi.json         the component's ABI (committed, diffed in CI)
│   └── GUIDE.md             the agent guide the bundle carries
├── app/                     Vite + React; @calimero-apps/connect + mero-js CalimeroClient
├── mcp/                     the stdio MCP server (mero-js CalimeroClient + an API key)
└── recipes/                 reference modules for other patterns (1.0 client + component SDK)
```

See [docs/COMPONENT-APPS.md](../../docs/COMPONENT-APPS.md) for how component
apps are built, run and tested in this repo.

## The model

| | what it is |
|---|---|
| **workspace** | an organization (`createAppOrg`), with this app's own **app team** in it; its people are the team |
| **folder** | an instance of this app in the organization (`createApp(name, source, { org })`), named after the folder, holding its boards, lists, cards, checklists, labels and comments |
| **invitation** | an org invite naming the app team (`appInvite`, a passkey step-up), shared as a link to this frontend; the invitee signs in and confirms |
| **member names** | org member metadata `{ name }` (Members -> Set my alias) |
| **roles** | the org's: owner and admins hold every capability; members get the workspace default (add folders, invite), which admins change per member |

The app reaches its organization only through `@calimero-apps/connect`'s
org-app module (`scripts/check-org-app-module.py`), exactly as the issue
tracker does: a new workspace gets the app's open team, folders are granted to
it, invites name it, and in an org that keeps its apps apart Remove and Leave
are this app's only.

Everyone in the workspace may read everything and create, edit, move, archive
and relabel anything. Only a board's creator may delete the board, only a
card's creator may delete the card, and only a comment's author may edit or
delete the comment; the contract checks each against the caller and answers
`Forbidden`. Order is a short `rank` string between neighbours (`0-9a-z`, not
ending in `0`). `logic/GUIDE.md` is the full contract reference.

## Run it

```bash
pnpm install                              # once, at the repo root
rustup target add wasm32-wasip2           # once
pnpm dev:local mero-board                 # merod local + build + deploy + http://localhost:5173/
```

`merod` at the pinned core release must be on the `PATH` (or in `MEROD_BIN`).
In the browser: **create an account** (a passkey), **create a workspace**,
**add a folder**, then a board, its lists and cards. **Invite** someone from
the Members page; a second browser profile with its own passkey opening that
link is a second member.

## Use it from an agent (MCP)

1. In the app, open **Members -> Agent key** and create a key (your passkey
   approves it). It shows the environment the server needs, once.
2. Register the server with those values, e.g. for Claude Code:

   ```bash
   claude mcp add board --scope user \
     --env CALIMERO_TARGET=cloud --env CALIMERO_CLUSTER=<cluster> \
     --env CALIMERO_MIN_RELEASE=<release> --env CALIMERO_API_KEY=<key> \
     --env BOARD_WORKSPACE=<workspace id> --env BOARD_FOLDER=<folder name> \
     -- npx -y @calimero-network/mero-board-mcp
   ```

3. Talk to it: "list the boards in folder marketing", "add a card 'Write the
   launch post' to Todo on the Q4 launch board", "move it to the top of
   Doing", "tick the first checklist item".

`mcp/README.md` has every tool and variable. The key acts for your account:
cards and comments the agent files are yours, and it may delete only what you
may. Publishing the package to npm is not wired up yet; until it is, run the
server from source as `mcp/README.md` shows.

## Test it

| | what it covers | needs a node |
|---|---|---|
| `cargo test --manifest-path apps/mero-board/logic/Cargo.toml` | v1's `TestHost` tests method for method; v1's storage write rules (creator and author stamps) as the same calls made by other accounts; v1's convergence tests under one log; access, API keys, wire checks, list sizes; the rank checks; and every `scenarios/*.json` | no |
| `pnpm -F mero-board test` | the generated client has exactly the committed ABI's methods, sent as calls or views with its parameter names; the wire-to-view mapping; sign-in, the remembered workspace and its folders, a board and a card, the invitation prompt (mocked client); roles, names, drag plans and ranks, the agent key environment | no |
| `pnpm -F @calimero-network/mero-board-mcp test` | the MCP tools' requests (method names, call vs view, arguments), workspace and folder resolution, positions to ranks, config | no |
| `pnpm merod-local e2e mero-board` | every `scenarios/*.json` on `merod local`: real accounts with passkeys, an org per scenario, each account on a different node, event streams | yes |

The scenarios are ported from the v1 smoke workflow (`logic/workflows/smoke.yml`,
removed): `smoke.json` walks it as two accounts (node 1 is `owner`, node 2 is
`bob`): a board renamed and moved, three lists with one renamed, moved and
deleted, a card with a due date and a label moved across lists, every card
setter, labels, the checklist, the comment author gate, archive and delete, and
every event bob hears. `permissions.json` adds what v1 kept in storage: only
the creator deletes a card or board (not a member, not an admin, not the owner),
only the author edits or deletes a comment, editing is shared (anyone edits,
assigns and relabels), outsiders and anonymous callers never reach the app.

## What changed in the port, and why

Same methods, same arguments, same answers and events, renamed to the
component ABI's conventions. What a client sees differently:

| | v1 (`calimero-storage`, wasmer) | now (component SDK) | why |
|---|---|---|---|
| method names | `create_board`, `move_card`, `list_cards`, `get_board`, `add_checklist_item`, … | the same in camelCase: `createBoard`, `moveCard`, `listCards`, `getBoard`, `addChecklistItem`, … | the ABI names methods in camelCase |
| argument and result fields | `board_id`, `list_id`, `card_id`, `item_id`, `comment_id`, `due_at`, `include_archived`, `created_by`, `checklist_done`, … | `boardId`, `listId`, `cardId`, `itemId`, `commentId`, `dueAt`, `includeArchived`, `createdBy`, `checklistDone`, … | arguments and results are camelCase |
| `createdAt`, `dueAt`, `editedAt`, `checklistDone`, `checklistTotal` | numbers | decimal strings (`"1767225600000"`) | `u64` travels as a decimal string |
| event fields | `BoardCreated { id, created_by }`, `CardMoved { id, board_id, list_id }`, … | `BoardCreated { id, createdBy }`, `CardMoved { id, boardId, listId }`, … | event data is camelCase |
| events | emitted with the write, to the context | after the write, to everyone the app reaches (`Audience::All`) | an event describes a write that happened |
| errors | `NotFound`, `Invalid`, `Forbidden` with a message string | `422 APP_ERROR` `{ code: "NotFound", fields: { id } }`, `{ code: "Invalid", fields: { message } }`, `{ code: "Forbidden", fields: { message } }`; the messages are v1's | `#[app::error]`'s wire shape |
| reads | any method | `listBoards`, `getBoard`, `getCard`, `listCards` are views; a write called as a view is `NotAView` | a view is answered without touching the log |
| multi-row reads | every match | at most the first 1,000 of each kind (boards, a board's lists and cards, `listCards`, a card's checklist, comments and labels) | multi-row reads are pages |
| `deleteCard` / `deleteBoard` | removed the creator's rows; other people's checklist lines and comments stayed in storage, unreachable | a card takes its checklist, labels and whole thread with it; a board takes its lists and every card on it | nothing unreachable is left behind; what a client saw is the same |
| who wrote it | owner-stamped headers (`BoardHeader`, `CardHeader`) and comment authors each node checked on a peer's write | `createdBy` / `author` fields, set from `env::caller()` and checked in the method | one leader applies every write: the method is the check |
| concurrent edits | `LwwRegister` fields merged by timestamp; a card row edited by one peer and moved by another merged field by field | the log orders the calls; the later one holds, and edits to different fields both hold | no CRDT merge under one log |
| labels | could not contain `\u{1}` (the index key separator) | any 1-32 characters | labels are keyed `(cardId, label)` |
| who may call | any member of the context | any owner, admin, member or guest of the workspace's org; anonymous `401`, others `404`; an API key acts as its account | the org is the access boundary |
| the bundle | `services/board.wasm`, a context created with `serviceName: board`, a `board-types` crate beside it | one `app.wasm`; instances created from the package | a component bundle is one app |

The frontend changed with it, and keeps its screens: the landing page, the
folder's board grid, a board's lists and cards with drag and drop, the card
modal (title, description, assignee, due date, labels, checklist, comments,
move to list), archive toggles, the members table with roles and permissions,
aliases, the light/dark theme. It now runs on the same shell as the issue
tracker. Behind them:

- **gone**: mero-react's `MeroProvider` and node login popup, the generated
  `BoardClient` and its `abi-codegen` script, the desktop SSO hand-off (and the
  callback-folder choice that went with it), the v1 invitation link codec
  (deflate + base58 payload), namespace/context/alias plumbing, the
  "syncing"/"warming up" states of a joined context, `studio.config.json`, the
  app-root `package.json` (`cargo mero`, the merobox smoke), the Playwright
  suites that drove v1 nodes (Docker, `merod` 0.x), and
  `vite-plugin-node-polyfills`;
- **new**: `src/session.ts` + `src/sessionContext.tsx` (target -> client ->
  passkey sign-in/up, the stored session), `src/workspaces.ts` (orgs, app
  instances, invites, member names), `src/generated/` (`MeroBoardClient`:
  `meroctl app codegen` from `logic/res/abi.json`, committed; `pnpm -F
  mero-board codegen` after a contract change, and CI fails when it is stale),
  `src/board.ts` (its answers mapped onto the shapes the screens render),
  `useLiveRead` on the app's event stream (`client.events`) instead of the v1
  sync subscription, the Trust and Updates pages, a passkey sign-in dialog as
  the landing page's connect action, the invitation prompt after sign-in, and
  the Members page's **Agent key** for the MCP server;
- **URLs**: the app still lives at `/board` (`/board/b/:boardId`,
  `/board/b/:boardId/c/:cardId`, `/board/members`, `/board/trust`,
  `/board/updates`); an invitation is `/?invite=<token>`.

The MCP server keeps its 23 tools and their arguments; its configuration moved
to an API key and the 1.0 targets (`mcp/README.md`, "Configuration").

## Production

A production build connects to a Calimero Cloud cluster by name, from two
variables set where the bundle's frontend is built (`app/.env.example`):

```
VITE_CALIMERO_CLUSTER=<cluster name in the cloud's node directory>
VITE_CALIMERO_MIN_RELEASE=<lowest mero-tee release a node may run>
```

The production frontend is the one **packed into the `.mpk`** (`frontend-dir`),
which the cluster serves from the package's own origin. Instances are created
from the package (`com.calimero.mero-board`). The `frontend` link in
`logic/Cargo.toml` and the Vercel project (`app/vercel.json`) stay as the
listing's link.

```bash
pnpm -F mero-board build
meroctl app pack apps/mero-board/logic --key <production key> --app-version <x.y.z>
```

The package id stays `com.calimero.mero-board`, but a 1.0 cluster starts from
no v1 data: v1 workspaces, folders and boards are not migrated.
