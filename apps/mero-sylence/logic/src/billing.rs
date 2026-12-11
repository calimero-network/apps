//! Cloud AI calls and premium features, sold through the workspace's Billing member
//! (`uses.billing` in Cargo.toml: Calimero's Billing, created with each workspace).
//!
//! Sylence is the member's admin: only Sylence holds, spends and releases its units,
//! always as itself. The developer sells through their own Stripe; the member keeps the
//! workspace's balances and entitlements, and Sylence asks it before premium work. Local
//! models are free; there is no free Cloud AI.
//!
//! - **Cloud AI** costs one call from the `calls` balance ([`CALLS`]) per piece of work,
//!   each held under its own key before anything is sent:
//!   - a meeting's analysis and transcription ([`meeting_key`]): the meeting's content
//!     version is in the key, so running Cloud AI again on the same transcript is free, and
//!     once the transcript changed it costs again;
//!   - a review of one meeting for a collection ([`review_key`]): the brief's hash is in the
//!     key, so reviewing again with the same brief is free, and after a brief edit it costs;
//!   - a comparison of a collection's candidates ([`rank_key`]): one call per run.
//!
//!   Every request of one piece of work (each person, the summary, each transcribed piece)
//!   names the same key. The first answer saved spends the call (or charges it anew if it
//!   was given back meanwhile); a fatal failure before any answer gives it back; a hold
//!   nobody settles is given back by the member after [`HOLD_SECS`]. A key already charged
//!   runs free (`already`).
//! - **Any other premium feature** calls [`require_entitlement`] (a plan) or
//!   [`hold_units`] (a metered balance) in one line.
//! - **Billing off:** until the developer has connected Stripe and offers a product
//!   (`configured: false`), the member lets every hold and requirement through. A
//!   workspace with no Billing member (one created before this release, until it is
//!   updated) is the same: nothing is charged.
//!
//! The page cannot call the member itself: a session opened on Sylence's frontend reaches
//! Sylence's own instances only, and the member is another package's instance. So the
//! page's billing calls (`billingStatus`, `billingCatalog`, `billingCheckout`,
//! `billingConfirm`, `billingPortal`, `billingRefresh`) are thin pass-throughs on
//! Sylence, which checks who may buy or manage billing and forwards them unchanged.

use calimero_sdk::prelude::*;

use crate::uses::billing as bill;
use crate::Error;

/// The balance Cloud AI calls are kept on.
pub const CALLS: &str = "calls";

const MINUTE_MS: u64 = 60 * 1_000;
const DAY_MS: u64 = 24 * 60 * MINUTE_MS;

/// How long the member keeps a call held before it gives an unsettled hold back
/// (`hold`'s `ttlSecs`): long enough for a meeting's Cloud AI work to answer.
pub const HOLD_SECS: u32 = 15 * 60;

/// How long Sylence trusts its own note that a call is held, without asking
/// the member: two thirds of [`HOLD_SECS`], well before the member gives it back.
pub const HELD_FOR_MS: u64 = HOLD_SECS as u64 * 1_000 * 2 / 3;

/// How long the member remembers a key it charged (Billing's `CHARGED_TTL_MS`): a hold
/// of the same key within it is free.
pub const MEMBER_CHARGED_MS: u64 = 90 * DAY_MS;

/// How long Sylence trusts its own note that a call was charged: a day under
/// [`MEMBER_CHARGED_MS`], after which a hold of the same key charges again.
pub const CHARGED_FOR_MS: u64 = MEMBER_CHARGED_MS - DAY_MS;

/// The hold key of a meeting's Cloud AI work (analysis and transcription) on version
/// `content` of its transcript: a changed transcript is new work.
pub fn meeting_key(meeting_id: &str, content: u32) -> String {
    format!("meeting:{meeting_id}:{content}")
}

/// The hold key of a review of meeting `meeting_id` for collection `folder_id` against a
/// brief that hashes to `brief` ([`stable_hash`]): an edited brief is a new review.
pub fn review_key(meeting_id: &str, folder_id: &str, brief: u64) -> String {
    format!("review:{meeting_id}:{folder_id}:{brief:016x}")
}

/// The hold key of one comparison run (`run`, unique per run): every run costs a call.
pub fn rank_key(run: &str) -> String {
    format!("rank:{run}")
}

/// A hash of `bytes` that stays the same across builds and nodes (64-bit FNV-1a).
pub fn stable_hash(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |h, b| {
        (h ^ u64::from(*b)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

/// The workspace's Billing member, or none for a workspace created before Sylence used it.
pub fn member() -> Option<bill::Client> {
    bill::Client::linked()
}

/// What a hold did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Held {
    /// Units are held for the key now, taken this time.
    Taken,
    /// The key was held before and still is: nothing was taken.
    Already,
    /// The key was charged before: the work is free.
    Charged,
    /// Billing is off (not set up, or no member): nothing was taken.
    Free,
}

impl From<bill::HoldResult> for Held {
    fn from(h: bill::HoldResult) -> Self {
        match (h.held, h.already) {
            (true, false) => Self::Taken,
            (true, true) => Self::Already,
            (false, true) => Self::Charged,
            (false, false) => Self::Free,
        }
    }
}

/// Holds `units` of `balance` for the work `key` names, for [`HOLD_SECS`], as the member
/// answers it; its refusal unchanged. No member: [`Held::Free`].
pub async fn try_hold(balance: &str, key: &str, units: u32) -> Result<Held, bill::Error> {
    let Some(member) = member() else {
        return Ok(Held::Free);
    };
    member
        .hold(balance, key, units, Some(HOLD_SECS))
        .await
        .map(Held::from)
}

/// Holds `units` of `balance` for the work `key` names, before a premium feature runs:
/// one line for any metered feature. Refused as [`Error::Billing`] (`NoCredits`).
/// Cloud AI uses [`try_hold`] to tell its own refusal; nothing else is metered yet.
// Unused until a premium feature locks on it; the unit tests below exercise it.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) async fn hold_units(balance: &str, key: &str, units: u32) -> app::Result<Held> {
    try_hold(balance, key, units).await.map_err(refusal)
}

/// Refuses unless the workspace has entitlement `name` (a plan): one line for any
/// feature a plan unlocks. Billing off lets it through. Refused as [`Error::Billing`]
/// (`NotEntitled`). No feature needs a plan yet.
// Unused until a premium feature locks on it; the unit tests below exercise it.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) async fn require_entitlement(name: &str) -> app::Result<()> {
    let Some(member) = member() else {
        return Ok(());
    };
    member.require(name).await.map_err(refusal)
}

/// Charges `key` for work whose answer was saved: spends what it holds, or, when nothing is
/// held any more (given back after another request's fatal failure, or expired), holds a
/// unit anew and spends it. A key charged before, or billing off, takes nothing. Best
/// effort: a refusal (no calls left by then) leaves that answer free.
pub async fn charge(key: &str) {
    let Some(member) = member() else {
        return;
    };
    if member.spend(key).await.unwrap_or(true) {
        return;
    }
    if let Ok(Held::Taken | Held::Already) = try_hold(CALLS, key, 1).await {
        let _ = member.spend(key).await;
    }
}

/// Gives back what `key` holds: the work failed before anything was saved.
pub async fn release(key: &str) {
    if let Some(member) = member() {
        let _ = member.release(key).await;
    }
}

/// A refusal of the member as Sylence's [`Error::Billing`]: its code, and a sentence that
/// starts with the code (`NoCredits: …`), which the page reads. A node's refusal of the
/// member's request to the payment service keeps its reason's word (`NotApproved`,
/// `AwaitingApproval`, `EgressOff`).
pub fn refusal(e: bill::Error) -> AppError {
    let (code, message) = match e {
        bill::Error::NoCredits {
            balance,
            available,
            needed,
        } => (
            "NoCredits",
            format!("{balance} has {available} left and this needs {needed}"),
        ),
        bill::Error::NotEntitled { entitlement } => (
            "NotEntitled",
            format!("this workspace's plan does not include {entitlement}"),
        ),
        bill::Error::NotConfigured { reason } => ("NotConfigured", reason),
        bill::Error::Stripe { status, kind, code } => (
            "Stripe",
            match code {
                Some(code) => format!("the payment service answered {status} ({kind}, {code})"),
                None => format!("the payment service answered {status} ({kind})"),
            },
        ),
        bill::Error::NoCustomer => (
            "NoCustomer",
            "nothing was bought in this workspace yet".to_owned(),
        ),
        bill::Error::UnknownPrice { price_id } => {
            ("UnknownPrice", format!("{price_id} is not on sale"))
        }
        bill::Error::NotThisInstance => (
            "NotThisInstance",
            "that checkout was started in another workspace".to_owned(),
        ),
        bill::Error::TooMany { what, max } => ("TooMany", format!("at most {max} {what}")),
        bill::Error::Invalid { reason } => ("Invalid", reason),
        bill::Error::NotAdmin => (
            "NotAdmin",
            "this workspace's billing belongs to another app".to_owned(),
        ),
        // The node's refusal of the member's request to the payment service (`Fetch`): its
        // organization has not approved the payment service's host for this release yet,
        // or turned requests outside the workspace off.
        bill::Error::Other(e) => {
            let text = format!("{} {}", e.code, e.fields);
            let code = ["NotApproved", "AwaitingApproval", "EgressOff"]
                .into_iter()
                .find(|c| text.contains(c))
                .unwrap_or("Failed");
            (code, e.to_string())
        }
    };
    Error::Billing {
        code: code.to_owned(),
        message: format!("{code}: {message}"),
    }
    .into()
}

/// The member's `NoCredits` refusal of a Cloud AI call as a Cloud AI failure the page
/// explains (`no_credits`, fatal until someone buys more).
pub fn no_calls() -> AppError {
    crate::cloud_ai(
        crate::NO_CREDITS,
        "NoCredits: this workspace has no Cloud AI calls left; buy more on the Billing page, or use the free local models",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hold_reads_as_what_it_did() {
        let h = |held, already| Held::from(bill::HoldResult { held, already });
        assert_eq!(h(true, false), Held::Taken);
        assert_eq!(h(true, true), Held::Already);
        assert_eq!(h(false, true), Held::Charged);
        assert_eq!(h(false, false), Held::Free);
    }

    #[test]
    fn every_key_is_one_printable_word_under_the_members_limit() {
        // Sylence's ids are 16 hex characters (`random_id`); twice that still fits.
        let id = "a".repeat(32);
        for key in [
            meeting_key(&id, u32::MAX),
            review_key(&id, &id, u64::MAX),
            rank_key(&id),
        ] {
            assert!(key.len() <= 128, "{key}");
            assert!(key.bytes().all(|b| b.is_ascii_graphic()), "{key}");
        }
        assert_eq!(meeting_key("ab12", 3), "meeting:ab12:3");
        assert_eq!(review_key("m1", "f1", 255), "review:m1:f1:00000000000000ff");
        assert_eq!(rank_key("r1"), "rank:r1");
    }

    #[test]
    fn the_stable_hash_is_fnv_1a() {
        assert_eq!(stable_hash(b""), 0xcbf2_9ce4_8422_2325);
        assert_eq!(stable_hash(b"a"), 0xaf63_dc4c_8601_ec8c);
        assert_ne!(stable_hash(b"brief one"), stable_hash(b"brief two"));
    }

    #[test]
    fn without_a_member_the_one_line_locks_let_everything_through() {
        assert_eq!(
            app::block_on(hold_units(CALLS, &meeting_key("m1", 0), 1)).unwrap(),
            Held::Free
        );
        app::block_on(require_entitlement("team")).unwrap();
    }

    #[test]
    fn holds_and_notes_last_as_billing_allows() {
        // Billing takes a hold of a minute to a day.
        const { assert!(HOLD_SECS >= 60 && HOLD_SECS <= 24 * 60 * 60) };
        const { assert!(HELD_FOR_MS < HOLD_SECS as u64 * 1_000) };
        const { assert!(CHARGED_FOR_MS < MEMBER_CHARGED_MS) };
    }
}
