//! Your standing rules, for every agent or for one, and those your agent suggests.

use calimero_sdk::prelude::*;

use crate::store::{emit, invalid};
use crate::{
    now_ms, AgentRule, AgentRuleView, Ev, Hyperfeed, Rule, RuleProposal, RuleProposalView,
    RuleView, MAX_CHAIN, MAX_KEY, MAX_RULES, MAX_RULE_PROPOSALS, MAX_WHY, RULE_PROPOSED,
};

impl Hyperfeed {
    /// Your rules in force, oldest first.
    pub(crate) fn active_rules(&self) -> app::Result<Vec<RuleView>> {
        let mut out: Vec<RuleView> = self
            .rules
            .entries()?
            .filter(|(_, r)| !r.removed)
            .map(|(id, r)| RuleView {
                id,
                text: r.text,
                created_at: r.created_at,
            })
            .collect();
        out.sort_by(|a, b| {
            a.created_at
                .cmp(&b.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }

    pub(crate) fn insert_rule(&mut self, text: String) -> app::Result<RuleView> {
        let rules = self.active_rules()?;
        if let Some(same) = rules.iter().find(|r| r.text.eq_ignore_ascii_case(&text)) {
            return Ok(same.clone());
        }
        if rules.len() >= MAX_RULES {
            return Err(invalid(format!(
                "you have {MAX_RULES} rules, the limit; remove one first"
            )));
        }
        // Strictly after the newest rule: two added in one millisecond keep
        // their order, instead of falling back to their random ids.
        let now = now_ms().max(rules.iter().map(|r| r.created_at + 1).max().unwrap_or(0));
        let id = Self::fresh_id();
        self.rules.insert(
            id.clone(),
            Rule {
                text: text.clone(),
                created_at: now,
                removed: false,
                updated_at: now,
            },
        )?;
        emit(Ev::SettingsChanged)?;
        Ok(RuleView {
            id,
            text,
            created_at: now,
        })
    }

    /// Your rules for one agent only, by agent then oldest first.
    pub(crate) fn active_agent_rules(&self) -> app::Result<Vec<AgentRuleView>> {
        let mut out: Vec<AgentRuleView> = self
            .agent_rules
            .entries()?
            .filter(|(_, r)| !r.removed)
            .map(|(id, r)| AgentRuleView {
                id,
                agent: r.agent,
                text: r.text,
                created_at: r.created_at,
            })
            .collect();
        out.sort_by(|a, b| {
            a.agent
                .cmp(&b.agent)
                .then_with(|| a.created_at.cmp(&b.created_at))
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }

    /// [`Hyperfeed::add_agent_rule`].
    pub(crate) fn agent_rule_add(
        &mut self,
        agent: String,
        text: String,
    ) -> app::Result<AgentRuleView> {
        self.require_owner()?;
        let agent = agent.trim().to_owned();
        Self::check_len("agent", &agent, MAX_KEY, true)?;
        let text = Self::check_rule(&text)?;
        let mine: Vec<AgentRuleView> = self
            .active_agent_rules()?
            .into_iter()
            .filter(|r| r.agent == agent)
            .collect();
        if let Some(same) = mine.iter().find(|r| r.text.eq_ignore_ascii_case(&text)) {
            return Ok(same.clone());
        }
        if mine.len() >= MAX_RULES {
            return Err(invalid(format!(
                "{agent} has {MAX_RULES} rules, the limit; remove one first"
            )));
        }
        // Strictly after this agent's newest rule, as in `insert_rule`.
        let now = now_ms().max(mine.iter().map(|r| r.created_at + 1).max().unwrap_or(0));
        let id = Self::fresh_id();
        self.agent_rules.insert(
            id.clone(),
            AgentRule {
                agent: agent.clone(),
                text: text.clone(),
                created_at: now,
                removed: false,
                updated_at: now,
            },
        )?;
        emit(Ev::SettingsChanged)?;
        Ok(AgentRuleView {
            id,
            agent,
            text,
            created_at: now,
        })
    }

    pub(crate) fn put_rule_proposal(
        &mut self,
        text: String,
        why: String,
        chain: String,
    ) -> app::Result<RuleProposalView> {
        let text = Self::check_rule(&text)?;
        Self::check_len("why", &why, MAX_WHY, false)?;
        Self::check_len("chain", &chain, MAX_CHAIN, false)?;
        if !chain.is_empty() && !self.chain_exists(&chain)? {
            return Err(invalid(format!("no chain {chain}")));
        }
        if self
            .active_rules()?
            .iter()
            .any(|r| r.text.eq_ignore_ascii_case(&text))
        {
            return Err(invalid("that is already one of the user's rules"));
        }
        let waiting = self.waiting_rule_proposals()?;
        if let Some(same) = waiting.iter().find(|p| p.text.eq_ignore_ascii_case(&text)) {
            return Ok(same.clone());
        }
        if waiting.len() >= MAX_RULE_PROPOSALS {
            return Err(invalid(format!(
                "{MAX_RULE_PROPOSALS} suggested rules already wait for the user"
            )));
        }
        let now = now_ms();
        let id = Self::fresh_id();
        let proposal = RuleProposal {
            text,
            why,
            chain,
            status: RULE_PROPOSED.to_owned(),
            created_at: now,
            updated_at: now,
        };
        let view = Self::rule_proposal_view(id.clone(), &proposal);
        self.rule_proposals.insert(id, proposal)?;
        emit(Ev::SettingsChanged)?;
        Ok(view)
    }

    pub(crate) fn waiting_rule_proposal(&self, id: &str) -> app::Result<RuleProposal> {
        let proposal = self
            .rule_proposals
            .get(id)?
            .ok_or_else(|| invalid(format!("no suggested rule {id}")))?;
        if proposal.status != RULE_PROPOSED {
            return Err(invalid(format!(
                "suggested rule {id} is already {}",
                proposal.status
            )));
        }
        Ok(proposal)
    }

    /// Rules your agent suggested that wait for you, newest first.
    pub(crate) fn waiting_rule_proposals(&self) -> app::Result<Vec<RuleProposalView>> {
        let mut out: Vec<RuleProposalView> = self
            .rule_proposals
            .entries()?
            .filter(|(_, p)| p.status == RULE_PROPOSED)
            .map(|(id, p)| Self::rule_proposal_view(id, &p))
            .collect();
        out.sort_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }

    pub(crate) fn rule_proposal_view(id: String, p: &RuleProposal) -> RuleProposalView {
        RuleProposalView {
            id,
            text: p.text.clone(),
            why: p.why.clone(),
            chain: p.chain.clone(),
            status: p.status.clone(),
            created_at: p.created_at,
        }
    }
}
