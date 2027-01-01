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

use calimero_sdk::files;
use calimero_sdk::prelude::*;

mod store;
use store::{emit, invalid, Map};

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

mod archive;
mod checks;
mod events;
mod leases;
mod lenses;
mod limits;
mod messages;
mod notifications;
mod proposals;
mod records;
mod rows;
mod rules;
mod settings;
mod verdict;
mod views;
pub use events::*;
use limits::*;
use messages::*;
pub use records::*;
use rows::*;
pub use views::*;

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
    pub fn record_action(&mut self, input: ActionInput) -> app::Result<FeedItem> {
        self.action_record(input)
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
        self.action_complete(id, outcome, note)
    }

    /// The agent reports whether it carried out your answer to a notification:
    /// sent the reply, cast the vote, accepted the invite.
    pub fn complete_answer(
        &mut self,
        id: String,
        outcome: String,
        note: String,
    ) -> app::Result<FeedItem> {
        self.notification_complete(id, outcome, note)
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
        self.lens_propose(app_key, application_id, spec, summary)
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
        self.message_say(chain, text, attachments, headline, mode)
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
        self.message_answer(id, text)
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
        self.action_resolve(id, decision, answer)
    }

    /// Answer a notification from the feed: the reply to send, the option you
    /// picked, or `""` to confirm. Your agent carries it out in the source app
    /// and reports with [`Hyperfeed::complete_answer`]. A failed delivery can be
    /// answered again.
    pub fn answer_notification(&mut self, id: String, answer: String) -> app::Result<FeedItem> {
        self.notification_answer(id, answer)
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
        self.policy_set(app_key, agent, notifications)
    }

    pub fn set_guard(&mut self, category: String, enabled: bool) -> app::Result<()> {
        self.guard_set(category, enabled)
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
        self.lens_decide(app_key, application_id, decision, seen_at)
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

    /// Your agent says what it is doing on one of your messages it has taken
    /// up (`thinking`): "Running the tests", "Editing ChatView.tsx". Each call
    /// replaces the last, so you see its latest step and nothing piles up.
    pub fn agent_progress(&mut self, id: String, doing: String) -> app::Result<FeedItem> {
        self.message_progress(id, doing)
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
        self.message_work(id, steps, draft)
    }

    /// You ask your agent to stop working on one of your messages. One it has
    /// not taken up yet is closed at once, "Stopped by you"; one it is working
    /// on (`thinking`) keeps the request, and your agent ends its turn and
    /// marks the message failed, "Stopped by you". Asking twice changes
    /// nothing.
    pub fn stop(&mut self, id: String) -> app::Result<FeedItem> {
        self.message_stop(id)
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
        self.lease_claim(chain, session, ttl_ms, agent)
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
        self.lease_renew(chain, session, ttl_ms)
    }

    /// The session lets `chain` go at the end of its turn. Returns whether it
    /// held it: letting go of a chain it does not hold changes nothing.
    pub fn release_chain(&mut self, chain: String, session: String) -> app::Result<bool> {
        self.lease_release(chain, session)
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

    /// Your agent sets a proposal to go ahead at `at` (ms) unless you stop it.
    /// Allowed only where nothing would be lost by it (see
    /// [`Self::autorun_answer`]), up to [`MAX_AUTORUN_AHEAD_MS`] ahead. Setting
    /// it again moves the time; once you stopped it, it stays stopped.
    pub fn schedule_autorun(&mut self, id: String, at: u64) -> app::Result<AutorunView> {
        self.autorun_schedule(id, at)
    }

    /// You stop a proposal's default: it waits for you as any proposal does,
    /// and never goes ahead on its own again.
    pub fn stop_autorun(&mut self, id: String) -> app::Result<AutorunView> {
        self.autorun_stop(id)
    }

    /// Your agent's runtime fires a default once its time came: the proposal
    /// is approved, with its draft as the answer, and your agent carries it out
    /// as any approval. Every check that let it be set is made again; if one
    /// fails now, it is refused and the proposal waits for you.
    pub fn fire_autorun(&mut self, id: String) -> app::Result<FeedItem> {
        self.autorun_fire(id)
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

    /// Add a rule for one agent only: it keeps it after your general rules,
    /// which every agent keeps. Only you add rules; the same rule twice for
    /// the same agent is kept once.
    pub fn add_agent_rule(&mut self, agent: String, text: String) -> app::Result<AgentRuleView> {
        self.agent_rule_add(agent, text)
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
        self.access_set(agent, folders, shell, web)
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
        self.reach_set(name, lines)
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

    /// Every row in a chain, oldest first: the whole flow, muted apps included.
    /// Of a chain longer than [`MAX_CHAIN_VIEW`], its newest that many;
    /// `chain_len` still says how many it holds.
    #[app::view]
    pub fn chain(&self, chain: String) -> app::Result<Vec<FeedItem>> {
        self.require_reader()?;
        self.chain_items(&chain)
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
        self.lens_list()
    }

    /// Your rules: the pause switch, every app you set a policy for, every
    /// guard (defaults included), your standing rules, and the rules your
    /// agent suggested that wait for you.
    #[app::view]
    pub fn settings(&self) -> app::Result<SettingsView> {
        self.settings_view()
    }
}
