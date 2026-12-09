# @calimero-network/mero-board-mcp

A stdio MCP server that lets an agent (Claude Code, Hyperfeed) manage boards,
lists and cards in mero-board. It talks to a Calimero 1.0 cluster through
mero-js's `CalimeroClient` (every node attested before anything is sent to
it), authenticated by an API key that acts for your account: the `merod local`
nodes in development, a Calimero Cloud cluster by name in production.

A **workspace** is an organization, a **folder** is an instance of mero-board
in it (one app per folder, as in the web app).

## Tools

Every board, list and card tool below also takes an optional `folder` param -
the folder's name within the workspace. Pass it explicitly on each
call when working across more than one folder. Without it, the server falls
back to `BOARD_FOLDER`, then to the workspace's only folder, else it errors
listing what's available.

Positions (`move_card`, `move_list`) are `'top'`, `'bottom'` or
`'after:<id>'`; the server reads the board and computes the fractional rank
the contract expects, so callers never handle ranks. New boards, lists, cards
and checklist items are appended last.

Folders:

- `list_folders` - no params. Every folder in the workspace with its `name`
  and `app_id`.
- `add_folder` - `name`. Creates an instance of mero-board (the package, or
  `BOARD_BUNDLE` locally) in the workspace's organization, named `name`;
  returns `{ appId, name }`. Requires `BOARD_WORKSPACE` (errors under the
  `BOARD_APP` direct pin). Rejects a name that already exists.

Boards:

- `list_boards` - optional `include_archived` (default `false`).
- `create_board` - `name` (1-64 chars). Returns `{ id }`.
- `rename_board` - `board_id`, `name`.
- `archive_board` - `board_id`, `archived` (`true` archives, `false` restores).
- `delete_board` - `board_id`. Creator only.
- `get_board` - `board_id`. Returns `{ board, lists, cards }`, lists and
  every card by rank; archived cards are included with `archived: true`.

Lists:

- `create_list` - `board_id`, `name`. Returns `{ id }`.
- `rename_list` - `list_id`, `name`.
- `move_list` - `list_id`, `position` (`after:<list id>`).
- `delete_list` - `list_id`. Fails while the list holds unarchived cards.

Cards:

- `create_card` - `board_id`, `list_id`, `title`; optional `description`,
  `assignee`, `due_at` (unix ms, a number), `labels`. Returns `{ id }`.
- `list_cards` - optional exact filters `board_id`, `list_id`, `assignee`,
  `label`, plus `include_archived` (default `false`).
- `get_card` - `card_id`. The card with its checklist and comments.
- `move_card` - `card_id`, `list_id` (same board), `position`
  (`after:<card id>` must name a card already in that list).
- `set_card` - `card_id`, any of `title`, `description`, `assignee`,
  `due_at`, `archived`. Omitted fields are untouched; `null` clears
  `assignee` / `due_at`. Returns the updated card.
- `add_label` / `remove_label` - `card_id`, `label` (1-32 chars).
- `add_checklist_item` - `card_id`, `text`. Returns `{ id }`.
- `set_checklist_item_done` - `item_id`, `done`.
- `add_comment` - `card_id`, `body`. Returns `{ id }`.
- `delete_card` - `card_id`. Creator only; prefer `set_card` with
  `archived: true` to hide a card.

The tool arguments are the same as before the move to Calimero 1.0
(snake_case, `due_at` a number of milliseconds). What the tools answer is what
the contract answers: camelCase fields (`boardId`, `listId`, `createdBy`,
`checklistDone`), and 64-bit integers (`dueAt`, `createdAt`, the checklist
counts) as decimal strings.

## Config (env vars)

| Var | Required | Default | Notes |
| --- | --- | --- | --- |
| `CALIMERO_API_KEY` | yes | - | An API key acting for your account. |
| `BOARD_WORKSPACE` | yes, unless `BOARD_APP` is set | - | The workspace: its organization id or its name. |
| `BOARD_FOLDER` | no | - | Default folder name, used when a tool call omits `folder`. |
| `BOARD_APP` | no | - | Pins one folder by its app instance id; workspace/folder resolution is skipped and every `folder` param ignored. |
| `CALIMERO_TARGET` | no | `local` | `local` (the `merod local` nodes), `cloud` (a cluster by name) or `node` (an attested node the operator runs, by URL). |
| `CALIMERO_NODES` | for `node` | `http://127.0.0.1:2501,…2502,…2503` | The nodes, in failover order: local ones, or a `node` target's `https` URLs. |
| `CALIMERO_CLUSTER` | for `cloud` | - | The cluster's name in the cloud's node directory. |
| `CALIMERO_MIN_RELEASE` | for `cloud` and `node` | - | The lowest mero-tee release a node may run. |
| `CALIMERO_ZONE`, `CALIMERO_DIRECTORY` | no | - | Try this zone first; another node directory. |
| `BOARD_PACKAGE` | no | `com.calimero.mero-board` | The package folders are instances of. |
| `BOARD_BUNDLE` | no | - | On `merod local`: the dev bundle hash `pnpm dev:local` uploaded (folders created from it are not package instances). |

Before Calimero 1.0 the server took `CALIMERO_NODE_URL`, `CALIMERO_AUTH_TOKEN`,
`BOARD_NAMESPACE`, `BOARD_CONTEXT` and `BOARD_SERVICE`. They are gone:
`CALIMERO_NODES` / `CALIMERO_TARGET` replace the node URL, `CALIMERO_API_KEY`
the token, `BOARD_WORKSPACE` the namespace, `BOARD_APP` the context pin, and a
folder has no service to name.

## Run it

```bash
pnpm --filter @calimero-network/mero-board-mcp start
```

## Wire it into Claude Code

```json
{
  "mcpServers": {
    "board": {
      "command": "npx",
      "args": ["-y", "@calimero-network/mero-board-mcp"],
      "env": {
        "CALIMERO_TARGET": "cloud",
        "CALIMERO_CLUSTER": "eu-shared-1",
        "CALIMERO_MIN_RELEASE": "<release>",
        "CALIMERO_API_KEY": "<an API key for your account>",
        "BOARD_WORKSPACE": "my-team",
        "BOARD_FOLDER": "marketing"
      }
    }
  }
}
```

`npx` needs the package published, which is not wired up yet (see
"Publishing"); until then run it from source, with `"command": "pnpm"` and
`"args": ["--filter", "@calimero-network/mero-board-mcp", "start"]`.

Against `pnpm dev:local mero-board`, drop the three cluster lines (local is the
default) and add `BOARD_BUNDLE` with the `VITE_CALIMERO_BUNDLE` value from
`app/.env.development.local`.

`BOARD_FOLDER` is only a default - pass `folder` on individual tool calls to
target another folder in the same workspace without restarting the server.
Omit it if the workspace has one folder; it's inferred automatically.

## Tests

```bash
pnpm install     # once, at the repo root: this is a pnpm workspace member
pnpm --filter @calimero-network/mero-board-mcp test       # node:test, a fake CalimeroClient
pnpm --filter @calimero-network/mero-board-mcp typecheck
pnpm --filter @calimero-network/mero-board-mcp build
```

CI's frontend job runs these on any change under `mcp/`.

## Publishing

`pnpm build` then `pnpm publish`, never `npm publish`: mero-js and TypeScript
come from the workspace catalog (`catalog:component`, `catalog:`), which
`pnpm publish` rewrites to the pinned versions and npm would ship as is. This
repository has no workflow that publishes it yet.

## Live smoke test

`scripts/smoke.mjs` drives the real stdio server against a cluster over the
MCP protocol (initialize -> tools/list -> tools/call): it checks the board
tools are registered, then calls `list_folders` and `list_boards`. It is
read-only.

```bash
pnpm merod-local up                       # another terminal; or a Cloud cluster
CALIMERO_API_KEY=<key> BOARD_WORKSPACE=my-team BOARD_FOLDER=marketing node scripts/smoke.mjs
```
