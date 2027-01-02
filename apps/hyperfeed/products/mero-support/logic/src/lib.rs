//! support-desk: a customer support desk (live chat and tickets) as a Calimero app instance.
//!
//! Two kinds of people use one instance:
//!
//! * **Agents** are the members of the instance's organization (admins configure it). They see
//!   the inbox, reply, add internal notes, assign, tag, set status and priority, and read the
//!   reports.
//! * **Customers** are anonymous **visitors** of the company's website. The widget reaches the
//!   instance through one of its public links, so each browser calls the `#[app::public]`
//!   methods below as `Caller::Visitor { link, key }`, with a key of its own. A visitor sees
//!   only the conversations it started, and never an internal note. The node rate-limits each
//!   visitor, and every public method that writes carries its own `rate` too.
//!
//! A website may also vouch for who a visitor is: it signs the user's id, name and email and
//! an expiry with the desk's identity secret ([`identity_text`], HMAC-SHA256, hex), and
//! `identify` marks the visitor verified with exactly those details when the signature
//! matches. Until then a name or email is what the visitor typed, and agents see it as that.
//! A visitor key belongs to one user of the website; another user gets a key of their own.
//! The secret is set by an admin and never read back: it exists only in the app's state,
//! which only attested nodes hold.
//!
//! What visitors store is bounded ([`Allowance`]): per conversation, per day and in all, for
//! files and for text. An agent makes room by deleting conversations (`deleteConversation`).
//!
//! A conversation is a `chat` (started from the widget's messenger) or a `ticket` (the
//! widget's form, with a subject and an email). Its status is `open` (waiting for an agent),
//! `pending` (waiting for the customer), `solved` or `closed`; a customer's reply reopens it.
//!
//! Also here: **attachments**, files of the app (agents upload theirs as a call's byte body;
//! visitors send theirs as a byte body too where the cluster takes one from a visitor (core
//! 1.0.3), and otherwise small files inline and large ones in pieces, which the desk writes as
//! files; both download them as streamed views), a **search index** of the desk's own (core
//! keeps none: full-text search moved out of core), a
//! **knowledge base** (articles the widget's help tab searches, and that the desk suggests to
//! agents and to customers from what they wrote), **typing indicators** and **business hours**.

use std::collections::BTreeMap;

use base64::Engine as _;
use calimero_sdk::files::{self, StreamPart};
use calimero_sdk::prelude::*;
use calimero_sdk::BlobRef;
use hmac::{Hmac, Mac};
use sha2::Sha256;

const MAX_BODY: usize = 10_000;
const MAX_SUBJECT: usize = 200;
const MAX_OPEN_PER_VISITOR: usize = 20;
/// New conversations a desk takes in one minute, from all visitors together. A visitor makes up
/// its own key, so per-visitor limits alone cannot stop a flood; this one holds whatever the keys.
pub const MAX_STARTS_PER_MINUTE: u64 = 30;
const PAGE: u32 = 200;
pub const STATUSES: [&str; 4] = ["open", "pending", "solved", "closed"];
pub const PRIORITIES: [&str; 4] = ["low", "normal", "high", "urgent"];
/// Files a visitor attaches inline, all together per message. A call's arguments are at most
/// 512 KiB, and base64 adds a third.
pub const MAX_INLINE_BYTES: usize = 256 * 1024;
/// An agent's attachment: a file of the app, uploaded first as a call's byte body.
pub const MAX_AGENT_FILE: u64 = 16 * 1024 * 1024;
/// Words indexed per field of a document, so one long message stays well inside a run's writes.
pub const MAX_TERMS: usize = 400;
pub const MAX_FILES: usize = 5;
/// A visitor's large file: at most 10 MiB, sent in pieces of 256 KiB (one call each).
pub const MAX_VISITOR_FILE: u64 = 10 * 1024 * 1024;
pub const UPLOAD_PART: u64 = 256 * 1024;
/// Uploads not sent yet that a visitor may hold, the desk may hold, and how long one lasts.
pub const MAX_UPLOADS_PER_VISITOR: usize = 3;
pub const MAX_OPEN_UPLOADS: u64 = 500;
pub const UPLOAD_TTL_MS: u64 = 60 * 60 * 1000;
/// Uploads past their hour dropped when a new one starts, whoever began them.
const EXPIRED_PER_CALL: u32 = 20;

/// What visitors may store: files, bytes of files and bytes of messages' text.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Allowance {
    pub files: u64,
    pub file_bytes: u64,
    pub text_bytes: u64,
}

/// In one conversation.
pub const PER_CONVERSATION: Allowance = Allowance {
    files: 50,
    file_bytes: 100 << 20,
    text_bytes: 1 << 20,
};
/// On one desk in one day (UTC), all visitors together.
pub const PER_DAY: Allowance = Allowance {
    files: 1_000,
    file_bytes: 512 << 20,
    text_bytes: 32 << 20,
};
/// On one desk in all, until conversations are deleted.
pub const PER_DESK: Allowance = Allowance {
    files: 10_000,
    file_bytes: 5 << 30,
    text_bytes: 256 << 20,
};

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// The row of [`Stored`] that counts the whole desk; conversations start at 1.
const DESK: u64 = 0;

/// How far ahead an identity signature may expire.
pub const MAX_IDENTITY_MS: u64 = DAY_MS;
/// A verified customer's newest conversations whose search words follow a change of their name
/// or email.
const RENAMED_CONVERSATIONS: u32 = 25;
/// Words and messages one `deleteConversation` call removes, so it stays inside a run's 10,000
/// writes (a word is three).
const DELETE_WORDS: u64 = 1_500;
const DELETE_MESSAGES: u32 = 100;
/// How long "is typing" lasts without another `typing` call.
pub const TYPING_MS: u64 = 6_000;
/// Types a client may show inline as an image; anything else is a download.
pub const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// ---------------------------------------------------------------------------- stored rows

/// One conversation. Its tags are rows of [`Tag`], its messages rows of [`Message`].
#[derive(Record)]
#[table(
    key = "id",
    index(by_status = ["status", "updated_at"]),
    index(by_requester = ["requester", "updated_at"]),
    index(by_assignee = ["assignee", "updated_at"]),
    index(by_updated = ["updated_at"]),
    count(by_status_count = ["status"]),
)]
pub struct Conversation {
    pub id: u64,
    pub kind: String,
    pub subject: String,
    pub status: String,
    pub priority: String,
    pub assignee: Option<String>,
    /// The visitor key of the customer who started it (or the agent, for an agent-made ticket).
    pub requester: String,
    pub requester_name: String,
    pub requester_email: String,
    pub created_at: u64,
    pub updated_at: u64,
    /// When an agent first replied (not a note); 0 until then.
    pub first_response_at: u64,
    /// When it was last solved; 0 if never.
    pub solved_at: u64,
    pub messages: u64,
    /// The last message a customer can see: its author kind and its first 140 characters.
    pub last_from: String,
    pub preview: String,
    /// The customer's rating after it was solved: 0 none, 1 bad, 2 good.
    pub rating: u64,
    pub rating_comment: String,
    /// The highest message number the customer has seen.
    pub customer_read: u64,
}

/// One message of a conversation. Internal notes are agents-only.
#[derive(Record)]
#[table(key = ["conv", "seq"], index(by_conv = ["conv", "seq"]))]
pub struct Message {
    pub conv: u64,
    pub seq: u64,
    /// `customer`, `agent`, `note` (an agent's internal note) or `system`.
    pub kind: String,
    pub author: String,
    pub body: String,
    pub at: u64,
    /// How many attachments it has (rows of [`Attachment`]).
    pub files: u64,
}

/// A file attached to a message: a file of the app, whoever sent it.
#[derive(Record)]
#[table(key = ["conv", "seq", "n"], index(by_message = ["conv", "seq", "n"]))]
pub struct Attachment {
    pub conv: u64,
    pub seq: u64,
    pub n: u64,
    pub name: String,
    pub mime: String,
    pub size: u64,
    /// The file, or its first piece.
    pub file: BlobRef,
    /// A visitor's large file comes in pieces of `UPLOAD_PART`, each a file of its own; these
    /// are the rest, in order. A streamed answer joins them.
    pub more: Vec<BlobRef>,
}

/// A large file a visitor is sending. Where the node takes a byte body from a visitor (core
/// 1.0.3, `uploadBody`) it is one piece, the whole file; where it takes none, a call's arguments
/// are at most 512 KiB, so the widget sends it `UPLOAD_PART` at a time (`uploadPart`). Either
/// way it names the upload when it sends the message (`send`'s `uploads`).
#[derive(Record)]
#[table(key = "id", index(by_visitor = ["visitor", "at"]), index(by_at = ["at"]))]
pub struct Upload {
    pub id: String,
    pub visitor: String,
    pub conv: u64,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub parts: u64,
    pub received: u64,
    pub at: u64,
}

/// One piece of an [`Upload`], a file of the app.
#[derive(Record)]
#[table(key = ["upload", "k"], index(by_upload = ["upload", "k"]))]
pub struct UploadPart {
    pub upload: String,
    pub k: u64,
    pub file: BlobRef,
    pub sha256: Vec<u8>,
}

/// What visitors have stored in a conversation, their uploads not sent yet included; `conv` 0
/// is the whole desk.
#[derive(Record)]
#[table(key = "conv")]
pub struct Stored {
    pub conv: u64,
    pub files: u64,
    pub file_bytes: u64,
    pub text_bytes: u64,
}

/// A file an agent uploaded (a byte body) and has not attached yet. A reference in state is
/// what keeps a file, so an upload is held here until a reply takes it.
#[derive(Record)]
#[table(key = ["by", "file"])]
pub struct Staged {
    pub by: String,
    /// The file's id (64 hex).
    pub file: String,
    pub blob: BlobRef,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub at: u64,
}

/// One word of the desk's search index: a word of a field of a document (`kind` `c` a
/// conversation's subject and customer, `m` a message, `a` an article; `field` `t` a title,
/// `b` anything else). Core keeps no full-text index any more, so the desk keeps its own:
/// prefix reads walk the words in key order.
#[derive(Record)]
#[table(
    key = ["term", "kind", "doc", "field"],
    index(by_term = ["term", "kind"]),
    index(by_doc = ["kind", "doc"]),
)]
pub struct Term {
    pub term: String,
    pub kind: String,
    /// The document: a conversation or article id, or `conv:seq` for a message.
    pub doc: String,
    pub field: String,
    /// The conversation the document belongs to (0 for an article).
    pub conv: u64,
}

/// Someone typing in a conversation, until a moment. `who` is the agent's account, or
/// `customer`.
#[derive(Record)]
#[table(key = ["conv", "who"], index(by_conv = ["conv", "who"]))]
pub struct Typing {
    pub conv: u64,
    pub who: String,
    pub name: String,
    pub until: u64,
}

/// A knowledge-base article. Drafts (`published: false`) are for agents only.
#[derive(Record)]
#[table(
    key = "id",
    index(by_category = ["category", "title"]),
    index(by_updated = ["updated_at"]),
)]
pub struct Article {
    pub id: u64,
    pub title: String,
    pub body: String,
    pub category: String,
    pub published: bool,
    pub author: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub helpful: u64,
    pub unhelpful: u64,
}

#[derive(Record)]
#[table(key = ["conv", "tag"], index(by_tag = ["tag", "conv"]), index(by_conv = ["conv", "tag"]))]
pub struct Tag {
    pub conv: u64,
    pub tag: String,
}

/// A customer as the desk knows them, by visitor key.
#[derive(Record)]
#[table(key = "key")]
pub struct Customer {
    pub key: String,
    pub name: String,
    pub email: String,
    pub user_id: Option<String>,
    pub verified: bool,
    pub first_seen: u64,
    pub last_seen: u64,
}

#[derive(Clone, serde::Serialize, serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct WidgetConfig {
    pub title: String,
    pub greeting: String,
    pub color: String,
    pub offline_message: String,
    /// Ask for an email before a chat starts.
    pub require_email: bool,
}

impl Default for WidgetConfig {
    fn default() -> Self {
        Self {
            title: "Support".into(),
            greeting: "Hi! How can we help?".into(),
            color: "#2f6fdb".into(),
            offline_message: "We're away right now. Leave a message and we'll get back to you."
                .into(),
            require_email: false,
        }
    }
}

/// First-response targets, in minutes, per priority.
#[derive(Clone, serde::Serialize, serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Sla {
    pub low: u32,
    pub normal: u32,
    pub high: u32,
    pub urgent: u32,
}

impl Default for Sla {
    fn default() -> Self {
        Self {
            low: 24 * 60,
            normal: 8 * 60,
            high: 60,
            urgent: 15,
        }
    }
}

/// When the desk is staffed: windows per weekday in the desk's local time.
#[derive(Clone, serde::Serialize, serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Hours {
    /// Off: the desk is open whenever an agent is available.
    pub enabled: bool,
    /// The desk's offset from UTC, in minutes (e.g. 60 for CET, -300 for EST).
    pub utc_offset_minutes: i32,
    pub windows: Vec<Window>,
}

/// One opening window: `day` 0 is Monday; `open` and `close` are minutes after local midnight.
#[derive(Clone, serde::Serialize, serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub day: u8,
    pub open: u16,
    pub close: u16,
}

impl Default for Hours {
    fn default() -> Self {
        Self {
            enabled: false,
            utc_offset_minutes: 0,
            windows: (0..5)
                .map(|day| Window {
                    day,
                    open: 9 * 60,
                    close: 17 * 60,
                })
                .collect(),
        }
    }
}

impl Hours {
    fn local_minutes(&self, now: u64) -> i64 {
        (now / 60_000) as i64 + i64::from(self.utc_offset_minutes)
    }

    /// Whether the desk is within its hours at `now` (always, when hours are off).
    pub fn open_at(&self, now: u64) -> bool {
        if !self.enabled {
            return true;
        }
        let m = self.local_minutes(now);
        // 1970-01-01 was a Thursday: day 3 counting from Monday.
        let weekday = ((m.div_euclid(1440) + 3) % 7) as u8;
        let minute = m.rem_euclid(1440) as u16;
        self.windows
            .iter()
            .any(|w| w.day == weekday && w.open <= minute && minute < w.close)
    }

    /// When the desk next opens after `now` (UTC milliseconds); 0 when open now, hours are
    /// off, or there are no windows.
    pub fn next_open(&self, now: u64) -> u64 {
        if self.open_at(now) {
            return 0;
        }
        let m = self.local_minutes(now);
        let today = m.div_euclid(1440);
        let mut best: Option<i64> = None;
        for d in 0..8 {
            let day = today + d;
            let weekday = ((day + 3) % 7) as u8;
            for w in self.windows.iter().filter(|w| w.day == weekday) {
                let start = day * 1440 + i64::from(w.open);
                if start > m && best.is_none_or(|b| start < b) {
                    best = Some(start);
                }
            }
        }
        best.map_or(0, |b| {
            ((b - i64::from(self.utc_offset_minutes)) * 60_000) as u64
        })
    }
}

impl Sla {
    fn minutes(&self, priority: &str) -> u64 {
        u64::from(match priority {
            "low" => self.low,
            "high" => self.high,
            "urgent" => self.urgent,
            _ => self.normal,
        })
    }
}

#[app::state(version = 1)]
pub struct SupportDesk {
    conversations: Table<Conversation>,
    messages: Table<Message>,
    tags: Table<Tag>,
    customers: Table<Customer>,
    next_id: Cell<u64>,
    widget: Cell<WidgetConfig>,
    sla: Cell<Sla>,
    /// The identity-verification secret: written by admins, never read back by anyone.
    identity_secret: Cell<String>,
    /// Saved replies, by name.
    macros: UnorderedMap<String, String>,
    /// Agents taking new chats, and the round-robin position among them.
    available: Set<String>,
    round_robin: Cell<u64>,
    /// The current minute and how many conversations started in it.
    starts: Cell<(u64, u64)>,
    attachments: Table<Attachment>,
    typing: Table<Typing>,
    articles: Table<Article>,
    next_article: Cell<u64>,
    hours: Cell<Hours>,
    /// Agents' display names, by account: what customers and other agents see.
    names: UnorderedMap<String, String>,
    staged: Table<Staged>,
    terms: Table<Term>,
    uploads: Table<Upload>,
    upload_parts: Table<UploadPart>,
    stored: Table<Stored>,
    /// The current day (UTC, days since the epoch) and the files, file bytes and text bytes
    /// visitors sent in it.
    today: Cell<(u64, u64, u64, u64)>,
}

// ---------------------------------------------------------------------------- what clients see

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ConversationView {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub id: u64,
    pub kind: String,
    pub subject: String,
    pub status: String,
    pub priority: String,
    pub assignee: Option<String>,
    pub requester: String,
    pub requester_name: String,
    pub requester_email: String,
    pub verified: bool,
    pub tags: Vec<String>,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub first_response_at: u64,
    /// When the first response is due (0 once answered); `breached` once past it.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub due_at: u64,
    pub breached: bool,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub messages: u64,
    pub last_from: String,
    pub preview: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub rating: u64,
    pub rating_comment: String,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub seq: u64,
    pub kind: String,
    pub author: String,
    pub body: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub at: u64,
    pub attachments: Vec<AttachmentView>,
}

/// An attachment as a message lists it; its bytes come from `attachment` / `myAttachment`.
#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentView {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub n: u64,
    pub name: String,
    pub mime: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub size: u64,
    /// Whether a client may show it inline as an image.
    pub image: bool,
}

/// A file a visitor attaches: its bytes in base64.
#[derive(serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct InlineFile {
    pub name: String,
    pub mime: String,
    pub data: String,
}

/// What `beginUpload` answers: the upload's id, and how to cut the file.
#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct UploadStarted {
    pub upload: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub part_bytes: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub parts: u64,
}

/// A file an agent attaches: one they uploaded with `uploadFile` (its id).
#[derive(serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct BlobFile {
    pub blob: String,
    pub name: String,
}

/// What `uploadFile` answers: the file's id, to name in `reply`.
#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Uploaded {
    pub blob: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub size: u64,
    pub mime: String,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub conversation: ConversationView,
    pub messages: Vec<MessageView>,
    /// Who is typing (not the caller): the customer's name, or agents' first names. A view
    /// runs at the time of the last entry, so a client hides those whose `until` its own clock
    /// has passed.
    pub typing: Vec<TypingView>,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct TypingView {
    pub name: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub until: u64,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ArticleView {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub id: u64,
    pub title: String,
    pub body: String,
    pub category: String,
    pub published: bool,
    pub author: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub helpful: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub unhelpful: u64,
}

/// An article in a list or a result: its title and the start of its body.
#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ArticleSummary {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub id: u64,
    pub title: String,
    pub category: String,
    pub excerpt: String,
    pub published: bool,
}

/// An article suggested for a conversation, with the words that matched it.
#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub article: ArticleView,
    pub matched: Vec<String>,
}

/// What a customer sees of one of their conversations.
#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct CustomerThread {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub id: u64,
    pub kind: String,
    pub subject: String,
    pub status: String,
    /// The first name of the agent handling it, if any.
    pub agent: Option<String>,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub rating: u64,
    pub messages: Vec<MessageView>,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub last_seq: u64,
    /// An agent typing, by first name, until a moment (hide it once the client's clock passes it).
    pub agent_typing: Option<TypingView>,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct CustomerSummary {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub id: u64,
    pub kind: String,
    pub subject: String,
    pub status: String,
    pub preview: String,
    pub last_from: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
    /// Messages from the desk the customer has not seen.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub unread: u64,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct WidgetInfo {
    pub config: WidgetConfig,
    /// Whether the desk takes chats now: an agent is available, within business hours.
    pub online: bool,
    /// Whether it is within business hours (always, when hours are off).
    pub in_hours: bool,
    /// When the desk opens next (UTC ms), when outside business hours; else 0.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub next_open: u64,
    /// Whether the help center has published articles.
    pub help_center: bool,
    /// The hours themselves, for a widget left open across a change of hours.
    pub hours: Hours,
    pub you: Option<CustomerView>,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct CustomerView {
    pub key: String,
    pub name: String,
    pub email: String,
    pub user_id: Option<String>,
    pub verified: bool,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub first_seen: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub last_seen: u64,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Inbox {
    pub conversations: Vec<ConversationView>,
    pub next: Option<String>,
    #[abi(plain)]
    pub counts: BTreeMap<String, u64>,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub conversation: ConversationView,
    pub snippet: String,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    #[abi(plain)]
    pub counts: BTreeMap<String, u64>,
    /// Conversations created per day (UTC, `YYYY-MM-DD`), the last `days` days.
    #[abi(plain)]
    pub created_per_day: BTreeMap<String, u64>,
    /// Median minutes to the first response and to solving, over the conversations seen.
    #[abi(plain)]
    pub median_first_response_minutes: Option<u64>,
    #[abi(plain)]
    pub median_resolution_minutes: Option<u64>,
    #[abi(plain)]
    pub rated: u64,
    #[abi(plain)]
    pub rated_good: u64,
    #[abi(plain)]
    pub sla_breaches: u64,
    #[abi(plain)]
    pub by_agent: BTreeMap<String, u64>,
}

#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DeskSettings {
    pub widget: WidgetConfig,
    pub sla: Sla,
    pub hours: Hours,
    pub identity_verification: bool,
    pub macros: BTreeMap<String, String>,
    pub available: Vec<String>,
    pub me: String,
    pub admin: bool,
    /// Agents' display names, by account (those who set one).
    pub names: BTreeMap<String, String>,
    pub storage: StorageView,
}

/// How much room visitors' files take on the desk, and how much there is.
#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct StorageView {
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub files: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub max_files: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub bytes: u64,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub max_bytes: u64,
}

/// What `deleteConversation` answers: whether it is gone. A long one takes several calls.
#[derive(serde::Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Deleted {
    pub done: bool,
}

// ---------------------------------------------------------------------------- errors, events

#[app::error]
pub enum Error {
    /// No conversation has this id, or it is not the caller's.
    NoSuchConversation { id: String },
    /// A field is empty or too long.
    Invalid { field: String, message: String },
    /// Only agents (members of the organization) do this.
    AgentsOnly,
    /// Only the customer who started the conversation does this.
    NotYours,
    /// A visitor has too many open conversations.
    TooManyOpen,
    /// The desk takes no more new conversations this minute; try again shortly.
    Busy,
    /// The identity signature does not match the user's details.
    BadIdentity,
    /// The identity signature has expired: the website signs a new one.
    IdentityExpired,
    /// This visitor key belongs to another user of the website: the widget starts afresh.
    OtherUser,
    /// The conversation or the desk holds all it may from visitors (`PER_CONVERSATION`,
    /// `PER_DAY`, `PER_DESK`).
    LimitReached { message: String },
    /// Rating needs a solved or closed conversation.
    NotSolved,
    /// Attachments over the limits.
    TooLarge { message: String },
    /// A file the reply names is not one the caller uploaded (upload it first).
    UnknownBlob { id: String },
    /// `uploadFile` needs the file as the call's byte body.
    NoBody,
    /// No such attachment.
    NoSuchFile,
    /// No article has this id (or it is a draft, for a customer).
    NoSuchArticle { id: String },
}

#[app::event]
pub enum Event {
    /// A customer started a conversation.
    Started { id: String, kind: String },
    /// A message was added (`customer`, `agent`, `note`).
    Message {
        id: String,
        kind: String,
        author: String,
    },
    /// Status, priority, assignee or tags changed.
    Updated { id: String, by: String },
    /// A customer rated a solved conversation.
    Rated { id: String, rating: String },
    /// A conversation was deleted.
    Deleted { id: String, by: String },
    /// Someone is typing (`who`: an agent's account, or `customer`).
    Typing { id: String, who: String },
    /// An article was saved or deleted.
    Article { id: String },
    /// For the customer of conversation `id` only, addressed to their visitor key: something
    /// they see changed (`what`: `message`, `status`, `typing` or `deleted`), so the widget
    /// reads it again instead of polling. Never names an agent's account.
    Customer { id: String, what: String },
}

// ---------------------------------------------------------------------------- helpers

fn clip(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn need(field: &str, value: &str, max: usize) -> app::Result<String> {
    let v = value.trim();
    if v.is_empty() {
        app::bail!(Error::Invalid {
            field: field.into(),
            message: "is empty".into()
        });
    }
    if v.chars().count() > max {
        app::bail!(Error::Invalid {
            field: field.into(),
            message: format!("is over {max} characters")
        });
    }
    Ok(v.to_owned())
}

fn one_of(field: &str, value: &str, allowed: &[&str]) -> app::Result<()> {
    if !allowed.contains(&value) {
        app::bail!(Error::Invalid {
            field: field.into(),
            message: format!("is one of {}", allowed.join(", "))
        });
    }
    Ok(())
}

/// The visitor key of the calling customer.
fn visitor() -> app::Result<String> {
    match env::caller() {
        Caller::Visitor { key, .. } => Ok(key),
        _ => Err(AppError::forbidden()),
    }
}

/// Whether a conversation's `requester` is a visitor's key (64 lowercase hex), and not an
/// agent-made ticket's `agent:<account>`.
fn is_visitor_key(requester: &str) -> bool {
    requester.len() == 64
        && requester
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Tells the customer of conversation `id` (the visitor key `requester`) that `what` changed,
/// on their own event stream (`Audience::Visitors`,
/// [Events addressed to visitors](https://calimero-network.github.io/core/protocol/reads/#events-addressed-to-visitors)).
///
/// Until the cluster version reaches 1.0.3 (`visitorEvents`) the host refuses the audience
/// with a soft `Emit` error; the run goes on without it, and the widget keeps polling.
fn tell_customer(requester: &str, id: u64, what: &str) -> app::Result<()> {
    if !is_visitor_key(requester) {
        return Ok(());
    }
    let event = Event::Customer {
        id: id.to_string(),
        what: what.into(),
    };
    match env::emit(event, Audience::Visitors(vec![requester.to_owned()])) {
        Err(e) if e.code == "Emit" => Ok(()),
        other => other,
    }
}

/// The calling agent: an account that is a member of the organization (or more).
fn agent() -> app::Result<String> {
    guards::require_member().map_err(|_| Error::AgentsOnly.into())
}

/// What a customer calls an agent who set no name: the first word of a readable account
/// (`bob`, `bob@acme.io`), never an opaque account id (a cluster's accounts are ids).
fn first_name(account: &str) -> String {
    let first = account.split(['@', '.', ' ']).next().unwrap_or(account);
    let opaque =
        first.len() > 20 || (first.len() > 12 && first.chars().any(|c| c.is_ascii_digit()));
    if opaque {
        "Support".to_owned()
    } else {
        first.to_owned()
    }
}

fn day(ms: u64) -> String {
    // Days since the epoch to a civil date (Howard Hinnant's algorithm).
    let z = (ms / 86_400_000) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{:04}-{:02}-{:02}", if m <= 2 { y + 1 } else { y }, m, d)
}

const STOPWORDS: &[&str] = &[
    "the", "and", "for", "are", "but", "not", "you", "your", "yours", "with", "this", "that",
    "have", "has", "had", "was", "were", "can", "could", "would", "should", "will", "just", "what",
    "when", "where", "which", "who", "why", "how", "does", "did", "doing", "from", "into", "about",
    "there", "their", "they", "them", "then", "than", "been", "being", "also", "any", "all",
    "some", "our", "out", "get", "got", "its", "it's", "i'm", "im", "dont", "don't", "cant",
    "can't", "hello", "thanks", "thank", "please", "help", "need", "want", "still", "know", "like",
    "one", "use", "using", "here", "hey", "very", "really", "too", "much", "my", "me", "is", "it",
    "to", "of", "in", "on", "an", "a", "be", "do", "so", "if", "or", "at", "by", "no",
];

/// The words of `text` worth searching for: lowercase, at least three letters, not common,
/// the longest first, at most eight.
pub fn keywords(text: &str) -> Vec<String> {
    let mut words: Vec<String> = text
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .map(|w| w.trim_matches('\'').to_lowercase())
        .filter(|w| w.chars().count() >= 3 && !STOPWORDS.contains(&w.as_str()))
        .collect();
    words.sort_by(|a, b| b.chars().count().cmp(&a.chars().count()).then(a.cmp(b)));
    words.dedup();
    words.truncate(8);
    words
}

/// The words the index keeps: lowercase letters and digits, two or more, each at most 40,
/// each once, in order.
pub fn words(text: &str) -> Vec<String> {
    let mut seen = std::collections::BTreeSet::new();
    text.split(|c: char| !c.is_alphanumeric())
        .map(|w| clip(&w.to_lowercase(), 40))
        .filter(|w| w.chars().count() >= 2 && seen.insert(w.clone()))
        .collect()
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// About 160 characters of `text` around the first query word, escaped, with words that start
/// with a query word in `<b>`.
fn snippet(text: &str, query: &[String]) -> String {
    let flat: Vec<char> = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .collect();
    let lower: String = flat.iter().collect::<String>().to_lowercase();
    let at = query
        .iter()
        .filter_map(|q| lower.find(q.as_str()))
        .min()
        .unwrap_or(0);
    let at = lower[..at].chars().count();
    let start = at.saturating_sub(60);
    let piece: String = flat.iter().skip(start).take(160).collect();
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    for (i, w) in piece.split(' ').enumerate() {
        if i > 0 {
            out.push(' ');
        }
        let lw = w.to_lowercase();
        let core = lw.trim_start_matches(|c: char| !c.is_alphanumeric());
        if query.iter().any(|q| core.starts_with(q.as_str())) {
            out.push_str(&format!("<b>{}</b>", escape(w)));
        } else {
            out.push_str(&escape(w));
        }
    }
    if start + 160 < flat.len() {
        out.push('…');
    }
    out
}

fn excerpt(body: &str) -> String {
    let flat = body.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 160 {
        format!("{}…", clip(&flat, 160))
    } else {
        flat
    }
}

fn article_view(a: Article) -> ArticleView {
    ArticleView {
        id: a.id,
        title: a.title,
        body: a.body,
        category: a.category,
        published: a.published,
        author: a.author,
        updated_at: a.updated_at,
        helpful: a.helpful,
        unhelpful: a.unhelpful,
    }
}

fn summary(a: &Article) -> ArticleSummary {
    ArticleSummary {
        id: a.id,
        title: a.title.clone(),
        category: a.category.clone(),
        excerpt: excerpt(&a.body),
        published: a.published,
    }
}

/// A file name without directories or control characters.
fn file_name(name: &str) -> app::Result<String> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().filter(|c| !c.is_control()).collect();
    need("name", &clean, 200)
}

fn mime_of(mime: &str) -> String {
    let m = mime.trim().to_lowercase();
    let ok = m.len() <= 100
        && m.contains('/')
        && m.chars()
            .all(|c| c.is_ascii_alphanumeric() || "/+-.".contains(c));
    if ok {
        m
    } else {
        "application/octet-stream".into()
    }
}

fn median(mut v: Vec<u64>) -> Option<u64> {
    if v.is_empty() {
        return None;
    }
    v.sort_unstable();
    Some(v[v.len() / 2])
}

#[app::logic]
impl SupportDesk {
    #[app::init]
    pub fn init() -> app::Result<Self> {
        let mut s = Self::load();
        s.widget.set(&WidgetConfig::default())?;
        s.sla.set(&Sla::default())?;
        s.hours.set(&Hours::default())?;
        let _ = s.macros.insert(
            &"Thanks".to_owned(),
            &"Thanks for reaching out! We're looking into it and will get back to you shortly."
                .to_owned(),
        )?;
        let _ = s.macros.insert(
            &"Solved".to_owned(),
            &"Glad we could help. I'll mark this as solved; just reply if anything else comes up."
                .to_owned(),
        )?;
        Ok(s)
    }

    // ======================================================================= customers (visitors)

    /// The widget's configuration, whether agents are online, and what the desk knows of the
    /// calling visitor.
    #[app::view]
    #[app::public]
    ///
    /// `at` is the client's clock (ms). A view runs at the time of the app's last log entry,
    /// which on a quiet desk can be hours old; business hours are judged at `at` when given.
    /// A visitor who lies about it only changes what their own widget shows.
    pub fn widget_info(&self, at: Option<u64>) -> app::Result<WidgetInfo> {
        let you = match env::caller() {
            Caller::Visitor { key, .. } => self.customers.get(&key)?.map(customer_view),
            _ => None,
        };
        let hours = self.hours()?;
        let now = at.unwrap_or_else(env::time_now);
        let in_hours = hours.open_at(now);
        let help_center = self
            .articles
            .find_iter("byUpdated", &[], FindOpts::default())
            .any(|a| a.is_ok_and(|a| a.published));
        Ok(WidgetInfo {
            config: self.widget()?,
            online: in_hours && !self.available.is_empty()?,
            in_hours,
            next_open: hours.next_open(now),
            help_center,
            hours,
            you,
        })
    }

    /// A customer starts a conversation: `chat` (the messenger) or `ticket` (the form; a
    /// subject and an email are required). `name` and `email` update what the desk knows of
    /// them. Answers the conversation's id.
    // A public method's rate is one budget for every caller without an account, on each node:
    // the whole website's visitors together, not one visitor.
    #[app::public(rate = "120/min")]
    pub fn start(
        &mut self,
        kind: String,
        subject: String,
        body: String,
        name: String,
        email: String,
        attachments: Vec<InlineFile>,
    ) -> app::Result<String> {
        let key = visitor()?;
        one_of("kind", &kind, &["chat", "ticket"])?;
        let body = need("body", &body, MAX_BODY)?;
        let files = inline_files(attachments)?;
        let widget = self.widget()?;
        let subject = if kind == "ticket" {
            need("subject", &subject, MAX_SUBJECT)?
        } else {
            clip(subject.trim(), MAX_SUBJECT)
        };
        let known = self
            .customers
            .get(&key)?
            .is_some_and(|c| !c.email.is_empty());
        if (kind == "ticket" || widget.require_email) && !known && !email.contains('@') {
            app::bail!(Error::Invalid {
                field: "email".into(),
                message: "needs an email address".into()
            });
        }
        let open = self
            .conversations
            .find(
                "byRequester",
                &[key.to_key_part()],
                FindOpts::default().limit(PAGE),
            )?
            .items
            .iter()
            .filter(|c| c.status == "open" || c.status == "pending")
            .count();
        if open >= MAX_OPEN_PER_VISITOR {
            app::bail!(Error::TooManyOpen);
        }
        let now = env::time_now();
        let minute = now / 60_000;
        let (at, n) = self.starts.get()?.unwrap_or((0, 0));
        let n = if at == minute { n } else { 0 };
        if n >= MAX_STARTS_PER_MINUTE {
            app::bail!(Error::Busy);
        }
        self.starts.set(&(minute, n + 1))?;
        let id = self.next_id.get()?.unwrap_or(0) + 1;
        self.next_id.set(&id)?;
        self.store_message(id, &body, &files, now)?;
        let customer = self.touch_customer(&key, &name, &email, now)?;
        let subject = if subject.is_empty() {
            clip(&body, 80)
        } else {
            subject
        };
        // A chat goes to the next available agent, round robin.
        let assignee = if kind == "chat" {
            self.next_available()?
        } else {
            None
        };
        self.index(
            "c",
            &id.to_string(),
            id,
            &[
                ("t", &subject),
                ("b", &format!("{} {}", customer.name, customer.email)),
            ],
        )?;
        self.conversations.insert(Conversation {
            id,
            kind: kind.clone(),
            subject,
            status: "open".into(),
            priority: "normal".into(),
            assignee,
            requester: key.clone(),
            requester_name: customer.name.clone(),
            requester_email: customer.email.clone(),
            created_at: now,
            updated_at: now,
            first_response_at: 0,
            solved_at: 0,
            messages: 0,
            last_from: String::new(),
            preview: String::new(),
            rating: 0,
            rating_comment: String::new(),
            customer_read: 0,
        })?;
        env::emit(
            Event::Started {
                id: id.to_string(),
                kind: kind.clone(),
            },
            Audience::Org,
        )?;
        // A chat opens with the widget's greeting, as the customer saw it before writing.
        if kind == "chat" && !widget.greeting.trim().is_empty() {
            self.add_message(id, "system", "", widget.greeting, now)?;
        }
        let author = if customer.name.is_empty() {
            "Visitor".to_owned()
        } else {
            customer.name
        };
        let seq = self.add_message(id, "customer", &author, body, now)?;
        self.attach(id, seq, files)?;
        Ok(id.to_string())
    }

    /// A customer writes in one of their conversations; a solved or pending one reopens.
    #[app::public(rate = "1200/min")]
    ///
    /// `uploads` names finished uploads (`beginUpload`, `uploadPart`): large files, sent in
    /// pieces. Together with `attachments` at most five files a message.
    pub fn send(
        &mut self,
        id: String,
        body: String,
        attachments: Vec<InlineFile>,
        uploads: Option<Vec<String>>,
    ) -> app::Result<String> {
        let key = visitor()?;
        let conv = self.own(&key, &id)?;
        let mut files = inline_files(attachments)?;
        let inline = files.len();
        files.extend(self.take_uploads(&key, conv.id, uploads.unwrap_or_default())?);
        if files.len() > MAX_FILES {
            app::bail!(Error::TooLarge {
                message: format!("at most {MAX_FILES} files a message")
            });
        }
        let body = if files.is_empty() {
            need("body", &body, MAX_BODY)?
        } else {
            clip(body.trim(), MAX_BODY)
        };
        let now = env::time_now();
        // The uploads were counted as their bytes came in.
        self.store_message(conv.id, &body, &files[..inline], now)?;
        let customer = self.touch_customer(&key, "", "", now)?;
        let author = if customer.name.is_empty() {
            "Visitor".to_owned()
        } else {
            customer.name
        };
        let seq = self.add_message(conv.id, "customer", &author, body, now)?;
        self.attach(conv.id, seq, files)?;
        let _ = self.typing.remove(&(conv.id, "customer".to_owned()))?;
        let _ = self.conversations.update(&conv.id, |c| {
            if c.status != "open" {
                c.status = "open".into();
            }
            c.customer_read = seq;
        })?;
        Ok(seq.to_string())
    }

    /// A customer's conversations, newest first, with what they have not read.
    #[app::view]
    #[app::public]
    pub fn my_conversations(&self) -> app::Result<Vec<CustomerSummary>> {
        let key = visitor()?;
        let page = self.conversations.find(
            "byRequester",
            &[key.to_key_part()],
            FindOpts::default().limit(PAGE).reverse(),
        )?;
        let mut out = Vec::new();
        for c in page.items {
            let unread = self.unread_for_customer(&c)?;
            out.push(CustomerSummary {
                id: c.id,
                kind: c.kind,
                subject: c.subject,
                status: c.status,
                preview: c.preview,
                last_from: c.last_from,
                updated_at: c.updated_at,
                unread,
            });
        }
        Ok(out)
    }

    /// One of the customer's conversations, messages after `after` (0: all), no notes.
    #[app::view]
    #[app::public]
    pub fn my_conversation(&self, id: String, after: u64) -> app::Result<CustomerThread> {
        let key = visitor()?;
        let c = self.own(&key, &id)?;
        let mut messages = Vec::new();
        for m in self
            .thread(c.id, after)?
            .into_iter()
            .filter(|m| m.kind != "note")
        {
            // Customers see an agent's first name, never their account.
            let author = if m.kind == "agent" {
                self.agent_name(&m.author)?
            } else {
                m.author.clone()
            };
            messages.push(self.message_view(m, author)?);
        }
        let now = env::time_now();
        let agent_typing = self
            .typing_in(c.id)?
            .into_iter()
            .find(|t| t.who != "customer" && t.until > now)
            .map(|t| TypingView {
                name: t.name,
                until: t.until,
            });
        Ok(CustomerThread {
            agent_typing,
            id: c.id,
            kind: c.kind,
            subject: c.subject,
            status: c.status,
            agent: c
                .assignee
                .as_deref()
                .map(|a| self.agent_name(a))
                .transpose()?,
            rating: c.rating,
            messages,
            last_seq: c.messages,
        })
    }

    /// The customer has seen their conversation up to message `seq`.
    #[app::public(rate = "2400/min")]
    pub fn mark_read(&mut self, id: String, seq: u64) -> app::Result<()> {
        let key = visitor()?;
        let c = self.own(&key, &id)?;
        let seq = seq.min(c.messages);
        if seq > c.customer_read {
            let _ = self
                .conversations
                .update(&c.id, |c| c.customer_read = seq)?;
        }
        Ok(())
    }

    /// A customer rates a solved conversation: `good` or `bad`, with an optional comment.
    #[app::public(rate = "300/min")]
    pub fn rate(&mut self, id: String, rating: String, comment: String) -> app::Result<()> {
        let key = visitor()?;
        let c = self.own(&key, &id)?;
        one_of("rating", &rating, &["good", "bad"])?;
        if c.status != "solved" && c.status != "closed" {
            app::bail!(Error::NotSolved);
        }
        let comment = clip(comment.trim(), 1000);
        let _ = self.conversations.update(&c.id, |c| {
            c.rating = if rating == "good" { 2 } else { 1 };
            c.rating_comment = comment;
        })?;
        env::emit(Event::Rated { id, rating }, Audience::Org)?;
        Ok(())
    }

    /// A website vouches for its signed-in user: `hash` is `HMAC-SHA256(identity secret,
    /// text)` in hex, computed on the website's server, where `text` is the other four
    /// arguments as given, one per line ([`identity_text`]). `expires` is in Unix seconds, at
    /// most a day ahead. On a match the visitor is verified with exactly these details, in
    /// every conversation they started; without a secret set, or on a mismatch, it is refused.
    /// A key that is another user's already is refused `OtherUser`.
    #[app::public(rate = "600/min")]
    pub fn identify(
        &mut self,
        user_id: String,
        name: String,
        email: String,
        expires: u64,
        hash: String,
    ) -> app::Result<CustomerView> {
        let key = visitor()?;
        for (field, value) in [("userId", &user_id), ("name", &name), ("email", &email)] {
            if value.chars().any(char::is_control) {
                app::bail!(Error::Invalid {
                    field: field.into(),
                    message: "has a line break or another control character".into()
                });
            }
        }
        let secret = self.identity_secret.get()?.unwrap_or_default();
        if secret.is_empty() || !verify_identity(&secret, &user_id, &name, &email, expires, &hash) {
            app::bail!(Error::BadIdentity);
        }
        let now = env::time_now();
        let until = expires.saturating_mul(1000);
        if until <= now {
            app::bail!(Error::IdentityExpired);
        }
        if until > now + MAX_IDENTITY_MS {
            app::bail!(Error::Invalid {
                field: "expires".into(),
                message: "is in seconds, at most 24 hours ahead".into()
            });
        }
        let user_id = need("userId", &user_id, 200)?;
        let email = need("email", &email, 200)?;
        if name.trim().chars().count() > 100 {
            app::bail!(Error::Invalid {
                field: "name".into(),
                message: "is over 100 characters".into()
            });
        }
        let mut c = self.touch_customer(&key, "", "", now)?;
        if c.user_id.as_ref().is_some_and(|u| *u != user_id) {
            app::bail!(Error::OtherUser);
        }
        c.user_id = Some(user_id);
        c.name = name.trim().to_owned();
        c.email = email;
        c.verified = true;
        self.rename_conversations(&c)?;
        let view = customer_view(clone_customer(&c));
        self.customers.upsert(c)?;
        Ok(view)
    }

    /// The customer tells the desk their name or email. Shown as theirs to say, not verified;
    /// it changes nothing once the website vouched for them.
    #[app::public(rate = "600/min")]
    pub fn set_contact(&mut self, name: String, email: String) -> app::Result<CustomerView> {
        let key = visitor()?;
        let now = env::time_now();
        Ok(customer_view(
            self.touch_customer(&key, &name, &email, now)?,
        ))
    }

    // ======================================================================= agents

    /// The inbox: conversations in a view (`open`, `pending`, `solved`, `closed`, `mine`,
    /// `unassigned` or `all`), most recently updated first, one page at a time.
    #[app::view]
    pub fn inbox(&self, filter: String, cursor: Option<String>) -> app::Result<Inbox> {
        let me = agent()?;
        let mut opts = FindOpts::default().limit(50).reverse();
        opts.cursor = cursor;
        let page = match filter.as_str() {
            "mine" => self
                .conversations
                .find("byAssignee", &[Some(me).to_key_part()], opts)?,
            "all" => self.conversations.find("byUpdated", &[], opts)?,
            "unassigned" => {
                let mut p = self
                    .conversations
                    .find("byStatus", &["open".to_key_part()], opts)?;
                p.items.retain(|c| c.assignee.is_none());
                p
            }
            status => {
                one_of("filter", status, &STATUSES)?;
                self.conversations
                    .find("byStatus", &[status.to_key_part()], opts)?
            }
        };
        let mut conversations = Vec::with_capacity(page.items.len());
        for c in page.items {
            conversations.push(self.view_of(c)?);
        }
        Ok(Inbox {
            conversations,
            next: page.next,
            counts: self.counts()?,
        })
    }

    /// One conversation with every message, notes included.
    #[app::view]
    pub fn conversation(&self, id: String) -> app::Result<Thread> {
        let me = agent()?;
        let c = self.get(&id)?;
        let mut messages = Vec::new();
        for m in self.thread(c.id, 0)? {
            let author = m.author.clone();
            messages.push(self.message_view(m, author)?);
        }
        let now = env::time_now();
        let typing = self
            .typing_in(c.id)?
            .into_iter()
            .filter(|t| t.until > now && t.who != me)
            .map(|t| TypingView {
                name: t.name,
                until: t.until,
            })
            .collect();
        Ok(Thread {
            conversation: self.view_of(c)?,
            messages,
            typing,
        })
    }

    /// Search over subjects, customers and messages (notes included): conversations holding
    /// every word, the last one as a prefix, newest first. The desk's own index (`Term`).
    #[app::view]
    pub fn search(&self, text: String) -> app::Result<Vec<SearchHit>> {
        let _ = agent()?;
        let ws: Vec<String> = words(&text).into_iter().take(6).collect();
        if ws.is_empty() {
            return Ok(Vec::new());
        }
        let mut found: Option<BTreeMap<u64, Option<String>>> = None;
        for (i, w) in ws.iter().enumerate() {
            let prefix = i + 1 == ws.len();
            let mut here: BTreeMap<u64, Option<String>> = BTreeMap::new();
            for kind in ["c", "m"] {
                for t in self.docs_with(w, prefix, kind)? {
                    let e = here.entry(t.conv).or_default();
                    if kind == "m" && e.is_none() {
                        *e = Some(t.doc);
                    }
                }
            }
            found = Some(match found {
                None => here,
                Some(prev) => prev
                    .into_iter()
                    .filter_map(|(conv, m)| {
                        here.get(&conv).map(|m2| (conv, m.or_else(|| m2.clone())))
                    })
                    .collect(),
            });
        }
        let mut hits = Vec::new();
        for (conv, message) in found.unwrap_or_default() {
            let Some(c) = self.conversations.get(&conv)? else {
                continue;
            };
            let c = self.view_of(c)?;
            let text = match message
                .as_deref()
                .and_then(|d| d.split_once(':'))
                .and_then(|(a, b)| Some((a.parse::<u64>().ok()?, b.parse::<u64>().ok()?)))
            {
                Some(key) => self.messages.get(&key)?.map(|m| m.body).unwrap_or_default(),
                None => format!("{} {} {}", c.subject, c.requester_name, c.requester_email),
            };
            hits.push((
                c.updated_at,
                SearchHit {
                    snippet: snippet(&text, &ws),
                    conversation: c,
                },
            ));
        }
        hits.sort_by_key(|h| std::cmp::Reverse(h.0));
        Ok(hits.into_iter().take(50).map(|(_, h)| h).collect())
    }

    /// A customer's profile and their other conversations.
    #[app::view]
    pub fn customer(
        &self,
        key: String,
    ) -> app::Result<Option<(CustomerView, Vec<ConversationView>)>> {
        let _ = agent()?;
        let Some(c) = self.customers.get(&key)? else {
            return Ok(None);
        };
        let mut convs = Vec::new();
        for conv in self
            .conversations
            .find(
                "byRequester",
                &[key.to_key_part()],
                FindOpts::default().limit(50).reverse(),
            )?
            .items
        {
            convs.push(self.view_of(conv)?);
        }
        Ok(Some((customer_view(c), convs)))
    }

    /// An agent replies (`note: true` for an internal note the customer never sees), and may
    /// set the status in the same step (`pending` by default for a reply, unchanged for a note).
    pub fn reply(
        &mut self,
        id: String,
        body: String,
        note: bool,
        status: Option<String>,
        attachments: Vec<BlobFile>,
    ) -> app::Result<String> {
        let me = agent()?;
        let c = self.get(&id)?;
        let files = self.staged_files(&me, attachments)?;
        let body = if files.is_empty() {
            need("body", &body, MAX_BODY)?
        } else {
            clip(body.trim(), MAX_BODY)
        };
        if let Some(s) = &status {
            one_of("status", s, &STATUSES)?;
        }
        let now = env::time_now();
        let seq = self.add_message(c.id, if note { "note" } else { "agent" }, &me, body, now)?;
        self.attach(c.id, seq, files)?;
        let _ = self.typing.remove(&(c.id, me.clone()))?;
        let new_status =
            status.or_else(|| (!note && c.status == "open").then(|| "pending".to_owned()));
        let _ = self.conversations.update(&c.id, |c| {
            if !note && c.first_response_at == 0 {
                c.first_response_at = now;
            }
            if c.assignee.is_none() && !note {
                c.assignee = Some(me.clone());
            }
            if let Some(s) = new_status {
                if s == "solved" && c.status != "solved" {
                    c.solved_at = now;
                }
                c.status = s;
            }
        })?;
        Ok(seq.to_string())
    }

    /// Agents: set status, priority or assignee (`""` unassigns); unchanged when `null`.
    pub fn update(
        &mut self,
        id: String,
        status: Option<String>,
        priority: Option<String>,
        assignee: Option<String>,
    ) -> app::Result<ConversationView> {
        let me = agent()?;
        let c = self.get(&id)?;
        if let Some(s) = &status {
            one_of("status", s, &STATUSES)?;
        }
        if let Some(p) = &priority {
            one_of("priority", p, &PRIORITIES)?;
        }
        let now = env::time_now();
        let _ = self.conversations.update(&c.id, |c| {
            if let Some(s) = status {
                if s == "solved" && c.status != "solved" {
                    c.solved_at = now;
                }
                c.status = s;
            }
            if let Some(p) = priority {
                c.priority = p;
            }
            if let Some(a) = assignee {
                c.assignee = (!a.is_empty()).then_some(a);
            }
            c.updated_at = now;
        })?;
        env::emit(
            Event::Updated {
                id: id.clone(),
                by: me,
            },
            Audience::Org,
        )?;
        tell_customer(&c.requester, c.id, "status")?;
        self.view_of(self.get(&id)?)
    }

    /// Agents: replace a conversation's tags.
    pub fn set_tags(&mut self, id: String, tags: Vec<String>) -> app::Result<Vec<String>> {
        let me = agent()?;
        let c = self.get(&id)?;
        let mut tags: Vec<String> = tags
            .iter()
            .map(|t| clip(&t.trim().to_lowercase(), 40))
            .filter(|t| !t.is_empty())
            .collect();
        tags.sort();
        tags.dedup();
        tags.truncate(20);
        for old in self.tags_of(c.id)? {
            let _ = self.tags.remove(&(c.id, old))?;
        }
        for t in &tags {
            self.tags.insert(Tag {
                conv: c.id,
                tag: t.clone(),
            })?;
        }
        env::emit(Event::Updated { id, by: me }, Audience::Org)?;
        Ok(tags)
    }

    /// Agents: delete a conversation for good: its messages, notes, files, tags and search
    /// words, and the customer's details when it was their only one. Everyone stops seeing it
    /// once `done`; until then (a long one is removed in steps) the client calls again.
    pub fn delete_conversation(&mut self, id: String) -> app::Result<Deleted> {
        let me = agent()?;
        let c = self.get(&id)?;
        for u in self.uploads_of(&c.requester)? {
            if u.conv == c.id {
                self.drop_upload(&u)?;
            }
        }
        let opts = FindOpts::default().limit(DELETE_MESSAGES);
        let messages = self
            .messages
            .find("byConv", &[c.id.to_key_part()], opts)?
            .items;
        let mut done = messages.len() < DELETE_MESSAGES as usize;
        let mut words = 0;
        for m in messages {
            if words >= DELETE_WORDS {
                done = false;
                break;
            }
            words += self.unindex("m", &format!("{}:{}", m.conv, m.seq))?;
            if m.files > 0 {
                let _ = self.attachments.remove_by(
                    "byMessage",
                    &[m.conv.to_key_part(), m.seq.to_key_part()],
                    u64::MAX,
                )?;
            }
            let _ = self.messages.remove(&(m.conv, m.seq))?;
        }
        if !done {
            return Ok(Deleted { done });
        }
        let _ = self.unindex("c", &c.id.to_string())?;
        let conv = [c.id.to_key_part()];
        let _ = self.tags.remove_by("byConv", &conv, u64::MAX)?;
        let _ = self.typing.remove_by("byConv", &conv, u64::MAX)?;
        if let Some(s) = self.stored.get(&c.id)? {
            self.give_back(c.id, s.files, s.file_bytes, s.text_bytes)?;
            let _ = self.stored.remove(&c.id)?;
        }
        let _ = self.conversations.remove(&c.id)?;
        let theirs = self.conversations.find(
            "byRequester",
            &[c.requester.to_key_part()],
            FindOpts::default().limit(1),
        )?;
        if theirs.items.is_empty() {
            let _ = self.customers.remove(&c.requester)?;
        }
        env::emit(Event::Deleted { id, by: me }, Audience::Org)?;
        tell_customer(&c.requester, c.id, "deleted")?;
        Ok(Deleted { done })
    }

    /// Agents: conversations with a tag, newest first.
    #[app::view]
    pub fn tagged(&self, tag: String) -> app::Result<Vec<ConversationView>> {
        let _ = agent()?;
        let mut out = Vec::new();
        for t in self
            .tags
            .find(
                "byTag",
                &[tag.to_key_part()],
                FindOpts::default().limit(PAGE).reverse(),
            )?
            .items
        {
            if let Some(c) = self.conversations.get(&t.conv)? {
                out.push(self.view_of(c)?);
            }
        }
        Ok(out)
    }

    /// Agents: start a ticket for a customer reached another way (phone, email).
    pub fn create_ticket(
        &mut self,
        subject: String,
        body: String,
        name: String,
        email: String,
    ) -> app::Result<String> {
        let me = agent()?;
        let subject = need("subject", &subject, MAX_SUBJECT)?;
        let body = need("body", &body, MAX_BODY)?;
        let now = env::time_now();
        let id = self.next_id.get()?.unwrap_or(0) + 1;
        self.next_id.set(&id)?;
        self.index(
            "c",
            &id.to_string(),
            id,
            &[
                ("t", &subject),
                ("b", &format!("{} {}", name.trim(), email.trim())),
            ],
        )?;
        self.conversations.insert(Conversation {
            id,
            kind: "ticket".into(),
            subject,
            status: "open".into(),
            priority: "normal".into(),
            assignee: Some(me.clone()),
            requester: format!("agent:{me}"),
            requester_name: clip(name.trim(), 100),
            requester_email: clip(email.trim(), 200),
            created_at: now,
            updated_at: now,
            first_response_at: 0,
            solved_at: 0,
            messages: 0,
            last_from: String::new(),
            preview: String::new(),
            rating: 0,
            rating_comment: String::new(),
            customer_read: 0,
        })?;
        let _ = self.add_message(id, "note", &me, body, now)?;
        env::emit(
            Event::Started {
                id: id.to_string(),
                kind: "ticket".into(),
            },
            Audience::Org,
        )?;
        Ok(id.to_string())
    }

    /// Agents: whether the caller takes new chats (round robin among those who do).
    pub fn set_available(&mut self, available: bool) -> app::Result<()> {
        let me = agent()?;
        let _ = if available {
            self.available.insert(&me)?
        } else {
            self.available.remove(&me)?
        };
        Ok(())
    }

    /// Agents: the name customers and other agents see for the caller (empty: none, so
    /// customers see the first word of a readable account, or "Support").
    pub fn set_my_name(&mut self, name: String) -> app::Result<()> {
        let me = agent()?;
        let name = clip(name.trim(), 60);
        let _ = if name.is_empty() {
            self.names.remove(&me)?
        } else {
            self.names.insert(&me, &name)?
        };
        Ok(())
    }

    /// Agents: save (or, with an empty text, delete) a saved reply.
    pub fn set_macro(&mut self, name: String, text: String) -> app::Result<()> {
        let _ = agent()?;
        let name = need("name", &name, 60)?;
        let _ = if text.trim().is_empty() {
            self.macros.remove(&name)?
        } else {
            self.macros.insert(&name, &clip(&text, MAX_BODY))?
        };
        Ok(())
    }

    /// Admins: the widget's look and words.
    pub fn set_widget(&mut self, config: WidgetConfig) -> app::Result<()> {
        let _ = guards::require_admin()?;
        need("title", &config.title, 60)?;
        if !config.color.starts_with('#') || config.color.len() != 7 {
            app::bail!(Error::Invalid {
                field: "color".into(),
                message: "is #rrggbb".into()
            });
        }
        self.widget.set(&WidgetConfig {
            greeting: clip(&config.greeting, 500),
            offline_message: clip(&config.offline_message, 500),
            ..config
        })?;
        Ok(())
    }

    /// Admins: first-response targets.
    pub fn set_sla(&mut self, sla: Sla) -> app::Result<()> {
        let _ = guards::require_admin()?;
        self.sla.set(&sla)?;
        Ok(())
    }

    /// Admins: the identity-verification secret (empty turns verification off). Write-only.
    pub fn set_identity_secret(&mut self, secret: String) -> app::Result<()> {
        let _ = guards::require_admin()?;
        if !secret.is_empty() && secret.len() < 16 {
            app::bail!(Error::Invalid {
                field: "secret".into(),
                message: "is at least 16 characters".into()
            });
        }
        self.identity_secret.set(&secret)?;
        Ok(())
    }

    /// Agents: the desk's settings (never the identity secret).
    #[app::view]
    pub fn settings(&self) -> app::Result<DeskSettings> {
        let me = agent()?;
        let macros = self.macros.iter().collect::<Result<BTreeMap<_, _>, _>>()?;
        let available = self.available.iter().collect::<Result<Vec<_>, _>>()?;
        let names = self.names.iter().collect::<Result<BTreeMap<_, _>, _>>()?;
        let stored = self.stored_in(DESK)?;
        Ok(DeskSettings {
            storage: StorageView {
                files: stored.files,
                max_files: PER_DESK.files,
                bytes: stored.file_bytes,
                max_bytes: PER_DESK.file_bytes,
            },
            names,
            widget: self.widget()?,
            sla: self.sla.get()?.unwrap_or_default(),
            hours: self.hours()?,
            identity_verification: !self.identity_secret.get()?.unwrap_or_default().is_empty(),
            macros,
            available,
            admin: guards::require_admin().is_ok(),
            me,
        })
    }

    /// Admins: business hours. Outside them the widget shows the offline message and when the
    /// desk opens again; customers can still write.
    pub fn set_hours(&mut self, hours: Hours) -> app::Result<()> {
        let _ = guards::require_admin()?;
        if !(-14 * 60..=14 * 60).contains(&hours.utc_offset_minutes) {
            app::bail!(Error::Invalid {
                field: "utcOffsetMinutes".into(),
                message: "is between -840 and 840".into()
            });
        }
        if hours.windows.len() > 28
            || hours
                .windows
                .iter()
                .any(|w| w.day > 6 || w.open >= w.close || w.close > 1440)
        {
            app::bail!(Error::Invalid {
                field: "windows".into(),
                message: "each has a day 0-6 and open < close <= 1440".into()
            });
        }
        self.hours.set(&hours)?;
        Ok(())
    }

    // ======================================================================= typing

    /// Someone is typing in a conversation: an agent, or the customer who started it. Lasts
    /// six seconds; clients call it again every few seconds while typing. Each call is a log
    /// entry, so clients throttle it.
    #[app::public(rate = "2400/min")]
    pub fn typing(&mut self, id: String) -> app::Result<()> {
        let now = env::time_now();
        let (conv, who, name) = match env::caller() {
            Caller::Visitor { key, .. } => {
                let c = self.own(&key, &id)?;
                let name = self
                    .customers
                    .get(&key)?
                    .map(|c| c.name)
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| "Visitor".into());
                (c.id, "customer".to_owned(), name)
            }
            _ => {
                let me = agent()?;
                let name = self.agent_name(&me)?;
                (self.get(&id)?.id, me, name)
            }
        };
        let fresh = self
            .typing
            .get(&(conv, who.clone()))?
            .is_some_and(|t| t.until > now + TYPING_MS / 2);
        self.typing.upsert(Typing {
            conv,
            who: who.clone(),
            name,
            until: now + TYPING_MS,
        })?;
        if !fresh {
            let agent = who != "customer";
            env::emit(
                Event::Typing {
                    id: id.clone(),
                    who,
                },
                Audience::Org,
            )?;
            if agent {
                tell_customer(&self.get(&id)?.requester, conv, "typing")?;
            }
        }
        Ok(())
    }

    // ======================================================================= attachments

    /// Agents: upload a file (the call's byte body, at most 16 MiB) to attach to a reply:
    /// answers its id, which `reply` names. The desk holds it until a reply takes it.
    #[app::accepts_body]
    /// `mime` is used when the upload carried no content type.
    pub fn upload_file(&mut self, name: String, mime: String) -> app::Result<Uploaded> {
        let me = agent()?;
        let file = files::body().ok_or(Error::NoBody)?;
        let info = files::info(&file).ok_or_else(|| Error::UnknownBlob { id: file.id() })?;
        if info.size > MAX_AGENT_FILE {
            app::bail!(Error::TooLarge {
                message: format!("a file is at most {} MiB", MAX_AGENT_FILE >> 20)
            });
        }
        let mime = mime_of(if info.content_type.is_empty() {
            &mime
        } else {
            &info.content_type
        });
        let id = file.id();
        self.staged.upsert(Staged {
            by: me,
            file: id.clone(),
            blob: file,
            name: file_name(&name)?,
            mime: mime.clone(),
            size: info.size,
            at: env::time_now(),
        })?;
        Ok(Uploaded {
            blob: id,
            size: info.size,
            mime,
        })
    }

    /// A customer starts sending a large file (up to 10 MiB) to one of their conversations:
    /// answers the upload's id and how to cut the file. Each piece then goes in its own
    /// `uploadPart` call, and `send` attaches the finished upload. An unfinished upload is
    /// dropped after an hour.
    #[app::public(rate = "600/min")]
    pub fn begin_upload(
        &mut self,
        id: String,
        name: String,
        mime: String,
        size: u64,
    ) -> app::Result<UploadStarted> {
        let key = visitor()?;
        let conv = self.own(&key, &id)?;
        if size == 0 || size > MAX_VISITOR_FILE {
            app::bail!(Error::TooLarge {
                message: format!(
                    "a file from the widget is 1 byte to {} MiB",
                    MAX_VISITOR_FILE >> 20
                )
            });
        }
        let now = env::time_now();
        self.room_for_upload(&key, now)?;
        // Counted as the pieces arrive; a file with no room is refused before its first one.
        self.check_room(conv.id, 1, size, 0, now)?;
        let parts = size.div_ceil(UPLOAD_PART);
        let upload = format!("up.{}", env::unique_id());
        self.uploads.insert(Upload {
            id: upload.clone(),
            visitor: key,
            conv: conv.id,
            name: file_name(&name)?,
            mime: mime_of(&mime),
            size,
            parts,
            received: 0,
            at: now,
        })?;
        Ok(UploadStarted {
            upload,
            part_bytes: UPLOAD_PART,
            parts,
        })
    }

    /// A customer sends a file (up to 10 MiB) to one of their conversations in one request: the
    /// call's byte body, which core takes from a public link's visitor from 1.0.3 on
    /// ([Bodies from visitors](https://calimero-network.github.io/core/protocol/blobs/#bodies-from-visitors)).
    /// Answers a finished upload, which `send` attaches as it does one sent in pieces
    /// (`beginUpload`, `uploadPart`), the way a node that refuses the body still works. `mime`
    /// is the file's type; empty, the request's content type.
    #[app::public(rate = "600/min")]
    #[app::accepts_body(visitors, max = "10MiB")]
    pub fn upload_body(
        &mut self,
        id: String,
        name: String,
        mime: String,
    ) -> app::Result<UploadStarted> {
        let key = visitor()?;
        let conv = self.own(&key, &id)?;
        let file = files::body().ok_or(Error::NoBody)?;
        let info = files::info(&file).ok_or_else(|| Error::UnknownBlob { id: file.id() })?;
        if info.size == 0 || info.size > MAX_VISITOR_FILE {
            app::bail!(Error::TooLarge {
                message: format!(
                    "a file from the widget is 1 byte to {} MiB",
                    MAX_VISITOR_FILE >> 20
                )
            });
        }
        let now = env::time_now();
        self.room_for_upload(&key, now)?;
        self.take_room(conv.id, 1, info.size, 0, now)?;
        // The widget names the type: mero-js sends every body as `application/octet-stream`.
        let mime = mime_of(if mime.trim().is_empty() {
            &info.content_type
        } else {
            &mime
        });
        let upload = format!("up.{}", env::unique_id());
        self.uploads.insert(Upload {
            id: upload.clone(),
            visitor: key,
            conv: conv.id,
            name: file_name(&name)?,
            mime,
            size: info.size,
            parts: 1,
            received: 1,
            at: now,
        })?;
        // One piece, the whole file; no digest, as nobody sends it again.
        self.upload_parts.insert(UploadPart {
            upload: upload.clone(),
            k: 0,
            file,
            sha256: Vec::new(),
        })?;
        Ok(UploadStarted {
            upload,
            part_bytes: info.size,
            parts: 1,
        })
    }

    /// One piece of an upload, `k` from 0: its bytes in base64, exactly `partBytes` of them but
    /// for the last. Sending a piece again with the same bytes changes nothing.
    #[app::public(rate = "6000/min")]
    pub fn upload_part(&mut self, upload: String, k: u64, data: String) -> app::Result<()> {
        let key = visitor()?;
        let u = self
            .uploads
            .get(&upload)?
            .filter(|u| u.visitor == key)
            .ok_or(Error::NoSuchFile)?;
        if k >= u.parts {
            app::bail!(Error::Invalid {
                field: "k".into(),
                message: format!("is below {}", u.parts)
            });
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data.as_bytes())
            .map_err(|_| Error::Invalid {
                field: "data".into(),
                message: "is not base64".into(),
            })?;
        let want = piece_bytes(&u, k);
        if bytes.len() as u64 != want {
            app::bail!(Error::Invalid {
                field: "data".into(),
                message: format!("piece {k} is {want} bytes")
            });
        }
        use sha2::Digest as _;
        let sha256 = Sha256::digest(&bytes).to_vec();
        if let Some(have) = self.upload_parts.get(&(upload.clone(), k))? {
            if have.sha256 == sha256 {
                return Ok(());
            }
            app::bail!(Error::Invalid {
                field: "data".into(),
                message: format!("piece {k} was sent with other bytes")
            });
        }
        let first = u64::from(u.received == 0);
        self.take_room(u.conv, first, want, 0, env::time_now())?;
        let mut w = files::create_typed(&u.mime)?;
        std::io::Write::write_all(&mut w, &bytes)?;
        let file = w.finish()?;
        self.upload_parts.insert(UploadPart {
            upload: upload.clone(),
            k,
            file,
            sha256,
        })?;
        let _ = self.uploads.update(&upload, |u| u.received += 1)?;
        Ok(())
    }

    /// Agents: an attachment's bytes, as a streamed answer.
    #[app::view]
    #[app::answers_stream]
    pub fn attachment(&self, id: String, seq: u64, n: u64) -> app::Result<()> {
        let _ = agent()?;
        let c = self.get(&id)?;
        self.stream_file(c.id, seq, n)
    }

    /// A customer: an attachment of their conversation (never of a note), as a streamed
    /// answer. The node sends file bytes to a visitor only while the release declares bytes
    /// egress and the desk's owner has it on (`404` otherwise).
    #[app::view]
    #[app::public]
    #[app::answers_stream]
    pub fn my_attachment(&self, id: String, seq: u64, n: u64) -> app::Result<()> {
        let key = visitor()?;
        let c = self.own(&key, &id)?;
        let m = self.messages.get(&(c.id, seq))?.ok_or(Error::NoSuchFile)?;
        if m.kind == "note" {
            app::bail!(Error::NoSuchFile);
        }
        self.stream_file(c.id, seq, n)
    }

    // ======================================================================= knowledge base

    /// Agents: create (`id` null) or change an article. Answers its id.
    pub fn save_article(
        &mut self,
        id: Option<String>,
        title: String,
        body: String,
        category: String,
        published: bool,
    ) -> app::Result<String> {
        let me = agent()?;
        let title = need("title", &title, 200)?;
        let body = need("body", &body, 50_000)?;
        let category = clip(category.trim(), 60);
        let now = env::time_now();
        let id = match id {
            Some(id) => {
                let a = self.article(&id)?;
                let _ = self.unindex("a", &a.id.to_string())?;
                self.index(
                    "a",
                    &a.id.to_string(),
                    0,
                    &[("t", &title), ("b", &format!("{category} {body}"))],
                )?;
                let _ = self.articles.update(&a.id, |a| {
                    a.title = title;
                    a.body = body;
                    a.category = category;
                    a.published = published;
                    a.author = me;
                    a.updated_at = now;
                })?;
                a.id
            }
            None => {
                let id = self.next_article.get()?.unwrap_or(0) + 1;
                self.next_article.set(&id)?;
                self.index(
                    "a",
                    &id.to_string(),
                    0,
                    &[("t", &title), ("b", &format!("{category} {body}"))],
                )?;
                self.articles.insert(Article {
                    id,
                    title,
                    body,
                    category,
                    published,
                    author: me,
                    created_at: now,
                    updated_at: now,
                    helpful: 0,
                    unhelpful: 0,
                })?;
                id
            }
        };
        env::emit(Event::Article { id: id.to_string() }, Audience::Org)?;
        Ok(id.to_string())
    }

    /// Agents: delete an article.
    pub fn delete_article(&mut self, id: String) -> app::Result<()> {
        let _ = agent()?;
        let a = self.article(&id)?;
        let _ = self.articles.remove(&a.id)?;
        let _ = self.unindex("a", &a.id.to_string())?;
        env::emit(Event::Article { id }, Audience::Org)?;
        Ok(())
    }

    /// Agents: every article, drafts included, by category and title.
    #[app::view]
    pub fn articles(&self) -> app::Result<Vec<ArticleView>> {
        let _ = agent()?;
        let mut out = Vec::new();
        for a in self
            .articles
            .find_iter("byCategory", &[], FindOpts::default())
            .take(1000)
        {
            out.push(article_view(a?));
        }
        Ok(out)
    }

    /// Agents: one article, drafts included.
    #[app::view]
    pub fn article_by_id(&self, id: String) -> app::Result<ArticleView> {
        let _ = agent()?;
        Ok(article_view(self.article(&id)?))
    }

    /// The help center: published articles, by category and title.
    #[app::view]
    #[app::public]
    pub fn kb_list(&self) -> app::Result<Vec<ArticleSummary>> {
        let mut out = Vec::new();
        for a in self
            .articles
            .find_iter("byCategory", &[], FindOpts::default())
            .take(1000)
        {
            let a = a?;
            if a.published {
                out.push(summary(&a));
            }
        }
        Ok(out)
    }

    /// The help center: one published article.
    #[app::view]
    #[app::public]
    pub fn kb_article(&self, id: String) -> app::Result<ArticleView> {
        let a = self.article(&id)?;
        if !a.published {
            app::bail!(Error::NoSuchArticle { id });
        }
        Ok(article_view(a))
    }

    /// The help center's search box: published articles matching every word, the last one as
    /// a prefix (search as you type).
    #[app::view]
    #[app::public]
    pub fn kb_search(&self, text: String) -> app::Result<Vec<ArticleSummary>> {
        if text.trim().chars().count() < 2 {
            return Ok(Vec::new());
        }
        let ws: Vec<String> = words(&text).into_iter().take(6).collect();
        // Every word, the last as a prefix; an article whose title holds them ranks first.
        let mut found: Option<BTreeMap<u64, u32>> = None;
        for (i, w) in ws.iter().enumerate() {
            let mut here: BTreeMap<u64, u32> = BTreeMap::new();
            for t in self.docs_with(w, i + 1 == ws.len(), "a")? {
                if let Ok(id) = t.doc.parse::<u64>() {
                    let e = here.entry(id).or_default();
                    *e = (*e).max(u32::from(t.field == "t"));
                }
            }
            found = Some(match found {
                None => here,
                Some(prev) => prev
                    .into_iter()
                    .filter_map(|(id, s)| here.get(&id).map(|s2| (id, s + s2)))
                    .collect(),
            });
        }
        let mut ranked: Vec<(u64, u32)> = found.unwrap_or_default().into_iter().collect();
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        let mut out = Vec::new();
        for (id, _) in ranked {
            if let Some(a) = self.articles.get(&id)?.filter(|a| a.published) {
                out.push(summary(&a));
            }
            if out.len() == 10 {
                break;
            }
        }
        Ok(out)
    }

    /// Published articles that may answer what a customer is writing (before they start a
    /// conversation), best first.
    #[app::view]
    #[app::public]
    pub fn kb_suggest(&self, text: String) -> app::Result<Vec<ArticleSummary>> {
        Ok(self
            .suggestions_for(&clip(&text, 2000), true)?
            .into_iter()
            .map(|(a, _)| summary(&a))
            .collect())
    }

    /// A customer says whether an article helped.
    #[app::public(rate = "300/min")]
    pub fn kb_feedback(&mut self, id: String, helpful: bool) -> app::Result<()> {
        let a = self.article(&id)?;
        if !a.published {
            app::bail!(Error::NoSuchArticle { id });
        }
        let _ = self.articles.update(&a.id, |a| {
            if helpful {
                a.helpful += 1
            } else {
                a.unhelpful += 1
            }
        })?;
        Ok(())
    }

    /// Agents: suggested answers for a conversation: articles (drafts included) matching the
    /// customer's latest messages and a ticket's subject, best first. No model and no provider: the
    /// desk's own search index, scored by how many of the message's words an article has.
    #[app::view]
    pub fn suggest(&self, id: String) -> app::Result<Vec<Suggestion>> {
        let _ = agent()?;
        let c = self.get(&id)?;
        // The customer's latest words: their last three messages with text (an attachment alone
        // says nothing), newest first, so its keywords lead.
        let recent: Vec<String> = self
            .thread(c.id, c.messages.saturating_sub(30))?
            .into_iter()
            .rev()
            .filter(|m| m.kind == "customer" && !m.body.trim().is_empty())
            .take(3)
            .map(|m| m.body)
            .collect();
        let text = format!(
            "{} {}",
            recent.join(" "),
            if c.kind == "ticket" {
                c.subject.as_str()
            } else {
                ""
            }
        );
        Ok(self
            .suggestions_for(&text, false)?
            .into_iter()
            .map(|(a, matched)| Suggestion {
                article: article_view(a),
                matched,
            })
            .collect())
    }

    /// Agents: the numbers over the most recent conversations (up to 5,000), and per day for
    /// the last `days` days.
    #[app::view]
    pub fn stats(&self, days: u32) -> app::Result<Stats> {
        let _ = agent()?;
        let now = env::time_now();
        let since = now.saturating_sub(u64::from(days.min(90)) * 86_400_000);
        let sla = self.sla.get()?.unwrap_or_default();
        let (mut first, mut resolution) = (Vec::new(), Vec::new());
        let (mut rated, mut good, mut breaches) = (0, 0, 0);
        let mut per_day: BTreeMap<String, u64> = BTreeMap::new();
        let mut d = since;
        while d <= now {
            let _ = per_day.insert(day(d), 0);
            d += 86_400_000;
        }
        let mut by_agent: BTreeMap<String, u64> = BTreeMap::new();
        for c in self
            .conversations
            .find_iter("byUpdated", &[], FindOpts::default().reverse())
            .take(5000)
        {
            let c = c?;
            if c.created_at >= since {
                *per_day.entry(day(c.created_at)).or_default() += 1;
            }
            if c.first_response_at > 0 {
                first.push((c.first_response_at - c.created_at) / 60_000);
            }
            if c.solved_at > 0 {
                resolution.push((c.solved_at - c.created_at) / 60_000);
            }
            if c.rating > 0 {
                rated += 1;
                good += u64::from(c.rating == 2);
            }
            let due = c.created_at + sla.minutes(&c.priority) * 60_000;
            if (c.first_response_at == 0 && now > due && c.status == "open")
                || c.first_response_at > due
            {
                breaches += 1;
            }
            if let Some(a) = c.assignee {
                *by_agent.entry(a).or_default() += 1;
            }
        }
        Ok(Stats {
            counts: self.counts()?,
            created_per_day: per_day,
            median_first_response_minutes: median(first),
            median_resolution_minutes: median(resolution),
            rated,
            rated_good: good,
            sla_breaches: breaches,
            by_agent,
        })
    }
}

impl SupportDesk {
    fn widget(&self) -> app::Result<WidgetConfig> {
        Ok(self.widget.get()?.unwrap_or_default())
    }

    fn agent_name(&self, account: &str) -> app::Result<String> {
        Ok(self
            .names
            .get(&account.to_owned())?
            .unwrap_or_else(|| first_name(account)))
    }

    fn hours(&self) -> app::Result<Hours> {
        Ok(self.hours.get()?.unwrap_or_default())
    }

    fn article(&self, id: &str) -> app::Result<Article> {
        let n: u64 = id
            .parse()
            .map_err(|_| Error::NoSuchArticle { id: id.to_owned() })?;
        self.articles
            .get(&n)?
            .ok_or_else(|| Error::NoSuchArticle { id: id.to_owned() }.into())
    }

    /// Articles for `text`: each of its keywords is looked up on its own, and an article scores
    /// one per keyword it has, plus one more when the keyword is in its title. With four or
    /// more keywords, an article needs two to count. The best three.
    fn suggestions_for(
        &self,
        text: &str,
        published_only: bool,
    ) -> app::Result<Vec<(Article, Vec<String>)>> {
        let words = keywords(text);
        let mut scores: BTreeMap<u64, (u32, Vec<String>)> = BTreeMap::new();
        for w in &words {
            // Near forms count: a word of five letters or more matches any word starting with
            // all but its last letter ("files" finds "file", "restore" finds "restoring"), one of
            // four any word starting with it ("file" finds "files"), a shorter one only itself.
            let n = w.chars().count();
            let (stem, prefix) = match n {
                5.. => (w.chars().take(n - 1).collect::<String>(), true),
                4 => (w.clone(), true),
                _ => (w.clone(), false),
            };
            let mut per: BTreeMap<u64, bool> = BTreeMap::new();
            for t in self.docs_with(&stem, prefix, "a")? {
                if let Ok(id) = t.doc.parse::<u64>() {
                    *per.entry(id).or_default() |= t.field == "t";
                }
            }
            for (id, title) in per {
                if published_only && !self.articles.get(&id)?.is_some_and(|a| a.published) {
                    continue;
                }
                let e = scores.entry(id).or_default();
                e.0 += 1 + u32::from(title);
                e.1.push(w.clone());
            }
        }
        let floor = if words.len() >= 4 { 2 } else { 1 };
        let mut ranked: Vec<(u64, u32, Vec<String>)> = scores
            .into_iter()
            .filter(|(_, (s, _))| *s >= floor)
            .map(|(id, (s, m))| (id, s, m))
            .collect();
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        let mut out = Vec::new();
        for (id, _, matched) in ranked.into_iter().take(3) {
            if let Some(a) = self.articles.get(&id)? {
                out.push((a, matched));
            }
        }
        Ok(out)
    }

    fn typing_in(&self, conv: u64) -> app::Result<Vec<Typing>> {
        Ok(self
            .typing
            .find(
                "byConv",
                &[conv.to_key_part()],
                FindOpts::default().limit(50),
            )?
            .items)
    }

    fn message_view(&self, m: Message, author: String) -> app::Result<MessageView> {
        let mut attachments = Vec::new();
        if m.files > 0 {
            let opts = FindOpts::default().limit(MAX_FILES as u32);
            for a in self
                .attachments
                .find(
                    "byMessage",
                    &[m.conv.to_key_part(), m.seq.to_key_part()],
                    opts,
                )?
                .items
            {
                attachments.push(AttachmentView {
                    n: a.n,
                    image: IMAGE_TYPES.contains(&a.mime.as_str()),
                    name: a.name,
                    mime: a.mime,
                    size: a.size,
                });
            }
        }
        Ok(MessageView {
            seq: m.seq,
            kind: m.kind,
            author,
            body: m.body,
            at: m.at,
            attachments,
        })
    }

    fn stream_file(&self, conv: u64, seq: u64, n: u64) -> app::Result<()> {
        let a = self
            .attachments
            .get(&(conv, seq, n))?
            .ok_or(Error::NoSuchFile)?;
        let parts: Vec<StreamPart> = std::iter::once(a.file)
            .chain(a.more)
            .map(|file| StreamPart { file, range: None })
            .collect();
        files::stream(&parts)?;
        Ok(())
    }

    /// A visitor's finished uploads for conversation `conv`, as attachments; the uploads go.
    fn take_uploads(
        &mut self,
        key: &str,
        conv: u64,
        ids: Vec<String>,
    ) -> app::Result<Vec<Attachment>> {
        let mut out = Vec::new();
        for id in ids.into_iter().take(MAX_FILES + 1) {
            let u = self
                .uploads
                .get(&id)?
                .filter(|u| u.visitor == key && u.conv == conv)
                .ok_or(Error::NoSuchFile)?;
            if u.received != u.parts {
                app::bail!(Error::Invalid {
                    field: "uploads".into(),
                    message: format!("{} has {} of {} pieces", u.name, u.received, u.parts)
                });
            }
            let pieces = self
                .upload_parts
                .find(
                    "byUpload",
                    &[id.to_key_part()],
                    FindOpts::default().limit(1000),
                )?
                .items;
            let mut files = pieces.into_iter().map(|p| p.file);
            let first = files.next().ok_or(Error::NoSuchFile)?;
            out.push(Attachment {
                conv: 0,
                seq: 0,
                n: 0,
                name: u.name,
                mime: u.mime,
                size: u.size,
                file: first,
                more: files.collect(),
            });
            self.remove_upload(&id)?;
        }
        Ok(out)
    }

    /// The uploads of visitor `key` that no message took yet.
    fn uploads_of(&self, key: &str) -> app::Result<Vec<Upload>> {
        let opts = FindOpts::default().limit(50);
        Ok(self
            .uploads
            .find("byVisitor", &[key.to_key_part()], opts)?
            .items)
    }

    /// Room for one more upload of visitor `key`: drops uploads past their hour, whoever began
    /// them, then refuses `Busy` while the visitor holds `MAX_UPLOADS_PER_VISITOR` or the desk
    /// `MAX_OPEN_UPLOADS`.
    fn room_for_upload(&mut self, key: &str, now: u64) -> app::Result<()> {
        self.drop_expired_uploads(now)?;
        let open = self
            .uploads_of(key)?
            .iter()
            .filter(|u| !expired(u, now))
            .count();
        if open >= MAX_UPLOADS_PER_VISITOR || self.uploads.len()? >= MAX_OPEN_UPLOADS {
            app::bail!(Error::Busy);
        }
        Ok(())
    }

    /// Drops the oldest uploads past their hour (at most `EXPIRED_PER_CALL`) and gives their
    /// room back.
    fn drop_expired_uploads(&mut self, now: u64) -> app::Result<()> {
        let oldest = self
            .uploads
            .find("byAt", &[], FindOpts::default().limit(EXPIRED_PER_CALL))?
            .items;
        for u in oldest.iter().filter(|u| expired(u, now)) {
            self.drop_upload(u)?;
        }
        Ok(())
    }

    /// Drops an upload no message took, and gives its room back.
    fn drop_upload(&mut self, u: &Upload) -> app::Result<()> {
        let pieces = self
            .upload_parts
            .find(
                "byUpload",
                &[u.id.to_key_part()],
                FindOpts::default().limit(1000),
            )?
            .items;
        let bytes = pieces.iter().map(|p| piece_bytes(u, p.k)).sum();
        self.give_back(u.conv, u64::from(!pieces.is_empty()), bytes, 0)?;
        self.remove_upload(&u.id)
    }

    fn remove_upload(&mut self, id: &str) -> app::Result<()> {
        let _ = self
            .upload_parts
            .remove_by("byUpload", &[id.to_key_part()], u64::MAX)?;
        let _ = self.uploads.remove(&id.to_owned())?;
        Ok(())
    }

    fn stored_in(&self, conv: u64) -> app::Result<Stored> {
        Ok(self.stored.get(&conv)?.unwrap_or(Stored {
            conv,
            files: 0,
            file_bytes: 0,
            text_bytes: 0,
        }))
    }

    /// What visitors sent in the day of `now`: files, bytes of files, bytes of text.
    fn sent_today(&self, now: u64) -> app::Result<(u64, u64, u64, u64)> {
        let day = now / DAY_MS;
        Ok(self
            .today
            .get()?
            .filter(|t| t.0 == day)
            .unwrap_or((day, 0, 0, 0)))
    }

    /// Refuses `LimitReached` unless conversation `conv`, the day and the desk have room for
    /// this much more from a visitor.
    fn check_room(
        &self,
        conv: u64,
        files: u64,
        file_bytes: u64,
        text_bytes: u64,
        now: u64,
    ) -> app::Result<()> {
        let (here, desk) = (self.stored_in(conv)?, self.stored_in(DESK)?);
        let (_, day_files, day_bytes, day_text) = self.sent_today(now)?;
        let day = Stored {
            conv,
            files: day_files,
            file_bytes: day_bytes,
            text_bytes: day_text,
        };
        for (have, max, no_files, no_text) in [
            (
                here,
                PER_CONVERSATION,
                "This conversation has all the files it can hold. Write without one, or start a new conversation.",
                "This conversation is full. Start a new one to write more.",
            ),
            (
                day,
                PER_DAY,
                "We can't take more files today. Write without one, or try again tomorrow.",
                "We can't take more messages today. Try again tomorrow.",
            ),
            (
                desk,
                PER_DESK,
                "We can't take more files right now. Write without one.",
                "We can't take more messages right now. Try again later.",
            ),
        ] {
            let message = if files + file_bytes > 0
                && (have.files + files > max.files || have.file_bytes + file_bytes > max.file_bytes)
            {
                no_files
            } else if text_bytes > 0 && have.text_bytes + text_bytes > max.text_bytes {
                no_text
            } else {
                continue;
            };
            app::bail!(Error::LimitReached {
                message: message.into()
            });
        }
        Ok(())
    }

    /// Counts what a visitor stores, or refuses it ([`Self::check_room`]).
    fn take_room(
        &mut self,
        conv: u64,
        files: u64,
        file_bytes: u64,
        text_bytes: u64,
        now: u64,
    ) -> app::Result<()> {
        self.check_room(conv, files, file_bytes, text_bytes, now)?;
        for id in [conv, DESK] {
            let mut s = self.stored_in(id)?;
            s.files += files;
            s.file_bytes += file_bytes;
            s.text_bytes += text_bytes;
            self.stored.upsert(s)?;
        }
        let (day, f, b, t) = self.sent_today(now)?;
        self.today
            .set(&(day, f + files, b + file_bytes, t + text_bytes))?;
        Ok(())
    }

    /// Takes back what [`Self::take_room`] counted, from the conversation and the desk (a day's
    /// count stays).
    fn give_back(
        &mut self,
        conv: u64,
        files: u64,
        file_bytes: u64,
        text_bytes: u64,
    ) -> app::Result<()> {
        for id in [conv, DESK] {
            let _ = self.stored.update(&id, |s| {
                s.files = s.files.saturating_sub(files);
                s.file_bytes = s.file_bytes.saturating_sub(file_bytes);
                s.text_bytes = s.text_bytes.saturating_sub(text_bytes);
            })?;
        }
        Ok(())
    }

    /// Counts a visitor's message: its text and the files it carries inline.
    fn store_message(
        &mut self,
        conv: u64,
        body: &str,
        inline: &[Attachment],
        now: u64,
    ) -> app::Result<()> {
        if !inline.is_empty() {
            self.drop_expired_uploads(now)?;
        }
        let bytes = inline.iter().map(|f| f.size).sum();
        self.take_room(conv, inline.len() as u64, bytes, body.len() as u64, now)
    }

    /// Puts a verified customer's name and email on their newest conversations and in the words
    /// those are found by. What agents see comes from the customer anyway (`view_of`).
    fn rename_conversations(&mut self, customer: &Customer) -> app::Result<()> {
        let opts = FindOpts::default().limit(RENAMED_CONVERSATIONS).reverse();
        let theirs = self
            .conversations
            .find("byRequester", &[customer.key.to_key_part()], opts)?
            .items;
        for c in theirs {
            if c.requester_name == customer.name && c.requester_email == customer.email {
                continue;
            }
            let doc = c.id.to_string();
            let old = self
                .terms
                .find(
                    "byDoc",
                    &["c".to_key_part(), doc.to_key_part()],
                    FindOpts::default().limit(1000),
                )?
                .items;
            for t in old.into_iter().filter(|t| t.field == "b") {
                let _ = self.terms.remove(&(t.term, t.kind, t.doc, t.field))?;
            }
            let text = format!("{} {}", customer.name, customer.email);
            self.index("c", &doc, c.id, &[("b", &text)])?;
            let _ = self.conversations.update(&c.id, |c| {
                c.requester_name.clone_from(&customer.name);
                c.requester_email.clone_from(&customer.email);
            })?;
        }
        Ok(())
    }

    /// The files an agent names in a reply, taken from what they uploaded.
    fn staged_files(&mut self, me: &str, list: Vec<BlobFile>) -> app::Result<Vec<Attachment>> {
        if list.len() > MAX_FILES {
            app::bail!(Error::TooLarge {
                message: format!("at most {MAX_FILES} files a message")
            });
        }
        let mut out = Vec::new();
        for f in list {
            let s = self
                .staged
                .get(&(me.to_owned(), f.blob.clone()))?
                .ok_or_else(|| Error::UnknownBlob { id: f.blob.clone() })?;
            let name = if f.name.trim().is_empty() {
                s.name.clone()
            } else {
                file_name(&f.name)?
            };
            let _ = self.staged.remove(&(me.to_owned(), f.blob))?;
            out.push(Attachment {
                conv: 0,
                seq: 0,
                n: 0,
                name,
                mime: s.mime,
                size: s.size,
                file: s.blob,
                more: Vec::new(),
            });
        }
        Ok(out)
    }

    /// Indexes a document's words (at most `MAX_TERMS` of each field).
    fn index(
        &mut self,
        kind: &str,
        doc: &str,
        conv: u64,
        fields: &[(&str, &str)],
    ) -> app::Result<()> {
        for (field, text) in fields {
            for term in words(text).into_iter().take(MAX_TERMS) {
                self.terms.upsert(Term {
                    term,
                    kind: kind.to_owned(),
                    doc: doc.to_owned(),
                    field: (*field).to_owned(),
                    conv,
                })?;
            }
        }
        Ok(())
    }

    /// Drops a document's words; answers how many.
    fn unindex(&mut self, kind: &str, doc: &str) -> app::Result<u64> {
        let gone =
            self.terms
                .remove_by("byDoc", &[kind.to_key_part(), doc.to_key_part()], u64::MAX)?;
        Ok(gone.removed)
    }

    /// The index rows of `kind` for `word`, or with `prefix` for every word starting with it,
    /// read in key order from the word on (at most 2,000).
    fn docs_with(&self, word: &str, prefix: bool, kind: &str) -> app::Result<Vec<Term>> {
        let mut out = Vec::new();
        let opts = FindOpts::default().from(vec![word.to_key_part()]);
        for t in self.terms.find_iter("byTerm", &[], opts) {
            let t = t?;
            let matches = if prefix {
                t.term.starts_with(word)
            } else {
                t.term == word
            };
            if !matches {
                break;
            }
            if t.kind == kind {
                out.push(t);
                if out.len() >= 2000 {
                    break;
                }
            }
        }
        Ok(out)
    }

    /// Stores a message's attachments and counts them on the message.
    fn attach(&mut self, conv: u64, seq: u64, files: Vec<Attachment>) -> app::Result<()> {
        if files.is_empty() {
            return Ok(());
        }
        let count = files.len() as u64;
        for (i, mut f) in files.into_iter().enumerate() {
            f.conv = conv;
            f.seq = seq;
            f.n = i as u64 + 1;
            self.attachments.insert(f)?;
        }
        let _ = self.messages.update(&(conv, seq), |m| m.files = count)?;
        Ok(())
    }

    fn get(&self, id: &str) -> app::Result<Conversation> {
        let n: u64 = id
            .parse()
            .map_err(|_| Error::NoSuchConversation { id: id.to_owned() })?;
        self.conversations
            .get(&n)?
            .ok_or_else(|| Error::NoSuchConversation { id: id.to_owned() }.into())
    }

    /// The conversation, if the visitor `key` started it (else as if it did not exist).
    fn own(&self, key: &str, id: &str) -> app::Result<Conversation> {
        match self.get(id) {
            Ok(c) if c.requester == key => Ok(c),
            _ => Err(Error::NoSuchConversation { id: id.to_owned() }.into()),
        }
    }

    fn thread(&self, conv: u64, after: u64) -> app::Result<Vec<Message>> {
        let opts = FindOpts {
            from: Some(vec![(after + 1).to_key_part()]),
            ..FindOpts::default().limit(1000)
        };
        Ok(self
            .messages
            .find("byConv", &[conv.to_key_part()], opts)?
            .items)
    }

    fn tags_of(&self, conv: u64) -> app::Result<Vec<String>> {
        Ok(self
            .tags
            .find(
                "byConv",
                &[conv.to_key_part()],
                FindOpts::default().limit(100),
            )?
            .items
            .into_iter()
            .map(|t| t.tag)
            .collect())
    }

    fn counts(&self) -> app::Result<BTreeMap<String, u64>> {
        let mut out = BTreeMap::new();
        for s in STATUSES {
            let _ = out.insert(
                s.to_owned(),
                self.conversations
                    .count("byStatusCount", &[s.to_key_part()])?,
            );
        }
        Ok(out)
    }

    fn unread_for_customer(&self, c: &Conversation) -> app::Result<u64> {
        if c.messages <= c.customer_read {
            return Ok(0);
        }
        Ok(self
            .thread(c.id, c.customer_read)?
            .iter()
            .filter(|m| m.kind == "agent")
            .count() as u64)
    }

    fn view_of(&self, c: Conversation) -> app::Result<ConversationView> {
        let sla = self.sla.get()?.unwrap_or_default();
        let due_at = if c.first_response_at == 0 {
            c.created_at + sla.minutes(&c.priority) * 60_000
        } else {
            0
        };
        // A verified customer is shown as the website signed them, never as they were typed.
        let signed = self.customers.get(&c.requester)?.filter(|x| x.verified);
        let verified = signed.is_some();
        let (requester_name, requester_email) =
            signed.map_or((c.requester_name, c.requester_email), |x| (x.name, x.email));
        let tags = self.tags_of(c.id)?;
        Ok(ConversationView {
            breached: due_at > 0 && env::time_now() > due_at && c.status == "open",
            due_at,
            tags,
            verified,
            id: c.id,
            kind: c.kind,
            subject: c.subject,
            status: c.status,
            priority: c.priority,
            assignee: c.assignee,
            requester: c.requester,
            requester_name,
            requester_email,
            created_at: c.created_at,
            updated_at: c.updated_at,
            first_response_at: c.first_response_at,
            messages: c.messages,
            last_from: c.last_from,
            preview: c.preview,
            rating: c.rating,
            rating_comment: c.rating_comment,
        })
    }

    fn add_message(
        &mut self,
        conv: u64,
        kind: &str,
        author: &str,
        body: String,
        now: u64,
    ) -> app::Result<u64> {
        let mut seq = 0;
        // What the inbox and the widget preview: what people wrote, never a note or the greeting.
        let visible = kind != "note" && kind != "system";
        let preview = if body.trim().is_empty() {
            "📎 Attachment".to_owned()
        } else {
            clip(&body.replace('\n', " "), 140)
        };
        let mut requester = String::new();
        let _ = self.conversations.update(&conv, |c| {
            c.messages += 1;
            seq = c.messages;
            c.updated_at = now;
            requester.clone_from(&c.requester);
            if visible {
                c.last_from = kind.to_owned();
                c.preview = preview;
            }
        })?;
        if kind != "system" {
            self.index("m", &format!("{conv}:{seq}"), conv, &[("b", &body)])?;
        }
        self.messages.insert(Message {
            conv,
            seq,
            kind: kind.into(),
            author: author.into(),
            body,
            at: now,
            files: 0,
        })?;
        if kind != "system" {
            env::emit(
                Event::Message {
                    id: conv.to_string(),
                    kind: kind.into(),
                    author: author.into(),
                },
                Audience::Org,
            )?;
        }
        // What the customer sees: a reply, and their own messages (for their other tabs). The
        // greeting comes with their own `start`, a note never reaches them.
        if kind == "agent" || kind == "customer" {
            tell_customer(&requester, conv, "message")?;
        }
        Ok(seq)
    }

    fn touch_customer(
        &mut self,
        key: &str,
        name: &str,
        email: &str,
        now: u64,
    ) -> app::Result<Customer> {
        let mut c = self.customers.get(&key.to_owned())?.unwrap_or(Customer {
            key: key.to_owned(),
            name: String::new(),
            email: String::new(),
            user_id: None,
            verified: false,
            first_seen: now,
            last_seen: now,
        });
        // A verified customer's name and email are the ones the website signed.
        if !c.verified {
            if !name.trim().is_empty() {
                c.name = clip(name.trim(), 100);
            }
            if email.contains('@') {
                c.email = clip(email.trim(), 200);
            }
        }
        c.last_seen = now;
        let out = clone_customer(&c);
        self.customers.upsert(c)?;
        Ok(out)
    }

    fn next_available(&mut self) -> app::Result<Option<String>> {
        let agents = self.available.iter().collect::<Result<Vec<_>, _>>()?;
        if agents.is_empty() {
            return Ok(None);
        }
        let n = self.round_robin.get()?.unwrap_or(0);
        self.round_robin.set(&(n + 1))?;
        Ok(Some(agents[(n as usize) % agents.len()].clone()))
    }
}

/// A visitor's inline files, checked: at most five, 256 KiB in all.
fn inline_files(files: Vec<InlineFile>) -> app::Result<Vec<Attachment>> {
    if files.len() > MAX_FILES {
        app::bail!(Error::TooLarge {
            message: format!("at most {MAX_FILES} files a message")
        });
    }
    let mut total = 0;
    let mut out = Vec::new();
    for f in files {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(f.data.as_bytes())
            .map_err(|_| Error::Invalid {
                field: "data".into(),
                message: "is not base64".into(),
            })?;
        total += bytes.len();
        if total > MAX_INLINE_BYTES {
            app::bail!(Error::TooLarge {
                message: format!(
                    "files from the widget are at most {} KiB in all",
                    MAX_INLINE_BYTES / 1024
                )
            });
        }
        // The node takes no byte body from a visitor, so the desk writes the file itself.
        let mime = mime_of(&f.mime);
        let mut w = files::create_typed(&mime)?;
        std::io::Write::write_all(&mut w, &bytes)?;
        let file = w.finish()?;
        out.push(Attachment {
            conv: 0,
            seq: 0,
            n: 0,
            name: file_name(&f.name)?,
            mime,
            size: bytes.len() as u64,
            file,
            more: Vec::new(),
        });
    }
    Ok(out)
}

fn clone_customer(c: &Customer) -> Customer {
    Customer {
        key: c.key.clone(),
        name: c.name.clone(),
        email: c.email.clone(),
        user_id: c.user_id.clone(),
        verified: c.verified,
        first_seen: c.first_seen,
        last_seen: c.last_seen,
    }
}

fn customer_view(c: Customer) -> CustomerView {
    CustomerView {
        key: c.key,
        name: c.name,
        email: c.email,
        user_id: c.user_id,
        verified: c.verified,
        first_seen: c.first_seen,
        last_seen: c.last_seen,
    }
}

/// How many bytes piece `k` of an upload has.
fn piece_bytes(u: &Upload, k: u64) -> u64 {
    if k + 1 == u.parts {
        u.size - UPLOAD_PART * (u.parts - 1)
    } else {
        UPLOAD_PART
    }
}

fn expired(u: &Upload, now: u64) -> bool {
    now.saturating_sub(u.at) > UPLOAD_TTL_MS
}

/// What a website signs to vouch for a user: the id, name, email and expiry (Unix seconds),
/// one per line. None of them may hold a line break, so one text is one set of details.
pub fn identity_text(user_id: &str, name: &str, email: &str, expires: u64) -> String {
    format!("{user_id}\n{name}\n{email}\n{expires}")
}

/// Whether `hash` (hex) is `HMAC-SHA256(secret, identity_text(..))`, compared in constant time.
pub fn verify_identity(
    secret: &str,
    user_id: &str,
    name: &str,
    email: &str,
    expires: u64,
    hash: &str,
) -> bool {
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret.as_bytes()) else {
        return false;
    };
    mac.update(identity_text(user_id, name, email, expires).as_bytes());
    let Some(bytes) = (0..hash.len())
        .step_by(2)
        .map(|i| {
            hash.get(i..i + 2)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        })
        .collect::<Option<Vec<u8>>>()
    else {
        return false;
    };
    mac.verify_slice(&bytes).is_ok()
}

/// What a website's server computes to vouch for a user (for tests and the demo site).
pub fn sign_identity(secret: &str, user_id: &str, name: &str, email: &str, expires: u64) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("any key length");
    mac.update(identity_text(user_id, name, email, expires).as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
