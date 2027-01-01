//! What a feed stores.

use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};

use crate::{MAX_HISTORY, MAX_KEY};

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
pub(crate) fn append_step(history: &mut Vec<Step>, step: Step) {
    history.push(step);
    if history.len() > MAX_HISTORY {
        let excess = history.len() - MAX_HISTORY;
        history.drain(1..=excess);
    }
}

/// The current step: the last one. A history is never empty.
pub(crate) fn current(history: &[Step]) -> &Step {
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
pub(crate) fn reply_subject(app: &str, context: &str, reply_call: &str) -> String {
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
