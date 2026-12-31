//! What each chain holds, kept small, so a read of the feed costs what it
//! shows and not what the feed ever recorded.
//!
//! A row is a few kilobytes with everything around it; a [`Brief`] is what
//! deciding its chain's place takes. [`Hyperfeed::feed`] reads every brief and
//! then only the rows of its page. Every write of a row goes through
//! [`Hyperfeed::file`], which keeps its brief.
//!
//! A feed holds at most [`MAX_ROWS`] rows. Past that the oldest that waits for
//! nobody goes, with all that was kept about it.
//!
//! A feed made before the index is read as it was, row by row, until its writes
//! have filed what it holds, [`BACKFILL_ROWS`] at a time.

use std::collections::{BTreeMap, BTreeSet};

use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};

use crate::store::{invalid, Map};
use crate::{
    underway, FeedItem, Hyperfeed, KIND_ACTION, KIND_NOTIFICATION, WATCH_FIRING, WATCH_WATCHING,
};

/// Rows a feed keeps.
pub const MAX_ROWS: u64 = 5_000;
/// Rows of one chain [`Hyperfeed::chain`] answers: its newest.
pub const MAX_CHAIN_VIEW: usize = 400;
/// Rows cleared at once, so a full feed looks for the oldest only now and then.
const PRUNE_ROWS: usize = 200;
/// Rows of a feed made before the index that one write files.
const BACKFILL_ROWS: u32 = 100;
const STATE: &str = "main";

const NEEDS_YOU: u8 = 1;
const UNDERWAY: u8 = 1 << 1;
const SETTLED: u8 = 1 << 2;
const UNSEEN: u8 = 1 << 3;

/// Which map a row is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind {
    #[serde(rename = "a")]
    Action,
    #[serde(rename = "n")]
    Notification,
    #[serde(rename = "m")]
    Message,
}

/// One row, as its chain's place in the feed needs it: id, kind, app, when it
/// was made, when it last moved its chain, and its flags. A tuple, for its size.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Brief(String, Kind, String, u64, u64, u8);

impl Brief {
    fn of(item: &FeedItem) -> Self {
        let kind = match item.kind.as_str() {
            KIND_ACTION => Kind::Action,
            KIND_NOTIFICATION => Kind::Notification,
            _ => Kind::Message,
        };
        let flag = |on: bool, flag: u8| if on { flag } else { 0 };
        let flags = flag(item.needs_you, NEEDS_YOU)
            | flag(underway(item), UNDERWAY)
            | flag(item.settled_by_you, SETTLED)
            | flag(!item.seen, UNSEEN);
        Self(
            item.id.clone(),
            kind,
            item.app.clone(),
            item.at,
            item.chain_at,
            flags,
        )
    }

    pub fn id(&self) -> &str {
        &self.0
    }
    pub fn kind(&self) -> Kind {
        self.1
    }
    pub fn app(&self) -> &str {
        &self.2
    }
    pub fn at(&self) -> u64 {
        self.3
    }
    pub fn chain_at(&self) -> u64 {
        self.4
    }
    pub fn needs_you(&self) -> bool {
        self.5 & NEEDS_YOU != 0
    }
    pub fn underway(&self) -> bool {
        self.5 & UNDERWAY != 0
    }
    pub fn settled(&self) -> bool {
        self.5 & SETTLED != 0
    }
    pub fn unseen(&self) -> bool {
        self.5 & UNSEEN != 0
    }
}

/// How far the index is.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IndexState {
    /// Rows filed.
    rows: u64,
    /// The maps filed whole, of a feed made before the index: 3 is all of them.
    maps: u8,
    /// Where in the next map to go on.
    cursor: Option<String>,
}

const ALL_MAPS: u8 = 3;

/// The row that stands for a chain: the latest that needs you, else the latest
/// still underway, else the latest.
pub fn lead_of(rows: &[Brief]) -> Option<&Brief> {
    let latest = |wanted: fn(&Brief) -> bool| {
        rows.iter()
            .filter(|b| wanted(b))
            .max_by(|a, b| (a.at(), a.id()).cmp(&(b.at(), b.id())))
    };
    latest(Brief::needs_you)
        .or_else(|| latest(Brief::underway))
        .or_else(|| latest(|_| true))
}

pub fn chain_at(rows: &[Brief]) -> u64 {
    rows.iter().map(Brief::chain_at).max().unwrap_or(0)
}

impl Hyperfeed {
    /// A new feed has nothing to catch up on.
    pub(crate) fn index_start(&mut self) -> app::Result<()> {
        let state = IndexState {
            maps: ALL_MAPS,
            ..IndexState::default()
        };
        self.index_state.insert(STATE.to_owned(), state)?;
        Ok(())
    }

    fn indexed(&self) -> app::Result<bool> {
        Ok(self
            .index_state
            .get(STATE)?
            .is_some_and(|s| s.maps == ALL_MAPS))
    }

    /// Every chain and its rows, in no order that means anything.
    pub(crate) fn all_chains(&self) -> app::Result<Vec<(String, Vec<Brief>)>> {
        if self.indexed()? {
            return Ok(self.chains.entries()?.collect());
        }
        let mut chains: BTreeMap<String, Vec<Brief>> = BTreeMap::new();
        for item in self.all_items()? {
            chains
                .entry(item.chain.clone())
                .or_default()
                .push(Brief::of(&item));
        }
        Ok(chains.into_iter().collect())
    }

    /// The rows of `chain`; none for a chain that is not there.
    pub(crate) fn chain_rows(&self, chain: &str) -> app::Result<Vec<Brief>> {
        if self.indexed()? {
            return Ok(self.chains.get(chain)?.unwrap_or_default());
        }
        Ok(self
            .all_items()?
            .iter()
            .filter(|i| i.chain == chain)
            .map(Brief::of)
            .collect())
    }

    /// The row a brief is of.
    pub(crate) fn row(&self, brief: &Brief) -> app::Result<FeedItem> {
        let row = match brief.kind() {
            Kind::Action => self.actions.get(brief.id())?.map(|a| self.action_row(&a)),
            Kind::Notification => self
                .notifications
                .get(brief.id())?
                .map(|n| self.notification_row(&n)),
            Kind::Message => self.messages.get(brief.id())?.map(|m| self.message_row(&m)),
        };
        row.unwrap_or_else(|| Err(invalid(format!("no row {}", brief.id()))))
    }

    /// Keeps the brief of a row just written. Every write of a row ends here.
    pub(crate) fn file(&mut self, item: &FeedItem) -> app::Result<()> {
        let mut state = self.index_state.get(STATE)?.unwrap_or_default();
        self.file_brief(&mut state, item)?;
        if state.maps < ALL_MAPS {
            self.backfill(&mut state)?;
        } else if state.rows > MAX_ROWS {
            self.prune(&mut state, item)?;
        }
        self.index_state.insert(STATE.to_owned(), state)?;
        Ok(())
    }

    fn file_brief(&mut self, state: &mut IndexState, item: &FeedItem) -> app::Result<()> {
        let mut rows = self.chains.get(&item.chain)?.unwrap_or_default();
        let brief = Brief::of(item);
        match rows.iter_mut().find(|b| b.id() == item.id) {
            Some(old) => *old = brief,
            None => {
                rows.push(brief);
                state.rows += 1;
            }
        }
        self.chains.insert(item.chain.clone(), rows)?;
        Ok(())
    }

    /// Files the next rows of a feed made before the index.
    fn backfill(&mut self, state: &mut IndexState) -> app::Result<()> {
        let from = state.cursor.take();
        let (items, next) = match state.maps {
            0 => self.rows_from(&self.actions, from, Self::action_row)?,
            1 => self.rows_from(&self.notifications, from, Self::notification_row)?,
            _ => self.rows_from(&self.messages, from, Self::message_row)?,
        };
        for item in &items {
            self.file_brief(state, item)?;
        }
        if next.is_none() {
            state.maps += 1;
        }
        state.cursor = next;
        Ok(())
    }

    fn rows_from<V: Serialize + serde::de::DeserializeOwned>(
        &self,
        map: &Map<V>,
        from: Option<String>,
        row: fn(&Self, &V) -> app::Result<FeedItem>,
    ) -> app::Result<(Vec<FeedItem>, Option<String>)> {
        let (page, next) = map.page(BACKFILL_ROWS, from)?;
        let items = page
            .iter()
            .map(|(_, v)| row(self, v))
            .collect::<app::Result<_>>()?;
        Ok((items, next))
    }

    /// Makes room: clears the oldest chains that wait for nobody, then the
    /// oldest settled rows of the others, then the oldest notifications. What
    /// your agent asked you, or is doing for you, is never cleared; a feed full
    /// of that takes nothing new.
    fn prune(&mut self, state: &mut IndexState, new: &FeedItem) -> app::Result<()> {
        let watched: BTreeSet<String> = self
            .watches
            .entries()?
            .filter(|(_, w)| [WATCH_WATCHING, WATCH_FIRING].contains(&w.status.as_str()))
            .map(|(_, w)| w.chain)
            .collect();
        let quiet = |b: &Brief| !b.needs_you() && !b.underway() && b.id() != new.id;
        let chains: BTreeMap<String, Vec<Brief>> = self.chains.entries()?.collect();
        // Each row that may go, by what goes first and then by age. The rows of
        // a chain that goes whole share its age, so they go together.
        let mut old: Vec<(u8, u64, &str, &Brief)> = Vec::new();
        for (chain, rows) in &chains {
            let whole = !watched.contains(chain) && rows.iter().all(quiet);
            let last = chain_at(rows);
            for row in rows {
                if whole {
                    old.push((0, last, chain, row));
                } else if quiet(row) {
                    old.push((1, row.at(), chain, row));
                } else if row.kind() == Kind::Notification && row.id() != new.id {
                    old.push((2, row.at(), chain, row));
                }
            }
        }
        if old.is_empty() {
            return Err(invalid(
                "this feed is full of things that wait for you: answer some first",
            ));
        }
        old.sort_by(|a, b| (a.0, a.1, a.2).cmp(&(b.0, b.1, b.2)));

        let mut going: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
        for (_, _, chain, row) in old.into_iter().take(PRUNE_ROWS) {
            self.forget_row(row)?;
            state.rows = state.rows.saturating_sub(1);
            going.entry(chain).or_default().insert(row.id());
        }
        let mut gone_chains: BTreeSet<&str> = BTreeSet::new();
        for (chain, ids) in going {
            let mut rows = chains[chain].clone();
            rows.retain(|b| !ids.contains(b.id()));
            if rows.is_empty() {
                self.forget_chain(chain)?;
                gone_chains.insert(chain);
            } else {
                self.chains.insert(chain.to_owned(), rows)?;
            }
        }
        let links: Vec<String> = self
            .links
            .entries()?
            .filter(|(_, l)| gone_chains.contains(l.chain.as_str()))
            .map(|(key, _)| key)
            .collect();
        for key in links {
            self.links.remove(&key)?;
        }
        Ok(())
    }

    fn forget_row(&mut self, row: &Brief) -> app::Result<()> {
        let id = row.id();
        self.superseded.remove(id)?;
        match row.kind() {
            Kind::Action => {
                self.actions.remove(id)?;
                self.sends.remove(id)?;
                self.autoruns.remove(id)?;
                if let Some(touched) = self.action_subjects.remove(id)? {
                    if self
                        .subject_chains
                        .get(&touched.subject)?
                        .is_some_and(|s| s.chain == touched.chain)
                    {
                        self.subject_chains.remove(&touched.subject)?;
                    }
                }
            }
            Kind::Notification => {
                self.notifications.remove(id)?;
                self.typed.remove(id)?;
                self.authors.remove(id)?;
            }
            Kind::Message => {
                self.messages.remove(id)?;
                self.asks.remove(id)?;
                self.answers.remove(id)?;
                self.progress.remove(id)?;
                self.work.remove(id)?;
                self.stops.remove(id)?;
                self.headlines.remove(id)?;
                self.modes.remove(id)?;
                self.authors.remove(id)?;
                if let Some(sent) = self.attachments.remove(id)? {
                    for image in sent.items {
                        // The same picture may be on another message: a file is its bytes.
                        let elsewhere = self
                            .attachments
                            .any(|a| a.items.iter().any(|i| i.blob_id == image.blob_id))?;
                        if !elsewhere {
                            self.images.remove(&image.blob_id)?;
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn forget_chain(&mut self, chain: &str) -> app::Result<()> {
        self.chains.remove(chain)?;
        self.archived.remove(chain)?;
        self.leases.remove(chain)?;
        self.checkpoints.remove(chain)?;
        self.situations.remove(chain)?;
        self.ai_jobs.remove(chain)?;
        Ok(())
    }
}
