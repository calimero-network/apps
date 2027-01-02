//! Hyperfeed Issues: a private, real-time issue tracker for any team, on core's
//! component SDK (`calimero-sdk`).
//!
//! One app instance is one project: its issues, their labels and comment
//! threads, and a link (a repository, a website, a document). The app runs on its cluster's leader,
//! which applies every write in one replicated log, so the state is plain tables
//! and v1's CRDT plumbing (`LwwRegister` fields, hand-written `Mergeable`, the
//! triage row a peer could remove) has nothing left to decide:
//!
//! | v1 (`calimero-storage`) | here |
//! |---|---|
//! | `Authored<IndexedMap<String, IssueHeader>>` + `IndexedMap<String, Issue>` | one `issues` table, `createdBy` a field; `byCreated`, `byStatus` and `byAssignee` indexes; a maintained `perStatus` count |
//! | `Authored<IndexedMap<String, Comment>>`, `#[index(thread(issue_id, created_at))]` | `comments` table, `author` a field, `thread` index |
//! | `IndexedMap<String, LabelTag>` keyed `"{issue}\u{1}{label}"` | `labels` table keyed `(issueId, label)`, `byLabel` and `byIssue` indexes |
//! | `LwwRegister<String>` project link | `Cell<String>` |
//!
//! # Who may do what
//!
//! The organization decides who reaches the app: its owner, admins, members and
//! guests (in v1 every member of the workspace could do everything a method
//! allowed). Every one of them may read and triage every issue. The two rules v1
//! kept in storage (`Authored`: an entry's owner stamp) are checks here, in the
//! method, against `env::caller()`, before anything is written:
//!
//! - only a comment's `author` may edit or delete it (`editComment`,
//!   `deleteComment`): anyone else gets `Forbidden`;
//! - only an issue's `createdBy`, or an owner or admin of the organization, may
//!   delete it (`deleteIssue`): anyone else gets `Forbidden`.
//!
//! Every write goes through a method, so there is no "patched node" to defend
//! against: v1's forged-write tests are the same calls made as another account.
//!
//! Everything a client sees differently from v1 (camelCase names, 64-bit
//! integers as decimal strings, the error shape, list sizes) is in
//! `apps/hyperfeed/products/mero-issue-tracker/README.md`, "What changed in the port".

use calimero_feed_link as feed_link;
use calimero_sdk::env::{Caller, OrgRole};
use calimero_sdk::prelude::*;
use serde::Serialize;

/// Allowed issue statuses, in board column order.
pub const STATUSES: [&str; 4] = ["Open", "In progress", "Blocked", "Done"];
/// Allowed issue priorities.
pub const PRIORITIES: [&str; 4] = ["low", "medium", "high", "urgent"];
/// What an issue is. A `Bug` also says who it affects and how to reproduce it.
pub const KINDS: [&str; 3] = ["Task", "Bug", "Request"];
/// The longest title, in Unicode scalar values.
pub const MAX_TITLE_LEN: usize = 200;
/// The longest label, in Unicode scalar values.
pub const MAX_LABEL_LEN: usize = 64;
/// The longest description, section or comment, in Unicode scalar values.
pub const MAX_TEXT_LEN: usize = 10_000;
/// The longest assignee (an account id or free text), in bytes.
pub const MAX_ASSIGNEE_LEN: usize = 256;
/// The longest project link, in bytes.
pub const MAX_URL_LEN: usize = 2_048;
/// The most labels one issue carries.
pub const MAX_LABELS: usize = 50;
/// How much of the issues' long text one `listIssues` answer carries, in bytes.
/// `getIssue` always answers all of an issue's.
pub const LIST_TEXT_BYTES: usize = 1024 * 1024;
/// The most rows one read returns: one page of a table.
pub const PAGE: u32 = 1000;

// ── stored records ───────────────────────────────────────────────────────────

/// One issue: what v1 kept in two maps (the filer's owned header and the shared
/// triage row) in one record. Its labels are rows of [`LabelTag`].
#[derive(Record)]
#[table(
    key = "id",
    index(by_created = ["created_at"]),
    index(by_status = ["status", "created_at"]),
    index(by_assignee = ["assignee", "created_at"]),
    count(per_status = ["status"]),
)]
pub struct Issue {
    /// `issue-<ms>-<8 hex>`.
    pub id: String,
    /// One of [`KINDS`].
    pub kind: String,
    pub title: String,
    /// What it is about; empty when the title says it all. So may be the next three.
    pub summary: String,
    pub impact: String,
    pub repro: String,
    pub resolution_criteria: String,
    /// One of [`STATUSES`].
    pub status: String,
    /// One of [`PRIORITIES`].
    pub priority: String,
    /// Free text; `None` when unassigned (indexed under none, which no lookup by
    /// name reaches).
    pub assignee: Option<String>,
    /// The day it is due, `YYYY-MM-DD`.
    pub due: Option<String>,
    /// The filer's account. They may delete the issue, as may the
    /// organization's owners and admins.
    pub created_by: String,
    /// Unix milliseconds (the log entry's time).
    pub created_at: u64,
}

/// One comment on one issue. Returned to callers as it is stored.
#[derive(Record)]
#[table(key = "id", index(thread = ["issue_id", "created_at"]))]
pub struct Comment {
    /// `comment-<ms>-<8 hex>`.
    pub id: String,
    pub issue_id: String,
    /// The writer's account. Only they may edit or delete it.
    pub author: String,
    pub body: String,
    /// Unix milliseconds.
    pub created_at: u64,
    /// Unix milliseconds of the last edit, or `None`.
    pub edited_at: Option<u64>,
}

/// One label on one issue. The key is the pair, so adding a label twice keeps
/// one row.
#[derive(Record)]
#[table(
    key = ["issue_id", "label"],
    index(by_label = ["label", "issue_id"]),
    index(by_issue = ["issue_id", "label"]),
)]
pub struct LabelTag {
    pub issue_id: String,
    pub label: String,
    /// Unix milliseconds.
    pub added_at: u64,
}

// ── results ──────────────────────────────────────────────────────────────────

/// An issue as callers see it, labels included. A plain struct: a `Record`
/// cannot hold a list.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct IssueView {
    pub id: String,
    /// `Task`, `Bug` or `Request`.
    pub kind: String,
    pub title: String,
    pub summary: String,
    pub impact: String,
    pub repro: String,
    pub resolution_criteria: String,
    pub status: String,
    pub priority: String,
    pub assignee: Option<String>,
    /// The day it is due, `YYYY-MM-DD`, or `None`.
    pub due: Option<String>,
    /// Sorted.
    pub labels: Vec<String>,
    pub created_by: String,
    /// A decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
}

impl IssueView {
    /// Takes the long texts out of `room`, or leaves them out once it is used up.
    fn fit(&mut self, room: &mut usize) {
        let texts = [
            &mut self.summary,
            &mut self.impact,
            &mut self.repro,
            &mut self.resolution_criteria,
        ];
        let size: usize = texts.iter().map(|t| t.len()).sum();
        if let Some(left) = room.checked_sub(size) {
            *room = left;
        } else {
            *room = 0;
            texts.into_iter().for_each(String::clear);
        }
    }
}

/// An issue with its comment thread, oldest comment first.
#[derive(Serialize, AbiType)]
pub struct IssueDetail {
    pub issue: IssueView,
    pub comments: Vec<Comment>,
}

/// One board column's count.
#[derive(Serialize, AbiType)]
pub struct StatusCount {
    pub status: String,
    /// A decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub count: u64,
}

/// The project; `link` is empty until `setLink`.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub link: String,
}

// ── state ────────────────────────────────────────────────────────────────────

/// Where the caller's alerts go, as `myFeed` returns it to them alone: enough to
/// connect their other boards to the same feed.
#[derive(Debug, Clone, Serialize, serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MyFeed {
    pub feed: String,
    pub code: String,
    /// When it lapses unless they keep using this app: ms since the epoch.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub until: u64,
}

/// The board.
#[app::state(version = 1)]
pub struct IssueTracker {
    issues: Table<Issue>,
    comments: Table<Comment>,
    labels: Table<LabelTag>,
    /// Empty (unset) until `setLink`.
    link: Cell<String>,
    /// Account → the Hyperfeed feed its assignments and comments are also sent to.
    feeds: UnorderedMap<String, feed_link::Link>,
    /// The team that gives this board to its members, as `init` was told; unset
    /// where everyone in the organization has it.
    team: Cell<String>,
}

#[app::logic]
impl IssueTracker {
    /// Starts an empty issue board. The node runs it once, when the app is
    /// created. `team` is the team that gives the board to its members; leave it
    /// out where everyone in the organization has it.
    #[app::init]
    pub fn init(team: Option<String>) -> app::Result<Self> {
        let mut board = Self::load();
        if let Some(team) = team.filter(|t| !t.is_empty()) {
            board.team.set(&team)?;
        }
        Ok(board)
    }

    /// Sets the project's link: its repository, website or document. An empty
    /// `url` removes it; one that does not start with `http://` or `https://`,
    /// or is over 2,048 bytes, is `Invalid`. Emits `LinkChanged`.
    pub fn set_link(&mut self, url: String) -> app::Result<()> {
        let url = url.trim().to_owned();
        validate_url(&url)?;
        self.link.set(&url)?;
        env::emit(Event::LinkChanged { url }, Audience::All)?;
        Ok(())
    }

    /// Shows the project's link, empty until `setLink`.
    #[app::view]
    pub fn get_project(&self) -> app::Result<Project> {
        Ok(Project {
            link: self.link.get()?.unwrap_or_default(),
        })
    }

    /// Files a new issue on the board. Returns its id, `issue-<ms>-<8 hex>`. It
    /// starts `Open`, filed by the caller. `title` is 1 to 200 characters and
    /// each label 1 to 64, at most 50 of them; `priority` is `low`, `medium`, `high` or `urgent`;
    /// `kind` is `Task`, `Bug` or `Request`; `due` is a day as `YYYY-MM-DD`; anything else is `Invalid`. `summary` describes
    /// it; it, `impact`, `repro` and `resolutionCriteria` may be empty and are at
    /// most 10,000 characters each. `assignee` is conventionally an account id,
    /// at most 256 bytes. Emits `IssueCreated`.
    // Each argument is a named field of the ABI; a params struct would change it.
    #[allow(clippy::too_many_arguments)]
    pub fn create_issue(
        &mut self,
        kind: String,
        title: String,
        summary: String,
        impact: String,
        repro: String,
        resolution_criteria: String,
        priority: String,
        labels: Option<Vec<String>>,
        assignee: Option<String>,
        due: Option<String>,
    ) -> app::Result<String> {
        let created_by = account()?;
        validate_short("title", &title, MAX_TITLE_LEN)?;
        validate_priority(&priority)?;
        validate_kind(&kind)?;
        validate_due(due.as_deref())?;
        validate_text("summary", &summary)?;
        validate_text("impact", &impact)?;
        validate_text("repro", &repro)?;
        validate_text("resolutionCriteria", &resolution_criteria)?;
        validate_assignee(assignee.as_deref())?;
        let labels = labels.unwrap_or_default();
        if labels.len() > MAX_LABELS {
            return Err(too_many_labels());
        }
        for label in &labels {
            validate_short("label", label, MAX_LABEL_LEN)?;
        }

        let now = env::time_now();
        let id = new_id("issue", now);
        self.issues.insert(Issue {
            id: id.clone(),
            kind,
            title,
            summary,
            impact,
            repro,
            resolution_criteria,
            status: STATUSES[0].to_owned(),
            priority,
            assignee: assignee.clone(),
            due,
            created_by: created_by.clone(),
            created_at: now,
        })?;
        for label in labels {
            self.put_label(&id, label, now)?;
        }
        if let Some(who) = assignee {
            self.alert_assigned(&who, &id)?;
        }
        env::emit(
            Event::IssueCreated {
                id: id.clone(),
                created_by,
            },
            Audience::All,
        )?;
        Ok(id)
    }

    /// Moves an issue to another column of the board. `status` is exactly
    /// `Open`, `In progress`, `Blocked` or `Done` (else `Invalid`). `NotFound`
    /// for an unknown issue. Emits `IssueStatusChanged`.
    pub fn set_status(&mut self, issue_id: String, status: String) -> app::Result<()> {
        validate_status(&status)?;
        let next = status.clone();
        self.triage(&issue_id, |i| i.status = next)?;
        env::emit(
            Event::IssueStatusChanged {
                id: issue_id,
                status,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Renames an issue. A title is 1 to 200 characters. Emits `IssueEdited`.
    pub fn set_title(&mut self, issue_id: String, title: String) -> app::Result<()> {
        validate_short("title", &title, MAX_TITLE_LEN)?;
        self.triage(&issue_id, |i| i.title = title)?;
        env::emit(Event::IssueEdited { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Changes what an issue is: `Task`, `Bug` or `Request` (else `Invalid`).
    /// What it already says stays. Emits `IssueEdited`.
    pub fn set_kind(&mut self, issue_id: String, kind: String) -> app::Result<()> {
        validate_kind(&kind)?;
        self.triage(&issue_id, |i| i.kind = kind)?;
        env::emit(Event::IssueEdited { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Sets the day an issue is due, as `YYYY-MM-DD` (else `Invalid`); `null`
    /// clears it. Emits `IssueEdited`.
    pub fn set_due(&mut self, issue_id: String, due: Option<String>) -> app::Result<()> {
        validate_due(due.as_deref())?;
        self.triage(&issue_id, |i| i.due = due)?;
        env::emit(Event::IssueEdited { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Rewrites an issue's description, at most 10,000 characters; empty clears
    /// it. Emits `IssueEdited`.
    pub fn set_summary(&mut self, issue_id: String, summary: String) -> app::Result<()> {
        validate_text("summary", &summary)?;
        self.triage(&issue_id, |i| i.summary = summary)?;
        env::emit(Event::IssueEdited { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Rewrites whom or what an issue affects, at most 10,000 characters;
    /// empty clears it. Emits `IssueEdited`.
    pub fn set_impact(&mut self, issue_id: String, impact: String) -> app::Result<()> {
        validate_text("impact", &impact)?;
        self.triage(&issue_id, |i| i.impact = impact)?;
        env::emit(Event::IssueEdited { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Rewrites the steps that reproduce an issue, at most 10,000 characters;
    /// empty clears them. Emits `IssueEdited`.
    pub fn set_repro(&mut self, issue_id: String, repro: String) -> app::Result<()> {
        validate_text("repro", &repro)?;
        self.triage(&issue_id, |i| i.repro = repro)?;
        env::emit(Event::IssueEdited { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Rewrites what has to be true for an issue to count as done, at most
    /// 10,000 characters; empty clears it. Emits `IssueEdited`.
    pub fn set_resolution_criteria(
        &mut self,
        issue_id: String,
        resolution_criteria: String,
    ) -> app::Result<()> {
        validate_text("resolutionCriteria", &resolution_criteria)?;
        self.triage(&issue_id, |i| i.resolution_criteria = resolution_criteria)?;
        env::emit(Event::IssueEdited { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Changes how urgent an issue is. Takes `low`, `medium`, `high` or
    /// `urgent` (else `Invalid`). Emits `IssuePriorityChanged`.
    pub fn set_priority(&mut self, issue_id: String, priority: String) -> app::Result<()> {
        validate_priority(&priority)?;
        let next = priority.clone();
        self.triage(&issue_id, |i| i.priority = next)?;
        env::emit(
            Event::IssuePriorityChanged {
                id: issue_id,
                priority,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Assigns an issue to someone, or unassigns it. Pass `null` to clear the
    /// assignee; otherwise it is free text of at most 256 bytes, conventionally an
    /// account id. Emits `IssueAssigneeChanged`.
    pub fn set_assignee(&mut self, issue_id: String, assignee: Option<String>) -> app::Result<()> {
        validate_assignee(assignee.as_deref())?;
        let before = self.require_issue(&issue_id)?.assignee;
        self.triage(&issue_id, |i| i.assignee = assignee.clone())?;
        if let Some(who) = assignee.filter(|a| before.as_ref() != Some(a)) {
            self.alert_assigned(&who, &issue_id)?;
        }
        env::emit(Event::IssueAssigneeChanged { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Adds a label to an issue. A label is 1 to 64 characters; adding it twice
    /// keeps one, and an issue carries at most 50. Emits `IssueLabelsChanged`.
    pub fn add_label(&mut self, issue_id: String, label: String) -> app::Result<()> {
        validate_short("label", &label, MAX_LABEL_LEN)?;
        self.require_issue(&issue_id)?;
        let on_it = self.labels_of(&issue_id)?;
        if on_it.len() >= MAX_LABELS && !on_it.contains(&label) {
            return Err(too_many_labels());
        }
        self.put_label(&issue_id, label, env::time_now())?;
        env::emit(Event::IssueLabelsChanged { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Removes a label from an issue. Removing one it lacks succeeds. Emits
    /// `IssueLabelsChanged` either way.
    pub fn remove_label(&mut self, issue_id: String, label: String) -> app::Result<()> {
        self.require_issue(&issue_id)?;
        let _removed = self.labels.remove(&(issue_id.clone(), label))?;
        env::emit(Event::IssueLabelsChanged { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Lists the board's issues, oldest first, optionally narrowed by status,
    /// assignee or label. The filters are exact matches (`null` for no filter),
    /// and at most the first 1,000 matches come back. Once the texts
    /// (`summary`, `impact`, `repro`, `resolutionCriteria`) listed so far come to
    /// 1 MiB, the issues after that come without theirs; `getIssue` has them.
    #[app::view]
    pub fn list_issues(
        &self,
        status: Option<String>,
        assignee: Option<String>,
        label: Option<String>,
    ) -> app::Result<Vec<IssueView>> {
        let keep = |v: &IssueView| {
            status.as_ref().is_none_or(|s| &v.status == s)
                && assignee
                    .as_ref()
                    .is_none_or(|a| v.assignee.as_ref() == Some(a))
                && label.as_ref().is_none_or(|l| v.labels.contains(l))
        };

        // A label filter reads the label's rows: no index of issues holds it.
        if let (Some(wanted), None, None) = (&label, &status, &assignee) {
            let mut issues = Vec::new();
            let mut opts = FindOpts::default().limit(PAGE);
            loop {
                let page = self
                    .labels
                    .find("byLabel", &[KeyPart::Str(wanted.clone())], opts)?;
                for tag in page.items {
                    if let Some(issue) = self.issues.get(&tag.issue_id)? {
                        issues.push(issue);
                    }
                }
                match page.next {
                    Some(next) if issues.len() < PAGE as usize => {
                        opts = FindOpts::default().limit(PAGE).cursor(next);
                    }
                    _ => break,
                }
            }
            issues.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
            issues.truncate(PAGE as usize);
            let mut out = issues
                .into_iter()
                .map(|i| self.view_of(i))
                .collect::<app::Result<Vec<_>>>()?;
            let mut room = LIST_TEXT_BYTES;
            for view in &mut out {
                view.fit(&mut room);
            }
            return Ok(out);
        }

        // Otherwise the narrowest index, in creation order, filtered as it goes.
        let (index, prefix) = match (&status, &assignee) {
            (Some(s), _) => ("byStatus", vec![KeyPart::Str(s.clone())]),
            (None, Some(a)) => ("byAssignee", vec![KeyPart::Str(a.clone())]),
            (None, None) => ("byCreated", Vec::new()),
        };
        let mut out = Vec::new();
        let mut room = LIST_TEXT_BYTES;
        let mut opts = FindOpts::default().limit(PAGE);
        loop {
            let page = self.issues.find(index, &prefix, opts)?;
            for issue in page.items {
                let mut view = self.view_of(issue)?;
                if keep(&view) {
                    view.fit(&mut room);
                    out.push(view);
                    if out.len() == PAGE as usize {
                        return Ok(out);
                    }
                }
            }
            match page.next {
                Some(next) => opts = FindOpts::default().limit(PAGE).cursor(next),
                None => return Ok(out),
            }
        }
    }

    /// Shows one issue with its comments, oldest first. At most the first 1,000
    /// comments. `NotFound` for an unknown issue.
    #[app::view]
    pub fn get_issue(&self, issue_id: String) -> app::Result<IssueDetail> {
        let issue = self.require_issue(&issue_id)?;
        let comments = self
            .comments
            .find(
                "thread",
                &[KeyPart::Str(issue_id)],
                FindOpts::default().limit(PAGE),
            )?
            .items;
        Ok(IssueDetail {
            issue: self.view_of(issue)?,
            comments,
        })
    }

    /// Shows how many issues sit in each column of the board. Counts come in
    /// column order: `Open`, `In progress`, `Blocked`, `Done`.
    #[app::view]
    pub fn get_status_counts(&self) -> app::Result<Vec<StatusCount>> {
        let mut out = Vec::with_capacity(STATUSES.len());
        for status in STATUSES {
            out.push(StatusCount {
                status: status.to_owned(),
                count: self
                    .issues
                    .count("perStatus", &[KeyPart::Str(status.to_owned())])?,
            });
        }
        Ok(out)
    }

    /// Sends what needs the caller here (an issue assigned to them, a comment on
    /// theirs) to their Hyperfeed feed too, from now on. `feed` and `code` come
    /// from the feed; `name` is this board's, as the feed lists it; `team` is the
    /// team that gives the caller the board, checked before every alert, and
    /// `null` where everyone in the organization has it. A board that knows its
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

    /// Posts a comment on an issue. The comment must not be blank and is at most
    /// 10,000 characters. Returns its id, `comment-<ms>-<8 hex>`, with the caller as its author. `NotFound`
    /// for an unknown issue. Emits `CommentAdded`.
    pub fn add_comment(&mut self, issue_id: String, body: String) -> app::Result<String> {
        let author = account()?;
        if body.trim().is_empty() {
            return Err(invalid("comment body must not be empty"));
        }
        validate_text("comment body", &body)?;
        let issue = self.require_issue(&issue_id)?;
        let now = env::time_now();
        let id = new_id("comment", now);
        self.alert_comment(&issue, &id, &author, &body)?;
        self.comments.insert(Comment {
            id: id.clone(),
            issue_id: issue_id.clone(),
            author,
            body,
            created_at: now,
            edited_at: None,
        })?;
        env::emit(
            Event::CommentAdded {
                id: id.clone(),
                issue_id,
            },
            Audience::All,
        )?;
        Ok(id)
    }

    /// Changes the text of a comment. It must not be blank, is at most 10,000
    /// characters, and `editedAt` is
    /// stamped. Only its author may: anyone else gets `Forbidden`. Emits
    /// `CommentEdited`.
    pub fn edit_comment(&mut self, comment_id: String, new_body: String) -> app::Result<()> {
        if new_body.trim().is_empty() {
            return Err(invalid("comment body must not be empty"));
        }
        validate_text("comment body", &new_body)?;
        self.require_comment_author(&comment_id, "edit")?;
        let now = env::time_now();
        let _ = self.comments.update(&comment_id, |c| {
            c.body = new_body;
            c.edited_at = Some(now);
        })?;
        env::emit(Event::CommentEdited { id: comment_id }, Audience::All)?;
        Ok(())
    }

    /// Deletes a comment. Only its author may: anyone else gets `Forbidden`.
    /// Emits `CommentDeleted`.
    pub fn delete_comment(&mut self, comment_id: String) -> app::Result<()> {
        self.require_comment_author(&comment_id, "delete")?;
        let _ = self.comments.remove(&comment_id)?;
        env::emit(Event::CommentDeleted { id: comment_id }, Audience::All)?;
        Ok(())
    }

    /// Deletes an issue together with its labels and its whole comment thread.
    /// Its creator may, and so may an owner or admin of the organization: anyone
    /// else gets `Forbidden`. `NotFound` for an unknown issue. Emits `IssueDeleted`.
    pub fn delete_issue(&mut self, issue_id: String) -> app::Result<()> {
        let issue = self.require_issue(&issue_id)?;
        let me = account()?;
        if me != issue.created_by && env::org_role(&me).is_none_or(|r| r < OrgRole::Admin) {
            return Err(Error::Forbidden {
                message: "only the creator, or an owner or admin of the organization, may delete this issue"
                    .to_owned(),
            }
            .into());
        }
        // One pass over each index: a row costs its own writes and nothing
        // else (no page read first, no second read of the row).
        let issue = [KeyPart::Str(issue_id.clone())];
        let _ = self.comments.remove_by("thread", &issue, u64::MAX)?;
        let _ = self.labels.remove_by("byIssue", &issue, u64::MAX)?;
        let _ = self.issues.remove(&issue_id)?;
        env::emit(Event::IssueDeleted { id: issue_id }, Audience::All)?;
        Ok(())
    }

    /// Whether `who` still has this board: in the organization, and where the
    /// board knows its team, in that team.
    fn reaches(&self, who: &str) -> app::Result<bool> {
        Ok(env::org_role(who).is_some()
            && self.team.get()?.is_none_or(|team| env::in_team(who, &team)))
    }

    /// The feed `who`'s alerts go to, while they may still see this board: not for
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

    /// Renews `who`'s link to their feed: they just used the board, so they still reach it.
    fn keep_feed(&mut self, who: &String) -> app::Result<()> {
        let now = env::time_now();
        if let Some(link) = self.feeds.get(who)?.and_then(|l| l.renewed(now)) {
            let _ = self.feeds.insert(who, &link)?;
        }
        Ok(())
    }

    /// Tells `who`'s feed that the issue is theirs now, unless they took it themselves.
    fn alert_assigned(&mut self, who: &String, issue_id: &str) -> app::Result<()> {
        let me = account()?;
        self.keep_feed(&me)?;
        let Some(link) = self.feed_of(who, &me)? else {
            return Ok(());
        };
        let issue = self.require_issue(issue_id)?;
        let mut detail = format!(
            "{} · {} priority · {}",
            issue.kind, issue.priority, issue.status
        );
        if let Some(due) = &issue.due {
            detail = format!("{detail} · due {due}");
        }
        if !issue.summary.trim().is_empty() {
            detail = format!("{detail}\n{}", issue.summary);
        }
        let note = feed_link::Note {
            // Assigned again later is news again.
            key: format!("{issue_id}:assigned:{}", env::time_now()),
            event: "IssueAssigneeChanged",
            kind: feed_link::Kind::Assignment,
            title: format!("Assigned to you: {}", issue.title),
            body: detail.clone(),
            // Names live in the organization: the feed reads it from `from_id`.
            from: String::new(),
            place: link.name.clone(),
            needs_you: true,
            fields: serde_json::json!({
                "from_id": me, "what": issue.title, "detail": detail, "where": link.name,
                // Where its row opens.
                "item": issue_id,
            }),
            reply: Some(comment_reply(issue_id)),
        };
        env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))
    }

    /// Tells whoever filed the issue and whoever has it about a comment on it.
    fn alert_comment(
        &mut self,
        issue: &Issue,
        comment_id: &str,
        author: &String,
        body: &str,
    ) -> app::Result<()> {
        self.keep_feed(author)?;
        let mut to = vec![&issue.created_by];
        to.extend(issue.assignee.iter().filter(|a| **a != issue.created_by));
        for who in to {
            let Some(link) = self.feed_of(who, author)? else {
                continue;
            };
            let note = feed_link::Note {
                key: comment_id.to_owned(),
                event: "CommentAdded",
                kind: feed_link::Kind::Message,
                title: format!("Commented on {}", issue.title),
                body: body.to_owned(),
                from: String::new(),
                place: link.name.clone(),
                needs_you: true,
                fields: serde_json::json!({
                    "from_id": author, "text": body,
                    "where": format!("{}: {}", link.name, issue.title), "is_dm": false,
                    "item": issue.id,
                }),
                reply: Some(comment_reply(&issue.id)),
            };
            env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))?;
        }
        Ok(())
    }

    /// An existing issue, or `NotFound`.
    fn require_issue(&self, issue_id: &str) -> app::Result<Issue> {
        self.issues.get(issue_id)?.ok_or_else(|| {
            Error::NotFound {
                id: issue_id.to_owned(),
            }
            .into()
        })
    }

    /// Applies a triage edit to an existing issue; its indexes and counts follow.
    fn triage(&mut self, issue_id: &str, edit: impl FnOnce(&mut Issue)) -> app::Result<()> {
        if !self.issues.update(issue_id, edit)? {
            return Err(Error::NotFound {
                id: issue_id.to_owned(),
            }
            .into());
        }
        Ok(())
    }

    fn put_label(&mut self, issue_id: &str, label: String, now: u64) -> app::Result<()> {
        if !self
            .labels
            .contains(&(issue_id.to_owned(), label.clone()))?
        {
            self.labels.insert(LabelTag {
                issue_id: issue_id.to_owned(),
                label,
                added_at: now,
            })?;
        }
        Ok(())
    }

    /// `NotFound` for an unknown comment, `Forbidden` for anyone but its author.
    fn require_comment_author(&self, comment_id: &str, action: &str) -> app::Result<()> {
        let Some(comment) = self.comments.get(comment_id)? else {
            return Err(Error::NotFound {
                id: comment_id.to_owned(),
            }
            .into());
        };
        if comment.author != account()? {
            return Err(Error::Forbidden {
                message: format!("only the author may {action} this comment"),
            }
            .into());
        }
        Ok(())
    }

    /// An issue's labels, sorted.
    fn labels_of(&self, issue_id: &str) -> app::Result<Vec<String>> {
        let page = self.labels.find(
            "byIssue",
            &[KeyPart::Str(issue_id.to_owned())],
            FindOpts::default().limit(PAGE),
        )?;
        Ok(page.items.into_iter().map(|t| t.label).collect())
    }

    /// The issue with its labels, sorted.
    fn view_of(&self, issue: Issue) -> app::Result<IssueView> {
        let labels = self.labels_of(&issue.id)?;
        Ok(IssueView {
            id: issue.id,
            kind: issue.kind,
            title: issue.title,
            summary: issue.summary,
            impact: issue.impact,
            repro: issue.repro,
            resolution_criteria: issue.resolution_criteria,
            status: issue.status,
            priority: issue.priority,
            assignee: issue.assignee,
            due: issue.due,
            labels,
            created_by: issue.created_by,
            created_at: issue.created_at,
        })
    }
}

/// How a feed answers for its owner: a comment on the issue.
fn comment_reply(issue_id: &str) -> feed_link::Reply {
    feed_link::Reply {
        prompt: "Comment on the issue".to_owned(),
        method: "add_comment",
        args: serde_json::json!({ "issue_id": issue_id, "body": "=answer" }),
    }
}

/// A typed failure: `422 APP_ERROR` with `{ code, fields }` on the wire. v1's
/// `{ kind, data }` kinds, with the data string as a named field.
#[app::error]
pub enum Error {
    /// No issue or comment with this id.
    NotFound { id: String },
    /// An argument broke a rule; `message` says which.
    Invalid { message: String },
    /// The caller may not do this to someone else's comment or issue.
    Forbidden { message: String },
}

/// A change to the board, emitted to everyone the app reaches after the write
/// that caused it. v1's events, with camelCase field names.
#[app::event]
pub enum Event {
    /// A new issue was filed.
    IssueCreated { id: String, created_by: String },
    /// An issue's title, kind, due date or text changed.
    IssueEdited { id: String },
    /// An issue was deleted, with its labels and comments.
    IssueDeleted { id: String },
    /// An issue moved columns.
    IssueStatusChanged { id: String, status: String },
    /// An issue's priority changed.
    IssuePriorityChanged { id: String, priority: String },
    /// An issue's assignee changed.
    IssueAssigneeChanged { id: String },
    /// A label was added to or removed from an issue.
    IssueLabelsChanged { id: String },
    /// A comment was posted.
    CommentAdded { id: String, issue_id: String },
    /// A comment was edited by its author.
    CommentEdited { id: String },
    /// A comment was deleted by its author.
    CommentDeleted { id: String },
    /// The project's link was set, changed or removed.
    LinkChanged { url: String },
}

// ── helpers ──────────────────────────────────────────────────────────────────

/// The account the caller acts for (a signed-in account, or an API key acting
/// for one): what `createdBy` and `author` record.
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

fn invalid(message: impl Into<String>) -> AppError {
    Error::Invalid {
        message: message.into(),
    }
    .into()
}

/// A short, user-supplied text (a title, a label): not blank, at most `max` characters.
fn validate_short(field: &str, value: &str, max: usize) -> app::Result<()> {
    if value.trim().is_empty() {
        return Err(invalid(format!("{field} must not be empty")));
    }
    if value.chars().count() > max {
        return Err(invalid(format!("{field} must be at most {max} characters")));
    }
    Ok(())
}

/// A longer text, which may be empty: at most [`MAX_TEXT_LEN`] characters.
fn validate_text(field: &str, value: &str) -> app::Result<()> {
    if value.chars().count() > MAX_TEXT_LEN {
        return Err(invalid(format!(
            "{field} must be at most {MAX_TEXT_LEN} characters"
        )));
    }
    Ok(())
}

fn validate_assignee(assignee: Option<&str>) -> app::Result<()> {
    if assignee.is_some_and(|a| a.len() > MAX_ASSIGNEE_LEN) {
        return Err(invalid(format!(
            "assignee must be at most {MAX_ASSIGNEE_LEN} bytes"
        )));
    }
    Ok(())
}

fn too_many_labels() -> AppError {
    invalid(format!("an issue can have at most {MAX_LABELS} labels"))
}

fn validate_kind(kind: &str) -> app::Result<()> {
    if KINDS.contains(&kind) {
        Ok(())
    } else {
        Err(invalid(format!("kind must be one of {KINDS:?}")))
    }
}

/// `None`, or a day that exists, as `YYYY-MM-DD`.
fn validate_due(due: Option<&str>) -> app::Result<()> {
    if due.is_none_or(is_day) {
        Ok(())
    } else {
        Err(invalid("due must be a day as YYYY-MM-DD"))
    }
}

fn is_day(text: &str) -> bool {
    let shaped = text.len() == 10
        && text.bytes().enumerate().all(|(i, b)| match i {
            4 | 7 => b == b'-',
            _ => b.is_ascii_digit(),
        });
    if !shaped {
        return false;
    }
    let number = |part: &str| part.parse::<u32>().unwrap_or(0);
    let (year, month, day) = (number(&text[..4]), number(&text[5..7]), number(&text[8..]));
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let days = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    (1..=days).contains(&day)
}

fn validate_status(status: &str) -> app::Result<()> {
    if STATUSES.contains(&status) {
        Ok(())
    } else {
        Err(invalid(format!("status must be one of {STATUSES:?}")))
    }
}

fn validate_priority(priority: &str) -> app::Result<()> {
    if PRIORITIES.contains(&priority) {
        Ok(())
    } else {
        Err(invalid(format!("priority must be one of {PRIORITIES:?}")))
    }
}

/// Empty, or an `http(s)://` URL.
fn validate_url(url: &str) -> app::Result<()> {
    if url.len() > MAX_URL_LEN {
        return Err(invalid(format!(
            "the link must be at most {MAX_URL_LEN} bytes"
        )));
    }
    if url.is_empty() || url.starts_with("http://") || url.starts_with("https://") {
        Ok(())
    } else {
        Err(invalid("the link must start with http:// or https://"))
    }
}
