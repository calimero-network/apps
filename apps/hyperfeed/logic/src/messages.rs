//! What you and your agent say to each other, and how far its turn is.

use calimero_sdk::prelude::*;

use crate::store::{emit, invalid};
use crate::{
    append_step, current, now_ms, Answers, Ask, Asked, Attachment, Attachments, Brief, Ev,
    FeedItem, Headline, Hyperfeed, Kind, Message, MessageMode, Progress, Step, StopRequest,
    Superseded, TurnStep, Work, FROM_AGENT, FROM_YOU, MAX_CHAIN, MAX_HISTORY, MAX_KEY,
    MAX_LONG_MESSAGE, MAX_MESSAGE, MAX_TITLE, MAX_WHY, STATUS_ANSWERED, STATUS_ASKED,
    STATUS_FAILED, STATUS_RECEIVED, STATUS_SAID, STATUS_THINKING, STATUS_WAITING, STEP_STATUSES,
    STOPPED_BY_YOU,
};

/// A message's first line, cut to a title's length on a character boundary.
pub(crate) fn headline(text: &str) -> String {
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

impl Hyperfeed {
    pub(crate) fn push_message_step(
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

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn post_message(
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

    pub(crate) fn agent_post(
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

    pub(crate) fn post_as_agent(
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
    pub(crate) fn supersede_asks(&mut self, chain: &str, by: &str) -> app::Result<()> {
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
    pub(crate) fn answer_asks(&mut self, chain: &str, text: &str) -> app::Result<()> {
        // A question of your agent's still open is a message that needs you.
        let open = self.chain_messages(chain, Brief::needs_you)?;
        let note: String = text.chars().take(MAX_WHY / 4).collect();
        for m in open {
            self.push_message_step(m, STATUS_ANSWERED, note.clone())?;
        }
        Ok(())
    }

    /// [`Hyperfeed::say_with`].
    pub(crate) fn message_say(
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

    /// [`Hyperfeed::answer_ask`].
    pub(crate) fn message_answer(&mut self, id: String, text: String) -> app::Result<FeedItem> {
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

    /// [`Hyperfeed::agent_progress`].
    pub(crate) fn message_progress(&mut self, id: String, doing: String) -> app::Result<FeedItem> {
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

    /// [`Hyperfeed::agent_work`].
    pub(crate) fn message_work(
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

    /// [`Hyperfeed::stop`].
    pub(crate) fn message_stop(&mut self, id: String) -> app::Result<FeedItem> {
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
}
