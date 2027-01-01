//! Your Calimero apps, connected to this feed.
//!
//! **Alerts, app to feed.** An app connects by itself when you open it, unless
//! you turned it off ([`crate::Hyperfeed::auto_connect_code`]). Your feed makes a
//! code for each kind of app; each of its instances introduces itself
//! with the code ([`crate::Hyperfeed::connect_app`]) and then sends what needs
//! you ([`crate::Hyperfeed::post_from_app`]). They are messages between apps
//! (<https://calimero-network.github.io/core/protocol/xcall/>): the platform
//! says which app sent one, and no page has to be open.
//!
//! **Answers, feed to app.** [`crate::Hyperfeed::call_app`] calls the app as
//! you. The node refuses it until you allow it with your passkey, method by
//! method (`uses` in `Cargo.toml`), and the app applies its own rules to you.

use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};

use crate::index::{Brief, Kind};
use crate::members::Caller;
use crate::store::{forbidden, invalid};
use crate::{Hyperfeed, MAX_KEY, MAX_SHORT};

/// App instances connected at once. A chat is one per channel.
pub const MAX_CONNECTIONS: usize = 500;

/// Rows of an app read to tell whether it once sent here itself: its newest.
const SENT_LOOKED_AT: usize = 100;
/// Messages one run may send: the platform's limit.
const MAX_XCALLS: usize = 100;

/// One connected app instance, by its app id.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Connection {
    /// The app key its rows and permissions are filed under.
    pub app: String,
    pub name: String,
    pub added_at: u64,
}

/// What an app of one kind shows to connect, by app key.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectCode {
    pub code: String,
    pub made_at: u64,
}

/// A connected instance as [`crate::Hyperfeed::connections`] returns it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct ConnectionView {
    pub app_id: String,
    pub app: String,
    pub name: String,
    pub added_at: u64,
}

/// What a connected app sends: a notification without what the platform already
/// knows (which app it is) and what only the feed decides (its chain).
#[derive(Debug, Clone, Serialize, Deserialize, AbiType)]
pub struct AppNote {
    /// The same for the same thing: a second one under it is dropped.
    pub key: String,
    pub event: String,
    pub item_type: String,
    pub title: String,
    pub body: String,
    pub from: String,
    pub source_label: String,
    pub needs_you: bool,
    pub ask: crate::Ask,
    pub fields: String,
    pub reply_call: String,
}

/// The app that sent this message.
pub fn sender() -> app::Result<String> {
    match env::caller() {
        env::Caller::App(id) => Ok(id),
        _ => Err(forbidden("only a connected app sends this")),
    }
}

/// Tells `app` this feed takes nothing from it, so it forgets the link. Answers
/// an app that is not connected as well: one that missed the first message
/// stops at its next.
pub fn turn_away(app: &str) -> app::Result<()> {
    env::xcall(app, "feedClosed", &serde_json::json!({}))
}

impl Hyperfeed {
    /// The code for an app that connects by itself; `None` once you turned it off.
    pub(crate) fn code_unless_off(
        &mut self,
        app_key: String,
        now: u64,
    ) -> app::Result<Option<String>> {
        if self.apps_off.get(&app_key)?.is_some() {
            return Ok(None);
        }
        if self.connect_codes.get(&app_key)?.is_none() && self.sent_before(&app_key)? {
            self.turn_off(app_key, now)?;
            return Ok(None);
        }
        self.code_for(app_key, now).map(Some)
    }

    /// Whether an instance of this kind once sent here. With no code left you disconnected it
    /// before the feed kept [`Hyperfeed::apps_off`]: that counts as turned off.
    fn sent_before(&self, app_key: &str) -> app::Result<bool> {
        let mut rows: Vec<Brief> = self
            .all_chains()?
            .into_iter()
            .flat_map(|(_, rows)| rows)
            .filter(|b| b.kind() == Kind::Notification && b.app() == app_key)
            .collect();
        rows.sort_by_key(|b| std::cmp::Reverse(b.at()));
        for row in rows.iter().take(SENT_LOOKED_AT) {
            let Some(n) = self.notifications.get(row.id())? else {
                continue;
            };
            // Only `post_from_app` keys a row by the app it came from.
            if !n.source_context.is_empty()
                && row
                    .id()
                    .strip_prefix(n.source_context.as_str())
                    .is_some_and(|rest| rest.starts_with(':'))
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// `app_key` stays off until you connect it yourself: no page connects it by
    /// itself, and an instance that shows the old code is turned away.
    pub(crate) fn turn_off(&mut self, app_key: String, now: u64) -> app::Result<()> {
        self.connect_codes.remove(&app_key)?;
        self.apps_off.insert(app_key, now)?;
        Ok(())
    }

    pub(crate) fn code_for(&mut self, app_key: String, now: u64) -> app::Result<String> {
        Self::check_app(&app_key)?;
        if app_key == "hyperfeed" {
            return Err(invalid("a feed does not connect to a feed"));
        }
        if let Some(c) = self.connect_codes.get(&app_key)? {
            return Ok(c.code);
        }
        let code = Self::fresh_id();
        self.connect_codes.insert(
            app_key,
            ConnectCode {
                code: code.clone(),
                made_at: now,
            },
        )?;
        Ok(code)
    }

    pub(crate) fn connect(&mut self, code: &str, name: String, now: u64) -> app::Result<()> {
        let id = sender()?;
        Self::check_len("code", code, MAX_KEY, true)?;
        Self::check_len("name", &name, MAX_SHORT, false)?;
        let mut app = None;
        for entry in self.connect_codes.iter() {
            let (key, c) = entry?;
            if c.code == code {
                app = Some(key);
                break;
            }
        }
        let Some(app) = app else {
            return turn_away(&id);
        };
        let before = self.connections.get(&id)?;
        if before.is_none() && self.connections.len()? >= MAX_CONNECTIONS {
            return Err(invalid(format!(
                "a feed connects to at most {MAX_CONNECTIONS} chats, boards and pipelines"
            )));
        }
        self.connections.insert(
            id,
            Connection {
                app,
                name,
                added_at: before.map_or(now, |b| b.added_at),
            },
        )?;
        Ok(())
    }

    /// Withdraws `app_key`'s code and drops its instances, telling each to stop:
    /// at most [`MAX_XCALLS`] of them. How many are left for the next call.
    pub(crate) fn disconnect(&mut self, app_key: &str, now: u64) -> app::Result<u32> {
        Self::check_app(app_key)?;
        self.turn_off(app_key.to_owned(), now)?;
        let all: Vec<String> = self
            .connections
            .entries()?
            .filter(|(_, c)| c.app == app_key)
            .map(|(id, _)| id)
            .collect();
        for id in all.iter().take(MAX_XCALLS) {
            self.connections.remove(id)?;
            turn_away(id)?;
        }
        Ok(u32::try_from(all.len().saturating_sub(MAX_XCALLS)).unwrap_or(u32::MAX))
    }

    pub(crate) fn connection_views(&self) -> app::Result<Vec<ConnectionView>> {
        Ok(self
            .connections
            .entries()?
            .map(|(app_id, c)| ConnectionView {
                app_id,
                app: c.app,
                name: c.name,
                added_at: c.added_at,
            })
            .collect())
    }

    /// Refuses a row of `app` answered in `context`, when that is a connected
    /// app of another kind: it would act somewhere else than it says. Answers
    /// the name that app connected with, for a row to say where it goes in the
    /// app's own words.
    pub(crate) fn check_target(&self, app: &str, context: &str) -> app::Result<Option<String>> {
        match self.connections.get(context)? {
            Some(c) if c.app != app => Err(invalid(format!(
                "that is an instance of {}, not of {app}",
                c.app
            ))),
            c => Ok(c.map(|c| c.name).filter(|name| !name.is_empty())),
        }
    }

    /// Whether this caller may use the app connected as `app`: you may; an
    /// agent with a key of yours only where your rules let it act by itself.
    pub(crate) fn may_use(&self, app: &str, method: &str, writes: bool) -> app::Result<()> {
        let connection = self
            .connections
            .get(app)?
            .ok_or_else(|| invalid("that app is not connected to this feed"))?;
        match self.require_agent()? {
            Caller::Owner => return Ok(()),
            Caller::Key => {}
            // Its own account is what it uses there, not yours.
            Caller::Agent(_) => {
                return Err(forbidden("only the feed's owner uses its connected apps"))
            }
        }
        let call = self.resolve_call(&connection.app, method, "", writes)?;
        // With no actions you approved, nothing says which guard covers a write.
        if call.writes && call.action.is_none() {
            return Err(forbidden(format!(
                "{method} isn't one of the actions the user approved for {}: draft it for them to send",
                connection.app
            )));
        }
        let verdict = self.verdict_for(&connection.app, &call)?;
        if verdict.decision == "act" {
            Ok(())
        } else {
            Err(forbidden(verdict.reason))
        }
    }
}
