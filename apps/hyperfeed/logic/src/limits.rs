//! The limits on what a feed keeps and takes, and the words its rows are in.

use calimero_sdk::prelude::*;

// Every field replicates to each of your devices, so nothing is unbounded.

pub(crate) const MAX_KEY: usize = 200;
/// A chain is named by its first row, and a notification that came back has
/// its key and a suffix (`#3`, `@1700000000000`; see `occurrence_of`).
pub(crate) const MAX_CHAIN: usize = MAX_KEY + 16;
pub(crate) const MAX_APP: usize = 40;
pub(crate) const MAX_SHORT: usize = 120;
pub(crate) const MAX_TITLE: usize = 200;
pub(crate) const MAX_BODY: usize = 2_000;
pub(crate) const MAX_WHY: usize = 1_000;
pub(crate) const MAX_HASH: usize = 128;
pub(crate) const MAX_OPTIONS: usize = 8;
pub(crate) const MAX_OPTION: usize = 120;
pub(crate) const MAX_HISTORY: usize = 64;
/// A typed notification's fields, and the call that answers it, as JSON.
pub(crate) const MAX_FIELDS: usize = 4_000;
/// One app's lens: how its events become feed items. Written once per app
/// version, read on every event.
pub(crate) const MAX_LENS: usize = 32_000;
/// One message to or from your agent: a question, an instruction, an answer.
/// A message with a headline may run to [`MAX_LONG_MESSAGE`].
pub(crate) const MAX_MESSAGE: usize = 2_000;
/// A message's headline: one line the feed row shows, in characters.
pub(crate) const MAX_HEADLINE: usize = 80;
/// A message's text when it has a headline: a long answer, a report, a list.
/// The row shows the headline; the text is behind "more" and in the chat.
pub(crate) const MAX_LONG_MESSAGE: usize = 32_000;
/// Images on one message of yours. The bytes are the app's files, sent with
/// [`Hyperfeed::image`]; a message keeps what points at them.
pub(crate) const MAX_ATTACHMENTS: usize = 4;
pub(crate) const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
/// Images sent and not on a message yet, at most: one more clears them all, so
/// images picked and never sent do not pile up.
pub(crate) const MAX_PENDING_IMAGES: usize = 16;
/// The shortest and longest lease a session may take on a chain at once. It
/// renews while it works, so a session that dies lets go within one lease.
pub const MIN_LEASE_MS: u64 = 1_000;
pub const MAX_LEASE_MS: u64 = 10 * 60 * 1_000;

/// One standing rule: a short line your agent keeps to on every turn.
pub(crate) const MAX_RULE: usize = 280;
/// Standing rules in force at once: each one goes into every turn's prompt.
pub(crate) const MAX_RULES: usize = 30;
/// Rules your agent suggested that wait for you at once.
pub(crate) const MAX_RULE_PROPOSALS: usize = 20;
pub(crate) const DEFAULT_PAGE: u32 = 50;
pub(crate) const MAX_PAGE: u32 = 200;

/// How long a notification key keeps meaning "the event already recorded".
///
/// Your devices see the same event within seconds of each other, so a repeat
/// inside the window is another device's report of it. A repeat after the
/// window is the context arriving at the same state again — a real, new event
/// that core's root-hash-based key cannot tell apart — and gets a row of its
/// own. See [`Hyperfeed::record_notification`].
pub const DEDUPE_WINDOW_MS: u64 = 10_000;

/// How many occurrences of one key are looked for before giving up and keying
/// the new one by time. Only a context that keeps returning to the same state
/// gets anywhere near it.
pub(crate) const MAX_OCCURRENCES: u32 = 64;

/// The answer that allows a proposal for the rest of a session, not just once.
/// An agent passes the proposal's id as the `grant` of what it runs afterwards.
pub const SESSION_GRANT: &str = "Allow for this session";

/// How long "Allow for this session" counts, from when you allowed it. An agent
/// that keeps running past it asks you again.
pub const GRANT_WINDOW_MS: u64 = 12 * 60 * 60 * 1_000;

// ── Vocabularies ─────────────────────────────────────────────────────────────

/// What the agent may do in one app. `act` = without asking, `ask` = propose
/// and wait, `read` = read only, `off` = nothing at all.
pub const AGENT_MODES: &[&str] = &["act", "ask", "read", "off"];
/// The mode for an app nobody has set a policy for. Asking is the only safe
/// default: an agent that discovers a new app should not get to act in it.
pub const DEFAULT_AGENT_MODE: &str = "ask";
/// How private a message of yours is: `private` or `public`. Clients made
/// before per-app assignments ([`Assignment`]) sent one to pick the agent that
/// takes the message; it is still taken and kept, and no longer offered.
/// Not [`AGENT_MODES`], which say how freely the agent may act in an app.
pub const MESSAGE_MODES: &[&str] = &["private", "public"];
/// Folders one agent may be given, and the length of one folder's path.
pub(crate) const MAX_FOLDERS: usize = 20;
pub(crate) const MAX_PATH: usize = 1_024;
/// Lines in one agent's report of what it can reach: one per agent profile it runs.
pub(crate) const MAX_REACH: usize = 16;

/// Where an app's notifications go: the feed and a push, the feed only, or
/// nowhere (still recorded, so un-muting brings them back).
pub const NOTIFICATION_MODES: &[&str] = &["push", "feed", "mute"];
pub const DEFAULT_NOTIFICATION_MODE: &str = "feed";

/// Kinds of action that always need you, whatever the app's mode, when their
/// guard is on. The first four are on until you turn them off.
pub const GUARDS: &[(&str, bool)] = &[
    ("sign", true),
    ("money", true),
    ("new_contact", true),
    ("delete", true),
    ("invite", false),
    ("secret", false),
];

/// What the agent reports: a proposal it wants approved, or an outcome.
pub(crate) const OUTCOMES: &[&str] = &["proposed", "done", "failed"];
pub(crate) const DECISIONS: &[&str] = &["approve", "decline", "undo", "keep"];

pub const STATUS_PENDING: &str = "pending";
pub const STATUS_APPROVED: &str = "approved";
pub const STATUS_DECLINED: &str = "declined";
pub const STATUS_DONE: &str = "done";
pub const STATUS_FAILED: &str = "failed";
pub const STATUS_RETRYING: &str = "retrying";
pub const STATUS_UNDO_REQUESTED: &str = "undo_requested";
pub const STATUS_UNDONE: &str = "undone";

/// A notification's steps: it arrives, you answer, the agent delivers.
pub const STATUS_RECEIVED: &str = "received";
pub const STATUS_ANSWERED: &str = "answered";
pub const STATUS_DELIVERED: &str = "delivered";

/// A message's steps. Yours: `waiting` for your agent, `thinking` once it has
/// picked the message up, then `answered`, or `failed` when it gave up. Your
/// agent's: `said`.
pub const STATUS_WAITING: &str = "waiting";
pub const STATUS_THINKING: &str = "thinking";
pub const STATUS_SAID: &str = "said";
/// Your agent's message that asks you something: it needs you until you say
/// something in its chain, which marks it `answered`.
pub const STATUS_ASKED: &str = "asked";

/// The statuses of a step in your agent's turn on a message. See [`TurnStep`].
pub const STEP_STATUSES: [&str; 4] = ["running", "waiting", "done", "failed"];
/// The note on a message whose turn you stopped.
pub const STOPPED_BY_YOU: &str = "Stopped by you";

/// Who wrote a message.
pub const FROM_YOU: &str = "you";
pub const FROM_AGENT: &str = "agent";

/// How a row is best resolved. Empty: nothing beyond the defaults (approve or
/// decline a proposal; open a notification).
pub const ASK_KINDS: &[&str] = &["", "confirm", "reply", "choose"];

/// What a notification is, so the feed can show it as one: a typed
/// notification carries the fields its card needs. `""` is an untyped row.
pub const ITEM_TYPES: &[&str] = &[
    "",
    "message",
    "assignment",
    "poll",
    "invite",
    "turn",
    "request",
    "change",
    "status",
    "other",
];

/// What an attachment may be: images your agent can look at.
pub const IMAGE_TYPES: &[&str] = &["image/png", "image/jpeg", "image/webp", "image/gif"];

/// A lens waits for you, then is in use or turned down.
pub const LENS_PROPOSED: &str = "proposed";
pub const LENS_APPROVED: &str = "approved";
pub const LENS_REJECTED: &str = "rejected";

/// A rule your agent suggested waits for you, then is added or dismissed.
pub const RULE_PROPOSED: &str = "proposed";
pub const RULE_APPROVED: &str = "approved";
pub const RULE_DISMISSED: &str = "dismissed";

pub const KIND_ACTION: &str = "action";
pub const KIND_NOTIFICATION: &str = "notification";
pub const KIND_MESSAGE: &str = "message";

pub(crate) const FILTERS: &[&str] = &["all", "agent", "notifications", "needs_you", "archived"];
/// How many notifications one `mark_all_seen` call marks.
pub(crate) const MAX_SEEN: usize = 200;
/// How many chains one `archive` or `unarchive` call may name.
pub(crate) const MAX_ARCHIVE: usize = 200;

/// Wall-clock milliseconds: the log entry's time (`env::time_now()` is in
/// milliseconds on this runtime; v1's was nanoseconds).
pub(crate) fn now_ms() -> u64 {
    env::time_now()
}
