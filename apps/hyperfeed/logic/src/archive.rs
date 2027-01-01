//! Putting chains away, and bringing them back.

use calimero_sdk::prelude::*;

use crate::store::{emit, invalid};
use crate::{now_ms, Archived, Ev, Hyperfeed, MAX_CHAIN};

impl Hyperfeed {
    pub(crate) fn set_archived(
        &mut self,
        chains: &[String],
        archived: bool,
        until: u64,
    ) -> app::Result<u32> {
        let mut count = 0u32;
        for chain in chains {
            Self::check_len("chain", chain, MAX_CHAIN, false)?;
            let latest = self
                .chain_rows(chain)?
                .iter()
                .map(|b| b.chain_at().max(b.at()))
                .max()
                .ok_or_else(|| invalid(format!("no chain {chain}")))?;
            let updated_at = match self.archived.get(chain)? {
                Some(a) => now_ms().max(a.updated_at + 1),
                None => now_ms(),
            };
            self.archived.insert(
                chain.clone(),
                Archived {
                    archived,
                    at: latest,
                    until,
                    updated_at,
                },
            )?;
            count += 1;
        }
        emit(Ev::ArchiveChanged { count })?;
        Ok(count)
    }
}
