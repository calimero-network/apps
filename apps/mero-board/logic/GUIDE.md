# Mero Board

## Overview

Mero Board is a private kanban board for a team. A folder holds boards; a board holds lists (columns); a list holds cards. A card has a `title`, a `description`, an optional `assignee`, an optional `dueAt`, `labels`, a checklist and a comment thread.

- Ids look like `board-1727000000000-1a2b3c4d`, `list-…`, `card-…`, `item-…`, `comment-…`; all are assigned by the contract.
- `createdAt`, `dueAt` and `editedAt` are unix milliseconds as decimal strings, and so are the counts `checklistDone` and `checklistTotal`. `createdBy` and a comment's `author` are the writer's account id.
- Order is a `rank`: a short string of `0-9a-z` that sorts lexicographically. Siblings (boards in a folder, lists on a board, cards in a list, checklist lines on a card) are shown in `(rank, id)` order. To place something between two neighbours, pass a rank strictly between their ranks (`"i"` and `"r"` → `"n"`); omit `rank` to append last.

## App model

- A workspace is an organization.
- A folder is one instance of this app (package `com.calimero.mero-board`) in the workspace's organization, named after the folder. It holds that folder's boards with their lists, cards, checklists, labels and comments. A team that wants boards nobody else sees uses another folder.
- `init` takes no arguments; a new folder has no boards.
- Everyone the organization admits (owner, admins, members, guests) may read everything and create, edit, move, archive and relabel anything. Only a board's creator may delete the board, only a card's creator may delete the card, and only a comment's author may edit or delete the comment: anyone else gets `Forbidden`.

## Getting started

1. List the account's organizations and pick the workspace, or create one.
2. List the instances of the package in that organization: each one's `name` is a folder.
3. If the folder you need does not exist, create an instance of the package in the workspace's organization, named after the folder, e.g. `marketing`. Make sure no instance there already has that name.
4. Call the methods below on the folder's app id. Method and argument names are camelCase; 64-bit integers travel as decimal strings.

To invite a teammate, create an organization invite (a passkey step-up) and hand over the token; they redeem it after signing in.

## Procedures

### Create a board

`createBoard` returns the board id. Then add lists with `createList`, in the order you want them (omitting `rank` appends).

```json
{"name": "Q4 launch", "rank": null}
```
```json
{"boardId": "<board id>", "name": "Todo", "rank": null}
```

`listBoards` with `{"includeArchived": false}` lists the folder's boards by rank. `renameBoard`, `moveBoard` (`{"boardId", "rank"}`) and `setBoardArchived` (`{"boardId", "archived"}`) change one.

### Read a board

`getBoard` with `{"boardId": "<board id>"}` returns `{board, lists, cards}`: lists by rank and every card of the board by rank, archived ones included, each card with its `listId`, `archived`, `labels` and `checklistDone` / `checklistTotal`. Group cards by `listId` to draw the columns and skip the ones with `archived: true` for the board view. A card whose `listId` names no list of the board (its list was deleted while it was archived) has lost its list; `moveCard` puts it back.

### Add a card

`createCard` returns the card id. `description`, `assignee`, `dueAt`, `labels` and `rank` are optional.

```json
{"boardId": "<board id>", "listId": "<list id>", "title": "Write the launch post", "description": "Draft is in the shared doc.", "assignee": null, "dueAt": "1767225600000", "labels": ["marketing"], "rank": null}
```

### Move a card

`moveCard` with the target list (it must be on the same board) and a rank between the new neighbours. The neighbours come from `getBoard`'s `cards` with that `listId`, archived ones included, so a rank never collides with a hidden card. To put a card last in a list, use a rank after the last card's rank; to put it first, a rank before the first card's.

```json
{"cardId": "<card id>", "listId": "<list id>", "rank": "n"}
```

### Edit a card

`setCardTitle`, `setCardDescription`, `setCardAssignee` (`null` clears), `setCardDue` (`null` clears), `setCardArchived`, `addLabel`, `removeLabel`, each with `cardId` and the new value, e.g. `{"cardId": "<card id>", "assignee": "<account id>"}`. The app suggests workspace members' account ids, but any text is accepted.

### Checklist

`addChecklistItem` with `{"cardId", "text", "rank"}` returns the item id. `setChecklistItemDone` with `{"itemId", "done"}` ticks it; `setChecklistItemText`, `moveChecklistItem` and `removeChecklistItem` edit, reorder and remove.

### Find cards

`listCards` filters by exact `boardId`, `listId`, `assignee` and `label`; `null` (or leaving it out) means no filter; `includeArchived` hides or shows archived cards. Sorted by board then rank, at most the first 1,000. `getCard` with `{"cardId"}` returns the card with its checklist and comments.

```json
{"boardId": null, "listId": null, "assignee": "<account id>", "label": null, "includeArchived": false}
```

### Discuss a card

`addComment` with `{"cardId", "body"}` returns the comment id. The author may `editComment` with `{"commentId", "body"}` or `deleteComment` with `{"commentId"}`.

### Delete

`deleteList` with `{"listId"}` fails while the list holds unarchived cards: move or archive them first. As the creator, `deleteCard` with `{"cardId"}` takes the card's checklist, labels and whole comment thread with it; `deleteBoard` with `{"boardId"}` takes its lists and every card on it, anyone's.

## Rules and limits

- `name` and `title`: 1 to 64 characters. Labels: 1 to 32 characters. Comment bodies and checklist text must not be blank.
- A `rank` must be non-empty, use only `0-9a-z`, and not end in `0`.
- `moveCard` and `createCard` reject a list that is not on the card's board. A card stays on its board; moving across boards is not supported.
- Adding a label twice keeps one; removing a missing label succeeds.
- Archiving hides; deleting removes. Archived boards and cards still answer `getBoard` / `getCard` and `includeArchived: true` queries; `getBoard` always returns archived cards, flagged.
- A read answers at most 1,000 rows of each kind: boards, lists and cards of a board, cards of `listCards`, a card's checklist, comments and labels.
- Errors are `{ code, fields }`: `NotFound { id }`, `Invalid { message }`, `Forbidden { message }`.
