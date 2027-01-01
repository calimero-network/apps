//! What your agent does for you: proposed or reported, decided by you, and how it ended.

use calimero_sdk::prelude::*;

use crate::store::{emit, invalid};
use crate::{
    append_step, current, now_ms, Action, ActionInput, Ev, FeedItem, Hyperfeed, SendCall, Step,
    Subject, DECISIONS, MAX_BODY, MAX_HASH, MAX_KEY, MAX_SHORT, MAX_TITLE, MAX_WHY, OUTCOMES,
    STATUS_APPROVED, STATUS_DECLINED, STATUS_DONE, STATUS_FAILED, STATUS_PENDING, STATUS_RETRYING,
    STATUS_UNDONE, STATUS_UNDO_REQUESTED,
};

pub(crate) fn outcome_status(outcome: &str) -> &'static str {
    if outcome == "failed" {
        STATUS_FAILED
    } else {
        STATUS_DONE
    }
}

impl Hyperfeed {
    pub(crate) fn push_step(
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

    /// [`Hyperfeed::record_action`].
    pub(crate) fn action_record(&mut self, mut input: ActionInput) -> app::Result<FeedItem> {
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

    /// [`Hyperfeed::complete_action`].
    pub(crate) fn action_complete(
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

    /// [`Hyperfeed::resolve_action`].
    pub(crate) fn action_resolve(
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
}
