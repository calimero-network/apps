//! What your agent may do, by your pause, modes, guards, and what you allowed for the session.

use calimero_sdk::prelude::*;

use crate::{
    current, Action, Hyperfeed, PolicyView, Verdict, DEFAULT_AGENT_MODE, DEFAULT_NOTIFICATION_MODE,
    GRANT_WINDOW_MS, GUARDS, SESSION_GRANT, STATUS_APPROVED, STATUS_FAILED, STATUS_PENDING,
};

impl Hyperfeed {
    pub(crate) fn policy_for(&self, app: &str) -> app::Result<PolicyView> {
        Ok(match self.policies.get(app)? {
            Some(p) => PolicyView {
                app: p.app.clone(),
                agent: p.agent.clone(),
                notifications: p.notifications.clone(),
            },
            None => PolicyView {
                app: app.to_owned(),
                agent: DEFAULT_AGENT_MODE.to_owned(),
                notifications: DEFAULT_NOTIFICATION_MODE.to_owned(),
            },
        })
    }

    pub(crate) fn guard_on(&self, category: &str) -> app::Result<bool> {
        if category.is_empty() {
            return Ok(false);
        }
        if let Some(g) = self.guards.get(category)? {
            return Ok(g.enabled);
        }
        Ok(GUARDS
            .iter()
            .find(|(name, _)| *name == category)
            .is_some_and(|(_, on)| *on))
    }

    pub(crate) fn is_paused(&self) -> app::Result<bool> {
        Ok(self.agent.get("main")?.is_some_and(|a| a.paused))
    }

    /// The rules' answer for a call the app's actions resolved: the app's
    /// mode, then the pause, your guards and your setting for the action.
    pub(crate) fn verdict_for(
        &self,
        app: &str,
        call: &crate::actions::Resolved,
    ) -> app::Result<Verdict> {
        let policy = self.policy_for(app)?;
        let answer = |decision: &str, reason: String| Verdict {
            decision: decision.to_owned(),
            reason,
        };
        let label = call.action.as_ref().map(|a| a.label.as_str());
        if policy.agent == "off" {
            return Ok(answer("refuse", format!("your agent is off in {app}")));
        }
        if let (Some(label), "off") = (label, call.mode.as_str()) {
            return Ok(answer(
                "refuse",
                format!("you turned off \"{label}\" in {app}"),
            ));
        }
        // A guard covers reads too: "Reading a secret" is about nothing else.
        if !call.writes && self.guard_on(&call.category)? {
            return Ok(answer(
                "ask",
                format!("\"{}\" always needs you", call.category),
            ));
        }
        if !call.writes {
            return Ok(answer("act", format!("reading in {app} is allowed")));
        }
        if policy.agent == "read" {
            return Ok(answer(
                "refuse",
                format!("your agent may only read in {app}"),
            ));
        }
        if self.is_paused()? {
            return Ok(answer("ask", "your agent is paused".to_owned()));
        }
        if self.guard_on(&call.category)? {
            return Ok(answer(
                "ask",
                format!("\"{}\" always needs you", call.category),
            ));
        }
        if call.uncovered {
            return Ok(answer(
                "ask",
                format!("this isn't one of {app}'s actions yet"),
            ));
        }
        match (label, call.mode.as_str()) {
            (Some(label), "ask") => {
                return Ok(answer("ask", format!("\"{label}\" asks first in {app}")))
            }
            (Some(label), "act") => {
                return Ok(answer(
                    "act",
                    format!("you let your agent \"{label}\" in {app}"),
                ))
            }
            _ => {}
        }
        if policy.agent == "ask" {
            return Ok(answer("ask", format!("your agent asks first in {app}")));
        }
        Ok(answer("act", format!("your agent may act in {app}")))
    }

    /// Whether `grant` lets an outcome in `app` stand without asking: only
    /// the app's mode, or your setting for the action, asked for you (not a
    /// pause, a guard or a method no action names), and `grant` is a proposal
    /// in that app, for the same action when the app has actions, that you
    /// allowed for the session within [`GRANT_WINDOW_MS`].
    pub(crate) fn granted(
        &self,
        grant: &str,
        app: &str,
        call: &crate::actions::Resolved,
        now: u64,
    ) -> app::Result<bool> {
        if grant.is_empty()
            || self.policy_for(app)?.agent == "off"
            || call.mode == "off"
            || call.uncovered
            || self.is_paused()?
            || self.guard_on(&call.category)?
        {
            return Ok(false);
        }
        let Some(proposal) = self.actions.get(grant)? else {
            return Ok(false);
        };
        // It went ahead on its own: its note is your agent's draft, not your answer.
        if self.autoruns.get(grant)?.is_some_and(|a| a.fired_at > 0) {
            return Ok(false);
        }
        let action = call.action.as_ref().map(|a| a.id.clone());
        if action.is_some() && self.action_of(app, &proposal.method)? != action {
            return Ok(false);
        }
        Ok(proposal.app == app
            && proposal.history.iter().any(|s| {
                s.status == STATUS_APPROVED
                    && s.note == SESSION_GRANT
                    && now.saturating_sub(s.at) <= GRANT_WINDOW_MS
            }))
    }

    pub(crate) fn action_needs_you(a: &Action) -> bool {
        matches!(
            current(&a.history).status.as_str(),
            STATUS_PENDING | STATUS_FAILED
        ) || (!a.breach.is_empty() && !a.reviewed)
    }
}
