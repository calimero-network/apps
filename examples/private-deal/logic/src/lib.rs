//! Private Deal: two agents agree a price without showing each other their limits.
//!
//! A person gives their agent a **mandate** with their passkey: one side, one item, a limit, a
//! number of deals and an end date. The agent then acts with an API key, which cannot make or
//! change a mandate. Both agents seal one offer per round. When the second arrives the app
//! compares them: if they overlap the price is drawn at random from the overlap, otherwise the
//! next round starts.
//!
//! What a participant learns of the other's offer:
//!
//! - **whether** it is in, never its value: no view, event or error carries it;
//! - after a round without a deal, that the two did not meet;
//! - after a deal, the price. It is drawn at random and not the midpoint, because a midpoint and
//!   one's own offer give the other's exactly.
//!
//! Guessing is bounded: one offer per side and round, at most [`MAX_ROUNDS`] rounds, an offer that
//! meets the other's is a deal, and the pair waits [`COOLDOWN_MS`] to start again on the item.
//! Offers are removed from the state as soon as their round is decided.

use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};

/// The most rounds one negotiation has.
pub const MAX_ROUNDS: u32 = 5;
/// The highest price or limit, in whole units of the currency.
pub const MAX_PRICE: u64 = 1_000_000_000_000;
/// How long a pair waits to negotiate an item again after rounds that ended without a deal.
pub const COOLDOWN_MS: u64 = 24 * HOUR_MS;
/// The longest item name.
pub const MAX_ITEM_LEN: usize = 64;
/// The most deals one mandate allows.
pub const MAX_DEALS: u32 = 1_000;
/// The longest a mandate lasts: a year.
pub const MAX_MANDATE_HOURS: u32 = 8_760;
/// The longest a negotiation stays open: 30 days.
pub const MAX_OPEN_MINUTES: u32 = 43_200;
/// The most negotiations one timer tick closes; the rest carry over to the next.
pub const MAX_EXPIRED_PER_TICK: u32 = 200;
/// The most rows a list answers.
const PAGE: u32 = 100;

const MINUTE_MS: u64 = 60_000;
const HOUR_MS: u64 = 60 * MINUTE_MS;

/// Which side of the deal someone is on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Buyer,
    Seller,
}

impl Side {
    fn other(self) -> Self {
        match self {
            Self::Buyer => Self::Seller,
            Self::Seller => Self::Buyer,
        }
    }
}

impl ToKeyPart for Side {
    fn to_key_part(&self) -> KeyPart {
        KeyPart::Str(
            match self {
                Self::Buyer => "buyer",
                Self::Seller => "seller",
            }
            .to_owned(),
        )
    }
}

/// How a negotiation stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    /// Waiting for offers.
    Open,
    /// A deal at `price`.
    Agreed,
    /// Every round was played and the offers never met.
    NoDeal,
    /// One side walked away.
    Withdrawn,
    /// Nobody finished it in time.
    Expired,
    /// A mandate behind an offer ran out, ended or changed before the round was decided.
    MandateEnded,
}

/// What a person lets their agent agree to. Only they see it.
#[derive(Record)]
#[table(key = ["account", "side", "item"], index(by_account = ["account"]))]
pub struct Mandate {
    pub account: String,
    pub side: Side,
    pub item: String,
    pub currency: String,
    /// The most a buyer pays, or the least a seller takes.
    pub limit: u64,
    pub deals_left: u32,
    pub expires_at: u64,
}

impl Mandate {
    fn admits(&self, currency: &str, price: u64, now: u64) -> bool {
        self.is_live(currency, now)
            && match self.side {
                Side::Buyer => price <= self.limit,
                Side::Seller => price >= self.limit,
            }
    }

    fn is_live(&self, currency: &str, now: u64) -> bool {
        self.currency == currency && self.deals_left > 0 && now < self.expires_at
    }
}

/// One negotiation. It holds no offer, only whether each is in.
#[derive(Record)]
#[table(
    key = "id",
    index(by_buyer = ["buyer", "created_at"]),
    index(by_seller = ["seller", "created_at"]),
    index(by_pair = ["buyer", "seller", "item", "created_at"]),
    index(by_expiry = ["is_open", "expires_at"]),
)]
pub struct Negotiation {
    pub id: String,
    pub item: String,
    pub currency: String,
    pub buyer: String,
    pub seller: String,
    pub is_open: bool,
    pub status: Status,
    /// The round being played, from 1.
    pub round: u32,
    pub rounds: u32,
    /// How many rounds were decided without a deal.
    pub failed_rounds: u32,
    pub price: Option<u64>,
    pub created_at: u64,
    pub expires_at: u64,
    pub closed_at: Option<u64>,
}

impl Negotiation {
    fn side_of(&self, account: &str) -> Option<Side> {
        if self.buyer == account {
            Some(Side::Buyer)
        } else if self.seller == account {
            Some(Side::Seller)
        } else {
            None
        }
    }

    fn account(&self, side: Side) -> &str {
        match side {
            Side::Buyer => &self.buyer,
            Side::Seller => &self.seller,
        }
    }
}

/// A sealed offer for the round being played. Nothing answers it to anyone.
#[derive(Record)]
#[table(key = ["negotiation", "side"])]
pub struct Offer {
    pub negotiation: String,
    pub side: Side,
    pub price: u64,
}

/// A negotiation as one of its two participants sees it.
#[derive(Record)]
#[table(key = "id")]
pub struct NegotiationView {
    pub id: String,
    pub item: String,
    pub currency: String,
    /// The caller's side.
    pub side: Side,
    /// The other participant's account.
    pub counterparty: String,
    pub status: Status,
    pub round: u32,
    pub rounds: u32,
    /// Whether the caller's offer for this round is in.
    pub i_offered: bool,
    /// Whether the other's is. Its value is never shown.
    pub they_offered: bool,
    /// The agreed price, once there is one.
    pub price: Option<u64>,
    pub created_at: u64,
    pub expires_at: u64,
}

#[app::state(version = 1)]
pub struct PrivateDeal {
    mandates: Table<Mandate>,
    negotiations: Table<Negotiation>,
    offers: Table<Offer>,
}

#[app::error]
pub enum Error {
    /// An argument is out of bounds.
    Invalid { reason: String },
    /// The caller has no live mandate for this side, item and currency.
    NoMandate,
    /// The offer is past the limit the caller's owner set.
    OutsideMandate,
    /// The other account does not reach this app, or is the caller.
    BadCounterparty,
    /// The caller is not in a negotiation with this id.
    NotFound,
    /// The pair already negotiates this item.
    AlreadyOpen { id: String },
    /// The pair's last try on this item failed; they may try again at `until`.
    CoolingDown { until: u64 },
    /// The negotiation is over.
    Closed,
    /// The offer names a round that is not being played.
    WrongRound { round: u32 },
    /// The caller's offer for this round is already in.
    AlreadyOffered,
}

/// Sent to the two participants only. None carries an offer.
#[app::event]
pub enum Event {
    Opened {
        id: String,
    },
    /// One side's offer for `round` is in.
    Offered {
        id: String,
        round: u32,
    },
    /// The offers did not meet and `round` starts.
    NextRound {
        id: String,
        round: u32,
    },
    /// It is over; `price` when it ended in a deal.
    Closed {
        id: String,
        status: Status,
        price: Option<u64>,
    },
}

#[app::logic]
impl PrivateDeal {
    #[app::init]
    pub fn init() -> app::Result<Self> {
        Ok(Self::load())
    }

    /// Lets your agent agree deals for you on one side of one item: a buyer pays at most
    /// `limit`, a seller takes at least `limit`. It replaces the mandate you had there. Needs
    /// your passkey, so an API key cannot make or widen one.
    #[app::confirm]
    pub fn set_mandate(
        &mut self,
        side: Side,
        item: String,
        currency: String,
        limit: u64,
        deals: u32,
        valid_hours: u32,
    ) -> app::Result<()> {
        let account = caller()?;
        check_item(&item)?;
        check_currency(&currency)?;
        check_price(limit)?;
        check_range("deals", deals, MAX_DEALS)?;
        check_range("validHours", valid_hours, MAX_MANDATE_HOURS)?;
        self.mandates.upsert(Mandate {
            account,
            side,
            item,
            currency,
            limit,
            deals_left: deals,
            expires_at: env::time_now() + u64::from(valid_hours) * HOUR_MS,
        })?;
        Ok(())
    }

    /// Ends one of your mandates at once. It needs no passkey, so stopping is never harder than
    /// starting; an offer already in no longer leads to a deal.
    pub fn end_mandate(&mut self, side: Side, item: String) -> app::Result<bool> {
        let account = caller()?;
        Ok(self
            .mandates
            .remove(&(account.as_str(), side, item.as_str()))?)
    }

    /// Your mandates.
    #[app::view]
    pub fn my_mandates(&self) -> app::Result<Vec<Mandate>> {
        let account = caller()?;
        let page = self.mandates.find(
            "byAccount",
            &[KeyPart::Str(account)],
            FindOpts::default().limit(PAGE),
        )?;
        Ok(page.items)
    }

    /// Starts a negotiation with `counterparty` and answers its id. You need a live mandate for
    /// your side; the other side needs its own to make an offer.
    pub fn open(
        &mut self,
        side: Side,
        item: String,
        currency: String,
        counterparty: String,
        rounds: u32,
        open_minutes: u32,
    ) -> app::Result<String> {
        let me = caller()?;
        check_range("rounds", rounds, MAX_ROUNDS)?;
        check_range("openMinutes", open_minutes, MAX_OPEN_MINUTES)?;
        if counterparty == me || env::org_role(&counterparty).is_none() {
            app::bail!(Error::BadCounterparty);
        }
        let now = env::time_now();
        // A mandate's item and currency were checked when it was set.
        if !self
            .mandate(&me, side, &item)?
            .is_some_and(|m| m.is_live(&currency, now))
        {
            app::bail!(Error::NoMandate);
        }
        let (buyer, seller) = match side {
            Side::Buyer => (me, counterparty),
            Side::Seller => (counterparty, me),
        };
        self.check_pair(&buyer, &seller, &item, now)?;

        let id = format!("n{}", env::unique_id());
        let negotiation = Negotiation {
            id: id.clone(),
            item,
            currency,
            buyer,
            seller,
            is_open: true,
            status: Status::Open,
            round: 1,
            rounds,
            failed_rounds: 0,
            price: None,
            created_at: now,
            expires_at: now + u64::from(open_minutes) * MINUTE_MS,
            closed_at: None,
        };
        tell(&negotiation, Event::Opened { id: id.clone() })?;
        self.negotiations.insert(negotiation)?;
        Ok(id)
    }

    /// Seals your offer for `round`; the second offer decides the round. An offer is final and
    /// binding: if it meets the other's, that is a deal.
    pub fn offer(&mut self, id: String, round: u32, price: u64) -> app::Result<NegotiationView> {
        let me = caller()?;
        let (mut negotiation, side) = self.mine(&id, &me)?;
        let now = env::time_now();
        if !negotiation.is_open || now >= negotiation.expires_at {
            app::bail!(Error::Closed);
        }
        if round != negotiation.round {
            app::bail!(Error::WrongRound {
                round: negotiation.round
            });
        }
        if self.offers.contains(&(id.as_str(), side))? {
            app::bail!(Error::AlreadyOffered);
        }
        check_price(price)?;
        let Some(mandate) = self
            .mandate(&me, side, &negotiation.item)?
            .filter(|m| m.is_live(&negotiation.currency, now))
        else {
            app::bail!(Error::NoMandate);
        };
        if !mandate.admits(&negotiation.currency, price, now) {
            app::bail!(Error::OutsideMandate);
        }

        tell(
            &negotiation,
            Event::Offered {
                id: id.clone(),
                round,
            },
        )?;
        match self.offers.get(&(id.as_str(), side.other()))? {
            Some(theirs) => self.decide(&mut negotiation, side, price, theirs.price, now)?,
            None => self.offers.insert(Offer {
                negotiation: id,
                side,
                price,
            })?,
        }
        self.view_of(negotiation, side)
    }

    /// Walks away from an open negotiation.
    pub fn withdraw(&mut self, id: String) -> app::Result<()> {
        let me = caller()?;
        let (mut negotiation, _) = self.mine(&id, &me)?;
        if !negotiation.is_open {
            app::bail!(Error::Closed);
        }
        self.close(&mut negotiation, Status::Withdrawn, None, env::time_now())
    }

    /// One of your negotiations.
    #[app::view]
    pub fn negotiation(&self, id: String) -> app::Result<NegotiationView> {
        let me = caller()?;
        let (negotiation, side) = self.mine(&id, &me)?;
        self.view_of(negotiation, side)
    }

    /// Your negotiations, newest first: the last 100 on each side.
    #[app::view]
    pub fn my_negotiations(&self) -> app::Result<Vec<NegotiationView>> {
        let me = caller()?;
        let mut out = Vec::new();
        for (index, side) in [("byBuyer", Side::Buyer), ("bySeller", Side::Seller)] {
            let page = self.negotiations.find(
                index,
                &[KeyPart::Str(me.clone())],
                FindOpts::default().reverse().limit(PAGE),
            )?;
            for negotiation in page.items {
                out.push(self.view_of(negotiation, side)?);
            }
        }
        out.sort_by_key(|n| std::cmp::Reverse(n.created_at));
        Ok(out)
    }

    /// Closes negotiations whose time is up and removes the offers waiting in them.
    #[app::every("1m")]
    pub fn expire(&mut self) -> app::Result<()> {
        let now = env::time_now();
        let due = self.negotiations.find(
            "byExpiry",
            &[KeyPart::Bool(true)],
            FindOpts::default()
                .to(vec![KeyPart::Int(i128::from(now) + 1)])
                .limit(MAX_EXPIRED_PER_TICK),
        )?;
        for mut negotiation in due.items {
            self.close(&mut negotiation, Status::Expired, None, now)?;
        }
        Ok(())
    }

    fn mandate(&self, account: &str, side: Side, item: &str) -> app::Result<Option<Mandate>> {
        Ok(self.mandates.get(&(account, side, item))?)
    }

    /// The negotiation and the caller's side in it; `NotFound` for anyone else, so an id says
    /// nothing to them.
    fn mine(&self, id: &str, me: &str) -> app::Result<(Negotiation, Side)> {
        if let Some(negotiation) = self.negotiations.get(id)? {
            if let Some(side) = negotiation.side_of(me) {
                return Ok((negotiation, side));
            }
        }
        Err(Error::NotFound.into())
    }

    /// Refuses a second open negotiation, and a new one soon after rounds that failed: without
    /// the wait, reopening would give a prober more rounds.
    fn check_pair(&self, buyer: &str, seller: &str, item: &str, now: u64) -> app::Result<()> {
        let last = self.negotiations.find(
            "byPair",
            &[
                KeyPart::Str(buyer.to_owned()),
                KeyPart::Str(seller.to_owned()),
                KeyPart::Str(item.to_owned()),
            ],
            FindOpts::default().reverse().limit(1),
        )?;
        let Some(last) = last.items.into_iter().next() else {
            return Ok(());
        };
        if last.is_open {
            app::bail!(Error::AlreadyOpen { id: last.id });
        }
        let until = last.closed_at.unwrap_or(last.created_at) + COOLDOWN_MS;
        if last.status != Status::Agreed && last.failed_rounds > 0 && now < until {
            app::bail!(Error::CoolingDown { until });
        }
        Ok(())
    }

    /// Decides the round now that both offers are known. `mine` passed its mandate just now;
    /// `theirs` was checked when it came in and its mandate may have changed since.
    fn decide(
        &mut self,
        negotiation: &mut Negotiation,
        side: Side,
        mine: u64,
        theirs: u64,
        now: u64,
    ) -> app::Result<()> {
        let other = side.other();
        let still_meant = self
            .mandate(negotiation.account(other), other, &negotiation.item)?
            .is_some_and(|m| m.admits(&negotiation.currency, theirs, now));
        if !still_meant {
            return self.close(negotiation, Status::MandateEnded, None, now);
        }

        let (bid, ask) = match side {
            Side::Buyer => (mine, theirs),
            Side::Seller => (theirs, mine),
        };
        if bid >= ask {
            for side in [Side::Buyer, Side::Seller] {
                let account = negotiation.account(side).to_owned();
                self.mandates
                    .update(&(account.as_str(), side, negotiation.item.as_str()), |m| {
                        m.deals_left = m.deals_left.saturating_sub(1)
                    })?;
            }
            return self.close(negotiation, Status::Agreed, Some(draw(ask, bid)), now);
        }

        negotiation.failed_rounds += 1;
        if negotiation.round >= negotiation.rounds {
            return self.close(negotiation, Status::NoDeal, None, now);
        }
        negotiation.round += 1;
        self.forget_offers(&negotiation.id)?;
        let (round, failed_rounds) = (negotiation.round, negotiation.failed_rounds);
        self.negotiations.update(&negotiation.id, |n| {
            n.round = round;
            n.failed_rounds = failed_rounds;
        })?;
        tell(
            negotiation,
            Event::NextRound {
                id: negotiation.id.clone(),
                round,
            },
        )
    }

    fn close(
        &mut self,
        negotiation: &mut Negotiation,
        status: Status,
        price: Option<u64>,
        now: u64,
    ) -> app::Result<()> {
        negotiation.is_open = false;
        negotiation.status = status;
        negotiation.price = price;
        negotiation.closed_at = Some(now);
        self.forget_offers(&negotiation.id)?;
        let failed_rounds = negotiation.failed_rounds;
        self.negotiations.update(&negotiation.id, |n| {
            n.is_open = false;
            n.status = status;
            n.price = price;
            n.closed_at = Some(now);
            n.failed_rounds = failed_rounds;
        })?;
        tell(
            negotiation,
            Event::Closed {
                id: negotiation.id.clone(),
                status,
                price,
            },
        )
    }

    fn forget_offers(&mut self, id: &str) -> app::Result<()> {
        for side in [Side::Buyer, Side::Seller] {
            self.offers.remove(&(id, side))?;
        }
        Ok(())
    }

    fn view_of(&self, n: Negotiation, side: Side) -> app::Result<NegotiationView> {
        Ok(NegotiationView {
            i_offered: self.offers.contains(&(n.id.as_str(), side))?,
            they_offered: self.offers.contains(&(n.id.as_str(), side.other()))?,
            counterparty: n.account(side.other()).to_owned(),
            id: n.id,
            item: n.item,
            currency: n.currency,
            side,
            status: n.status,
            round: n.round,
            rounds: n.rounds,
            price: n.price,
            created_at: n.created_at,
            expires_at: n.expires_at,
        })
    }
}

/// The account behind the call: a person, or the owner of the API key an agent uses.
fn caller() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) | Caller::ApiKey { account, .. } => Ok(account),
        _ => Err(AppError::login_required()),
    }
}

fn tell(negotiation: &Negotiation, event: Event) -> app::Result<()> {
    env::emit(
        event,
        Audience::Accounts(vec![negotiation.buyer.clone(), negotiation.seller.clone()]),
    )
}

/// A price from `low` to `high`, both included, each equally likely (to within 1 in 10^7 at the
/// widest range).
fn draw(low: u64, high: u64) -> u64 {
    let random = env::random_bytes(8)
        .iter()
        .fold(0_u64, |n, byte| (n << 8) | u64::from(*byte));
    let choices = u128::from(high - low) + 1;
    // Below `choices`, so it fits a u64.
    low + ((u128::from(random) * choices) >> 64) as u64
}

/// An item is a short code, not text: what one agent writes here the other agent reads, so it has
/// no room for instructions.
fn check_item(item: &str) -> app::Result<()> {
    let allowed = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-';
    if item.is_empty() || item.len() > MAX_ITEM_LEN || !item.bytes().all(allowed) {
        return Err(invalid("item is 1 to 64 of a-z, 0-9 and -"));
    }
    Ok(())
}

fn check_currency(currency: &str) -> app::Result<()> {
    if currency.len() != 3 || !currency.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err(invalid("currency is a three-letter code such as EUR"));
    }
    Ok(())
}

fn check_price(price: u64) -> app::Result<()> {
    if !(1..=MAX_PRICE).contains(&price) {
        return Err(invalid("a price is a whole number from 1 to 10^12"));
    }
    Ok(())
}

fn check_range(name: &str, value: u32, max: u32) -> app::Result<()> {
    if !(1..=max).contains(&value) {
        return Err(invalid(&format!("{name} is 1 to {max}")));
    }
    Ok(())
}

fn invalid(reason: &str) -> AppError {
    Error::Invalid {
        reason: reason.to_owned(),
    }
    .into()
}
