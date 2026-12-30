//! Hyperfeed Docs on core's component SDK (`calimero-sdk`): a workspace of
//! folders, each holding rich-text documents its members edit together.
//!
//! # Instances
//!
//! v1 was a two-service bundle: a `registry` context per namespace and a `docs`
//! context per folder. A component bundle has one service, so this one
//! component carries both method sets and the frontend creates two kinds of
//! instance from it:
//!
//! - **the workspace's registry**: one instance per organization (org access),
//!   holding the managers, the workspace tags and the saved views. It is called
//!   with the registry methods only;
//! - **a folder's documents**: one instance per folder, a team of the
//!   organization (team access), holding that folder's documents, their tags and
//!   comments. It is called with the docs methods only.
//!
//! The node decides who reaches an instance at all (the organization, or the
//! folder's team, with Restricted folders as invite-only teams), and refuses
//! every write by a member whose team row is read-only (`403`). Everything
//! finer is checked here against `env::caller()`, as stated on each method.
//!
//! # State
//!
//! The leader applies every write in one log, so state is plain data. The text
//! stays a sequence CRDT because editors send edits typed against a view that
//! is no longer current: a title and every block's body are each a `RichText`
//! (Tree-Fugue characters + Peritext marks, core#4813) under its own name. A
//! document's block order is a `List` of block ids in `order`: an insert or a
//! move names the block it goes after by id, which stays where it was meant
//! however the order changed since, and costs a few writes wherever the block
//! is. A deleted block keeps its item, marked deleted, so a block inserted
//! after it still lands where it was. What v1's
//! `RichDocument`, anchors and undo tokens did on top is rebuilt in
//! [`rich`]: see that module.
//!
//! Every change a client sees, compared with v1, is in `apps/mero-docs/README.md`,
//! "What changed in the port".

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write as _;

use base64::prelude::{Engine as _, BASE64_STANDARD};
use calimero_feed_link as feed_link;
use calimero_sdk::env::Caller;
use calimero_sdk::files;
use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};

pub mod rich;
pub mod search;

use rich::{Change, Run, Span};

/// The longest title, in Unicode scalar values.
pub const MAX_TITLE_LEN: usize = 1024;
/// The longest comment, in Unicode scalar values.
pub const MAX_COMMENT_LEN: usize = 10_000;
/// The longest block text, in Unicode scalar values.
pub const MAX_BLOCK_TEXT_LEN: usize = 100_000;
/// The longest tag name, in Unicode scalar values.
pub const MAX_TAG_NAME_LEN: usize = 32;
/// The longest tag key, in bytes.
pub const TAG_KEY_MAX: usize = 64;
/// The longest `searchDocs` query, in bytes.
pub const MAX_DOC_SEARCH_QUERY: usize = 256;
/// Hits per `searchDocs` page unless the caller asks for fewer.
pub const DEFAULT_DOC_SEARCH_LIMIT: u32 = 20;
/// The most hits one `searchDocs` page returns.
pub const MAX_DOC_SEARCH_LIMIT: u32 = 100;
/// The largest file `addFile` takes, in bytes: the most one call's body carries.
pub const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// The longest name a file of a folder may have, in characters.
pub const MAX_FILE_NAME_LEN: usize = 255;
/// An image or file block's `url` attribute starts with this, then the file id.
const MAX_URL_LEN: usize = 2048;
/// How the fragment of a link copied in another app starts, before its secret.
const TICKET_FRAGMENT: &str = "#show-ticket=";
const FILE_URL_PREFIX: &str = "blob:";
/// The attribute that names a stored file.
const FILE_URL_KEY: &str = "url";
/// Hex characters in a file id.
const FILE_ID_LEN: usize = 64;
/// Cells the table of an embed may have.
pub const MAX_EMBED_CELLS: usize = 2000;
/// Columns the table of an embed may have.
pub const MAX_EMBED_COLUMNS: usize = 100;
/// The longest text in one cell of an embed, in characters.
pub const MAX_EMBED_CELL_LEN: usize = 256;
/// The largest picture of an embed. It travels in a message's arguments, which hold 512 KiB.
pub const MAX_EMBED_PICTURE_BYTES: usize = 256 * 1024;
/// The attribute of a block that names an embed.
const EMBED_KEY: &str = "embed";
/// What a file must start with to be a PNG.
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
/// The method of a source app asked for the view its link names.
const EMBED_FROM_LINK: &str = "embedFromLink";
/// The longest ticket of a link, and app id, in bytes.
const MAX_TICKET_LEN: usize = 128;
/// The longest name of a document told to a source app, in characters.
const MAX_PLACE_CHARS: usize = 200;
/// The method of a source app told that an embed it fills is gone.
const EMBED_GONE: &str = "embedGone";
/// Rows read per page when a method walks a whole collection.
const BATCH: u32 = 1000;
/// Candidates one write examines for release; bounds its reads.
const SWEEP_BATCH: u32 = 100;
/// How long an unused file stays a candidate, so undo can bring it back.
const RELEASE_GRACE_MS: u64 = 24 * 60 * 60 * 1000;

// ── stored records ───────────────────────────────────────────────────────────

/// A document's header. Its title and bodies are texts named after its id
/// ([`title_of`], [`body_of`]); its block order is its `List` in `order`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DocMeta {
    /// The account that created it.
    pub created_by: String,
    /// Unix milliseconds.
    pub created_at: u64,
    /// Unix milliseconds of the last change.
    pub updated_at: u64,
    /// The account that last changed it (tags excepted, as in v1).
    pub updated_by: String,
    pub archived: bool,
}

/// A block's place in its document's order.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Placed {
    pub block: String,
    /// Mirrors [`BlockRow::deleted`], so reading the order skips deleted
    /// blocks without reading their rows.
    pub deleted: bool,
}

/// One block of a document.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BlockRow {
    pub kind: String,
    pub depth: u8,
    /// BlockNote's own attributes (a heading's `level`, an image's or a file's `url` and name):
    /// a handful per block, stored opaquely.
    pub attrs: BTreeMap<String, String>,
    /// The block's item in its document's order `List`.
    pub item: String,
    /// Deleted (or merged away): out of the document, its text kept so ids
    /// that name it still resolve.
    pub deleted: bool,
}

/// A comment, its author's alone.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CommentRow {
    pub author: String,
    pub body: String,
    /// Unix milliseconds.
    pub created_at: u64,
}

/// A workspace tag.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct TagRow {
    pub name: String,
    pub color: String,
    /// A deleted tag is a permanent tombstone: its key is never reused.
    pub deleted: bool,
}

/// A saved view.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ViewRow {
    pub name: String,
    pub query: String,
    /// The account that first saved it.
    pub created_by: String,
}

/// A file or a link kept in the folder itself, beside its documents.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FolderFileRow {
    /// Empty for a link nobody named.
    pub name: String,
    /// The stored bytes: an id the `file` view answers. Empty for a link.
    pub file: String,
    pub size: u64,
    /// The address of a link.
    pub url: Option<String>,
    /// The embed a link to a sheet or a board shows.
    pub embed: Option<String>,
    pub added_by: String,
    pub added_at: u64,
}

/// A view of a sheet or a board of another app, kept here so everyone who opens
/// the document sees it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct EmbedRow {
    /// The app instance that fills it: the one a link named, else the first one that sent it a view.
    pub source: Option<String>,
    /// `sheet` or `design`; empty until the first view.
    pub kind: String,
    pub name: String,
    /// What to open in the source: the `item` of its `?open=` link.
    pub item: String,
    pub rows: Vec<Vec<String>>,
    /// The stored picture's file id.
    pub picture: Option<String>,
    pub updated_at: u64,
    /// The source stopped sharing it.
    pub stopped: bool,
    /// The source did not know the link it was asked with.
    pub refused: bool,
    /// The message to the app a link named was never delivered.
    pub unreachable: bool,
}

// ── results ──────────────────────────────────────────────────────────────────

/// A document's header as callers see it. The body is read through
/// `getDocument` / `getBlockDelta`.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DocView {
    pub id: String,
    pub title: String,
    /// Tag keys, sorted; the registry maps each to a name and colour.
    pub tags: Vec<String>,
    pub archived: bool,
    /// Unix milliseconds, a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
    /// Unix milliseconds, a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
    pub created_by: String,
    pub updated_by: String,
    /// Whether the caller may delete it: the rule `deleteDoc` enforces.
    pub can_delete: bool,
}

/// A file or a link kept in the folder itself, as callers see it.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct FolderFileView {
    pub id: String,
    /// A link nobody named has the name of the sheet or board it shows, else its site's.
    pub name: String,
    /// The stored bytes: the id to read with the `file` view. Empty for a link.
    pub file: String,
    /// Where a link goes; null for a file.
    pub url: Option<String>,
    /// The embed a link to a sheet or a board shows: the id to read with `embed`.
    pub embed: Option<String>,
    /// What that embed shows, `sheet` or `design`; empty before its first view, or without one.
    pub shows: String,
    /// Bytes, a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub size: u64,
    pub added_by: String,
    /// Unix milliseconds, a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub added_at: u64,
    /// Whether the caller may delete it: the rule `deleteFolderFile` enforces.
    pub can_delete: bool,
}

/// The title with the id of each of its characters.
#[derive(Serialize, AbiType)]
pub struct TitleState {
    pub text: String,
    pub ids: Vec<Run>,
}

/// What `titleApplyDeltaOn` did; the title comes back either way.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct TitleApplied {
    /// Whether the steps were written.
    pub applied: bool,
    /// The undo token for `titleUndo`; `null` on a refusal.
    pub token: Option<String>,
    /// The title after the write, or the current title on a refusal.
    pub text: String,
    /// The gap after this write's last change, or on a refusal the anchor sent.
    pub anchor: Option<String>,
    /// Where `anchor` sits in `text`.
    pub anchor_pos: Option<u32>,
    pub ids: Vec<Run>,
}

/// What `applyDeltaOn` did; the block's spans come back either way.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub applied: bool,
    pub token: Option<String>,
    pub spans: Vec<Span>,
    pub anchor: Option<String>,
    pub anchor_pos: Option<u32>,
    pub ids: Vec<Run>,
}

/// One rendered block.
#[derive(Serialize, AbiType)]
pub struct Block {
    /// The block id every method takes as `block`. Opaque.
    pub id: String,
    pub kind: String,
    pub depth: u8,
    pub attrs: BTreeMap<String, String>,
    pub spans: Vec<Span>,
    /// The id of each character of `spans`, as runs.
    pub ids: Vec<Run>,
}

/// One document `searchDocs` found.
#[derive(Serialize, AbiType)]
pub struct DocSearchHit {
    pub id: String,
    pub title: String,
    /// The title or body around the first match, matched words in `<b>`.
    pub snippet: String,
    /// Higher is better.
    pub score: f32,
    pub archived: bool,
}

/// A page of `searchDocs`.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DocSearchPage {
    pub hits: Vec<DocSearchHit>,
    /// Documents matched in all, a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub total: u64,
    /// Pass back as `cursor` for the next page; `null` on the last.
    pub next_cursor: Option<u32>,
}

/// A comment as callers see it.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct CommentView {
    pub id: String,
    pub author: String,
    pub doc_id: String,
    pub body: String,
    /// Unix milliseconds, a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
}

/// A workspace tag.
#[derive(Serialize, AbiType)]
pub struct TagView {
    pub key: String,
    pub name: String,
    pub color: String,
    pub deleted: bool,
}

/// A saved view.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ViewView {
    pub id: String,
    pub name: String,
    pub query: String,
    pub created_by: String,
}

/// Where the caller's alerts go, as `myFeed` returns it to them alone: enough to
/// connect their other folders to the same feed.
#[derive(Debug, Clone, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MyFeed {
    pub feed: String,
    pub code: String,
    /// When it lapses unless they keep using this app: ms since the epoch.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub until: u64,
}

/// A view of a sheet or a board of another app, as callers see it.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct EmbedView {
    pub id: String,
    /// `waiting` until the first view arrives, `live`, `stopped` once its
    /// source no longer shares it, `refused` when its link no longer works, or
    /// `unreachable` when the app its link names is in another organization, or gone.
    pub state: String,
    /// `sheet` or `design`; empty while waiting.
    pub kind: String,
    /// The app instance it comes from.
    pub source: Option<String>,
    pub name: String,
    /// What to open in the source.
    pub item: String,
    /// A sheet's cells, row by row, as text.
    pub rows: Vec<Vec<String>>,
    /// The picture's file id, when there is one: `embedPicture` answers its bytes.
    pub picture: Option<String>,
    /// When the last view arrived, or when it was asked for while waiting: Unix
    /// milliseconds, a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
}

// ── state ────────────────────────────────────────────────────────────────────

/// One instance: a folder's documents, or a workspace's registry.
#[app::state(version = 1)]
pub struct MeroDocs {
    // ---- a folder's documents
    /// doc id -> header.
    docs: UnorderedMap<String, DocMeta>,
    /// (doc, tag key): a document's tags.
    doc_tags: Set<(String, String)>,
    /// (doc, block id) -> the block.
    blocks: UnorderedMap<(String, String), BlockRow>,
    /// doc -> its blocks in order, deleted ones included (marked), so an
    /// insert after a deleted block still lands where it was.
    order: UnorderedMap<String, List<Placed>>,
    /// (doc, comment id) -> the comment.
    comments: UnorderedMap<(String, String), CommentRow>,
    /// comment id -> its document.
    comment_docs: UnorderedMap<String, String>,
    /// Comments on live documents.
    comment_total: Counter,
    /// file id -> the file `addFile` stored, named by image and file blocks'
    /// `url` attribute as `blob:<file id>`. Named for what it first held.
    images: UnorderedMap<String, BlobRef>,
    /// file id -> when nothing last named it; released after `RELEASE_GRACE_MS` if still unused.
    releasing: UnorderedMap<String, u64>,
    /// Where the next sweep of `releasing` resumes; empty = the start.
    release_from: Cell<String>,
    /// folder file id -> a file kept in the folder itself, beside its documents.
    folder_files: UnorderedMap<String, FolderFileRow>,
    /// embed id -> the last view another app sent for it.
    embeds: UnorderedMap<String, EmbedRow>,
    /// embed id -> its picture: replaced with the next one, so it is not in `images`.
    embed_pictures: UnorderedMap<String, BlobRef>,
    /// embed id -> when no block last named it; dropped after `RELEASE_GRACE_MS` if still unused.
    loose_embeds: UnorderedMap<String, u64>,
    /// Account → the Hyperfeed feed that comments for them are also sent to.
    feeds: UnorderedMap<String, feed_link::Link>,
    // ---- a workspace's registry
    /// Accounts the owner made managers.
    managers: Set<String>,
    /// tag key -> tag; deleted tags stay as tombstones.
    tags: UnorderedMap<String, TagRow>,
    /// view id -> view.
    views: UnorderedMap<String, ViewRow>,
}

/// The file id an attribute names, only for `url` holding `blob:` and 64 lowercase hex.
fn file_ref<'a>(key: &str, value: &'a str) -> Option<&'a str> {
    let id = value.strip_prefix(FILE_URL_PREFIX)?;
    let hex = id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    (key == FILE_URL_KEY && id.len() == FILE_ID_LEN && hex).then_some(id)
}

/// The stored files a block's attributes name.
fn file_ids(attrs: &BTreeMap<String, String>) -> impl Iterator<Item = &str> {
    attrs.iter().filter_map(|(k, v)| file_ref(k, v))
}

/// The embed a block's attributes name.
fn embed_id(attrs: &BTreeMap<String, String>) -> Option<&String> {
    attrs.get(EMBED_KEY).filter(|id| !id.is_empty())
}

/// The text holding a document's title.
fn title_of(doc: &str) -> RichText {
    rich::text(format!("dt:{doc}"))
}

/// The text holding one block's body.
fn body_of(doc: &str, block: &str) -> RichText {
    rich::text(format!("db:{doc}:{block}"))
}

#[app::logic]
impl MeroDocs {
    /// Starts an empty folder of documents, or a workspace's shared settings.
    /// Its creator (`env::app_owner()`) is the registry's owner, or the
    /// folder's moderator.
    #[app::init]
    pub fn init() -> app::Result<Self> {
        Ok(Self::load())
    }

    // ── documents ────────────────────────────────────────────────────────────

    /// Creates a new document with a title and an empty body. Returns its id.
    /// The title is at most 1024 characters. Not idempotent: a retry after a
    /// lost response creates a second document. Emits `DocCreated`.
    pub fn create_doc(&mut self, title: String) -> app::Result<String> {
        let me = account()?;
        check_chars("title", &title, MAX_TITLE_LEN)?;
        let id = fresh_id("doc");
        let now = env::time_now();
        let _ = self.docs.insert(
            &id,
            &DocMeta {
                created_by: me.clone(),
                created_at: now,
                updated_at: now,
                updated_by: me,
                archived: false,
            },
        )?;
        let _ids = title_of(&id).text_mut().insert(0, &title)?;
        env::emit(Event::DocCreated { id: id.clone() }, Audience::All)?;
        Ok(id)
    }

    /// Shows a document's title, tags and details. Its text is read through
    /// `getDocument`. `NotFound` for a missing document.
    #[app::view]
    pub fn get_doc(&self, id: String) -> app::Result<DocView> {
        let meta = self.meta(&id)?;
        self.doc_view(&id, &meta)
    }

    /// Lists the documents in the folder. Archived ones are included only with
    /// `includeArchived`.
    #[app::view]
    pub fn list_docs(&self, include_archived: bool) -> app::Result<Vec<DocView>> {
        let mut out = Vec::new();
        for (id, meta) in self.all_docs()? {
            if include_archived || !meta.archived {
                out.push(self.doc_view(&id, &meta)?);
            }
        }
        Ok(out)
    }

    /// Finds documents whose title or text matches the words you search for.
    /// Every word of `query` must start a word of the document
    /// (case-insensitive), a title match scoring double; best match first.
    /// `cursor` is the previous page's `nextCursor`; `limit` defaults to 20, at
    /// most 100. A blank query finds nothing; one over 256 bytes is `Invalid`.
    #[app::view]
    pub fn search_docs(
        &self,
        query: String,
        include_archived: bool,
        cursor: Option<u32>,
        limit: Option<u32>,
    ) -> app::Result<DocSearchPage> {
        if query.len() > MAX_DOC_SEARCH_QUERY {
            return Err(invalid(format!(
                "Search query too long: {} bytes, limit is {MAX_DOC_SEARCH_QUERY}",
                query.len()
            )));
        }
        let terms = search::terms(&query);
        let mut page = DocSearchPage {
            hits: Vec::new(),
            total: 0,
            next_cursor: None,
        };
        if terms.is_empty() {
            return Ok(page);
        }
        let mut found = Vec::new();
        for (id, meta) in self.all_docs()? {
            if meta.archived && !include_archived {
                continue;
            }
            let title = rich::plain(&rich::chars(&title_of(&id))?);
            let body = self.body_text(&id)?;
            if let Some(score) = search::score(&terms, &title, &body) {
                let mut snippet = search::snippet(&terms, &body);
                if snippet.is_empty() {
                    snippet = search::snippet(&terms, &title);
                }
                found.push(DocSearchHit {
                    id,
                    title,
                    snippet,
                    score,
                    archived: meta.archived,
                });
            }
        }
        found.sort_by(|a, b| {
            b.score
                .total_cmp(&a.score)
                .then_with(|| a.title.cmp(&b.title))
                .then_with(|| a.id.cmp(&b.id))
        });
        let from = cursor.unwrap_or(0) as usize;
        let take = limit
            .unwrap_or(DEFAULT_DOC_SEARCH_LIMIT)
            .min(MAX_DOC_SEARCH_LIMIT) as usize;
        page.total = found.len() as u64;
        if from + take < found.len() {
            page.next_cursor = Some((from + take) as u32);
        }
        page.hits = found.into_iter().skip(from).take(take).collect();
        Ok(page)
    }

    /// Renames a document. Replaces the whole title. Emits `TitleChanged` and
    /// `DocEdited`.
    pub fn edit_doc(&mut self, id: String, title: String) -> app::Result<()> {
        let len = rich::chars(&title_of(&id))?.len() as u32;
        let ops = vec![
            Change::Delete { delete: len },
            Change::Insert {
                insert: title,
                attributes: None,
            },
        ];
        let _undo = self.title_apply_delta(id.clone(), ops)?;
        env::emit(Event::DocEdited { id }, Audience::All)?;
        Ok(())
    }

    /// Hides a document from the default list without deleting it. Emits
    /// `DocArchived`.
    pub fn archive_doc(&mut self, id: String) -> app::Result<()> {
        self.set_archived(&id, true)?;
        env::emit(Event::DocArchived { id }, Audience::All)?;
        Ok(())
    }

    /// Brings an archived document back into the default list. Emits
    /// `DocUnarchived`.
    pub fn unarchive_doc(&mut self, id: String) -> app::Result<()> {
        self.set_archived(&id, false)?;
        env::emit(Event::DocUnarchived { id }, Audience::All)?;
        Ok(())
    }

    /// Deletes a document together with its title, body, tags and comments.
    /// Only its creator or the folder's moderator (whoever created this
    /// instance) may (`Forbidden`). Emits `DocDeleted`.
    pub fn delete_doc(&mut self, id: String) -> app::Result<()> {
        let meta = self.meta(&id)?;
        if !may_delete(&meta.created_by)? {
            return Err(forbidden(format!(
                "only the creator of {id} or a moderator may delete it"
            )));
        }
        let _ = self.docs.remove(&id)?;
        title_of(&id).clear()?;
        // Every block ever written, deleted ones included, and the order.
        let blocks = self
            .blocks
            .prefix_iter(&[KeyPart::Str(id.clone())], FindOpts::default())
            .collect::<Result<Vec<_>, _>>()?;
        let mut files = BTreeSet::new();
        let mut embeds = BTreeSet::new();
        for ((doc, block), row) in blocks {
            files.extend(file_ids(&row.attrs).map(str::to_owned));
            embeds.extend(embed_id(&row.attrs).cloned());
            body_of(&doc, &block).clear()?;
            let _ = self.blocks.remove(&(doc, block))?;
        }
        let _ = self.order.remove(&id)?;
        self.release_unused_files(&files)?;
        self.loosen_embeds(&embeds)?;
        loop {
            let page = self.doc_tags.prefix(
                &[KeyPart::Str(id.clone())],
                FindOpts::default().limit(BATCH),
            )?;
            if page.items.is_empty() {
                break;
            }
            for key in page.items {
                let _ = self.doc_tags.remove(&key)?;
            }
        }
        loop {
            let page = self.comments.prefix(
                &[KeyPart::Str(id.clone())],
                FindOpts::default().limit(BATCH),
            )?;
            if page.items.is_empty() {
                break;
            }
            for ((doc, comment), _) in page.items {
                let _ = self.comment_docs.remove(&comment)?;
                let _ = self.comments.remove(&(doc, comment))?;
                self.comment_total.add(-1)?;
            }
        }
        env::emit(Event::DocDeleted { id }, Audience::All)?;
        Ok(())
    }

    /// Adds a tag to a document. A tag it has already is a no-op. `tag` is a
    /// key of lowercase letters, digits and dashes (1 to 64), else `Invalid`.
    /// Does not change `updatedBy`. Emits `DocTagsChanged`.
    pub fn add_tag(&mut self, id: String, tag: String) -> app::Result<()> {
        if !is_valid_tag_key(&tag) {
            return Err(invalid("invalid tag key"));
        }
        let _meta = self.meta(&id)?;
        let _new = self.doc_tags.insert(&(id.clone(), tag))?;
        env::emit(Event::DocTagsChanged { id }, Audience::All)?;
        Ok(())
    }

    /// Removes a tag from a document. One the document does not have is a
    /// no-op. Emits `DocTagsChanged`.
    pub fn remove_tag(&mut self, id: String, tag: String) -> app::Result<()> {
        let _meta = self.meta(&id)?;
        let _was = self.doc_tags.remove(&(id.clone(), tag))?;
        env::emit(Event::DocTagsChanged { id }, Audience::All)?;
        Ok(())
    }

    // ── title ────────────────────────────────────────────────────────────────

    /// Shows a document's title.
    #[app::view]
    pub fn get_title(&self, doc: String) -> app::Result<String> {
        let _meta = self.meta(&doc)?;
        Ok(rich::plain(&rich::chars(&title_of(&doc))?))
    }

    /// Shows a document's title together with an id for each character. Editors
    /// use the ids to merge edits made at the same time.
    #[app::view]
    pub fn get_title_state(&self, doc: String) -> app::Result<TitleState> {
        let _meta = self.meta(&doc)?;
        let chars = rich::chars(&title_of(&doc))?;
        Ok(TitleState {
            text: rich::plain(&chars),
            ids: rich::runs(&chars)?,
        })
    }

    /// Edits a document's title. Applies Quill steps (no `attributes`: the
    /// title is plain) to the title and returns the undo token for `titleUndo`.
    /// At most 1024 characters after. Emits `TitleChanged`.
    pub fn title_apply_delta(&mut self, doc: String, ops: Vec<Change>) -> app::Result<String> {
        self.touch(&doc)?;
        let mut title = title_of(&doc);
        let current = rich::chars(&title)?.len();
        check_len("title", rich::len_after(current, &ops), MAX_TITLE_LEN)?;
        let token = rich::apply_delta(&mut title, &ops, true)?;
        env::emit(Event::TitleChanged { doc }, Audience::All)?;
        Ok(token)
    }

    /// Edits a document's title only if nobody has changed it in the meantime.
    /// That is `titleApplyDelta`, only if the title is still `base` and, with
    /// an `anchor`, the steps are an insert right at it; otherwise nothing is
    /// written and the current title comes back to rebase onto.
    pub fn title_apply_delta_on(
        &mut self,
        doc: String,
        base: String,
        ops: Vec<Change>,
        anchor: Option<String>,
    ) -> app::Result<TitleApplied> {
        let _meta = self.meta(&doc)?;
        let title = title_of(&doc);
        let chars = rich::chars(&title)?;
        let current = rich::plain(&chars);
        let anchor_pos = match &anchor {
            Some(token) => rich::resolve(&title, &chars, std::slice::from_ref(token))?
                .pop()
                .flatten(),
            None => None,
        };
        if current != base || !rich::at_anchor(anchor.is_some(), anchor_pos, &ops) {
            return Ok(TitleApplied {
                applied: false,
                token: None,
                text: current,
                anchor: anchor_pos.and(anchor),
                anchor_pos,
                ids: rich::runs(&chars)?,
            });
        }
        let end = rich::edit_end(&ops) as u32;
        let token = self.title_apply_delta(doc.clone(), ops)?;
        let chars = rich::chars(&title_of(&doc))?;
        Ok(TitleApplied {
            applied: true,
            token: Some(token),
            text: rich::plain(&chars),
            anchor: Some(rich::anchor_at(&chars, end, false)?),
            anchor_pos: Some(end),
            ids: rich::runs(&chars)?,
        })
    }

    /// Undoes an edit to a document's title. Applies an undo token from
    /// `titleApplyDelta` (or `titleUndo`) and returns the token that undoes
    /// this. Emits `TitleChanged`.
    pub fn title_undo(&mut self, doc: String, token: String) -> app::Result<String> {
        let edit = rich::Edit::from_token(&token)?;
        self.touch(&doc)?;
        let redo = rich::apply_edit(&mut title_of(&doc), &edit)?;
        env::emit(Event::TitleChanged { doc }, Audience::All)?;
        Ok(redo)
    }

    /// Gets a marker for a spot in a document's title that still points to it
    /// after other edits. The anchor is for the gap at `position`, stuck to the
    /// character after it (`before`) or before it.
    #[app::view]
    pub fn title_anchor_at(&self, doc: String, position: u32, before: bool) -> app::Result<String> {
        let _meta = self.meta(&doc)?;
        rich::anchor_at(&rich::chars(&title_of(&doc))?, position, before)
    }

    /// Finds where marked spots in a document's title are now. `null` for an
    /// unknown one.
    #[app::view]
    pub fn title_resolve(
        &self,
        doc: String,
        anchors: Vec<String>,
    ) -> app::Result<Vec<Option<u32>>> {
        let _meta = self.meta(&doc)?;
        let title = title_of(&doc);
        let chars = rich::chars(&title)?;
        rich::resolve(&title, &chars, &anchors)
    }

    // ── body structure ───────────────────────────────────────────────────────

    /// Adds a new empty block, such as a paragraph or a heading, to a document.
    /// Inserts an empty block of `kind` at `depth` after the block `after`
    /// (`null`: first), and returns its id. Emits `BlockInserted`.
    pub fn insert_block(
        &mut self,
        doc: String,
        after: Option<String>,
        kind: String,
        depth: u8,
    ) -> app::Result<String> {
        self.touch(&doc)?;
        let block = self.new_block(&doc, after.as_deref(), kind, depth, BTreeMap::new())?;
        env::emit(
            Event::BlockInserted {
                doc,
                block: block.clone(),
            },
            Audience::All,
        )?;
        Ok(block)
    }

    /// Removes a block from a document. Its text is kept, so ids that name it
    /// still resolve. Emits `BlockDeleted`.
    pub fn delete_block(&mut self, doc: String, block: String) -> app::Result<()> {
        self.touch(&doc)?;
        let mut row = self.block_row(&doc, &block)?;
        if !row.deleted {
            self.set_deleted(&doc, &block, &mut row, true)?;
        }
        env::emit(Event::BlockDeleted { doc, block }, Audience::All)?;
        Ok(())
    }

    /// Moves a block to another place in a document. It goes after `after`
    /// (`null`: first). Emits `BlockMoved`.
    pub fn move_block(
        &mut self,
        doc: String,
        block: String,
        after: Option<String>,
    ) -> app::Result<()> {
        self.touch(&doc)?;
        let mut row = self.block_row(&doc, &block)?;
        let mut order = self.order.get(&doc)?;
        match &after {
            Some(a) => order.move_after(&row.item, &self.block_row(&doc, a)?.item)?,
            None => order.move_to_front(&row.item)?,
        }
        // A deleted block moved back into place is in the document again.
        if row.deleted {
            self.set_deleted(&doc, &block, &mut row, false)?;
        }
        env::emit(Event::BlockMoved { doc, block }, Audience::All)?;
        Ok(())
    }

    /// Changes what a block is, for example from a paragraph to a heading.
    /// `kind` is BlockNote's own string. Emits `BlockChanged`.
    pub fn set_kind(&mut self, doc: String, block: String, kind: String) -> app::Result<()> {
        self.change_block(doc, block, |row| row.kind = kind)
    }

    /// Indents or outdents a block by setting its nesting depth. Emits
    /// `BlockChanged`.
    pub fn set_depth(&mut self, doc: String, block: String, depth: u8) -> app::Result<()> {
        self.change_block(doc, block, |row| row.depth = depth)
    }

    /// Sets a formatting property of a block, such as a heading's level.
    /// Removes it with `null`. Emits `BlockChanged`.
    pub fn set_attr(
        &mut self,
        doc: String,
        block: String,
        key: String,
        value: Option<String>,
    ) -> app::Result<()> {
        if let Some(id) = value.as_deref().and_then(|v| file_ref(&key, v)) {
            let _ = self.releasing.remove(&id.to_owned())?;
        }
        let old_key = key.clone();
        let mut replaced = None;
        self.change_block(doc, block, |row| {
            replaced = match value {
                Some(v) => row.attrs.insert(key, v),
                None => row.attrs.remove(&key),
            };
        })?;
        let old: BTreeSet<String> = replaced
            .iter()
            .filter_map(|v| file_ref(&old_key, v).map(str::to_owned))
            .collect();
        if old_key == EMBED_KEY {
            self.loosen_embeds(&replaced.into_iter().collect())?;
        }
        self.release_unused_files(&old)
    }

    /// Splits a block in two at a character. The text from `at` on moves, with
    /// its formatting, to a new block of the same type, depth and attributes
    /// right after it, whose id is returned. The head keeps the block's id.
    /// Emits `BlockInserted` and `BlockChanged`.
    pub fn split_block(&mut self, doc: String, block: String, at: u32) -> app::Result<String> {
        self.touch(&doc)?;
        let row = self.block_row(&doc, &block)?;
        let mut head = body_of(&doc, &block);
        let chars = rich::chars(&head)?;
        let at = at as usize;
        if at > chars.len() {
            return Err(invalid(format!(
                "split at {at} is past the end ({})",
                chars.len()
            )));
        }
        let new = self.new_block(&doc, Some(&block), row.kind, row.depth, row.attrs)?;
        let tail = &chars[at..];
        if !tail.is_empty() {
            rich::append(&mut body_of(&doc, &new), tail)?;
            let ids: Vec<u64> = tail.iter().map(|c| c.id).collect();
            let _gone = head.text_mut().delete_ids(&ids)?;
        }
        env::emit(
            Event::BlockInserted {
                doc: doc.clone(),
                block: new.clone(),
            },
            Audience::All,
        )?;
        env::emit(Event::BlockChanged { doc, block }, Audience::All)?;
        Ok(new)
    }

    /// Joins two blocks into one. Appends `second`'s text (with its formatting)
    /// to `first` and takes `second` out of the document. At most 100,000
    /// characters joined. Emits `BlockChanged` and `BlockDeleted`.
    pub fn merge_blocks(&mut self, doc: String, first: String, second: String) -> app::Result<()> {
        if first == second {
            return Err(invalid("a block cannot merge into itself"));
        }
        self.touch(&doc)?;
        let _head = self.block_row(&doc, &first)?;
        let mut tail_row = self.block_row(&doc, &second)?;
        let mut head = body_of(&doc, &first);
        let tail = rich::chars(&body_of(&doc, &second))?;
        let joined = rich::chars(&head)?.len() + tail.len();
        check_len("block text", joined, MAX_BLOCK_TEXT_LEN)?;
        rich::append(&mut head, &tail)?;
        if !tail_row.deleted {
            self.set_deleted(&doc, &second, &mut tail_row, true)?;
        }
        env::emit(
            Event::BlockChanged {
                doc: doc.clone(),
                block: first,
            },
            Audience::All,
        )?;
        env::emit(Event::BlockDeleted { doc, block: second }, Audience::All)?;
        Ok(())
    }

    // ── body text ────────────────────────────────────────────────────────────

    /// Edits the text of a block. Applies Quill steps to it and returns the
    /// undo token for `undo`. An insert's `attributes` are its complete
    /// formatting; a retain's change only the keys they name. Allowed
    /// formatting keys are `bold`, `italic`, `underline`, `strike`,
    /// `textColor`, `backgroundColor`, `link`, `code`, `comment`; any other is
    /// `Invalid`. At most 100,000 characters after. Emits `TextChanged`.
    pub fn apply_delta(
        &mut self,
        doc: String,
        block: String,
        ops: Vec<Change>,
    ) -> app::Result<String> {
        self.touch(&doc)?;
        let _row = self.block_row(&doc, &block)?;
        let mut body = body_of(&doc, &block);
        let current = rich::chars(&body)?.len();
        check_len(
            "block text",
            rich::len_after(current, &ops),
            MAX_BLOCK_TEXT_LEN,
        )?;
        let token = rich::apply_delta(&mut body, &ops, false)?;
        env::emit(Event::TextChanged { doc, block }, Audience::All)?;
        Ok(token)
    }

    /// Edits the text of a block only if nobody has changed it in the meantime.
    /// That is `applyDelta`, only if the block's text is still `base` and, with
    /// an `anchor`, the steps are an insert right at it; otherwise nothing is
    /// written and the block's current spans and ids come back to rebase onto.
    pub fn apply_delta_on(
        &mut self,
        doc: String,
        block: String,
        base: String,
        ops: Vec<Change>,
        anchor: Option<String>,
    ) -> app::Result<Applied> {
        let _meta = self.meta(&doc)?;
        let _row = self.block_row(&doc, &block)?;
        let body = body_of(&doc, &block);
        let chars = rich::chars(&body)?;
        let anchor_pos = match &anchor {
            Some(token) => rich::resolve(&body, &chars, std::slice::from_ref(token))?
                .pop()
                .flatten(),
            None => None,
        };
        if rich::plain(&chars) != base || !rich::at_anchor(anchor.is_some(), anchor_pos, &ops) {
            return Ok(Applied {
                applied: false,
                token: None,
                spans: rich::spans(&chars),
                anchor: anchor_pos.and(anchor),
                anchor_pos,
                ids: rich::runs(&chars)?,
            });
        }
        let end = rich::edit_end(&ops) as u32;
        let token = self.apply_delta(doc.clone(), block.clone(), ops)?;
        let chars = rich::chars(&body_of(&doc, &block))?;
        Ok(Applied {
            applied: true,
            token: Some(token),
            spans: rich::spans(&chars),
            anchor: Some(rich::anchor_at(&chars, end, false)?),
            anchor_pos: Some(end),
            ids: rich::runs(&chars)?,
        })
    }

    /// Undoes an edit to a block's text. Applies an undo token from
    /// `applyDelta` (or `undo`) to the block and returns the token that undoes
    /// this. Emits `TextChanged`.
    pub fn undo(&mut self, doc: String, block: String, token: String) -> app::Result<String> {
        let edit = rich::Edit::from_token(&token)?;
        self.touch(&doc)?;
        let _row = self.block_row(&doc, &block)?;
        let redo = rich::apply_edit(&mut body_of(&doc, &block), &edit)?;
        env::emit(Event::TextChanged { doc, block }, Audience::All)?;
        Ok(redo)
    }

    /// Formats a stretch of a block's text, for example as bold or a link. Sets
    /// `key` to `value` on the characters `[start, end)`, or removes it with
    /// `null`. Returns the mark's id (`null` for an empty range). Emits
    /// `MarkApplied`.
    pub fn mark(
        &mut self,
        doc: String,
        block: String,
        start: u32,
        end: u32,
        key: String,
        value: Option<String>,
    ) -> app::Result<Option<String>> {
        self.touch(&doc)?;
        let _row = self.block_row(&doc, &block)?;
        let minted = rich::mark(
            &mut body_of(&doc, &block),
            start,
            end,
            &key,
            value.as_deref(),
        )?;
        if let Some(mark_id) = &minted {
            env::emit(
                Event::MarkApplied {
                    doc,
                    block,
                    mark_id: mark_id.clone(),
                },
                Audience::All,
            )?;
        }
        Ok(minted)
    }

    // ── body reads ───────────────────────────────────────────────────────────

    /// Shows every block of a document, in order.
    #[app::view]
    pub fn get_document(&self, doc: String) -> app::Result<Vec<Block>> {
        let _meta = self.meta(&doc)?;
        self.ordered_blocks(&doc)?
            .into_iter()
            .map(|(id, row)| block_view(&doc, id, row))
            .collect()
    }

    /// Shows one block of a document. `null` when it is not in the document.
    #[app::view]
    pub fn get_block(&self, doc: String, block: String) -> app::Result<Option<Block>> {
        let _meta = self.meta(&doc)?;
        match self.blocks.get(&(doc.clone(), block.clone()))? {
            Some(row) if !row.deleted => Ok(Some(block_view(&doc, block, row)?)),
            _ => Ok(None),
        }
    }

    /// Shows a block's text with its formatting. Comes as runs of equally
    /// formatted characters.
    #[app::view]
    pub fn get_block_delta(&self, doc: String, block: String) -> app::Result<Vec<Span>> {
        let _row = self.block_row(&doc, &block)?;
        Ok(rich::spans(&rich::chars(&body_of(&doc, &block))?))
    }

    /// Shows a block's text without its formatting.
    #[app::view]
    pub fn get_text(&self, doc: String, block: String) -> app::Result<String> {
        let _row = self.block_row(&doc, &block)?;
        Ok(rich::plain(&rich::chars(&body_of(&doc, &block))?))
    }

    /// Lists the ids of a document's blocks, in order.
    #[app::view]
    pub fn list_blocks(&self, doc: String) -> app::Result<Vec<String>> {
        let _meta = self.meta(&doc)?;
        Ok(self
            .ordered_blocks(&doc)?
            .into_iter()
            .map(|(id, _)| id)
            .collect())
    }

    /// Summarizes a document's whole body as one string, so two copies can be
    /// compared. It reads `kind/depth[attr=value]{marks:text};` per block: two
    /// readers agree on a document exactly when their digests match.
    #[app::view]
    pub fn get_state_digest(&self, doc: String) -> app::Result<String> {
        let _meta = self.meta(&doc)?;
        let mut out = String::new();
        for (id, row) in self.ordered_blocks(&doc)? {
            out.push_str(&row.kind);
            out.push('/');
            out.push_str(&row.depth.to_string());
            for (key, value) in &row.attrs {
                out.push_str(&format!("[{key}={value}]"));
            }
            for span in rich::spans(&rich::chars(&body_of(&doc, &id))?) {
                let attrs: Vec<String> = span
                    .attributes
                    .iter()
                    .map(|(k, v)| format!("{k}={v}"))
                    .collect();
                out.push_str(&format!("{{{}:{}}}", attrs.join(","), span.text));
            }
            out.push(';');
        }
        Ok(out)
    }

    /// Counts how often a piece of text appears in a block's text. Exact and
    /// case-sensitive; matches inside words count. Occurrences do not overlap.
    #[app::view]
    pub fn passage_count(&self, doc: String, block: String, needle: String) -> app::Result<u32> {
        let _row = self.block_row(&doc, &block)?;
        if needle.is_empty() {
            return Ok(0);
        }
        let text = rich::plain(&rich::chars(&body_of(&doc, &block))?);
        Ok(text.matches(&needle).count() as u32)
    }

    /// Gets a marker for a spot in a block's text that still points to it after
    /// other edits. The anchor is for the gap at `position`, stuck to the
    /// character after it (`before`) or before it.
    #[app::view]
    pub fn anchor_at(
        &self,
        doc: String,
        block: String,
        position: u32,
        before: bool,
    ) -> app::Result<String> {
        let _row = self.block_row(&doc, &block)?;
        rich::anchor_at(&rich::chars(&body_of(&doc, &block))?, position, before)
    }

    /// Finds where marked spots in a block's text are now. `null` for an
    /// unknown one.
    #[app::view]
    pub fn resolve_ids(
        &self,
        doc: String,
        block: String,
        anchors: Vec<String>,
    ) -> app::Result<Vec<Option<u32>>> {
        let _row = self.block_row(&doc, &block)?;
        let body = body_of(&doc, &block);
        let chars = rich::chars(&body)?;
        rich::resolve(&body, &chars, &anchors)
    }

    // ── files ────────────────────────────────────────────────────────────────

    /// Stores the call's byte body (1 byte to 16 MiB) as a file of this folder,
    /// whatever its type, and returns its file id. An `image` or `file` block
    /// names it with the `url` attribute `blob:<file id>`. The same bytes give
    /// the same id.
    #[app::accepts_body]
    pub fn add_file(&mut self) -> app::Result<String> {
        let _me = account()?;
        Ok(self.store_body()?.0)
    }

    /// Answers with the bytes of the file `addFile` stored as `id`.
    /// `NotFound` for an id this folder holds no file under.
    #[app::view]
    #[app::answers_stream]
    pub fn file(&self, id: String) -> app::Result<()> {
        let Some(file) = self.images.get(&id)? else {
            return Err(not_found("file", &id));
        };
        app::stream(&[files::StreamPart { file, range: None }])
    }

    /// Adds the call's byte body (1 byte to 16 MiB) to the folder itself, beside
    /// its documents, as a file called `name` (1 to 255 characters). Two files
    /// may share a name. Returns its id. Emits `FolderFilesChanged`.
    #[app::accepts_body]
    pub fn add_folder_file(&mut self, name: String) -> app::Result<String> {
        let me = account()?;
        let name = file_name(&name)?;
        let (file, size) = self.store_body()?;
        let id = fresh_id("file");
        let row = FolderFileRow {
            name,
            file,
            size,
            url: None,
            embed: None,
            added_by: me,
            added_at: env::time_now(),
        };
        let _ = self.folder_files.insert(&id, &row)?;
        env::emit(Event::FolderFilesChanged { id: id.clone() }, Audience::All)?;
        Ok(id)
    }

    /// Adds a link to the folder itself, in the list of its files: `url` is an
    /// `http` or `https` address of at most 2048 characters, and `name` what it
    /// is called (up to 255 characters; empty for the name of what it shows, or
    /// of its site). For a link someone copied in Hyperfeed Sheets or Design,
    /// pass its app instance as `source`, the secret in it as `ticket` and the
    /// folder's name as `place`, as for `embedLink`: whoever can open the folder
    /// then sees the sheet or the board. Leave the secret out of `url`, which
    /// everyone in the folder can read. Returns its id. Emits
    /// `FolderFilesChanged`.
    pub fn add_folder_link(
        &mut self,
        url: String,
        name: String,
        source: Option<String>,
        ticket: Option<String>,
        place: Option<String>,
    ) -> app::Result<String> {
        let me = account()?;
        let _site = link_site(&url)?;
        let name = name.trim().to_owned();
        check_chars("name", &name, MAX_FILE_NAME_LEN)?;
        let embed = match (source, ticket) {
            (Some(source), Some(ticket)) => {
                Some(self.ask_for_embed(source, &ticket, &place.unwrap_or_default())?)
            }
            (None, None) => None,
            _ => return Err(invalid("`source` and `ticket` go together")),
        };
        let id = fresh_id("link");
        let row = FolderFileRow {
            name,
            file: String::new(),
            size: 0,
            url: Some(url),
            embed,
            added_by: me,
            added_at: env::time_now(),
        };
        let _ = self.folder_files.insert(&id, &row)?;
        env::emit(Event::FolderFilesChanged { id: id.clone() }, Audience::All)?;
        Ok(id)
    }

    /// Lists the files and links kept in the folder itself, newest first. A file
    /// inside a document is one of its blocks and is not listed. The view `file`
    /// with an entry's `file` answers its bytes, and `embed` with its `embed`
    /// what a link to a sheet or a board shows.
    #[app::view]
    pub fn list_folder_files(&self) -> app::Result<Vec<FolderFileView>> {
        let mut out = Vec::new();
        for entry in self.folder_files.iter() {
            let (id, row) = entry?;
            let shown = match &row.embed {
                Some(embed) => self.embeds.get(embed)?.unwrap_or_default(),
                None => EmbedRow::default(),
            };
            let name = match &row.url {
                Some(url) if row.name.is_empty() && shown.name.is_empty() => {
                    link_site(url)?.to_owned()
                }
                Some(_) if row.name.is_empty() => shown.name,
                _ => row.name,
            };
            out.push(FolderFileView {
                can_delete: may_delete(&row.added_by)?,
                id,
                name,
                file: row.file,
                url: row.url,
                embed: row.embed,
                shows: shown.kind,
                size: row.size,
                added_by: row.added_by,
                added_at: row.added_at,
            });
        }
        out.sort_by(|a, b| b.added_at.cmp(&a.added_at).then_with(|| a.id.cmp(&b.id)));
        Ok(out)
    }

    /// Renames a file or a link of the folder (1 to 255 characters). `NotFound` for a
    /// missing file. Emits `FolderFilesChanged`.
    pub fn rename_folder_file(&mut self, id: String, name: String) -> app::Result<()> {
        let _me = account()?;
        let mut row = self.folder_file(&id)?;
        row.name = file_name(&name)?;
        let _ = self.folder_files.insert(&id, &row)?;
        env::emit(Event::FolderFilesChanged { id }, Audience::All)?;
        Ok(())
    }

    /// Deletes a file or a link of the folder. Only who added it or the folder's
    /// moderator (whoever created this instance) may (`Forbidden`). Its bytes
    /// stay while a document or another file of the folder uses them, and what a
    /// link showed goes with it unless a document shows it too. Emits
    /// `FolderFilesChanged`.
    pub fn delete_folder_file(&mut self, id: String) -> app::Result<()> {
        let row = self.folder_file(&id)?;
        if !may_delete(&row.added_by)? {
            return Err(forbidden(format!(
                "only who added {id} or a moderator may delete it"
            )));
        }
        let _ = self.folder_files.remove(&id)?;
        if row.url.is_none() {
            self.release_unused_files(&BTreeSet::from([row.file]))?;
        }
        if let Some(embed) = row.embed {
            let _ = self.loose_embeds.remove(&embed)?;
            self.drop_unused_embeds(BTreeSet::from([embed]))?;
        }
        env::emit(Event::FolderFilesChanged { id }, Audience::All)?;
        Ok(())
    }

    // ── embeds ───────────────────────────────────────────────────────────────

    /// Makes an empty embed and returns its id. Give the id to a Hyperfeed Sheets
    /// or Design instance of the same organization: the first app that sends a
    /// view for it fills it from then on. A block of kind `embed` shows it with
    /// the attribute `embed` set to the id. One that no block names is dropped
    /// after a day.
    pub fn new_embed(&mut self) -> app::Result<String> {
        let _me = account()?;
        self.place_embed(EmbedRow::default())
    }

    /// Makes an embed from a link someone copied in Hyperfeed Sheets or Design:
    /// `source` is the app instance the link names and `ticket` the secret in
    /// it. Only that app can fill the embed. It is asked at once and answers by
    /// itself, with a view or that the link no longer works; until then the
    /// embed is `waiting`. `place`, the document's title, is what that app lists
    /// it under. Returns the embed's id, for a block as with `newEmbed`. Refused
    /// for an app of another organization.
    pub fn embed_link(
        &mut self,
        source: String,
        ticket: String,
        place: String,
    ) -> app::Result<String> {
        let _me = account()?;
        self.ask_for_embed(source, &ticket, &place)
    }

    /// Shows the last view a sheet or a board sent for an embed. `NotFound` for
    /// one this folder does not have.
    #[app::view]
    pub fn embed(&self, id: String) -> app::Result<EmbedView> {
        let row = self.embed_row(&id)?;
        let state = match &row {
            r if r.refused => "refused",
            r if r.unreachable => "unreachable",
            r if r.stopped => "stopped",
            r if r.kind.is_empty() => "waiting",
            _ => "live",
        };
        Ok(EmbedView {
            id,
            state: state.to_owned(),
            kind: row.kind,
            source: row.source,
            name: row.name,
            item: row.item,
            rows: row.rows,
            picture: row.picture,
            updated_at: row.updated_at,
        })
    }

    /// Answers with the picture of an embed, a PNG. `NotFound` for an embed
    /// without one.
    #[app::view]
    #[app::answers_stream]
    pub fn embed_picture(&self, id: String) -> app::Result<()> {
        let Some(file) = self.embed_pictures.get(&id)? else {
            return Err(not_found("picture of embed", &id));
        };
        app::stream(&[files::StreamPart { file, range: None }])
    }

    /// Another app sends the view it shares under an embed's id: the cells of a
    /// sheet as text (at most 2000, in at most 100 columns) or a board as a
    /// base64 PNG of at most 256 KiB. The first app to use an id owns it. An app
    /// that sends for one it does not own, or that is gone, is told `embedGone`.
    /// Emits `EmbedChanged`.
    #[app::allow(app = "*")]
    pub fn receive_embed(
        &mut self,
        id: String,
        kind: String,
        name: String,
        item: String,
        rows: Vec<Vec<String>>,
        picture: Option<String>,
    ) -> app::Result<()> {
        let from = source_app()?;
        let row = self.embeds.get(&id)?;
        let Some(mut row) = row.filter(|r| r.source.as_ref().is_none_or(|s| *s == from)) else {
            return env::xcall(&from, EMBED_GONE, &serde_json::json!({ "embed": id }));
        };
        check_chars("name", &name, MAX_FILE_NAME_LEN)?;
        check_chars("item", &item, MAX_FILE_NAME_LEN)?;
        match kind.as_str() {
            "sheet" if picture.is_none() => check_table(&rows)?,
            "design" if rows.is_empty() && picture.is_some() => {}
            _ => return Err(invalid("a sheet sends rows, a design sends a picture")),
        }
        row.picture = match picture {
            Some(picture) => {
                let file = store_png(&picture)?;
                let _ = self.embed_pictures.insert(&id, &file)?;
                Some(file.id())
            }
            None => None,
        };
        if row.picture.is_none() {
            let _ = self.embed_pictures.remove(&id)?;
        }
        row.source = Some(from);
        row.kind = kind;
        row.name = name;
        row.item = item;
        row.rows = rows;
        row.updated_at = env::time_now();
        row.stopped = false;
        row.refused = false;
        row.unreachable = false;
        let _ = self.embeds.insert(&id, &row)?;
        env::emit(Event::EmbedChanged { id }, Audience::All)
    }

    /// The app that fills an embed stopped sharing it: what it sent is removed
    /// here too. Ignored from any other app. Emits `EmbedChanged`.
    #[app::allow(app = "*")]
    pub fn embed_stopped(&mut self, id: String) -> app::Result<()> {
        let from = source_app()?;
        let Some(mut row) = self.embeds.get(&id)? else {
            return Ok(());
        };
        if row.source.as_ref() != Some(&from) {
            return Ok(());
        }
        row.stopped = true;
        row.rows = Vec::new();
        row.picture = None;
        let _ = self.embed_pictures.remove(&id)?;
        let _ = self.embeds.insert(&id, &row)?;
        env::emit(Event::EmbedChanged { id }, Audience::All)
    }

    /// The app a link named does not know its ticket, or no longer honours it.
    /// Ignored from any other app, and once a view arrived. Emits `EmbedChanged`.
    #[app::allow(app = "*")]
    pub fn embed_refused(&mut self, id: String) -> app::Result<()> {
        let from = source_app()?;
        let Some(mut row) = self.embeds.get(&id)? else {
            return Ok(());
        };
        if row.source.as_ref() != Some(&from) || !row.kind.is_empty() {
            return Ok(());
        }
        row.refused = true;
        let _ = self.embeds.insert(&id, &row)?;
        env::emit(Event::EmbedChanged { id }, Audience::All)
    }

    /// The platform gave up on a message to another app. When it asked for what a
    /// link shows, the embeds still waiting for that app are `unreachable`.
    /// Emits `EmbedChanged` for each.
    #[app::allow(system)]
    pub fn on_xcall_failed(
        &mut self,
        app: String,
        method: String,
        reason: String,
    ) -> app::Result<()> {
        let _ = reason;
        // `allow` admits the platform beside the folder's people, not instead of them.
        if !matches!(env::caller(), Caller::System) {
            return Err(invalid("only the platform says this"));
        }
        if method != EMBED_FROM_LINK {
            return Ok(());
        }
        let mut waiting = Vec::new();
        for entry in self.embeds.iter() {
            let (id, row) = entry?;
            if row.source.as_ref() == Some(&app) && row.kind.is_empty() && !row.refused {
                waiting.push((id, row));
            }
        }
        for (id, mut row) in waiting {
            row.unreachable = true;
            let _ = self.embeds.insert(&id, &row)?;
            env::emit(Event::EmbedChanged { id }, Audience::All)?;
        }
        Ok(())
    }

    // ── comments ─────────────────────────────────────────────────────────────

    /// Adds a comment to a document. The comment is the caller's, at most
    /// 10,000 characters, and its id is returned. Emits `CommentAdded`.
    pub fn add_comment(&mut self, doc_id: String, body: String) -> app::Result<String> {
        let me = account()?;
        check_chars("comment", &body, MAX_COMMENT_LEN)?;
        let meta = self.meta(&doc_id)?;
        let id = fresh_id("cmt");
        let _ = self.comments.insert(
            &(doc_id.clone(), id.clone()),
            &CommentRow {
                author: me.clone(),
                body: body.clone(),
                created_at: env::time_now(),
            },
        )?;
        let _ = self.comment_docs.insert(&id, &doc_id)?;
        self.comment_total.add(1)?;
        env::emit(Event::CommentAdded { id: id.clone() }, Audience::All)?;
        self.alert_comment(&doc_id, &meta, &id, &me, &body)?;
        Ok(id)
    }

    /// Lists a document's comments. In no particular order; an empty list for a
    /// missing document.
    #[app::view]
    pub fn list_comments(&self, doc_id: String) -> app::Result<Vec<CommentView>> {
        let mut out = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let mut opts = FindOpts::default().limit(BATCH);
            if let Some(c) = cursor.take() {
                opts = opts.cursor(c);
            }
            let page = self
                .comments
                .prefix(&[KeyPart::Str(doc_id.clone())], opts)?;
            for ((doc, id), row) in page.items {
                out.push(comment_view(id, doc, row));
            }
            match page.next {
                Some(next) => cursor = Some(next),
                None => return Ok(out),
            }
        }
    }

    /// Shows one comment. `NotFound` for a missing one.
    #[app::view]
    pub fn get_comment(&self, id: String) -> app::Result<CommentView> {
        let (doc, row) = self.comment(&id)?;
        Ok(comment_view(id, doc, row))
    }

    /// Counts the comments on all the folder's documents.
    #[app::view]
    pub fn comment_count(&self) -> app::Result<u64> {
        Ok(self.comment_total.get()?)
    }

    /// Shows which version of the comment format a comment was saved in. 1 for
    /// every live comment, `null` for a missing one.
    #[app::view]
    pub fn comment_schema_version(&self, id: String) -> app::Result<Option<u32>> {
        Ok(self.comment_docs.get(&id)?.map(|_| 1))
    }

    /// Changes the text of a comment. Only its author may (`Forbidden`). Emits
    /// `CommentEdited`.
    pub fn edit_comment(&mut self, id: String, body: String) -> app::Result<()> {
        let me = account()?;
        check_chars("comment", &body, MAX_COMMENT_LEN)?;
        let (doc, mut row) = self.comment(&id)?;
        if row.author != me {
            return Err(forbidden(format!("only its author may edit {id}")));
        }
        row.body = body;
        let _ = self.comments.insert(&(doc, id.clone()), &row)?;
        env::emit(Event::CommentEdited { id }, Audience::All)?;
        Ok(())
    }

    /// Deletes a comment. Its author may, and the folder's moderator may delete
    /// any. Emits `CommentDeleted`.
    pub fn delete_comment(&mut self, id: String) -> app::Result<()> {
        let (doc, row) = self.comment(&id)?;
        if !may_delete(&row.author)? {
            return Err(forbidden(format!(
                "only its author or a moderator may delete {id}"
            )));
        }
        let _ = self.comments.remove(&(doc, id.clone()))?;
        let _ = self.comment_docs.remove(&id)?;
        self.comment_total.add(-1)?;
        env::emit(Event::CommentDeleted { id }, Audience::All)?;
        Ok(())
    }

    // ── the person's Hyperfeed feed ──────────────────────────────────────────

    /// Sends what needs the caller here (a comment on a document of theirs, or on
    /// one they commented on) to their Hyperfeed feed too, from now on. `feed` and
    /// `code` come from the feed; `name` is this folder's, as the feed lists it;
    /// `team` is the team that gives the caller the folder, checked before every
    /// alert, and `null` where everyone in the organization has it.
    pub fn connect_feed(
        &mut self,
        feed: String,
        code: String,
        name: String,
        team: Option<String>,
    ) -> app::Result<()> {
        let me = person()?;
        if team.as_ref().is_some_and(|t| !env::in_team(&me, t)) {
            return Err(invalid("you are not in that team"));
        }
        let link =
            feed_link::Link::new(feed, code, &name, team, env::time_now()).map_err(invalid)?;
        if let Some(old) = self.feeds.insert(&me, &link)? {
            if old.feed != link.feed {
                env::xcall(&old.feed, feed_link::LEAVE, &serde_json::json!({}))?;
            }
        }
        env::xcall(
            &link.feed,
            feed_link::CONNECT,
            &feed_link::connect_args(&link),
        )
    }

    /// Stops sending the caller's alerts to their feed.
    pub fn disconnect_feed(&mut self) -> app::Result<()> {
        if let Some(link) = self.feeds.remove(&person()?)? {
            env::xcall(&link.feed, feed_link::LEAVE, &feed_link::turned_off())?;
        }
        Ok(())
    }

    /// The feed the caller's alerts go to; `null` when none, or when it lapsed.
    #[app::view]
    pub fn my_feed(&self) -> app::Result<Option<MyFeed>> {
        let link = self.feeds.get(&person()?)?;
        Ok(link.filter(|l| l.live(env::time_now())).map(|l| MyFeed {
            feed: l.feed,
            code: l.code,
            until: l.until,
        }))
    }

    /// A feed's owner disconnected it there: stop sending to it.
    #[app::allow(app = "*")]
    pub fn feed_closed(&mut self) -> app::Result<()> {
        let Caller::App(feed) = env::caller() else {
            return Err(invalid("only a feed says this"));
        };
        let gone: Vec<String> = self
            .feeds
            .iter()
            .filter_map(|entry| match entry {
                Ok((who, link)) => (link.feed == feed).then_some(Ok(who)),
                Err(e) => Some(Err(e)),
            })
            .collect::<Result<_, _>>()?;
        for who in gone {
            let _ = self.feeds.remove(&who)?;
        }
        Ok(())
    }

    // ── registry: owner and managers ─────────────────────────────────────────

    /// Shows who owns this workspace or folder. That is the account that
    /// created this instance.
    #[app::view]
    pub fn get_owner(&self) -> app::Result<String> {
        Ok(env::app_owner())
    }

    /// Makes a member of the organization a manager. Only the owner may
    /// (`Forbidden`); the owner itself, or someone outside the organization, is
    /// `Invalid`. Emits `ManagerAdded`.
    pub fn add_manager(&mut self, member: String) -> app::Result<()> {
        self.owner_only("add managers")?;
        if member == env::app_owner() {
            return Err(invalid("owner is implicitly a manager"));
        }
        if env::org().is_some() && env::org_role(&member).is_none() {
            return Err(invalid(format!("{member} is not in the organization")));
        }
        let _new = self.managers.insert(&member)?;
        env::emit(Event::ManagerAdded { member }, Audience::All)?;
        Ok(())
    }

    /// Takes a manager's role away from someone. Only the owner may
    /// (`Forbidden`); someone who is not a manager is `NotFound`. Emits
    /// `ManagerRemoved`.
    pub fn remove_manager(&mut self, member: String) -> app::Result<()> {
        self.owner_only("remove managers")?;
        if !self.managers.remove(&member)? {
            return Err(not_found("manager", &member));
        }
        env::emit(Event::ManagerRemoved { member }, Audience::All)?;
        Ok(())
    }

    /// Lists the managers, in account order. The owner is not included.
    #[app::view]
    pub fn list_managers(&self) -> app::Result<Vec<String>> {
        let mut out = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let mut opts = FindOpts::default().limit(BATCH);
            if let Some(c) = cursor.take() {
                opts = opts.cursor(c);
            }
            let page = self.managers.page(opts)?;
            out.extend(page.items);
            match page.next {
                Some(next) => cursor = Some(next),
                None => return Ok(out),
            }
        }
    }

    // ── registry: tags ───────────────────────────────────────────────────────

    /// Creates a workspace tag, or changes its name and color. `key`: 1 to 64
    /// lowercase letters, digits and dashes; `name`: 1 to 32 characters after
    /// trimming; `color`: `#rrggbb`. A deleted tag's key is `Invalid` for good.
    /// Emits `TagChanged`.
    pub fn set_tag(&mut self, key: String, name: String, color: String) -> app::Result<()> {
        if !is_valid_tag_key(&key) {
            return Err(invalid(format!("invalid tag key: {key}")));
        }
        let name = name.trim().to_owned();
        if !(1..=MAX_TAG_NAME_LEN).contains(&name.chars().count()) {
            return Err(invalid("invalid tag name"));
        }
        if !is_hex_color(&color) {
            return Err(invalid(format!("invalid color: {color}")));
        }
        let mut row = self.tags.get(&key)?.unwrap_or_default();
        if row.deleted {
            return Err(invalid("tag deleted"));
        }
        row.name = name;
        row.color = color;
        let _ = self.tags.insert(&key, &row)?;
        env::emit(Event::TagChanged { key }, Audience::All)?;
        Ok(())
    }

    /// Deletes a workspace tag for good. Its key stays taken. `NotFound` for an
    /// unknown key. Emits `TagChanged`.
    pub fn delete_tag(&mut self, key: String) -> app::Result<()> {
        let Some(mut row) = self.tags.get(&key)? else {
            return Err(not_found("tag", &key));
        };
        row.deleted = true;
        let _ = self.tags.insert(&key, &row)?;
        env::emit(Event::TagChanged { key }, Audience::All)?;
        Ok(())
    }

    /// Lists the workspace's tags, in key order. Deleted ones are included.
    #[app::view]
    pub fn list_tags(&self) -> app::Result<Vec<TagView>> {
        let mut out = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let mut opts = FindOpts::default().limit(BATCH);
            if let Some(c) = cursor.take() {
                opts = opts.cursor(c);
            }
            let page = self.tags.page(opts)?;
            out.extend(page.items.into_iter().map(|(key, row)| TagView {
                key,
                name: row.name,
                color: row.color,
                deleted: row.deleted,
            }));
            match page.next {
                Some(next) => cursor = Some(next),
                None => return Ok(out),
            }
        }
    }

    // ── registry: saved views ────────────────────────────────────────────────

    /// Saves a named view for the workspace, or renames or changes one already
    /// saved. `id`: 1 to 64 ASCII letters, digits and dashes; `name`: 1 to 60
    /// bytes after trimming; `query`: at most 1000 bytes. The first saver is
    /// its `createdBy`. Emits `ViewChanged`.
    pub fn save_view(&mut self, id: String, name: String, query: String) -> app::Result<()> {
        let me = account()?;
        let valid_id = (1..=64).contains(&id.len())
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if !valid_id {
            return Err(invalid(format!("invalid view id: {id}")));
        }
        let name = name.trim().to_owned();
        if !(1..=60).contains(&name.len()) {
            return Err(invalid("invalid view name"));
        }
        if query.len() > 1000 {
            return Err(invalid("query too long"));
        }
        let created_by = match self.views.get(&id)? {
            Some(old) => old.created_by,
            None => me,
        };
        let _ = self.views.insert(
            &id,
            &ViewRow {
                name,
                query,
                created_by,
            },
        )?;
        env::emit(Event::ViewChanged { id }, Audience::All)?;
        Ok(())
    }

    /// Deletes a saved view. `NotFound` for an unknown id. Emits `ViewChanged`.
    pub fn delete_view(&mut self, id: String) -> app::Result<()> {
        if self.views.remove(&id)?.is_none() {
            return Err(not_found("view", &id));
        }
        env::emit(Event::ViewChanged { id }, Audience::All)?;
        Ok(())
    }

    /// Lists the saved views, in id order.
    #[app::view]
    pub fn list_views(&self) -> app::Result<Vec<ViewView>> {
        let mut out = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let mut opts = FindOpts::default().limit(BATCH);
            if let Some(c) = cursor.take() {
                opts = opts.cursor(c);
            }
            let page = self.views.page(opts)?;
            out.extend(page.items.into_iter().map(|(id, row)| ViewView {
                id,
                name: row.name,
                query: row.query,
                created_by: row.created_by,
            }));
            match page.next {
                Some(next) => cursor = Some(next),
                None => return Ok(out),
            }
        }
    }
}

/// Why a call was refused. Every variant carries a `message`.
#[app::error]
pub enum Error {
    /// No document, block, comment, tag, view or manager has this id.
    NotFound { message: String },
    /// An argument is out of range: too long, a bad key or colour, a position
    /// past the end, a mark key outside the schema, a malformed token.
    Invalid { message: String },
    /// The caller may not do this (not the creator, author, moderator or owner).
    Forbidden { message: String },
}

/// A change, emitted after the write that caused it, to everyone the
/// instance reaches. Ids only: never positions.
#[app::event]
pub enum Event {
    DocCreated {
        id: String,
    },
    DocEdited {
        id: String,
    },
    DocArchived {
        id: String,
    },
    DocUnarchived {
        id: String,
    },
    DocDeleted {
        id: String,
    },
    DocTagsChanged {
        id: String,
    },
    TitleChanged {
        doc: String,
    },
    BlockInserted {
        doc: String,
        block: String,
    },
    BlockDeleted {
        doc: String,
        block: String,
    },
    BlockMoved {
        doc: String,
        block: String,
    },
    BlockChanged {
        doc: String,
        block: String,
    },
    TextChanged {
        doc: String,
        block: String,
    },
    MarkApplied {
        doc: String,
        block: String,
        mark_id: String,
    },
    FolderFilesChanged {
        id: String,
    },
    EmbedChanged {
        id: String,
    },
    CommentAdded {
        id: String,
    },
    CommentEdited {
        id: String,
    },
    CommentDeleted {
        id: String,
    },
    ManagerAdded {
        member: String,
    },
    ManagerRemoved {
        member: String,
    },
    TagChanged {
        key: String,
    },
    ViewChanged {
        id: String,
    },
}

// ── private helpers ──────────────────────────────────────────────────────────

impl MeroDocs {
    /// Stores the call's byte body; answers its file id and size.
    fn store_body(&mut self) -> app::Result<(String, u64)> {
        let Some(file) = files::body() else {
            return Err(invalid("send the file as the call's byte body"));
        };
        let size = files::info(&file).map_or(0, |i| i.size);
        if size == 0 || size > MAX_FILE_BYTES {
            return Err(invalid(format!("a file is 1 to {MAX_FILE_BYTES} bytes")));
        }
        let id = file.id();
        let _ = self.images.insert(&id, &file)?;
        let _ = self.releasing.remove(&id)?;
        self.sweep()?;
        Ok((id, size))
    }

    /// Keeps a new embed under an id nobody can guess: knowing it is what lets
    /// an app fill one that names no source.
    fn place_embed(&mut self, row: EmbedRow) -> app::Result<String> {
        self.sweep_embeds()?;
        let hex: String = env::random_bytes(24)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let id = format!("embed-{hex}");
        let _ = self.embeds.insert(&id, &row)?;
        let _ = self.loose_embeds.insert(&id, &env::time_now())?;
        Ok(id)
    }

    /// Makes an embed only `source` can fill, and asks it with `ticket`.
    fn ask_for_embed(&mut self, source: String, ticket: &str, place: &str) -> app::Result<String> {
        for part in [source.as_str(), ticket] {
            if part.is_empty() || part.len() > MAX_TICKET_LEN {
                return Err(invalid("that is not a link to a sheet or a board"));
            }
        }
        let id = self.place_embed(EmbedRow {
            source: Some(source.clone()),
            updated_at: env::time_now(),
            ..EmbedRow::default()
        })?;
        let place: String = place.chars().take(MAX_PLACE_CHARS).collect();
        env::xcall(
            &source,
            EMBED_FROM_LINK,
            &serde_json::json!({ "ticket": ticket, "embed": id, "document": place }),
        )?;
        Ok(id)
    }

    fn embed_row(&self, id: &str) -> app::Result<EmbedRow> {
        self.embeds
            .get(&id.to_owned())?
            .ok_or_else(|| not_found("embed", id))
    }

    /// Marks each of `ids` as an embed a block may have stopped naming, then sweeps.
    fn loosen_embeds(&mut self, ids: &BTreeSet<String>) -> app::Result<()> {
        let now = env::time_now();
        for id in ids {
            if self.embeds.contains(id)? {
                let _ = self.loose_embeds.insert(id, &now)?;
            }
        }
        self.sweep_embeds()
    }

    /// Drops every loose embed no block or link has shown for `RELEASE_GRACE_MS`, with its
    /// picture, and tells its source. A deleted block counts as gone: undo has the
    /// grace to bring it back.
    fn sweep_embeds(&mut self) -> app::Result<()> {
        let now = env::time_now();
        let page = self
            .loose_embeds
            .page(FindOpts::default().limit(SWEEP_BATCH))?;
        let aged: BTreeSet<String> = page
            .items
            .into_iter()
            .filter(|(_, at)| now.saturating_sub(*at) >= RELEASE_GRACE_MS)
            .map(|(id, _)| id)
            .collect();
        if aged.is_empty() {
            return Ok(());
        }
        for id in &aged {
            let _ = self.loose_embeds.remove(id)?;
        }
        self.drop_unused_embeds(aged)
    }

    /// Drops each of `ids` that no block and no link of the folder shows, with its
    /// picture, and tells its source.
    fn drop_unused_embeds(&mut self, mut ids: BTreeSet<String>) -> app::Result<()> {
        for entry in self.blocks.iter() {
            let (_, row) = entry?;
            if let Some(id) = embed_id(&row.attrs).filter(|_| !row.deleted) {
                let _ = ids.remove(id);
            }
        }
        for entry in self.folder_files.iter() {
            if let Some(id) = entry?.1.embed {
                let _ = ids.remove(&id);
            }
        }
        for id in ids {
            let _ = self.embed_pictures.remove(&id)?;
            if let Some(source) = self.embeds.remove(&id)?.and_then(|row| row.source) {
                env::xcall(&source, EMBED_GONE, &serde_json::json!({ "embed": id }))?;
            }
        }
        Ok(())
    }

    fn folder_file(&self, id: &str) -> app::Result<FolderFileRow> {
        self.folder_files
            .get(&id.to_owned())?
            .ok_or_else(|| not_found("file", id))
    }

    fn meta(&self, id: &str) -> app::Result<DocMeta> {
        self.docs
            .get(&id.to_owned())?
            .ok_or_else(|| not_found("document", id))
    }

    /// The document's header, stamped as just changed by the caller.
    fn touch(&mut self, doc: &str) -> app::Result<()> {
        let mut meta = self.meta(doc)?;
        meta.updated_at = env::time_now();
        meta.updated_by = account()?;
        let _ = self.docs.insert(&doc.to_owned(), &meta)?;
        Ok(())
    }

    fn set_archived(&mut self, id: &str, archived: bool) -> app::Result<()> {
        self.touch(id)?;
        let mut meta = self.meta(id)?;
        meta.archived = archived;
        let _ = self.docs.insert(&id.to_owned(), &meta)?;
        Ok(())
    }

    fn all_docs(&self) -> app::Result<Vec<(String, DocMeta)>> {
        let mut out = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let mut opts = FindOpts::default().limit(BATCH);
            if let Some(c) = cursor.take() {
                opts = opts.cursor(c);
            }
            let page = self.docs.page(opts)?;
            out.extend(page.items);
            match page.next {
                Some(next) => cursor = Some(next),
                None => return Ok(out),
            }
        }
    }

    fn doc_view(&self, id: &str, meta: &DocMeta) -> app::Result<DocView> {
        let tags = self
            .doc_tags
            .prefix(
                &[KeyPart::Str(id.to_owned())],
                FindOpts::default().limit(BATCH),
            )?
            .items
            .into_iter()
            .map(|(_, tag)| tag)
            .collect();
        Ok(DocView {
            id: id.to_owned(),
            title: rich::plain(&rich::chars(&title_of(id))?),
            tags,
            archived: meta.archived,
            created_at: meta.created_at,
            updated_at: meta.updated_at,
            created_by: meta.created_by.clone(),
            updated_by: meta.updated_by.clone(),
            can_delete: may_delete(&meta.created_by)?,
        })
    }

    /// Marks each of `ids` as a release candidate, then sweeps. A scan in
    /// `sweep` keeps any a block (deleted ones included, they can come back) or a
    /// file of the folder still names.
    fn release_unused_files(&mut self, ids: &BTreeSet<String>) -> app::Result<()> {
        let now = env::time_now();
        for id in ids {
            let _ = self.releasing.insert(id, &now)?;
        }
        self.sweep()
    }

    /// Looks at up to `SWEEP_BATCH` candidates: one in use again stops being one,
    /// one unused for `RELEASE_GRACE_MS` is dropped from `images`.
    fn sweep(&mut self) -> app::Result<()> {
        let from = self.release_from.get()?.unwrap_or_default();
        let mut opts = FindOpts::default().limit(SWEEP_BATCH);
        if !from.is_empty() {
            opts = opts.cursor(from);
        }
        let page = self.releasing.page(opts)?;
        self.release_from.set(&page.next.unwrap_or_default())?;
        let now = env::time_now();
        let mut pending: BTreeMap<String, bool> = page
            .items
            .into_iter()
            .map(|(id, at)| (id, now.saturating_sub(at) >= RELEASE_GRACE_MS))
            .collect();
        if !pending.values().any(|aged| *aged) {
            return Ok(());
        }
        for entry in self.blocks.iter() {
            let (_, row) = entry?;
            for id in file_ids(&row.attrs) {
                if pending.remove(id).is_some() {
                    let _ = self.releasing.remove(&id.to_owned())?;
                }
            }
        }
        for entry in self.folder_files.iter() {
            let (_, row) = entry?;
            if pending.remove(&row.file).is_some() {
                let _ = self.releasing.remove(&row.file)?;
            }
        }
        for (id, aged) in pending {
            if aged {
                let _ = self.images.remove(&id)?;
                let _ = self.releasing.remove(&id)?;
            }
        }
        Ok(())
    }

    fn block_row(&self, doc: &str, block: &str) -> app::Result<BlockRow> {
        self.blocks
            .get(&(doc.to_owned(), block.to_owned()))?
            .ok_or_else(|| not_found("block", block))
    }

    fn new_block(
        &mut self,
        doc: &str,
        after: Option<&str>,
        kind: String,
        depth: u8,
        attrs: BTreeMap<String, String>,
    ) -> app::Result<String> {
        let block = fresh_id("blk");
        let placed = Placed {
            block: block.clone(),
            deleted: false,
        };
        let mut order = self.order.get(&doc.to_owned())?;
        let item = match after {
            Some(a) => order.insert_after(&self.block_row(doc, a)?.item, &placed)?,
            None => order.push_front(&placed)?,
        };
        let _ = self.blocks.insert(
            &(doc.to_owned(), block.clone()),
            &BlockRow {
                kind,
                depth,
                attrs,
                item,
                deleted: false,
            },
        )?;
        Ok(block)
    }

    /// Mark a block deleted or not, in its row and in its place in the order.
    fn set_deleted(
        &mut self,
        doc: &str,
        block: &str,
        row: &mut BlockRow,
        deleted: bool,
    ) -> app::Result<()> {
        row.deleted = deleted;
        let placed = Placed {
            block: block.to_owned(),
            deleted,
        };
        let _ = self.order.get(&doc.to_owned())?.set(&row.item, &placed)?;
        let _ = self
            .blocks
            .insert(&(doc.to_owned(), block.to_owned()), row)?;
        match embed_id(&row.attrs) {
            Some(id) if deleted => self.loosen_embeds(&BTreeSet::from([id.clone()])),
            _ => Ok(()),
        }
    }

    fn change_block(
        &mut self,
        doc: String,
        block: String,
        change: impl FnOnce(&mut BlockRow),
    ) -> app::Result<()> {
        self.touch(&doc)?;
        let mut row = self.block_row(&doc, &block)?;
        change(&mut row);
        let _ = self.blocks.insert(&(doc.clone(), block.clone()), &row)?;
        env::emit(Event::BlockChanged { doc, block }, Audience::All)?;
        Ok(())
    }

    /// The document's live blocks in order.
    fn ordered_blocks(&self, doc: &str) -> app::Result<Vec<(String, BlockRow)>> {
        let mut out = Vec::new();
        for entry in self.order.get(&doc.to_owned())?.iter() {
            let (_, placed) = entry?;
            if placed.deleted {
                continue;
            }
            if let Some(row) = self.blocks.get(&(doc.to_owned(), placed.block.clone()))? {
                out.push((placed.block, row));
            }
        }
        Ok(out)
    }

    /// The body's plain text, one line per block.
    fn body_text(&self, doc: &str) -> app::Result<String> {
        let mut lines = Vec::new();
        for (id, _) in self.ordered_blocks(doc)? {
            lines.push(rich::plain(&rich::chars(&body_of(doc, &id))?));
        }
        Ok(lines.join("\n"))
    }

    fn comment(&self, id: &str) -> app::Result<(String, CommentRow)> {
        let doc = self
            .comment_docs
            .get(&id.to_owned())?
            .ok_or_else(|| not_found("comment", id))?;
        let row = self
            .comments
            .get(&(doc.clone(), id.to_owned()))?
            .ok_or_else(|| not_found("comment", id))?;
        Ok((doc, row))
    }

    /// The feed `who`'s alerts go to, while they may still see this folder: not for
    /// what they did themselves (`by`).
    fn feed_of(&self, who: &String, by: &str) -> app::Result<Option<feed_link::Link>> {
        if who == by || env::org_role(who).is_none() {
            return Ok(None);
        }
        let link = self.feeds.get(who)?;
        Ok(link.filter(|l| {
            l.live(env::time_now()) && l.team.as_ref().is_none_or(|t| env::in_team(who, t))
        }))
    }

    /// Renews `who`'s link to their feed: they just used the folder, so they still reach it.
    fn keep_feed(&mut self, who: &String) -> app::Result<()> {
        let now = env::time_now();
        if let Some(link) = self.feeds.get(who)?.and_then(|l| l.renewed(now)) {
            let _ = self.feeds.insert(who, &link)?;
        }
        Ok(())
    }

    /// Tells whoever created the document, and everyone who commented on it
    /// before, about a new comment.
    fn alert_comment(
        &mut self,
        doc_id: &str,
        meta: &DocMeta,
        id: &str,
        author: &String,
        body: &str,
    ) -> app::Result<()> {
        self.keep_feed(author)?;
        let mut to = BTreeSet::from([meta.created_by.clone()]);
        let earlier = [KeyPart::Str(doc_id.to_owned())];
        for entry in self.comments.prefix_iter(&earlier, FindOpts::default()) {
            let _ = to.insert(entry?.1.author);
        }
        let title = rich::plain(&rich::chars(&title_of(doc_id))?);
        let title = match title.trim() {
            "" => "Untitled",
            named => named,
        };
        let mut sent = 0;
        for who in &to {
            let Some(link) = self.feed_of(who, author)? else {
                continue;
            };
            if sent == feed_link::MAX_ALERTS {
                break;
            }
            sent += 1;
            let note = feed_link::Note {
                key: id.to_owned(),
                event: "CommentAdded",
                kind: feed_link::Kind::Message,
                title: format!("Commented on {title}"),
                body: body.to_owned(),
                // Names live in the organization: the feed reads it from `from_id`.
                from: String::new(),
                place: link.name.clone(),
                needs_you: true,
                fields: serde_json::json!({
                    "from_id": author, "text": body,
                    "where": format!("{}: {title}", link.name), "is_dm": false,
                    "item": doc_id,
                }),
                reply: Some(feed_link::Reply {
                    prompt: "Comment on the document".to_owned(),
                    method: "add_comment",
                    args: serde_json::json!({ "doc_id": doc_id, "body": "=answer" }),
                }),
            };
            env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))?;
        }
        Ok(())
    }

    fn owner_only(&self, what: &str) -> app::Result<()> {
        if account()? != env::app_owner() {
            return Err(forbidden(format!("only the registry owner may {what}")));
        }
        Ok(())
    }
}

fn block_view(doc: &str, id: String, row: BlockRow) -> app::Result<Block> {
    let chars = rich::chars(&body_of(doc, &id))?;
    Ok(Block {
        spans: rich::spans(&chars),
        ids: rich::runs(&chars)?,
        id,
        kind: row.kind,
        depth: row.depth,
        attrs: row.attrs,
    })
}

fn comment_view(id: String, doc_id: String, row: CommentRow) -> CommentView {
    CommentView {
        id,
        author: row.author,
        doc_id,
        body: row.body,
        created_at: row.created_at,
    }
}

/// The calling account; `LoginRequired` for anything that is not one.
fn account() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) | Caller::ApiKey { account, .. } => Ok(account),
        Caller::Public | Caller::System | Caller::App(_) | Caller::Visitor { .. } => {
            Err(AppError::login_required())
        }
    }
}

/// The account itself, not a key acting for it: whoever holds a
/// person's key must not say where that person's alerts go.
fn person() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) => Ok(account),
        _ => Err(AppError::login_required()),
    }
}

/// Whether the caller may delete what `creator` made: its creator, or the
/// folder's moderator (the account that created this instance).
fn may_delete(creator: &str) -> app::Result<bool> {
    let me = account()?;
    Ok(me == creator || me == env::app_owner())
}

/// The app that sent this message; `Invalid` for a person.
fn source_app() -> app::Result<String> {
    match env::caller() {
        Caller::App(app) => Ok(app),
        _ => Err(invalid("only another app says this")),
    }
}

/// The table of an embed: rows of one width, within the limits.
fn check_table(rows: &[Vec<String>]) -> app::Result<()> {
    let columns = rows.first().map_or(0, Vec::len);
    if columns == 0
        || columns > MAX_EMBED_COLUMNS
        || rows.len() * columns > MAX_EMBED_CELLS
        || rows.iter().any(|row| row.len() != columns)
    {
        return Err(invalid(format!(
            "an embed is 1 to {MAX_EMBED_CELLS} cells, in rows of the same width"
        )));
    }
    for cell in rows.iter().flatten() {
        check_chars("cell", cell, MAX_EMBED_CELL_LEN)?;
    }
    Ok(())
}

/// Stores a base64 PNG of an embed as a file.
fn store_png(base64: &str) -> app::Result<BlobRef> {
    let too_large = || {
        invalid(format!(
            "a picture is at most {MAX_EMBED_PICTURE_BYTES} bytes"
        ))
    };
    if base64.len() > MAX_EMBED_PICTURE_BYTES * 4 / 3 + 4 {
        return Err(too_large());
    }
    let bytes = BASE64_STANDARD
        .decode(base64)
        .map_err(|_| invalid("the picture is not base64"))?;
    if bytes.len() > MAX_EMBED_PICTURE_BYTES {
        return Err(too_large());
    }
    if !bytes.starts_with(PNG_SIGNATURE) {
        return Err(invalid("the picture is not a PNG"));
    }
    let mut file = files::create_typed("image/png")?;
    file.write_all(&bytes)?;
    file.finish()
}

/// A folder file's name without the spaces around it, or `Invalid`.
fn file_name(name: &str) -> app::Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(invalid("a file needs a name"));
    }
    check_chars("name", name, MAX_FILE_NAME_LEN)?;
    Ok(name.to_owned())
}

/// The site a link goes to: what follows `http://` or `https://`, up to the path.
/// Refuses every other scheme, and an address that is not what it seems: one with
/// a name before `@`, a backslash, a space or a character to be escaped.
fn link_site(url: &str) -> app::Result<&str> {
    if url.len() > MAX_URL_LEN {
        return Err(invalid(format!(
            "an address is at most {MAX_URL_LEN} characters"
        )));
    }
    let site = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .filter(|_| url.bytes().all(|b| b.is_ascii_graphic() && b != b'\\'))
        .and_then(|rest| rest.split(['/', '?', '#']).next())
        .filter(|site| !site.is_empty() && !site.starts_with(':') && !site.contains('@'))
        .ok_or_else(|| invalid("a link is an http or https address"))?;
    if url.contains(TICKET_FRAGMENT) {
        return Err(invalid("pass the secret of a link as `ticket`"));
    }
    Ok(site.strip_prefix("www.").unwrap_or(site))
}

/// `<kind>-<16 hex>`: 8 random bytes of the run.
fn fresh_id(kind: &str) -> String {
    let hex: String = env::random_bytes(8)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    format!("{kind}-{hex}")
}

/// A tag key: 1 to 64 lowercase letters, digits and dashes.
pub fn is_valid_tag_key(key: &str) -> bool {
    (1..=TAG_KEY_MAX).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn is_hex_color(s: &str) -> bool {
    s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn check_chars(what: &str, value: &str, max: usize) -> app::Result<()> {
    check_len(what, value.chars().count(), max)
}

fn check_len(what: &str, len: usize, max: usize) -> app::Result<()> {
    if len > max {
        return Err(invalid(format!(
            "{what} too long: {len} characters, limit is {max}"
        )));
    }
    Ok(())
}

pub(crate) fn not_found(what: &str, id: &str) -> AppError {
    Error::NotFound {
        message: format!("{what} not found: {id}"),
    }
    .into()
}

pub(crate) fn invalid(message: impl Into<String>) -> AppError {
    Error::Invalid {
        message: message.into(),
    }
    .into()
}

pub(crate) fn forbidden(message: impl Into<String>) -> AppError {
    Error::Forbidden {
        message: message.into(),
    }
    .into()
}
