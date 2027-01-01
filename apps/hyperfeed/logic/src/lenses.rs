//! The lenses your agent proposes for an app, and your decision on each.

use calimero_sdk::prelude::*;

use crate::store::{emit, invalid};
use crate::{
    now_ms, Ev, Hyperfeed, Lens, LensView, LENS_APPROVED, LENS_PROPOSED, LENS_REJECTED, MAX_KEY,
    MAX_LENS, MAX_WHY,
};

impl Hyperfeed {
    /// [`Hyperfeed::propose_lens`].
    pub(crate) fn lens_propose(
        &mut self,
        app_key: String,
        application_id: String,
        spec: String,
        summary: String,
    ) -> app::Result<LensView> {
        self.require_agent()?;
        Self::check_app(&app_key)?;
        Self::check_len("application_id", &application_id, MAX_KEY, true)?;
        Self::check_len("spec", &spec, MAX_LENS, true)?;
        Self::check_len("summary", &summary, MAX_WHY, true)?;
        Self::check_json_object("spec", &spec)?;
        let key = Self::lens_key(&app_key, &application_id);
        let prior = self.lenses.get(&key)?;
        if let Some(l) = &prior {
            if l.spec == spec && l.summary == summary {
                return Ok(Self::lens_view(l.clone()));
            }
        }
        let lens = Lens {
            app: app_key,
            application_id,
            spec,
            summary,
            status: LENS_PROPOSED.to_owned(),
            updated_at: prior.map_or(now_ms(), |l| now_ms().max(l.updated_at + 1)),
        };
        self.lenses.insert(key, lens.clone())?;
        emit(Ev::LensChanged {
            app: &lens.app,
            status: &lens.status,
        })?;
        Ok(Self::lens_view(lens))
    }

    pub(crate) fn lens_key(app_key: &str, application_id: &str) -> String {
        format!("{app_key}@{application_id}")
    }

    pub(crate) fn lens_view(l: Lens) -> LensView {
        LensView {
            app: l.app,
            application_id: l.application_id,
            spec: l.spec,
            summary: l.summary,
            status: l.status,
            updated_at: l.updated_at,
        }
    }

    /// [`Hyperfeed::decide_lens`].
    pub(crate) fn lens_decide(
        &mut self,
        app_key: String,
        application_id: String,
        decision: String,
        seen_at: Option<u64>,
    ) -> app::Result<LensView> {
        self.require_owner()?;
        Self::check_one_of("decision", &decision, &["approve", "reject"])?;
        let key = Self::lens_key(&app_key, &application_id);
        let mut lens = self
            .lenses
            .get(&key)?
            .ok_or_else(|| invalid(format!("no lens for {app_key} at {application_id}")))?;
        Self::check_seen(seen_at, lens.updated_at)?;
        lens.status = if decision == "approve" {
            LENS_APPROVED
        } else {
            LENS_REJECTED
        }
        .to_owned();
        lens.updated_at = now_ms().max(lens.updated_at + 1);
        self.lenses.insert(key, lens.clone())?;
        emit(Ev::LensChanged {
            app: &lens.app,
            status: &lens.status,
        })?;
        Ok(Self::lens_view(lens))
    }

    /// [`Hyperfeed::lenses`].
    pub(crate) fn lens_list(&self) -> app::Result<Vec<LensView>> {
        self.require_reader()?;
        let mut out: Vec<LensView> = self
            .lenses
            .entries()?
            .map(|(_, l)| LensView {
                app: l.app,
                application_id: l.application_id,
                spec: l.spec,
                summary: l.summary,
                status: l.status,
                updated_at: l.updated_at,
            })
            .collect();
        out.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.app.cmp(&b.app))
        });
        Ok(out)
    }
}
