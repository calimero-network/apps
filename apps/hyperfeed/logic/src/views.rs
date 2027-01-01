//! What the methods take and answer.

use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};

use crate::{
    AccessView, ActionModeView, AgentAccountView, Ask, AssignmentView, Attachment, ReachView, Step,
    TurnStep,
};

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
