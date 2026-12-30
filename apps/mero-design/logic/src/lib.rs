//! MeroDesign: a collaborative, Figma-style design board (elements, layers,
//! comments, live pointers, board roles) on core's component SDK
//! (`calimero-sdk`).
//!
//! One app instance is one board. The app runs on its cluster's leader, which
//! applies every write in one replicated log, so the state is plain maps and
//! sets: v1's CRDT plumbing (whole-record LWW by `updatedAt`, the
//! `PermissionedStorage` writer sets projected from `AccessControl`, `Ownable`
//! cells, per-owner `Authored` keys, the dedicated merge clock on `Member`) has
//! nothing left to decide. A later write simply replaces an earlier one.
//!
//! | v1 (`calimero-storage`) | here |
//! |---|---|
//! | `PermissionedStorage<IndexedMap<ElementId, Element>>`, `#[index] layer_index` | `elements: UnorderedMap<id, Element>` + `layers: Set<(layerIndex, id)>`, the paint order as an ordered set kept in step with every write |
//! | `UserStorage<Member>` | `members: UnorderedMap<account, Member>`, written only for the caller (a map, not `PerUser`, because the roster is listed) |
//! | `PermissionedStorage<UnorderedMap<CommentId, Comment>>` | `comments: UnorderedMap<id, Comment>` (`replies` always stored empty) |
//! | `PermissionedStorage<SortedMap<"{comment}/{createdAt:020}/{reply}", CommentReply>>` | `replies: UnorderedMap<(comment, createdAt, reply), CommentReply>`: one thread is a key prefix, in order |
//! | `Authored<UnorderedMap<device, CursorState>>` | `cursors: UnorderedMap<account, CursorState>`: one pointer per account |
//! | `Ownable<LwwRegister<String>>` name / description + `Frozen` init values | `name`, `description: Cell<String>` and `owner: Cell<String>` |
//! | `AccessControl` (admin tier + the `editor` role) | `admins`, `editors: Set<account>` |
//!
//! # Who may do what
//!
//! The organization decides who reaches the board: its owner, admins, members
//! and guests (in v1, every member of the context). The rules v1 kept in
//! storage (writer sets checked at merge on every node) are checks here, in the
//! method, against `env::caller()`, before anything is written:
//!
//! - **admin**: the board's owner (the app's owner at `init`) and whoever the
//!   owner hands the board to. Grants and revokes the editor role, clears the
//!   board.
//! - **editor**: an explicit grant, or (new) an owner or admin of the app's
//!   organization: v1's web client granted that on every board by hand
//!   ("team Admin implies canvas edit"); the contract now sees org roles itself.
//! - **viewer**: everyone else. May `join`, rename themselves and move their
//!   pointer; every canvas and comment write is `Forbidden`.
//!
//! Everything a client sees differently from v1 is in `apps/mero-design/README.md`,
//! "What changed in the port".

use std::collections::{BTreeMap, BTreeSet};

use calimero_feed_link as feed_link;
use calimero_sdk::env::{Caller, OrgRole};
use calimero_sdk::files;
use calimero_sdk::prelude::*;
use calimero_share_token::{self as share_token, SharePayload, SHARE_PURPOSE};
use serde::{Deserialize, Serialize};

/// Largest batch any `*Elements` method accepts.
pub const MAX_BATCH: usize = 200;
/// Largest page `getElementsPage` returns, and what `getElements` and the other
/// list views return at most.
pub const MAX_PAGE: u32 = 1000;
/// Page size `getElementsPage` uses when asked for 0.
pub const DEFAULT_PAGE: u32 = 500;
/// Rows read per batch when a method walks a collection.
const BATCH: u32 = 1000;
/// Candidates one write examines for release; bounds its reads.
const SWEEP_BATCH: u32 = 100;
/// How long an unused file stays a candidate, so undo can bring it back.
const RELEASE_GRACE_MS: u64 = 24 * 60 * 60 * 1000;

const MAX_SHARES: usize = 100; // live snapshot links a board keeps
const SHARE_TTL_SECS: u64 = 7 * 24 * 60 * 60; // how long a snapshot link opens

const MAX_ID_LEN: usize = 128; // an embed id Docs made
const MAX_DOCUMENT_CHARS: usize = 200;
const MAX_EMBEDS: u64 = 100; // documents a board is shown in
const MAX_LINKS: u64 = 100; // links to show the board that work at once
const TICKET_BYTES: usize = 24; // random bytes in the secret of such a link
const LINK_ID_LEN: usize = 16; // how much of a ticket names its link in lists
const MAX_EMBED_PICTURE_LEN: usize = 256 * 1024 / 3 * 4 + 4; // base64 of what Hyperfeed Docs takes

const ROLE_ADMIN: &str = "admin";
const ROLE_EDITOR: &str = "editor";
const ROLE_VIEWER: &str = "viewer";

// ── Element data ─────────────────────────────────────────────────────────────
//
// The element types are plain serde, exactly v1's JSON: camelCase element
// fields, `kind`-tagged `data`, and 64-bit fields (`createdAt`, `updatedAt`,
// `x`, `y`) as JSON numbers. The SDK writes 64-bit integers as decimal strings
// only where its macros see them (method parameters and results, records,
// events); a plain serde struct is opaque to them, which keeps every saved
// project file, the web client's element code and the agent guide's examples
// valid. Unix milliseconds and canvas pixels are far inside 2^53.

/// What an element is, as a JSON object tagged by `kind`: `rect`, `circle`, `line`,
/// `arrow`, `path`, `text`, `image` or `svg`, plus that kind's own fields.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, AbiType)]
#[serde(rename_all = "lowercase")]
#[serde(tag = "kind")]
pub enum ElementData {
    /// A rectangle filling the element's box; `cornerRadius` rounds its corners.
    Rect,
    /// An ellipse filling the element's box.
    Circle,
    /// A straight line.
    Line {
        /// The two end points, `"x1,y1 x2,y2"`, in pixels from the element's `x` and `y`.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        points: String,
    },
    /// A straight line with an arrowhead at its second point.
    Arrow {
        /// The two end points; the arrowhead is at the second.
        #[serde(default, skip_serializing_if = "String::is_empty")]
        points: String,
    },
    /// A freehand stroke or a closed outline.
    Path {
        /// SVG path data in pixels from the element's `x` and `y`, e.g. `"M 0 0 L 40 40 Z"`.
        points: String,
    },
    /// Text in the element's box.
    Text {
        /// The text itself; may be empty.
        content: String,
        /// Font size in pixels.
        #[serde(rename = "fontSize")]
        font_size: u32,
        /// A CSS font family, e.g. `"sans-serif"`.
        #[serde(rename = "fontFamily")]
        font_family: String,
        /// Bold weight.
        bold: bool,
        /// Italic style.
        italic: bool,
        /// Horizontal alignment: `"left"`, `"center"` or `"right"`; omitted means left.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        text_align: Option<String>,
        /// Vertical alignment inside the box: `"top"`, `"middle"` or `"bottom"`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        vertical_align: Option<String>,
    },
    /// A raster image stored as one of this app's blobs.
    Image {
        /// The image's own width in pixels, before any scaling to the element's box.
        #[serde(rename = "naturalWidth")]
        natural_width: u32,
        /// The image's own height in pixels.
        #[serde(rename = "naturalHeight")]
        natural_height: u32,
        /// Id of the blob holding the image, as `uploadBlob` answered it (64 hex).
        /// Stored as given: the contract does not read it.
        #[serde(rename = "blobId", default, skip_serializing_if = "String::is_empty")]
        blob_id: String,
    },
    /// An SVG image stored as one of this app's blobs.
    Svg {
        /// The SVG's own width in pixels.
        #[serde(rename = "naturalWidth")]
        natural_width: u32,
        /// The SVG's own height in pixels.
        #[serde(rename = "naturalHeight")]
        natural_height: u32,
        /// Id of the blob holding the SVG markup, as for an image.
        #[serde(rename = "blobId", default, skip_serializing_if = "String::is_empty")]
        blob_id: String,
    },
}

/// One element on the canvas.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, AbiType)]
#[abi(plain)]
#[serde(rename_all = "camelCase")]
pub struct Element {
    /// Chosen by the caller; use a fresh UUID. Writing an existing id replaces that element.
    pub id: String,
    /// What the element is, tagged by `kind`.
    pub data: ElementData,
    /// Left edge, canvas pixels.
    pub x: i64,
    /// Top edge, canvas pixels.
    pub y: i64,
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// Clockwise rotation in degrees.
    pub rotation: i32,
    /// Fill colour as a CSS colour; on a plain text element, the text colour.
    pub fill: String,
    /// Outline colour as a CSS colour.
    pub stroke: String,
    /// Outline width in pixels; 0 for none.
    pub stroke_width: u32,
    /// Opacity in percent, 0 to 100.
    pub opacity: u8,
    /// Paint order; higher paints on top.
    pub layer_index: u32,
    /// The creator's account, set by the contract; the value sent is ignored.
    pub created_by: String,
    /// Creation time, unix milliseconds.
    pub created_at: u64,
    /// Last change, unix milliseconds, as the client sent it.
    pub updated_at: u64,
    /// Drop shadow colour as a CSS colour; `null` for no shadow.
    pub shadow_color: Option<String>,
    /// Drop shadow horizontal offset in pixels.
    pub shadow_offset_x: Option<i32>,
    /// Drop shadow vertical offset in pixels.
    pub shadow_offset_y: Option<i32>,
    /// Drop shadow blur radius in pixels; `null` or 0 for no shadow.
    pub shadow_blur: Option<u32>,
    /// Layer name, a `/`-separated path: the groups, then the name. May carry client
    /// extras after a U+001F character; keep them when renaming.
    pub label: Option<String>,
    /// Corner radius in pixels for a `rect`; 0 or omitted means square corners.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub corner_radius: Option<u32>,
}

/// A board member: someone who has called `join`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, AbiType)]
#[abi(plain)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    /// The member's account, the id roles and ownership name.
    pub id: String,
    /// Display name the member chose.
    pub username: String,
    /// Avatar URL, or `null`.
    pub avatar: Option<String>,
    /// When the member joined, unix milliseconds from their own clock.
    pub joined_at: u64,
    /// Unix milliseconds of the last rename, from their own clock.
    pub username_updated_at: u64,
}

/// Board summary: name, description, counts and owner.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct BoardInfo {
    /// The board's name; `""` until its owner sets one (`updateBoard`), and then the
    /// app instance's name is the one to show.
    pub name: String,
    /// The board's description; may be empty.
    pub description: String,
    /// How many elements are on the canvas.
    pub element_count: u32,
    /// How many members have joined.
    pub member_count: u32,
    /// The owner's account.
    pub owner: Option<String>,
}

/// A member with their effective role.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MemberRole {
    /// The member's account.
    pub member: String,
    /// `"admin"`, `"editor"` or `"viewer"`.
    pub role: String,
    /// The member's account; always equal to `member` (v1 kept both).
    pub account: Option<String>,
}

/// A reply in a comment thread.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, AbiType)]
#[abi(plain)]
#[serde(rename_all = "camelCase")]
pub struct CommentReply {
    /// Reply id, chosen by the caller.
    pub id: String,
    /// The reply text.
    pub content: String,
    /// The writer's account, set by the contract.
    pub author: String,
    /// Unix milliseconds; replies are listed in this order.
    pub created_at: u64,
}

/// A comment pinned at a canvas point, with its replies.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, AbiType)]
#[abi(plain)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    /// Comment id, chosen by the caller.
    pub id: String,
    /// Pin position, canvas pixels.
    pub x: i64,
    /// Pin position, canvas pixels.
    pub y: i64,
    /// The comment text.
    pub content: String,
    /// The writer's account, set by the contract.
    pub author: String,
    /// Unix milliseconds.
    pub created_at: u64,
    /// The thread, oldest first: at most a page (1,000). Always stored empty and
    /// filled on read from `replies`, where each reply is its own entry.
    #[serde(default)]
    pub replies: Vec<CommentReply>,
}

/// A pointer's last reported position.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, AbiType)]
#[abi(plain)]
#[serde(rename_all = "camelCase")]
pub struct CursorState {
    /// Whose pointer this is: the account (v1: the device).
    pub identity: String,
    /// The account behind the pointer; equal to `identity`.
    #[serde(default)]
    pub account: String,
    /// Canvas pixels.
    pub x: i64,
    /// Canvas pixels.
    pub y: i64,
    /// Unix milliseconds of the last move.
    pub updated_at: u64,
}

/// One element's change in an `updateElements` call. Fields match `updateElement`'s
/// arguments (snake_case here, as in v1); an omitted or `null` field is left unchanged.
#[derive(Serialize, Deserialize, Clone, Debug, Default, AbiType)]
#[abi(plain)]
pub struct ElementPatch {
    /// The element to change; an unknown id is skipped.
    pub id: String,
    #[serde(default)]
    pub x: Option<i64>,
    #[serde(default)]
    pub y: Option<i64>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub rotation: Option<i32>,
    #[serde(default)]
    pub fill: Option<String>,
    #[serde(default)]
    pub stroke: Option<String>,
    #[serde(default)]
    pub stroke_width: Option<u32>,
    #[serde(default)]
    pub opacity: Option<u8>,
    #[serde(default)]
    pub corner_radius: Option<u32>,
}

/// One element's new label in an `updateElementLabels` call.
#[derive(Serialize, Deserialize, Clone, Debug, AbiType)]
pub struct LabelUpdate {
    /// The element to rename; an unknown id is skipped.
    pub id: String,
    /// The new label, as for `updateElementLabel`; `null` clears it.
    pub label: Option<String>,
}

/// One page of the canvas in paint order, and the cursor of the next (`null` at the end).
#[derive(Serialize, Deserialize, Clone, Debug, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ElementPage {
    pub items: Vec<Element>,
    pub next_cursor: Option<String>,
}

/// What `shareSnapshot` answers.
#[derive(Serialize, Clone, Debug, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotLink {
    /// Opaque; the argument of `getShared`.
    pub token: String,
    /// Names this link for `revokeShares`.
    pub share_id: String,
    /// Seconds; a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub expires_at: u64,
}

/// A snapshot link: the file it opens, who made it, and when it stops opening.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Share {
    file: String,
    by: String,
    expires_at: u64, // seconds
}

/// A document that shows this board, by its embed id.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct EmbedRow {
    docs: String,
    document: String,
    by: String,
    /// The link it was made from.
    link: Option<String>,
}

/// A copied link that shows this board in documents. Its id is the start of the
/// ticket; the rest is known only to whoever holds the link.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct LinkRow {
    ticket: String,
    by: String,
    at: u64,
}

/// A copied link that shows this board in documents, without its secret.
#[derive(Serialize, Clone, Debug, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct EmbedLink {
    pub id: String,
    /// The account that copied it.
    pub by: String,
    /// When: Unix milliseconds, a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub at: u64,
}

/// A document that shows this board.
#[derive(Serialize, Clone, Debug, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Embed {
    pub id: String,
    /// The Hyperfeed Docs instance the document is in.
    pub docs: String,
    /// The document's title when the board was put in it.
    pub document: String,
    /// The account that put it there, or that copied the link it was made from.
    pub by: String,
    /// The `listEmbedLinks` id of the link it was made from.
    pub link: Option<String>,
}

/// Where the caller's alerts go, as `myFeed` returns it to them alone: enough to
/// connect their other boards to the same feed.
#[derive(Debug, Clone, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MyFeed {
    pub feed: String,
    pub code: String,
    /// When it lapses unless they keep using this app: ms since the epoch.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub until: u64,
}

/// What a share token grants beyond the common fields: one share.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharedSnapshot {
    share_id: String,
}

// ── state ────────────────────────────────────────────────────────────────────

/// The board.
#[app::state(version = 1)]
pub struct MeroDesign {
    /// The name the owner set; empty until then.
    name: Cell<String>,
    /// The description the owner set; empty until then.
    description: Cell<String>,
    /// The board's owner: the app's owner at `init`, then whoever it is handed to.
    owner: Cell<String>,
    /// Board admins: the owner, by grant of a transfer. Never empty.
    admins: Set<String>,
    /// Accounts granted the editor role.
    editors: Set<String>,
    /// The canvas, by element id.
    elements: UnorderedMap<String, Element>,
    /// `(layerIndex, id)` for every element: the paint order, kept in step with
    /// every write to `elements`.
    layers: Set<(u32, String)>,
    /// Everyone who joined, by account; each entry written only by its account.
    members: UnorderedMap<String, Member>,
    /// Comments by id; their `replies` are always stored empty.
    comments: UnorderedMap<String, Comment>,
    /// `(comment, createdAt, reply)` → the reply: one comment's thread is a prefix, in order.
    replies: UnorderedMap<(String, u64, String), CommentReply>,
    /// One pointer per account, written only by that account.
    cursors: UnorderedMap<String, CursorState>,
    /// The image and SVG files `uploadBlob` kept, by file id: holding the ref
    /// keeps the file. Elements name them by id (`data.blobId`).
    files: UnorderedMap<String, BlobRef>,
    /// file id -> when no element last named it; released after `RELEASE_GRACE_MS` if still unused.
    releasing: UnorderedMap<String, u64>,
    /// Where the next sweep of `releasing` resumes; empty = the start.
    release_from: Cell<String>,
    /// Snapshot links by share id: a share names its file, so the file stays
    /// while the share lives. Revoking removes the record.
    shares: UnorderedMap<String, Share>,
    /// Embed id → the document that shows this board as a picture.
    embeds: UnorderedMap<String, EmbedRow>,
    /// Link id → a copied link that shows this board in documents.
    links: UnorderedMap<String, LinkRow>,
    /// The board as a base64 PNG, for `links` to show with no page open; empty without one.
    link_picture: Cell<String>,
    /// Account → the Hyperfeed feed its comments and replies are also sent to.
    feeds: UnorderedMap<String, feed_link::Link>,
}

#[app::logic]
impl MeroDesign {
    /// The empty board. The node runs it once, when the app is created; the app's
    /// owner becomes the board's owner and only admin. v1's `name` and
    /// `description` init arguments are gone: the board's name is the app
    /// instance's, and the creator sets it on the board with `updateBoard`.
    #[app::init]
    pub fn init() -> app::Result<Self> {
        let mut board = Self::load();
        let owner = env::app_owner();
        board.owner.set(&owner)?;
        let _new = board.admins.insert(&owner)?;
        Ok(board)
    }

    // ── board ────────────────────────────────────────────────────────────────

    /// The board's name, description, element and member counts, and owner.
    #[app::view]
    pub fn get_board(&self) -> app::Result<BoardInfo> {
        Ok(BoardInfo {
            name: self.name.get()?.unwrap_or_default(),
            description: self.description.get()?.unwrap_or_default(),
            element_count: count(self.elements.len()?),
            member_count: count(self.members.len()?),
            owner: self.owner.get()?,
        })
    }

    /// Rename or re-describe the board; `null` keeps a field. Owner only
    /// (`Forbidden`). Emits `BoardUpdated`.
    pub fn update_board(
        &mut self,
        name: Option<String>,
        description: Option<String>,
    ) -> app::Result<()> {
        self.require_owner()?;
        if let Some(n) = name {
            self.name.set(&n)?;
        }
        if let Some(d) = description {
            self.description.set(&d)?;
        }
        env::emit(Event::BoardUpdated {}, Audience::All)?;
        Ok(())
    }

    /// Hand the board to another account of the organization: it becomes owner and
    /// admin, and the caller stops being admin (so loses editing unless also an
    /// editor). Owner only (`Forbidden`); `Invalid` when `newOwner` is not an
    /// account of the app's organization. Emits `OwnerTransferred`.
    pub fn transfer_ownership(&mut self, new_owner: String) -> app::Result<()> {
        let previous = self.require_owner()?;
        require_account(&new_owner)?;
        self.owner.set(&new_owner)?;
        let _new = self.admins.insert(&new_owner)?;
        if previous != new_owner {
            let _was = self.admins.remove(&previous)?;
        }
        env::emit(Event::OwnerTransferred { member: new_owner }, Audience::All)?;
        Ok(())
    }

    // ── roles ────────────────────────────────────────────────────────────────

    /// Let a member change the canvas and comments. Admin only (`Forbidden`);
    /// `Invalid` when `member` is not an account of the app's organization (they
    /// need not have joined the board yet). Emits `RoleUpdated`.
    pub fn grant_editor(&mut self, member: String) -> app::Result<()> {
        self.require_admin()?;
        require_account(&member)?;
        let _new = self.editors.insert(&member)?;
        env::emit(Event::RoleUpdated { member }, Audience::All)?;
        Ok(())
    }

    /// Take the editor role away. Admin only (`Forbidden`). An admin's own admin
    /// role, and an org admin's editing, are unaffected. Emits `RoleUpdated`.
    pub fn revoke_editor(&mut self, member: String) -> app::Result<()> {
        self.require_admin()?;
        let _was = self.editors.remove(&member)?;
        env::emit(Event::RoleUpdated { member }, Audience::All)?;
        Ok(())
    }

    /// A member's effective role: `"admin"`, `"editor"` or `"viewer"`. Anything
    /// that names nobody is a viewer.
    #[app::view]
    pub fn get_role(&self, member: String) -> app::Result<String> {
        self.role_label(&member)
    }

    /// The caller's effective role.
    #[app::view]
    pub fn my_role(&self) -> app::Result<String> {
        self.role_label(&caller()?)
    }

    /// Whether the caller may change the canvas and comments.
    #[app::view]
    pub fn can_edit(&self) -> app::Result<bool> {
        self.is_editor(&caller()?)
    }

    /// Every member who has joined, with their effective role: at most a page (1,000).
    #[app::view]
    pub fn list_roles(&self) -> app::Result<Vec<MemberRole>> {
        let page = self.members.page(FindOpts::default().limit(MAX_PAGE))?;
        page.items
            .into_iter()
            .map(|(account, _)| {
                Ok(MemberRole {
                    role: self.role_label(&account)?,
                    account: Some(account.clone()),
                    member: account,
                })
            })
            .collect()
    }

    // ── members ──────────────────────────────────────────────────────────────

    /// Add the caller to the board's members, so others see their name. Anyone who
    /// reaches the app may join; joining grants no editing. Does nothing, and emits
    /// nothing, if the caller has already joined (`updateMemberUsername` renames).
    pub fn join(
        &mut self,
        username: String,
        avatar: Option<String>,
        timestamp: u64,
    ) -> app::Result<()> {
        let me = caller()?;
        if self.members.contains(&me)? {
            return Ok(());
        }
        let member = Member {
            id: me.clone(),
            username,
            avatar,
            joined_at: timestamp,
            username_updated_at: timestamp,
        };
        let _ = self.members.insert(&me, &member)?;
        env::emit(Event::MemberJoined { member: me }, Audience::All)?;
        Ok(())
    }

    /// Every member who has joined: at most a page (1,000), by account.
    #[app::view]
    pub fn get_members(&self) -> app::Result<Vec<Member>> {
        Ok(self
            .members
            .page(FindOpts::default().limit(MAX_PAGE))?
            .items
            .into_iter()
            .map(|(_, m)| m)
            .collect())
    }

    /// Rename the caller's own member entry. Does nothing if the caller has not
    /// joined. Emits `MemberUsernameUpdated`.
    pub fn update_member_username(&mut self, username: String, timestamp: u64) -> app::Result<()> {
        let me = caller()?;
        let Some(mut member) = self.members.get(&me)? else {
            return Ok(());
        };
        member.username = username;
        member.username_updated_at = timestamp;
        let _ = self.members.insert(&me, &member)?;
        env::emit(Event::MemberUsernameUpdated { member: me }, Audience::All)?;
        Ok(())
    }

    // ── elements ─────────────────────────────────────────────────────────────

    /// Add an element, or replace the element with the same `id`. Editors only
    /// (`Forbidden`). `createdBy` is set by the contract. For an `image` or `svg`,
    /// `blobId` names a blob uploaded to this app. Answers the id. Emits `ElementAdded`.
    pub fn add_element(&mut self, element: Element) -> app::Result<String> {
        self.require_editor()?;
        let (id, old) = self.insert_element(element)?;
        self.release_unused_files(&old.into_iter().collect())?;
        env::emit(Event::ElementAdded { id: id.clone() }, Audience::All)?;
        Ok(id)
    }

    /// `addElement` for many elements in one call (a paste, an import): at most
    /// 200, else `Invalid` and nothing is added. Editors only. Answers the ids in
    /// order. Emits one `ElementsAdded`.
    pub fn add_elements(&mut self, elements: Vec<Element>) -> app::Result<Vec<String>> {
        self.require_editor()?;
        require_batch(elements.len())?;
        if elements.is_empty() {
            return Ok(Vec::new());
        }
        let mut ids = Vec::with_capacity(elements.len());
        let mut replaced = BTreeSet::new();
        for element in elements {
            let (id, old) = self.insert_element(element)?;
            ids.push(id);
            replaced.extend(old);
        }
        self.release_unused_files(&replaced)?;
        env::emit(Event::ElementsAdded { ids: ids.clone() }, Audience::All)?;
        Ok(ids)
    }

    /// Move, resize or restyle an element; `null` leaves a field unchanged. Editors
    /// only. Does nothing if `id` names no element. Emits `ElementUpdated`.
    #[allow(clippy::too_many_arguments)]
    pub fn update_element(
        &mut self,
        id: String,
        x: Option<i64>,
        y: Option<i64>,
        width: Option<u32>,
        height: Option<u32>,
        rotation: Option<i32>,
        fill: Option<String>,
        stroke: Option<String>,
        stroke_width: Option<u32>,
        opacity: Option<u8>,
        corner_radius: Option<u32>,
        updated_at: u64,
    ) -> app::Result<()> {
        self.require_editor()?;
        let patch = ElementPatch {
            id,
            x,
            y,
            width,
            height,
            rotation,
            fill,
            stroke,
            stroke_width,
            opacity,
            corner_radius,
        };
        if let Some(id) = self.patch_element(patch, updated_at)? {
            env::emit(Event::ElementUpdated { id }, Audience::All)?;
        }
        Ok(())
    }

    /// `updateElement` for many elements in one call (a multi-select drag): at most
    /// 200 patches, else `Invalid`. Editors only. Unknown ids are skipped. Emits one
    /// `ElementsUpdated` naming the ids that existed.
    pub fn update_elements(
        &mut self,
        patches: Vec<ElementPatch>,
        updated_at: u64,
    ) -> app::Result<()> {
        self.require_editor()?;
        require_batch(patches.len())?;
        let mut ids = Vec::new();
        for patch in patches {
            if let Some(id) = self.patch_element(patch, updated_at)? {
                ids.push(id);
            }
        }
        if !ids.is_empty() {
            env::emit(Event::ElementsUpdated { ids }, Audience::All)?;
        }
        Ok(())
    }

    /// Set or clear an element's label (its layer name and group). Editors only.
    /// Does nothing if `id` names no element. Emits `ElementUpdated`.
    pub fn update_element_label(
        &mut self,
        id: String,
        label: Option<String>,
        updated_at: u64,
    ) -> app::Result<()> {
        self.require_editor()?;
        if self.set_label(&id, label, updated_at)? {
            env::emit(Event::ElementUpdated { id }, Audience::All)?;
        }
        Ok(())
    }

    /// `updateElementLabel` for many elements in one call: at most 200, else
    /// `Invalid`. Editors only. Unknown ids are skipped. Emits one `ElementsUpdated`.
    pub fn update_element_labels(
        &mut self,
        labels: Vec<LabelUpdate>,
        updated_at: u64,
    ) -> app::Result<()> {
        self.require_editor()?;
        require_batch(labels.len())?;
        let mut ids = Vec::new();
        for u in labels {
            if self.set_label(&u.id, u.label, updated_at)? {
                ids.push(u.id);
            }
        }
        if !ids.is_empty() {
            env::emit(Event::ElementsUpdated { ids }, Audience::All)?;
        }
        Ok(())
    }

    /// Change a text element's content or style; `null` leaves a field unchanged.
    /// Editors only. Does nothing if `id` names no element; on an element that is
    /// not text it changes only `updatedAt`. Emits `ElementUpdated`.
    #[allow(clippy::too_many_arguments)]
    pub fn update_text_style(
        &mut self,
        id: String,
        content: Option<String>,
        font_family: Option<String>,
        font_size: Option<u32>,
        bold: Option<bool>,
        italic: Option<bool>,
        text_align: Option<String>,
        vertical_align: Option<String>,
        updated_at: u64,
    ) -> app::Result<()> {
        self.require_editor()?;
        let Some(mut el) = self.elements.get(&id)? else {
            return Ok(());
        };
        if let ElementData::Text {
            content: c,
            font_family: ff,
            font_size: fs,
            bold: b,
            italic: i,
            text_align: ta,
            vertical_align: va,
        } = &mut el.data
        {
            if let Some(v) = content {
                *c = v;
            }
            if let Some(v) = font_family {
                *ff = v;
            }
            if let Some(v) = font_size {
                *fs = v;
            }
            if let Some(v) = bold {
                *b = v;
            }
            if let Some(v) = italic {
                *i = v;
            }
            if let Some(v) = text_align {
                *ta = Some(v);
            }
            if let Some(v) = vertical_align {
                *va = Some(v);
            }
        }
        el.updated_at = updated_at;
        let _ = self.elements.insert(&id, &el)?;
        env::emit(Event::ElementUpdated { id }, Audience::All)?;
        Ok(())
    }

    /// Set or remove an element's drop shadow: all four fields are replaced, all
    /// `null` removes it. Editors only. Does nothing if `id` names no element.
    /// Emits `ElementUpdated`.
    pub fn update_shadow(
        &mut self,
        id: String,
        shadow_color: Option<String>,
        shadow_offset_x: Option<i32>,
        shadow_offset_y: Option<i32>,
        shadow_blur: Option<u32>,
        updated_at: u64,
    ) -> app::Result<()> {
        self.require_editor()?;
        let Some(mut el) = self.elements.get(&id)? else {
            return Ok(());
        };
        el.shadow_color = shadow_color;
        el.shadow_offset_x = shadow_offset_x;
        el.shadow_offset_y = shadow_offset_y;
        el.shadow_blur = shadow_blur;
        el.updated_at = updated_at;
        let _ = self.elements.insert(&id, &el)?;
        env::emit(Event::ElementUpdated { id }, Audience::All)?;
        Ok(())
    }

    /// Delete every element, for every member. Board admin only (`Forbidden`).
    /// Emits `LayerReordered`.
    pub fn clear_elements(&mut self) -> app::Result<()> {
        self.require_admin()?;
        let held = self
            .elements
            .iter()
            .map(|e| e.map(|(_, el)| el))
            .collect::<Result<Vec<_>, _>>()?;
        let _ = self.elements.clear()?;
        let _ = self.layers.clear()?;
        self.release_unused_files(&held.iter().filter_map(file_of).map(str::to_owned).collect())?;
        env::emit(Event::LayerReordered {}, Audience::All)?;
        Ok(())
    }

    /// Delete every comment and reply, for every member. Board admin only
    /// (`Forbidden`). Emits no event, as in v1.
    pub fn clear_comments(&mut self) -> app::Result<()> {
        self.require_admin()?;
        let _ = self.comments.clear()?;
        let _ = self.replies.clear()?;
        Ok(())
    }

    /// Delete an element. Editors only. An unknown id is not an error, and still
    /// emits `ElementDeleted`.
    pub fn delete_element(&mut self, id: String) -> app::Result<()> {
        self.require_editor()?;
        let old = self.remove_element(&id)?;
        self.release_unused_files(&old.into_iter().collect())?;
        env::emit(Event::ElementDeleted { id }, Audience::All)?;
        Ok(())
    }

    /// `deleteElement` for many elements in one call: at most 200 ids, else
    /// `Invalid`. Editors only. Ids already gone are fine. Emits one `ElementsDeleted`.
    pub fn delete_elements(&mut self, ids: Vec<String>) -> app::Result<()> {
        self.require_editor()?;
        require_batch(ids.len())?;
        if ids.is_empty() {
            return Ok(());
        }
        let mut removed = BTreeSet::new();
        for id in &ids {
            removed.extend(self.remove_element(id)?);
        }
        self.release_unused_files(&removed)?;
        env::emit(Event::ElementsDeleted { ids }, Audience::All)?;
        Ok(())
    }

    // ── blobs ────────────────────────────────────────────────────────────────

    /// Keeps this call's byte body (an image or SVG, at most 16 MiB) as one of
    /// the board's files and answers its id (64 hex), which an `image` or `svg`
    /// element stores as `blobId`. Editors only.
    #[app::accepts_body]
    pub fn upload_blob(&mut self) -> app::Result<String> {
        self.require_editor()?;
        let Some(file) = files::body() else {
            return Err(invalid("send the file as the call's byte body"));
        };
        if files::info(&file).is_none_or(|i| i.size == 0) {
            return Err(invalid("the file is empty"));
        }
        let id = file.id();
        let _ = self.files.insert(&id, &file)?;
        let _ = self.releasing.remove(&id)?;
        self.sweep()?;
        Ok(id)
    }

    /// A link anyone holding it can read board file `file` (one `uploadBlob` kept,
    /// typically a rendered export) through for a week, while the deployer allows
    /// public file links. Editors only. `Invalid` for a file the board does not
    /// hold or when the board already keeps 100 live links.
    pub fn share_snapshot(&mut self, file: String) -> app::Result<SnapshotLink> {
        let me = self.require_editor()?;
        if !self.files.contains(&file)? {
            return Err(invalid("the board holds no such file"));
        }
        self.drop_expired_shares()?;
        if self.shares.len()? as usize >= MAX_SHARES {
            return Err(invalid(
                "the board keeps at most 100 links; revoke some first",
            ));
        }
        let share_id = hex(&env::random_bytes(16));
        let expires_at = env::time_now() / 1000 + SHARE_TTL_SECS;
        let _ = self.releasing.remove(&file)?;
        let _ = self.shares.insert(
            &share_id,
            &Share {
                file,
                by: me.clone(),
                expires_at,
            },
        )?;
        let payload = SharePayload {
            purpose: SHARE_PURPOSE.to_owned(),
            by: me,
            expiry: expires_at,
            epoch: 0, // revoking removes the share, so there is no epoch to compare
            app_id: env::app_id(),
            subject: SharedSnapshot {
                share_id: share_id.clone(),
            },
        };
        let token = share_token::mint(&payload, |bytes| {
            env::sign(bytes).map_err(|e| e.to_string())
        })
        .map_err(share_error)?;
        Ok(SnapshotLink {
            token,
            share_id,
            expires_at,
        })
    }

    /// Shows this board in a Hyperfeed Docs document: sends `picture`, a base64
    /// PNG of the board of at most 256 KiB, to the Docs instance `docs` for the
    /// embed id its `newEmbed` made. Call it again to update the picture;
    /// `document`, the title `listEmbeds` shows, is kept from the first time. Whoever
    /// can open the document sees it, with or without access to this board.
    /// Editors only. Emits `EmbedsChanged` the first time.
    // An argument, not a byte body: this contract cannot read a body's bytes
    // while the board's public links are off, and neither could the Docs page.
    pub fn send_embed(
        &mut self,
        docs: String,
        embed: String,
        document: String,
        picture: String,
    ) -> app::Result<()> {
        let me = self.require_editor()?;
        check_embed_picture(&picture)?;
        match self.embeds.get(&embed)? {
            Some(row) if row.docs == docs => {}
            Some(_) => return Err(invalid("that embed is in another document")),
            None => {
                if !self.may_embed(&embed)? {
                    return Err(invalid(format!(
                        "a board is shown in at most {MAX_EMBEDS} documents, by the embed ids they give"
                    )));
                }
                let row = EmbedRow {
                    docs: docs.clone(),
                    document: document.chars().take(MAX_DOCUMENT_CHARS).collect(),
                    by: me,
                    link: None,
                };
                self.keep_embed(&embed, &row)?;
            }
        }
        self.show_in(&docs, &embed, &picture)
    }

    /// Makes a link that shows this board in documents, and answers its ticket:
    /// the secret `embedFromLink` takes. Anyone in the organization who has it
    /// can put the board in a document, and whoever can open that document sees
    /// it, with or without access to this board. `picture`, a base64 PNG of the
    /// board of at most 256 KiB, is kept so the link works with no page open;
    /// `updateLinkPicture` replaces it. Asked again, a caller gets their ticket
    /// back. Editors only. Emits `EmbedsChanged` for a new link.
    pub fn make_embed_link(&mut self, picture: String) -> app::Result<String> {
        let me = self.require_editor()?;
        check_embed_picture(&picture)?;
        self.link_picture.set(&picture)?;
        for entry in self.links.iter() {
            let (_, row) = entry?;
            if row.by == me {
                return Ok(row.ticket);
            }
        }
        if self.links.len()? >= MAX_LINKS {
            return Err(invalid(format!(
                "a board has at most {MAX_LINKS} links; revoke some first"
            )));
        }
        let ticket = hex(&env::random_bytes(TICKET_BYTES));
        let row = LinkRow {
            ticket: ticket.clone(),
            by: me,
            at: env::time_now(),
        };
        let _ = self.links.insert(&link_id(&ticket), &row)?;
        env::emit(Event::EmbedsChanged {}, Audience::All)?;
        Ok(ticket)
    }

    /// Replaces the picture a link shows first, after an edit. A no-op while the
    /// board has no link. Editors only.
    pub fn update_link_picture(&mut self, picture: String) -> app::Result<()> {
        self.require_editor()?;
        check_embed_picture(&picture)?;
        if self.links.len()? > 0 {
            self.link_picture.set(&picture)?;
        }
        Ok(())
    }

    /// The links that show this board in documents, without their secret.
    #[app::view]
    pub fn list_embed_links(&self) -> app::Result<Vec<EmbedLink>> {
        self.links
            .iter()
            .map(|entry| {
                let (id, row) = entry?;
                Ok(EmbedLink {
                    id,
                    by: row.by,
                    at: row.at,
                })
            })
            .collect()
    }

    /// Withdraws a link by its `listEmbedLinks` id: it shows the board nowhere
    /// new, and every document it was used in stops showing it. An unknown id is
    /// a no-op. Only whoever copied it, or the board's owner. Emits
    /// `EmbedsChanged`.
    pub fn revoke_embed_link(&mut self, id: String) -> app::Result<()> {
        let me = caller()?;
        let Some(link) = self.links.get(&id)? else {
            return Ok(());
        };
        if link.by != me && self.owner.get()?.as_ref() != Some(&me) {
            return Err(forbidden(
                "only whoever copied a link, or the board's owner, can revoke it",
            ));
        }
        let _ = self.links.remove(&id)?;
        if self.links.len()? == 0 {
            self.link_picture.set(&String::new())?;
        }
        let mut shown = Vec::new();
        for entry in self.embeds.iter() {
            let (embed, row) = entry?;
            if row.link.as_ref() == Some(&id) {
                shown.push((embed, row.docs));
            }
        }
        for (embed, docs) in shown {
            let _ = self.embeds.remove(&embed)?;
            stop_showing(&docs, &embed)?;
        }
        env::emit(Event::EmbedsChanged {}, Audience::All)
    }

    /// A Docs instance asks for the board with the ticket of a link, to show it
    /// as `embed` in `document`. It is answered with a message: the picture, or
    /// that the link does not work, when the ticket is unknown or revoked, whoever
    /// copied it may no longer edit, or the board is in too many documents.
    #[app::allow(app = "*")]
    pub fn embed_from_link(
        &mut self,
        ticket: String,
        embed: String,
        document: String,
    ) -> app::Result<()> {
        let Caller::App(docs) = env::caller() else {
            return Err(invalid("only Hyperfeed Docs asks this"));
        };
        let id = link_id(&ticket);
        let link = self.links.get(&id)?.filter(|l| l.ticket == ticket);
        let by = match link {
            // Someone who left the organization keeps what they were granted here.
            Some(link)
                if env::org_role(&link.by).is_some()
                    && self.is_editor(&link.by)?
                    && self.may_embed(&embed)? =>
            {
                link.by
            }
            _ => {
                return env::xcall(&docs, "embedRefused", &serde_json::json!({ "id": embed }));
            }
        };
        let row = EmbedRow {
            docs: docs.clone(),
            document: document.chars().take(MAX_DOCUMENT_CHARS).collect(),
            by,
            link: Some(id),
        };
        self.keep_embed(&embed, &row)?;
        let picture = self.link_picture.get()?.unwrap_or_default();
        self.show_in(&docs, &embed, &picture)
    }

    /// The documents that show this board.
    #[app::view]
    pub fn list_embeds(&self) -> app::Result<Vec<Embed>> {
        self.embeds
            .iter()
            .map(|entry| {
                let (id, row) = entry?;
                Ok(Embed {
                    id,
                    docs: row.docs,
                    document: row.document,
                    by: row.by,
                    link: row.link,
                })
            })
            .collect()
    }

    /// Stops showing this board in a document: its picture is removed there. An
    /// unknown id is a no-op. Editors only. Emits `EmbedsChanged`.
    pub fn stop_embed(&mut self, embed: String) -> app::Result<()> {
        self.require_editor()?;
        let Some(row) = self.embeds.remove(&embed)? else {
            return Ok(());
        };
        stop_showing(&row.docs, &embed)?;
        env::emit(Event::EmbedsChanged {}, Audience::All)
    }

    /// The document no longer shows this board: stop sending to it.
    #[app::allow(app = "*")]
    pub fn embed_gone(&mut self, embed: String) -> app::Result<()> {
        let Caller::App(from) = env::caller() else {
            return Err(invalid("only Hyperfeed Docs says this"));
        };
        if self.embeds.get(&embed)?.is_none_or(|row| row.docs != from) {
            return Ok(());
        }
        let _ = self.embeds.remove(&embed)?;
        env::emit(Event::EmbedsChanged {}, Audience::All)
    }

    /// Withdraws the caller's snapshot link `shareId`, or every one of theirs when
    /// it is null; a file no link names any more is released after the grace.
    /// `Invalid` for a link that is not the caller's.
    pub fn revoke_shares(&mut self, share_id: Option<String>) -> app::Result<()> {
        let me = caller()?;
        let mut keys = Vec::new();
        for entry in self.shares.iter() {
            let (id, share) = entry?;
            if share.by == me && share_id.as_ref().is_none_or(|s| *s == id) {
                keys.push((id, share.file));
            }
        }
        if share_id.is_some() && keys.is_empty() {
            return Err(invalid("you have no such link"));
        }
        for (id, _) in &keys {
            let _ = self.shares.remove(id)?;
        }
        self.release_unused_files(&keys.into_iter().map(|(_, file)| file).collect())
    }

    /// The bytes behind a `shareSnapshot` token, as a stream, for anyone who
    /// holds it. Public: the token is the credential, so it is checked here.
    /// `Invalid` for a forged or foreign token, `Forbidden` once expired or
    /// revoked or when its maker can no longer edit the board. A view reads the
    /// newest log entry's time, so an idle board expires a link a little late.
    #[app::view]
    #[app::public_view]
    #[app::answers_stream]
    pub fn get_shared(&self, token: String) -> app::Result<()> {
        let payload: SharePayload<SharedSnapshot> = share_token::open(
            &token,
            &env::app_id(),
            env::time_now() / 1000,
            |body, tag| env::verify(body, tag).map_err(|e| e.to_string()),
        )
        .map_err(share_error)?;
        let revoked = || forbidden("This link has been revoked");
        let share = self
            .shares
            .get(&payload.subject.share_id)?
            .ok_or_else(revoked)?;
        if !self.is_editor(&share.by)? {
            return Err(revoked());
        }
        let Some(file) = self.files.get(&share.file)? else {
            return Err(revoked());
        };
        app::stream(&[app::StreamPart { file, range: None }])
    }

    /// The bytes of the board's file `id` (an element's `blobId`), as a stream.
    #[app::view]
    #[app::answers_stream]
    pub fn blob(&self, id: String) -> app::Result<()> {
        let _ = caller()?;
        let Some(file) = self.files.get(&id)? else {
            return Err(invalid("the board holds no such file"));
        };
        app::stream(&[app::StreamPart { file, range: None }])
    }

    /// The canvas in paint order, lowest `layerIndex` first: at most a page
    /// (1,000 elements). `getElementsPage` reads a larger board page by page.
    #[app::view]
    pub fn get_elements(&self) -> app::Result<Vec<Element>> {
        Ok(self.element_page(None, MAX_PAGE)?.items)
    }

    /// One page of the canvas in paint order. `cursor` is the previous page's
    /// `nextCursor` (`null` for the first page); `limit` 0 means 500, more than
    /// 1,000 means 1,000. New: v1 returned the whole board from `getElements`.
    #[app::view]
    pub fn get_elements_page(
        &self,
        cursor: Option<String>,
        limit: u32,
    ) -> app::Result<ElementPage> {
        let limit = match limit {
            0 => DEFAULT_PAGE,
            n => n.min(MAX_PAGE),
        };
        self.element_page(cursor, limit)
    }

    /// One element by id, or `null`.
    #[app::view]
    pub fn get_element(&self, id: String) -> app::Result<Option<Element>> {
        Ok(self.elements.get(&id)?)
    }

    /// Several elements by id in one read (the ids a batch event named): those that
    /// exist, in the order asked. At most 1,000 ids, else `Invalid`.
    #[app::view]
    pub fn get_elements_by_ids(&self, ids: Vec<String>) -> app::Result<Vec<Element>> {
        if ids.len() > MAX_PAGE as usize {
            return Err(invalid(format!(
                "at most {MAX_PAGE} ids in one read, got {}",
                ids.len()
            )));
        }
        let mut out = Vec::with_capacity(ids.len());
        for id in &ids {
            if let Some(el) = self.elements.get(id)? {
                out.push(el);
            }
        }
        Ok(out)
    }

    // ── layer order ──────────────────────────────────────────────────────────

    /// Move one element to a position in the paint order (0 at the back; past the
    /// end is clamped to the front). Only the elements whose index must change are
    /// written. Editors only. Does nothing if `id` names no element. Emits
    /// `LayerReordered`.
    pub fn set_layer_index(&mut self, id: String, index: u32, updated_at: u64) -> app::Result<()> {
        self.require_editor()?;
        let order = self.layer_order()?;
        let Some(writes) = layer_move_writes(&order, &id, index as usize) else {
            return Ok(());
        };
        for (key, layer) in &writes {
            let stamp = (*key == id).then_some(updated_at);
            self.move_layer(key, *layer, stamp)?;
        }
        env::emit(Event::LayerReordered {}, Audience::All)?;
        Ok(())
    }

    /// Paint an element above every other one. Editors only. Does nothing for an
    /// unknown id. Emits `LayerReordered`.
    pub fn bring_to_front(&mut self, id: String) -> app::Result<()> {
        self.require_editor()?;
        if !self.elements.contains(&id)? {
            return Ok(());
        }
        let top = self.layers.last()?.map_or(0, |(layer, _)| layer);
        self.move_layer(&id, top.saturating_add(1), None)?;
        env::emit(Event::LayerReordered {}, Audience::All)?;
        Ok(())
    }

    /// Paint an element below every other one. Editors only. Does nothing for an
    /// unknown id. Emits `LayerReordered`.
    pub fn send_to_back(&mut self, id: String) -> app::Result<()> {
        self.require_editor()?;
        let order = self.layer_order()?;
        let Some(writes) = layer_move_writes(&order, &id, 0) else {
            return Ok(());
        };
        for (key, layer) in &writes {
            self.move_layer(key, *layer, None)?;
        }
        env::emit(Event::LayerReordered {}, Audience::All)?;
        Ok(())
    }

    // ── comments ─────────────────────────────────────────────────────────────

    /// Pin a comment at a canvas point, or replace the comment with the same `id`
    /// (its replies are kept). Editors only; the author is the caller. Emits `CommentAdded`.
    pub fn add_comment(
        &mut self,
        id: String,
        x: i64,
        y: i64,
        content: String,
        created_at: u64,
    ) -> app::Result<()> {
        let author = self.require_editor()?;
        let comment = Comment {
            id: id.clone(),
            x,
            y,
            content,
            author,
            created_at,
            replies: Vec::new(),
        };
        let _ = self.comments.insert(&id, &comment)?;
        env::emit(Event::CommentAdded { id }, Audience::All)?;
        self.alert_comment(&comment)
    }

    /// Reply to a comment. Editors only; the author is the caller. The contract picks
    /// `replyId` and `createdAt` (now) when they are left out. `Invalid` when the
    /// comment does not exist. Emits `CommentUpdated`.
    pub fn add_reply(
        &mut self,
        comment_id: String,
        reply_id: Option<String>,
        content: String,
        created_at: Option<u64>,
    ) -> app::Result<()> {
        let author = self.require_editor()?;
        let Some(comment) = self.comments.get(&comment_id)? else {
            return Err(invalid("this comment was deleted"));
        };
        let reply = CommentReply {
            id: reply_id.unwrap_or_else(|| hex(&env::random_bytes(16))),
            content,
            author,
            created_at: created_at.unwrap_or_else(env::time_now),
        };
        let _ = self.replies.insert(
            &(comment_id.clone(), reply.created_at, reply.id.clone()),
            &reply,
        )?;
        env::emit(Event::CommentUpdated { id: comment_id }, Audience::All)?;
        self.alert_reply(&comment, &reply)
    }

    /// Delete one reply. Editors only. Does nothing, and emits nothing, if the
    /// reply is not there. Emits `CommentUpdated`.
    pub fn delete_reply(&mut self, comment_id: String, reply_id: String) -> app::Result<()> {
        self.require_editor()?;
        // The key holds the reply's time, which the caller does not name: read
        // the whole thread a page at a time (reads only), not just its first page.
        let thread = [KeyPart::Str(comment_id.clone())];
        let mut keys = Vec::new();
        let mut opts = FindOpts::default().limit(BATCH);
        loop {
            let page = self.replies.prefix(&thread, opts)?;
            keys.extend(
                page.items
                    .into_iter()
                    .map(|(k, _)| k)
                    .filter(|(_, _, r)| *r == reply_id),
            );
            match page.next {
                Some(cursor) => opts = FindOpts::default().limit(BATCH).cursor(cursor),
                None => break,
            }
        }
        if keys.is_empty() {
            return Ok(());
        }
        for key in keys {
            let _ = self.replies.remove(&key)?;
        }
        env::emit(Event::CommentUpdated { id: comment_id }, Audience::All)?;
        Ok(())
    }

    /// Delete a comment and its replies. Editors only. An unknown id is not an
    /// error, and still emits `CommentDeleted`.
    pub fn delete_comment(&mut self, id: String) -> app::Result<()> {
        self.require_editor()?;
        let _ = self.comments.remove(&id)?;
        loop {
            let keys = self.thread_keys(&id)?;
            if keys.is_empty() {
                break;
            }
            for key in keys {
                let _ = self.replies.remove(&key)?;
            }
        }
        env::emit(Event::CommentDeleted { id }, Audience::All)?;
        Ok(())
    }

    /// The comments, each with its replies oldest first: at most a page of
    /// comments (1,000), each with at most a page of replies.
    #[app::view]
    pub fn get_comments(&self) -> app::Result<Vec<Comment>> {
        let page = self.comments.page(FindOpts::default().limit(MAX_PAGE))?;
        page.items
            .into_iter()
            .map(|(id, mut c)| {
                c.replies = self
                    .replies
                    .prefix(&[KeyPart::Str(id)], FindOpts::default().limit(MAX_PAGE))?
                    .items
                    .into_iter()
                    .map(|(_, r)| r)
                    .collect();
                Ok(c)
            })
            .collect()
    }

    // ── the person's Hyperfeed feed ──────────────────────────────────────────

    /// Sends what needs the caller here (a comment on a board of
    /// theirs, a reply on a comment they wrote or replied to) to their
    /// Hyperfeed feed too, from now on. `feed` and `code` come from the feed; `name` is
    /// this board's, as the feed lists it; `team` is the team that gives the caller the
    /// board, checked before every alert, and `null` where everyone in the organization
    /// has it.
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

    // ── pointers ─────────────────────────────────────────────────────────────

    /// Report the caller's pointer position to the other members. Open to everyone
    /// who reaches the board, viewers included. One pointer per account (v1: per
    /// device). Emits `CursorMoved`.
    pub fn update_cursor(&mut self, x: i64, y: i64, updated_at: u64) -> app::Result<()> {
        let me = caller()?;
        let cursor = CursorState {
            identity: me.clone(),
            account: me.clone(),
            x,
            y,
            updated_at,
        };
        let _ = self.cursors.insert(&me, &cursor)?;
        env::emit(Event::CursorMoved { identity: me }, Audience::All)?;
        Ok(())
    }

    /// Every pointer's last reported position: at most a page (1,000).
    #[app::view]
    pub fn get_cursors(&self) -> app::Result<Vec<CursorState>> {
        Ok(self
            .cursors
            .page(FindOpts::default().limit(MAX_PAGE))?
            .items
            .into_iter()
            .map(|(_, c)| c)
            .collect())
    }

    // ── internal ─────────────────────────────────────────────────────────────

    /// Stores one element and keeps `layers` in step. `createdBy` is the caller,
    /// or, when the id is already on the board, whoever created it first.
    /// Also answers the file the replaced element held, if any.
    fn insert_element(&mut self, mut element: Element) -> app::Result<(String, Option<String>)> {
        let id = element.id.clone();
        if id.is_empty() {
            return Err(invalid("an element needs an id"));
        }
        if let Some(file) = file_of(&element) {
            let _ = self.releasing.remove(&file.to_owned())?;
        }
        let mut old_file = None;
        element.created_by = match self.elements.get(&id)? {
            Some(existing) => {
                let _ = self.layers.remove(&(existing.layer_index, id.clone()))?;
                old_file = file_of(&existing).map(str::to_owned);
                existing.created_by
            }
            None => caller()?,
        };
        let _ = self.layers.insert(&(element.layer_index, id.clone()))?;
        let _ = self.elements.insert(&id, &element)?;
        Ok((id, old_file))
    }

    /// Answers the file the removed element held, if any.
    fn remove_element(&mut self, id: &str) -> app::Result<Option<String>> {
        let Some(old) = self.elements.remove(&id.to_owned())? else {
            return Ok(None);
        };
        let _ = self.layers.remove(&(old.layer_index, id.to_owned()))?;
        Ok(file_of(&old).map(str::to_owned))
    }

    /// Removes the shares that have expired and marks their files as release candidates;
    /// runs when a link is made.
    fn drop_expired_shares(&mut self) -> app::Result<()> {
        let now = env::time_now() / 1000;
        let mut gone = BTreeSet::new();
        let mut keys = Vec::new();
        for entry in self.shares.iter() {
            let (id, share) = entry?;
            if share.expires_at <= now {
                gone.insert(share.file);
                keys.push(id);
            }
        }
        for id in keys {
            let _ = self.shares.remove(&id)?;
        }
        self.release_unused_files(&gone)
    }

    /// Marks each of `ids` as a release candidate, then sweeps. A scan in
    /// `sweep` keeps any an element still names.
    fn release_unused_files(&mut self, ids: &BTreeSet<String>) -> app::Result<()> {
        let now = env::time_now();
        for id in ids {
            let _ = self.releasing.insert(id, &now)?;
        }
        self.sweep()
    }

    /// Looks at up to `SWEEP_BATCH` candidates: one in use again stops being one,
    /// one unused for `RELEASE_GRACE_MS` is dropped from `files`.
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
        for entry in self.elements.iter() {
            let (_, el) = entry?;
            if let Some(file) = file_of(&el) {
                if pending.remove(file).is_some() {
                    let _ = self.releasing.remove(&file.to_owned())?;
                }
            }
        }
        for entry in self.shares.iter() {
            let (_, share) = entry?;
            if pending.remove(&share.file).is_some() {
                let _ = self.releasing.remove(&share.file)?;
            }
        }
        for (id, aged) in pending {
            if aged {
                let _ = self.files.remove(&id)?;
                let _ = self.releasing.remove(&id)?;
            }
        }
        Ok(())
    }

    /// Applies one patch. Returns the id when the element exists.
    fn patch_element(
        &mut self,
        patch: ElementPatch,
        updated_at: u64,
    ) -> app::Result<Option<String>> {
        let Some(mut el) = self.elements.get(&patch.id)? else {
            return Ok(None);
        };
        if let Some(v) = patch.x {
            el.x = v;
        }
        if let Some(v) = patch.y {
            el.y = v;
        }
        if let Some(v) = patch.width {
            el.width = v;
        }
        if let Some(v) = patch.height {
            el.height = v;
        }
        if let Some(v) = patch.rotation {
            el.rotation = v;
        }
        if let Some(v) = patch.fill {
            el.fill = v;
        }
        if let Some(v) = patch.stroke {
            el.stroke = v;
        }
        if let Some(v) = patch.stroke_width {
            el.stroke_width = v;
        }
        if let Some(v) = patch.opacity {
            el.opacity = v;
        }
        // None leaves it; 0 means square corners.
        if let Some(v) = patch.corner_radius {
            el.corner_radius = Some(v);
        }
        el.updated_at = updated_at;
        let _ = self.elements.insert(&patch.id, &el)?;
        Ok(Some(patch.id))
    }

    fn set_label(&mut self, id: &str, label: Option<String>, updated_at: u64) -> app::Result<bool> {
        let id = id.to_owned();
        let Some(mut el) = self.elements.get(&id)? else {
            return Ok(false);
        };
        el.label = label;
        el.updated_at = updated_at;
        let _ = self.elements.insert(&id, &el)?;
        Ok(true)
    }

    /// Moves `id` to `layer`, in the element and in `layers`; `stamp` sets `updatedAt`.
    fn move_layer(&mut self, id: &str, layer: u32, stamp: Option<u64>) -> app::Result<()> {
        let id = id.to_owned();
        let Some(mut el) = self.elements.get(&id)? else {
            return Ok(());
        };
        let _ = self.layers.remove(&(el.layer_index, id.clone()))?;
        el.layer_index = layer;
        if let Some(t) = stamp {
            el.updated_at = t;
        }
        let _ = self.layers.insert(&(layer, id.clone()))?;
        let _ = self.elements.insert(&id, &el)?;
        Ok(())
    }

    /// The whole paint order, bottom first, as `(id, layerIndex)`: keys only, read
    /// a page at a time.
    fn layer_order(&self) -> app::Result<Vec<(String, u32)>> {
        let mut out = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let mut opts = FindOpts::default().limit(BATCH);
            if let Some(c) = cursor.take() {
                opts = opts.cursor(c);
            }
            let page = self.layers.page(opts)?;
            out.extend(page.items.into_iter().map(|(layer, id)| (id, layer)));
            match page.next {
                Some(next) => cursor = Some(next),
                None => return Ok(out),
            }
        }
    }

    fn element_page(&self, cursor: Option<String>, limit: u32) -> app::Result<ElementPage> {
        let mut opts = FindOpts::default().limit(limit);
        if let Some(c) = cursor {
            opts = opts.cursor(c);
        }
        let page = self.layers.page(opts)?;
        let mut items = Vec::with_capacity(page.items.len());
        for (_, id) in page.items {
            if let Some(el) = self.elements.get(&id)? {
                items.push(el);
            }
        }
        Ok(ElementPage {
            items,
            next_cursor: page.next,
        })
    }

    /// The keys of a comment's replies: one batch (1,000).
    fn thread_keys(&self, comment_id: &str) -> app::Result<Vec<(String, u64, String)>> {
        Ok(self
            .replies
            .prefix(
                &[KeyPart::Str(comment_id.to_owned())],
                FindOpts::default().limit(BATCH),
            )?
            .items
            .into_iter()
            .map(|(k, _)| k)
            .collect())
    }

    /// The feed `who`'s alerts go to, while they may still see this board: not for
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

    /// Renews `who`'s link to their feed: they just used the board, so they still reach it.
    fn keep_feed(&mut self, who: &String) -> app::Result<()> {
        let now = env::time_now();
        if let Some(link) = self.feeds.get(who)?.and_then(|l| l.renewed(now)) {
            let _ = self.feeds.insert(who, &link)?;
        }
        Ok(())
    }

    /// Tells the board's owner about a comment on it.
    fn alert_comment(&mut self, comment: &Comment) -> app::Result<()> {
        self.keep_feed(&comment.author)?;
        let Some(owner) = self.owner.get()? else {
            return Ok(());
        };
        let Some(link) = self.feed_of(&owner, &comment.author)? else {
            return Ok(());
        };
        self.send(
            &owner,
            &link,
            &comment.id,
            "CommentAdded",
            // The same comment written again is no news.
            format!("comment:{}", comment.id),
            format!("Commented on {}", link.name),
            &comment.author,
            &comment.content,
        )
    }

    /// Tells whoever wrote the comment, and whoever replied to it, about a reply.
    fn alert_reply(&mut self, comment: &Comment, reply: &CommentReply) -> app::Result<()> {
        self.keep_feed(&reply.author)?;
        if self.feeds.len()? == 0 {
            return Ok(());
        }
        // The first thousand replies name the people in all but the longest thread.
        let thread = [KeyPart::Str(comment.id.clone())];
        let replies = self
            .replies
            .prefix(&thread, FindOpts::default().limit(BATCH))?
            .items;
        let mut others: BTreeSet<String> = replies.into_iter().map(|(_, r)| r.author).collect();
        let _ = others.remove(&comment.author);
        let mut sent = 0;
        for who in std::iter::once(&comment.author).chain(&others) {
            let Some(link) = self.feed_of(who, &reply.author)? else {
                continue;
            };
            if sent == feed_link::MAX_ALERTS {
                break;
            }
            sent += 1;
            let title = if *who == comment.author {
                "Replied to your comment"
            } else {
                "Replied to a comment you replied to"
            };
            self.send(
                who,
                &link,
                &comment.id,
                "CommentUpdated",
                format!("reply:{}", reply.id),
                title.to_owned(),
                &reply.author,
                &reply.content,
            )?;
        }
        Ok(())
    }

    /// Sends `who`'s feed what `from` wrote on comment `comment_id`, to answer with a
    /// reply while `who` may write on the board.
    #[allow(clippy::too_many_arguments)]
    fn send(
        &self,
        who: &str,
        link: &feed_link::Link,
        comment_id: &str,
        event: &'static str,
        key: String,
        title: String,
        from: &str,
        text: &str,
    ) -> app::Result<()> {
        let note = feed_link::Note {
            key,
            event,
            kind: feed_link::Kind::Message,
            title,
            body: text.to_owned(),
            // Names live in the organization: the feed reads it from `from_id`.
            from: String::new(),
            place: link.name.clone(),
            needs_you: true,
            fields: serde_json::json!({
                "from_id": from, "text": text, "where": link.name, "is_dm": false,
                "comment_id": comment_id,
            }),
            reply: self.is_editor(who)?.then(|| feed_link::Reply {
                prompt: "Reply to the comment".to_owned(),
                method: "add_reply",
                args: serde_json::json!({ "comment_id": comment_id, "content": "=answer" }),
            }),
        };
        env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))
    }

    /// Whether `embed` can be one more document this board is shown in.
    fn may_embed(&self, embed: &String) -> app::Result<bool> {
        Ok(!embed.is_empty()
            && embed.len() <= MAX_ID_LEN
            && self.embeds.len()? < MAX_EMBEDS
            && !self.embeds.contains(embed)?)
    }

    fn keep_embed(&mut self, embed: &String, row: &EmbedRow) -> app::Result<()> {
        let _ = self.embeds.insert(embed, row)?;
        env::emit(Event::EmbedsChanged {}, Audience::All)
    }

    /// Sends `picture` to a document that shows this board.
    fn show_in(&self, docs: &str, embed: &str, picture: &str) -> app::Result<()> {
        env::xcall(
            docs,
            "receiveEmbed",
            &serde_json::json!({
                "id": embed, "kind": "design", "name": self.name.get()?.unwrap_or_default(),
                "item": "", "rows": [], "picture": picture,
            }),
        )
    }

    fn require_owner(&self) -> app::Result<String> {
        let me = caller()?;
        if self.owner.get()?.as_deref() != Some(me.as_str()) {
            return Err(forbidden("only the board's owner can do this"));
        }
        Ok(me)
    }

    fn require_admin(&self) -> app::Result<String> {
        let me = caller()?;
        if !self.admins.contains(&me)? {
            return Err(forbidden("admin access is required for this operation"));
        }
        Ok(me)
    }

    /// The caller, when they may change the canvas; else `Forbidden`.
    fn require_editor(&self) -> app::Result<String> {
        let me = caller()?;
        if !self.is_editor(&me)? {
            return Err(forbidden(
                "view-only: editor or admin access is required to modify this board",
            ));
        }
        Ok(me)
    }

    /// A board admin, an explicit editor, or an owner or admin of the app's org.
    fn is_editor(&self, who: &str) -> app::Result<bool> {
        let who = who.to_owned();
        Ok(self.admins.contains(&who)?
            || self.editors.contains(&who)?
            || matches!(env::org_role(&who), Some(OrgRole::Admin | OrgRole::Owner)))
    }

    fn role_label(&self, who: &str) -> app::Result<String> {
        let label = if self.admins.contains(&who.to_owned())? {
            ROLE_ADMIN
        } else if self.is_editor(who)? {
            ROLE_EDITOR
        } else {
            ROLE_VIEWER
        };
        Ok(label.to_owned())
    }
}

#[app::error]
pub enum Error {
    /// The caller's role does not allow this.
    Forbidden { message: String },
    /// An argument the method refuses.
    Invalid { message: String },
}

/// What changed on the board, so an open client knows what to re-read.
#[app::event]
pub enum Event {
    /// `addElement` stored an element.
    ElementAdded { id: String },
    /// One element changed (`updateElement`, `updateElementLabel`, `updateTextStyle`, `updateShadow`).
    ElementUpdated { id: String },
    /// `deleteElement` ran; the id it was given.
    ElementDeleted { id: String },
    /// The layer order changed, or `clearElements` emptied the canvas: re-read it.
    LayerReordered {},
    /// A member joined.
    MemberJoined { member: String },
    /// A member renamed themselves.
    MemberUsernameUpdated { member: String },
    /// The board's name or description changed.
    BoardUpdated {},
    /// A comment was added or replaced.
    CommentAdded { id: String },
    /// A comment's replies changed; `id` is the comment's.
    CommentUpdated { id: String },
    /// `deleteComment` ran; the id it was given.
    CommentDeleted { id: String },
    /// A pointer moved; `identity` is its account.
    CursorMoved { identity: String },
    /// A member's editor role was granted or revoked.
    RoleUpdated { member: String },
    /// The board changed owner.
    OwnerTransferred { member: String },
    /// `addElements` stored elements: every id, in call order.
    ElementsAdded { ids: Vec<String> },
    /// `updateElements` or `updateElementLabels` changed elements: the ids that existed.
    ElementsUpdated { ids: Vec<String> },
    /// `deleteElements` ran: every id the call named.
    ElementsDeleted { ids: Vec<String> },
    /// The documents that show this board, or the links that can, changed:
    /// re-read `listEmbeds` and `listEmbedLinks`.
    EmbedsChanged {},
}

// ── helpers ──────────────────────────────────────────────────────────────────

/// The file an image or SVG element names, if any.
fn file_of(el: &Element) -> Option<&str> {
    match &el.data {
        ElementData::Image { blob_id, .. } | ElementData::Svg { blob_id, .. }
            if !blob_id.is_empty() =>
        {
            Some(blob_id)
        }
        _ => None,
    }
}

/// The calling account; anything else (anonymous, the system, another app) is
/// `LoginRequired`.
fn caller() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) | Caller::ApiKey { account, .. } => Ok(account),
        Caller::Public | Caller::System | Caller::App(_) | Caller::Visitor { .. } => {
            Err(AppError::login_required())
        }
    }
}

/// The account itself, not a key acting for it: a key must not say where its
/// owner's alerts go.
fn person() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) => Ok(account),
        _ => Err(AppError::login_required()),
    }
}

/// `account` is someone a grant can name: the app's owner or an account of its org.
fn require_account(account: &str) -> app::Result<()> {
    if account == env::app_owner() || env::org_role(account).is_some() {
        return Ok(());
    }
    Err(invalid(format!(
        "not an account of this board's organization: {account}"
    )))
}

fn require_batch(len: usize) -> app::Result<()> {
    if len > MAX_BATCH {
        return Err(invalid(format!(
            "a batch holds at most {MAX_BATCH} elements, got {len}"
        )));
    }
    Ok(())
}

fn count(n: u64) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// The part of a ticket its link is listed by.
fn link_id(ticket: &str) -> String {
    ticket.chars().take(LINK_ID_LEN).collect()
}

fn check_embed_picture(picture: &str) -> app::Result<()> {
    if picture.is_empty() || picture.len() > MAX_EMBED_PICTURE_LEN {
        return Err(invalid("a picture is a base64 PNG of at most 256 KiB"));
    }
    Ok(())
}

/// Tells a document that this board is no longer shown there.
fn stop_showing(docs: &str, embed: &str) -> app::Result<()> {
    env::xcall(docs, "embedStopped", &serde_json::json!({ "id": embed }))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn share_error(e: share_token::ShareError) -> AppError {
    match e {
        share_token::ShareError::Expired => forbidden("This link has expired"),
        share_token::ShareError::Host(message) => invalid(message),
        _ => invalid("This link is not valid"),
    }
}

fn forbidden(message: impl Into<String>) -> AppError {
    Error::Forbidden {
        message: message.into(),
    }
    .into()
}

fn invalid(message: impl Into<String>) -> AppError {
    Error::Invalid {
        message: message.into(),
    }
    .into()
}

/// The writes that move `id` to position `to` in `order` (the board's elements sorted by
/// layer index, bottom first), as `(id, new layer index)`. `None` when `id` is not on the board
/// or is already there.
///
/// Writes as few elements as the move allows:
/// - if there is a free index between the new neighbours, only the moved element changes;
/// - otherwise the indices already used by the slots it passes are handed round among those
///   elements, so a one-step move is a swap of two;
/// - indices that collide (equal values, which imports and old data can hold) are bumped
///   upward just far enough to be strictly increasing again.
fn layer_move_writes(order: &[(String, u32)], id: &str, to: usize) -> Option<Vec<(String, u32)>> {
    let from = order.iter().position(|(k, _)| k == id)?;
    let to = to.min(order.len().saturating_sub(1));
    if from == to {
        return None;
    }
    // Slot → index into `order` of the element that ends up there.
    let mut slots: Vec<usize> = (0..order.len()).collect();
    let moved = slots.remove(from);
    slots.insert(to, moved);
    let value = |slot: usize| order[slots[slot]].1;

    // A gap between the new neighbours takes the element with a single write.
    let below = to.checked_sub(1).map(value);
    let above = (to + 1 < slots.len()).then(|| value(to + 1));
    let gap = match (below, above) {
        (None, Some(a)) => a.checked_sub(1),
        (Some(b), None) => b.checked_add(1),
        (Some(b), Some(a)) if a > b.saturating_add(1) => Some(b + (a - b) / 2),
        _ => None,
    };
    if let Some(layer) = gap {
        return Some(vec![(id.to_owned(), layer)]);
    }

    // No room: every slot keeps its index value, now held by the reordered element, so only
    // the slots from..=to change hands. Then make the sequence strictly increasing again,
    // stopping at the first slot past them that is already fine.
    let (lo, hi) = (from.min(to), from.max(to));
    let mut values: Vec<u32> = order.iter().map(|(_, v)| *v).collect();
    let mut i = lo.max(1);
    while i < values.len() {
        if values[i] <= values[i - 1] {
            values[i] = values[i - 1].saturating_add(1);
        } else if i > hi {
            break;
        }
        i += 1;
    }
    let writes = slots
        .iter()
        .zip(values)
        .filter(|(&o, v)| order[o].1 != *v || order[o].0 == id)
        .map(|(&o, v)| (order[o].0.clone(), v))
        .collect();
    Some(writes)
}

#[cfg(test)]
mod tests {
    use super::layer_move_writes;

    fn board(vals: &[u32]) -> Vec<(String, u32)> {
        vals.iter()
            .enumerate()
            .map(|(i, v)| (format!("e{i}"), *v))
            .collect()
    }

    #[test]
    fn layer_moves_write_only_what_they_must() {
        // Dense: one step is a swap of two.
        let w = layer_move_writes(&board(&[0, 1, 2, 3]), "e1", 2).unwrap();
        assert_eq!(w, vec![("e2".to_owned(), 1), ("e1".to_owned(), 2)]);
        // A gap under the target takes the element alone.
        let w = layer_move_writes(&board(&[0, 10, 20]), "e2", 1).unwrap();
        assert_eq!(w, vec![("e2".to_owned(), 5)]);
        // Send to back with room below the lowest: one write.
        let w = layer_move_writes(&board(&[3, 4, 5]), "e2", 0).unwrap();
        assert_eq!(w, vec![("e2".to_owned(), 2)]);
        // A big dense board: one step never touches the rest.
        let big: Vec<u32> = (0..500).collect();
        assert_eq!(
            layer_move_writes(&board(&big), "e250", 251).unwrap().len(),
            2
        );
        // Duplicates get pulled apart just enough.
        let w = layer_move_writes(&board(&[0, 0, 0]), "e0", 2).unwrap();
        let mut vals: Vec<u32> = w.iter().map(|(_, v)| *v).collect();
        vals.sort_unstable();
        vals.dedup();
        assert_eq!(vals.len(), w.len());
    }

    #[test]
    fn unknown_ids_and_no_moves_write_nothing() {
        assert!(layer_move_writes(&board(&[0, 1]), "nope", 0).is_none());
        assert!(layer_move_writes(&board(&[0, 1, 2]), "e0", 0).is_none());
        // Past the end clamps to the last slot, one above the top.
        let w = layer_move_writes(&board(&[0, 1]), "e0", 99).unwrap();
        assert_eq!(w, vec![("e0".to_owned(), 2)]);
    }
}
