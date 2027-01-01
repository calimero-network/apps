//! Hyperfeed — one feed for everything your agent did and every notification
//! your apps sent you.
//!
//! A Hyperfeed context is **personal**: you create it, and only you write to it,
//! with the cloud agents you add (see [`members`]).
//! Two kinds of row land in it.
//!
//! **Actions** are recorded by your agent. When an agent acts for you in
//! another app it signs a warrant, a relay executes the call *as your account*,
//! and the target app sees you. Nothing in core keeps a readable history of
//! those calls, so the agent writes one here: what it called, where, why, the
//! warrant's intent hash and the relay that executed it. Because the agent acts
//! as your account here too, the contract cannot tell the agent's write from
//! yours — which is fine, since every write is yours to make.
//!
//! **Notifications** are recorded by your own client as it watches the events
//! of every context your node is in. Each carries a dedupe key, so two of your
//! devices watching the same stream record it once.
//!
//! ## What the contract decides
//!
//! The agent asks [`Hyperfeed::check_action`] before it acts, and records with
//! [`Hyperfeed::record_action`] either a *proposal* (it wants your approval) or
//! an *outcome* (it already acted). The contract applies your rules — the
//! app's agent mode, the guards that always need you, and the pause switch — to
//! both:
//!
//! * a proposal the rules forbid outright is refused, so the agent learns now;
//! * an outcome the rules say needed you is still recorded, flagged as a
//!   **breach**, and stays in "Needs you" until you keep or undo it. Refusing it
//!   would hide the one thing you most need to see.
//!
//! Answering a proposal "Allow for this session" lets the agent go on without
//! asking in that app: what it does next carries the proposal's id as its
//! `grant`, and for 12 hours the app's Ask mode is satisfied by it. A pause, a
//! guard, Read only and Off are not.
//!
//! Approving a proposal does not perform it. The agent watches this context for
//! [`Event::ActionChanged`] and reports the result with
//! [`Hyperfeed::complete_action`]; the warrant it signs then is the authority,
//! and its intent hash is what the feed shows.
//!
//! ## Chains, and resolving things in place
//!
//! Every row belongs to a **chain**: the thread of things that happened
//! because of one another. A mention arrives (a notification, its own chain);
//! the agent answers it by pulling numbers into a sheet and preparing an NDA
//! (actions recorded with that notification's id as their `chain`); you approve
//! the NDA; the agent reports it signed. [`Hyperfeed::feed`] returns one row
//! per chain, led by whatever in it needs you (else whatever is still underway),
//! and [`Hyperfeed::chain`] returns
//! the whole flow. Every row keeps its full **history** of steps, so the flow
//! shows each decision and outcome, not just where it ended.
//!
//! A row can carry an [`Ask`]: how it is best resolved. `reply` (a text, maybe a
//! drafted one), `choose` (one of a few options) or `confirm` (one button). You
//! answer in the feed ([`Hyperfeed::answer_notification`], or
//! [`Hyperfeed::resolve_action`] with an answer); the agent, which already holds
//! the authority to act in the source app, carries it out and reports back
//! ([`Hyperfeed::complete_answer`], [`Hyperfeed::complete_action`]). The feed
//! never needs write access to every app, and every answer leaves the same
//! audit trail as an approval.
//!
//! ## Talking to your agent
//!
//! You can talk to your agent about any chain, or about nothing in particular.
//! [`Hyperfeed::say`] posts your message into the chain (an empty chain starts
//! a new one) as `waiting`. Your agent watches for [`Event::MessagePosted`],
//! takes the message up with [`Hyperfeed::agent_ack`] (`thinking`, which is how
//! you know it is there), and answers with [`Hyperfeed::agent_say`], which
//! marks yours `answered`. Whatever it proposes or does because of the
//! conversation lands in the same chain, under the same rules as everything
//! else. An agent that was away reads [`Hyperfeed::open_questions`] when it
//! starts.
//!
//! ## What holds against a node that does not run this code
//!
//! A peer's node folds deltas without executing this contract, so the owner
//! check in [`Hyperfeed::require_owner`] binds honest nodes only. A Hyperfeed
//! context's members are you, on all your devices, and the cloud agents you
//! added, which are attested code. Merge-time enforcement (a writer set) is the
//! next step if a feed is ever shared with anyone else.

use std::collections::{BTreeMap, BTreeSet};

use calimero_sdk::files;
use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};

mod store;
use store::{emit, forbidden, invalid, Map};

mod checkpoint;
pub use checkpoint::{
    Checkpoint, CheckpointInput, CheckpointView, MAX_CHECKPOINT_AUTHOR, MAX_CHECKPOINT_ENTRIES,
    MAX_CHECKPOINT_ENTRY, MAX_CHECKPOINT_TEXT,
};

// The typed client of the feed's Confidential Inference (`uses.inference` in Cargo.toml).
app::uses!();

/// Its own thinking, on Confidential Inference.
mod ai;
use ai::{AiJob, AiRequest, AiState, AiView};

/// The chains of the feed and what each holds, for reads that stay small.
mod index;
use index::{chain_at, lead_of, Brief, IndexState, Kind, MAX_CHAIN_VIEW};

mod brief;
pub use brief::{
    Autorun, AutorunView, Situation, SituationInput, SituationView, AUTORUN_FIRED, AUTORUN_SETTLED,
    AUTORUN_STOPPED, AUTORUN_WAITING, MAX_AUTORUN_AHEAD_MS, MAX_SITUATIONS, MAX_SITUATION_AUTHOR,
    MAX_SITUATION_HEADLINE, MAX_SITUATION_REASON, MAX_SITUATION_RECOMMEND, MAX_SITUATION_SCORE,
    MAX_SITUATION_SUMMARY, MIN_AUTORUN_AHEAD_MS,
};

mod watches;
pub use watches::{
    Watch, WatchInput, WatchView, MAX_ACTIVE_WATCHES, WATCH_ACTIONS, WATCH_CANCELLED,
    WATCH_CONDITIONS, WATCH_DONE, WATCH_FAILED, WATCH_FIRING, WATCH_WATCHING,
};

mod prs;
pub use prs::{PrInput, PrSeen, PrView, CHECK_STATES, MAX_FAILING, MAX_PRS, PR_STATES};

mod memo;
pub use memo::{
    Memo, MemoHits, MemoInput, MemoView, HEAT_HALF_LIFE_MS, MAX_MEMOS, MAX_MEMO_BATCH,
    MAX_MEMO_BYTES, MAX_MEMO_VALUE, MEMO_CLASSES,
};

mod actions;

pub use actions::{
    ActionDef, ActionModeView, ActionRule, ActionSet, ActionSetView, ACTION_MODES, MAX_ACTIONS,
    MAX_ACTION_METHODS,
};

/// Your Calimero apps connected to this feed: what they send you, and how it
/// answers in them.
mod connections;
use connections::{AppNote, ConnectCode, Connection, ConnectionView};
mod links;
pub use links::{
    split_subject, Link, LinkInput, LinkView, FROM_SUBJECT, LINK_BY, MAX_LINKS, TASK_SUBJECT,
};

mod push;
pub use push::{
    PushDevice, PushDeviceInput, PushDeviceView, PushKey, PushKeyView, MAX_PUSH_DEVICES,
    MAX_PUSH_ENDPOINT, MAX_PUSH_KEY,
};

mod members;
pub use members::{AgentAccount, AgentAccountView, SendCall, MAX_AGENT_ACCOUNTS, YOUR_KEY};

// ── Limits ───────────────────────────────────────────────────────────────────
//
// Every field replicates to each of your devices, so nothing is unbounded.

const MAX_KEY: usize = 200;
/// A chain is named by its first row, and a notification that came back has
/// its key and a suffix (`#3`, `@1700000000000`; see `occurrence_of`).
const MAX_CHAIN: usize = MAX_KEY + 16;
const MAX_APP: usize = 40;
const MAX_SHORT: usize = 120;
const MAX_TITLE: usize = 200;
const MAX_BODY: usize = 2_000;
const MAX_WHY: usize = 1_000;
const MAX_HASH: usize = 128;
const MAX_OPTIONS: usize = 8;
const MAX_OPTION: usize = 120;
const MAX_HISTORY: usize = 64;
/// A typed notification's fields, and the call that answers it, as JSON.
const MAX_FIELDS: usize = 4_000;
/// One app's lens: how its events become feed items. Written once per app
/// version, read on every event.
const MAX_LENS: usize = 32_000;
/// One message to or from your agent: a question, an instruction, an answer.
/// A message with a headline may run to [`MAX_LONG_MESSAGE`].
const MAX_MESSAGE: usize = 2_000;
/// A message's headline: one line the feed row shows, in characters.
const MAX_HEADLINE: usize = 80;
/// A message's text when it has a headline: a long answer, a report, a list.
/// The row shows the headline; the text is behind "more" and in the chat.
const MAX_LONG_MESSAGE: usize = 32_000;
/// Images on one message of yours. The bytes are the app's files, sent with
/// [`Hyperfeed::image`]; a message keeps what points at them.
const MAX_ATTACHMENTS: usize = 4;
const MAX_IMAGE_BYTES: u64 = 10 * 1024 * 1024;
/// Images sent and not on a message yet, at most: one more clears them all, so
/// images picked and never sent do not pile up.
const MAX_PENDING_IMAGES: usize = 16;
/// The shortest and longest lease a session may take on a chain at once. It
/// renews while it works, so a session that dies lets go within one lease.
pub const MIN_LEASE_MS: u64 = 1_000;
pub const MAX_LEASE_MS: u64 = 10 * 60 * 1_000;

/// One standing rule: a short line your agent keeps to on every turn.
const MAX_RULE: usize = 280;
/// Standing rules in force at once: each one goes into every turn's prompt.
const MAX_RULES: usize = 30;
/// Rules your agent suggested that wait for you at once.
const MAX_RULE_PROPOSALS: usize = 20;
const DEFAULT_PAGE: u32 = 50;
const MAX_PAGE: u32 = 200;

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
const MAX_OCCURRENCES: u32 = 64;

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
const MAX_FOLDERS: usize = 20;
const MAX_PATH: usize = 1_024;
/// Lines in one agent's report of what it can reach: one per agent profile it runs.
const MAX_REACH: usize = 16;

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
const OUTCOMES: &[&str] = &["proposed", "done", "failed"];
const DECISIONS: &[&str] = &["approve", "decline", "undo", "keep"];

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

const FILTERS: &[&str] = &["all", "agent", "notifications", "needs_you", "archived"];
/// How many notifications one `mark_all_seen` call marks.
const MAX_SEEN: usize = 200;
/// How many chains one `archive` or `unarchive` call may name.
const MAX_ARCHIVE: usize = 200;

/// Wall-clock milliseconds: the log entry's time (`env::time_now()` is in
/// milliseconds on this runtime; v1's was nanoseconds).
fn now_ms() -> u64 {
    env::time_now()
}

// ── Stored records ───────────────────────────────────────────────────────────

/// One step in a row's history: a status, who said what about it, and when.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct Step {
    pub status: String,
    /// The note that came with it: the agent's ("NDA signed"), or your answer
    /// (the reply you sent, the option you picked).
    pub note: String,
    pub at: u64,
}

/// Appends `step` to a row's history, keeping it to [`MAX_HISTORY`] steps: the
/// first (how the row started) and the most recent. A history is stored inside
/// its row and rewritten whole with it, so it must not grow without bound (v1
/// trimmed it the same way when it merged two copies).
fn append_step(history: &mut Vec<Step>, step: Step) {
    history.push(step);
    if history.len() > MAX_HISTORY {
        let excess = history.len() - MAX_HISTORY;
        history.drain(1..=excess);
    }
}

/// The current step: the last one. A history is never empty.
fn current(history: &[Step]) -> &Step {
    history
        .last()
        .expect("a history starts with its first step")
}

/// How a row is best resolved in place. See [`ASK_KINDS`].
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, AbiType)]
pub struct Ask {
    /// `""`, `confirm`, `reply` or `choose`.
    pub kind: String,
    /// What the control says: "Reply in #launch", "Pick a slot", "Join the call".
    pub prompt: String,
    /// `choose`: the options (2 to 8). `reply`: suggested quick replies (up to
    /// 8). At most [`MAX_OPTIONS`], checked wherever an ask is written.
    pub options: Vec<String>,
    /// `reply`: a draft to start from, e.g. the agent's proposed text.
    pub draft: String,
}

/// One thing your agent did, or wants to do, on your behalf.
///
/// Everything but `history` and `reviewed` is written once. `history` merges as
/// a union of steps, and `reviewed` only ever turns on.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Action {
    pub id: String,
    pub app: String,
    pub source_context: String,
    pub source_label: String,
    pub method: String,
    pub category: String,
    pub writes: bool,
    pub undoable: bool,
    pub title: String,
    pub body: String,
    pub why: String,
    /// Hex `H(method ‖ args)` from the warrant. The arguments themselves never
    /// leave the agent: this is enough to match the feed row to the delta.
    pub intent_hash: String,
    /// The relay account that executed the warrant, as the agent was told.
    pub executor: String,
    pub created_at: u64,
    /// The chain this belongs to: the id of the row that started it.
    pub chain: String,
    pub ask: Ask,
    /// Why the rules say this needed you, when the agent acted anyway. Empty
    /// when it did not.
    pub breach: String,
    pub reviewed: bool,
    pub reviewed_at: u64,
    /// Every step, oldest first: at most [`MAX_HISTORY`], the first and the
    /// latest kept (`append_step`).
    pub history: Vec<Step>,
}

/// One notification an app sent you, as your client saw it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Notification {
    /// The dedupe key the client derived from the source event.
    pub id: String,
    pub app: String,
    pub source_context: String,
    pub source_label: String,
    pub from: String,
    pub title: String,
    pub body: String,
    pub event: String,
    pub needs_you: bool,
    pub created_at: u64,
    pub chain: String,
    pub ask: Ask,
    pub seen: bool,
    pub seen_at: u64,
    /// `received`, then `answered` (your answer as the note), then
    /// `delivered` or `failed` (the agent's note). At most [`MAX_HISTORY`]
    /// steps, the first and the latest kept (`append_step`).
    pub history: Vec<Step>,
}

/// What a lens made of a notification: its type, the fields its card shows,
/// and the call that answers it in its app. Kept beside the notification, keyed
/// by its id, so rows recorded before lenses existed keep their layout.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Typed {
    /// One of [`ITEM_TYPES`].
    pub item_type: String,
    /// A JSON object: the fields of that type (`from`, `text`, `options`, …).
    pub fields: String,
    /// A JSON object `{ "method", "args" }`: what your client calls in the
    /// source context to answer, with `"=$answer"` where your answer goes.
    /// Empty: answered by your agent, or not answerable from the feed.
    pub reply_call: String,
}

/// What your agent asked you in a message, kept beside it by the message's
/// id, so messages written before agents could ask keep their layout.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Asked {
    pub ask: Ask,
}

/// A message's headline: one line for the feed row, its text behind "more".
/// Kept beside the message, keyed by its id, so messages written before
/// headlines keep their layout.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Headline {
    pub text: String,
}

/// How private a message of yours is: one of [`MESSAGE_MODES`].
/// Kept beside the message, keyed by its id, so messages written before
/// modes keep their layout.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessageMode {
    pub mode: String,
}

/// An image on a message: a file of the feed's app (sent with
/// [`Hyperfeed::image`], read with [`Hyperfeed::image_bytes`]), and what the
/// client needs to show it before fetching it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct Attachment {
    pub blob_id: String,
    /// The file's name as you picked it; may be empty for a pasted image.
    pub name: String,
    /// One of [`IMAGE_TYPES`].
    pub mime: String,
    /// Bytes, at most 10 MiB.
    pub size: u64,
}

/// An image the feed now holds: its id for an [`Attachment`], and its size.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct ImageSent {
    pub blob_id: String,
    pub size: u64,
}

/// A message's attachments. Kept beside the message, keyed by its id, so
/// messages written before attachments existed keep their layout.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Attachments {
    /// At most [`MAX_ATTACHMENTS`], checked when the message is written.
    pub items: Vec<Attachment>,
}

/// How one app version's events become feed items, as your agent learned it
/// from the app's ABI. Nothing uses a lens until you approve it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Lens {
    pub app: String,
    /// The app version it was learned from: a new version is learned again.
    pub application_id: String,
    /// The lens itself, JSON (see the app's `lens` module).
    pub spec: String,
    /// One line for you: what it records and how it answers.
    pub summary: String,
    /// [`LENS_PROPOSED`], [`LENS_APPROVED`] or [`LENS_REJECTED`].
    pub status: String,
    pub updated_at: u64,
}

/// One message in a conversation with your agent, inside a chain.
///
/// You talk to your agent about a row by posting into its chain; a question
/// asked from nowhere starts a chain of its own. The agent's answers, and
/// anything it proposes or does because of them, land in the same chain.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub id: String,
    pub chain: String,
    /// [`FROM_YOU`] or [`FROM_AGENT`].
    pub from: String,
    pub text: String,
    /// The message of yours this answers; empty for yours, and for an agent
    /// message nobody asked for.
    pub reply_to: String,
    pub created_at: u64,
    /// Every step, oldest first: at most [`MAX_HISTORY`], the first and the
    /// latest kept (`append_step`).
    pub history: Vec<Step>,
}

/// Your rules for one app.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Policy {
    pub app: String,
    pub agent: String,
    pub notifications: String,
    pub updated_at: u64,
}

/// Which of your agents works in one app: the agent's name, as it reports in
/// (`mero-bot@<host>`). Only that agent takes the app's work (its new items,
/// your decisions about its actions, your messages about it) and only it may
/// call the app. An app with none is your default agent's: the private one.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Assignment {
    /// Empty: back to the default agent.
    pub agent: String,
    pub updated_at: u64,
}

/// One "always ask me before" switch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Guard {
    pub category: String,
    pub enabled: bool,
    pub updated_at: u64,
}

/// The agent's global switch, stored under the single key `"main"`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentState {
    pub paused: bool,
    pub updated_at: u64,
}

/// A chain you put away. It stays out of the feed until something new
/// happens in it, or until `until` passes ("later"); `until` 0 has no return
/// time. Unarchiving keeps the row with `archived: false`, so the latest
/// decision wins on every device.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Archived {
    pub archived: bool,
    /// The chain's latest activity when it was put away: anything newer brings it back.
    pub at: u64,
    pub until: u64,
    pub updated_at: u64,
}

/// What a row is about in another app, as a key: `<app>:<context>`, plus
/// `:<id>` for one thing in it (an issue, a doc, a thread). Kept two ways: by
/// the action's id (what it touched), and by the key (the chain that touched
/// it last), so a notification about the same thing joins that chain. See
/// [`subject_key`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Subject {
    pub subject: String,
    pub chain: String,
    pub at: u64,
}

/// The args that name the one thing a call is about, first match wins. A call
/// with none of them is about its whole context (a chat, a board). mero-bot
/// keys the agent's writes with the same list: change both or neither.
pub const SUBJECT_ARGS: &[&str] = &["issue_id", "doc_id", "thread_id"];

/// The subject key for `id` in `app`'s `context`; `""` with no context, or
/// when the key would not fit.
pub fn subject_key(app: &str, context: &str, id: &str) -> String {
    if app.is_empty() || context.is_empty() {
        return String::new();
    }
    let key = if id.is_empty() {
        format!("{app}:{context}")
    } else {
        format!("{app}:{context}:{id}")
    };
    if key.len() > MAX_KEY {
        String::new()
    } else {
        key
    }
}

/// What a notification is about: the thing its reply goes to. One you cannot
/// answer from the feed has none, and starts a chain of its own.
fn reply_subject(app: &str, context: &str, reply_call: &str) -> String {
    let Ok(serde_json::Value::Object(call)) = serde_json::from_str::<serde_json::Value>(reply_call)
    else {
        return String::new();
    };
    let args = call.get("args").and_then(|a| a.as_object());
    let id = SUBJECT_ARGS
        .iter()
        .find_map(|k| {
            args.and_then(|a| a.get(*k))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("");
    subject_key(app, context, id)
}

/// When an agent last said it was running, by its name.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Presence {
    pub seen_at: u64,
}

/// A folder an agent may use on its computer: an absolute path, or one under
/// `~`, and whether it may write there too.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
pub struct Folder {
    pub path: String,
    pub write: bool,
}

/// What you let one agent reach on its computer, beyond your Calimero apps:
/// these folders, a shell, the web. Yours to set (`set_access`); the agent's
/// runtime enforces it before any tool runs, and an agent with none set keeps
/// its runtime's default.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Access {
    /// At most [`MAX_FOLDERS`]; each `setAccess` replaces them all.
    pub folders: Vec<Folder>,
    pub shell: bool,
    pub web: bool,
    pub updated_at: u64,
}

/// One agent profile an agent runs, as it reports it: which mode or route
/// it serves, its model, whether its model is attested, and what it can reach
/// besides your Calimero apps.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
pub struct ReachLine {
    /// What it runs: `default`, or the kind of work a profile is routed to.
    pub serves: String,
    pub profile: String,
    pub model: String,
    pub attested: bool,
    pub folders: Vec<Folder>,
    pub shell: bool,
    pub web: bool,
}

/// What one agent reported it can reach, latest report wins.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reach {
    /// At most [`MAX_REACH`]; each report replaces them all.
    pub lines: Vec<ReachLine>,
    pub at: u64,
}

/// What you let one agent reach, as settings shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct AccessView {
    pub agent: String,
    pub folders: Vec<Folder>,
    pub shell: bool,
    pub web: bool,
    pub updated_at: u64,
}

/// Which agent works in one app, as settings shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct AssignmentView {
    pub app: String,
    pub agent: String,
    pub updated_at: u64,
}

/// What one agent reported it can reach, as settings shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct ReachView {
    pub agent: String,
    pub lines: Vec<ReachLine>,
    pub at: u64,
}

/// What your agent is doing right now for one of your messages: its latest
/// step, replaced by the next one. Kept beside the message by id, never in its
/// history, so a long turn adds no rows.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Progress {
    pub doing: String,
    pub at: u64,
}

/// One step of your agent's turn on a message of yours: a tool it ran, a file
/// it edited, a write it made. Shown in the message's work block, never as a
/// row of its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct TurnStep {
    /// The agent's own id for the step, unique within the turn.
    pub id: String,
    /// What it is doing, in words: "Editing ChatView.tsx", "Running the tests".
    pub title: String,
    /// `running`, `waiting` (on your approval), `done` or `failed`.
    pub status: String,
    /// When the step started.
    pub at: u64,
}

/// Your agent's turn on one of your messages, as it goes: its steps, and the
/// answer it has written so far. Kept beside the message by id and replaced
/// whole by each report, so a long turn adds no rows.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Work {
    /// At most [`MAX_HISTORY`]; each `agentWork` report replaces them all.
    pub steps: Vec<TurnStep>,
    /// The answer so far, while the agent writes it; `""` before it starts.
    pub draft: String,
    pub at: u64,
}

/// You asked your agent to stop working on one of your messages.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StopRequest {
    pub at: u64,
}

/// A question that a newer one in its chain replaced: your agent asked
/// again, or an app sent a new question, before you answered this one. Kept
/// beside the row by its id. Its buttons go; an answer that still reaches it
/// goes to your agent marked as answering an old question.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Superseded {
    /// The newer question's id.
    pub by: String,
    pub at: u64,
}

/// One of your standing rules: a short line your agent keeps to on every
/// turn ("Never push to main", "Answer in English"). Only you add or remove
/// one; removing keeps the row with `removed`, so the latest decision wins on
/// every device.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Rule {
    pub text: String,
    pub created_at: u64,
    pub removed: bool,
    pub updated_at: u64,
}

/// The question of your agent's that one of your messages answers, when you
/// answered it from its buttons. Kept beside your message by its id.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Answers {
    pub ask: String,
}

/// Which agent session is working on a chain, until when. A session claims a
/// chain before it starts a turn there, renews the lease while it works, and
/// releases it at the end; another session is refused the chain until then,
/// or until the lease runs out (the session died). Kept by chain id.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Lease {
    /// The session's own id: unique per running agent process.
    pub session: String,
    /// Who it is, in words: "mero-bot@studio".
    pub agent: String,
    /// When this session took the chain; kept while it renews.
    pub claimed_at: u64,
    /// When the lease runs out; 0 once released.
    pub expires_at: u64,
    pub updated_at: u64,
}

/// A standing rule for one agent only ("Reply in one paragraph" for your
/// phone's agent): it goes into that agent's turns after your general rules,
/// which every agent keeps. Only you add or remove one; removing keeps the
/// row with `removed`, like [`Rule`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentRule {
    /// The agent's name, as it reports in: "mero-bot@studio".
    pub agent: String,
    pub text: String,
    pub created_at: u64,
    pub removed: bool,
    pub updated_at: u64,
}

/// A rule your agent suggested after you corrected it. It changes nothing
/// until you approve it, which adds it as your own rule.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleProposal {
    pub text: String,
    /// Why your agent suggests it: the correction that led to it.
    pub why: String,
    /// The chain where you corrected it, or `""`.
    pub chain: String,
    /// [`RULE_PROPOSED`], [`RULE_APPROVED`] or [`RULE_DISMISSED`].
    pub status: String,
    pub created_at: u64,
    pub updated_at: u64,
}

// ── Inputs and views ─────────────────────────────────────────────────────────

/// What the agent reports for one action.
#[derive(Debug, Clone, Serialize, Deserialize, AbiType)]
pub struct ActionInput {
    /// Short app key, e.g. `chat`, `sign`, `crm`. Policies are keyed by it.
    pub app: String,
    pub source_context: String,
    pub source_label: String,
    pub method: String,
    /// One of the guard categories, or empty for none.
    pub category: String,
    pub writes: bool,
    pub undoable: bool,
    pub title: String,
    pub body: String,
    pub why: String,
    /// `proposed`, `done` or `failed`.
    pub outcome: String,
    pub intent_hash: String,
    pub executor: String,
    /// What went wrong, for a `failed` outcome.
    pub note: String,
    /// The chain this continues: the id of the row that led to it (a
    /// notification, or an earlier action). Empty starts a chain of its own.
    pub chain: String,
    /// For a proposal: how you resolve it, beyond approve or decline. A
    /// `choose` lets you approve with one of the options; a `reply` lets you
    /// edit the agent's draft before it goes.
    pub ask: Ask,
    /// For an outcome: the id of a proposal in the same app you approved with
    /// "Allow for this session" (see [`SESSION_GRANT`]) in the last 12 hours.
    /// Under the app's Ask mode, it is recorded without a breach. Older agents
    /// omit it.
    #[serde(default)]
    pub grant: String,
    /// What it touched in the app, as [`subject_key`] makes it (`""` for
    /// nothing in particular). A notification about the same thing, with no
    /// chain of its own, joins this action's chain. Older agents omit it.
    #[serde(default)]
    pub subject: String,
    /// For a draft you send yourself: the call that sends it in its app,
    /// `{"method": ..., "args": {...}}`, where `"=answer"` in an arg is your
    /// edit of the draft. Your client makes it as you when you approve; the
    /// agent never does. Only on a proposal. See `members.rs`.
    #[serde(default)]
    pub send_call: String,
}

/// What your client saw for one notification.
#[derive(Debug, Clone, Serialize, Deserialize, AbiType)]
pub struct NotificationInput {
    /// Stable for the same event on every device, e.g.
    /// `<context>:<root hash>:<index>`.
    pub key: String,
    pub app: String,
    pub source_context: String,
    pub source_label: String,
    pub from: String,
    pub title: String,
    pub body: String,
    pub event: String,
    pub needs_you: bool,
    /// Empty starts a chain of its own, which is usual for a notification.
    pub chain: String,
    /// How to answer it from the feed, if it can be.
    pub ask: Ask,
    /// What a lens made of it: one of [`ITEM_TYPES`]. Older clients omit these.
    #[serde(default)]
    pub item_type: String,
    /// The type's fields, a JSON object.
    #[serde(default)]
    pub fields: String,
    /// The call that answers it in its app, a JSON object; see [`Typed`].
    #[serde(default)]
    pub reply_call: String,
}

/// The rules' answer for one prospective action.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
pub struct Verdict {
    /// `act`, `ask` or `refuse`.
    pub decision: String,
    pub reason: String,
}

/// One row of the feed. Actions and notifications share it so a client renders
/// one list; a field that does not apply to the row's kind is empty.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct FeedItem {
    pub id: String,
    pub kind: String,
    /// The chain it belongs to, how many rows the chain has, and when anything
    /// in it last happened (what the feed is ordered and paged by).
    pub chain: String,
    pub chain_len: u32,
    pub chain_at: u64,
    pub app: String,
    pub source_context: String,
    pub source_label: String,
    pub title: String,
    pub body: String,
    pub at: u64,
    pub needs_you: bool,
    /// A notification that needed you until you answered it or marked it read.
    pub settled_by_you: bool,
    /// The current status and its note: an action's (`pending` … `done`) or a
    /// notification's (`received`, `answered`, `delivered`, `failed`).
    pub status: String,
    pub status_at: u64,
    pub note: String,
    pub ask: Ask,
    /// Every step, oldest first.
    pub history: Vec<Step>,
    // ── actions ──
    pub method: String,
    pub category: String,
    pub why: String,
    pub intent_hash: String,
    pub executor: String,
    pub undoable: bool,
    pub breach: String,
    /// When you kept an action the agent took without asking; 0 if not.
    pub reviewed_at: u64,
    // ── notifications and messages ──
    /// Who sent a notification; for a message, [`FROM_YOU`] or [`FROM_AGENT`].
    pub from: String,
    pub event: String,
    pub seen: bool,
    // ── messages ──
    /// The message of yours an agent message answers.
    pub reply_to: String,
    // ── typed notifications ──
    /// One of [`ITEM_TYPES`]; `""` for an untyped row.
    pub item_type: String,
    /// The type's fields, a JSON object, or `""`.
    pub fields: String,
    /// The call that answers it in its app, or `""`; see [`Typed`].
    pub reply_call: String,
    // ── a message your agent is working on ──
    /// Its latest step while the message is `thinking` ("Editing ChatView.tsx"), or `""`.
    #[serde(default)]
    pub doing: String,
    /// When that step started; 0 with no step.
    #[serde(default)]
    pub doing_at: u64,
    // ── messages with images ──
    /// Images on a message of yours; empty for every other row.
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    // ── your agent's turn on a message of yours ──
    /// What your agent did for it, step by step; empty for every other row.
    #[serde(default)]
    pub steps: Vec<TurnStep>,
    /// The answer your agent has written so far, while the message is `thinking`; `""` otherwise.
    #[serde(default)]
    pub draft: String,
    /// When you asked your agent to stop working on it; 0 if you did not.
    #[serde(default)]
    pub stop_at: u64,
    // ── messages with a headline ──
    /// The headline the message was written with, which is also its `title`;
    /// `""` when it has none, and for every other row. Without one, `title`
    /// is the message's first line and a client may derive a shorter one.
    #[serde(default)]
    pub headline: String,
    // ── which agent a message of yours is for ──
    /// On a message of yours sent with a mode: `private` or `public` (see
    /// [`MESSAGE_MODES`]). `""` when it was sent without one, and for every
    /// other row; your agent's runtime then decides, usually by the chain's
    /// last message that had one.
    #[serde(default)]
    pub mode: String,
    // ── questions a newer one replaced ──
    /// On a question (your agent's, or a notification's) that a newer one in
    /// its chain replaced before you answered it: the newer one's id. Its
    /// buttons are gone. `""` otherwise.
    #[serde(default)]
    pub superseded_by: String,
    /// On a message of yours sent from a question's buttons: that question's
    /// id. `""` otherwise.
    #[serde(default)]
    pub answers: String,
    /// Whether the question it answers had been replaced by a newer one: your
    /// agent confirms against where things stand now before acting on it.
    #[serde(default)]
    pub answers_superseded: bool,
    // ── who is on the chain ──
    /// On a message: the agent whose session holds its chain right now
    /// ("mero-bot@studio"), or `""` when nobody does.
    #[serde(default)]
    pub held_by: String,
    /// Since when that session has held the chain; 0 when nobody does.
    #[serde(default)]
    pub held_since: u64,
    // ── what it is about ──
    /// On an action, what it touched; on a notification, what its reply goes
    /// to; see [`subject_key`]. `""` for nothing in particular.
    #[serde(default)]
    pub subject: String,
    // ── who really wrote it ──
    /// On a message of yours or an app's notification that an agent wrote: its
    /// name, or [`YOUR_KEY`] for one that works with an API key of yours. `""`
    /// when it is from who it says, and for every other row.
    #[serde(default)]
    pub by: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
pub struct FeedCounts {
    pub all: u32,
    pub agent: u32,
    pub notifications: u32,
    pub needs_you: u32,
    /// Chains put away right now (shown only by the `archived` filter).
    pub archived: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
pub struct AppCount {
    pub app: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct FeedPage {
    pub items: Vec<FeedItem>,
    /// Counts over the whole feed (muted apps excluded), not just this page,
    /// so the filter tabs stay right while paging.
    pub counts: FeedCounts,
    pub apps: Vec<AppCount>,
    /// Pass as `before` for the next page; 0 when there is none.
    pub next_before: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
pub struct PolicyView {
    pub app: String,
    pub agent: String,
    pub notifications: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
pub struct GuardView {
    pub category: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct LensView {
    pub app: String,
    pub application_id: String,
    pub spec: String,
    pub summary: String,
    pub status: String,
    pub updated_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
pub struct SettingsView {
    pub owner: String,
    pub paused: bool,
    pub policies: Vec<PolicyView>,
    pub guards: Vec<GuardView>,
    /// Every agent that has reported in, most recent first.
    pub agents: Vec<AgentView>,
    /// Your standing rules, oldest first: your agent keeps to each on every turn.
    #[serde(default)]
    pub rules: Vec<RuleView>,
    /// Rules your agent suggested that wait for you, newest first.
    #[serde(default)]
    pub rule_proposals: Vec<RuleProposalView>,
    /// The modes a client offers beside Send. Always empty: which agent takes
    /// your work is set per app (`assignments`). A `mode` argument is still
    /// taken and kept, for clients made before assignments.
    #[serde(default)]
    pub message_modes: Vec<String>,
    /// What you let each agent reach on its computer, by agent name. An agent
    /// with no entry keeps its runtime's default.
    #[serde(default)]
    pub access: Vec<AccessView>,
    /// What each agent last reported it can reach, by agent name.
    #[serde(default)]
    pub reach: Vec<ReachView>,
    /// Which agent works in each app you assigned, by app. An app with none
    /// is your default agent's. Absent on a feed made before assignments.
    #[serde(default)]
    pub assignments: Vec<AssignmentView>,
    /// Your rules for one agent only, by agent then oldest first. Each agent
    /// keeps `rules` and then its own. Absent on a feed made before them.
    #[serde(default)]
    pub agent_rules: Vec<AgentRuleView>,
    /// Actions you set apart from their app's mode, by app then action.
    /// Absent on a feed made before actions.
    #[serde(default)]
    pub action_modes: Vec<ActionModeView>,
    /// Agents with accounts of their own you added, by name. Absent on a feed
    /// made before them.
    #[serde(default)]
    pub agent_accounts: Vec<AgentAccountView>,
}

/// One of your standing rules, as settings shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct RuleView {
    pub id: String,
    pub text: String,
    pub created_at: u64,
}

/// One of your rules for one agent, as settings shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct AgentRuleView {
    pub id: String,
    pub agent: String,
    pub text: String,
    pub created_at: u64,
}

/// A rule your agent suggested, as settings shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct RuleProposalView {
    pub id: String,
    pub text: String,
    pub why: String,
    pub chain: String,
    pub status: String,
    pub created_at: u64,
}

/// A session's lease on a chain, as [`Hyperfeed::claim_chain`] returns it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct LeaseView {
    pub chain: String,
    pub session: String,
    pub agent: String,
    pub claimed_at: u64,
    /// 0 once released.
    pub expires_at: u64,
}

/// An agent and when it last said it was running (ms).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct AgentView {
    pub name: String,
    pub seen_at: u64,
}

// ── State ────────────────────────────────────────────────────────────────────

#[app::state(version = 1)]
pub struct Hyperfeed {
    actions: Map<Action>,
    notifications: Map<Notification>,
    policies: Map<Policy>,
    guards: Map<Guard>,
    agent: Map<AgentState>,
    messages: Map<Message>,
    /// What a lens made of a notification, by the notification's id.
    typed: Map<Typed>,
    /// How each app version's events become feed items, by `<app>@<application id>`.
    lenses: Map<Lens>,
    /// What your agent can do in each app version, by `<app>@<application id>`.
    /// See [`actions`].
    action_sets: Map<ActionSet>,
    /// Your setting for each action apart from its app, by `<app>/<action id>`.
    action_rules: Map<ActionRule>,
    /// Chains you put away, by chain id.
    archived: Map<Archived>,
    /// Agents that report in, by name.
    presence: Map<Presence>,
    /// What your agent asked you, by its message's id.
    asks: Map<Asked>,
    /// Your agent's latest step on each message it is working on, by message id.
    progress: Map<Progress>,
    /// Images on your messages, by the message's id.
    attachments: Map<Attachments>,
    /// The files of images on your messages, by file id: what keeps their bytes.
    images: Map<BlobRef>,
    /// Images sent with [`Hyperfeed::image`] that no message names yet, by file id.
    pending_images: Map<BlobRef>,
    /// Your agent's turn on each of your messages it worked on, by message id.
    work: Map<Work>,
    /// Your requests to stop a turn, by message id.
    stops: Map<StopRequest>,
    /// Headlines of messages written with one, by the message's id.
    headlines: Map<Headline>,
    /// Which agent each of your messages sent with a mode is for, by the message's id.
    modes: Map<MessageMode>,
    /// What you let each agent reach on its computer, by agent name.
    access: Map<Access>,
    /// What each agent last reported it can reach, by agent name.
    reach: Map<Reach>,
    /// Questions a newer one in their chain replaced, by the question's id.
    superseded: Map<Superseded>,
    /// The question each of your messages sent from its buttons answers, by
    /// your message's id.
    answers: Map<Answers>,
    /// Which agent session works on each chain, by chain id.
    leases: Map<Lease>,
    /// "When X, do Y", polled by your agent's runtime, by id. See [`watches`].
    watches: Map<Watch>,

    /// Your standing rules, by id.
    rules: Map<Rule>,
    /// Rules your agent suggested, by id.
    rule_proposals: Map<RuleProposal>,
    /// Where each task stands, as your agent last wrote it, by chain id.
    checkpoints: Map<Checkpoint>,
    /// The PRs your tasks link to, as your agent's runtime last saw them on
    /// GitHub, by `owner/name#number`. See [`prs`].
    prs: Map<PrSeen>,
    /// Your agent's query cache: what it read, by a hash of where, which tool
    /// and its arguments. See [`memo`].
    memos: Map<Memo>,
    /// What each action touched, by the action's id.
    action_subjects: Map<Subject>,
    /// The chain that last touched each subject, by its key.
    subject_chains: Map<Subject>,
    /// Each task's links, by `<chain>|<subject>`. See [`links`].
    links: Map<Link>,
    /// Devices to push to, by endpoint. See [`push`].
    push_devices: Map<PushDevice>,
    /// The runtime's VAPID public key, under `vapid`.
    push_keys: Map<PushKey>,
    /// Which agent works in each app, by app key. See [`Assignment`].
    assignments: Map<Assignment>,
    /// Your rules for one agent only, by id. See [`AgentRule`].
    agent_rules: Map<AgentRule>,
    /// Agents with accounts of their own that you added, by account. See [`members`].
    agent_accounts: Map<AgentAccount>,
    /// The call that sends each draft for you to send, by the action's id.
    sends: Map<SendCall>,
    /// Each task told as one card, as your agent last wrote it, by chain id.
    /// See [`brief`].
    situations: Map<Situation>,
    /// Proposals that go ahead at a set time unless you stop them, by the
    /// action's id. See [`brief`].
    autoruns: Map<Autorun>,
    /// The app instances that send this feed what needs you, by app id. See [`connections`].
    connections: Map<Connection>,
    /// The code each kind of app connects with, by app key.
    connect_codes: Map<ConnectCode>,
    /// The kinds of app you turned off, by app key, and when.
    apps_off: Map<u64>,
    /// Whether the model works for this feed, under `main`. See [`ai`].
    ai: Map<AiState>,
    /// The chains it is working on, by chain id.
    ai_jobs: Map<AiJob>,
    /// What it was asked, by Confidential Inference's request id.
    ai_requests: Map<AiRequest>,
    /// What each chain holds, by chain id. See [`index`].
    chains: Map<Vec<Brief>>,
    /// How far that index is, under `main`.
    index_state: Map<IndexState>,
    /// The agent that wrote a message or a notification that would otherwise
    /// read as yours or the app's, by the row's id.
    authors: Map<String>,
}

/// Every event is a nudge to re-read the feed; none carries the row itself.
#[app::event]
pub enum Event {
    /// Hyperfeed's own thinking changed: re-read `ai`.
    AiChanged,
    ActionRecorded {
        id: String,
        status: String,
    },
    ActionChanged {
        id: String,
        status: String,
    },
    NotificationRecorded {
        id: String,
    },
    NotificationChanged {
        id: String,
        status: String,
    },
    NotificationsSeen {
        count: u32,
    },
    SettingsChanged,
    /// A message in a chain: yours (your agent should answer) or its answer.
    MessagePosted {
        id: String,
        chain: String,
        from: String,
    },
    MessageChanged {
        id: String,
        status: String,
    },
    /// A lens was proposed, approved or turned down: re-read `lenses`.
    LensChanged {
        app: String,
        status: String,
    },
    /// An app's actions were proposed, approved or turned down: re-read
    /// `action_sets`.
    ActionsChanged {
        app: String,
        status: String,
    },
    /// Chains were put away or brought back: re-read the feed.
    ArchiveChanged {
        count: u32,
    },
    /// You asked your agent to stop working on message `id`: it ends the turn
    /// and marks the message failed, "Stopped by you".
    StopRequested {
        id: String,
    },
    /// A watch was set, fired, finished or cancelled: re-read `watches`.
    WatchChanged {
        id: String,
        chain: String,
        status: String,
    },
    /// An agent session took a chain, or let it go: re-read who is on it.
    ChainLeaseChanged {
        chain: String,
    },
    /// Your agent wrote where a task stands: re-read its `checkpoint`.
    CheckpointChanged {
        chain: String,
    },
    /// Your agent's runtime saw a PR change on GitHub (`owner/name#number`):
    /// re-read `prs`.
    PrChanged {
        key: String,
    },
    /// Your agent's runtime wrote or dropped cached reads: re-read `memos`
    /// after the newest `updated_at` you have.
    MemosChanged {
        count: u32,
    },
    /// You cleared your agent's query cache: forget every cached read.
    MemosCleared,
    /// A task's links changed: re-read `links`.
    LinksChanged {
        chain: String,
    },
    /// A device to push to, or the push key, changed: re-read `push_devices`.
    PushChanged,
    /// Your agent wrote or cleared how a task reads as one card: re-read `situations`.
    SituationChanged {
        chain: String,
    },
    /// A proposal's default was set, stopped or went ahead: re-read `autoruns`.
    AutorunChanged {
        id: String,
        status: String,
    },
}

/// What the methods emit, borrowed from what they hold; [`Event`] is what goes
/// on the wire. v1's `Event<'a>`, kept so each emit reads as it did.
pub enum Ev<'a> {
    AiChanged,
    ActionRecorded {
        id: &'a str,
        status: &'a str,
    },
    ActionChanged {
        id: &'a str,
        status: &'a str,
    },
    NotificationRecorded {
        id: &'a str,
    },
    NotificationChanged {
        id: &'a str,
        status: &'a str,
    },
    NotificationsSeen {
        count: u32,
    },
    SettingsChanged,
    MessagePosted {
        id: &'a str,
        chain: &'a str,
        from: &'a str,
    },
    MessageChanged {
        id: &'a str,
        status: &'a str,
    },
    LensChanged {
        app: &'a str,
        status: &'a str,
    },
    ActionsChanged {
        app: &'a str,
        status: &'a str,
    },
    ArchiveChanged {
        count: u32,
    },
    StopRequested {
        id: &'a str,
    },
    WatchChanged {
        id: &'a str,
        chain: &'a str,
        status: &'a str,
    },
    ChainLeaseChanged {
        chain: &'a str,
    },
    CheckpointChanged {
        chain: &'a str,
    },
    PrChanged {
        key: &'a str,
    },
    MemosChanged {
        count: u32,
    },
    MemosCleared,
    LinksChanged {
        chain: &'a str,
    },
    PushChanged,
    SituationChanged {
        chain: &'a str,
    },
    AutorunChanged {
        id: &'a str,
        status: &'a str,
    },
}

impl From<Ev<'_>> for Event {
    fn from(e: Ev<'_>) -> Self {
        match e {
            Ev::ActionRecorded { id, status } => Event::ActionRecorded {
                id: id.to_owned(),
                status: status.to_owned(),
            },
            Ev::ActionChanged { id, status } => Event::ActionChanged {
                id: id.to_owned(),
                status: status.to_owned(),
            },
            Ev::NotificationRecorded { id } => Event::NotificationRecorded { id: id.to_owned() },
            Ev::NotificationChanged { id, status } => Event::NotificationChanged {
                id: id.to_owned(),
                status: status.to_owned(),
            },
            Ev::NotificationsSeen { count } => Event::NotificationsSeen { count },
            Ev::AiChanged => Event::AiChanged,
            Ev::SettingsChanged => Event::SettingsChanged,
            Ev::MessagePosted { id, chain, from } => Event::MessagePosted {
                id: id.to_owned(),
                chain: chain.to_owned(),
                from: from.to_owned(),
            },
            Ev::MessageChanged { id, status } => Event::MessageChanged {
                id: id.to_owned(),
                status: status.to_owned(),
            },
            Ev::LensChanged { app, status } => Event::LensChanged {
                app: app.to_owned(),
                status: status.to_owned(),
            },
            Ev::ActionsChanged { app, status } => Event::ActionsChanged {
                app: app.to_owned(),
                status: status.to_owned(),
            },
            Ev::ArchiveChanged { count } => Event::ArchiveChanged { count },
            Ev::StopRequested { id } => Event::StopRequested { id: id.to_owned() },
            Ev::WatchChanged { id, chain, status } => Event::WatchChanged {
                id: id.to_owned(),
                chain: chain.to_owned(),
                status: status.to_owned(),
            },
            Ev::ChainLeaseChanged { chain } => Event::ChainLeaseChanged {
                chain: chain.to_owned(),
            },
            Ev::CheckpointChanged { chain } => Event::CheckpointChanged {
                chain: chain.to_owned(),
            },
            Ev::PrChanged { key } => Event::PrChanged {
                key: key.to_owned(),
            },
            Ev::MemosChanged { count } => Event::MemosChanged { count },
            Ev::MemosCleared => Event::MemosCleared,
            Ev::LinksChanged { chain } => Event::LinksChanged {
                chain: chain.to_owned(),
            },
            Ev::PushChanged => Event::PushChanged,
            Ev::SituationChanged { chain } => Event::SituationChanged {
                chain: chain.to_owned(),
            },
            Ev::AutorunChanged { id, status } => Event::AutorunChanged {
                id: id.to_owned(),
                status: status.to_owned(),
            },
        }
    }
}

/// A refused call: `422 APP_ERROR` with `{ code, fields: { message } }`. v1
/// failed with the same message as a plain string.
#[app::error]
pub enum Error {
    /// An argument the feed does not take, or a rule the call would break.
    Invalid { message: String },
    /// Not yours to make: only the owner decides, an agent you added makes the
    /// agent's side and speaks only as itself.
    Forbidden { message: String },
}

// ── Logic ────────────────────────────────────────────────────────────────────

#[app::logic]
impl Hyperfeed {
    /// No arguments: the frontend's context-creation flow sends `{}`. The
    /// creator owns the feed.
    /// No arguments. The account that creates the feed owns it
    /// (`env::app_owner()`); nothing is stored until something happens.
    #[app::init]
    pub fn init() -> app::Result<Self> {
        // Best effort: `ai` says it again if this did not land.
        ai::allow_model();
        let mut feed = Self::load();
        feed.index_start()?;
        Ok(feed)
    }

    // ── helpers ──────────────────────────────────────────────────────────────

    /// The calling account: the account itself, or the account an API key
    /// acts for. Anything else (the platform, another app) is `""`, which is
    /// never the owner nor an agent you added.
    pub(crate) fn caller() -> String {
        match env::caller() {
            Caller::Account(account) | Caller::ApiKey { account, .. } => account,
            _ => String::new(),
        }
    }

    /// You, signed in. An API key of yours is your agent (see
    /// [`Self::require_agent`]): it never decides for you.
    fn require_owner(&self) -> app::Result<()> {
        match env::caller() {
            Caller::Account(account) if account == env::app_owner() => Ok(()),
            Caller::ApiKey { account, .. } if account == env::app_owner() => Err(forbidden(
                "an API key works as your agent and cannot decide for you: sign in to do this",
            )),
            _ => Err(forbidden("only the feed's owner can write to it")),
        }
    }

    /// Whoever may see the feed: you, your keys and the agents you added. Not
    /// everyone the app instance reaches, which may be the whole organization.
    fn require_reader(&self) -> app::Result<()> {
        match self.require_agent() {
            Ok(_) => Ok(()),
            Err(_) => Err(forbidden(
                "only the feed's owner, or an agent they added, can read it",
            )),
        }
    }

    fn fresh_id() -> String {
        // Seeded per logged run: every replica of the log mints the same id.
        env::random_bytes(16)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    fn check_len(field: &str, value: &str, max: usize, required: bool) -> app::Result<()> {
        if required && value.trim().is_empty() {
            return Err(invalid(format!("{field} must not be empty")));
        }
        if value.len() > max {
            return Err(invalid(format!(
                "{field} is {} bytes, limit is {max}",
                value.len()
            )));
        }
        Ok(())
    }

    fn check_one_of(field: &str, value: &str, allowed: &[&str]) -> app::Result<()> {
        if allowed.contains(&value) {
            Ok(())
        } else {
            Err(invalid(format!(
                "{field} must be one of {}, got {value:?}",
                allowed.join(", ")
            )))
        }
    }

    /// App keys are policy keys, shown as labels, so they stay short and plain.
    /// A typed notification's parts: a known type, and JSON objects within
    /// their limits. The contract does not read the JSON beyond its shape; the
    /// lens that wrote it and the client that renders it agree on the rest.
    fn check_typed(item_type: &str, fields: &str, reply_call: &str) -> app::Result<()> {
        Self::check_one_of("item_type", item_type, ITEM_TYPES)?;
        Self::check_len("fields", fields, MAX_FIELDS, false)?;
        Self::check_len("reply_call", reply_call, MAX_FIELDS, false)?;
        if item_type.is_empty() && !(fields.is_empty() && reply_call.is_empty()) {
            return Err(invalid("fields and reply_call need an item_type"));
        }
        if !fields.is_empty() {
            Self::check_json_object("fields", fields)?;
        }
        if !reply_call.is_empty() {
            let call = Self::check_json_object("reply_call", reply_call)?;
            let method = call.get("method").and_then(|m| m.as_str()).unwrap_or("");
            if method.is_empty() || !call.get("args").is_some_and(|a| a.is_object()) {
                return Err(invalid(
                    "reply_call must be {\"method\": \"…\", \"args\": {…}}",
                ));
            }
        }
        Ok(())
    }

    fn check_json_object(
        field: &str,
        value: &str,
    ) -> app::Result<serde_json::Map<String, serde_json::Value>> {
        match serde_json::from_str::<serde_json::Value>(value) {
            Ok(serde_json::Value::Object(map)) => Ok(map),
            _ => Err(invalid(format!("{field} must be a JSON object"))),
        }
    }

    fn check_app(app: &str) -> app::Result<()> {
        Self::check_len("app", app, MAX_APP, true)?;
        if app
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.')
        {
            Ok(())
        } else {
            Err(invalid(format!(
                "app must be lowercase letters, digits, '-' or '.', got {app:?}"
            )))
        }
    }

    fn check_category(category: &str) -> app::Result<()> {
        if category.is_empty() || GUARDS.iter().any(|(name, _)| *name == category) {
            Ok(())
        } else {
            let names: Vec<&str> = GUARDS.iter().map(|(name, _)| *name).collect();
            Err(invalid(format!(
                "category must be empty or one of {}, got {category:?}",
                names.join(", ")
            )))
        }
    }

    fn policy_for(&self, app: &str) -> app::Result<PolicyView> {
        Ok(match self.policies.get(app)? {
            Some(p) => PolicyView {
                app: p.app.clone(),
                agent: p.agent.clone(),
                notifications: p.notifications.clone(),
            },
            None => PolicyView {
                app: app.to_owned(),
                agent: DEFAULT_AGENT_MODE.to_owned(),
                notifications: DEFAULT_NOTIFICATION_MODE.to_owned(),
            },
        })
    }

    fn guard_on(&self, category: &str) -> app::Result<bool> {
        if category.is_empty() {
            return Ok(false);
        }
        if let Some(g) = self.guards.get(category)? {
            return Ok(g.enabled);
        }
        Ok(GUARDS
            .iter()
            .find(|(name, _)| *name == category)
            .is_some_and(|(_, on)| *on))
    }

    fn is_paused(&self) -> app::Result<bool> {
        Ok(self.agent.get("main")?.is_some_and(|a| a.paused))
    }

    /// The rules' answer for a call the app's actions resolved: the app's
    /// mode, then the pause, your guards and your setting for the action.
    fn verdict_for(&self, app: &str, call: &actions::Resolved) -> app::Result<Verdict> {
        let policy = self.policy_for(app)?;
        let answer = |decision: &str, reason: String| Verdict {
            decision: decision.to_owned(),
            reason,
        };
        let label = call.action.as_ref().map(|a| a.label.as_str());
        if policy.agent == "off" {
            return Ok(answer("refuse", format!("your agent is off in {app}")));
        }
        if let (Some(label), "off") = (label, call.mode.as_str()) {
            return Ok(answer(
                "refuse",
                format!("you turned off \"{label}\" in {app}"),
            ));
        }
        // A guard covers reads too: "Reading a secret" is about nothing else.
        if !call.writes && self.guard_on(&call.category)? {
            return Ok(answer(
                "ask",
                format!("\"{}\" always needs you", call.category),
            ));
        }
        if !call.writes {
            return Ok(answer("act", format!("reading in {app} is allowed")));
        }
        if policy.agent == "read" {
            return Ok(answer(
                "refuse",
                format!("your agent may only read in {app}"),
            ));
        }
        if self.is_paused()? {
            return Ok(answer("ask", "your agent is paused".to_owned()));
        }
        if self.guard_on(&call.category)? {
            return Ok(answer(
                "ask",
                format!("\"{}\" always needs you", call.category),
            ));
        }
        if call.uncovered {
            return Ok(answer(
                "ask",
                format!("this isn't one of {app}'s actions yet"),
            ));
        }
        match (label, call.mode.as_str()) {
            (Some(label), "ask") => {
                return Ok(answer("ask", format!("\"{label}\" asks first in {app}")))
            }
            (Some(label), "act") => {
                return Ok(answer(
                    "act",
                    format!("you let your agent \"{label}\" in {app}"),
                ))
            }
            _ => {}
        }
        if policy.agent == "ask" {
            return Ok(answer("ask", format!("your agent asks first in {app}")));
        }
        Ok(answer("act", format!("your agent may act in {app}")))
    }

    /// Whether `grant` lets an outcome in `app` stand without asking: only
    /// the app's mode, or your setting for the action, asked for you (not a
    /// pause, a guard or a method no action names), and `grant` is a proposal
    /// in that app, for the same action when the app has actions, that you
    /// allowed for the session within [`GRANT_WINDOW_MS`].
    fn granted(
        &self,
        grant: &str,
        app: &str,
        call: &actions::Resolved,
        now: u64,
    ) -> app::Result<bool> {
        if grant.is_empty()
            || self.policy_for(app)?.agent == "off"
            || call.mode == "off"
            || call.uncovered
            || self.is_paused()?
            || self.guard_on(&call.category)?
        {
            return Ok(false);
        }
        let Some(proposal) = self.actions.get(grant)? else {
            return Ok(false);
        };
        // It went ahead on its own: its note is your agent's draft, not your answer.
        if self.autoruns.get(grant)?.is_some_and(|a| a.fired_at > 0) {
            return Ok(false);
        }
        let action = call.action.as_ref().map(|a| a.id.clone());
        if action.is_some() && self.action_of(app, &proposal.method)? != action {
            return Ok(false);
        }
        Ok(proposal.app == app
            && proposal.history.iter().any(|s| {
                s.status == STATUS_APPROVED
                    && s.note == SESSION_GRANT
                    && now.saturating_sub(s.at) <= GRANT_WINDOW_MS
            }))
    }

    fn action_needs_you(a: &Action) -> bool {
        matches!(
            current(&a.history).status.as_str(),
            STATUS_PENDING | STATUS_FAILED
        ) || (!a.breach.is_empty() && !a.reviewed)
    }

    /// An ask makes a notification need you until it is answered (or its
    /// delivery failed); without one, a flagged notification needs you until
    /// you have seen it.
    fn notification_needs_you(n: &Notification) -> bool {
        let status = current(&n.history).status.as_str();
        if !n.ask.kind.is_empty() {
            return matches!(status, STATUS_RECEIVED | STATUS_FAILED);
        }
        n.needs_you && !n.seen
    }

    /// It needed you, and you answered it (or, with nothing to answer, saw it).
    fn notification_settled_by_you(n: &Notification) -> bool {
        if !n.ask.kind.is_empty() {
            return matches!(
                current(&n.history).status.as_str(),
                STATUS_ANSWERED | STATUS_DELIVERED
            );
        }
        n.needs_you && n.seen
    }

    fn action_item(a: &Action) -> FeedItem {
        let now = current(&a.history);
        FeedItem {
            id: a.id.clone(),
            kind: KIND_ACTION.to_owned(),
            chain: a.chain.clone(),
            chain_len: 1,
            chain_at: now.at,
            app: a.app.clone(),
            source_context: a.source_context.clone(),
            source_label: a.source_label.clone(),
            title: a.title.clone(),
            body: a.body.clone(),
            at: a.created_at,
            needs_you: Self::action_needs_you(a),
            settled_by_you: false,
            status: now.status.clone(),
            status_at: now.at,
            note: now.note.clone(),
            ask: a.ask.clone(),
            history: a.history.clone(),
            method: a.method.clone(),
            category: a.category.clone(),
            why: a.why.clone(),
            intent_hash: a.intent_hash.clone(),
            executor: a.executor.clone(),
            undoable: a.undoable,
            breach: if a.reviewed {
                String::new()
            } else {
                a.breach.clone()
            },
            reviewed_at: a.reviewed_at,
            from: String::new(),
            event: String::new(),
            seen: true,
            reply_to: String::new(),
            item_type: String::new(),
            fields: String::new(),
            reply_call: String::new(),
            doing: String::new(),
            doing_at: 0,
            attachments: Vec::new(),
            steps: Vec::new(),
            draft: String::new(),
            stop_at: 0,
            headline: String::new(),
            mode: String::new(),
            superseded_by: String::new(),
            answers: String::new(),
            answers_superseded: false,
            held_by: String::new(),
            held_since: 0,
            subject: String::new(),
            by: String::new(),
        }
    }

    /// An action as a row, with what it touched.
    fn action_row(&self, a: &Action) -> app::Result<FeedItem> {
        let mut item = Self::action_item(a);
        if let Some(call) = self.send_call_of(&a.id)? {
            item.reply_call = call;
        }
        if let Some(s) = self.action_subjects.get(&a.id)? {
            item.subject = s.subject.clone();
        }
        Ok(item)
    }

    /// The chain that last touched `subject`, if it is still in your feed: a
    /// chain you put away is not brought back by a notification about it.
    fn chain_for_subject(&self, subject: &str) -> app::Result<Option<String>> {
        if subject.is_empty() {
            return Ok(None);
        }
        let Some(seen) = self.subject_chains.get(subject)?.map(|s| s.chain.clone()) else {
            return Ok(None);
        };
        if self.archived.get(&seen)?.is_some_and(|a| a.archived) {
            return Ok(None);
        }
        Ok(Some(seen))
    }

    /// A notification as a row, with what a lens made of it.
    fn notification_row(&self, n: &Notification) -> app::Result<FeedItem> {
        let typed = self.typed.get(&n.id)?;
        let mut item = Self::notification_item(n, typed.as_ref());
        item.by = self.authors.get(&n.id)?.unwrap_or_default();
        if let Some(s) = self.superseded.get(&n.id)? {
            item.superseded_by = s.by.clone();
            // A replaced question no longer waits on you.
            if item.status == STATUS_RECEIVED {
                item.needs_you = false;
            }
        }
        Ok(item)
    }

    fn notification_item(n: &Notification, typed: Option<&Typed>) -> FeedItem {
        let now = current(&n.history);
        FeedItem {
            id: n.id.clone(),
            kind: KIND_NOTIFICATION.to_owned(),
            chain: n.chain.clone(),
            chain_len: 1,
            // Seeing a notification is not news: it does not move the chain.
            chain_at: now.at,
            app: n.app.clone(),
            source_context: n.source_context.clone(),
            source_label: n.source_label.clone(),
            title: n.title.clone(),
            body: n.body.clone(),
            at: n.created_at,
            needs_you: Self::notification_needs_you(n),
            settled_by_you: Self::notification_settled_by_you(n),
            status: now.status.clone(),
            status_at: now.at,
            note: now.note.clone(),
            ask: n.ask.clone(),
            history: n.history.clone(),
            method: String::new(),
            category: String::new(),
            why: String::new(),
            intent_hash: String::new(),
            executor: String::new(),
            undoable: false,
            breach: String::new(),
            reviewed_at: 0,
            from: n.from.clone(),
            event: n.event.clone(),
            seen: n.seen,
            reply_to: String::new(),
            item_type: typed.map(|t| t.item_type.clone()).unwrap_or_default(),
            fields: typed.map(|t| t.fields.clone()).unwrap_or_default(),
            reply_call: typed.map(|t| t.reply_call.clone()).unwrap_or_default(),
            doing: String::new(),
            doing_at: 0,
            attachments: Vec::new(),
            steps: Vec::new(),
            draft: String::new(),
            stop_at: 0,
            headline: String::new(),
            mode: String::new(),
            superseded_by: String::new(),
            answers: String::new(),
            answers_superseded: false,
            held_by: String::new(),
            held_since: 0,
            subject: typed
                .map(|t| reply_subject(&n.app, &n.source_context, &t.reply_call))
                .unwrap_or_default(),
            by: String::new(),
        }
    }

    /// A message as a row: what your agent asked you on its own message (an
    /// agent's message still `asked` needs you), its latest step while it
    /// works on one of yours, and the images on one of yours.
    fn message_row(&self, m: &Message) -> app::Result<FeedItem> {
        let mut item = Self::message_item(m);
        if let Some(a) = self.asks.get(&m.id)? {
            item.ask = a.ask.clone();
        }
        if m.from == FROM_YOU {
            item.by = self.authors.get(&m.id)?.unwrap_or_default();
        }
        item.needs_you = m.from == FROM_AGENT && item.status == STATUS_ASKED;
        if let Some(s) = self.superseded.get(&m.id)? {
            item.superseded_by = s.by.clone();
            item.needs_you = false;
        }
        if let Some(a) = self.answers.get(&m.id)? {
            item.answers = a.ask.clone();
            item.answers_superseded = self.superseded.get(&a.ask)?.is_some();
        }
        if item.status == STATUS_THINKING {
            if let Some(p) = self.progress.get(&m.id)? {
                item.doing = p.doing.clone();
                item.doing_at = p.at;
            }
        }
        // The steps stay with the message once the turn is over; the draft
        // only while it is written, after which the answer is its own row.
        if let Some(w) = self.work.get(&m.id)? {
            item.steps = w.steps.clone();
            if item.status == STATUS_THINKING {
                item.draft = w.draft.clone();
            }
        }
        if let Some(s) = self.stops.get(&m.id)? {
            item.stop_at = s.at;
        }
        if let Some(l) = self.leases.get(&m.chain)? {
            if l.expires_at > now_ms() {
                item.held_by = l.agent.clone();
                item.held_since = l.claimed_at;
            }
        }
        if let Some(h) = self.headlines.get(&m.id)? {
            item.headline = h.text.clone();
            item.title = h.text.clone();
        }
        if let Some(md) = self.modes.get(&m.id)? {
            item.mode = md.mode.clone();
        }
        if let Some(a) = self.attachments.get(&m.id)? {
            item.attachments = a.items.clone();
            if item.body.is_empty() && item.headline.is_empty() {
                let n = item.attachments.len();
                item.title = if n == 1 {
                    "Sent an image".to_owned()
                } else {
                    format!("Sent {n} images")
                };
            }
        }
        Ok(item)
    }

    /// A message as a row, without what it asks: see [`Self::message_row`].
    fn message_item(m: &Message) -> FeedItem {
        let now = current(&m.history);
        FeedItem {
            id: m.id.clone(),
            kind: KIND_MESSAGE.to_owned(),
            chain: m.chain.clone(),
            chain_len: 1,
            chain_at: now.at,
            app: String::new(),
            source_context: String::new(),
            source_label: String::new(),
            title: headline(&m.text),
            body: m.text.clone(),
            at: m.created_at,
            needs_you: false,
            settled_by_you: false,
            status: now.status.clone(),
            status_at: now.at,
            note: now.note.clone(),
            ask: Ask::default(),
            history: m.history.clone(),
            method: String::new(),
            category: String::new(),
            why: String::new(),
            intent_hash: String::new(),
            executor: String::new(),
            undoable: false,
            breach: String::new(),
            reviewed_at: 0,
            from: m.from.clone(),
            event: String::new(),
            seen: true,
            reply_to: m.reply_to.clone(),
            item_type: String::new(),
            fields: String::new(),
            reply_call: String::new(),
            doing: String::new(),
            doing_at: 0,
            attachments: Vec::new(),
            steps: Vec::new(),
            draft: String::new(),
            stop_at: 0,
            headline: String::new(),
            mode: String::new(),
            superseded_by: String::new(),
            answers: String::new(),
            answers_superseded: false,
            held_by: String::new(),
            held_since: 0,
            subject: String::new(),
            by: String::new(),
        }
    }

    /// Images on a message of yours: files sent with [`Self::image`], of a
    /// type your agent can look at, within their limits.
    fn check_attachments(attachments: &[Attachment]) -> app::Result<()> {
        if attachments.len() > MAX_ATTACHMENTS {
            return Err(invalid(format!(
                "{} attachments, limit is {MAX_ATTACHMENTS}",
                attachments.len()
            )));
        }
        for (i, a) in attachments.iter().enumerate() {
            let at = format!("attachments[{i}]");
            Self::check_len(&format!("{at}.blob_id"), &a.blob_id, MAX_HASH, true)?;
            if !a.blob_id.chars().all(|c| c.is_ascii_alphanumeric()) {
                return Err(invalid(format!("{at}.blob_id must be letters and digits")));
            }
            Self::check_len(&format!("{at}.name"), &a.name, MAX_SHORT, false)?;
            Self::check_one_of(&format!("{at}.mime"), &a.mime, IMAGE_TYPES)?;
            if a.size == 0 || a.size > MAX_IMAGE_BYTES {
                return Err(invalid(format!(
                    "{at}.size is {} bytes, must be 1 to {MAX_IMAGE_BYTES}",
                    a.size
                )));
            }
        }
        Ok(())
    }

    /// The mode a message of yours was sent with, if any: one of
    /// [`MESSAGE_MODES`]. Empty is none, so a client may always send the field.
    fn check_message_mode(mode: Option<String>) -> app::Result<Option<String>> {
        let Some(mode) = mode.filter(|m| !m.is_empty()) else {
            return Ok(None);
        };
        if !MESSAGE_MODES.contains(&mode.as_str()) {
            return Err(invalid(format!(
                "mode must be one of {}, not {mode}",
                MESSAGE_MODES.join(", ")
            )));
        }
        Ok(Some(mode))
    }

    /// A message's text and headline within their limits, and the headline
    /// to keep: `None` for none. A headline is one line of at most
    /// [`MAX_HEADLINE`] characters, and lets the text run to
    /// [`MAX_LONG_MESSAGE`] bytes; without one the text keeps to
    /// [`MAX_MESSAGE`]. An empty headline is no headline, so a caller can
    /// always pass the field.
    fn check_message(
        text: &str,
        headline: Option<String>,
        required: bool,
    ) -> app::Result<Option<String>> {
        let headline = headline
            .map(|h| h.trim().to_owned())
            .filter(|h| !h.is_empty());
        let Some(h) = headline else {
            Self::check_len("text", text, MAX_MESSAGE, required)?;
            return Ok(None);
        };
        let chars = h.chars().count();
        if chars > MAX_HEADLINE {
            return Err(invalid(format!(
                "headline is {chars} characters, limit is {MAX_HEADLINE}"
            )));
        }
        if h.contains(['\n', '\r']) {
            return Err(invalid("headline must be one line"));
        }
        Self::check_len("text", text, MAX_LONG_MESSAGE, required)?;
        Ok(Some(h))
    }

    fn check_ask(ask: &Ask) -> app::Result<()> {
        Self::check_one_of("ask.kind", &ask.kind, ASK_KINDS)?;
        Self::check_len("ask.prompt", &ask.prompt, MAX_TITLE, false)?;
        Self::check_len("ask.draft", &ask.draft, MAX_BODY, false)?;
        if ask.options.len() > MAX_OPTIONS {
            return Err(invalid(format!(
                "ask.options has {} options, limit is {MAX_OPTIONS}",
                ask.options.len()
            )));
        }
        for option in &ask.options {
            Self::check_len("ask.options[]", option, MAX_OPTION, true)?;
        }
        match ask.kind.as_str() {
            "" if !ask.options.is_empty() || !ask.draft.is_empty() || !ask.prompt.is_empty() => {
                Err(invalid(
                    "an empty ask kind takes no prompt, options or draft",
                ))
            }
            "choose" if ask.options.len() < 2 => {
                Err(invalid("a choose ask needs at least 2 options"))
            }
            "confirm" if !ask.options.is_empty() || !ask.draft.is_empty() => {
                Err(invalid("a confirm ask takes a prompt only"))
            }
            _ => Ok(()),
        }
    }

    /// Whether `answer` resolves `ask`, and the note it is recorded with.
    fn check_answer(ask: &Ask, answer: &str) -> app::Result<String> {
        match ask.kind.as_str() {
            "choose" if ask.options.iter().any(|o| o == answer) => Ok(answer.to_owned()),
            "choose" => Err(invalid(format!(
                "answer must be one of {}",
                ask.options.join(", ")
            ))),
            "reply" => {
                Self::check_len("answer", answer, MAX_BODY, true)?;
                Ok(answer.to_owned())
            }
            "confirm" | "" if answer.is_empty() => Ok(String::new()),
            _ => Err(invalid("this takes no answer")),
        }
    }

    fn chain_of(chain: &str, id: &str) -> app::Result<String> {
        Self::check_len("chain", chain, MAX_CHAIN, false)?;
        Ok(if chain.is_empty() {
            id.to_owned()
        } else {
            chain.to_owned()
        })
    }

    /// The next step's time: now, but strictly after the last step, so a
    /// history never ties with itself on a fast device.
    fn next_at(history: &[Step]) -> u64 {
        now_ms().max(current(history).at + 1)
    }

    /// Whether `key` at `now` is an event already recorded, or which id a new
    /// one gets: the key itself, then `<key>#1`, `<key>#2`, … in order. Only the
    /// latest occurrence can be the one being re-reported.
    fn occurrence_of(&self, key: &str, now: u64) -> app::Result<Occurrence> {
        let mut latest: Option<Notification> = None;
        for n in 0..MAX_OCCURRENCES {
            let id = if n == 0 {
                key.to_owned()
            } else {
                format!("{key}#{n}")
            };
            match self.notifications.get(&id)? {
                Some(found) => latest = Some(found.clone()),
                None => {
                    return Ok(match latest {
                        Some(prev) if now.saturating_sub(prev.created_at) <= DEDUPE_WINDOW_MS => {
                            Occurrence::Seen(Box::new(prev))
                        }
                        _ => Occurrence::New(id),
                    })
                }
            }
        }
        // A context that keeps coming back to one state: key by time instead.
        match latest {
            Some(prev) if now.saturating_sub(prev.created_at) <= DEDUPE_WINDOW_MS => {
                Ok(Occurrence::Seen(Box::new(prev)))
            }
            _ => Ok(Occurrence::New(format!("{key}@{now}"))),
        }
    }

    fn get_action(&self, id: &str) -> app::Result<Action> {
        self.actions
            .get(id)?
            .ok_or_else(|| invalid(format!("no action {id}")))
    }

    fn push_step(
        &mut self,
        mut action: Action,
        status: &str,
        note: String,
    ) -> app::Result<FeedItem> {
        let at = Self::next_at(&action.history);
        append_step(
            &mut action.history,
            Step {
                status: status.to_owned(),
                note,
                at,
            },
        );
        let item = self.action_row(&action)?;
        self.actions.insert(action.id.clone(), action)?;
        self.file(&item)?;
        emit(Ev::ActionChanged {
            id: &item.id,
            status: &item.status,
        })?;
        Ok(item)
    }

    fn get_notification(&self, id: &str) -> app::Result<Notification> {
        self.notifications
            .get(id)?
            .ok_or_else(|| invalid(format!("no notification {id}")))
    }

    fn push_notification_step(
        &mut self,
        mut n: Notification,
        status: &str,
        note: String,
    ) -> app::Result<FeedItem> {
        let at = Self::next_at(&n.history);
        append_step(
            &mut n.history,
            Step {
                status: status.to_owned(),
                note,
                at,
            },
        );
        let item = self.notification_row(&n)?;
        self.notifications.insert(n.id.clone(), n)?;
        self.file(&item)?;
        emit(Ev::NotificationChanged {
            id: &item.id,
            status: &item.status,
        })?;
        Ok(item)
    }

    fn get_message(&self, id: &str) -> app::Result<Message> {
        self.messages
            .get(id)?
            .ok_or_else(|| invalid(format!("no message {id}")))
    }

    /// When the newest row in `chain` was made; 0 for none.
    fn chain_last_at(&self, chain: &str) -> app::Result<u64> {
        let rows = self.chain_rows(chain)?;
        Ok(rows.iter().map(Brief::at).max().unwrap_or(0))
    }

    /// Whether any row lives in `chain`: a message goes into a chain that
    /// exists, or starts its own.
    fn chain_exists(&self, chain: &str) -> app::Result<bool> {
        Ok(!self.chain_rows(chain)?.is_empty())
    }

    /// The messages of `chain` whose brief is `wanted`.
    fn chain_messages(&self, chain: &str, wanted: fn(&Brief) -> bool) -> app::Result<Vec<Message>> {
        let mut found = Vec::new();
        for row in self.chain_rows(chain)? {
            if row.kind() == Kind::Message && wanted(&row) {
                found.extend(self.messages.get(row.id())?);
            }
        }
        Ok(found)
    }

    fn push_message_step(
        &mut self,
        mut m: Message,
        status: &str,
        note: String,
    ) -> app::Result<FeedItem> {
        let at = Self::next_at(&m.history);
        append_step(
            &mut m.history,
            Step {
                status: status.to_owned(),
                note,
                at,
            },
        );
        let item = self.message_row(&m)?;
        self.messages.insert(m.id.clone(), m)?;
        self.file(&item)?;
        emit(Ev::MessageChanged {
            id: &item.id,
            status: &item.status,
        })?;
        Ok(item)
    }

    // One row of a message, whoever writes it: each argument is a column of it.
    #[allow(clippy::too_many_arguments)]
    fn post_message(
        &mut self,
        chain: String,
        from: &str,
        text: String,
        reply_to: String,
        status: &str,
        ask: Option<Ask>,
        attachments: Vec<Attachment>,
        headline: Option<String>,
        mode: Option<String>,
    ) -> app::Result<FeedItem> {
        // Strictly after what it follows in its chain: a message posted in the
        // same millisecond as the row it answers still reads after it.
        let mut now = now_ms();
        if !chain.is_empty() {
            now = now.max(self.chain_last_at(&chain)? + 1);
        }
        let id = Self::fresh_id();
        let m = Message {
            chain: Self::chain_of(&chain, &id)?,
            id,
            from: from.to_owned(),
            text,
            reply_to,
            created_at: now,
            history: vec![Step {
                status: status.to_owned(),
                note: String::new(),
                at: now,
            }],
        };
        if let Some(ask) = ask {
            self.asks.insert(m.id.clone(), Asked { ask })?;
        }
        if !attachments.is_empty() {
            self.attachments
                .insert(m.id.clone(), Attachments { items: attachments })?;
        }
        if let Some(text) = headline {
            self.headlines.insert(m.id.clone(), Headline { text })?;
        }
        if let Some(mode) = mode {
            self.modes.insert(m.id.clone(), MessageMode { mode })?;
        }
        let item = self.message_row(&m)?;
        self.messages.insert(m.id.clone(), m)?;
        self.file(&item)?;
        emit(Ev::MessagePosted {
            id: &item.id,
            chain: &item.chain,
            from: &item.from,
        })?;
        if item.from == FROM_YOU {
            self.want_ai(&item.chain)?;
        }
        Ok(item)
    }

    // ── the agent's side ─────────────────────────────────────────────────────

    /// What your rules say about an action before the agent takes it. Name
    /// the app `method` it calls: once you approved the app's actions, they
    /// decide what the call is, not `category` and `writes`. Older agents omit
    /// it and are judged by what they say.
    #[app::view]
    pub fn check_action(
        &self,
        app_key: String,
        category: String,
        writes: bool,
        method: Option<String>,
    ) -> app::Result<Verdict> {
        self.require_reader()?;
        Self::check_app(&app_key)?;
        Self::check_category(&category)?;
        let method = method.unwrap_or_default();
        Self::check_len("method", &method, MAX_SHORT, false)?;
        let call = self.resolve_call(&app_key, &method, &category, writes)?;
        self.verdict_for(&app_key, &call)
    }

    /// Record an action: a proposal for you to approve, or an outcome.
    ///
    /// A proposal the rules refuse is an error. An outcome the rules say
    /// needed you is recorded with a breach, never dropped, unless the app's
    /// mode alone asked for you and its `grant` is a session you allowed.
    pub fn record_action(&mut self, mut input: ActionInput) -> app::Result<FeedItem> {
        self.require_agent()?;
        Self::check_app(&input.app)?;
        Self::check_category(&input.category)?;
        Self::check_one_of("outcome", &input.outcome, OUTCOMES)?;
        Self::check_len("source_context", &input.source_context, MAX_KEY, false)?;
        Self::check_len("source_label", &input.source_label, MAX_SHORT, false)?;
        Self::check_len("method", &input.method, MAX_SHORT, true)?;
        Self::check_len("title", &input.title, MAX_TITLE, true)?;
        Self::check_len("body", &input.body, MAX_BODY, false)?;
        Self::check_len("why", &input.why, MAX_WHY, false)?;
        Self::check_len("intent_hash", &input.intent_hash, MAX_HASH, false)?;
        Self::check_len("executor", &input.executor, MAX_KEY, false)?;
        Self::check_len("note", &input.note, MAX_WHY, false)?;
        Self::check_ask(&input.ask)?;
        if !input.ask.kind.is_empty() && input.outcome != "proposed" {
            return Err(invalid(
                "an ask belongs on a proposal; a done or failed action has nothing to answer",
            ));
        }
        Self::check_len("grant", &input.grant, MAX_KEY, false)?;
        if !input.grant.is_empty() && input.outcome == "proposed" {
            return Err(invalid(
                "a grant belongs on a done or failed action; a proposal waits for you",
            ));
        }
        Self::check_len("subject", &input.subject, MAX_KEY, false)?;
        let sends = !input.send_call.is_empty();
        if sends {
            Self::check_send_call(&input.send_call, &input.method, &input.ask)?;
            if let Some(name) = self.check_target(&input.app, &input.source_context)? {
                input.source_label = name;
            }
            if input.outcome != "proposed" {
                return Err(invalid(
                    "a send_call belongs on a proposal: it is a draft you send yourself",
                ));
            }
        }

        let now = now_ms();
        let mut call =
            self.resolve_call(&input.app, &input.method, &input.category, input.writes)?;
        // A draft you send is the agent reading and proposing; the write is
        // yours. So an app your agent may only read still takes one.
        let writes = call.writes;
        call.writes = writes && !sends;
        let verdict = self.verdict_for(&input.app, &call)?;
        call.writes = writes;
        // An unknown or stale grant is not an error: the outcome still happened,
        // and is recorded with its breach.
        let granted = self.granted(&input.grant, &input.app, &call, now)?;
        let (status, breach) = match (input.outcome.as_str(), verdict.decision.as_str()) {
            ("proposed", "refuse") => {
                return Err(invalid(format!("not allowed: {}", verdict.reason)))
            }
            ("proposed", _) => (STATUS_PENDING, String::new()),
            (outcome, "act") => (outcome_status(outcome), String::new()),
            (outcome, "ask") if granted => (outcome_status(outcome), String::new()),
            (outcome, "ask") => (
                outcome_status(outcome),
                format!("acted without asking: {}", verdict.reason),
            ),
            (outcome, _) => (
                outcome_status(outcome),
                format!("acted where it may not: {}", verdict.reason),
            ),
        };

        let id = Self::fresh_id();
        let action = Action {
            chain: Self::chain_of(&input.chain, &id)?,
            id,
            app: input.app,
            source_context: input.source_context,
            source_label: input.source_label,
            method: input.method,
            // What the app's actions say it is, when they name it.
            category: call.category,
            writes: call.writes,
            // The agent undoes what it did; it did not send this.
            undoable: input.undoable && !sends,
            title: input.title,
            body: input.body,
            why: input.why,
            intent_hash: input.intent_hash,
            executor: input.executor,
            created_at: now,
            ask: input.ask,
            breach,
            reviewed: false,
            reviewed_at: 0,
            history: vec![Step {
                status: status.to_owned(),
                note: input.note,
                at: now,
            }],
        };
        let mut item = Self::action_item(&action);
        if sends {
            self.sends.insert(
                action.id.clone(),
                SendCall {
                    call: input.send_call.clone(),
                },
            )?;
            item.reply_call = input.send_call;
        }
        if !input.subject.is_empty() {
            let seen = Subject {
                subject: input.subject,
                chain: action.chain.clone(),
                at: now,
            };
            self.action_subjects
                .insert(action.id.clone(), seen.clone())?;
            // A thing you took off this task stays off it.
            if !self.link_removed(&seen.chain, &seen.subject)? {
                self.subject_chains
                    .insert(seen.subject.clone(), seen.clone())?;
                self.link_subject(&seen.chain, &seen.subject, "", "agent", false)?;
            }
            item.subject = seen.subject;
        }
        self.actions.insert(action.id.clone(), action)?;
        self.file(&item)?;
        emit(Ev::ActionRecorded {
            id: &item.id,
            status: &item.status,
        })?;
        Ok(item)
    }

    /// Your agent touched `subject` (see [`subject_key`]) for the task in
    /// `chain` with a write that has no row of its own: a step of its turn on
    /// a message of yours. A notification about it then joins `chain`, as
    /// for an action that names it.
    pub fn touch_subject(&mut self, chain: String, subject: String) -> app::Result<()> {
        self.require_agent()?;
        Self::check_len("chain", &chain, MAX_CHAIN, true)?;
        Self::check_len("subject", &subject, MAX_KEY, true)?;
        if !self.chain_exists(&chain)? {
            return Err(invalid(format!("no chain {chain}")));
        }
        if self.link_removed(&chain, &subject)? {
            return Ok(());
        }
        self.link_subject(&chain, &subject, "", "agent", false)?;
        let seen = Subject {
            subject,
            chain,
            at: now_ms(),
        };
        self.subject_chains.insert(seen.subject.clone(), seen)?;
        Ok(())
    }

    /// The agent reports what happened after you approved, asked for a retry,
    /// or asked for an undo. For a draft you send (one with a `reply_call`),
    /// your client reports instead, once it sent it or the app refused.
    pub fn complete_action(
        &mut self,
        id: String,
        outcome: String,
        note: String,
    ) -> app::Result<FeedItem> {
        // A draft you send is reported by your client, which sent it; any
        // other action by the agent that carried it out.
        if self.sends.get(&id)?.is_some() {
            self.require_owner()?;
        } else {
            self.require_agent()?;
        }
        Self::check_one_of("outcome", &outcome, &["done", "failed"])?;
        Self::check_len("note", &note, MAX_WHY, false)?;
        let action = self.get_action(&id)?;
        let status = match (current(&action.history).status.as_str(), outcome.as_str()) {
            (STATUS_APPROVED | STATUS_RETRYING, "done") => STATUS_DONE,
            (STATUS_APPROVED | STATUS_RETRYING, _) => STATUS_FAILED,
            (STATUS_UNDO_REQUESTED, "done") => STATUS_UNDONE,
            // The undo did not happen, so the action still stands.
            (STATUS_UNDO_REQUESTED, _) => STATUS_DONE,
            (current, _) => {
                return Err(invalid(format!(
                    "action {id} is {current}; nothing is waiting on the agent"
                )))
            }
        };
        self.push_step(action, status, note)
    }

    /// The agent reports whether it carried out your answer to a notification:
    /// sent the reply, cast the vote, accepted the invite.
    pub fn complete_answer(
        &mut self,
        id: String,
        outcome: String,
        note: String,
    ) -> app::Result<FeedItem> {
        self.require_agent()?;
        Self::check_one_of("outcome", &outcome, &["delivered", "failed"])?;
        Self::check_len("note", &note, MAX_WHY, false)?;
        let n = self.get_notification(&id)?;
        let status = current(&n.history).status.clone();
        if status != STATUS_ANSWERED {
            return Err(invalid(format!(
                "notification {id} is {status}; nothing is waiting on the agent"
            )));
        }
        let next = if outcome == "delivered" {
            STATUS_DELIVERED
        } else {
            STATUS_FAILED
        };
        self.push_notification_step(n, next, note)
    }

    /// The agent takes up one of your messages (`thinking`), or gives up on it
    /// (`failed`, with why). Taking it up is how you know an agent is there.
    pub fn agent_ack(&mut self, id: String, status: String, note: String) -> app::Result<FeedItem> {
        self.require_agent()?;
        Self::check_one_of("status", &status, &[STATUS_THINKING, STATUS_FAILED])?;
        Self::check_len("note", &note, MAX_WHY, false)?;
        let m = self.get_message(&id)?;
        if m.from != FROM_YOU {
            return Err(invalid(format!("message {id} is the agent's own")));
        }
        let now = current(&m.history).status.clone();
        match (now.as_str(), status.as_str()) {
            (STATUS_WAITING, _) | (STATUS_THINKING, STATUS_FAILED) => {
                self.push_message_step(m, &status, note)
            }
            _ => Err(invalid(format!(
                "message {id} is {now}; cannot mark it {status}"
            ))),
        }
    }

    /// The agent says something in a chain: an answer to one of your
    /// messages (`reply_to`, which marks it answered), or, with `reply_to`
    /// empty, a note of its own in a chain that exists.
    ///
    /// A long answer takes a `headline`: one line of at most 80 characters,
    /// which the feed row shows, with `text` (up to 32 KB) behind "more" and
    /// in full in the chat. Without one, `text` keeps to 2000 bytes. Older
    /// agents omit it.
    pub fn agent_say(
        &mut self,
        chain: String,
        reply_to: String,
        text: String,
        headline: Option<String>,
    ) -> app::Result<FeedItem> {
        self.agent_post(chain, reply_to, text, None, headline)
    }

    /// [`Self::agent_say`] that leaves something to you: a question to
    /// `reply` to, or options to `choose` from. The message needs you, in To
    /// do, until you say something in its chain; your words are its answer.
    /// Use it whenever the work is not finished without you, so a chain is
    /// only done when it is.
    ///
    /// Takes a `headline` as [`Self::agent_say`] does.
    pub fn agent_ask(
        &mut self,
        chain: String,
        reply_to: String,
        text: String,
        ask: Ask,
        headline: Option<String>,
    ) -> app::Result<FeedItem> {
        Self::check_ask(&ask)?;
        Self::check_one_of("ask.kind", &ask.kind, &["reply", "choose"])?;
        self.agent_post(chain, reply_to, text, Some(ask), headline)
    }

    fn agent_post(
        &mut self,
        chain: String,
        reply_to: String,
        text: String,
        ask: Option<Ask>,
        headline: Option<String>,
    ) -> app::Result<FeedItem> {
        self.require_agent()?;
        self.post_as_agent(chain, reply_to, text, ask, headline)
    }

    fn post_as_agent(
        &mut self,
        chain: String,
        reply_to: String,
        text: String,
        ask: Option<Ask>,
        headline: Option<String>,
    ) -> app::Result<FeedItem> {
        Self::check_len("chain", &chain, MAX_CHAIN, true)?;
        let headline = Self::check_message(&text, headline, true)?;
        Self::check_len("reply_to", &reply_to, MAX_KEY, false)?;
        if reply_to.is_empty() {
            if !self.chain_exists(&chain)? {
                return Err(invalid(format!("no chain {chain}")));
            }
        } else {
            let asked = self.get_message(&reply_to)?;
            if asked.from != FROM_YOU {
                return Err(invalid(format!(
                    "message {reply_to} is the agent's own; answer one of yours"
                )));
            }
            if asked.chain != chain {
                return Err(invalid(format!(
                    "message {reply_to} is in chain {}, not {chain}",
                    asked.chain
                )));
            }
            // A second answer to the same question leaves it answered.
            if current(&asked.history).status != STATUS_ANSWERED {
                self.push_message_step(asked, STATUS_ANSWERED, String::new())?;
            }
        }
        let asks = ask.is_some();
        let status = if asks { STATUS_ASKED } else { STATUS_SAID };
        let item = self.post_message(
            chain,
            FROM_AGENT,
            text,
            reply_to,
            status,
            ask,
            Vec::new(),
            headline,
            None,
        )?;
        if asks {
            self.supersede_asks(&item.chain, &item.id)?;
        }
        Ok(item)
    }

    /// A new question in `chain` (`by`) replaces the ones there you have not
    /// answered yet: your agent's open questions, and notifications still
    /// waiting for your answer. Their buttons go, and they stop needing you.
    fn supersede_asks(&mut self, chain: &str, by: &str) -> app::Result<()> {
        let at = now_ms();
        for row in self.chain_rows(chain)? {
            if row.id() == by || !row.needs_you() || row.kind() == Kind::Action {
                continue;
            }
            let mut item = self.row(&row)?;
            // A notification that only wants to be seen asks nothing.
            if item.ask.kind.is_empty() && row.kind() == Kind::Notification
                || !matches!(item.status.as_str(), STATUS_ASKED | STATUS_RECEIVED)
            {
                continue;
            }
            self.superseded.insert(
                item.id.clone(),
                Superseded {
                    by: by.to_owned(),
                    at,
                },
            )?;
            item.needs_you = false;
            self.file(&item)?;
        }
        Ok(())
    }

    /// You said something in a chain: whatever your agent asked you there is
    /// answered by it. A question a newer one replaced is not: your words
    /// answer the question in front of you.
    fn answer_asks(&mut self, chain: &str, text: &str) -> app::Result<()> {
        // A question of your agent's still open is a message that needs you.
        let open = self.chain_messages(chain, Brief::needs_you)?;
        let note: String = text.chars().take(MAX_WHY / 4).collect();
        for m in open {
            self.push_message_step(m, STATUS_ANSWERED, note.clone())?;
        }
        Ok(())
    }

    /// Your messages your agent has not answered yet, oldest first: what an
    /// agent that was away picks up when it starts.
    #[app::view]
    pub fn open_questions(&self) -> app::Result<Vec<FeedItem>> {
        self.require_reader()?;
        let mut open: Vec<FeedItem> = Vec::new();
        for (_, rows) in self.all_chains()? {
            for row in rows {
                if row.kind() == Kind::Message && row.underway() {
                    open.push(self.row(&row)?);
                }
            }
        }
        open.sort_by(|a, b| a.at.cmp(&b.at).then_with(|| a.id.cmp(&b.id)));
        Ok(open)
    }

    /// The agent proposes a lens for one app version, learned from its ABI.
    /// It waits for you: an approved lens is replaced only by a new proposal,
    /// which waits again. The same spec proposed again changes nothing.
    pub fn propose_lens(
        &mut self,
        app_key: String,
        application_id: String,
        spec: String,
        summary: String,
    ) -> app::Result<LensView> {
        self.require_agent()?;
        Self::check_app(&app_key)?;
        Self::check_len("application_id", &application_id, MAX_KEY, true)?;
        Self::check_len("spec", &spec, MAX_LENS, true)?;
        Self::check_len("summary", &summary, MAX_WHY, true)?;
        Self::check_json_object("spec", &spec)?;
        let key = Self::lens_key(&app_key, &application_id);
        let prior = self.lenses.get(&key)?;
        if let Some(l) = &prior {
            if l.spec == spec && l.summary == summary {
                return Ok(Self::lens_view(l.clone()));
            }
        }
        let lens = Lens {
            app: app_key,
            application_id,
            spec,
            summary,
            status: LENS_PROPOSED.to_owned(),
            updated_at: prior.map_or(now_ms(), |l| now_ms().max(l.updated_at + 1)),
        };
        self.lenses.insert(key, lens.clone())?;
        emit(Ev::LensChanged {
            app: &lens.app,
            status: &lens.status,
        })?;
        Ok(Self::lens_view(lens))
    }

    /// What you decide on is what you were shown, where the client says when that was.
    pub(crate) fn check_seen(seen_at: Option<u64>, updated_at: u64) -> app::Result<()> {
        if seen_at.is_none_or(|at| at == updated_at) {
            Ok(())
        } else {
            Err(invalid(
                "your agent changed this since you were shown it: look at it again",
            ))
        }
    }

    fn lens_key(app_key: &str, application_id: &str) -> String {
        format!("{app_key}@{application_id}")
    }

    fn lens_view(l: Lens) -> LensView {
        LensView {
            app: l.app,
            application_id: l.application_id,
            spec: l.spec,
            summary: l.summary,
            status: l.status,
            updated_at: l.updated_at,
        }
    }

    // ── your side ────────────────────────────────────────────────────────────

    /// Talk to your agent: about a chain (`chain` = its id), or about
    /// anything (`chain` empty, which starts a new chain). Your agent picks it
    /// up, answers in the chain, and may propose or act there under your rules.
    ///
    /// A long message takes a `headline`, as [`Self::agent_say`] does. Older
    /// clients omit it.
    ///
    /// `mode` says how private it is, and so which of your agents takes it:
    /// `private` or `public` (see [`MESSAGE_MODES`]). Omitted or empty, it
    /// has none, and your agent's runtime decides. Older clients omit it.
    pub fn say(
        &mut self,
        chain: String,
        text: String,
        headline: Option<String>,
        mode: Option<String>,
    ) -> app::Result<FeedItem> {
        self.say_with(chain, text, Vec::new(), headline, mode)
    }

    /// [`Self::say`] with images: up to four, each sent with [`Self::image`]
    /// first. With an image, `text` may be empty.
    pub fn say_with(
        &mut self,
        chain: String,
        text: String,
        attachments: Vec<Attachment>,
        headline: Option<String>,
        mode: Option<String>,
    ) -> app::Result<FeedItem> {
        self.require_owner()?;
        Self::check_len("chain", &chain, MAX_CHAIN, false)?;
        let headline = Self::check_message(&text, headline, attachments.is_empty())?;
        Self::check_attachments(&attachments)?;
        let mode = Self::check_message_mode(mode)?;
        if !chain.is_empty() && !self.chain_exists(&chain)? {
            return Err(invalid(format!("no chain {chain}")));
        }
        if !chain.is_empty() {
            self.answer_asks(&chain, &text)?;
        }
        // The message keeps its images' files from here on.
        for a in &attachments {
            if let Some(file) = self.pending_images.remove(&a.blob_id)? {
                self.images.insert(a.blob_id.clone(), file)?;
            }
        }
        self.post_message(
            chain,
            FROM_YOU,
            text,
            String::new(),
            STATUS_WAITING,
            None,
            attachments,
            headline,
            mode,
        )
    }

    /// Keeps one image for a message of yours: this call's byte body, at most
    /// 10 MiB. Answers the id an [`Attachment`] names it by; [`Self::say_with`]
    /// then puts it on the message. Images sent and never put on a message are
    /// let go once [`MAX_PENDING_IMAGES`] wait. The owner only.
    #[app::accepts_body]
    pub fn image(&mut self) -> app::Result<ImageSent> {
        self.require_owner()?;
        let Some(file) = files::body() else {
            return Err(invalid("send the image as the call's byte body"));
        };
        let size = files::info(&file).map(|i| i.size).unwrap_or(0);
        if size == 0 || size > MAX_IMAGE_BYTES {
            return Err(invalid(format!(
                "an image is 1 to {MAX_IMAGE_BYTES} bytes, not {size}"
            )));
        }
        let blob_id = file.id();
        if self.images.get(&blob_id)?.is_none() {
            if self.pending_images.len()? >= MAX_PENDING_IMAGES {
                let waiting: Vec<String> = self.pending_images.entries()?.map(|(k, _)| k).collect();
                for key in waiting {
                    let _ = self.pending_images.remove(&key)?;
                }
            }
            self.pending_images.insert(blob_id.clone(), file)?;
        }
        Ok(ImageSent { blob_id, size })
    }

    /// The bytes of an image on a message (or one sent and not on a message
    /// yet), streamed. Anyone who reads the feed reads its images.
    #[app::view]
    #[app::answers_stream]
    pub fn image_bytes(&self, blob_id: String) -> app::Result<()> {
        self.require_reader()?;
        let file = match self.images.get(&blob_id)? {
            Some(file) => Some(file),
            None => self.pending_images.get(&blob_id)?,
        };
        let Some(file) = file else {
            return Err(invalid(format!("the feed holds no image {blob_id}")));
        };
        app::stream(&[files::StreamPart { file, range: None }])
    }

    /// Answer one question your agent asked, from its buttons: `text` is the
    /// option you picked, or your reply. It is your next message in the
    /// question's chain, and goes to your agent like any other.
    ///
    /// A question a newer one replaced can still be answered (a screen that
    /// had not caught up yet, another device): it is marked answered, the
    /// newer question stays open, and your message carries
    /// `answers_superseded`, so your agent confirms against where things
    /// stand now before acting on it.
    pub fn answer_ask(&mut self, id: String, text: String) -> app::Result<FeedItem> {
        self.require_owner()?;
        Self::check_len("text", &text, MAX_MESSAGE, true)?;
        let m = self.get_message(&id)?;
        if m.from != FROM_AGENT || self.asks.get(&id)?.is_none() {
            return Err(invalid(format!("message {id} asks you nothing")));
        }
        let status = current(&m.history).status.clone();
        if status != STATUS_ASKED {
            return Err(invalid(format!("message {id} is already {status}")));
        }
        let chain = m.chain.clone();
        if self.superseded.get(&id)?.is_some() {
            let note: String = text.chars().take(MAX_WHY / 4).collect();
            self.push_message_step(m, STATUS_ANSWERED, note)?;
        } else {
            self.answer_asks(&chain, &text)?;
        }
        let item = self.post_message(
            chain,
            FROM_YOU,
            text,
            String::new(),
            STATUS_WAITING,
            None,
            Vec::new(),
            None,
            None,
        )?;
        self.answers
            .insert(item.id.clone(), Answers { ask: id.clone() })?;
        let mut item = item;
        item.answers = id.clone();
        item.answers_superseded = self.superseded.get(&id)?.is_some();
        Ok(item)
    }

    /// Approve or decline a proposal, retry or drop a failure, ask for an
    /// undo, or keep an action the agent took without asking.
    ///
    /// `answer` goes with an approval when the proposal has an [`Ask`]: one of
    /// its options for `choose`, the text to send for `reply` (the agent's
    /// draft, edited or not). Every other decision takes `""`.
    pub fn resolve_action(
        &mut self,
        id: String,
        decision: String,
        answer: String,
    ) -> app::Result<FeedItem> {
        self.require_owner()?;
        Self::check_one_of("decision", &decision, DECISIONS)?;
        let mut action = self.get_action(&id)?;
        let status_now = current(&action.history).status.clone();

        if decision == "keep" {
            if action.breach.is_empty() || action.reviewed {
                return Err(invalid(format!("action {id} has nothing to keep")));
            }
            if !answer.is_empty() {
                return Err(invalid("keep takes no answer"));
            }
            action.reviewed = true;
            action.reviewed_at = Self::next_at(&action.history);
            let item = self.action_row(&action)?;
            self.actions.insert(action.id.clone(), action)?;
            self.file(&item)?;
            emit(Ev::ActionChanged {
                id: &item.id,
                status: &item.status,
            })?;
            return Ok(item);
        }

        // An app may have connected since: a draft goes only where it says.
        if decision == "approve" && self.sends.get(&id)?.is_some() {
            self.check_target(&action.app, &action.source_context)?;
        }
        let note = match (status_now.as_str(), decision.as_str()) {
            (STATUS_PENDING, "approve") => Self::check_answer(&action.ask, &answer)?,
            _ if !answer.is_empty() => return Err(invalid(format!("{decision} takes no answer"))),
            _ => String::new(),
        };
        let status = match (status_now.as_str(), decision.as_str()) {
            (STATUS_PENDING, "approve") => STATUS_APPROVED,
            (STATUS_FAILED, "approve") => STATUS_RETRYING,
            (STATUS_PENDING | STATUS_FAILED, "decline") => STATUS_DECLINED,
            (STATUS_DONE, "undo") if action.undoable => STATUS_UNDO_REQUESTED,
            (STATUS_DONE, "undo") => return Err(invalid(format!("action {id} cannot be undone"))),
            _ => {
                return Err(invalid(format!(
                    "cannot {decision} an action that is {status_now}"
                )))
            }
        };
        // Deciding on an action is reviewing it.
        if !action.reviewed && !action.breach.is_empty() {
            action.reviewed_at = Self::next_at(&action.history);
        }
        action.reviewed = true;
        self.push_step(action, status, note)
    }

    /// Answer a notification from the feed: the reply to send, the option you
    /// picked, or `""` to confirm. Your agent carries it out in the source app
    /// and reports with [`Hyperfeed::complete_answer`]. A failed delivery can be
    /// answered again.
    pub fn answer_notification(&mut self, id: String, answer: String) -> app::Result<FeedItem> {
        self.require_owner()?;
        let mut n = self.get_notification(&id)?;
        if n.ask.kind.is_empty() {
            return Err(invalid(format!(
                "notification {id} has nothing to answer; open it in its app"
            )));
        }
        let status = current(&n.history).status.clone();
        if !matches!(status.as_str(), STATUS_RECEIVED | STATUS_FAILED) {
            return Err(invalid(format!("notification {id} is already {status}")));
        }
        if self
            .typed
            .get(&id)?
            .is_some_and(|t| !t.reply_call.is_empty())
        {
            self.check_target(&n.app, &n.source_context)?;
        }
        let note = Self::check_answer(&n.ask, &answer)?;
        // Answering it is reading it.
        if !n.seen {
            n.seen = true;
            n.seen_at = now_ms();
        }
        self.push_notification_step(n, STATUS_ANSWERED, note)
    }

    /// Record a notification your client saw.
    ///
    /// Every device records what it sees, and the same event arrives under the
    /// same key on each, so a key already recorded within
    /// [`DEDUPE_WINDOW_MS`] returns that row and records nothing. The same key
    /// later is a new event — the source context came back to a state it had
    /// been in — and is stored as `<key>#1`, `<key>#2`, … Two devices reporting
    /// that occurrence derive the same id, so their rows still merge.
    pub fn record_notification(&mut self, input: NotificationInput) -> app::Result<FeedItem> {
        let by = self.require_agent()?.author();
        if by.is_some() && !input.reply_call.is_empty() {
            Self::check_carries_answer(&input.reply_call, &input.ask)?;
        }
        self.record_note(input, by)
    }

    /// `by`: the agent that says the app said this; `None` from you or the app.
    fn record_note(
        &mut self,
        mut input: NotificationInput,
        by: Option<String>,
    ) -> app::Result<FeedItem> {
        Self::check_len("key", &input.key, MAX_KEY, true)?;
        Self::check_app(&input.app)?;
        Self::check_len("source_context", &input.source_context, MAX_KEY, false)?;
        Self::check_len("source_label", &input.source_label, MAX_SHORT, false)?;
        Self::check_len("from", &input.from, MAX_SHORT, false)?;
        Self::check_len("title", &input.title, MAX_TITLE, true)?;
        Self::check_len("body", &input.body, MAX_BODY, false)?;
        Self::check_len("event", &input.event, MAX_SHORT, false)?;
        Self::check_ask(&input.ask)?;
        Self::check_typed(&input.item_type, &input.fields, &input.reply_call)?;
        if !input.reply_call.is_empty() {
            let name = self.check_target(&input.app, &input.source_context)?;
            if let (Some(name), true) = (name, by.is_some()) {
                input.source_label = name;
            }
        }

        let now = now_ms();
        let id = match self.occurrence_of(&input.key, now)? {
            Occurrence::Seen(existing) => return self.notification_row(&existing),
            Occurrence::New(id) => id,
        };
        // About something a task of yours touched: it joins that task's chain.
        let joins = if input.chain.is_empty() && !input.item_type.is_empty() {
            self.chain_for_subject(&reply_subject(
                &input.app,
                &input.source_context,
                &input.reply_call,
            ))?
        } else {
            None
        };
        let n = Notification {
            chain: Self::chain_of(joins.as_deref().unwrap_or(&input.chain), &id)?,
            id,
            app: input.app,
            source_context: input.source_context,
            source_label: input.source_label,
            from: input.from,
            title: input.title,
            body: input.body,
            event: input.event,
            needs_you: input.needs_you,
            created_at: now,
            ask: input.ask,
            seen: false,
            seen_at: 0,
            history: vec![Step {
                status: STATUS_RECEIVED.to_owned(),
                note: String::new(),
                at: now,
            }],
        };
        let typed = Typed {
            item_type: input.item_type,
            fields: input.fields,
            reply_call: input.reply_call,
        };
        let typed = (!typed.item_type.is_empty()).then_some(typed);
        let mut item = Self::notification_item(&n, typed.as_ref());
        if let Some(by) = by {
            self.authors.insert(n.id.clone(), by.clone())?;
            item.by = by;
        }
        if let Some(t) = typed {
            self.typed.insert(n.id.clone(), t)?;
        }
        let asks = !n.ask.kind.is_empty();
        self.notifications.insert(n.id.clone(), n)?;
        self.file(&item)?;
        if asks {
            self.supersede_asks(&item.chain, &item.id)?;
        }
        emit(Ev::NotificationRecorded { id: &item.id })?;
        if item.needs_you {
            self.want_ai(&item.chain)?;
        }
        Ok(item)
    }

    // ── connected apps ───────────────────────────────────────────────────────

    /// Connect an app of this kind yourself, one you turned off as well: the code it
    /// connects with, the same one until you disconnect it. Yours only.
    pub fn connect_code(&mut self, app_key: String) -> app::Result<String> {
        self.require_owner()?;
        self.apps_off.remove(&app_key)?;
        self.code_for(app_key, now_ms())
    }

    /// The code for an app that connects by itself as you open it; `null` for one you
    /// turned off. Yours only.
    pub fn auto_connect_code(&mut self, app_key: String) -> app::Result<Option<String>> {
        self.require_owner()?;
        self.code_unless_off(app_key, now_ms())
    }

    /// An app introduces itself with your code, and may send you things from then on.
    #[app::allow(app = "*")]
    pub fn connect_app(&mut self, code: String, name: String) -> app::Result<()> {
        self.connect(&code, name, now_ms())?;
        emit(Ev::SettingsChanged)
    }

    /// A connected app sends something that needs you. Any other app is told to stop, and nothing is kept.
    #[app::allow(app = "*")]
    pub fn post_from_app(&mut self, input: AppNote) -> app::Result<()> {
        let id = connections::sender()?;
        let Some(connection) = self.connections.get(&id)? else {
            return connections::turn_away(&id);
        };
        // You turned the app off from another of its instances: this one goes too.
        if self.apps_off.get(&connection.app)?.is_some() {
            self.connections.remove(&id)?;
            connections::turn_away(&id)?;
            return emit(Ev::SettingsChanged);
        }
        self.record_note(
            NotificationInput {
                key: format!("{id}:{}", input.key),
                app: connection.app,
                source_context: id,
                source_label: input.source_label,
                from: input.from,
                title: input.title,
                body: input.body,
                event: input.event,
                needs_you: input.needs_you,
                chain: String::new(),
                ask: input.ask,
                item_type: input.item_type,
                fields: input.fields,
                reply_call: input.reply_call,
            },
            None,
        )?;
        Ok(())
    }

    /// A connected app stops sending. `off`: because you turned Hyperfeed off there,
    /// which holds for every instance of it.
    #[app::allow(app = "*")]
    pub fn leave_feed(&mut self, off: Option<bool>) -> app::Result<()> {
        if let Some(gone) = self.connections.remove(&connections::sender()?)? {
            if off == Some(true) {
                self.disconnect(&gone.app, now_ms())?;
            }
            emit(Ev::SettingsChanged)?;
        }
        Ok(())
    }

    /// Disconnect an app's instances, up to 100 of them, and withdraw its code. How
    /// many are left: call again until it is 0.
    pub fn disconnect_app(&mut self, app_key: String) -> app::Result<u32> {
        self.require_owner()?;
        let left = self.disconnect(&app_key, now_ms())?;
        emit(Ev::SettingsChanged)?;
        Ok(left)
    }

    /// The kinds of app you turned off, by app key: they connect only once you do it yourself.
    #[app::view]
    pub fn apps_turned_off(&self) -> app::Result<Vec<String>> {
        self.require_owner()?;
        Ok(self.apps_off.entries()?.map(|(key, _)| key).collect())
    }

    /// The app instances connected to this feed.
    #[app::view]
    pub fn connections(&self) -> app::Result<Vec<ConnectionView>> {
        self.require_reader()?;
        self.connection_views()
    }

    /// Call `method` of a connected app as you: how a row is answered in its
    /// app. `args` is a JSON object and the answer is JSON, both as the app's
    /// own. The node refuses it until you allowed this feed there. An agent
    /// with a key of yours is held to your rules here.
    pub async fn call_app(
        &mut self,
        app: String,
        method: String,
        args: String,
    ) -> app::Result<String> {
        self.may_use(&app, &method, true)?;
        let args = Self::check_json_object("args", &args)?;
        let answer: serde_json::Value = env::xcall_call(&app, &method, &args).await?;
        Ok(answer.to_string())
    }

    /// Read from a connected app as you, under the same checks as [`Hyperfeed::call_app`].
    #[app::view]
    pub async fn read_app(&self, app: String, method: String, args: String) -> app::Result<String> {
        self.may_use(&app, &method, false)?;
        let args = Self::check_json_object("args", &args)?;
        let answer: serde_json::Value = env::xcall_view(&app, &method, &args).await?;
        Ok(answer.to_string())
    }

    /// Mark notifications seen. Unknown ids are skipped; returns how many
    /// changed.
    pub fn mark_seen(&mut self, ids: Vec<String>) -> app::Result<u32> {
        self.require_owner()?;
        let now = now_ms();
        let mut count = 0u32;
        for id in ids {
            let Some(n) = self.notifications.get(&id)? else {
                continue;
            };
            if n.seen {
                continue;
            }
            let mut n = n;
            n.seen = true;
            n.seen_at = now;
            let item = self.notification_row(&n)?;
            self.notifications.insert(id, n)?;
            self.file(&item)?;
            count += 1;
        }
        if count > 0 {
            emit(Ev::NotificationsSeen { count })?;
        }
        Ok(count)
    }

    /// Mark every notification seen, the newest [`MAX_SEEN`] in one call:
    /// call again until it answers less than that.
    pub fn mark_all_seen(&mut self) -> app::Result<u32> {
        self.require_owner()?;
        let mut unseen: Vec<(u64, String)> = self
            .all_chains()?
            .into_iter()
            .flat_map(|(_, rows)| rows)
            .filter(Brief::unseen)
            .map(|b| (b.at(), b.id().to_owned()))
            .collect();
        unseen.sort_by(|a, b| b.cmp(a));
        unseen.truncate(MAX_SEEN);
        self.mark_seen(unseen.into_iter().map(|(_, id)| id).collect())
    }

    pub fn set_policy(
        &mut self,
        app_key: String,
        agent: String,
        notifications: String,
    ) -> app::Result<PolicyView> {
        self.require_owner()?;
        Self::check_app(&app_key)?;
        Self::check_one_of("agent", &agent, AGENT_MODES)?;
        Self::check_one_of("notifications", &notifications, NOTIFICATION_MODES)?;
        let updated_at = match self.policies.get(&app_key)? {
            Some(p) => now_ms().max(p.updated_at + 1),
            None => now_ms(),
        };
        let policy = Policy {
            app: app_key.clone(),
            agent,
            notifications,
            updated_at,
        };
        self.policies.insert(app_key.clone(), policy)?;
        emit(Ev::SettingsChanged)?;
        self.policy_for(&app_key)
    }

    pub fn set_guard(&mut self, category: String, enabled: bool) -> app::Result<()> {
        self.require_owner()?;
        Self::check_category(&category)?;
        if category.is_empty() {
            return Err(invalid("category must not be empty"));
        }
        let updated_at = match self.guards.get(&category)? {
            Some(g) => now_ms().max(g.updated_at + 1),
            None => now_ms(),
        };
        self.guards.insert(
            category.clone(),
            Guard {
                category,
                enabled,
                updated_at,
            },
        )?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// Approve or turn down a lens your agent proposed. Only an approved lens
    /// turns an app's events into feed items, and only for the app version it
    /// was learned from. `seen_at` is the `updated_at` of the one you were
    /// shown: one your agent replaced meanwhile is refused.
    pub fn decide_lens(
        &mut self,
        app_key: String,
        application_id: String,
        decision: String,
        seen_at: Option<u64>,
    ) -> app::Result<LensView> {
        self.require_owner()?;
        Self::check_one_of("decision", &decision, &["approve", "reject"])?;
        let key = Self::lens_key(&app_key, &application_id);
        let mut lens = self
            .lenses
            .get(&key)?
            .ok_or_else(|| invalid(format!("no lens for {app_key} at {application_id}")))?;
        Self::check_seen(seen_at, lens.updated_at)?;
        lens.status = if decision == "approve" {
            LENS_APPROVED
        } else {
            LENS_REJECTED
        }
        .to_owned();
        lens.updated_at = now_ms().max(lens.updated_at + 1);
        self.lenses.insert(key, lens.clone())?;
        emit(Ev::LensChanged {
            app: &lens.app,
            status: &lens.status,
        })?;
        Ok(Self::lens_view(lens))
    }

    /// The agent proposes an app version's actions, learned from its ABI:
    /// which methods make up each thing you would recognise ("Edit
    /// documents"), whether it writes, and the guard that covers it. It waits
    /// for you; the app's newest approved set stays in force meanwhile. The
    /// same actions proposed again change nothing.
    pub fn propose_actions(
        &mut self,
        app_key: String,
        application_id: String,
        actions: Vec<ActionDef>,
        summary: String,
    ) -> app::Result<ActionSetView> {
        self.actions_propose(app_key, application_id, actions, summary)
    }

    /// Approve or turn down the actions your agent proposed for an app
    /// version. Once approved they decide what each call in the app is, and
    /// a method none of them names asks you every time. `seen_at` is the
    /// `updated_at` of the ones you were shown, as for [`Self::decide_lens`].
    pub fn decide_actions(
        &mut self,
        app_key: String,
        application_id: String,
        decision: String,
        seen_at: Option<u64>,
    ) -> app::Result<ActionSetView> {
        self.actions_decide(app_key, application_id, decision, seen_at)
    }

    /// Set one action apart from its app's mode: `act` without asking, `ask`
    /// first, `off`, or empty to follow the app again. Your guards and the
    /// pause still apply.
    pub fn set_action_mode(
        &mut self,
        app_key: String,
        action: String,
        mode: String,
    ) -> app::Result<()> {
        self.action_mode_set(app_key, action, mode)
    }

    /// Pause the agent: every write it wants to make becomes a proposal.
    /// Put chains away: each leaves the feed until something new happens in
    /// it, or until `until` (ms; 0 = no return time) for "later". Returns how
    /// many were put away.
    pub fn archive(&mut self, chains: Vec<String>, until: u64) -> app::Result<u32> {
        self.require_owner()?;
        if chains.len() > MAX_ARCHIVE {
            return Err(invalid(format!("at most {MAX_ARCHIVE} chains at a time")));
        }
        if until != 0 && until <= now_ms() {
            return Err(invalid("until must be in the future, or 0"));
        }
        self.set_archived(&chains, true, until)
    }

    /// Bring chains back into the feed.
    pub fn unarchive(&mut self, chains: Vec<String>) -> app::Result<u32> {
        self.require_owner()?;
        if chains.len() > MAX_ARCHIVE {
            return Err(invalid(format!("at most {MAX_ARCHIVE} chains at a time")));
        }
        self.set_archived(&chains, false, 0)
    }

    fn set_archived(&mut self, chains: &[String], archived: bool, until: u64) -> app::Result<u32> {
        let mut count = 0u32;
        for chain in chains {
            Self::check_len("chain", chain, MAX_CHAIN, false)?;
            let latest = self
                .chain_rows(chain)?
                .iter()
                .map(|b| b.chain_at().max(b.at()))
                .max()
                .ok_or_else(|| invalid(format!("no chain {chain}")))?;
            let updated_at = match self.archived.get(chain)? {
                Some(a) => now_ms().max(a.updated_at + 1),
                None => now_ms(),
            };
            self.archived.insert(
                chain.clone(),
                Archived {
                    archived,
                    at: latest,
                    until,
                    updated_at,
                },
            )?;
            count += 1;
        }
        emit(Ev::ArchiveChanged { count })?;
        Ok(count)
    }

    /// Your agent says what it is doing on one of your messages it has taken
    /// up (`thinking`): "Running the tests", "Editing ChatView.tsx". Each call
    /// replaces the last, so you see its latest step and nothing piles up.
    pub fn agent_progress(&mut self, id: String, doing: String) -> app::Result<FeedItem> {
        self.require_agent()?;
        Self::check_len("doing", &doing, MAX_TITLE, true)?;
        let m = self.get_message(&id)?;
        if m.from != FROM_YOU {
            return Err(invalid(format!("message {id} is the agent's own")));
        }
        let status = current(&m.history).status.clone();
        if status != STATUS_THINKING {
            return Err(invalid(format!(
                "message {id} is {status}; progress is for a message being worked on"
            )));
        }
        let at = match self.progress.get(&id)? {
            Some(p) => now_ms().max(p.at + 1),
            None => now_ms(),
        };
        self.progress.insert(id.clone(), Progress { doing, at })?;
        emit(Ev::MessageChanged {
            id: &id,
            status: STATUS_THINKING,
        })?;
        self.message_row(&m)
    }

    /// Your agent reports its turn on one of your messages: every step so far
    /// (each with its own `id`, a `title` in words, a `status` of `running`,
    /// `waiting`, `done` or `failed`, and when it started) and the answer it
    /// has written so far as `draft`. Each call replaces the last, so the
    /// turn never adds rows: send it whenever a step starts or ends, and
    /// every few seconds while the answer is being written. The steps stay
    /// on the message after the turn; the draft shows only while it is
    /// `thinking`.
    pub fn agent_work(
        &mut self,
        id: String,
        steps: Vec<TurnStep>,
        draft: String,
    ) -> app::Result<FeedItem> {
        self.require_agent()?;
        if steps.len() > MAX_HISTORY {
            return Err(invalid(format!(
                "{} steps, limit is {MAX_HISTORY}",
                steps.len()
            )));
        }
        for s in &steps {
            Self::check_len("step id", &s.id, MAX_KEY, true)?;
            Self::check_len("step title", &s.title, MAX_TITLE, true)?;
            Self::check_one_of("step status", &s.status, &STEP_STATUSES)?;
        }
        // A long answer, written with a headline, streams as a long draft.
        Self::check_len("draft", &draft, MAX_LONG_MESSAGE, false)?;
        let m = self.get_message(&id)?;
        if m.from != FROM_YOU {
            return Err(invalid(format!("message {id} is the agent's own")));
        }
        let status = current(&m.history).status.clone();
        if status == STATUS_WAITING {
            return Err(invalid(format!(
                "message {id} is waiting; take it up with agent_ack first"
            )));
        }
        let at = match self.work.get(&id)? {
            Some(w) => now_ms().max(w.at + 1),
            None => now_ms(),
        };
        self.work.insert(id.clone(), Work { steps, draft, at })?;
        emit(Ev::MessageChanged {
            id: &id,
            status: &status,
        })?;
        self.message_row(&m)
    }

    /// You ask your agent to stop working on one of your messages. One it has
    /// not taken up yet is closed at once, "Stopped by you"; one it is working
    /// on (`thinking`) keeps the request, and your agent ends its turn and
    /// marks the message failed, "Stopped by you". Asking twice changes
    /// nothing.
    pub fn stop(&mut self, id: String) -> app::Result<FeedItem> {
        self.require_owner()?;
        let m = self.get_message(&id)?;
        if m.from != FROM_YOU {
            return Err(invalid(format!(
                "message {id} is the agent's own; stop one of yours"
            )));
        }
        let status = current(&m.history).status.clone();
        match status.as_str() {
            STATUS_WAITING => {
                self.stops
                    .insert(id.clone(), StopRequest { at: now_ms() })?;
                self.push_message_step(m, STATUS_FAILED, STOPPED_BY_YOU.to_owned())
            }
            STATUS_THINKING => {
                if self.stops.get(&id)?.is_none() {
                    self.stops
                        .insert(id.clone(), StopRequest { at: now_ms() })?;
                    emit(Ev::StopRequested { id: &id })?;
                    emit(Ev::MessageChanged {
                        id: &id,
                        status: STATUS_THINKING,
                    })?;
                }
                self.message_row(&m)
            }
            _ => Err(invalid(format!(
                "message {id} is {status}; there is no turn to stop"
            ))),
        }
    }

    fn check_lease(chain: &str, session: &str, ttl_ms: u64) -> app::Result<()> {
        Self::check_len("chain", chain, MAX_CHAIN, true)?;
        Self::check_len("session", session, MAX_KEY, true)?;
        if !(MIN_LEASE_MS..=MAX_LEASE_MS).contains(&ttl_ms) {
            return Err(invalid(format!(
                "ttl_ms must be {MIN_LEASE_MS} to {MAX_LEASE_MS}, got {ttl_ms}"
            )));
        }
        Ok(())
    }

    fn lease_view(chain: &str, l: &Lease) -> LeaseView {
        LeaseView {
            chain: chain.to_owned(),
            session: l.session.clone(),
            agent: l.agent.clone(),
            claimed_at: l.claimed_at,
            expires_at: l.expires_at,
        }
    }

    /// Why `session` may not have `chain` now: another session holds a lease
    /// on it that has not run out.
    fn held_by_other(
        chain: &str,
        session: &str,
        lease: Option<&Lease>,
        now: u64,
    ) -> app::Result<()> {
        match lease {
            Some(l) if l.session != session && l.expires_at > now => {
                let who = if l.agent.is_empty() {
                    "another session"
                } else {
                    &l.agent
                };
                Err(invalid(format!(
                    "chain {chain} is held by {who} for {} s more",
                    (l.expires_at - now).div_ceil(1_000)
                )))
            }
            _ => Ok(()),
        }
    }

    /// Anyone who reads the feed sees a lease's session id, so an added agent
    /// also has to be the one the lease names.
    fn check_own_lease(&self, chain: &str, lease: &Lease) -> app::Result<()> {
        match self.require_agent()? {
            members::Caller::Agent(name) if name != lease.agent => {
                Err(forbidden(format!("chain {chain} is held by another agent")))
            }
            _ => Ok(()),
        }
    }

    /// An agent session takes `chain` for `ttl_ms` before it starts a turn
    /// there: one turn per chain at a time, across machines. Refused while
    /// another session holds an unexpired lease; a lease that ran out (its
    /// session died) can be taken. Claiming a chain the session already
    /// holds renews it. `agent` names it for the chat ("mero-bot@studio");
    /// older agents omit it.
    pub fn claim_chain(
        &mut self,
        chain: String,
        session: String,
        ttl_ms: u64,
        agent: Option<String>,
    ) -> app::Result<LeaseView> {
        let agent = self.named_agent(agent.unwrap_or_default())?;
        Self::check_lease(&chain, &session, ttl_ms)?;
        Self::check_len("agent", &agent, MAX_KEY, false)?;
        let now = now_ms();
        let prior = self.leases.get(&chain)?;
        Self::held_by_other(&chain, &session, prior.as_ref(), now)?;
        if let Some(l) = prior.as_ref().filter(|l| l.expires_at > now) {
            self.check_own_lease(&chain, l)?;
        }
        let still_mine = prior
            .as_ref()
            .filter(|l| l.session == session && l.expires_at > now)
            .map(|l| l.claimed_at);
        let updated_at = prior.as_ref().map_or(now, |l| now.max(l.updated_at + 1));
        let lease = Lease {
            claimed_at: still_mine.unwrap_or(now),
            session,
            agent,
            expires_at: now + ttl_ms,
            updated_at,
        };
        let view = Self::lease_view(&chain, &lease);
        let fresh = still_mine.is_none();
        self.leases.insert(chain.clone(), lease)?;
        if fresh {
            emit(Ev::ChainLeaseChanged { chain: &chain })?;
        }
        Ok(view)
    }

    /// The session holding `chain` keeps it for another `ttl_ms` while it
    /// works. Refused once another session has it, or when this one never
    /// did or released it: it should stop, not carry on beside the other.
    pub fn renew_chain(
        &mut self,
        chain: String,
        session: String,
        ttl_ms: u64,
    ) -> app::Result<LeaseView> {
        self.require_agent()?;
        Self::check_lease(&chain, &session, ttl_ms)?;
        let now = now_ms();
        let mut lease = self
            .leases
            .get(&chain)?
            .ok_or_else(|| invalid(format!("chain {chain} is not claimed")))?;
        self.check_own_lease(&chain, &lease)?;
        Self::held_by_other(&chain, &session, Some(&lease), now)?;
        if lease.session != session || lease.expires_at == 0 {
            return Err(invalid(format!(
                "this session does not hold chain {chain}; claim it again"
            )));
        }
        lease.expires_at = now + ttl_ms;
        lease.updated_at = now.max(lease.updated_at + 1);
        let view = Self::lease_view(&chain, &lease);
        self.leases.insert(chain, lease)?;
        Ok(view)
    }

    /// The session lets `chain` go at the end of its turn. Returns whether it
    /// held it: letting go of a chain it does not hold changes nothing.
    pub fn release_chain(&mut self, chain: String, session: String) -> app::Result<bool> {
        self.require_agent()?;
        Self::check_len("chain", &chain, MAX_CHAIN, true)?;
        Self::check_len("session", &session, MAX_KEY, true)?;
        let Some(mut lease) = self.leases.get(&chain)? else {
            return Ok(false);
        };
        if lease.session != session || lease.expires_at == 0 {
            return Ok(false);
        }
        self.check_own_lease(&chain, &lease)?;
        lease.expires_at = 0;
        lease.updated_at = now_ms().max(lease.updated_at + 1);
        self.leases.insert(chain.clone(), lease)?;
        emit(Ev::ChainLeaseChanged { chain: &chain })?;
        Ok(true)
    }

    /// Who holds `chain` right now: a lease that has not run out, or none.
    #[app::view]
    pub fn chain_lease(&self, chain: String) -> app::Result<Option<LeaseView>> {
        self.require_reader()?;
        Self::check_len("chain", &chain, MAX_CHAIN, true)?;
        let now = now_ms();
        Ok(self
            .leases
            .get(&chain)?
            .filter(|l| l.expires_at > now)
            .map(|l| Self::lease_view(&chain, &l)))
    }

    /// Your agent writes where the task in `chain` stands: what is done, the
    /// next step, its branches, worktrees and PRs, and what is still open. It
    /// replaces the chain's last checkpoint, so a new session can pick the
    /// task up from it. The limits are in `checkpoint.rs`.
    pub fn set_checkpoint(
        &mut self,
        chain: String,
        mut input: CheckpointInput,
    ) -> app::Result<CheckpointView> {
        input.author = self.named_agent(input.author)?;
        Self::check_len("chain", &chain, MAX_CHAIN, true)?;
        if !self.chain_exists(&chain)? {
            return Err(invalid(format!("no chain {chain}")));
        }
        let prior_at = self.checkpoints.get(&chain)?.map_or(0, |c| c.updated_at);
        let checkpoint = Checkpoint::from_input(input, now_ms().max(prior_at + 1))?;
        let view = checkpoint.view(&chain);
        self.checkpoints.insert(chain.clone(), checkpoint)?;
        emit(Ev::CheckpointChanged { chain: &chain })?;
        Ok(view)
    }

    /// The latest checkpoint on `chain`, or none: read it before acting there.
    #[app::view]
    pub fn checkpoint(&self, chain: String) -> app::Result<Option<CheckpointView>> {
        self.require_reader()?;
        Self::check_len("chain", &chain, MAX_CHAIN, true)?;
        Ok(self.checkpoints.get(&chain)?.map(|c| c.view(&chain)))
    }

    /// Your agent tells the task in `chain` as one card: a headline, what is
    /// going on, what it recommends, why it ranks where it does, and when it
    /// is due. It replaces the chain's last one. At most [`MAX_SITUATIONS`]
    /// are kept; one more drops the one written longest ago.
    pub fn set_situation(
        &mut self,
        chain: String,
        input: SituationInput,
    ) -> app::Result<SituationView> {
        self.require_agent()?;
        self.put_situation(chain, input)
    }

    fn put_situation(
        &mut self,
        chain: String,
        input: SituationInput,
    ) -> app::Result<SituationView> {
        Self::check_len("chain", &chain, MAX_CHAIN, true)?;
        if !self.chain_exists(&chain)? {
            return Err(invalid(format!("no chain {chain}")));
        }
        let prior_at = self.situations.get(&chain)?.map_or(0, |s| s.updated_at);
        let situation = Situation::from_input(input, now_ms().max(prior_at + 1))?;
        let view = situation.view(&chain);
        if prior_at == 0 && self.situations.len()? >= MAX_SITUATIONS {
            let oldest = self
                .situations
                .entries()?
                .min_by_key(|(k, s)| (s.updated_at, k.clone()))
                .map(|(k, _)| k);
            if let Some(oldest) = oldest {
                self.situations.remove(&oldest)?;
            }
        }
        self.situations.insert(chain.clone(), situation)?;
        emit(Ev::SituationChanged { chain: &chain })?;
        Ok(view)
    }

    /// Take a chain's situation off: the brief shows its rows again.
    pub fn clear_situation(&mut self, chain: String) -> app::Result<bool> {
        self.require_agent()?;
        Self::check_len("chain", &chain, MAX_CHAIN, true)?;
        let removed = self.situations.remove(&chain)?.is_some();
        if removed {
            emit(Ev::SituationChanged { chain: &chain })?;
        }
        Ok(removed)
    }

    /// Every task your agent told as one card, most recently written first.
    #[app::view]
    pub fn situations(&self) -> app::Result<Vec<SituationView>> {
        self.require_reader()?;
        let mut out: Vec<SituationView> = self
            .situations
            .entries()?
            .map(|(chain, s)| s.view(&chain))
            .collect();
        out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.chain.cmp(&b.chain)));
        Ok(out)
    }

    // ── its own thinking ─────────────────────────────────────────────────────

    /// How Hyperfeed's own thinking stands: whether it is on, what it used
    /// today, and the chains it is working on.
    #[app::view]
    pub fn ai(&self) -> app::Result<AiView> {
        self.require_reader()?;
        self.ai_view()
    }

    /// Lets Hyperfeed read what needs you with Confidential Inference: it
    /// writes each card, drafts your answers and answers your messages. Off at
    /// first. Turning it on also reads what already waits. Yours only.
    pub fn set_ai(&mut self, on: bool) -> app::Result<AiView> {
        self.ai_set(on)
    }

    /// Reads one chain again and writes its card anew. Yours only.
    pub fn ask_ai(&mut self, chain: String) -> app::Result<AiView> {
        self.require_owner()?;
        self.want_ai(&chain)?;
        self.ai_view()
    }

    /// Asks the model about `chain`. The feed starts it itself; one started by
    /// anyone else is refused.
    #[app::action]
    #[app::allow(app = "*")]
    pub fn ai_think(ctx: &mut ActionCtx, chain: String) -> app::Result<()> {
        ai::think(ctx, &chain)
    }

    /// The prompt `aiThink` sends. Only the action the feed started reads it.
    #[app::view]
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn ai_prompt(&self, chain: String, action: String) -> app::Result<Option<String>> {
        self.ai_messages(&chain, &action)
    }

    /// `aiThink` sent its request. Only the feed's own actions reach it.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn ai_asked(
        &mut self,
        chain: String,
        action: String,
        request_id: String,
    ) -> app::Result<()> {
        self.ai_note_request(chain, action, request_id)
    }

    /// `aiThink` could not send its request. Only the feed's own actions reach it.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn ai_failed(&mut self, chain: String, action: String, code: String) -> app::Result<()> {
        self.ai_fail(&chain, &action, &code)
    }

    /// Confidential Inference's callback: an answer landed. Only this feed's own reaches it.
    #[app::allow(app = "*")]
    pub fn ai_answered(&mut self, request_id: String) -> app::Result<()> {
        self.ai_landed(request_id)
    }

    /// Reads an answer from Confidential Inference and saves it.
    #[app::action]
    #[app::allow(app = "*")]
    pub fn ai_read(ctx: &mut ActionCtx, request_id: String) -> app::Result<()> {
        ai::read(ctx, &request_id)
    }

    /// Saves the answer `aiRead` read. Only the feed's own actions reach it.
    #[app::allow(action)]
    #[app::allow(app = "*")]
    pub fn ai_save(&mut self, request_id: String, text: String, code: String) -> app::Result<()> {
        self.ai_answer(&request_id, &text, &code)
    }

    /// Why a proposal may not go ahead on its own, or `None` when it may: it
    /// is pending, your agent could undo it, it is one of the app's actions you
    /// approved, no guard of yours covers it, its
    /// app lets your agent write, your agent is not paused, it is not a draft
    /// only you send, and its ask (if any) has a draft or is a confirm.
    /// Returns the answer the approval would carry.
    fn autorun_answer(&self, action: &Action) -> app::Result<Result<String, String>> {
        let id = &action.id;
        if current(&action.history).status != STATUS_PENDING {
            return Ok(Err(format!("action {id} is not waiting for you")));
        }
        if !action.undoable {
            return Ok(Err(
                "only a proposal your agent can undo may go ahead on its own".to_owned(),
            ));
        }
        if self.sends.get(id)?.is_some() {
            return Ok(Err(
                "a draft you send yourself never goes ahead on its own".to_owned()
            ));
        }
        let call =
            self.resolve_call(&action.app, &action.method, &action.category, action.writes)?;
        // What kind of call it is, is the agent's word until you approved the action.
        if call.action.is_none() {
            return Ok(Err(format!(
                "only one of {}'s actions you approved may go ahead on its own",
                action.app
            )));
        }
        if self.guard_on(&call.category)? {
            return Ok(Err(format!("\"{}\" always needs you", call.category)));
        }
        if self.is_paused()? {
            return Ok(Err("your agent is paused".to_owned()));
        }
        let verdict = self.verdict_for(&action.app, &call)?;
        if verdict.decision == "refuse" {
            return Ok(Err(format!("not allowed: {}", verdict.reason)));
        }
        Ok(match action.ask.kind.as_str() {
            "" | "confirm" => Ok(String::new()),
            "reply" if !action.ask.draft.trim().is_empty() => Ok(action.ask.draft.clone()),
            "reply" => Err("a reply goes ahead on its own only with a draft".to_owned()),
            _ => Err("a choice is yours to make: it never goes ahead on its own".to_owned()),
        })
    }

    /// Your agent sets a proposal to go ahead at `at` (ms) unless you stop it.
    /// Allowed only where nothing would be lost by it (see
    /// [`Self::autorun_answer`]), up to [`MAX_AUTORUN_AHEAD_MS`] ahead. Setting
    /// it again moves the time; once you stopped it, it stays stopped.
    pub fn schedule_autorun(&mut self, id: String, at: u64) -> app::Result<AutorunView> {
        self.require_agent()?;
        let action = self.get_action(&id)?;
        if let Err(why) = self.autorun_answer(&action)? {
            return Err(invalid(why));
        }
        let now = now_ms();
        if at < now + MIN_AUTORUN_AHEAD_MS {
            return Err(invalid(format!(
                "a default gives at least {} minutes to stop it",
                MIN_AUTORUN_AHEAD_MS / 60_000
            )));
        }
        if at > now + MAX_AUTORUN_AHEAD_MS {
            return Err(invalid("a default goes ahead within a week"));
        }
        let prior = self.autoruns.get(&id)?;
        if prior.as_ref().is_some_and(|a| a.stopped_at > 0) {
            return Err(invalid("you stopped this one: it waits for you"));
        }
        let autorun = Autorun {
            chain: action.chain.clone(),
            at,
            set_at: now.max(prior.as_ref().map_or(0, |a| a.set_at) + 1),
            stopped_at: 0,
            fired_at: 0,
        };
        let view = autorun.view(&id, true);
        self.autoruns.insert(id.clone(), autorun)?;
        emit(Ev::AutorunChanged {
            id: &id,
            status: AUTORUN_WAITING,
        })?;
        Ok(view)
    }

    /// You stop a proposal's default: it waits for you as any proposal does,
    /// and never goes ahead on its own again.
    pub fn stop_autorun(&mut self, id: String) -> app::Result<AutorunView> {
        self.require_owner()?;
        let mut autorun = self
            .autoruns
            .get(&id)?
            .ok_or_else(|| invalid(format!("action {id} has no default")))?;
        if autorun.fired_at > 0 {
            return Err(invalid("it already went ahead: undo it instead"));
        }
        if autorun.stopped_at == 0 {
            autorun.stopped_at = now_ms().max(autorun.set_at + 1);
        }
        let pending = current(&self.get_action(&id)?.history).status == STATUS_PENDING;
        let view = autorun.view(&id, pending);
        self.autoruns.insert(id.clone(), autorun)?;
        emit(Ev::AutorunChanged {
            id: &id,
            status: AUTORUN_STOPPED,
        })?;
        Ok(view)
    }

    /// Your agent's runtime fires a default once its time came: the proposal
    /// is approved, with its draft as the answer, and your agent carries it out
    /// as any approval. Every check that let it be set is made again; if one
    /// fails now, it is refused and the proposal waits for you.
    pub fn fire_autorun(&mut self, id: String) -> app::Result<FeedItem> {
        self.require_agent()?;
        let mut autorun = self
            .autoruns
            .get(&id)?
            .ok_or_else(|| invalid(format!("action {id} has no default")))?;
        if autorun.stopped_at > 0 {
            return Err(invalid("you stopped it: it waits for you"));
        }
        if autorun.fired_at > 0 {
            return Err(invalid("it already went ahead"));
        }
        let now = now_ms();
        if now < autorun.at.max(autorun.set_at + MIN_AUTORUN_AHEAD_MS) {
            return Err(invalid("its time has not come"));
        }
        let action = self.get_action(&id)?;
        let answer = match self.autorun_answer(&action)? {
            Ok(answer) => answer,
            Err(why) => return Err(invalid(why)),
        };
        autorun.fired_at = now.max(autorun.set_at + 1);
        self.autoruns.insert(id.clone(), autorun)?;
        emit(Ev::AutorunChanged {
            id: &id,
            status: AUTORUN_FIRED,
        })?;
        // The note is the approval's answer, which your agent carries out
        // exactly: the draft, or nothing. `autoruns` says it went ahead.
        self.push_step(action, STATUS_APPROVED, answer)
    }

    /// Every proposal's default, soonest first.
    #[app::view]
    pub fn autoruns(&self) -> app::Result<Vec<AutorunView>> {
        self.require_reader()?;
        let mut out = Vec::new();
        for (id, a) in self.autoruns.entries()? {
            let pending = self
                .actions
                .get(&id)?
                .is_some_and(|x| current(&x.history).status == STATUS_PENDING);
            out.push(a.view(&id, pending));
        }
        out.sort_by(|a, b| a.at.cmp(&b.at).then(a.id.cmp(&b.id)));
        Ok(out)
    }

    /// A standing rule's text: one short line, trimmed.
    fn check_rule(text: &str) -> app::Result<String> {
        let text = text.trim();
        Self::check_len("rule", text, MAX_RULE, true)?;
        if text.contains(['\n', '\r']) {
            return Err(invalid("a rule is one line"));
        }
        Ok(text.to_owned())
    }

    /// Your rules in force, oldest first.
    fn active_rules(&self) -> app::Result<Vec<RuleView>> {
        let mut out: Vec<RuleView> = self
            .rules
            .entries()?
            .filter(|(_, r)| !r.removed)
            .map(|(id, r)| RuleView {
                id,
                text: r.text,
                created_at: r.created_at,
            })
            .collect();
        out.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }

    fn insert_rule(&mut self, text: String) -> app::Result<RuleView> {
        let rules = self.active_rules()?;
        if let Some(same) = rules.iter().find(|r| r.text.eq_ignore_ascii_case(&text)) {
            return Ok(same.clone());
        }
        if rules.len() >= MAX_RULES {
            return Err(invalid(format!(
                "you have {MAX_RULES} rules, the limit; remove one first"
            )));
        }
        // Strictly after the newest rule: two added in one millisecond keep
        // their order, instead of falling back to their random ids.
        let now = now_ms().max(rules.iter().map(|r| r.created_at + 1).max().unwrap_or(0));
        let id = Self::fresh_id();
        self.rules.insert(
            id.clone(),
            Rule {
                text: text.clone(),
                created_at: now,
                removed: false,
                updated_at: now,
            },
        )?;
        emit(Ev::SettingsChanged)?;
        Ok(RuleView {
            id,
            text,
            created_at: now,
        })
    }

    /// Add a standing rule: one short line your agent keeps to on every turn.
    /// Only you add rules; the same rule twice is kept once.
    pub fn add_rule(&mut self, text: String) -> app::Result<RuleView> {
        self.require_owner()?;
        let text = Self::check_rule(&text)?;
        self.insert_rule(text)
    }

    /// Remove one of your standing rules.
    pub fn remove_rule(&mut self, id: String) -> app::Result<()> {
        self.require_owner()?;
        let mut rule = self
            .rules
            .get(&id)?
            .filter(|r| !r.removed)
            .ok_or_else(|| invalid(format!("no rule {id}")))?;
        rule.removed = true;
        rule.updated_at = now_ms().max(rule.updated_at + 1);
        self.rules.insert(id, rule)?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// Your rules for one agent only, by agent then oldest first.
    fn active_agent_rules(&self) -> app::Result<Vec<AgentRuleView>> {
        let mut out: Vec<AgentRuleView> = self
            .agent_rules
            .entries()?
            .filter(|(_, r)| !r.removed)
            .map(|(id, r)| AgentRuleView {
                id,
                agent: r.agent,
                text: r.text,
                created_at: r.created_at,
            })
            .collect();
        out.sort_by(|a, b| {
            a.agent
                .cmp(&b.agent)
                .then_with(|| a.created_at.cmp(&b.created_at))
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }

    /// Add a rule for one agent only: it keeps it after your general rules,
    /// which every agent keeps. Only you add rules; the same rule twice for
    /// the same agent is kept once.
    pub fn add_agent_rule(&mut self, agent: String, text: String) -> app::Result<AgentRuleView> {
        self.require_owner()?;
        let agent = agent.trim().to_owned();
        Self::check_len("agent", &agent, MAX_KEY, true)?;
        let text = Self::check_rule(&text)?;
        let mine: Vec<AgentRuleView> = self
            .active_agent_rules()?
            .into_iter()
            .filter(|r| r.agent == agent)
            .collect();
        if let Some(same) = mine.iter().find(|r| r.text.eq_ignore_ascii_case(&text)) {
            return Ok(same.clone());
        }
        if mine.len() >= MAX_RULES {
            return Err(invalid(format!(
                "{agent} has {MAX_RULES} rules, the limit; remove one first"
            )));
        }
        // Strictly after this agent's newest rule, as in `insert_rule`.
        let now = now_ms().max(mine.iter().map(|r| r.created_at + 1).max().unwrap_or(0));
        let id = Self::fresh_id();
        self.agent_rules.insert(
            id.clone(),
            AgentRule {
                agent: agent.clone(),
                text: text.clone(),
                created_at: now,
                removed: false,
                updated_at: now,
            },
        )?;
        emit(Ev::SettingsChanged)?;
        Ok(AgentRuleView {
            id,
            agent,
            text,
            created_at: now,
        })
    }

    /// Remove one of your rules for one agent.
    pub fn remove_agent_rule(&mut self, id: String) -> app::Result<()> {
        self.require_owner()?;
        let mut rule = self
            .agent_rules
            .get(&id)?
            .filter(|r| !r.removed)
            .ok_or_else(|| invalid(format!("no agent rule {id}")))?;
        rule.removed = true;
        rule.updated_at = now_ms().max(rule.updated_at + 1);
        self.agent_rules.insert(id, rule)?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// Your agent suggests a standing rule after you corrected it: `text` is
    /// the rule, `why` the correction, `chain` where it happened. It waits
    /// for you in Controls and in the chat; nothing changes until you approve
    /// it. A rule you already have, or one already waiting, is not suggested
    /// twice.
    pub fn propose_rule(
        &mut self,
        text: String,
        why: String,
        chain: String,
    ) -> app::Result<RuleProposalView> {
        self.require_agent()?;
        self.put_rule_proposal(text, why, chain)
    }

    fn put_rule_proposal(
        &mut self,
        text: String,
        why: String,
        chain: String,
    ) -> app::Result<RuleProposalView> {
        let text = Self::check_rule(&text)?;
        Self::check_len("why", &why, MAX_WHY, false)?;
        Self::check_len("chain", &chain, MAX_CHAIN, false)?;
        if !chain.is_empty() && !self.chain_exists(&chain)? {
            return Err(invalid(format!("no chain {chain}")));
        }
        if self
            .active_rules()?
            .iter()
            .any(|r| r.text.eq_ignore_ascii_case(&text))
        {
            return Err(invalid("that is already one of the user's rules"));
        }
        let waiting = self.waiting_rule_proposals()?;
        if let Some(same) = waiting.iter().find(|p| p.text.eq_ignore_ascii_case(&text)) {
            return Ok(same.clone());
        }
        if waiting.len() >= MAX_RULE_PROPOSALS {
            return Err(invalid(format!(
                "{MAX_RULE_PROPOSALS} suggested rules already wait for the user"
            )));
        }
        let now = now_ms();
        let id = Self::fresh_id();
        let proposal = RuleProposal {
            text,
            why,
            chain,
            status: RULE_PROPOSED.to_owned(),
            created_at: now,
            updated_at: now,
        };
        let view = Self::rule_proposal_view(id.clone(), &proposal);
        self.rule_proposals.insert(id, proposal)?;
        emit(Ev::SettingsChanged)?;
        Ok(view)
    }

    /// Approve a rule your agent suggested: it becomes one of your rules,
    /// added by you.
    pub fn approve_rule(&mut self, id: String) -> app::Result<RuleView> {
        self.require_owner()?;
        let mut proposal = self.waiting_rule_proposal(&id)?;
        let rule = self.insert_rule(proposal.text.clone())?;
        proposal.status = RULE_APPROVED.to_owned();
        proposal.updated_at = now_ms().max(proposal.updated_at + 1);
        self.rule_proposals.insert(id, proposal)?;
        emit(Ev::SettingsChanged)?;
        Ok(rule)
    }

    /// Turn down a rule your agent suggested.
    pub fn dismiss_rule(&mut self, id: String) -> app::Result<RuleProposalView> {
        self.require_owner()?;
        let mut proposal = self.waiting_rule_proposal(&id)?;
        proposal.status = RULE_DISMISSED.to_owned();
        proposal.updated_at = now_ms().max(proposal.updated_at + 1);
        let view = Self::rule_proposal_view(id.clone(), &proposal);
        self.rule_proposals.insert(id, proposal)?;
        emit(Ev::SettingsChanged)?;
        Ok(view)
    }

    fn waiting_rule_proposal(&self, id: &str) -> app::Result<RuleProposal> {
        let proposal = self
            .rule_proposals
            .get(id)?
            .ok_or_else(|| invalid(format!("no suggested rule {id}")))?;
        if proposal.status != RULE_PROPOSED {
            return Err(invalid(format!(
                "suggested rule {id} is already {}",
                proposal.status
            )));
        }
        Ok(proposal)
    }

    /// Rules your agent suggested that wait for you, newest first.
    fn waiting_rule_proposals(&self) -> app::Result<Vec<RuleProposalView>> {
        let mut out: Vec<RuleProposalView> = self
            .rule_proposals
            .entries()?
            .filter(|(_, p)| p.status == RULE_PROPOSED)
            .map(|(id, p)| Self::rule_proposal_view(id, &p))
            .collect();
        out.sort_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }

    fn rule_proposal_view(id: String, p: &RuleProposal) -> RuleProposalView {
        RuleProposalView {
            id,
            text: p.text.clone(),
            why: p.why.clone(),
            chain: p.chain.clone(),
            status: p.status.clone(),
            created_at: p.created_at,
        }
    }

    // ── watches: "when X, do Y", kept here so it outlives a session ─────────

    /// Set a watch: when its condition is met (a PR's checks green or red, a
    /// PR merged, a branch's CI green or red), its action runs once (merge
    /// the PR, start an agent turn with `text`, or tell you), reported in its
    /// chain. Your agent's runtime polls it; the same watch twice is kept once.
    pub fn add_watch(&mut self, input: WatchInput) -> app::Result<WatchView> {
        self.watch_add(input)
    }

    /// Cancel a watch still watching, with an optional note why. A watch that
    /// already fired cannot be called back.
    pub fn cancel_watch(&mut self, id: String, note: Option<String>) -> app::Result<WatchView> {
        self.watch_cancel(&id, note.as_deref().unwrap_or_default())
    }

    /// The runtime takes a watch whose condition it saw met, before it acts:
    /// `watching → firing`, refused for any other status. Of every session
    /// polling, exactly one gets it, once.
    pub fn fire_watch(&mut self, id: String, session: String) -> app::Result<WatchView> {
        self.watch_fire(&id, &session)
    }

    /// How the fired action went: `done` or `failed`, with a note.
    pub fn finish_watch(
        &mut self,
        id: String,
        outcome: String,
        note: String,
    ) -> app::Result<WatchView> {
        self.watch_finish(&id, &outcome, &note)
    }

    /// What the runtime last saw of a watching watch's condition, as one line
    /// ("3 of 5 checks passed, 2 running"). Only a change is written.
    pub fn watch_seen(&mut self, id: String, seen: String) -> app::Result<WatchView> {
        self.watch_seen_impl(&id, &seen)
    }

    /// The watches in `chain` (`""`: every chain), oldest first, whatever
    /// their status.
    #[app::view]
    pub fn watches(&self, chain: String) -> app::Result<Vec<WatchView>> {
        self.require_reader()?;
        self.watch_list(&chain)
    }

    // ── PRs: what the runtime sees on GitHub, for the PR card's merge button ─

    /// Your agent's runtime records a PR a task links to as GitHub shows it
    /// now: state, base and default branch, conflicts, head commit, checks
    /// (the failing ones named) and the PR it is stacked on. Owner only; one
    /// row per PR, the oldest of [`MAX_PRS`] dropped to make room.
    pub fn record_pr(&mut self, input: PrInput) -> app::Result<PrView> {
        self.pr_record(input)
    }

    /// The PRs the runtime recorded for `chain` (`""`: every chain), the most
    /// recently seen first.
    #[app::view]
    pub fn prs(&self, chain: String) -> app::Result<Vec<PrView>> {
        self.require_reader()?;
        self.pr_list(&chain)
    }

    // ── Query cache: what your agent read, so the next turn need not ask again ─

    /// Your agent's runtime keeps reads worth keeping, as `agent` (an added
    /// agent only as itself): up to [`MAX_MEMO_BATCH`] a call, each replacing
    /// its row unless the row was fetched later, while every agent's hits are
    /// kept. The least used rows are dropped past [`MAX_MEMOS`] or
    /// [`MAX_MEMO_BYTES`]. Returns how many rows it wrote.
    pub fn put_memos(&mut self, agent: String, memos: Vec<MemoInput>) -> app::Result<u32> {
        self.memo_put(&agent, memos)
    }

    /// Your agent's runtime drops cached reads it knows are wrong now (it
    /// wrote there, or the app changed). Returns how many it dropped.
    pub fn drop_memos(&mut self, agent: String, keys: Vec<String>) -> app::Result<u32> {
        self.memo_drop(&agent, keys)
    }

    /// Forget every cached read. Yours only. Returns how many were dropped.
    pub fn clear_memos(&mut self) -> app::Result<u32> {
        self.memo_clear()
    }

    /// The cached reads written after `since` (the feed's clock, ms; 0 for
    /// all), oldest write first.
    #[app::view]
    pub fn memos(&self, since: u64) -> app::Result<Vec<MemoView>> {
        self.require_reader()?;
        self.memo_list(since)
    }

    /// Link a thing in another app to the task in `chain`: `subject` as
    /// [`subject_key`] makes it, a `label` for its chip, `by` you or your
    /// agent. What teammates do there joins the task from now on. Adding one
    /// again relabels it; you adding one you took off brings it back.
    pub fn add_link(&mut self, chain: String, input: LinkInput) -> app::Result<LinkView> {
        self.link_add(chain, input)
    }

    /// Take a link off the task in `chain`. Nothing new about it joins the
    /// task, and your agent touching it again does not bring it back.
    pub fn remove_link(&mut self, chain: String, subject: String) -> app::Result<()> {
        self.link_remove(chain, subject)
    }

    /// The links of the task in `chain`, oldest first, each with how much
    /// teammates did there (its notifications in the task).
    #[app::view]
    pub fn links(&self, chain: String) -> app::Result<Vec<LinkView>> {
        self.require_reader()?;
        self.link_list(&chain)
    }

    /// Spin a task off the chat in `from`: `text` is your message that opens
    /// it, in a chain of its own, with its own post, workspace, checkpoint
    /// and PRs. The chat keeps a link to the task (`hyperfeed:task:<chain>`)
    /// and the task one back (`hyperfeed:from:<chain>`). Takes a `headline`
    /// as [`Self::say`] does, which names the task's link. Returns the
    /// task's first message; its chain is the task.
    pub fn start_task(
        &mut self,
        from: String,
        text: String,
        headline: Option<String>,
    ) -> app::Result<FeedItem> {
        self.task_start(from, text, headline)
    }

    // ── Push: wake your phone when something needs you ───────────────────────

    /// Your agent's runtime keeps its VAPID public key here, for phones to
    /// subscribe with; `by` names the runtime that holds the private half.
    /// Owner only. A different key drops every device: each subscribes again.
    pub fn set_push_key(&mut self, public_key: String, by: String) -> app::Result<PushKeyView> {
        self.push_key_set(public_key, by)
    }

    /// The key phones subscribe with; empty before a runtime set one.
    #[app::view]
    pub fn push_key(&self) -> app::Result<PushKeyView> {
        self.require_reader()?;
        self.push_key_get()
    }

    /// A phone (or any browser) to push to: its push subscription, a name,
    /// and `quiet` to say only "Something needs you". Owner only; adding one
    /// again updates it. At most [`MAX_PUSH_DEVICES`]; the oldest makes room.
    pub fn add_push_device(&mut self, input: PushDeviceInput) -> app::Result<PushDeviceView> {
        self.push_device_add(input)
    }

    /// Stop pushing to a device: you took it off, or its push service said
    /// it is gone.
    pub fn remove_push_device(&mut self, endpoint: String) -> app::Result<()> {
        self.push_device_remove(endpoint)
    }

    /// The devices to push to, newest first.
    #[app::view]
    pub fn push_devices(&self) -> app::Result<Vec<PushDeviceView>> {
        self.require_reader()?;
        self.push_device_list()
    }

    /// An agent saying it is running. The feed shows it as live while it
    /// keeps reporting; mero-bot calls this every half minute.
    pub fn agent_seen(&mut self, name: String) -> app::Result<()> {
        self.require_agent_as(&name)?;
        Self::check_len("name", &name, MAX_KEY, false)?;
        self.presence.insert(name, Presence { seen_at: now_ms() })?;
        Ok(())
    }

    /// What `agent` (its name, as it reports in) may reach on its computer
    /// besides your Calimero apps: `folders` (each with or without writes),
    /// a `shell`, and the `web`. It replaces what was set before. Your
    /// agent's runtime refuses this method to the agent, so only you widen
    /// or narrow it.
    pub fn set_access(
        &mut self,
        agent: String,
        folders: Vec<Folder>,
        shell: bool,
        web: bool,
    ) -> app::Result<()> {
        self.require_owner()?;
        Self::check_len("agent", &agent, MAX_KEY, true)?;
        Self::check_folders(&folders)?;
        let updated_at = match self.access.get(&agent)? {
            Some(a) => now_ms().max(a.updated_at + 1),
            None => now_ms(),
        };
        self.access.insert(
            agent,
            Access {
                folders,
                shell,
                web,
                updated_at,
            },
        )?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// Add an agent with an account of its own (a cloud agent, say) under
    /// `name`, the name it reports in with. From then on it works your feed as
    /// your agent does, speaking only as `name`; what decides for you stays
    /// yours. Adding it again renames it. It must also be a member of this
    /// feed's context: invite it there as you would anyone.
    pub fn add_agent_account(&mut self, account: String, name: String) -> app::Result<()> {
        self.agent_account_add(account, name)
    }

    /// Stop an agent account working your feed. Remove it from the context
    /// too, so it no longer reads it.
    pub fn remove_agent_account(&mut self, account: String) -> app::Result<()> {
        self.agent_account_remove(account)
    }

    /// Assign `app_key` to `agent` (its name, as it reports in): from then on
    /// only that agent takes the app's work and calls it. An empty `agent`
    /// gives the app back to your default agent. Your agent's runtime refuses
    /// this method to the agent, so only you move an app between agents.
    pub fn set_assignment(&mut self, app_key: String, agent: String) -> app::Result<()> {
        self.require_owner()?;
        Self::check_app(&app_key)?;
        Self::check_len("agent", &agent, MAX_KEY, false)?;
        let updated_at = match self.assignments.get(&app_key)? {
            Some(a) => now_ms().max(a.updated_at + 1),
            None => now_ms(),
        };
        self.assignments
            .insert(app_key, Assignment { agent, updated_at })?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// An agent saying what it can reach: one line per agent profile it runs.
    /// Shown to you in Controls beside what you set with `set_access`.
    pub fn agent_reach(&mut self, name: String, lines: Vec<ReachLine>) -> app::Result<()> {
        self.require_agent_as(&name)?;
        Self::check_len("name", &name, MAX_KEY, true)?;
        if lines.len() > MAX_REACH {
            return Err(invalid(format!(
                "{} reach lines, limit is {MAX_REACH}",
                lines.len()
            )));
        }
        for l in &lines {
            Self::check_len("serves", &l.serves, MAX_SHORT, true)?;
            Self::check_len("profile", &l.profile, MAX_SHORT, true)?;
            Self::check_len("model", &l.model, MAX_SHORT, false)?;
            Self::check_folders(&l.folders)?;
        }
        let at = match self.reach.get(&name)? {
            Some(r) => now_ms().max(r.at + 1),
            None => now_ms(),
        };
        self.reach.insert(name, Reach { lines, at })?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// Folders within their limits: absolute or under `~`, one line each.
    fn check_folders(folders: &[Folder]) -> app::Result<()> {
        if folders.len() > MAX_FOLDERS {
            return Err(invalid(format!(
                "{} folders, limit is {MAX_FOLDERS}",
                folders.len()
            )));
        }
        for f in folders {
            Self::check_len("folder", &f.path, MAX_PATH, true)?;
            if !(f.path.starts_with('/') || f.path == "~" || f.path.starts_with("~/")) {
                return Err(invalid(format!(
                    "folder must be absolute or under ~, got {:?}",
                    f.path
                )));
            }
            if f.path.contains('\n') || f.path.split('/').any(|part| part == "..") {
                return Err(invalid(format!(
                    "folder must be one path with no '..', got {:?}",
                    f.path
                )));
            }
        }
        Ok(())
    }

    pub fn set_paused(&mut self, paused: bool) -> app::Result<()> {
        self.require_owner()?;
        let updated_at = match self.agent.get("main")? {
            Some(a) => now_ms().max(a.updated_at + 1),
            None => now_ms(),
        };
        self.agent
            .insert("main".to_owned(), AgentState { paused, updated_at })?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    // ── reads ────────────────────────────────────────────────────────────────

    /// Every row, read whole: only a feed made before its index needs it.
    fn all_items(&self) -> app::Result<Vec<FeedItem>> {
        let mut all: Vec<FeedItem> = Vec::new();
        for (_, a) in self.actions.entries()? {
            all.push(self.action_row(&a)?);
        }
        for (_, n) in self.notifications.entries()? {
            all.push(self.notification_row(&n)?);
        }
        for (_, m) in self.messages.entries()? {
            all.push(self.message_row(&m)?);
        }
        Ok(all)
    }

    /// The feed: one row per chain, newest activity first.
    ///
    /// A row is the chain's **lead**: the latest step that needs you if any
    /// does, otherwise the latest still underway (an action approved, retrying
    /// or being undone; your message waiting or being answered; your answer
    /// being delivered), otherwise the latest row. So a chain is settled only
    /// when everything in it is. Its `chain_len` says how many rows the chain
    /// holds and `needs_you` whether any of them needs you; read them all with
    /// [`Hyperfeed::chain`].
    ///
    /// `filter` keeps chains holding an action (`agent`), a notification
    /// (`notifications`), or something that needs you (`needs_you`); `app_key`
    /// keeps chains that touch that app; `before` pages by `chain_at` (0 = from
    /// the newest). The counts are over chains, for the whole feed.
    #[app::view]
    pub fn feed(
        &self,
        filter: String,
        app_key: String,
        limit: u32,
        before: u64,
    ) -> app::Result<FeedPage> {
        self.require_reader()?;
        self.feed_page(&filter, &app_key, limit, before)
    }

    fn feed_page(
        &self,
        filter: &str,
        app_key: &str,
        limit: u32,
        before: u64,
    ) -> app::Result<FeedPage> {
        Self::check_one_of("filter", filter, FILTERS)?;
        let limit = match limit {
            0 => DEFAULT_PAGE,
            n => n.min(MAX_PAGE),
        } as usize;

        // A conversation is never muted: you started it.
        let muted: BTreeSet<String> = self
            .policies
            .entries()?
            .filter(|(_, p)| p.notifications == "mute")
            .map(|(app, _)| app)
            .collect();
        let put_away: BTreeMap<String, Archived> = self.archived.entries()?.collect();

        let mut counts = FeedCounts {
            all: 0,
            agent: 0,
            notifications: 0,
            needs_you: 0,
            archived: 0,
        };
        let now = now_ms();
        let mut by_app: BTreeMap<String, u32> = BTreeMap::new();
        let mut page: Vec<(u64, String, Vec<Brief>)> = Vec::new();
        for (chain, mut rows) in self.all_chains()? {
            rows.retain(|b| b.kind() != Kind::Notification || !muted.contains(b.app()));
            if rows.is_empty() {
                continue;
            }
            // A conversation with your agent counts as agent activity.
            let has_action = rows.iter().any(|b| b.kind() != Kind::Notification);
            let has_notification = rows.iter().any(|b| b.kind() == Kind::Notification);
            let needs = rows.iter().any(Brief::needs_you);
            let at = chain_at(&rows);

            // Put away: only the archived view shows it, and nothing counts it.
            let archived = is_away(put_away.get(&chain), at, now);
            counts.archived += u32::from(archived);
            if archived != (filter == "archived") {
                continue;
            }
            let touches = |app: &str| rows.iter().any(|b| b.app() == app);
            if !archived {
                counts.all += 1;
                counts.agent += u32::from(has_action);
                counts.notifications += u32::from(has_notification);
                counts.needs_you += u32::from(needs);
                let apps: BTreeSet<&str> = rows.iter().map(Brief::app).collect();
                for app in apps.into_iter().filter(|a| !a.is_empty()) {
                    match by_app.get_mut(app) {
                        Some(count) => *count += 1,
                        None => {
                            by_app.insert(app.to_owned(), 1);
                        }
                    }
                }
            }
            let wanted = match filter {
                "agent" => has_action,
                "notifications" => has_notification,
                "needs_you" => needs,
                _ => true,
            };
            if wanted && (app_key.is_empty() || touches(app_key)) && (before == 0 || at < before) {
                page.push((at, chain, rows));
            }
        }
        let mut apps: Vec<AppCount> = by_app
            .into_iter()
            .map(|(app, count)| AppCount { app, count })
            .collect();
        apps.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.app.cmp(&b.app)));

        // Newest activity first; the chain id breaks ties so every device
        // pages identically.
        page.sort_by(|a, b| (b.0, &b.1).cmp(&(a.0, &a.1)));
        let next_before = if page.len() > limit {
            page[limit - 1].0
        } else {
            0
        };
        page.truncate(limit);

        // Only what the page shows is read whole.
        let mut items: Vec<FeedItem> = Vec::with_capacity(page.len());
        for (at, _, rows) in &page {
            let needs = rows.iter().any(Brief::needs_you);
            let mut lead = self.row(lead_of(rows).expect("a chain has at least one row"))?;
            lead.chain_len = u32::try_from(rows.len()).unwrap_or(u32::MAX);
            lead.chain_at = *at;
            lead.needs_you = needs;
            lead.settled_by_you = !needs && rows.iter().any(Brief::settled);
            items.push(lead);
        }

        Ok(FeedPage {
            items,
            counts,
            apps,
            next_before,
        })
    }

    /// Every row in a chain, oldest first: the whole flow, muted apps included.
    /// Of a chain longer than [`MAX_CHAIN_VIEW`], its newest that many;
    /// `chain_len` still says how many it holds.
    #[app::view]
    pub fn chain(&self, chain: String) -> app::Result<Vec<FeedItem>> {
        self.require_reader()?;
        self.chain_items(&chain)
    }

    fn chain_items(&self, chain: &str) -> app::Result<Vec<FeedItem>> {
        Self::check_len("chain", chain, MAX_CHAIN, true)?;
        let mut rows = self.chain_rows(chain)?;
        rows.sort_by(|a, b| (a.at(), a.id()).cmp(&(b.at(), b.id())));
        let len = u32::try_from(rows.len()).unwrap_or(u32::MAX);
        let at = chain_at(&rows);
        let mut items = Vec::new();
        for row in &rows[rows.len().saturating_sub(MAX_CHAIN_VIEW)..] {
            let mut item = self.row(row)?;
            item.chain_len = len;
            item.chain_at = at;
            items.push(item);
        }
        Ok(items)
    }

    /// One row, by id, whichever kind it is.
    #[app::view]
    pub fn item(&self, id: String) -> app::Result<Option<FeedItem>> {
        self.require_reader()?;
        if let Some(a) = self.actions.get(&id)? {
            return Ok(Some(self.action_row(&a)?));
        }
        if let Some(n) = self.notifications.get(&id)? {
            return Ok(Some(self.notification_row(&n)?));
        }
        match self.messages.get(&id)? {
            Some(m) => Ok(Some(self.message_row(&m)?)),
            None => Ok(None),
        }
    }

    /// Every app's actions, newest first: what your agent learned for each
    /// app version, and whether you approved it. An app's newest approved set
    /// is the one in force.
    #[app::view]
    pub fn action_sets(&self) -> app::Result<Vec<ActionSetView>> {
        self.require_reader()?;
        self.action_set_list()
    }

    /// Every lens, newest first: what your agent learned for each app version,
    /// and whether you approved it.
    #[app::view]
    pub fn lenses(&self) -> app::Result<Vec<LensView>> {
        self.require_reader()?;
        let mut out: Vec<LensView> = self
            .lenses
            .entries()?
            .map(|(_, l)| LensView {
                app: l.app,
                application_id: l.application_id,
                spec: l.spec,
                summary: l.summary,
                status: l.status,
                updated_at: l.updated_at,
            })
            .collect();
        out.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.app.cmp(&b.app))
        });
        Ok(out)
    }

    /// Your rules: the pause switch, every app you set a policy for, every
    /// guard (defaults included), your standing rules, and the rules your
    /// agent suggested that wait for you.
    #[app::view]
    pub fn settings(&self) -> app::Result<SettingsView> {
        self.require_reader()?;
        let mut policies: Vec<PolicyView> = self
            .policies
            .entries()?
            .map(|(_, p)| PolicyView {
                app: p.app,
                agent: p.agent,
                notifications: p.notifications,
            })
            .collect();
        policies.sort_by(|a, b| a.app.cmp(&b.app));
        let mut guards = Vec::with_capacity(GUARDS.len());
        for (category, _) in GUARDS {
            guards.push(GuardView {
                category: (*category).to_owned(),
                enabled: self.guard_on(category)?,
            });
        }
        let mut agents: Vec<AgentView> = self
            .presence
            .entries()?
            .map(|(name, p)| AgentView {
                name,
                seen_at: p.seen_at,
            })
            .collect();
        agents.sort_by(|a, b| b.seen_at.cmp(&a.seen_at).then_with(|| a.name.cmp(&b.name)));
        let mut access: Vec<AccessView> = self
            .access
            .entries()?
            .map(|(agent, a)| AccessView {
                agent,
                folders: a.folders,
                shell: a.shell,
                web: a.web,
                updated_at: a.updated_at,
            })
            .collect();
        access.sort_by(|a, b| a.agent.cmp(&b.agent));
        let mut reach: Vec<ReachView> = self
            .reach
            .entries()?
            .map(|(agent, r)| ReachView {
                agent,
                lines: r.lines,
                at: r.at,
            })
            .collect();
        reach.sort_by(|a, b| a.agent.cmp(&b.agent));
        // An app given back to the default agent keeps its record, with no agent.
        let mut assignments: Vec<AssignmentView> = self
            .assignments
            .entries()?
            .filter(|(_, a)| !a.agent.is_empty())
            .map(|(app, a)| AssignmentView {
                app,
                agent: a.agent,
                updated_at: a.updated_at,
            })
            .collect();
        assignments.sort_by(|a, b| a.app.cmp(&b.app));
        Ok(SettingsView {
            owner: env::app_owner(),
            paused: self.is_paused()?,
            policies,
            guards,
            agents,
            rules: self.active_rules()?,
            rule_proposals: self.waiting_rule_proposals()?,
            // Which agent takes a message is set per app now (`assignments`), so
            // clients no longer offer a mode; one a message carries is still kept.
            message_modes: Vec::new(),
            access,
            reach,
            assignments,
            agent_rules: self.active_agent_rules()?,
            action_modes: self.action_mode_list()?,
            agent_accounts: self.agent_account_list()?,
        })
    }
}

/// What [`Hyperfeed::occurrence_of`] found for a notification key.
enum Occurrence {
    /// Already recorded inside the window: another device's report of it.
    Seen(Box<Notification>),
    /// A new event, to be stored under this id.
    New(String),
}

/// A message's first line, cut to a title's length on a character boundary.
fn headline(text: &str) -> String {
    let line = text.lines().next().unwrap_or("").trim();
    if line.len() <= MAX_TITLE {
        return line.to_owned();
    }
    let mut end = MAX_TITLE - '…'.len_utf8();
    while !line.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &line[..end])
}

/// Whether a row is still being carried: an action you approved, asked to
/// retry or to undo; a message of yours waiting for your agent or being
/// answered; a notification you answered, being delivered.
/// Whether you put a chain away and nothing brought it back since.
fn is_away(put: Option<&Archived>, chain_at: u64, now: u64) -> bool {
    put.is_some_and(|a| a.archived && chain_at <= a.at && (a.until == 0 || now < a.until))
}

fn underway(item: &FeedItem) -> bool {
    match item.kind.as_str() {
        KIND_ACTION => matches!(
            item.status.as_str(),
            STATUS_APPROVED | STATUS_RETRYING | STATUS_UNDO_REQUESTED
        ),
        KIND_MESSAGE => {
            item.from == FROM_YOU
                && matches!(item.status.as_str(), STATUS_WAITING | STATUS_THINKING)
        }
        KIND_NOTIFICATION => item.status == STATUS_ANSWERED,
        _ => false,
    }
}

fn outcome_status(outcome: &str) -> &'static str {
    if outcome == "failed" {
        STATUS_FAILED
    } else {
        STATUS_DONE
    }
}
