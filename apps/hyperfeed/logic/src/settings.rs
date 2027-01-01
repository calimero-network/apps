//! What you set: modes, guards, and what each agent may reach.

use calimero_sdk::prelude::*;

use crate::store::{emit, invalid};
use crate::{
    now_ms, Access, AccessView, AgentView, AssignmentView, Ev, Folder, Guard, GuardView, Hyperfeed,
    Policy, PolicyView, Reach, ReachLine, ReachView, SettingsView, AGENT_MODES, GUARDS, MAX_KEY,
    MAX_REACH, MAX_SHORT, NOTIFICATION_MODES,
};

impl Hyperfeed {
    /// [`Hyperfeed::set_policy`].
    pub(crate) fn policy_set(
        &mut self,
        app_key: String,
        agent: String,
        notifications: String,
    ) -> app::Result<PolicyView> {
        self.require_owner()?;
        Self::check_app(&app_key)?;
        Self::check_one_of("agent", &agent, AGENT_MODES)?;
        Self::check_one_of("notifications", &notifications, NOTIFICATION_MODES)?;
        let updated_at = match self.policies.get(&app_key)? {
            Some(p) => now_ms().max(p.updated_at + 1),
            None => now_ms(),
        };
        let policy = Policy {
            app: app_key.clone(),
            agent,
            notifications,
            updated_at,
        };
        self.policies.insert(app_key.clone(), policy)?;
        emit(Ev::SettingsChanged)?;
        self.policy_for(&app_key)
    }

    /// [`Hyperfeed::set_guard`].
    pub(crate) fn guard_set(&mut self, category: String, enabled: bool) -> app::Result<()> {
        self.require_owner()?;
        Self::check_category(&category)?;
        if category.is_empty() {
            return Err(invalid("category must not be empty"));
        }
        let updated_at = match self.guards.get(&category)? {
            Some(g) => now_ms().max(g.updated_at + 1),
            None => now_ms(),
        };
        self.guards.insert(
            category.clone(),
            Guard {
                category,
                enabled,
                updated_at,
            },
        )?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// [`Hyperfeed::set_access`].
    pub(crate) fn access_set(
        &mut self,
        agent: String,
        folders: Vec<Folder>,
        shell: bool,
        web: bool,
    ) -> app::Result<()> {
        self.require_owner()?;
        Self::check_len("agent", &agent, MAX_KEY, true)?;
        Self::check_folders(&folders)?;
        let updated_at = match self.access.get(&agent)? {
            Some(a) => now_ms().max(a.updated_at + 1),
            None => now_ms(),
        };
        self.access.insert(
            agent,
            Access {
                folders,
                shell,
                web,
                updated_at,
            },
        )?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// [`Hyperfeed::agent_reach`].
    pub(crate) fn reach_set(&mut self, name: String, lines: Vec<ReachLine>) -> app::Result<()> {
        self.require_agent_as(&name)?;
        Self::check_len("name", &name, MAX_KEY, true)?;
        if lines.len() > MAX_REACH {
            return Err(invalid(format!(
                "{} reach lines, limit is {MAX_REACH}",
                lines.len()
            )));
        }
        for l in &lines {
            Self::check_len("serves", &l.serves, MAX_SHORT, true)?;
            Self::check_len("profile", &l.profile, MAX_SHORT, true)?;
            Self::check_len("model", &l.model, MAX_SHORT, false)?;
            Self::check_folders(&l.folders)?;
        }
        let at = match self.reach.get(&name)? {
            Some(r) => now_ms().max(r.at + 1),
            None => now_ms(),
        };
        self.reach.insert(name, Reach { lines, at })?;
        emit(Ev::SettingsChanged)?;
        Ok(())
    }

    /// [`Hyperfeed::settings`].
    pub(crate) fn settings_view(&self) -> app::Result<SettingsView> {
        self.require_reader()?;
        let mut policies: Vec<PolicyView> = self
            .policies
            .entries()?
            .map(|(_, p)| PolicyView {
                app: p.app,
                agent: p.agent,
                notifications: p.notifications,
            })
            .collect();
        policies.sort_by(|a, b| a.app.cmp(&b.app));
        let mut guards = Vec::with_capacity(GUARDS.len());
        for (category, _) in GUARDS {
            guards.push(GuardView {
                category: (*category).to_owned(),
                enabled: self.guard_on(category)?,
            });
        }
        let mut agents: Vec<AgentView> = self
            .presence
            .entries()?
            .map(|(name, p)| AgentView {
                name,
                seen_at: p.seen_at,
            })
            .collect();
        agents.sort_by(|a, b| b.seen_at.cmp(&a.seen_at).then_with(|| a.name.cmp(&b.name)));
        let mut access: Vec<AccessView> = self
            .access
            .entries()?
            .map(|(agent, a)| AccessView {
                agent,
                folders: a.folders,
                shell: a.shell,
                web: a.web,
                updated_at: a.updated_at,
            })
            .collect();
        access.sort_by(|a, b| a.agent.cmp(&b.agent));
        let mut reach: Vec<ReachView> = self
            .reach
            .entries()?
            .map(|(agent, r)| ReachView {
                agent,
                lines: r.lines,
                at: r.at,
            })
            .collect();
        reach.sort_by(|a, b| a.agent.cmp(&b.agent));
        // An app given back to the default agent keeps its record, with no agent.
        let mut assignments: Vec<AssignmentView> = self
            .assignments
            .entries()?
            .filter(|(_, a)| !a.agent.is_empty())
            .map(|(app, a)| AssignmentView {
                app,
                agent: a.agent,
                updated_at: a.updated_at,
            })
            .collect();
        assignments.sort_by(|a, b| a.app.cmp(&b.app));
        Ok(SettingsView {
            owner: env::app_owner(),
            paused: self.is_paused()?,
            policies,
            guards,
            agents,
            rules: self.active_rules()?,
            rule_proposals: self.waiting_rule_proposals()?,
            // Which agent takes a message is set per app now (`assignments`), so
            // clients no longer offer a mode; one a message carries is still kept.
            message_modes: Vec::new(),
            access,
            reach,
            assignments,
            agent_rules: self.active_agent_rules()?,
            action_modes: self.action_mode_list()?,
            agent_accounts: self.agent_account_list()?,
        })
    }
}
