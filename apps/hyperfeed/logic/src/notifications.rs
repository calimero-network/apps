//! What an app sent you: recording it once, and answering it.

use calimero_sdk::prelude::*;

use crate::store::{emit, invalid};
use crate::{
    append_step, current, now_ms, reply_subject, Ev, FeedItem, Hyperfeed, Notification,
    NotificationInput, Step, Typed, DEDUPE_WINDOW_MS, MAX_BODY, MAX_KEY, MAX_OCCURRENCES,
    MAX_SHORT, MAX_TITLE, MAX_WHY, STATUS_ANSWERED, STATUS_DELIVERED, STATUS_FAILED,
    STATUS_RECEIVED,
};

/// What [`Hyperfeed::occurrence_of`] found for a notification key.
pub(crate) enum Occurrence {
    /// Already recorded inside the window: another device's report of it.
    Seen(Box<Notification>),
    /// A new event, to be stored under this id.
    New(String),
}

impl Hyperfeed {
    /// Whether `key` at `now` is an event already recorded, or which id a new
    /// one gets: the key itself, then `<key>#1`, `<key>#2`, … in order. Only the
    /// latest occurrence can be the one being re-reported.
    pub(crate) fn occurrence_of(&self, key: &str, now: u64) -> app::Result<Occurrence> {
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

    pub(crate) fn push_notification_step(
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

    /// [`Hyperfeed::complete_answer`].
    pub(crate) fn notification_complete(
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

    /// [`Hyperfeed::answer_notification`].
    pub(crate) fn notification_answer(
        &mut self,
        id: String,
        answer: String,
    ) -> app::Result<FeedItem> {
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

    /// `by`: the agent that says the app said this; `None` from you or the app.
    pub(crate) fn record_note(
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
}
