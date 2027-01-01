//! Reading the feed: each stored row as you see it, its chain, and a page of them.

use std::collections::{BTreeMap, BTreeSet};

use calimero_sdk::prelude::*;

use crate::store::invalid;
use crate::{
    chain_at, current, headline, lead_of, now_ms, reply_subject, Action, AppCount, Archived, Ask,
    Brief, FeedCounts, FeedItem, FeedPage, Hyperfeed, Kind, Message, Notification, Step, Typed,
    DEFAULT_PAGE, FILTERS, FROM_AGENT, FROM_YOU, KIND_ACTION, KIND_MESSAGE, KIND_NOTIFICATION,
    MAX_CHAIN, MAX_CHAIN_VIEW, MAX_PAGE, STATUS_ANSWERED, STATUS_APPROVED, STATUS_ASKED,
    STATUS_DELIVERED, STATUS_FAILED, STATUS_RECEIVED, STATUS_RETRYING, STATUS_THINKING,
    STATUS_UNDO_REQUESTED, STATUS_WAITING,
};

/// Whether you put a chain away and nothing brought it back since.
pub(crate) fn is_away(put: Option<&Archived>, chain_at: u64, now: u64) -> bool {
    put.is_some_and(|a| a.archived && chain_at <= a.at && (a.until == 0 || now < a.until))
}

/// Whether a row is still being carried: an action you approved, asked to
/// retry or to undo; a message of yours waiting for your agent or being
/// answered; a notification you answered, being delivered.
pub(crate) fn underway(item: &FeedItem) -> bool {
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

impl Hyperfeed {
    /// An ask makes a notification need you until it is answered (or its
    /// delivery failed); without one, a flagged notification needs you until
    /// you have seen it.
    pub(crate) fn notification_needs_you(n: &Notification) -> bool {
        let status = current(&n.history).status.as_str();
        if !n.ask.kind.is_empty() {
            return matches!(status, STATUS_RECEIVED | STATUS_FAILED);
        }
        n.needs_you && !n.seen
    }

    /// It needed you, and you answered it (or, with nothing to answer, saw it).
    pub(crate) fn notification_settled_by_you(n: &Notification) -> bool {
        if !n.ask.kind.is_empty() {
            return matches!(
                current(&n.history).status.as_str(),
                STATUS_ANSWERED | STATUS_DELIVERED
            );
        }
        n.needs_you && n.seen
    }

    pub(crate) fn action_item(a: &Action) -> FeedItem {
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
    pub(crate) fn action_row(&self, a: &Action) -> app::Result<FeedItem> {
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
    pub(crate) fn chain_for_subject(&self, subject: &str) -> app::Result<Option<String>> {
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
    pub(crate) fn notification_row(&self, n: &Notification) -> app::Result<FeedItem> {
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

    pub(crate) fn notification_item(n: &Notification, typed: Option<&Typed>) -> FeedItem {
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
    pub(crate) fn message_row(&self, m: &Message) -> app::Result<FeedItem> {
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
    pub(crate) fn message_item(m: &Message) -> FeedItem {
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

    pub(crate) fn chain_of(chain: &str, id: &str) -> app::Result<String> {
        Self::check_len("chain", chain, MAX_CHAIN, false)?;
        Ok(if chain.is_empty() {
            id.to_owned()
        } else {
            chain.to_owned()
        })
    }

    /// The next step's time: now, but strictly after the last step, so a
    /// history never ties with itself on a fast device.
    pub(crate) fn next_at(history: &[Step]) -> u64 {
        now_ms().max(current(history).at + 1)
    }

    pub(crate) fn get_action(&self, id: &str) -> app::Result<Action> {
        self.actions
            .get(id)?
            .ok_or_else(|| invalid(format!("no action {id}")))
    }

    pub(crate) fn get_notification(&self, id: &str) -> app::Result<Notification> {
        self.notifications
            .get(id)?
            .ok_or_else(|| invalid(format!("no notification {id}")))
    }

    pub(crate) fn get_message(&self, id: &str) -> app::Result<Message> {
        self.messages
            .get(id)?
            .ok_or_else(|| invalid(format!("no message {id}")))
    }

    /// When the newest row in `chain` was made; 0 for none.
    pub(crate) fn chain_last_at(&self, chain: &str) -> app::Result<u64> {
        let rows = self.chain_rows(chain)?;
        Ok(rows.iter().map(Brief::at).max().unwrap_or(0))
    }

    /// Whether any row lives in `chain`: a message goes into a chain that
    /// exists, or starts its own.
    pub(crate) fn chain_exists(&self, chain: &str) -> app::Result<bool> {
        Ok(!self.chain_rows(chain)?.is_empty())
    }

    /// The messages of `chain` whose brief is `wanted`.
    pub(crate) fn chain_messages(
        &self,
        chain: &str,
        wanted: fn(&Brief) -> bool,
    ) -> app::Result<Vec<Message>> {
        let mut found = Vec::new();
        for row in self.chain_rows(chain)? {
            if row.kind() == Kind::Message && wanted(&row) {
                found.extend(self.messages.get(row.id())?);
            }
        }
        Ok(found)
    }

    /// Every row, read whole: only a feed made before its index needs it.
    pub(crate) fn all_items(&self) -> app::Result<Vec<FeedItem>> {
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

    pub(crate) fn feed_page(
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

    pub(crate) fn chain_items(&self, chain: &str) -> app::Result<Vec<FeedItem>> {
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
}
