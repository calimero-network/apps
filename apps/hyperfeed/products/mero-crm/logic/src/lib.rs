//! Hyperfeed CRM: one sales pipeline, shared by the team that works it, on core's
//! component SDK (`calimero-sdk`).
//!
//! One app instance is one pipeline. It holds the stages, the deals moving
//! through them, the people behind those deals, the activities scheduled
//! against them, the notes, and the automations that schedule follow-ups when
//! a deal enters a stage. The app runs on its cluster's leader, which applies
//! every write in one replicated log, so the state is plain tables and v1's
//! CRDT plumbing (a `LwwRegister` per field, hand-written `Mergeable`, writing
//! only the fields that changed, owner stamps on write-once entries) has
//! nothing left to decide:
//!
//! | v1 (`calimero-storage`) | here |
//! |---|---|
//! | `UnorderedMap<String, Stage>` | `stages` table (at most 12 rows) |
//! | `IndexedMap<String, Deal>`, `#[index]` on contact, owner, stage, status | `deals` table; `byCreated`, `byStage`, `byOwner`, `byStatus`, `byContact` indexes; a maintained `perStageStatus` count |
//! | `UnorderedMap<String, Contact>` | `contacts` table |
//! | `IndexedMap<String, Activity>`, `#[index]` on deal | `activities` table, `byDeal` index |
//! | `Authored<IndexedMap<String, Note>>` | `notes` table, `author` a field, `byDeal` index |
//! | `IndexedMap<String, Automation>`, `#[index]` on stage | `automations` table, `byStage` index, maintained `perStage` count |
//! | `WriteOnce<UnorderedMap<String, u64>>` creation stamps | a `createdBy` field on each record |
//! | `LwwRegister<String>` currency, `LwwRegister<u32>` rotting days | `Cell<String>`, `Cell<u32>` |
//!
//! # Who may do what
//!
//! The organization decides who reaches the app: its owner, admins, members
//! and guests. Every one of them may read and work the whole board (stages,
//! deals, people, activities, automations, settings): that is what makes it a
//! shared pipeline, as in v1. The rules v1 kept in storage are checks here, in
//! the method, against `env::caller()`, before anything is written:
//!
//! - only a deal's or a contact's creator may delete it (`deleteDeal`,
//!   `deleteContact`): anyone else gets `Forbidden`;
//! - only a note's author may delete it (`deleteNote`): anyone else gets
//!   `Forbidden`.
//!
//! Every write goes through a method, so there is no "patched node" to defend
//! against: v1's forged-write tests are the same calls made as another account.
//!
//! Everything a client sees differently from v1 (camelCase method and argument
//! names, 64-bit integers as decimal strings, the error shape, list sizes) is
//! in `apps/hyperfeed/products/mero-crm/README.md`, "What changed in the port".

use std::collections::BTreeMap;

use calimero_feed_link as feed_link;
use calimero_sdk::env::Caller;
use calimero_sdk::prelude::*;
use serde::Serialize;

// ── domain constants ─────────────────────────────────────────────────────────

/// Deal lifecycle. A deal is `open` while it sits in a stage; closing it takes
/// it off the board without losing which stage it closed from.
pub const DEAL_STATUSES: [&str; 3] = ["open", "won", "lost"];
/// Activity kinds: the five every CRM in the category converges on.
pub const ACTIVITY_KINDS: [&str; 5] = ["call", "meeting", "task", "email", "deadline"];
/// The pipeline a new instance starts with: (id, name, win probability %).
const DEFAULT_STAGES: [(&str, &str, u32); 5] = [
    ("stage-lead", "Lead in", 10),
    ("stage-qualified", "Qualified", 25),
    ("stage-meeting", "Meeting", 40),
    ("stage-proposal", "Proposal", 60),
    ("stage-negotiation", "Negotiation", 80),
];
const DEFAULT_CURRENCY: &str = "USD";
/// Days a deal may sit in a stage without activity before it is "rotting".
const DEFAULT_ROTTING_DAYS: u32 = 14;
const MAX_STAGES: usize = 12;
/// Rules one stage may carry; `addAutomation` refuses the next one.
const MAX_AUTOMATIONS_PER_STAGE: u32 = 10;
const MAX_NAME_LEN: usize = 120;
/// The longest app id or response id, in bytes: parts of storage keys.
const MAX_APP_ID: usize = 200;
const MAX_TEXT_LEN: usize = 10_000;
const DAY_MS: u64 = 86_400_000;
/// The most rows one list returns: one page of a table.
pub const PAGE: u32 = 1000;

// ── stored records ───────────────────────────────────────────────────────────

/// A column of the pipeline. At most [`MAX_STAGES`], so read whole.
#[derive(Record)]
#[table(key = "id")]
pub struct Stage {
    /// `stage-<ms>-<8 hex>`, or one of the seeded `stage-lead` … ids.
    pub id: String,
    pub name: String,
    /// Win probability in percent, 0..=100. Drives the weighted forecast.
    pub probability: u32,
    /// Sort key. `reorderStages` rewrites every stage's position in one call.
    pub position: u32,
    /// Unix milliseconds; 0 for the seeded stages.
    pub created_at: u64,
}

/// A deal: an opportunity with a value, moving through the stages.
#[derive(Record)]
#[table(
    key = "id",
    index(by_created = ["created_at"]),
    index(by_stage = ["stage_id", "created_at"]),
    index(by_owner = ["owner", "created_at"]),
    index(by_status = ["status", "created_at"]),
    index(by_contact = ["contact_id"]),
    count(per_stage_status = ["stage_id", "status"]),
)]
pub struct Deal {
    /// `deal-<ms>-<8 hex>`.
    pub id: String,
    pub title: String,
    /// Whole units of the pipeline currency.
    pub value: u64,
    pub organization: String,
    pub contact_id: Option<String>,
    /// A display name (a member alias), not an account.
    pub owner: Option<String>,
    pub stage_id: String,
    /// One of [`DEAL_STATUSES`].
    pub status: String,
    pub lost_reason: String,
    /// Expected close date, Unix milliseconds.
    pub expected_close: Option<u64>,
    /// Where the deal came from (referral, inbound, outbound, event, …).
    pub source: String,
    /// When the deal entered its current stage: what "rotting" measures.
    pub stage_entered_at: u64,
    pub closed_at: Option<u64>,
    /// The creator's account. Only they may delete the deal.
    pub created_by: String,
    pub created_at: u64,
}

/// A person the team sells to.
#[derive(Record)]
#[table(key = "id")]
pub struct Contact {
    /// `contact-<ms>-<8 hex>`.
    pub id: String,
    pub name: String,
    pub email: String,
    pub phone: String,
    pub organization: String,
    pub job_title: String,
    /// The creator's account. Only they may delete the contact.
    pub created_by: String,
    pub created_at: u64,
}

/// Something someone has to do: a call, a meeting, a task, an email, a deadline.
#[derive(Record)]
#[table(key = "id", index(by_deal = ["deal_id", "due_at"]))]
pub struct Activity {
    /// `activity-<ms>-<8 hex>`.
    pub id: String,
    pub deal_id: Option<String>,
    pub contact_id: Option<String>,
    /// One of [`ACTIVITY_KINDS`].
    pub kind: String,
    pub subject: String,
    pub due_at: u64,
    pub done: bool,
    pub done_at: Option<u64>,
    pub owner: Option<String>,
    pub note: String,
    /// Set when an automation scheduled it rather than a person.
    pub automation_id: Option<String>,
    pub created_by: String,
    pub created_at: u64,
}

/// A note on a deal. Immutable once written; only its author may delete it.
#[derive(Record)]
#[table(key = "id", index(by_deal = ["deal_id", "created_at"]))]
pub struct Note {
    /// `note-<ms>-<8 hex>`.
    pub id: String,
    pub deal_id: String,
    /// The writer's account.
    pub author: String,
    pub body: String,
    pub created_at: u64,
}

/// "When a deal enters `stage_id`, schedule a `kind` activity called `subject`,
/// due `due_in_days` later."
#[derive(Record)]
#[table(
    key = "id",
    index(by_stage = ["stage_id", "created_at"]),
    count(per_stage = ["stage_id"]),
)]
pub struct Automation {
    /// `auto-<ms>-<8 hex>`.
    pub id: String,
    pub stage_id: String,
    pub kind: String,
    pub subject: String,
    pub due_in_days: u32,
    pub enabled: bool,
    pub created_by: String,
    pub created_at: u64,
}

// ── results ──────────────────────────────────────────────────────────────────
//
// v1's answer shapes, field for field: snake_case names, as the frontend and
// every integration read them. The one wire difference is that a `u64` is a
// decimal string (D20).

#[derive(Debug, Clone, Serialize, AbiType)]
pub struct StageView {
    pub id: String,
    pub name: String,
    pub probability: u32,
    pub position: u32,
}

/// The earliest open activity on a deal: the "next step" the board shows.
#[derive(Debug, Clone, Serialize, serde::Deserialize, AbiType)]
pub struct NextActivity {
    pub id: String,
    pub kind: String,
    pub subject: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub due_at: u64,
}

#[derive(Debug, Clone, Serialize, AbiType)]
pub struct DealView {
    pub id: String,
    pub title: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub value: u64,
    pub organization: String,
    pub contact_id: Option<String>,
    /// The linked person's name, resolved here so the board needs no join.
    pub contact_name: Option<String>,
    pub owner: Option<String>,
    pub stage_id: String,
    pub status: String,
    pub lost_reason: String,
    #[serde(with = "calimero_sdk::json::opt_u64_str")]
    pub expected_close: Option<u64>,
    pub source: String,
    /// Win probability: the stage's while open, 100 when won, 0 when lost.
    pub probability: u32,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub stage_entered_at: u64,
    #[serde(with = "calimero_sdk::json::opt_u64_str")]
    pub closed_at: Option<u64>,
    pub next_activity: Option<NextActivity>,
    pub open_activities: u32,
    /// The most recent completed activity or note, if any.
    #[serde(with = "calimero_sdk::json::opt_u64_str")]
    pub last_touch_at: Option<u64>,
    pub created_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, AbiType)]
pub struct ContactView {
    pub id: String,
    pub name: String,
    pub email: String,
    pub phone: String,
    pub organization: String,
    pub job_title: String,
    pub open_deals: u32,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub won_value: u64,
    pub created_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, AbiType)]
pub struct ActivityView {
    pub id: String,
    pub deal_id: Option<String>,
    /// The deal's title, resolved here so the to-do list needs no join.
    pub deal_title: Option<String>,
    pub contact_id: Option<String>,
    pub kind: String,
    pub subject: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub due_at: u64,
    pub done: bool,
    #[serde(with = "calimero_sdk::json::opt_u64_str")]
    pub done_at: Option<u64>,
    pub owner: Option<String>,
    pub note: String,
    pub automation_id: Option<String>,
    pub created_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, AbiType)]
pub struct NoteView {
    pub id: String,
    pub deal_id: String,
    pub author: String,
    pub body: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
}

#[derive(Debug, Clone, Serialize, AbiType)]
pub struct AutomationView {
    pub id: String,
    pub stage_id: String,
    pub kind: String,
    pub subject: String,
    pub due_in_days: u32,
    pub enabled: bool,
    pub created_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
}

/// A deal with everything the detail page shows.
#[derive(Debug, Clone, Serialize, AbiType)]
pub struct DealDetail {
    pub deal: DealView,
    pub contact: Option<ContactView>,
    /// By due date; at most the first 1,000.
    pub activities: Vec<ActivityView>,
    /// Newest first; at most the newest 1,000.
    pub notes: Vec<NoteView>,
}

#[derive(Debug, Clone, Serialize, AbiType)]
pub struct Settings {
    pub currency: String,
    pub rotting_days: u32,
}

// ── state ────────────────────────────────────────────────────────────────────

/// Where the caller's alerts go, as `myFeed` returns it to them alone: enough to
/// connect their other pipelines to the same feed.
#[derive(Debug, Clone, Serialize, serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MyFeed {
    pub feed: String,
    pub code: String,
    /// When it lapses unless they keep using this app: ms since the epoch.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub until: u64,
}

/// Who let a Forms workspace add deals, and what it is called.
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct FormSource {
    pub name: String,
    pub connected_by: String,
    pub connected_at: u64,
}

/// A Forms workspace that may add deals here.
#[derive(Debug, Clone, Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ConnectedForms {
    pub app: String,
    pub name: String,
    pub connected_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub connected_at: u64,
}

/// One form response, as the deal it should become.
#[derive(Debug, Clone, serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct FormLead {
    /// The response's id in that workspace.
    pub id: String,
    pub stage_id: String,
    pub title: String,
    pub source: String,
    pub name: String,
    pub email: String,
    pub phone: String,
    pub organization: String,
    /// Every answer, as the deal's first note.
    pub note: String,
}

/// The pipeline.
#[app::state(version = 1)]
pub struct Crm {
    stages: Table<Stage>,
    deals: Table<Deal>,
    contacts: Table<Contact>,
    activities: Table<Activity>,
    notes: Table<Note>,
    automations: Table<Automation>,
    /// A three-letter code; `USD` from `init`.
    currency: Cell<String>,
    /// 1..=365; 14 from `init`.
    rotting_days: Cell<u32>,
    /// Account → the Hyperfeed feed its deals, activities and notes are also sent to.
    feeds: UnorderedMap<String, feed_link::Link>,
    /// Forms workspace (its app id) → who let it add deals here.
    form_sources: UnorderedMap<String, FormSource>,
    /// `(Forms workspace, response)` → the deal it became.
    form_deals: UnorderedMap<(String, String), String>,
    /// The team that gives this pipeline to its members, as `init` was told;
    /// none where everyone in the organization has it.
    team: Cell<String>,
    /// Deal → what the board shows of its activities and notes, written with
    /// each of them. A deal from before this was kept has no entry until its next one.
    deal_facts: UnorderedMap<String, DealFacts>,
}

#[app::logic]
impl Crm {
    /// Sets up a new CRM with a five-stage pipeline, US dollars as the currency
    /// and a 14-day rotting threshold. The node runs it once, as the owner,
    /// when the app is created. `team` is the team that gives the pipeline to
    /// its members: alerts and deals from forms stop for someone who leaves it.
    #[app::init]
    pub fn init(team: Option<String>) -> app::Result<Self> {
        let mut crm = Self::load();
        if let Some(team) = team.filter(|t| !t.is_empty()) {
            crm.team.set(&team)?;
        }
        for (position, (id, name, probability)) in DEFAULT_STAGES.iter().enumerate() {
            crm.stages.insert(Stage {
                id: (*id).to_owned(),
                name: (*name).to_owned(),
                probability: *probability,
                position: position as u32,
                created_at: 0,
            })?;
        }
        crm.currency.set(&DEFAULT_CURRENCY.to_owned())?;
        crm.rotting_days.set(&DEFAULT_ROTTING_DAYS)?;
        Ok(crm)
    }

    // ── settings ─────────────────────────────────────────────────────────────

    /// Shows the currency and the number of idle days after which an open deal
    /// counts as rotting.
    #[app::view]
    pub fn get_settings(&self) -> app::Result<Settings> {
        Ok(Settings {
            currency: self
                .currency
                .get()?
                .unwrap_or_else(|| DEFAULT_CURRENCY.to_owned()),
            rotting_days: self
                .rotting_days
                .get()?
                .unwrap_or(DEFAULT_ROTTING_DAYS)
                .clamp(1, 365),
        })
    }

    /// Changes the currency deal values are shown in. Takes a three-letter ISO
    /// 4217 code such as `EUR` (any case; stored upper case), else `Invalid`.
    /// Emits `SettingsChanged`.
    pub fn set_currency(&mut self, currency: String) -> app::Result<()> {
        let code = currency.trim().to_ascii_uppercase();
        if code.len() != 3 || !code.chars().all(|c| c.is_ascii_alphabetic()) {
            return Err(invalid("currency must be a three-letter code such as USD"));
        }
        self.currency.set(&code)?;
        env::emit(Event::SettingsChanged, Audience::All)?;
        Ok(())
    }

    /// Sets how many days without activity make an open deal count as rotting.
    /// Takes 1 to 365, else `Invalid`. Emits `SettingsChanged`.
    pub fn set_rotting_days(&mut self, days: u32) -> app::Result<()> {
        if !(1..=365).contains(&days) {
            return Err(invalid("rotting_days must be between 1 and 365"));
        }
        self.rotting_days.set(&days)?;
        env::emit(Event::SettingsChanged, Audience::All)?;
        Ok(())
    }

    // ── stages ───────────────────────────────────────────────────────────────

    /// Lists the stages of the pipeline, in order.
    #[app::view]
    pub fn list_stages(&self) -> app::Result<Vec<StageView>> {
        Ok(self.sorted_stages()?.iter().map(stage_view).collect())
    }

    /// Adds a stage at the end of the pipeline. Returns its id. Takes a name of
    /// 1 to 120 characters and a win probability of 0 to 100; a pipeline holds
    /// at most 12 stages. Emits `StagesChanged`.
    pub fn add_stage(&mut self, name: String, probability: u32) -> app::Result<String> {
        validate_name("stage name", &name)?;
        validate_probability(probability)?;
        let existing = self.sorted_stages()?;
        if existing.len() >= MAX_STAGES {
            return Err(invalid("a pipeline can have at most 12 stages"));
        }
        let position = existing.last().map(|s| s.position + 1).unwrap_or(0);
        let now = env::time_now();
        let id = new_id("stage", now);
        self.stages.insert(Stage {
            id: id.clone(),
            name: name.trim().to_owned(),
            probability,
            position,
            created_at: now,
        })?;
        env::emit(Event::StagesChanged, Audience::All)?;
        Ok(id)
    }

    /// Renames a stage and changes its chance of winning. `NotFound` for an
    /// unknown stage. Emits `StagesChanged`.
    pub fn update_stage(
        &mut self,
        stage_id: String,
        name: String,
        probability: u32,
    ) -> app::Result<()> {
        validate_name("stage name", &name)?;
        validate_probability(probability)?;
        let name = name.trim().to_owned();
        if !self.stages.update(&stage_id, |s| {
            s.name = name;
            s.probability = probability;
        })? {
            return Err(not_found("stage", &stage_id));
        }
        env::emit(Event::StagesChanged, Audience::All)?;
        Ok(())
    }

    /// Puts the stages of the pipeline in a new order. `stageIds` must name
    /// every stage exactly once (else `Invalid`). Emits `StagesChanged`.
    pub fn reorder_stages(&mut self, stage_ids: Vec<String>) -> app::Result<()> {
        let mut current: Vec<String> = self.sorted_stages()?.into_iter().map(|s| s.id).collect();
        let mut given = stage_ids.clone();
        current.sort();
        given.sort();
        if current != given {
            return Err(invalid("stage_ids must list every stage exactly once"));
        }
        for (position, id) in stage_ids.iter().enumerate() {
            let _ = self.stages.update(id, |s| s.position = position as u32)?;
        }
        env::emit(Event::StagesChanged, Audience::All)?;
        Ok(())
    }

    /// Removes a stage and its automations from the pipeline. Refused
    /// (`Invalid`) while any open deal sits in it, and for the last remaining
    /// stage: a pipeline always has somewhere to put a deal. A closed deal that
    /// closed from it and is reopened later is shown in the first stage. Emits
    /// `StagesChanged`.
    pub fn delete_stage(&mut self, stage_id: String) -> app::Result<()> {
        if !self.stages.contains(&stage_id)? {
            return Err(not_found("stage", &stage_id));
        }
        if self.sorted_stages()?.len() <= 1 {
            return Err(invalid("a pipeline needs at least one stage"));
        }
        let open = self.deals.count(
            "perStageStatus",
            &[
                KeyPart::Str(stage_id.clone()),
                KeyPart::Str("open".to_owned()),
            ],
        )?;
        if open > 0 {
            return Err(invalid("move the open deals out of this stage first"));
        }
        for rule in self.stage_rules(&stage_id)? {
            let _ = self.automations.remove(&rule.id)?;
        }
        let _ = self.stages.remove(&stage_id)?;
        env::emit(Event::StagesChanged, Audience::All)?;
        Ok(())
    }

    // ── deals ────────────────────────────────────────────────────────────────

    /// Adds a new deal to a stage of the pipeline. The caller is recorded as
    /// its creator, and its id is returned. Runs the stage's automations.
    /// `NotFound` for an unknown stage or contact; `Invalid` for a blank title
    /// or a field over 120 characters. Emits `DealCreated`, then
    /// `AutomationFired` per rule that ran.
    // Each argument is a named field of the ABI; a params struct would change it.
    #[allow(clippy::too_many_arguments)]
    pub fn create_deal(
        &mut self,
        title: String,
        value: u64,
        organization: String,
        contact_id: Option<String>,
        stage_id: String,
        owner: Option<String>,
        expected_close: Option<u64>,
        source: String,
    ) -> app::Result<String> {
        let created_by = account()?;
        let id = self.new_deal(
            created_by,
            title,
            value,
            organization,
            contact_id,
            stage_id,
            owner,
            expected_close,
            source,
        )?;
        self.alert_deal(&id, "DealCreated")?;
        Ok(id)
    }

    /// Changes a deal's details. Every field is written. `NotFound` for an
    /// unknown deal or contact. Emits `DealUpdated`.
    #[allow(clippy::too_many_arguments)]
    pub fn update_deal(
        &mut self,
        deal_id: String,
        title: String,
        value: u64,
        organization: String,
        contact_id: Option<String>,
        owner: Option<String>,
        expected_close: Option<u64>,
        source: String,
    ) -> app::Result<()> {
        validate_name("title", &title)?;
        validate_optional_name("organization", &organization)?;
        validate_optional_name("source", &source)?;
        let contact_id = normalize_opt(contact_id);
        if let Some(cid) = &contact_id {
            if !self.contacts.contains(cid)? {
                return Err(not_found("contact", cid));
            }
        }
        let owner = normalize_opt(owner);
        let before = self.load_deal(&deal_id)?.owner;
        let given = owner.is_some() && owner != before;
        if !self.deals.update(&deal_id, |d| {
            d.title = title.trim().to_owned();
            d.value = value;
            d.organization = organization.trim().to_owned();
            d.contact_id = contact_id;
            d.owner = owner;
            d.expected_close = expected_close;
            d.source = source.trim().to_owned();
        })? {
            return Err(not_found("deal", &deal_id));
        }
        env::emit(
            Event::DealUpdated {
                id: deal_id.clone(),
            },
            Audience::All,
        )?;
        if given {
            self.alert_deal(&deal_id, "DealUpdated")?;
        }
        Ok(())
    }

    /// Moves an open deal to another stage. Runs that stage's automations.
    /// Moving to the stage it is already in is a no-op; a closed deal is
    /// `Invalid`. Emits `DealMoved`, then `AutomationFired` per rule that ran.
    pub fn move_deal(&mut self, deal_id: String, stage_id: String) -> app::Result<()> {
        if !self.stages.contains(&stage_id)? {
            return Err(not_found("stage", &stage_id));
        }
        let deal = self.load_deal(&deal_id)?;
        if deal.status != "open" {
            return Err(invalid("reopen a closed deal before moving it"));
        }
        if deal.stage_id == stage_id {
            return Ok(());
        }
        let now = env::time_now();
        let next = stage_id.clone();
        let _ = self.deals.update(&deal_id, |d| {
            d.stage_id = next;
            d.stage_entered_at = now;
        })?;
        env::emit(
            Event::DealMoved {
                id: deal_id.clone(),
                stage_id: stage_id.clone(),
            },
            Audience::All,
        )?;
        let scheduled = self.run_automations(&deal_id, &stage_id, now, &account()?)?;
        self.alert_scheduled(&deal, &scheduled, now)
    }

    /// Closes a deal as won. Emits `DealStatusChanged`.
    pub fn mark_won(&mut self, deal_id: String) -> app::Result<()> {
        self.close_deal(deal_id, "won", String::new())
    }

    /// Closes a deal as lost and records why. The reason is at most 120
    /// characters. Emits `DealStatusChanged`.
    pub fn mark_lost(&mut self, deal_id: String, reason: String) -> app::Result<()> {
        validate_optional_name("reason", &reason)?;
        self.close_deal(deal_id, "lost", reason.trim().to_owned())
    }

    /// Puts a closed deal back on the board, in the stage it closed from, or in
    /// the first stage if that one was deleted. An open deal is left as it is.
    /// Emits `DealStatusChanged`.
    pub fn reopen_deal(&mut self, deal_id: String) -> app::Result<()> {
        if self.load_deal(&deal_id)?.status == "open" {
            return Ok(());
        }
        let now = env::time_now();
        let _ = self.deals.update(&deal_id, |d| {
            d.status = "open".to_owned();
            d.lost_reason = String::new();
            d.closed_at = None;
            d.stage_entered_at = now;
        })?;
        env::emit(
            Event::DealStatusChanged {
                id: deal_id,
                status: "open".to_owned(),
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Lists deals, newest first, optionally narrowed by status, stage or
    /// owner. The filters are exact matches on `status`, `stageId` and `owner`
    /// (`null` for no filter), and at most the newest 1,000 matches come back.
    #[app::view]
    pub fn list_deals(
        &self,
        status: Option<String>,
        stage_id: Option<String>,
        owner: Option<String>,
    ) -> app::Result<Vec<DealView>> {
        let (index, prefix) = match (&stage_id, &owner, &status) {
            (Some(s), _, _) => ("byStage", vec![KeyPart::Str(s.clone())]),
            (None, Some(o), _) => ("byOwner", vec![KeyPart::Str(o.clone())]),
            (None, None, Some(s)) => ("byStatus", vec![KeyPart::Str(s.clone())]),
            (None, None, None) => ("byCreated", Vec::new()),
        };
        let keep = |d: &Deal| {
            status.as_ref().is_none_or(|s| &d.status == s)
                && stage_id.as_ref().is_none_or(|s| &d.stage_id == s)
                && owner
                    .as_ref()
                    .is_none_or(|o| d.owner.as_deref() == Some(o.as_str()))
        };
        let mut rows = Vec::new();
        let mut opts = FindOpts::default().limit(PAGE).reverse();
        loop {
            let page = self.deals.find(index, &prefix, opts)?;
            for deal in page.items {
                if keep(&deal) {
                    rows.push(deal);
                }
            }
            match page.next {
                Some(next) if rows.len() < PAGE as usize => {
                    opts = FindOpts::default().limit(PAGE).reverse().cursor(next);
                }
                _ => break,
            }
        }
        rows.truncate(PAGE as usize);
        let stages = self.stage_index()?;
        let mut out = rows
            .iter()
            .map(|d| self.view_of(d, &stages))
            .collect::<app::Result<Vec<DealView>>>()?;
        out.sort_by(|a, b| (b.created_at, &b.id).cmp(&(a.created_at, &a.id)));
        Ok(out)
    }

    /// Shows one deal with its person, activities and notes. Activities come by
    /// due date and notes newest first, at most 1,000 of each. `NotFound` for
    /// an unknown deal.
    #[app::view]
    pub fn get_deal(&self, deal_id: String) -> app::Result<DealDetail> {
        let deal = self.load_deal(&deal_id)?;
        let activities = self.deal_activities(&deal_id)?;
        let notes = self
            .notes
            .find(
                "byDeal",
                &[KeyPart::Str(deal_id.clone())],
                FindOpts::default().limit(PAGE).reverse(),
            )?
            .items;

        let contact = match &deal.contact_id {
            Some(cid) => self.contact_detail(cid)?,
            None => None,
        };
        let title = BTreeMap::from([(deal_id.clone(), deal.title.clone())]);
        let mut activities: Vec<ActivityView> = activities
            .iter()
            .map(|a| activity_view(a, &title))
            .collect();
        activities.sort_by(|a, b| (a.due_at, &a.id).cmp(&(b.due_at, &b.id)));
        let mut notes: Vec<NoteView> = notes.iter().map(note_view).collect();
        notes.sort_by(|a, b| (b.created_at, &b.id).cmp(&(a.created_at, &a.id)));
        Ok(DealDetail {
            deal: self.view_of(&deal, &self.stage_index()?)?,
            contact,
            activities,
            notes,
        })
    }

    /// Deletes a deal together with its activities and notes. Only its creator
    /// may: anyone else gets `Forbidden`. Emits `DealDeleted`.
    pub fn delete_deal(&mut self, deal_id: String) -> app::Result<()> {
        let deal = self.load_deal(&deal_id)?;
        if deal.created_by != account()? {
            return Err(forbidden("only the creator may delete this deal"));
        }
        // One pass over each `byDeal` index: a row costs its own writes and
        // nothing else (no page read first, no second read of the row).
        let deal = [KeyPart::Str(deal_id.clone())];
        let _ = self.activities.remove_by("byDeal", &deal, u64::MAX)?;
        let _ = self.notes.remove_by("byDeal", &deal, u64::MAX)?;
        let _ = self.deal_facts.remove(&deal_id)?;
        let _ = self.deals.remove(&deal_id)?;
        env::emit(Event::DealDeleted { id: deal_id }, Audience::All)?;
        Ok(())
    }

    // ── contacts ─────────────────────────────────────────────────────────────

    /// Adds a person to the address book. The caller is recorded as their
    /// creator, and their id is returned. A name of 1 to 120 characters, the
    /// other fields at most 120, an email that looks like one (or empty). Emits
    /// `ContactChanged`.
    pub fn create_contact(
        &mut self,
        name: String,
        email: String,
        phone: String,
        organization: String,
        job_title: String,
    ) -> app::Result<String> {
        let created_by = account()?;
        self.new_contact(created_by, name, email, phone, organization, job_title)
    }

    /// Changes a person's details. Follows the same rules as `createContact`.
    /// `NotFound` for an unknown contact. Emits `ContactChanged`.
    pub fn update_contact(
        &mut self,
        contact_id: String,
        name: String,
        email: String,
        phone: String,
        organization: String,
        job_title: String,
    ) -> app::Result<()> {
        validate_contact(&name, &email, &phone, &organization, &job_title)?;
        if !self.contacts.update(&contact_id, |c| {
            c.name = name.trim().to_owned();
            c.email = email.trim().to_owned();
            c.phone = phone.trim().to_owned();
            c.organization = organization.trim().to_owned();
            c.job_title = job_title.trim().to_owned();
        })? {
            return Err(not_found("contact", &contact_id));
        }
        env::emit(Event::ContactChanged { id: contact_id }, Audience::All)?;
        Ok(())
    }

    /// Removes a person from the address book. Only their creator may: anyone
    /// else gets `Forbidden`. Deals keep their history but lose the link. Emits
    /// `ContactChanged`.
    pub fn delete_contact(&mut self, contact_id: String) -> app::Result<()> {
        let Some(contact) = self.contacts.get(&contact_id)? else {
            return Err(not_found("contact", &contact_id));
        };
        if contact.created_by != account()? {
            return Err(forbidden("only the creator may delete this contact"));
        }
        // Unlinking takes a deal out of this index, so the first page shrinks.
        loop {
            let page = self.deals.find(
                "byContact",
                &[KeyPart::Str(contact_id.clone())],
                FindOpts::default().limit(PAGE),
            )?;
            if page.items.is_empty() {
                break;
            }
            for d in page.items {
                let _ = self.deals.update(&d.id, |d| d.contact_id = None)?;
            }
        }
        let _ = self.contacts.remove(&contact_id)?;
        env::emit(Event::ContactChanged { id: contact_id }, Audience::All)?;
        Ok(())
    }

    /// Lists everyone in the address book with their deal totals. By name, at
    /// most the first 1,000.
    #[app::view]
    pub fn list_contacts(&self) -> app::Result<Vec<ContactView>> {
        let mut open: BTreeMap<String, u32> = BTreeMap::new();
        let mut won: BTreeMap<String, u64> = BTreeMap::new();
        for d in scan_all(&self.deals)? {
            if let Some(cid) = d.contact_id {
                match d.status.as_str() {
                    "open" => *open.entry(cid).or_default() += 1,
                    "won" => *won.entry(cid).or_default() += d.value,
                    _ => {}
                }
            }
        }
        let mut out: Vec<ContactView> = scan_all(&self.contacts)?
            .iter()
            .map(|c| {
                contact_view(
                    c,
                    open.get(&c.id).copied().unwrap_or(0),
                    won.get(&c.id).copied().unwrap_or(0),
                )
            })
            .collect();
        out.sort_by(|a, b| (a.name.to_lowercase(), &a.id).cmp(&(b.name.to_lowercase(), &b.id)));
        out.truncate(PAGE as usize);
        Ok(out)
    }

    // ── activities ───────────────────────────────────────────────────────────

    /// Schedules a call, meeting, task, email or deadline, on a deal, a person,
    /// both or neither. Returns its id. `kind` is one of `call`, `meeting`,
    /// `task`, `email`, `deadline`. Emits `ActivityChanged`.
    #[allow(clippy::too_many_arguments)]
    pub fn add_activity(
        &mut self,
        deal_id: Option<String>,
        contact_id: Option<String>,
        kind: String,
        subject: String,
        due_at: u64,
        owner: Option<String>,
        note: String,
    ) -> app::Result<String> {
        let created_by = account()?;
        validate_kind(&kind)?;
        validate_name("subject", &subject)?;
        validate_text("note", &note)?;
        let deal_id = normalize_opt(deal_id);
        let contact_id = normalize_opt(contact_id);
        if let Some(did) = &deal_id {
            if !self.deals.contains(did)? {
                return Err(not_found("deal", did));
            }
        }
        if let Some(cid) = &contact_id {
            if !self.contacts.contains(cid)? {
                return Err(not_found("contact", cid));
            }
        }
        let now = env::time_now();
        let id = new_id("activity", now);
        self.activities.insert(Activity {
            id: id.clone(),
            deal_id: deal_id.clone(),
            contact_id,
            kind,
            subject: subject.trim().to_owned(),
            due_at,
            done: false,
            done_at: None,
            owner: normalize_opt(owner),
            note: note.trim().to_owned(),
            automation_id: None,
            created_by,
            created_at: now,
        })?;
        self.refresh_facts(deal_id.as_deref())?;
        env::emit(Event::ActivityChanged { id: id.clone() }, Audience::All)?;
        self.alert_activity(&id)?;
        Ok(id)
    }

    /// Marks an activity as done, or as not done again. Emits
    /// `ActivityChanged`.
    pub fn set_activity_done(&mut self, activity_id: String, done: bool) -> app::Result<()> {
        let now = env::time_now();
        if !self.activities.update(&activity_id, |a| {
            if a.done != done {
                a.done = done;
                a.done_at = done.then_some(now);
            }
        })? {
            return Err(not_found("activity", &activity_id));
        }
        self.activity_changed(&activity_id)?;
        env::emit(Event::ActivityChanged { id: activity_id }, Audience::All)?;
        Ok(())
    }

    /// Moves an activity to a new due time. Emits `ActivityChanged`.
    pub fn reschedule_activity(&mut self, activity_id: String, due_at: u64) -> app::Result<()> {
        if !self
            .activities
            .update(&activity_id, |a| a.due_at = due_at)?
        {
            return Err(not_found("activity", &activity_id));
        }
        self.activity_changed(&activity_id)?;
        env::emit(Event::ActivityChanged { id: activity_id }, Audience::All)?;
        Ok(())
    }

    /// Deletes an activity. Emits `ActivityChanged`.
    pub fn delete_activity(&mut self, activity_id: String) -> app::Result<()> {
        let Some(activity) = self.activities.get(&activity_id)? else {
            return Err(not_found("activity", &activity_id));
        };
        let _ = self.activities.remove(&activity_id)?;
        self.refresh_facts(activity.deal_id.as_deref())?;
        env::emit(Event::ActivityChanged { id: activity_id }, Audience::All)?;
        Ok(())
    }

    /// Lists scheduled activities by due date. Can be narrowed to one deal
    /// and/or by whether they are done. At most the first 1,000.
    #[app::view]
    pub fn list_activities(
        &self,
        deal_id: Option<String>,
        done: Option<bool>,
    ) -> app::Result<Vec<ActivityView>> {
        let (rows, titles): (Vec<Activity>, BTreeMap<String, String>) = match &deal_id {
            Some(did) => (
                self.deal_activities(did)?,
                self.deals
                    .get(did)?
                    .map(|d| (did.clone(), d.title))
                    .into_iter()
                    .collect(),
            ),
            None => (
                scan_all(&self.activities)?,
                scan_all(&self.deals)?
                    .into_iter()
                    .map(|d| (d.id, d.title))
                    .collect(),
            ),
        };
        let mut out: Vec<ActivityView> = rows
            .iter()
            .filter(|a| done.is_none_or(|want| a.done == want))
            .map(|a| activity_view(a, &titles))
            .collect();
        out.sort_by(|a, b| (a.due_at, &a.id).cmp(&(b.due_at, &b.id)));
        out.truncate(PAGE as usize);
        Ok(out)
    }

    // ── notes ────────────────────────────────────────────────────────────────

    /// Adds a note to a deal. The caller is recorded as its author, and its id
    /// is returned. The note must not be blank and is at most 10,000
    /// characters. Emits `NoteChanged`.
    pub fn add_note(&mut self, deal_id: String, body: String) -> app::Result<String> {
        let author = account()?;
        if body.trim().is_empty() {
            return Err(invalid("note must not be empty"));
        }
        validate_text("note", &body)?;
        let deal = self.load_deal(&deal_id)?;
        let now = env::time_now();
        let id = new_id("note", now);
        self.notes.insert(Note {
            id: id.clone(),
            deal_id: deal_id.clone(),
            author: author.clone(),
            body: body.trim().to_owned(),
            created_at: now,
        })?;
        self.refresh_facts(Some(&deal_id))?;
        env::emit(
            Event::NoteChanged {
                id: id.clone(),
                deal_id,
            },
            Audience::All,
        )?;
        self.alert_note(&deal, &id, &author, body.trim())?;
        Ok(id)
    }

    /// Deletes a note from a deal. Only its author may: anyone else gets
    /// `Forbidden`. Emits `NoteChanged`.
    pub fn delete_note(&mut self, note_id: String) -> app::Result<()> {
        let Some(note) = self.notes.get(&note_id)? else {
            return Err(not_found("note", &note_id));
        };
        if note.author != account()? {
            return Err(forbidden("only the author may delete this note"));
        }
        let _ = self.notes.remove(&note_id)?;
        self.refresh_facts(Some(&note.deal_id))?;
        env::emit(
            Event::NoteChanged {
                id: note_id,
                deal_id: note.deal_id,
            },
            Audience::All,
        )?;
        Ok(())
    }

    // ── automations ──────────────────────────────────────────────────────────

    /// Lists the follow-up rules that run when a deal enters a stage. Oldest
    /// first (at most 12 stages × 10 rules).
    #[app::view]
    pub fn list_automations(&self) -> app::Result<Vec<AutomationView>> {
        let mut out: Vec<AutomationView> = scan_all(&self.automations)?
            .iter()
            .map(automation_view)
            .collect();
        out.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
        Ok(out)
    }

    /// Adds a rule that schedules a follow-up activity whenever a deal enters a
    /// stage. In full: "When a deal enters `stageId`, schedule a `kind`
    /// activity called `subject`, due in `dueInDays` days (at most 365)." At
    /// most 10 per stage. Returns the rule's id. Emits `AutomationsChanged`.
    pub fn add_automation(
        &mut self,
        stage_id: String,
        kind: String,
        subject: String,
        due_in_days: u32,
    ) -> app::Result<String> {
        let created_by = account()?;
        if !self.stages.contains(&stage_id)? {
            return Err(not_found("stage", &stage_id));
        }
        validate_kind(&kind)?;
        validate_name("subject", &subject)?;
        if due_in_days > 365 {
            return Err(invalid("due_in_days must be at most 365"));
        }
        if self
            .automations
            .count("perStage", &[KeyPart::Str(stage_id.clone())])?
            >= u64::from(MAX_AUTOMATIONS_PER_STAGE)
        {
            return Err(invalid("a stage can have at most 10 automations"));
        }
        let now = env::time_now();
        let id = new_id("auto", now);
        self.automations.insert(Automation {
            id: id.clone(),
            stage_id,
            kind,
            subject: subject.trim().to_owned(),
            due_in_days,
            enabled: true,
            created_by,
            created_at: now,
        })?;
        env::emit(Event::AutomationsChanged, Audience::All)?;
        Ok(id)
    }

    /// Turns a follow-up rule on or off. Emits `AutomationsChanged`.
    pub fn set_automation_enabled(
        &mut self,
        automation_id: String,
        enabled: bool,
    ) -> app::Result<()> {
        if !self
            .automations
            .update(&automation_id, |a| a.enabled = enabled)?
        {
            return Err(not_found("automation", &automation_id));
        }
        env::emit(Event::AutomationsChanged, Audience::All)?;
        Ok(())
    }

    /// Deletes a follow-up rule. Emits `AutomationsChanged`.
    pub fn delete_automation(&mut self, automation_id: String) -> app::Result<()> {
        if !self.automations.remove(&automation_id)? {
            return Err(not_found("automation", &automation_id));
        }
        env::emit(Event::AutomationsChanged, Audience::All)?;
        Ok(())
    }

    // ── the person's Hyperfeed feed ──────────────────────────────────────────

    /// Sends what needs the caller here (a deal or an activity given to them, a
    /// note on a deal of theirs) to their Hyperfeed feed too, from now on. `feed` and `code` come
    /// from the feed; `name` is this pipeline's, as the feed lists it; `team` is the
    /// team that gives the caller the pipeline, checked before every alert, and
    /// `null` where everyone in the organization has it. A pipeline that knows its
    /// own team (`init`) checks that one, whatever is passed here.
    pub fn connect_feed(
        &mut self,
        feed: String,
        code: String,
        name: String,
        team: Option<String>,
    ) -> app::Result<()> {
        let me = account()?;
        let team = self.team.get()?.or(team);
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
        if let Some(link) = self.feeds.remove(&account()?)? {
            env::xcall(&link.feed, feed_link::LEAVE, &feed_link::turned_off())?;
        }
        Ok(())
    }

    /// The feed the caller's alerts go to; `null` when none, or when it lapsed.
    #[app::view]
    pub fn my_feed(&self) -> app::Result<Option<MyFeed>> {
        let link = self.feeds.get(&account()?)?;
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

    // ── deals from forms ─────────────────────────────────────────────────────

    /// Lets a Hyperfeed Forms workspace (`app`, its instance in this
    /// organization) add deals here by itself: one per response it sends, to any
    /// of its forms, made in the caller's name. Until this, it is refused, and
    /// again once the caller no longer has the pipeline.
    pub fn connect_forms(&mut self, app: String, name: String) -> app::Result<()> {
        let connected_by = account()?;
        if !self.reaches(&connected_by)? {
            return Err(forbidden(
                "only someone in this pipeline's team may connect a form",
            ));
        }
        let app = app.trim().to_owned();
        if app.is_empty() || app.len() > MAX_APP_ID {
            return Err(invalid("that is not a Forms workspace"));
        }
        validate_optional_name("name", &name)?;
        let source = FormSource {
            name: name.trim().to_owned(),
            connected_by,
            connected_at: env::time_now(),
        };
        let _ = self.form_sources.insert(&app, &source)?;
        env::emit(Event::FormsChanged, Audience::All)
    }

    /// Stops a Forms workspace adding deals. The deals it made stay.
    pub fn disconnect_forms(&mut self, app: String) -> app::Result<()> {
        let _ = account()?;
        let _ = self.form_sources.remove(&app)?;
        env::emit(Event::FormsChanged, Audience::All)
    }

    /// The Forms workspaces that may add deals here.
    #[app::view]
    pub fn connected_forms(&self) -> app::Result<Vec<ConnectedForms>> {
        let _ = account()?;
        self.form_sources
            .iter()
            .map(|entry| {
                let (app, s) = entry?;
                Ok(ConnectedForms {
                    app,
                    name: s.name,
                    connected_by: s.connected_by,
                    connected_at: s.connected_at,
                })
            })
            .collect()
    }

    /// A connected Forms workspace sends one response to become a deal. The
    /// answer goes back as a message (`crmAnswered`): the deal, or why there is
    /// none, since a refusal here would never reach it. The same response sent
    /// twice is one deal.
    #[app::allow(app = "*")]
    pub fn deal_from_form(&mut self, lead: FormLead) -> app::Result<()> {
        let Caller::App(app) = env::caller() else {
            return Err(forbidden("only a form does this"));
        };
        let id = lead.id.clone();
        let made = match self.form_source(&app)? {
            Some(form) => check_lead(&lead).map_or_else(
                |why| Ok(Err(why)),
                |()| self.deal_for(app.clone(), &form, lead).map(Ok),
            )?,
            None => Err("this form is not connected to the pipeline"),
        };
        let (deal, error) = match made {
            Ok(deal) => (deal, ""),
            Err(why) => (String::new(), why),
        };
        env::xcall(
            &app,
            "crmAnswered",
            &serde_json::json!({ "id": id, "deal": deal, "error": error }),
        )
    }

    // ── internal ─────────────────────────────────────────────────────────────

    /// The connected Forms workspace `app`, while whoever connected it still has
    /// the pipeline; its link is dropped when they do not.
    fn form_source(&mut self, app: &String) -> app::Result<Option<FormSource>> {
        let Some(form) = self.form_sources.get(app)? else {
            return Ok(None);
        };
        if self.reaches(&form.connected_by)? {
            return Ok(Some(form));
        }
        let _ = self.form_sources.remove(app)?;
        env::emit(Event::FormsChanged, Audience::All)?;
        Ok(None)
    }

    /// Adds a deal as `created_by`: a person, or whoever connected the form it came from.
    #[allow(clippy::too_many_arguments)]
    fn new_deal(
        &mut self,
        created_by: String,
        title: String,
        value: u64,
        organization: String,
        contact_id: Option<String>,
        stage_id: String,
        owner: Option<String>,
        expected_close: Option<u64>,
        source: String,
    ) -> app::Result<String> {
        validate_name("title", &title)?;
        validate_optional_name("organization", &organization)?;
        validate_optional_name("source", &source)?;
        if !self.stages.contains(&stage_id)? {
            return Err(not_found("stage", &stage_id));
        }
        let contact_id = normalize_opt(contact_id);
        if let Some(cid) = &contact_id {
            if !self.contacts.contains(cid)? {
                return Err(not_found("contact", cid));
            }
        }
        let now = env::time_now();
        let id = new_id("deal", now);
        self.deals.insert(Deal {
            id: id.clone(),
            title: title.trim().to_owned(),
            value,
            organization: organization.trim().to_owned(),
            contact_id,
            owner: normalize_opt(owner),
            stage_id: stage_id.clone(),
            status: "open".to_owned(),
            lost_reason: String::new(),
            expected_close,
            source: source.trim().to_owned(),
            stage_entered_at: now,
            closed_at: None,
            created_by: created_by.clone(),
            created_at: now,
        })?;
        env::emit(
            Event::DealCreated {
                id: id.clone(),
                stage_id: stage_id.clone(),
            },
            Audience::All,
        )?;
        let _ = self.run_automations(&id, &stage_id, now, &created_by)?;
        Ok(id)
    }

    fn new_contact(
        &mut self,
        created_by: String,
        name: String,
        email: String,
        phone: String,
        organization: String,
        job_title: String,
    ) -> app::Result<String> {
        validate_contact(&name, &email, &phone, &organization, &job_title)?;
        let now = env::time_now();
        let id = new_id("contact", now);
        self.contacts.insert(Contact {
            id: id.clone(),
            name: name.trim().to_owned(),
            email: email.trim().to_owned(),
            phone: phone.trim().to_owned(),
            organization: organization.trim().to_owned(),
            job_title: job_title.trim().to_owned(),
            created_by,
            created_at: now,
        })?;
        env::emit(Event::ContactChanged { id: id.clone() }, Audience::All)?;
        Ok(id)
    }

    /// The deal `form` made for this response before, or a new one: a contact
    /// (the one with the same email, when there is one), the deal, and a note
    /// with every answer.
    fn deal_for(&mut self, app: String, form: &FormSource, lead: FormLead) -> app::Result<String> {
        let key = (app, lead.id);
        if let Some(deal) = self.form_deals.get(&key)? {
            return Ok(deal);
        }
        let by = form.connected_by.clone();
        let email = lead.email.trim().to_lowercase();
        let known = if email.is_empty() {
            None
        } else {
            scan_all(&self.contacts)?
                .into_iter()
                .find(|c| c.email.to_lowercase() == email)
        };
        let contact_id = match known {
            Some(c) => c.id,
            None => self.new_contact(
                by.clone(),
                lead.name,
                lead.email,
                lead.phone,
                lead.organization.clone(),
                String::new(),
            )?,
        };
        // A stage deleted since the form was connected must not lose the deal.
        let stage_id = if self.stages.contains(&lead.stage_id)? {
            lead.stage_id
        } else {
            self.sorted_stages()?
                .into_iter()
                .next()
                .map(|s| s.id)
                .ok_or_else(|| not_found("stage", &lead.stage_id))?
        };
        let id = self.new_deal(
            by.clone(),
            lead.title,
            0,
            lead.organization,
            Some(contact_id),
            stage_id,
            None,
            None,
            lead.source,
        )?;
        if !lead.note.trim().is_empty() {
            let now = env::time_now();
            self.notes.insert(Note {
                id: new_id("note", now),
                deal_id: id.clone(),
                author: by,
                body: lead.note.trim().to_owned(),
                created_at: now,
            })?;
            self.refresh_facts(Some(&id))?;
        }
        let _ = self.form_deals.insert(&key, &id)?;
        Ok(id)
    }

    /// Every stage, in pipeline order (at most 12, one page).
    fn sorted_stages(&self) -> app::Result<Vec<Stage>> {
        let mut stages = self.stages.scan(FindOpts::default().limit(PAGE))?.items;
        stages.sort_by(|a, b| (a.position, &a.id).cmp(&(b.position, &b.id)));
        Ok(stages)
    }

    /// A stage's rules, oldest first (at most 10, one page).
    fn stage_rules(&self, stage_id: &str) -> app::Result<Vec<Automation>> {
        Ok(self
            .automations
            .find(
                "byStage",
                &[KeyPart::Str(stage_id.to_owned())],
                FindOpts::default().limit(PAGE),
            )?
            .items)
    }

    /// A deal's activities, by due date: at most the first 1,000.
    fn deal_activities(&self, deal_id: &str) -> app::Result<Vec<Activity>> {
        Ok(self
            .activities
            .find(
                "byDeal",
                &[KeyPart::Str(deal_id.to_owned())],
                FindOpts::default().limit(PAGE),
            )?
            .items)
    }

    fn load_deal(&self, id: &str) -> app::Result<Deal> {
        self.deals.get(id)?.ok_or_else(|| not_found("deal", id))
    }

    /// One person, with their deal totals read through the `byContact` index.
    fn contact_detail(&self, id: &str) -> app::Result<Option<ContactView>> {
        let Some(c) = self.contacts.get(id)? else {
            return Ok(None);
        };
        let (mut open, mut won) = (0u32, 0u64);
        let mut opts = FindOpts::default().limit(PAGE);
        loop {
            let page = self
                .deals
                .find("byContact", &[KeyPart::Str(id.to_owned())], opts)?;
            for d in page.items {
                match d.status.as_str() {
                    "open" => open += 1,
                    "won" => won += d.value,
                    _ => {}
                }
            }
            match page.next {
                Some(next) => opts = FindOpts::default().limit(PAGE).cursor(next),
                None => break,
            }
        }
        Ok(Some(contact_view(&c, open, won)))
    }

    fn close_deal(&mut self, deal_id: String, status: &str, reason: String) -> app::Result<()> {
        let now = env::time_now();
        let next = status.to_owned();
        if !self.deals.update(&deal_id, |d| {
            d.status = next;
            d.lost_reason = reason;
            d.closed_at = Some(now);
        })? {
            return Err(not_found("deal", &deal_id));
        }
        env::emit(
            Event::DealStatusChanged {
                id: deal_id,
                status: status.to_owned(),
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Schedules the stage's enabled rules against the deal, oldest rule
    /// first. The activity is owned by the deal's owner, so the follow-up lands
    /// on the right person's list, and is created by the caller who moved it.
    /// The subjects it scheduled.
    fn run_automations(
        &mut self,
        deal_id: &str,
        stage_id: &str,
        now: u64,
        created_by: &str,
    ) -> app::Result<Vec<String>> {
        let rules: Vec<Automation> = self
            .stage_rules(stage_id)?
            .into_iter()
            .filter(|a| a.enabled)
            .take(MAX_AUTOMATIONS_PER_STAGE as usize)
            .collect();
        if rules.is_empty() {
            return Ok(Vec::new());
        }
        let (owner, contact_id) = self
            .deals
            .get(deal_id)?
            .map(|d| (d.owner, d.contact_id))
            .unwrap_or((None, None));
        let mut scheduled = Vec::with_capacity(rules.len());
        for rule in rules {
            scheduled.push(rule.subject.clone());
            let id = new_id("activity", now);
            self.activities.insert(Activity {
                id,
                deal_id: Some(deal_id.to_owned()),
                contact_id: contact_id.clone(),
                kind: rule.kind.clone(),
                subject: rule.subject.clone(),
                due_at: now + u64::from(rule.due_in_days.min(365)) * DAY_MS,
                done: false,
                done_at: None,
                owner: owner.clone(),
                note: String::new(),
                automation_id: Some(rule.id.clone()),
                created_by: created_by.to_owned(),
                created_at: now,
            })?;
            env::emit(
                Event::AutomationFired {
                    automation_id: rule.id,
                    deal_id: deal_id.to_owned(),
                },
                Audience::All,
            )?;
        }
        self.refresh_facts(Some(deal_id))?;
        Ok(scheduled)
    }

    /// Whether `who` is still in the organization and, where the pipeline knows
    /// its team, in that team.
    fn reaches(&self, who: &str) -> app::Result<bool> {
        Ok(env::org_role(who).is_some()
            && self.team.get()?.is_none_or(|team| env::in_team(who, &team)))
    }

    /// The feed `who`'s alerts go to, while they may still see this pipeline: not for
    /// what they did themselves (`by`).
    fn feed_of(&self, who: &String, by: &str) -> app::Result<Option<feed_link::Link>> {
        if who == by || !self.reaches(who)? {
            return Ok(None);
        }
        let link = self.feeds.get(who)?;
        Ok(link.filter(|l| {
            l.live(env::time_now()) && l.team.as_ref().is_none_or(|t| env::in_team(who, t))
        }))
    }

    /// Renews `who`'s link to their feed: they just used the pipeline, so they still reach it.
    fn keep_feed(&mut self, who: &String) -> app::Result<()> {
        let now = env::time_now();
        if let Some(link) = self.feeds.get(who)?.and_then(|l| l.renewed(now)) {
            let _ = self.feeds.insert(who, &link)?;
        }
        Ok(())
    }

    /// Tells the deal's owner, on their feed, that it is theirs now, unless they took it themselves.
    fn alert_deal(&mut self, deal_id: &str, event: &'static str) -> app::Result<()> {
        let me = account()?;
        self.keep_feed(&me)?;
        let deal = self.load_deal(deal_id)?;
        let Some(link) = self.feed_of_owner(deal.owner.as_ref(), &me)? else {
            return Ok(());
        };
        let stage = self.stages.get(&deal.stage_id)?.map(|s| s.name);
        let mut detail = format!(
            "{} · {}",
            money(deal.value, &self.currency.get()?.unwrap_or_default()),
            stage.unwrap_or_default()
        );
        if !deal.organization.is_empty() {
            detail = format!("{detail}\n{}", deal.organization);
        }
        let note = feed_link::Note {
            // Given again later is news again.
            key: format!("{deal_id}:given:{}", env::time_now()),
            event,
            kind: feed_link::Kind::Assignment,
            title: format!("Your deal now: {}", deal.title),
            body: detail.clone(),
            // Names live in the organization: the feed reads it from `from_id`.
            from: String::new(),
            place: link.name.clone(),
            needs_you: true,
            fields: serde_json::json!({
                "from_id": me, "what": deal.title, "detail": detail, "where": link.name,
                "item": deal_id,
            }),
            reply: Some(note_reply(deal_id)),
        };
        env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))
    }

    /// Tells whoever an activity was given to that it is theirs to do.
    fn alert_activity(&mut self, activity_id: &str) -> app::Result<()> {
        let me = account()?;
        self.keep_feed(&me)?;
        let Some(activity) = self.activities.get(activity_id)? else {
            return Ok(());
        };
        let Some(link) = self.feed_of_owner(activity.owner.as_ref(), &me)? else {
            return Ok(());
        };
        let deal = match &activity.deal_id {
            Some(id) => self.deals.get(id)?,
            None => None,
        };
        let place = deal.as_ref().map_or_else(
            || link.name.clone(),
            |d| format!("{}: {}", link.name, d.title),
        );
        let note = feed_link::Note {
            key: activity.id.clone(),
            event: "ActivityChanged",
            kind: feed_link::Kind::Assignment,
            title: format!("For you to do: {}", activity.subject),
            body: activity.note.clone(),
            from: String::new(),
            place: place.clone(),
            needs_you: true,
            fields: serde_json::json!({
                "from_id": me, "what": activity.subject, "detail": activity.note,
                "due": activity.due_at.to_string(), "where": place,
                // Where its row opens: the deal it is on.
                "item": deal.as_ref().map_or("", |d| d.id.as_str()),
            }),
            reply: deal.map(|d| note_reply(&d.id)),
        };
        env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))
    }

    /// Tells the deal's owner what the stage's automations scheduled for them
    /// when someone else moved it: one note, however many rules ran.
    fn alert_scheduled(&mut self, deal: &Deal, subjects: &[String], now: u64) -> app::Result<()> {
        let me = account()?;
        self.keep_feed(&me)?;
        if subjects.is_empty() {
            return Ok(());
        }
        let Some(link) = self.feed_of_owner(deal.owner.as_ref(), &me)? else {
            return Ok(());
        };
        let what = subjects.join(", ");
        let place = format!("{}: {}", link.name, deal.title);
        let note = feed_link::Note {
            key: format!("{}:scheduled:{now}", deal.id),
            event: "AutomationFired",
            kind: feed_link::Kind::Assignment,
            title: format!("Next on {}: {what}", deal.title),
            body: String::new(),
            from: String::new(),
            place: place.clone(),
            needs_you: true,
            fields: serde_json::json!({
                "from_id": me, "what": what, "where": place, "item": deal.id,
            }),
            reply: Some(note_reply(&deal.id)),
        };
        env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))
    }

    /// Tells whoever added the deal and whoever has it about a note on it.
    fn alert_note(
        &mut self,
        deal: &Deal,
        note_id: &str,
        author: &String,
        body: &str,
    ) -> app::Result<()> {
        self.keep_feed(author)?;
        let mut to = vec![&deal.created_by];
        to.extend(deal.owner.iter().filter(|o| **o != deal.created_by));
        for who in to {
            let Some(link) = self.feed_of(who, author)? else {
                continue;
            };
            let note = feed_link::Note {
                key: note_id.to_owned(),
                event: "NoteChanged",
                kind: feed_link::Kind::Message,
                title: format!("Added a note to {}", deal.title),
                body: body.to_owned(),
                from: String::new(),
                place: link.name.clone(),
                needs_you: true,
                fields: serde_json::json!({
                    "from_id": author, "text": body,
                    "where": format!("{}: {}", link.name, deal.title), "is_dm": false,
                    "item": deal.id,
                }),
                reply: Some(note_reply(&deal.id)),
            };
            env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))?;
        }
        Ok(())
    }

    /// [`Self::feed_of`] for an `owner` field, which may hold a name from
    /// before owners were accounts: that has no feed.
    fn feed_of_owner(
        &self,
        owner: Option<&String>,
        by: &str,
    ) -> app::Result<Option<feed_link::Link>> {
        owner.map_or(Ok(None), |who| self.feed_of(who, by))
    }

    /// Stage probabilities and the first stage: small, read whole.
    fn stage_index(&self) -> app::Result<StageIndex> {
        let stages = self.sorted_stages()?;
        Ok(StageIndex {
            first: stages.first().map(|s| s.id.clone()),
            probability: stages
                .into_iter()
                .map(|s| (s.id, s.probability.min(100)))
                .collect(),
        })
    }

    /// A deal as the board shows it: its own row, its facts and its person's
    /// name, so a page of deals reads no note and no other deal's activities.
    fn view_of(&self, deal: &Deal, stages: &StageIndex) -> app::Result<DealView> {
        let facts = match self.deal_facts.get(&deal.id)? {
            Some(facts) => facts,
            None => self.read_facts(&deal.id)?,
        };
        let contact_name = match &deal.contact_id {
            Some(id) => self.contacts.get(id)?.map(|c| c.name),
            None => None,
        };
        Ok(deal_view(deal, stages, facts, contact_name))
    }

    /// Writes what the board shows of the deal's activities and notes, after one changed.
    fn refresh_facts(&mut self, deal_id: Option<&str>) -> app::Result<()> {
        if let Some(id) = deal_id {
            let facts = self.read_facts(id)?;
            let _ = self.deal_facts.insert(&id.to_owned(), &facts)?;
        }
        Ok(())
    }

    /// [`Self::refresh_facts`] for the deal this activity is on, if any.
    fn activity_changed(&mut self, activity_id: &str) -> app::Result<()> {
        let deal = self.activities.get(activity_id)?.and_then(|a| a.deal_id);
        self.refresh_facts(deal.as_deref())
    }

    /// The deal's facts from its activities and its newest note.
    fn read_facts(&self, deal_id: &str) -> app::Result<DealFacts> {
        let newest = self.notes.find(
            "byDeal",
            &[KeyPart::Str(deal_id.to_owned())],
            FindOpts::default().limit(1).reverse(),
        )?;
        let mut facts = DealFacts {
            last_touch: newest.items.first().map(|n| n.created_at),
            ..DealFacts::default()
        };
        for a in &self.deal_activities(deal_id)? {
            facts.add_activity(a);
        }
        Ok(facts)
    }
}

/// What the records of `lead` would refuse, said before any is written.
fn check_lead(lead: &FormLead) -> Result<(), &'static str> {
    if lead.id.is_empty() || lead.id.len() > MAX_APP_ID {
        return Err("the response has no id");
    }
    let ok = validate_name("title", &lead.title)
        .and_then(|()| validate_optional_name("source", &lead.source))
        .and_then(|()| {
            validate_contact(&lead.name, &lead.email, &lead.phone, &lead.organization, "")
        })
        .and_then(|()| validate_text("note", &lead.note));
    ok.map_err(|_| "the answers do not fit a contact and a deal")
}

/// How a feed answers for its owner: a note on the deal.
fn note_reply(deal_id: &str) -> feed_link::Reply {
    feed_link::Reply {
        prompt: "Add a note to the deal".to_owned(),
        method: "add_note",
        args: serde_json::json!({ "deal_id": deal_id, "body": "=answer" }),
    }
}

/// A typed failure: `422 APP_ERROR` with `{ code, fields }` on the wire. v1's
/// `"not found: …"`, `"invalid input: …"` and `"forbidden: …"` messages, with
/// the prefix as the code.
#[app::error]
pub enum Error {
    /// No `what` (`stage`, `deal`, `contact`, `activity`, `note`, `automation`)
    /// with this id.
    NotFound { what: String, id: String },
    /// An argument broke a rule; `message` says which.
    Invalid { message: String },
    /// The caller is not the record's creator or the note's author.
    Forbidden { message: String },
}

/// A change to the pipeline, emitted to everyone the app reaches after the
/// write that caused it. v1's events, with camelCase field names. The frontend
/// re-reads on any of them; they are the audit trail an integration follows.
#[app::event]
pub enum Event {
    /// A deal was added to the pipeline.
    DealCreated { id: String, stage_id: String },
    /// One of a deal's fields (title, value, contact, owner, …) changed.
    DealUpdated { id: String },
    /// A deal moved to another stage.
    DealMoved { id: String, stage_id: String },
    /// A deal was closed as won, closed as lost, or reopened.
    DealStatusChanged { id: String, status: String },
    /// A deal was deleted, with its activities and notes.
    DealDeleted { id: String },
    /// A person was added, edited or removed.
    ContactChanged { id: String },
    /// An activity was scheduled, completed, rescheduled or deleted.
    ActivityChanged { id: String },
    /// A Forms workspace was connected or disconnected.
    FormsChanged,
    /// An automation scheduled an activity when a deal entered a stage.
    AutomationFired {
        automation_id: String,
        deal_id: String,
    },
    /// A note was added to or removed from a deal.
    NoteChanged { id: String, deal_id: String },
    /// A stage was added, renamed, re-weighted, reordered or removed.
    StagesChanged,
    /// An automation rule was added, toggled or removed.
    AutomationsChanged,
    /// The pipeline's currency or rotting threshold changed.
    SettingsChanged,
}

// ── views ────────────────────────────────────────────────────────────────────

/// What the board shows of a deal's activities and notes.
#[derive(Debug, Clone, Default, Serialize, serde::Deserialize)]
pub struct DealFacts {
    next: Option<NextActivity>,
    open: u32,
    last_touch: Option<u64>,
}

impl DealFacts {
    fn add_activity(&mut self, a: &Activity) {
        if a.done {
            if let Some(at) = a.done_at {
                self.last_touch = self.last_touch.max(Some(at));
            }
        } else {
            self.open += 1;
            let sooner = self
                .next
                .as_ref()
                .is_none_or(|n| (a.due_at, &a.id) < (n.due_at, &n.id));
            if sooner {
                self.next = Some(NextActivity {
                    id: a.id.clone(),
                    kind: a.kind.clone(),
                    subject: a.subject.clone(),
                    due_at: a.due_at,
                });
            }
        }
    }
}

struct StageIndex {
    probability: BTreeMap<String, u32>,
    /// Where a deal whose stage was deleted under it is shown: the first stage.
    first: Option<String>,
}

fn deal_view(
    d: &Deal,
    stages: &StageIndex,
    facts: DealFacts,
    contact_name: Option<String>,
) -> DealView {
    // A closed deal reopened after its stage was deleted would otherwise sit in
    // a column that no longer exists, invisible on every board.
    let stage_id = if stages.probability.contains_key(&d.stage_id) {
        d.stage_id.clone()
    } else {
        stages.first.clone().unwrap_or_else(|| d.stage_id.clone())
    };
    let probability = match d.status.as_str() {
        "won" => 100,
        "lost" => 0,
        _ => stages.probability.get(&stage_id).copied().unwrap_or(0),
    };
    DealView {
        id: d.id.clone(),
        title: d.title.clone(),
        value: d.value,
        organization: d.organization.clone(),
        contact_name,
        contact_id: d.contact_id.clone(),
        owner: d.owner.clone(),
        stage_id,
        status: d.status.clone(),
        lost_reason: d.lost_reason.clone(),
        expected_close: d.expected_close,
        source: d.source.clone(),
        probability,
        stage_entered_at: d.stage_entered_at,
        closed_at: d.closed_at,
        next_activity: facts.next,
        open_activities: facts.open,
        last_touch_at: facts.last_touch,
        created_by: d.created_by.clone(),
        created_at: d.created_at,
    }
}

fn stage_view(s: &Stage) -> StageView {
    StageView {
        id: s.id.clone(),
        name: s.name.clone(),
        probability: s.probability.min(100),
        position: s.position,
    }
}

fn contact_view(c: &Contact, open_deals: u32, won_value: u64) -> ContactView {
    ContactView {
        id: c.id.clone(),
        name: c.name.clone(),
        email: c.email.clone(),
        phone: c.phone.clone(),
        organization: c.organization.clone(),
        job_title: c.job_title.clone(),
        open_deals,
        won_value,
        created_by: c.created_by.clone(),
        created_at: c.created_at,
    }
}

fn activity_view(a: &Activity, titles: &BTreeMap<String, String>) -> ActivityView {
    ActivityView {
        id: a.id.clone(),
        deal_title: a.deal_id.as_ref().and_then(|d| titles.get(d).cloned()),
        deal_id: a.deal_id.clone(),
        contact_id: a.contact_id.clone(),
        kind: a.kind.clone(),
        subject: a.subject.clone(),
        due_at: a.due_at,
        done: a.done,
        done_at: a.done_at,
        owner: a.owner.clone(),
        note: a.note.clone(),
        automation_id: a.automation_id.clone(),
        created_by: a.created_by.clone(),
        created_at: a.created_at,
    }
}

fn note_view(n: &Note) -> NoteView {
    NoteView {
        id: n.id.clone(),
        deal_id: n.deal_id.clone(),
        author: n.author.clone(),
        body: n.body.clone(),
        created_at: n.created_at,
    }
}

fn automation_view(a: &Automation) -> AutomationView {
    AutomationView {
        id: a.id.clone(),
        stage_id: a.stage_id.clone(),
        kind: a.kind.clone(),
        subject: a.subject.clone(),
        due_in_days: a.due_in_days,
        enabled: a.enabled,
        created_by: a.created_by.clone(),
        created_at: a.created_at,
    }
}

// ── helpers ──────────────────────────────────────────────────────────────────

/// Every row of a table, page by page.
fn scan_all<T: calimero_sdk::Record>(table: &Table<T>) -> app::Result<Vec<T>> {
    let mut out = Vec::new();
    let mut opts = FindOpts::default().limit(PAGE);
    loop {
        let page = table.scan(opts)?;
        out.extend(page.items);
        match page.next {
            Some(next) => opts = FindOpts::default().limit(PAGE).cursor(next),
            None => return Ok(out),
        }
    }
}

/// The account the caller acts for (a signed-in account, or an API key acting
/// for one): what `created_by` and `author` record.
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

/// `Some("")` / `Some("  ")` mean "none": the form sends empty strings.
fn normalize_opt(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_owned()).filter(|s| !s.is_empty())
}

fn not_found(what: &str, id: &str) -> AppError {
    Error::NotFound {
        what: what.to_owned(),
        id: id.to_owned(),
    }
    .into()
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

fn validate_name(field: &str, v: &str) -> app::Result<()> {
    if v.trim().is_empty() {
        return Err(invalid(format!("{field} must not be empty")));
    }
    validate_optional_name(field, v)
}

fn validate_optional_name(field: &str, v: &str) -> app::Result<()> {
    if v.trim().chars().count() > MAX_NAME_LEN {
        return Err(invalid(format!(
            "{field} must be at most {MAX_NAME_LEN} characters"
        )));
    }
    Ok(())
}

fn validate_text(field: &str, v: &str) -> app::Result<()> {
    if v.chars().count() > MAX_TEXT_LEN {
        return Err(invalid(format!(
            "{field} must be at most {MAX_TEXT_LEN} characters"
        )));
    }
    Ok(())
}

/// A deal's value as an alert says it: `$12,900`, or `12,900 CHF` for a currency with no sign of its own.
fn money(value: u64, currency: &str) -> String {
    let digits = value.to_string();
    let mut grouped = String::new();
    for (i, d) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            grouped.push(',');
        }
        grouped.push(d);
    }
    match currency {
        "USD" => format!("${grouped}"),
        "EUR" => format!("€{grouped}"),
        "GBP" => format!("£{grouped}"),
        _ => format!("{grouped} {currency}"),
    }
}

fn validate_probability(p: u32) -> app::Result<()> {
    if p > 100 {
        return Err(invalid("probability must be between 0 and 100"));
    }
    Ok(())
}

fn validate_kind(kind: &str) -> app::Result<()> {
    if ACTIVITY_KINDS.contains(&kind) {
        Ok(())
    } else {
        Err(invalid(format!("kind must be one of {ACTIVITY_KINDS:?}")))
    }
}

fn validate_contact(
    name: &str,
    email: &str,
    phone: &str,
    organization: &str,
    job_title: &str,
) -> app::Result<()> {
    validate_name("name", name)?;
    validate_optional_name("email", email)?;
    validate_optional_name("phone", phone)?;
    validate_optional_name("organization", organization)?;
    validate_optional_name("job_title", job_title)?;
    let email = email.trim();
    if !email.is_empty() && (!email.contains('@') || email.contains(' ')) {
        return Err(invalid("email must look like name@example.com"));
    }
    Ok(())
}
