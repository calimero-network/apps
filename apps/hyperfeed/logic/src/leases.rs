//! Which agent session works on a chain.

use calimero_sdk::prelude::*;

use crate::members::Caller;
use crate::store::{emit, forbidden, invalid};
use crate::{now_ms, Ev, Hyperfeed, Lease, LeaseView, MAX_CHAIN, MAX_KEY};

impl Hyperfeed {
    pub(crate) fn lease_view(chain: &str, l: &Lease) -> LeaseView {
        LeaseView {
            chain: chain.to_owned(),
            session: l.session.clone(),
            agent: l.agent.clone(),
            claimed_at: l.claimed_at,
            expires_at: l.expires_at,
        }
    }

    /// Why `session` may not have `chain` now: another session holds a lease
    /// on it that has not run out.
    pub(crate) fn held_by_other(
        chain: &str,
        session: &str,
        lease: Option<&Lease>,
        now: u64,
    ) -> app::Result<()> {
        match lease {
            Some(l) if l.session != session && l.expires_at > now => {
                let who = if l.agent.is_empty() {
                    "another session"
                } else {
                    &l.agent
                };
                Err(invalid(format!(
                    "chain {chain} is held by {who} for {} s more",
                    (l.expires_at - now).div_ceil(1_000)
                )))
            }
            _ => Ok(()),
        }
    }

    /// Anyone who reads the feed sees a lease's session id, so an added agent
    /// also has to be the one the lease names.
    pub(crate) fn check_own_lease(&self, chain: &str, lease: &Lease) -> app::Result<()> {
        match self.require_agent()? {
            Caller::Agent(name) if name != lease.agent => {
                Err(forbidden(format!("chain {chain} is held by another agent")))
            }
            _ => Ok(()),
        }
    }

    /// [`Hyperfeed::claim_chain`].
    pub(crate) fn lease_claim(
        &mut self,
        chain: String,
        session: String,
        ttl_ms: u64,
        agent: Option<String>,
    ) -> app::Result<LeaseView> {
        let agent = self.named_agent(agent.unwrap_or_default())?;
        Self::check_lease(&chain, &session, ttl_ms)?;
        Self::check_len("agent", &agent, MAX_KEY, false)?;
        let now = now_ms();
        let prior = self.leases.get(&chain)?;
        Self::held_by_other(&chain, &session, prior.as_ref(), now)?;
        if let Some(l) = prior.as_ref().filter(|l| l.expires_at > now) {
            self.check_own_lease(&chain, l)?;
        }
        let still_mine = prior
            .as_ref()
            .filter(|l| l.session == session && l.expires_at > now)
            .map(|l| l.claimed_at);
        let updated_at = prior.as_ref().map_or(now, |l| now.max(l.updated_at + 1));
        let lease = Lease {
            claimed_at: still_mine.unwrap_or(now),
            session,
            agent,
            expires_at: now + ttl_ms,
            updated_at,
        };
        let view = Self::lease_view(&chain, &lease);
        let fresh = still_mine.is_none();
        self.leases.insert(chain.clone(), lease)?;
        if fresh {
            emit(Ev::ChainLeaseChanged { chain: &chain })?;
        }
        Ok(view)
    }

    /// [`Hyperfeed::renew_chain`].
    pub(crate) fn lease_renew(
        &mut self,
        chain: String,
        session: String,
        ttl_ms: u64,
    ) -> app::Result<LeaseView> {
        self.require_agent()?;
        Self::check_lease(&chain, &session, ttl_ms)?;
        let now = now_ms();
        let mut lease = self
            .leases
            .get(&chain)?
            .ok_or_else(|| invalid(format!("chain {chain} is not claimed")))?;
        self.check_own_lease(&chain, &lease)?;
        Self::held_by_other(&chain, &session, Some(&lease), now)?;
        if lease.session != session || lease.expires_at == 0 {
            return Err(invalid(format!(
                "this session does not hold chain {chain}; claim it again"
            )));
        }
        lease.expires_at = now + ttl_ms;
        lease.updated_at = now.max(lease.updated_at + 1);
        let view = Self::lease_view(&chain, &lease);
        self.leases.insert(chain, lease)?;
        Ok(view)
    }

    /// [`Hyperfeed::release_chain`].
    pub(crate) fn lease_release(&mut self, chain: String, session: String) -> app::Result<bool> {
        self.require_agent()?;
        Self::check_len("chain", &chain, MAX_CHAIN, true)?;
        Self::check_len("session", &session, MAX_KEY, true)?;
        let Some(mut lease) = self.leases.get(&chain)? else {
            return Ok(false);
        };
        if lease.session != session || lease.expires_at == 0 {
            return Ok(false);
        }
        self.check_own_lease(&chain, &lease)?;
        lease.expires_at = 0;
        lease.updated_at = now_ms().max(lease.updated_at + 1);
        self.leases.insert(chain.clone(), lease)?;
        emit(Ev::ChainLeaseChanged { chain: &chain })?;
        Ok(true)
    }
}
