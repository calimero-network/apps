//! Agents with accounts of their own, and drafts you send yourself.
//!
//! A feed used to have one writer: you, on every device, with your agent
//! writing as you. An agent can now be a member of its own instead, a cloud
//! agent with an account nobody else holds, invited into the contexts you share
//! with it. Its writes there carry its name, its role caps what it can do, and
//! removing it is removing a member.
//!
//! To work your feed, such an agent must be **added** here by you, under the
//! name it reports in with ([`Hyperfeed::add_agent_account`]). Being invited
//! into the feed's context is not enough: the contract has no view of the
//! context's members, and the feed's writes are yours or an agent's you named.
//!
//! An added agent may make the agent's side of the feed: record what it did,
//! take up and answer your messages, report progress, suggest rules and lenses,
//! claim chains, keep watches, report what it can reach. Everything that
//! decides for you stays yours: approving, answering, rules, modes, guards,
//! access, assignments, push devices, and who is an agent. And it speaks only
//! as itself: wherever a method names an agent, an added agent may name only
//! the name you added it under.
//!
//! An API key of yours is an agent too: it works in your name on your own
//! computer or a server. It makes the agent's side of the feed, under any name,
//! and decides nothing for you. What an agent writes that would read as yours
//! (a task it starts) or an app's (a notification it reports) carries its name.
//!
//! ## Drafts you send
//!
//! An agent that may do a whole thing on its own (draft a document, fill a
//! sheet) does it as itself. Some things should come from you: a message, a
//! reply in a thread. For those it records a proposal with a `send_call`, the
//! call that sends it in its app, and your client makes that call as you when
//! you approve it, then reports the outcome. The agent never carries one out,
//! so a draft needs only that the agent may read the app: an app you set to
//! Read only still takes drafts.
//!
//! What holds against a node that does not run this code is what held before
//! (see the crate docs): these checks bind honest nodes. A cloud agent is
//! attested code, which is why it is trusted with the agent's side at all.

use calimero_sdk::prelude::{Caller as SignedIn, *};
use serde::{Deserialize, Serialize};

use crate::store::{emit, forbidden, invalid};

use crate::{now_ms, Ask, Ev, Hyperfeed, MAX_FIELDS, MAX_KEY};

/// At most this many agent accounts on one feed.
pub const MAX_AGENT_ACCOUNTS: usize = 16;

/// An agent's own account you added to the feed, by account.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentAccount {
    /// The name it reports in with, and the only one it may speak as.
    pub name: String,
    /// When you added it, or removed it; the later write wins.
    pub at: u64,
    /// Removed rows stay, so a removal is not undone by an older add merging in.
    pub removed: bool,
}

/// An agent account, as settings shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct AgentAccountView {
    pub account: String,
    pub name: String,
    pub added_at: u64,
}

/// The call that sends a draft in its app, kept beside the action it belongs to.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendCall {
    /// `{"method": ..., "args": {...}}`, as a lens's `reply_call` is.
    pub call: String,
}

/// Who is calling, as far as the feed is concerned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Caller {
    /// You, on any of your devices.
    Owner,
    /// An API key of yours: an agent that works in your name.
    Key,
    /// An agent account you added, and the name you added it under.
    Agent(String),
}

/// What [`crate::FeedItem::by`] says for an agent with an API key of yours,
/// which has no name of its own.
pub const YOUR_KEY: &str = "your agent";

impl Caller {
    /// Who wrote a row that would otherwise read as yours or an app's.
    pub(crate) fn author(self) -> Option<String> {
        match self {
            Self::Owner => None,
            Self::Key => Some(YOUR_KEY.to_owned()),
            Self::Agent(name) => Some(name),
        }
    }
}

impl Hyperfeed {
    /// You, or an agent you added: who may make the agent's side of the feed.
    pub(crate) fn require_agent(&self) -> app::Result<Caller> {
        let caller = Self::caller();
        if env::app_owner() == caller {
            return Ok(match env::caller() {
                env::Caller::ApiKey { .. } => Caller::Key,
                _ => Caller::Owner,
            });
        }
        match self.agent_accounts.get(&caller)? {
            Some(a) if !a.removed => Ok(Caller::Agent(a.name.clone())),
            _ => Err(forbidden(
                "only the feed's owner, or an agent they added, can write to it",
            )),
        }
    }

    /// As [`Self::require_agent`], where the call names the agent it is for:
    /// an added agent may name only itself.
    pub(crate) fn require_agent_as(&self, name: &str) -> app::Result<Caller> {
        let caller = self.require_agent()?;
        if let Caller::Agent(own) = &caller {
            if own != name {
                return Err(forbidden(format!(
                    "this agent was added as {own:?} and cannot speak as {name:?}"
                )));
            }
        }
        Ok(caller)
    }

    /// The agent a call says it is from. An added agent that leaves it out is
    /// named, and one that gives another's name is refused.
    pub(crate) fn named_agent(&self, name: String) -> app::Result<String> {
        match self.require_agent()? {
            Caller::Agent(own) if name.trim().is_empty() => Ok(own),
            _ => self.require_agent_as(name.trim()).map(|_| name),
        }
    }

    pub(crate) fn agent_account_add(&mut self, account: String, name: String) -> app::Result<()> {
        self.require_owner()?;
        let account = account.trim().to_owned();
        let name = name.trim().to_owned();
        Self::check_len("account", &account, MAX_KEY, true)?;
        Self::check_len("name", &name, MAX_KEY, true)?;
        if account == env::app_owner() {
            return Err(invalid(
                "that is your own account; your agent there writes as you already",
            ));
        }
        let live: Vec<(String, AgentAccount)> = self
            .agent_accounts
            .entries()?
            .filter(|(_, a)| !a.removed)
            .collect();
        if let Some((other, _)) = live
            .iter()
            .find(|(acc, a)| a.name == name && *acc != account)
        {
            return Err(invalid(format!(
                "{name:?} is already the name of agent account {other}; remove it first"
            )));
        }
        if !live.iter().any(|(acc, _)| *acc == account) && live.len() >= MAX_AGENT_ACCOUNTS {
            return Err(invalid(format!(
                "{MAX_AGENT_ACCOUNTS} agent accounts, limit is {MAX_AGENT_ACCOUNTS}"
            )));
        }
        let at = self.next_account_at(&account)?;
        self.agent_accounts.insert(
            account,
            AgentAccount {
                name,
                at,
                removed: false,
            },
        )?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    pub(crate) fn agent_account_remove(&mut self, account: String) -> app::Result<()> {
        self.require_owner()?;
        let account = account.trim().to_owned();
        let Some(old) = self.agent_accounts.get(&account)? else {
            return Err(invalid(format!("no agent account {account}")));
        };
        if old.removed {
            return Ok(());
        }
        let name = old.name.clone();
        let at = self.next_account_at(&account)?;
        self.agent_accounts.insert(
            account,
            AgentAccount {
                at,
                removed: true,
                ..old
            },
        )?;
        // Phones it wakes subscribe again, to the next agent that sends.
        self.push_key_forget(&name)?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// The accounts that may read the feed: yours and your agents'.
    pub(crate) fn readers(&self) -> app::Result<Vec<String>> {
        let agents = self.agent_accounts.entries()?;
        Ok(std::iter::once(env::app_owner())
            .chain(
                agents
                    .filter(|(_, a)| !a.removed)
                    .map(|(account, _)| account),
            )
            .collect())
    }

    fn next_account_at(&self, account: &str) -> app::Result<u64> {
        Ok(match self.agent_accounts.get(account)? {
            Some(a) => now_ms().max(a.at + 1),
            None => now_ms(),
        })
    }

    /// The agent accounts you added, by name.
    pub(crate) fn agent_account_list(&self) -> app::Result<Vec<AgentAccountView>> {
        let mut out: Vec<AgentAccountView> = self
            .agent_accounts
            .entries()?
            .filter(|(_, a)| !a.removed)
            .map(|(account, a)| AgentAccountView {
                account,
                name: a.name,
                added_at: a.at,
            })
            .collect();
        out.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.account.cmp(&b.account)));
        Ok(out)
    }

    /// A draft's send call: a JSON object naming a `method` and its `args`. It
    /// is the call you are shown and the rules were asked about, `shown`, and
    /// it sends what you approve.
    pub(crate) fn check_send_call(call: &str, shown: &str, ask: &Ask) -> app::Result<()> {
        Self::check_len("send_call", call, MAX_FIELDS, true)?;
        let value: serde_json::Value = serde_json::from_str(call)
            .map_err(|e| invalid(format!("send_call is not JSON: {e}")))?;
        let method = value
            .get("method")
            .and_then(|m| m.as_str())
            .unwrap_or_default();
        if method.trim().is_empty() {
            return Err(invalid("send_call names no method"));
        }
        if method != shown {
            return Err(invalid(format!(
                "send_call calls {method:?}, but the proposal says {shown:?}"
            )));
        }
        if !value.get("args").is_some_and(serde_json::Value::is_object) {
            return Err(invalid("send_call's args must be an object"));
        }
        Self::check_carries_answer(call, ask)
    }

    /// Where you are asked for a reply, the call has your words in it: an
    /// argument written from `answer`. Otherwise it would send something else.
    pub(crate) fn check_carries_answer(call: &str, ask: &Ask) -> app::Result<()> {
        // `answer` inside a quoted text is that text, not what you wrote.
        fn reads_answer(expr: &str) -> bool {
            let mut code = String::new();
            let mut quote = None;
            let mut chars = expr.chars();
            while let Some(c) = chars.next() {
                match quote {
                    Some(_) if c == '\\' => {
                        chars.next();
                    }
                    Some(q) if c == q => quote = None,
                    Some(_) => {}
                    None if c == '"' || c == '\'' => quote = Some(c),
                    None => code.push(c),
                }
            }
            code.contains("answer")
        }
        fn has_answer(v: &serde_json::Value) -> bool {
            match v {
                serde_json::Value::String(s) => s.strip_prefix('=').is_some_and(reads_answer),
                serde_json::Value::Array(all) => all.iter().any(has_answer),
                serde_json::Value::Object(all) => all.values().any(has_answer),
                _ => false,
            }
        }
        let call: serde_json::Value =
            serde_json::from_str(call).map_err(|e| invalid(format!("not JSON: {e}")))?;
        if ask.kind == "reply" && !has_answer(&call["args"]) {
            return Err(invalid(
                "the call does not send the reply: write \"=answer\" where it goes",
            ));
        }
        Ok(())
    }

    /// The send call of a draft, or `None` for an action the agent carries out.
    pub(crate) fn send_call_of(&self, id: &str) -> app::Result<Option<String>> {
        Ok(self.sends.get(id)?.map(|s| s.call.clone()))
    }
}

impl Hyperfeed {
    /// The calling account: the account itself, or the account an API key
    /// acts for. Anything else (the platform, another app) is `""`, which is
    /// never the owner nor an agent you added.
    pub(crate) fn caller() -> String {
        match env::caller() {
            SignedIn::Account(account) | SignedIn::ApiKey { account, .. } => account,
            _ => String::new(),
        }
    }

    /// You, signed in. An API key of yours is your agent (see
    /// [`Self::require_agent`]): it never decides for you.
    pub(crate) fn require_owner(&self) -> app::Result<()> {
        match env::caller() {
            SignedIn::Account(account) if account == env::app_owner() => Ok(()),
            SignedIn::ApiKey { account, .. } if account == env::app_owner() => Err(forbidden(
                "an API key works as your agent and cannot decide for you: sign in to do this",
            )),
            _ => Err(forbidden("only the feed's owner can write to it")),
        }
    }

    /// Whoever may see the feed: you, your keys and the agents you added. Not
    /// everyone the app instance reaches, which may be the whole organization.
    pub(crate) fn require_reader(&self) -> app::Result<()> {
        match self.require_agent() {
            Ok(_) => Ok(()),
            Err(_) => Err(forbidden(
                "only the feed's owner, or an agent they added, can read it",
            )),
        }
    }
}
