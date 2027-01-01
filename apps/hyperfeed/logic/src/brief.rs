//! What the brief reads from your agent beyond the rows: situations and defaults.
//!
//! A **situation** is a task told as one card. Your agent reads what a chain
//! is about (its rows, the chats and issues it links to, what teammates said
//! there) and writes it as a person would brief you: a headline, what is going
//! on, what it recommends, why it ranks where it does, and when it is due. One
//! per chain; each write replaces the last. The rows stay the evidence.
//!
//! A **default** is a proposal that goes ahead at a set time unless you stop
//! it ("sending at 17:00"). Your agent may set one only where nothing would be
//! lost by it: a proposal it could undo, behind no guard, in an app where it
//! may write, while it is not paused. When the time comes, its runtime fires
//! it, and the contract checks all of that again: anything changed since, and
//! the proposal waits for you as before. Your stop always wins: a stopped
//! default never fires, whichever device saw what first.

use calimero_sdk::prelude::*;

use crate::store::{emit, invalid};
use crate::{
    current, now_ms, Action, Ev, FeedItem, Hyperfeed, MAX_CHAIN, STATUS_APPROVED, STATUS_PENDING,
};
use serde::{Deserialize, Serialize};

/// The card's headline: one line.
pub const MAX_SITUATION_HEADLINE: usize = 140;
/// What is going on: a few sentences.
pub const MAX_SITUATION_SUMMARY: usize = 1_000;
/// What your agent recommends.
pub const MAX_SITUATION_RECOMMEND: usize = 400;
/// Why it ranks where it does: "Ronit needs your yes before the memo at 16:00".
pub const MAX_SITUATION_REASON: usize = 240;
/// Who wrote it: "mero-bot@studio".
pub const MAX_SITUATION_AUTHOR: usize = 120;
/// The agent's urgency, 0 (whenever) to 100 (now).
pub const MAX_SITUATION_SCORE: u32 = 100;
/// The answer it suggests: what a reply takes.
pub const MAX_SITUATION_DRAFT: usize = 2_000;
/// How many chains keep a situation; one more drops the one written longest ago.
pub const MAX_SITUATIONS: usize = 200;
/// How far ahead a default may be set.
pub const MAX_AUTORUN_AHEAD_MS: u64 = 7 * 24 * 60 * 60 * 1000;
/// How soon at the earliest: the time you have to see it and stop it.
pub const MIN_AUTORUN_AHEAD_MS: u64 = 10 * 60 * 1000;

/// One chain's situation, kept by chain id. A new one replaces it whole: last
/// writer wins.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Situation {
    pub headline: String,
    pub summary: String,
    pub recommend: String,
    pub reason: String,
    pub score: u32,
    pub due_at: u64,
    pub sources: u32,
    pub apps: u32,
    pub author: String,
    pub draft: String,
    pub draft_for: String,
    pub updated_at: u64,
}

/// What the agent writes: [`crate::Hyperfeed::set_situation`]'s `input`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct SituationInput {
    /// The card's headline, as you would say it: "Launch date: the team
    /// settled on Thursday, and your calendar clashes".
    pub headline: String,
    /// What is going on, in a few sentences.
    pub summary: String,
    /// What your agent recommends you do; may be empty.
    pub recommend: String,
    /// Why it ranks where it does; may be empty.
    pub reason: String,
    /// How pressing your agent judges it, 0 (whenever) to 100 (now).
    pub score: u32,
    /// When it is due (ms), or 0.
    pub due_at: u64,
    /// How many things it read to write this, and in how many apps: "from 7
    /// things in 3 apps". 0 when it does not say.
    pub sources: u32,
    pub apps: u32,
    /// Who writes it: "mero-bot@studio".
    pub author: String,
    /// The answer it suggests to the row `draft_for`, for you to edit and send:
    /// a reply's text, or one of its options. Both may be empty.
    #[serde(default)]
    pub draft: String,
    #[serde(default)]
    pub draft_for: String,
}

/// A chain's situation, as [`crate::Hyperfeed::situations`] returns it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct SituationView {
    pub chain: String,
    pub headline: String,
    pub summary: String,
    pub recommend: String,
    pub reason: String,
    pub score: u32,
    pub due_at: u64,
    pub sources: u32,
    pub apps: u32,
    pub author: String,
    /// The answer it suggests to the row `draft_for`; empty for none.
    pub draft: String,
    pub draft_for: String,
    /// When it was written (ms).
    pub updated_at: u64,
}

fn text(field: &str, value: &str, max: usize, one_line: bool) -> app::Result<String> {
    let value = value.trim();
    if value.len() > max {
        return Err(invalid(format!(
            "{field} is {} bytes, limit is {max}",
            value.len()
        )));
    }
    if one_line && value.contains(['\n', '\r']) {
        return Err(invalid(format!("{field} is one line")));
    }
    Ok(value.to_owned())
}

impl Situation {
    /// The input, trimmed and checked against the limits. A situation has a
    /// headline and says what is going on.
    pub fn from_input(input: SituationInput, updated_at: u64) -> app::Result<Situation> {
        let headline = text("headline", &input.headline, MAX_SITUATION_HEADLINE, true)?;
        let summary = text("summary", &input.summary, MAX_SITUATION_SUMMARY, false)?;
        if headline.is_empty() || summary.is_empty() {
            return Err(invalid(
                "a situation has a headline and says what is going on",
            ));
        }
        if input.score > MAX_SITUATION_SCORE {
            return Err(invalid(format!(
                "score is {}, limit is {MAX_SITUATION_SCORE}",
                input.score
            )));
        }
        if input.apps > input.sources {
            return Err(invalid("apps cannot be more than sources"));
        }
        Ok(Situation {
            headline,
            summary,
            recommend: text(
                "recommend",
                &input.recommend,
                MAX_SITUATION_RECOMMEND,
                false,
            )?,
            reason: text("reason", &input.reason, MAX_SITUATION_REASON, true)?,
            score: input.score,
            due_at: input.due_at,
            sources: input.sources,
            apps: input.apps,
            author: text("author", &input.author, MAX_SITUATION_AUTHOR, true)?,
            draft: text("draft", &input.draft, MAX_SITUATION_DRAFT, false)?,
            draft_for: text("draft_for", &input.draft_for, 256, true)?,
            updated_at,
        })
    }

    pub fn view(&self, chain: &str) -> SituationView {
        SituationView {
            chain: chain.to_owned(),
            headline: self.headline.clone(),
            summary: self.summary.clone(),
            recommend: self.recommend.clone(),
            reason: self.reason.clone(),
            score: self.score,
            due_at: self.due_at,
            sources: self.sources,
            apps: self.apps,
            author: self.author.clone(),
            draft: self.draft.clone(),
            draft_for: self.draft_for.clone(),
            updated_at: self.updated_at,
        }
    }
}

/// A default waiting to go ahead.
pub const AUTORUN_WAITING: &str = "waiting";
/// You stopped it: it waits for you as any proposal does.
pub const AUTORUN_STOPPED: &str = "stopped";
/// It went ahead at its time.
pub const AUTORUN_FIRED: &str = "fired";
/// You decided on the proposal yourself first (approved, declined), so the
/// default has nothing left to do.
pub const AUTORUN_SETTLED: &str = "settled";

/// One proposal's default, kept by the action's id. The time is last-writer-
/// wins by when it was set; stopping and firing only ever turn on, and a stop
/// outranks a fire, so a merge never makes a stopped default go ahead.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Autorun {
    pub chain: String,
    pub at: u64,
    pub set_at: u64,
    pub stopped_at: u64,
    pub fired_at: u64,
}

/// A proposal's default, as [`crate::Hyperfeed::autoruns`] returns it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct AutorunView {
    /// The proposal's action id.
    pub id: String,
    pub chain: String,
    /// When it goes ahead (ms).
    pub at: u64,
    pub set_at: u64,
    /// One of [`AUTORUN_WAITING`], [`AUTORUN_STOPPED`], [`AUTORUN_FIRED`],
    /// [`AUTORUN_SETTLED`].
    pub status: String,
    pub stopped_at: u64,
    pub fired_at: u64,
}

impl Autorun {
    /// Where it stands, given whether its proposal still waits for you.
    pub fn status(&self, pending: bool) -> &'static str {
        if self.stopped_at > 0 {
            AUTORUN_STOPPED
        } else if self.fired_at > 0 {
            AUTORUN_FIRED
        } else if pending {
            AUTORUN_WAITING
        } else {
            AUTORUN_SETTLED
        }
    }

    pub fn view(&self, id: &str, pending: bool) -> AutorunView {
        AutorunView {
            id: id.to_owned(),
            chain: self.chain.clone(),
            at: self.at,
            set_at: self.set_at,
            status: self.status(pending).to_owned(),
            stopped_at: self.stopped_at,
            fired_at: self.fired_at,
        }
    }
}

impl Hyperfeed {
    pub(crate) fn put_situation(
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

    /// Why a proposal may not go ahead on its own, or `None` when it may: it
    /// is pending, your agent could undo it, it is one of the app's actions you
    /// approved, no guard of yours covers it, its
    /// app lets your agent write, your agent is not paused, it is not a draft
    /// only you send, and its ask (if any) has a draft or is a confirm.
    /// Returns the answer the approval would carry.
    pub(crate) fn autorun_answer(&self, action: &Action) -> app::Result<Result<String, String>> {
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

    /// [`Hyperfeed::schedule_autorun`].
    pub(crate) fn autorun_schedule(&mut self, id: String, at: u64) -> app::Result<AutorunView> {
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

    /// [`Hyperfeed::stop_autorun`].
    pub(crate) fn autorun_stop(&mut self, id: String) -> app::Result<AutorunView> {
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

    /// [`Hyperfeed::fire_autorun`].
    pub(crate) fn autorun_fire(&mut self, id: String) -> app::Result<FeedItem> {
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
}
