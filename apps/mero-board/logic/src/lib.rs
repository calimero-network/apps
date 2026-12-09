//! Mero Board: a private, real-time kanban board for a team, on core's
//! component SDK (`calimero-sdk`).
//!
//! One app instance is one folder: its boards, their lists (columns), cards,
//! checklist lines, labels and comment threads. The app runs on its cluster's
//! leader, which applies every write in one replicated log, so the state is
//! plain tables and v1's CRDT plumbing (owner-stamped headers beside shared
//! rows of `LwwRegister` fields, hand-written `Mergeable`, rows a peer could
//! remove and the reads that papered over them) has nothing left to decide:
//!
//! | v1 (`calimero-storage`) | here |
//! |---|---|
//! | `Authored<IndexedMap<String, BoardHeader>>` + `IndexedMap<String, BoardRow>` | one `boards` table, `createdBy` a field, `byRank` index |
//! | `IndexedMap<String, ListRow>` | `lists` table, `byBoard (boardId, rank)` index |
//! | `Authored<IndexedMap<String, CardHeader>>` + `IndexedMap<String, CardRow>` | one `cards` table, `createdBy` a field; `byBoard`, `byList` and `byAssignee` indexes, a maintained `perList (listId, archived)` count |
//! | `IndexedMap<String, ChecklistItemRow>` | `checklist` table, `byCard (cardId, rank)`; maintained `perCard` and `perCardDone` counts |
//! | `IndexedMap<String, LabelTag>` keyed `"{card}\u{1}{label}"` | `labels` table keyed `(cardId, label)`, `byLabel` and `byCard` indexes |
//! | `Authored<IndexedMap<String, Comment>>`, `#[index(thread(card_id, created_at))]` | `comments` table, `author` a field, `thread` index |
//!
//! # Who may do what
//!
//! The organization decides who reaches the app: its owner, admins, members and
//! guests. Every one of them may read everything and create, edit, move,
//! archive and relabel anything (as every v1 member could). The three rules v1
//! kept in storage (`Authored`: an entry's owner stamp) are checks here, in the
//! method, against `env::caller()`, before anything is written:
//!
//! - only a board's `createdBy` may delete it (`deleteBoard`);
//! - only a card's `createdBy` may delete it (`deleteCard`);
//! - only a comment's `author` may edit or delete it (`editComment`,
//!   `deleteComment`).
//!
//! Anyone else gets `Forbidden`. Every write goes through a method, so there is
//! no "patched node" to defend against: v1's forged-write tests are the same
//! calls made as another account, and v1's known limit (a patched node could
//! insert its own header at an existing id) is gone.
//!
//! Order is a client-chosen fractional `rank` ([`rank`]): siblings read in
//! `(rank, id)` order, which is what every index here sorts by.
//!
//! Everything a client sees differently from v1 (camelCase names, 64-bit
//! integers as decimal strings, the error shape, page sizes, what a delete
//! takes with it) is in `apps/mero-board/README.md`, "What changed in the port".

use calimero_sdk::env::Caller;
use calimero_sdk::prelude::*;
use serde::Serialize;

pub mod rank;

use rank::{rank_after, validate_rank};

/// The longest board or list name and card title, in Unicode scalar values.
pub const MAX_NAME_LEN: usize = 64;
/// The longest card label, in Unicode scalar values.
pub const MAX_TAG_LEN: usize = 32;
/// The most rows one read returns: one page of a table.
pub const PAGE: u32 = 1000;

// ── stored records ───────────────────────────────────────────────────────────

/// A board in the folder: what v1 kept in two maps (the creator's owned header
/// and the shared row) in one record. Returned to callers as it is stored.
#[derive(Record)]
#[table(key = "id", index(by_rank = ["rank"]))]
pub struct Board {
    /// `board-<ms>-<8 hex>`.
    pub id: String,
    pub name: String,
    /// Hidden from `listBoards` unless it asks for archived boards.
    pub archived: bool,
    pub rank: String,
    /// The creator's account. Only they may delete the board.
    pub created_by: String,
    /// Unix milliseconds (the log entry's time).
    pub created_at: u64,
}

/// A list (column) on a board. Returned to callers as it is stored.
#[derive(Record)]
#[table(key = "id", index(by_board = ["board_id", "rank"]))]
pub struct BoardList {
    /// `list-<ms>-<8 hex>`.
    pub id: String,
    pub board_id: String,
    pub name: String,
    pub rank: String,
}

/// A card. Its labels are rows of [`LabelTag`], its checklist rows of
/// [`ChecklistItem`], its comments rows of [`Comment`].
#[derive(Record)]
#[table(
    key = "id",
    index(by_board = ["board_id", "rank"]),
    index(by_list = ["list_id", "rank"]),
    index(by_assignee = ["assignee", "board_id", "rank"]),
    count(per_list = ["list_id", "archived"]),
)]
pub struct Card {
    /// `card-<ms>-<8 hex>`.
    pub id: String,
    /// Fixed at creation: a card never moves to another board.
    pub board_id: String,
    pub list_id: String,
    pub title: String,
    /// Free text; empty when none.
    pub description: String,
    /// Free text, conventionally an account id; `None` when unassigned.
    pub assignee: Option<String>,
    /// Unix milliseconds, or `None`.
    pub due_at: Option<u64>,
    pub archived: bool,
    pub rank: String,
    /// The creator's account. Only they may delete the card.
    pub created_by: String,
    /// Unix milliseconds.
    pub created_at: u64,
}

/// One checklist line on a card. Returned to callers as it is stored.
#[derive(Record)]
#[table(
    key = "id",
    index(by_card = ["card_id", "rank"]),
    count(per_card = ["card_id"]),
    count(per_card_done = ["card_id", "done"]),
)]
pub struct ChecklistItem {
    /// `item-<ms>-<8 hex>`.
    pub id: String,
    pub card_id: String,
    pub text: String,
    pub done: bool,
    pub rank: String,
}

/// One label on one card. The key is the pair, so adding a label twice keeps
/// one row.
#[derive(Record)]
#[table(
    key = ["card_id", "label"],
    index(by_label = ["label", "card_id"]),
    index(by_card = ["card_id", "label"]),
)]
pub struct LabelTag {
    pub card_id: String,
    pub label: String,
    /// Unix milliseconds.
    pub added_at: u64,
}

/// A comment on a card. Returned to callers as it is stored.
#[derive(Record)]
#[table(key = "id", index(thread = ["card_id", "created_at"]))]
pub struct Comment {
    /// `comment-<ms>-<8 hex>`.
    pub id: String,
    pub card_id: String,
    /// The writer's account. Only they may edit or delete it.
    pub author: String,
    pub body: String,
    /// Unix milliseconds.
    pub created_at: u64,
    /// Unix milliseconds of the last edit, or `None`.
    pub edited_at: Option<u64>,
}

// ── results ──────────────────────────────────────────────────────────────────

/// A card as callers see it, with its labels and checklist progress. A plain
/// struct: a `Record` cannot hold a list.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct CardView {
    pub id: String,
    pub board_id: String,
    pub list_id: String,
    pub title: String,
    pub description: String,
    pub assignee: Option<String>,
    /// Unix milliseconds as a decimal string, or `null`.
    #[serde(with = "calimero_sdk::json::opt_u64_str")]
    pub due_at: Option<u64>,
    pub archived: bool,
    pub rank: String,
    /// Sorted; at most 1,000.
    pub labels: Vec<String>,
    /// A decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub checklist_done: u64,
    /// A decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub checklist_total: u64,
    pub created_by: String,
    /// A decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
}

/// A board with its lists and cards: what one call renders a board from.
#[derive(Serialize, AbiType)]
pub struct BoardDetail {
    pub board: Board,
    /// By rank; at most 1,000.
    pub lists: Vec<BoardList>,
    /// Every card of the board, archived ones included, by rank; at most 1,000.
    pub cards: Vec<CardView>,
}

/// A card with its checklist (by rank) and comments (oldest first).
#[derive(Serialize, AbiType)]
pub struct CardDetail {
    pub card: CardView,
    /// At most 1,000.
    pub checklist: Vec<ChecklistItem>,
    /// At most 1,000.
    pub comments: Vec<Comment>,
}

// ── state ────────────────────────────────────────────────────────────────────

/// The folder.
#[app::state(version = 1)]
pub struct MeroBoard {
    boards: Table<Board>,
    lists: Table<BoardList>,
    cards: Table<Card>,
    checklist: Table<ChecklistItem>,
    labels: Table<LabelTag>,
    comments: Table<Comment>,
}

#[app::logic]
impl MeroBoard {
    /// Starts an empty folder. The node runs it once, when the app is created;
    /// it takes no arguments.
    #[app::init]
    pub fn init() -> app::Result<Self> {
        Ok(Self::load())
    }

    // ── boards ───────────────────────────────────────────────────────────────

    /// Creates a board in this folder and returns its id,
    /// `board-<ms>-<8 hex>`, created by the caller. `name` is 1 to 64
    /// characters; `rank` places it among the folder's boards (omitted, it
    /// goes last). Emits `BoardCreated`.
    pub fn create_board(&mut self, name: String, rank: Option<String>) -> app::Result<String> {
        let created_by = account()?;
        validate_name("name", &name)?;
        let rank = match rank {
            Some(r) => checked_rank(r)?,
            None => rank_after(self.last_board_rank()?.as_deref()),
        };
        let now = env::time_now();
        let id = new_id("board", now);
        self.boards.insert(Board {
            id: id.clone(),
            name,
            archived: false,
            rank,
            created_by: created_by.clone(),
            created_at: now,
        })?;
        env::emit(
            Event::BoardCreated {
                id: id.clone(),
                created_by,
            },
            Audience::All,
        )?;
        Ok(id)
    }

    /// Renames a board (1 to 64 characters). Emits `BoardChanged`.
    pub fn rename_board(&mut self, board_id: String, name: String) -> app::Result<()> {
        validate_name("name", &name)?;
        self.edit_board(&board_id, |b| b.name = name)?;
        env::emit(Event::BoardChanged { id: board_id }, Audience::All)?;
        Ok(())
    }

    /// Archives or unarchives a board. Archived boards are hidden from
    /// `listBoards` unless it asks for them. Emits `BoardChanged`.
    pub fn set_board_archived(&mut self, board_id: String, archived: bool) -> app::Result<()> {
        self.edit_board(&board_id, |b| b.archived = archived)?;
        env::emit(Event::BoardChanged { id: board_id }, Audience::All)?;
        Ok(())
    }

    /// Reorders a board among the folder's boards: `rank` strictly between its
    /// new neighbours' ranks. Emits `BoardChanged`.
    pub fn move_board(&mut self, board_id: String, rank: String) -> app::Result<()> {
        let rank = checked_rank(rank)?;
        self.edit_board(&board_id, |b| b.rank = rank)?;
        env::emit(Event::BoardChanged { id: board_id }, Audience::All)?;
        Ok(())
    }

    /// Lists the folder's boards by rank; `includeArchived: false` hides
    /// archived ones. At most the first 1,000.
    #[app::view]
    pub fn list_boards(&self, include_archived: bool) -> app::Result<Vec<Board>> {
        let mut out = Vec::new();
        let mut opts = FindOpts::default().limit(PAGE);
        loop {
            let page = self.boards.find("byRank", &[], opts)?;
            for board in page.items {
                if include_archived || !board.archived {
                    out.push(board);
                    if out.len() == PAGE as usize {
                        return Ok(out);
                    }
                }
            }
            match page.next {
                Some(next) => opts = FindOpts::default().limit(PAGE).cursor(next),
                None => return Ok(out),
            }
        }
    }

    // ── lists ────────────────────────────────────────────────────────────────

    /// Adds a list (column) to a board and returns its id, `list-<ms>-<8 hex>`.
    /// `name` is 1 to 64 characters; `rank` places it among the board's lists
    /// (omitted, it goes last). `NotFound` for an unknown board. Emits
    /// `ListCreated`.
    pub fn create_list(
        &mut self,
        board_id: String,
        name: String,
        rank: Option<String>,
    ) -> app::Result<String> {
        validate_name("name", &name)?;
        self.require_board(&board_id)?;
        let rank = match rank {
            Some(r) => checked_rank(r)?,
            None => rank_after(
                self.last_rank(&self.lists, "byBoard", &board_id, |l| &l.rank)?
                    .as_deref(),
            ),
        };
        let id = new_id("list", env::time_now());
        self.lists.insert(BoardList {
            id: id.clone(),
            board_id: board_id.clone(),
            name,
            rank,
        })?;
        env::emit(
            Event::ListCreated {
                id: id.clone(),
                board_id,
            },
            Audience::All,
        )?;
        Ok(id)
    }

    /// Renames a list (1 to 64 characters). Emits `ListChanged`.
    pub fn rename_list(&mut self, list_id: String, name: String) -> app::Result<()> {
        validate_name("name", &name)?;
        let board_id = self.require_list(&list_id)?.board_id;
        let _ = self.lists.update(&list_id, |l| l.name = name)?;
        env::emit(
            Event::ListChanged {
                id: list_id,
                board_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Reorders a list among its board's lists. Emits `ListChanged`.
    pub fn move_list(&mut self, list_id: String, rank: String) -> app::Result<()> {
        let rank = checked_rank(rank)?;
        let board_id = self.require_list(&list_id)?.board_id;
        let _ = self.lists.update(&list_id, |l| l.rank = rank)?;
        env::emit(
            Event::ListChanged {
                id: list_id,
                board_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Deletes a list. `Invalid` while it still holds an unarchived card: move
    /// or archive them first. Archived cards in it stay on the board, in no
    /// list. Emits `ListDeleted`.
    pub fn delete_list(&mut self, list_id: String) -> app::Result<()> {
        let board_id = self.require_list(&list_id)?.board_id;
        let live = self.cards.count(
            "perList",
            &[KeyPart::Str(list_id.clone()), KeyPart::Bool(false)],
        )?;
        if live > 0 {
            return Err(invalid(
                "list still holds cards; move or archive them first",
            ));
        }
        let _ = self.lists.remove(&list_id)?;
        env::emit(
            Event::ListDeleted {
                id: list_id,
                board_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    // ── cards ────────────────────────────────────────────────────────────────

    /// Creates a card in a list of a board and returns its id,
    /// `card-<ms>-<8 hex>`, created by the caller. `title` is 1 to 64
    /// characters and each label 1 to 32; `description`, `assignee`, `dueAt`
    /// (unix milliseconds), `labels` and `rank` are optional (`rank` omitted,
    /// it goes last in the list, after archived cards too). `NotFound` for an
    /// unknown board or list, `Invalid` for a list on another board. Emits
    /// `CardCreated`.
    // Each argument is a named field of the ABI; a params struct would change it.
    #[allow(clippy::too_many_arguments)]
    pub fn create_card(
        &mut self,
        board_id: String,
        list_id: String,
        title: String,
        description: Option<String>,
        assignee: Option<String>,
        due_at: Option<u64>,
        labels: Option<Vec<String>>,
        rank: Option<String>,
    ) -> app::Result<String> {
        let created_by = account()?;
        validate_name("title", &title)?;
        self.require_board(&board_id)?;
        if self.require_list(&list_id)?.board_id != board_id {
            return Err(invalid("list is not on this board"));
        }
        let labels = labels.unwrap_or_default();
        for label in &labels {
            validate_tag(label)?;
        }
        let rank = match rank {
            Some(r) => checked_rank(r)?,
            None => rank_after(
                self.last_rank(&self.cards, "byList", &list_id, |c| &c.rank)?
                    .as_deref(),
            ),
        };
        let now = env::time_now();
        let id = new_id("card", now);
        self.cards.insert(Card {
            id: id.clone(),
            board_id: board_id.clone(),
            list_id,
            title,
            description: description.unwrap_or_default(),
            assignee,
            due_at,
            archived: false,
            rank,
            created_by: created_by.clone(),
            created_at: now,
        })?;
        for label in labels {
            self.put_label(&id, label, now)?;
        }
        env::emit(
            Event::CardCreated {
                id: id.clone(),
                board_id,
                created_by,
            },
            Audience::All,
        )?;
        Ok(id)
    }

    /// Moves a card to a list on the same board, at a rank: the drag. `Invalid`
    /// for a list on another board. Emits `CardMoved`.
    pub fn move_card(&mut self, card_id: String, list_id: String, rank: String) -> app::Result<()> {
        let rank = checked_rank(rank)?;
        let board_id = self.require_card(&card_id)?.board_id;
        if self.require_list(&list_id)?.board_id != board_id {
            return Err(invalid("list is not on the card's board"));
        }
        let target = list_id.clone();
        let _ = self.cards.update(&card_id, |c| {
            c.list_id = target;
            c.rank = rank;
        })?;
        env::emit(
            Event::CardMoved {
                id: card_id,
                board_id,
                list_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Replaces a card's title (1 to 64 characters). Emits `CardChanged`.
    pub fn set_card_title(&mut self, card_id: String, title: String) -> app::Result<()> {
        validate_name("title", &title)?;
        self.edit_card(card_id, |c| c.title = title)
    }

    /// Replaces a card's description; empty clears it. Emits `CardChanged`.
    pub fn set_card_description(
        &mut self,
        card_id: String,
        description: String,
    ) -> app::Result<()> {
        self.edit_card(card_id, |c| c.description = description)
    }

    /// Sets or clears (`null`) a card's assignee: free text, conventionally an
    /// account id. Emits `CardChanged`.
    pub fn set_card_assignee(
        &mut self,
        card_id: String,
        assignee: Option<String>,
    ) -> app::Result<()> {
        self.edit_card(card_id, |c| c.assignee = assignee)
    }

    /// Sets or clears (`null`) a card's due date, unix milliseconds. Emits
    /// `CardChanged`.
    pub fn set_card_due(&mut self, card_id: String, due_at: Option<u64>) -> app::Result<()> {
        self.edit_card(card_id, |c| c.due_at = due_at)
    }

    /// Archives or unarchives a card. Archived cards stay in `getBoard`,
    /// flagged `archived`; clients hide them from the board view. Emits
    /// `CardChanged`.
    pub fn set_card_archived(&mut self, card_id: String, archived: bool) -> app::Result<()> {
        self.edit_card(card_id, |c| c.archived = archived)
    }

    /// Adds a label (1 to 32 characters) to a card; adding it twice keeps one.
    /// Emits `CardChanged`.
    pub fn add_label(&mut self, card_id: String, label: String) -> app::Result<()> {
        validate_tag(&label)?;
        let board_id = self.require_card(&card_id)?.board_id;
        self.put_label(&card_id, label, env::time_now())?;
        env::emit(
            Event::CardChanged {
                id: card_id,
                board_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Removes a label from a card; removing one it lacks succeeds. Emits
    /// `CardChanged` either way.
    pub fn remove_label(&mut self, card_id: String, label: String) -> app::Result<()> {
        let board_id = self.require_card(&card_id)?.board_id;
        let _removed = self.labels.remove(&(card_id.clone(), label))?;
        env::emit(
            Event::CardChanged {
                id: card_id,
                board_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Shows one card with its checklist (by rank) and comments (oldest
    /// first), at most 1,000 of each. `NotFound` for an unknown card.
    #[app::view]
    pub fn get_card(&self, card_id: String) -> app::Result<CardDetail> {
        let card = self.require_card(&card_id)?;
        let checklist = self
            .checklist
            .find(
                "byCard",
                &[KeyPart::Str(card_id.clone())],
                FindOpts::default().limit(PAGE),
            )?
            .items;
        let comments = self
            .comments
            .find(
                "thread",
                &[KeyPart::Str(card_id)],
                FindOpts::default().limit(PAGE),
            )?
            .items;
        Ok(CardDetail {
            card: self.view_of(card)?,
            checklist,
            comments,
        })
    }

    // ── checklist ────────────────────────────────────────────────────────────

    /// Adds a checklist line to a card and returns its id, `item-<ms>-<8 hex>`.
    /// `text` must not be blank; `rank` omitted, it goes last. Emits
    /// `ChecklistChanged`.
    pub fn add_checklist_item(
        &mut self,
        card_id: String,
        text: String,
        rank: Option<String>,
    ) -> app::Result<String> {
        validate_text("text", &text)?;
        self.require_card(&card_id)?;
        let rank = match rank {
            Some(r) => checked_rank(r)?,
            None => rank_after(
                self.last_rank(&self.checklist, "byCard", &card_id, |i| &i.rank)?
                    .as_deref(),
            ),
        };
        let id = new_id("item", env::time_now());
        self.checklist.insert(ChecklistItem {
            id: id.clone(),
            card_id: card_id.clone(),
            text,
            done: false,
            rank,
        })?;
        env::emit(Event::ChecklistChanged { card_id }, Audience::All)?;
        Ok(id)
    }

    /// Replaces a checklist line's text; it must not be blank. Emits
    /// `ChecklistChanged`.
    pub fn set_checklist_item_text(&mut self, item_id: String, text: String) -> app::Result<()> {
        validate_text("text", &text)?;
        self.edit_item(item_id, |i| i.text = text)
    }

    /// Ticks or unticks a checklist line. Emits `ChecklistChanged`.
    pub fn set_checklist_item_done(&mut self, item_id: String, done: bool) -> app::Result<()> {
        self.edit_item(item_id, |i| i.done = done)
    }

    /// Reorders a checklist line. Emits `ChecklistChanged`.
    pub fn move_checklist_item(&mut self, item_id: String, rank: String) -> app::Result<()> {
        let rank = checked_rank(rank)?;
        self.edit_item(item_id, |i| i.rank = rank)
    }

    /// Removes a checklist line. Emits `ChecklistChanged`.
    pub fn remove_checklist_item(&mut self, item_id: String) -> app::Result<()> {
        let card_id = self.require_item(&item_id)?.card_id;
        let _ = self.checklist.remove(&item_id)?;
        env::emit(Event::ChecklistChanged { card_id }, Audience::All)?;
        Ok(())
    }

    // ── comments ─────────────────────────────────────────────────────────────

    /// Posts a comment on a card and returns its id, `comment-<ms>-<8 hex>`,
    /// with the caller as its author. The body must not be blank. Emits
    /// `CommentAdded`.
    pub fn add_comment(&mut self, card_id: String, body: String) -> app::Result<String> {
        let author = account()?;
        validate_text("body", &body)?;
        self.require_card(&card_id)?;
        let now = env::time_now();
        let id = new_id("comment", now);
        self.comments.insert(Comment {
            id: id.clone(),
            card_id: card_id.clone(),
            author,
            body,
            created_at: now,
            edited_at: None,
        })?;
        env::emit(
            Event::CommentAdded {
                id: id.clone(),
                card_id,
            },
            Audience::All,
        )?;
        Ok(id)
    }

    /// Replaces a comment's text; it must not be blank, and `editedAt` is
    /// stamped. Only its author may: anyone else gets `Forbidden`. Emits
    /// `CommentEdited`.
    pub fn edit_comment(&mut self, comment_id: String, body: String) -> app::Result<()> {
        validate_text("body", &body)?;
        self.require_comment_author(&comment_id, "edit")?;
        let now = env::time_now();
        let _ = self.comments.update(&comment_id, |c| {
            c.body = body;
            c.edited_at = Some(now);
        })?;
        env::emit(Event::CommentEdited { id: comment_id }, Audience::All)?;
        Ok(())
    }

    /// Deletes a comment. Only its author may: anyone else gets `Forbidden`.
    /// Emits `CommentDeleted`.
    pub fn delete_comment(&mut self, comment_id: String) -> app::Result<()> {
        self.require_comment_author(&comment_id, "delete")?;
        let _ = self.comments.remove(&comment_id)?;
        env::emit(Event::CommentDeleted { id: comment_id }, Audience::All)?;
        Ok(())
    }

    // ── deletes and queries ──────────────────────────────────────────────────

    /// Deletes a card with its checklist, labels and whole comment thread.
    /// Only its creator may: anyone else gets `Forbidden`. Emits `CardDeleted`.
    pub fn delete_card(&mut self, card_id: String) -> app::Result<()> {
        let card = self.require_card(&card_id)?;
        if account()? != card.created_by {
            return Err(forbidden("only the creator may delete this card"));
        }
        self.remove_card(&card_id)?;
        env::emit(
            Event::CardDeleted {
                id: card_id,
                board_id: card.board_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Deletes a board with its lists and every card on it (anyone's), with
    /// their checklists, labels and comments. Only the board's creator may:
    /// anyone else gets `Forbidden`. Emits `BoardDeleted`.
    pub fn delete_board(&mut self, board_id: String) -> app::Result<()> {
        let board = self.require_board(&board_id)?;
        if account()? != board.created_by {
            return Err(forbidden("only the creator may delete this board"));
        }
        let on_board = [KeyPart::Str(board_id.clone())];
        // A page at a time from the start: each pass removes what it read.
        loop {
            let page = self
                .cards
                .find("byBoard", &on_board, FindOpts::default().limit(PAGE))?;
            if page.items.is_empty() {
                break;
            }
            for card in page.items {
                self.remove_card(&card.id)?;
            }
        }
        let _ = self.lists.remove_by("byBoard", &on_board, u64::MAX)?;
        let _ = self.boards.remove(&board_id)?;
        env::emit(Event::BoardDeleted { id: board_id }, Audience::All)?;
        Ok(())
    }

    /// Shows a board with its lists and every card (archived ones included,
    /// each flagged `archived`), both by rank: one call renders a board. At
    /// most 1,000 lists and 1,000 cards. `NotFound` for an unknown board.
    #[app::view]
    pub fn get_board(&self, board_id: String) -> app::Result<BoardDetail> {
        let board = self.require_board(&board_id)?;
        let on_board = [KeyPart::Str(board_id)];
        let lists = self
            .lists
            .find("byBoard", &on_board, FindOpts::default().limit(PAGE))?
            .items;
        let cards = self
            .cards
            .find("byBoard", &on_board, FindOpts::default().limit(PAGE))?
            .items
            .into_iter()
            .map(|c| self.view_of(c))
            .collect::<app::Result<Vec<_>>>()?;
        Ok(BoardDetail {
            board,
            lists,
            cards,
        })
    }

    /// Lists cards across the folder, narrowed by exact `boardId`, `listId`,
    /// `assignee` and `label` (`null` for no filter); `includeArchived: false`
    /// hides archived cards. Sorted by board, then rank; at most the first
    /// 1,000 matches.
    #[app::view]
    pub fn list_cards(
        &self,
        board_id: Option<String>,
        list_id: Option<String>,
        assignee: Option<String>,
        label: Option<String>,
        include_archived: bool,
    ) -> app::Result<Vec<CardView>> {
        let keep = |c: &Card| {
            (include_archived || !c.archived)
                && board_id.as_ref().is_none_or(|b| &c.board_id == b)
                && list_id.as_ref().is_none_or(|l| &c.list_id == l)
                && assignee
                    .as_ref()
                    .is_none_or(|a| c.assignee.as_ref() == Some(a))
        };

        // A label filter alone reads the label's rows: no index of cards holds it.
        if let (Some(wanted), None) = (&label, &list_id) {
            let mut cards = Vec::new();
            let mut opts = FindOpts::default().limit(PAGE);
            loop {
                let page = self
                    .labels
                    .find("byLabel", &[KeyPart::Str(wanted.clone())], opts)?;
                for tag in page.items {
                    if let Some(card) = self.cards.get(&tag.card_id)? {
                        if keep(&card) {
                            cards.push(card);
                        }
                    }
                }
                match page.next {
                    Some(next) => opts = FindOpts::default().limit(PAGE).cursor(next),
                    None => break,
                }
            }
            cards.sort_by(|a, b| (&a.board_id, &a.rank, &a.id).cmp(&(&b.board_id, &b.rank, &b.id)));
            cards.truncate(PAGE as usize);
            return cards.into_iter().map(|c| self.view_of(c)).collect();
        }

        // Otherwise the narrowest index, in (board, rank) order, filtered as it goes.
        let (index, prefix) = match (&list_id, &assignee, &board_id) {
            (Some(l), _, _) => ("byList", vec![KeyPart::Str(l.clone())]),
            (None, Some(a), _) => ("byAssignee", vec![KeyPart::Str(a.clone())]),
            (None, None, Some(b)) => ("byBoard", vec![KeyPart::Str(b.clone())]),
            (None, None, None) => ("byBoard", Vec::new()),
        };
        let mut out = Vec::new();
        let mut opts = FindOpts::default().limit(PAGE);
        loop {
            let page = self.cards.find(index, &prefix, opts)?;
            for card in page.items {
                if !keep(&card) {
                    continue;
                }
                let view = self.view_of(card)?;
                if label.as_ref().is_none_or(|l| view.labels.contains(l)) {
                    out.push(view);
                    if out.len() == PAGE as usize {
                        return Ok(out);
                    }
                }
            }
            match page.next {
                Some(next) => opts = FindOpts::default().limit(PAGE).cursor(next),
                None => return Ok(out),
            }
        }
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    /// An existing board, or `NotFound`.
    fn require_board(&self, board_id: &str) -> app::Result<Board> {
        self.boards
            .get(board_id)?
            .ok_or_else(|| not_found(board_id))
    }

    /// An existing list, or `NotFound`.
    fn require_list(&self, list_id: &str) -> app::Result<BoardList> {
        self.lists.get(list_id)?.ok_or_else(|| not_found(list_id))
    }

    /// An existing card, or `NotFound`.
    fn require_card(&self, card_id: &str) -> app::Result<Card> {
        self.cards.get(card_id)?.ok_or_else(|| not_found(card_id))
    }

    /// An existing checklist line, or `NotFound`.
    fn require_item(&self, item_id: &str) -> app::Result<ChecklistItem> {
        self.checklist
            .get(item_id)?
            .ok_or_else(|| not_found(item_id))
    }

    /// Applies an edit to an existing board; its index follows.
    fn edit_board(&mut self, board_id: &str, edit: impl FnOnce(&mut Board)) -> app::Result<()> {
        if !self.boards.update(board_id, edit)? {
            return Err(not_found(board_id));
        }
        Ok(())
    }

    /// Applies an edit to an existing card (its indexes and counts follow)
    /// and emits `CardChanged`.
    fn edit_card(&mut self, card_id: String, edit: impl FnOnce(&mut Card)) -> app::Result<()> {
        let board_id = self.require_card(&card_id)?.board_id;
        let _ = self.cards.update(&card_id, edit)?;
        env::emit(
            Event::CardChanged {
                id: card_id,
                board_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Applies an edit to an existing checklist line and emits `ChecklistChanged`.
    fn edit_item(
        &mut self,
        item_id: String,
        edit: impl FnOnce(&mut ChecklistItem),
    ) -> app::Result<()> {
        let card_id = self.require_item(&item_id)?.card_id;
        let _ = self.checklist.update(&item_id, edit)?;
        env::emit(Event::ChecklistChanged { card_id }, Audience::All)?;
        Ok(())
    }

    /// The highest rank in the folder, archived boards included.
    fn last_board_rank(&self) -> app::Result<Option<String>> {
        Ok(self
            .boards
            .find("byRank", &[], FindOpts::default().limit(1).reverse())?
            .items
            .pop()
            .map(|b| b.rank))
    }

    /// The highest rank under `parent` in an index whose fields are
    /// `(parent, rank)`: one entry read, from the end.
    fn last_rank<T: Record>(
        &self,
        table: &Table<T>,
        index: &str,
        parent: &str,
        rank: impl Fn(&T) -> &String,
    ) -> app::Result<Option<String>> {
        Ok(table
            .find(
                index,
                &[KeyPart::Str(parent.to_owned())],
                FindOpts::default().limit(1).reverse(),
            )?
            .items
            .first()
            .map(|r| rank(r).clone()))
    }

    fn put_label(&mut self, card_id: &str, label: String, now: u64) -> app::Result<()> {
        if !self.labels.contains(&(card_id.to_owned(), label.clone()))? {
            self.labels.insert(LabelTag {
                card_id: card_id.to_owned(),
                label,
                added_at: now,
            })?;
        }
        Ok(())
    }

    /// `NotFound` for an unknown comment, `Forbidden` for anyone but its author.
    fn require_comment_author(&self, comment_id: &str, action: &str) -> app::Result<()> {
        let Some(comment) = self.comments.get(comment_id)? else {
            return Err(not_found(comment_id));
        };
        if comment.author != account()? {
            return Err(forbidden(format!(
                "only the author may {action} this comment"
            )));
        }
        Ok(())
    }

    /// Removes a card with its checklist, labels and comment thread: one pass
    /// over each index, a row costing its own writes and nothing else.
    fn remove_card(&mut self, card_id: &str) -> app::Result<()> {
        let card = [KeyPart::Str(card_id.to_owned())];
        let _ = self.checklist.remove_by("byCard", &card, u64::MAX)?;
        let _ = self.labels.remove_by("byCard", &card, u64::MAX)?;
        let _ = self.comments.remove_by("thread", &card, u64::MAX)?;
        let _ = self.cards.remove(card_id)?;
        Ok(())
    }

    /// The card with its labels (sorted) and checklist progress.
    fn view_of(&self, card: Card) -> app::Result<CardView> {
        let on_card = [KeyPart::Str(card.id.clone())];
        let labels = self
            .labels
            .find("byCard", &on_card, FindOpts::default().limit(PAGE))?
            .items
            .into_iter()
            .map(|t| t.label)
            .collect();
        let checklist_total = self.checklist.count("perCard", &on_card)?;
        let checklist_done = self.checklist.count(
            "perCardDone",
            &[KeyPart::Str(card.id.clone()), KeyPart::Bool(true)],
        )?;
        Ok(CardView {
            id: card.id,
            board_id: card.board_id,
            list_id: card.list_id,
            title: card.title,
            description: card.description,
            assignee: card.assignee,
            due_at: card.due_at,
            archived: card.archived,
            rank: card.rank,
            labels,
            checklist_done,
            checklist_total,
            created_by: card.created_by,
            created_at: card.created_at,
        })
    }
}

/// A typed failure: `422 APP_ERROR` with `{ code, fields }` on the wire. v1's
/// `{ kind, data }` kinds, with the data string as a named field.
#[app::error]
pub enum Error {
    /// No board, list, card, checklist line or comment with this id.
    NotFound { id: String },
    /// An argument broke a rule; `message` says which.
    Invalid { message: String },
    /// The caller is not the creator (a board, a card) or the author (a comment).
    Forbidden { message: String },
}

/// A change to the folder, emitted to everyone the app reaches after the write
/// that caused it. v1's events, with camelCase field names.
#[app::event]
pub enum Event {
    /// A board was created.
    BoardCreated { id: String, created_by: String },
    /// A board was renamed, moved, archived or unarchived.
    BoardChanged { id: String },
    /// A board was deleted, with everything on it.
    BoardDeleted { id: String },
    /// A list was added to a board.
    ListCreated { id: String, board_id: String },
    /// A list was renamed or moved.
    ListChanged { id: String, board_id: String },
    /// A list was deleted.
    ListDeleted { id: String, board_id: String },
    /// A card was created.
    CardCreated {
        id: String,
        board_id: String,
        created_by: String,
    },
    /// A card moved to a list, at a rank.
    CardMoved {
        id: String,
        board_id: String,
        list_id: String,
    },
    /// A card's title, description, assignee, due date, archive flag or labels changed.
    CardChanged { id: String, board_id: String },
    /// A card was deleted, with its checklist, labels and comments.
    CardDeleted { id: String, board_id: String },
    /// A card's checklist changed.
    ChecklistChanged { card_id: String },
    /// A comment was posted.
    CommentAdded { id: String, card_id: String },
    /// A comment was edited by its author.
    CommentEdited { id: String },
    /// A comment was deleted by its author.
    CommentDeleted { id: String },
}

// ── helpers ──────────────────────────────────────────────────────────────────

/// The account the caller acts for (a signed-in account, or an API key acting
/// for one): what `createdBy` and `author` record and the delete and edit
/// rules compare.
fn account() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) | Caller::ApiKey { account, .. } => Ok(account),
        Caller::Public | Caller::System | Caller::App(_) | Caller::Visitor { .. } => {
            Err(AppError::login_required())
        }
    }
}

/// `{prefix}-{ms}-{8 hex}`, as v1 minted it. The random bytes are seeded per
/// logged run, so a replay mints the same id.
fn new_id(prefix: &str, now: u64) -> String {
    let hex: String = env::random_bytes(4)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{prefix}-{now}-{hex}")
}

fn not_found(id: &str) -> AppError {
    Error::NotFound { id: id.to_owned() }.into()
}

fn invalid(message: impl Into<String>) -> AppError {
    Error::Invalid {
        message: message.into(),
    }
    .into()
}

fn forbidden(message: impl Into<String>) -> AppError {
    Error::Forbidden {
        message: message.into(),
    }
    .into()
}

/// A board or list name, or a card title: not blank, at most 64 characters.
fn validate_name(field: &str, value: &str) -> app::Result<()> {
    if value.trim().is_empty() {
        return Err(invalid(format!("{field} must not be empty")));
    }
    if value.chars().count() > MAX_NAME_LEN {
        return Err(invalid(format!(
            "{field} must be at most {MAX_NAME_LEN} characters"
        )));
    }
    Ok(())
}

/// A card label: not blank, at most 32 characters.
fn validate_tag(label: &str) -> app::Result<()> {
    if label.trim().is_empty() {
        return Err(invalid("label must not be empty"));
    }
    if label.chars().count() > MAX_TAG_LEN {
        return Err(invalid(format!(
            "label must be at most {MAX_TAG_LEN} characters"
        )));
    }
    Ok(())
}

/// Free text that must say something (a comment, a checklist line).
fn validate_text(field: &str, value: &str) -> app::Result<()> {
    if value.trim().is_empty() {
        return Err(invalid(format!("{field} must not be empty")));
    }
    Ok(())
}

/// The rank, if it is one ([`validate_rank`]); else `Invalid`.
fn checked_rank(rank: String) -> app::Result<String> {
    validate_rank(&rank).map_err(invalid)?;
    Ok(rank)
}
