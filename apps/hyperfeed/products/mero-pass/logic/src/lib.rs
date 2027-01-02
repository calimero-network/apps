//! Hyperfeed Pass: one vault's state, on core's component SDK (`calimero-sdk`).
//!
//! An app instance IS a vault. It holds what every member of the vault reads:
//! the vault's name, its secrets, who may change them, the device keys the vault
//! key is wrapped to, and an append-only activity trail.
//!
//! # What the node never sees
//!
//! Every secret NAME, FIELD and TAG list arrives here already encrypted by the
//! browser under the vault key (AES-256-GCM, `packages/mero-pass/src/crypto.ts`).
//! The contract stores ciphertext envelopes and never decrypts them; it cannot:
//! the vault key only exists wrapped to device public keys, whose private halves
//! live in each browser. Only a secret's KIND (login, totp, …) and its
//! bookkeeping (who, when) are cleartext, so the UI can draw an icon before the
//! vault is unlocked.
//!
//! # One log, plain data
//!
//! The app runs on its cluster's leader, which applies every write in one
//! replicated log. v1's CRDT plumbing has nothing left to decide, so the state is
//! plain tables and maps:
//!
//! | v1 (`calimero-storage`) | here |
//! |---|---|
//! | `Frozen<String>` name + `settings` rename register | `vaultName: Cell<String>` (set by `renameVault`) |
//! | `AccessControl` (admin tier + `editor`/`viewer` roles) | `members: Table<Member>`, a maintained `perRole` count |
//! | `PermissionedStorage<UnorderedMap<String, Secret>>`, a `Secret` of `LwwRegister`s | `secrets: Table<Secret>` + `secretFields: UnorderedMap<(id, field), String>` (a record cannot hold a map) |
//! | `PermissionedStorage<SortedMap<"id/rev", Revision>>` | `history: UnorderedMap<(id, seq), Revision>`, `seq` from `revisionSeq: Counter` |
//! | `admin` flags `default_role`, `current_key` | `defaultRole`, `currentKey: Cell<String>` |
//! | `admin` flag `revoked:<fp>` | `revoked`, a field of the `Device` row it is about |
//! | `admin` flag `removed:<account>` | `removed: Set<String>` |
//! | `AuthoredMap<String, DeviceKey>` (owner stamp per entry) | `devices: Table<Device>` keyed `(fingerprint, account)`, the account a field |
//! | `AuthoredMap<String, KeyWrap>` | `keyWraps: Table<KeyWrap>` keyed `(recipient, account, keyId, wrappedBy)`; `byKey` index |
//! | `AuthoredVector<AuditLogEntry>` | `audit: Vector<AuditEntry>`, `account` a field |
//!
//! # Who may do what
//!
//! The organization decides who reaches the app (its owner, admins, members and
//! guests). Inside the vault there are three roles, Admin, Editor and Viewer,
//! plus `pending`: an account that registered a device and was never let in.
//! The account that creates the vault is its first Admin.
//!
//! v1 enforced the write rules in storage (capability masks re-checked by every
//! peer at merge, owner stamps on authored entries). Every write here goes
//! through a method, so they are checks in the method, against `env::caller()`,
//! before anything is written:
//!
//! | rule | methods | refused with |
//! |---|---|---|
//! | Editor or Admin | `addSecret`, `updateSecret`, `trashSecret`, `restoreSecret`, `renameVault` | `Forbidden` |
//! | Admin | `setRole`, `removeMember`, `setDefaultRole`, `rotateKey`, `purgeSecret`, `forgetDevice`, `updateSecret` with `rekey` | `Forbidden` |
//! | the device's own account, or an Admin | `revokeDevice` | `Forbidden` |
//! | the device's own account | `retireDevice`, `keyWrapsFor` (nobody else's are answered) | `NotFound`, — |
//! | a role holder | `addKeyWraps` | `Forbidden` |
//! | an Admin's wrap only, to an agent's key, or of an earlier key to someone else's device | `addKeyWraps` (skipped) | — |
//! | the person signed in, not an API key of theirs | `registerDevice` for a browser or recovery key, `addKeyWraps`, `revokeDevice`, `retireDevice`, `forgetDevice`, `rotateKey` | `Forbidden` |
//!
//! # Who decides that a device is let in
//!
//! Clients do, not this contract: it cannot tell a wrap of the vault key from
//! noise. Each wrap carries an **approval**, a MAC over the device's account,
//! kind and fingerprint under a key derived from the vault key it wraps
//! (`approvalFor` in `packages/mero-pass/src/crypto.ts`), so only someone who
//! holds the vault key can write one that checks out. `keyApprovals` hands them
//! to every client, and each checks them before it wraps a key. What the
//! contract adds is `hadKey`: once an account's browser has been given a key, no
//! later browser of that account counts as its first.
//!
//! A device's account, a wrap's author and an audit line's account are the
//! caller's account, written by the method: nobody can write one in someone
//! else's name, which is what v1's owner stamps guaranteed.
//!
//! Everything a client sees differently from v1 is listed in
//! `apps/hyperfeed/products/mero-pass/README.md`, "What changed in the port".

use std::collections::{BTreeMap, BTreeSet};

use base64::prelude::{Engine as _, BASE64_STANDARD};
use calimero_feed_link as feed_link;
use calimero_sdk::env::Caller;
use calimero_sdk::prelude::*;
use calimero_sdk::StorageError;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// The most rows one storage read returns.
const PAGE: u32 = 1000;

/// Upper bound on one ciphertext envelope. A 64 KiB note, base64'd and wrapped,
/// fits comfortably; anything larger belongs in a blob.
const MAX_ENVELOPE_LEN: usize = 128 * 1024;

/// Upper bound on the number of fields one secret may carry.
const MAX_FIELDS: usize = 64;

/// The longest wrap of a vault key. The real ones are about 250 bytes of JSON.
const MAX_WRAP_LEN: usize = 1024;

/// The longest device label.
const MAX_LABEL_LEN: usize = 128;

/// An uncompressed P-256 point: `0x04`, x and y.
const PUBLIC_KEY_LEN: usize = 65;

/// How many devices, revoked ones included, one account may have registered.
const MAX_DEVICES: usize = 32;

/// How many wraps one account that is not an Admin may store for one device. An
/// Admin has no such limit: each rotation adds one to every device.
const MAX_WRAPS: usize = 200;

/// The longest field name, account, key id or label, in bytes: they are parts of
/// storage keys, which the node caps at 1 KiB.
const MAX_NAME_LEN: usize = 256;

/// What a registered device key is. A recovery key is shown and handled
/// differently by clients (never prompted for approval, listed separately). An
/// agent key belongs to software acting for its account (mero-bot): clients
/// never let it in by themselves, and only an admin's wrap admits it.
const DEVICE_KINDS: [&str; 3] = ["browser", "recovery", "agent"];
const DEVICE_AGENT: &str = "agent";
const DEVICE_BROWSER: &str = "browser";

/// The secret kinds the UI knows how to render. `api_key` and `oauth2` are the
/// credentials an agent's plugins connect to outside services with.
const SECRET_KINDS: [&str; 8] = [
    "login",
    "secure_note",
    "totp",
    "ssh_key",
    "payment_card",
    "identity",
    "api_key",
    "oauth2",
];

const ROLE_ADMIN: &str = "admin";
const ROLE_EDITOR: &str = "editor";
const ROLE_VIEWER: &str = "viewer";
const ROLE_PENDING: &str = "pending";
const ROLE_REMOVED: &str = "removed";

// ── stored records ───────────────────────────────────────────────────────────

/// A vault role held by one account: `admin`, `editor` or `viewer`. An account
/// with no row is `pending`.
#[derive(Record)]
#[table(key = "account", index(by_role = ["role", "account"]), count(per_role = ["role"]))]
pub struct Member {
    pub account: String,
    pub role: String,
}

/// One secret's cleartext bookkeeping and its encrypted name and tags. Its
/// fields are rows of `secretFields`, keyed `(id, field)`.
#[derive(Record)]
#[table(key = "id")]
pub struct Secret {
    /// `secret_` and 32 hex characters, chosen by the client.
    pub id: String,
    /// Cleartext kind, one of [`SECRET_KINDS`], so the UI can pick an icon.
    pub kind: String,
    /// Encrypted display name.
    pub name: String,
    /// Encrypted tag list (one envelope over a JSON array).
    pub tags: String,
    pub created_at: u64,
    pub created_by: String,
    pub updated_at: u64,
    pub updated_by: String,
    /// In the trash: recoverable until an admin purges it.
    pub trashed: bool,
    pub trashed_at: u64,
}

/// A superseded field value. Written once, never edited.
#[derive(Record)]
#[table(key = ["secret_id", "seq"], index(by_secret = ["secret_id", "seq"]))]
pub struct RevisionRow {
    pub secret_id: String,
    pub seq: u64,
    /// The field that changed; `name` and `tags` use those reserved names.
    pub field: String,
    /// The value it held before, still encrypted (under whichever vault key it
    /// was written with: the envelope names its key).
    pub previous: String,
    pub replaced_at: u64,
    pub replaced_by: String,
}

/// A device public key the vault key may be wrapped to, registered by
/// `account`: the caller of `registerDevice`, never a value the registrant
/// chose. Two accounts registering one fingerprint hold two rows, and what
/// happens to one never touches the other.
#[derive(Record)]
#[table(
    key = ["fingerprint", "account"],
    index(by_fingerprint = ["fingerprint", "account"]),
    index(by_account = ["account", "fingerprint"]),
)]
pub struct Device {
    /// Hex SHA-256 of the raw public key.
    pub fingerprint: String,
    pub account: String,
    /// Base64 of the raw (uncompressed) P-256 ECDH public key.
    pub public_key: String,
    pub label: String,
    /// `browser`, `recovery` or `agent`.
    pub kind: String,
    pub added_at: u64,
    /// Given no key any more, and not registered again by its account. The row
    /// stays so the same key cannot come back as a new device.
    pub revoked: bool,
}

/// A vault key, wrapped to one registered device by one account. `wrappedBy`
/// is the caller of `addKeyWraps`: one wrap per device, key and author.
#[derive(Record)]
#[table(
    key = ["recipient", "account", "key_id", "wrapped_by"],
    index(by_recipient = ["recipient", "account", "key_id"]),
    index(by_key = ["key_id"]),
)]
pub struct KeyWrap {
    pub key_id: String,
    /// The recipient device's fingerprint.
    pub recipient: String,
    /// The recipient device's account.
    pub account: String,
    /// Hex HMAC-SHA256 over the recipient, under a key derived from the vault
    /// key. Opaque here; clients check it.
    pub approval: String,
    /// ECIES envelope: ephemeral public key, IV and ciphertext, base64 JSON.
    pub envelope: String,
    pub wrapped_by: String,
    pub wrapped_at: u64,
}

/// One line of the activity trail, written by the method that acted.
#[derive(Record)]
#[table(key = "seq")]
pub struct AuditEntry {
    pub seq: u64,
    pub action: String,
    /// The object acted on: a secret id, an account, a device fingerprint.
    /// Never a secret's name: names are ciphertext, and a trail that echoed
    /// them in the clear would undo the encryption.
    pub target: String,
    pub account: String,
    pub timestamp: u64,
}

// ── results ──────────────────────────────────────────────────────────────────

/// A secret as callers see it, fields included. A plain struct: a `Record`
/// cannot hold a map. Times are decimal strings on the wire.
#[derive(Serialize, AbiType)]
pub struct SecretView {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub tags: String,
    /// Field name → encrypted value; cleared fields are absent.
    pub fields: BTreeMap<String, String>,
    #[serde(rename = "createdAt", with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
    #[serde(rename = "createdBy")]
    pub created_by: String,
    #[serde(rename = "updatedAt", with = "calimero_sdk::json::u64_str")]
    pub updated_at: u64,
    #[serde(rename = "updatedBy")]
    pub updated_by: String,
    pub trashed: bool,
    #[serde(rename = "trashedAt", with = "calimero_sdk::json::u64_str")]
    pub trashed_at: u64,
}

#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct RevisionView {
    pub field: String,
    pub previous: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub replaced_at: u64,
    pub replaced_by: String,
}

#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub fingerprint: String,
    pub public_key: String,
    pub label: String,
    pub kind: String,
    /// The account that registered it.
    pub account: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub added_at: u64,
    pub revoked: bool,
}

#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct KeyWrapView {
    pub key_id: String,
    pub recipient: String,
    pub envelope: String,
    /// The account that stored the wrap.
    pub wrapped_by: String,
}

/// One approval under the current key: the device it is for, and the MAC that
/// clients check with that key.
#[derive(Serialize, AbiType)]
pub struct ApprovalView {
    pub recipient: String,
    pub account: String,
    pub approval: String,
}

/// One wrap handed to `addKeyWraps`.
#[derive(serde::Deserialize, AbiType)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KeyWrapInput {
    pub key_id: String,
    /// The device's fingerprint.
    pub recipient: String,
    /// The device's account.
    pub account: String,
    pub envelope: String,
    pub approval: String,
}

#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MemberView {
    pub account: String,
    /// `admin`, `editor` or `viewer`; `pending` for an account that has
    /// registered a device but was never given a role; `removed` for one an
    /// admin removed, which clients must not auto-admit.
    pub role: String,
    /// Its unrevoked devices.
    pub devices: u32,
    /// A browser of it has been given a vault key, now or earlier: its next
    /// browser is not its first, and waits for approval.
    pub had_key: bool,
}

#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    pub name: String,
    pub current_key: String,
    pub default_role: String,
    pub my_account: String,
    pub my_role: String,
    /// A device that had the key was revoked, or a member who had it removed,
    /// and the key has not changed since. An Admin's client changes it the next
    /// time it opens the vault.
    pub rotation_due: bool,
}

#[derive(Serialize, AbiType)]
pub struct AuditView {
    pub action: String,
    pub target: String,
    pub account: String,
    /// Always empty: a component app has no node device to report (v1's
    /// author node). Kept so the shape is v1's.
    pub device: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub timestamp: u64,
    /// Always false: no method blanks a line. Kept so the shape is v1's.
    pub redacted: bool,
}

/// Where the caller's alerts go, as `myFeed` returns it to them alone: enough to
/// connect their other vaults to the same feed.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MyFeed {
    pub feed: String,
    pub code: String,
    /// When it lapses unless they keep using this app: ms since the epoch.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub until: u64,
}

// ── state ────────────────────────────────────────────────────────────────────

/// One vault.
#[app::state(version = 1)]
pub struct MeroPass {
    /// The vault's name; empty until the creator's first `renameVault`.
    vault_name: Cell<String>,
    /// `editor` or `viewer`; unset means `editor`.
    default_role: Cell<String>,
    /// The key id new writes use; unset until the first `rotateKey`.
    current_key: Cell<String>,
    members: Table<Member>,
    /// Accounts an admin removed. Clients never auto-admit them again; only an
    /// explicit `setRole` does.
    removed: Set<String>,
    /// Accounts one of whose browsers has been given a vault key.
    had_key: Set<String>,
    /// See `VaultInfo::rotationDue`.
    rotation_due: Cell<bool>,
    secrets: Table<Secret>,
    /// `(secret id, field name)` → encrypted value.
    secret_fields: UnorderedMap<(String, String), String>,
    /// Superseded values, `(secret id, seq)`, so one secret's history is one
    /// prefix read, newest last.
    history: Table<RevisionRow>,
    revision_seq: Counter,
    devices: Table<Device>,
    key_wraps: Table<KeyWrap>,
    /// Append-only.
    audit: Table<AuditEntry>,
    audit_seq: Counter,
    /// Account → the Hyperfeed feed what needs it here is also sent to.
    feeds: UnorderedMap<String, feed_link::Link>,
}

// ── helpers ──────────────────────────────────────────────────────────────────

/// The calling account; `LoginRequired` for anyone else.
fn account() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) | Caller::ApiKey { account, .. } => Ok(account),
        Caller::Public | Caller::System | Caller::App(_) | Caller::Visitor { .. } => {
            Err(AppError::login_required())
        }
    }
}

/// The calling account itself: never an API key's, which cannot say where its
/// person's alerts go.
fn person() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) => Ok(account),
        _ => Err(AppError::login_required()),
    }
}

/// The calling account, when the person is signed in: what an API key may not
/// do in their name. Letting devices in and out is theirs alone.
fn signed_in() -> app::Result<String> {
    match env::caller() {
        Caller::ApiKey { .. } => Err(forbidden(
            "an API key cannot do that: sign in as the account itself",
        )),
        _ => account(),
    }
}

/// Lowercase hex SHA-256.
fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn is_hex64(v: &str) -> bool {
    v.len() == 64 && v.chars().all(|c| c.is_ascii_hexdigit())
}

/// Every row `read` pages through, page by page.
fn all<T>(mut read: impl FnMut(FindOpts) -> Result<Page<T>, StorageError>) -> app::Result<Vec<T>> {
    let mut out = Vec::new();
    let mut opts = FindOpts::default().limit(PAGE);
    loop {
        let page = read(opts)?;
        out.extend(page.items);
        match page.next {
            Some(next) => opts = FindOpts::default().limit(PAGE).cursor(next),
            None => return Ok(out),
        }
    }
}

/// A role as a sentence says it: "an Admin", "a Viewer".
fn with_article(role: &str) -> &'static str {
    match role {
        ROLE_ADMIN => "an Admin",
        ROLE_EDITOR => "an Editor",
        _ => "a Viewer",
    }
}

fn s(v: &str) -> KeyPart {
    KeyPart::Str(v.to_owned())
}

fn forbidden(message: &str) -> AppError {
    Error::Forbidden {
        message: message.to_owned(),
    }
    .into()
}

fn invalid(message: impl Into<String>) -> AppError {
    Error::Invalid {
        message: message.into(),
    }
    .into()
}

fn conflict(message: &str) -> AppError {
    Error::Conflict {
        message: message.to_owned(),
    }
    .into()
}

fn not_found(message: &str) -> AppError {
    Error::NotFound {
        message: message.to_owned(),
    }
    .into()
}

fn check_envelope(value: &str) -> app::Result<()> {
    if value.len() > MAX_ENVELOPE_LEN {
        return Err(invalid(format!("value too large: {} bytes", value.len())));
    }
    Ok(())
}

fn check_name(what: &str, value: &str) -> app::Result<()> {
    if value.is_empty() || value.len() > MAX_NAME_LEN {
        return Err(invalid(format!("{what} must be 1 to {MAX_NAME_LEN} bytes")));
    }
    Ok(())
}

#[app::logic]
#[allow(clippy::len_without_is_empty)]
impl MeroPass {
    /// The empty vault, with the account that creates the app instance as its
    /// first Admin. It takes no arguments: the creator names the vault with
    /// `renameVault` (v1 took the name as `init`'s argument).
    #[app::init]
    pub fn init() -> app::Result<Self> {
        let mut state = Self::load();
        let creator = account().unwrap_or_else(|_| env::app_owner());
        state.members.insert(Member {
            account: creator,
            role: ROLE_ADMIN.to_owned(),
        })?;
        Ok(state)
    }

    // ── identity and roles (helpers) ─────────────────────────────────────────

    fn role_of(&self, who: &str) -> app::Result<String> {
        Ok(self
            .members
            .get(who)?
            .map(|m| m.role)
            .unwrap_or_else(|| ROLE_PENDING.to_owned()))
    }

    fn is_admin(&self, who: &str) -> app::Result<bool> {
        Ok(self.role_of(who)? == ROLE_ADMIN)
    }

    /// The caller, when they hold Editor or Admin.
    fn require_editor(&self) -> app::Result<String> {
        let me = account()?;
        match self.role_of(&me)?.as_str() {
            ROLE_ADMIN | ROLE_EDITOR => Ok(me),
            _ => Err(forbidden(
                "view-only: an Editor or Admin role is required to change secrets",
            )),
        }
    }

    /// The caller, when they hold Admin.
    fn require_admin(&self) -> app::Result<String> {
        let me = account()?;
        if self.is_admin(&me)? {
            Ok(me)
        } else {
            Err(forbidden("only a vault Admin can do that"))
        }
    }

    fn admins(&self) -> app::Result<u64> {
        Ok(self.members.count("perRole", &[s(ROLE_ADMIN)])?)
    }

    fn audit(&mut self, action: &str, target: &str, who: &str) -> app::Result<()> {
        let seq = self.audit_seq.increment()?;
        self.audit.insert(AuditEntry {
            seq,
            action: action.to_owned(),
            target: target.to_owned(),
            account: who.to_owned(),
            timestamp: env::time_now(),
        })?;
        Ok(())
    }

    /// Every wrap stored for one registered device.
    fn wraps_to(&self, fingerprint: &str, account: &str) -> app::Result<Vec<KeyWrap>> {
        all(|o| {
            self.key_wraps
                .find("byRecipient", &[s(fingerprint), s(account)], o)
        })
    }

    /// Whether a device was given the key `key_id`.
    fn holds(&self, fingerprint: &str, account: &str, key_id: &str) -> app::Result<bool> {
        let found = self.key_wraps.find(
            "byRecipient",
            &[s(fingerprint), s(account), s(key_id)],
            FindOpts::default().limit(1),
        )?;
        Ok(!found.items.is_empty())
    }

    /// Whether a browser or recovery key besides this one still has the key
    /// `key_id`. An agent is not a way back into a vault, so it does not count.
    fn held_elsewhere(&self, besides: &Device, key_id: &str) -> app::Result<bool> {
        for w in all(|o| self.key_wraps.find("byKey", &[s(key_id)], o))? {
            if w.recipient == besides.fingerprint && w.account == besides.account {
                continue;
            }
            let live = self
                .devices
                .get(&(w.recipient, w.account))?
                .is_some_and(|d| !d.revoked && d.kind != DEVICE_AGENT);
            if live {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Mark a device revoked. Its wraps stay stored but are not answered any
    /// more. True when it had been given a key.
    fn mark_revoked(&mut self, mut d: Device) -> app::Result<bool> {
        let had_key = !self.wraps_to(&d.fingerprint, &d.account)?.is_empty();
        d.revoked = true;
        self.devices.upsert(d)?;
        Ok(had_key)
    }

    /// Delete a device's row and its wraps, so the same key may register anew.
    fn forget(&mut self, fingerprint: &str, account: &str) -> app::Result<()> {
        for w in self.wraps_to(fingerprint, account)? {
            let _ = self
                .key_wraps
                .remove(&(w.recipient, w.account, w.key_id, w.wrapped_by))?;
        }
        let _ = self
            .devices
            .remove(&(fingerprint.to_owned(), account.to_owned()))?;
        Ok(())
    }

    fn fields_of(&self, id: &str) -> app::Result<BTreeMap<String, String>> {
        Ok(all(|o| self.secret_fields.prefix(&[s(id)], o))?
            .into_iter()
            .map(|((_, field), value)| (field, value))
            .collect())
    }

    fn view_of(&self, secret: Secret) -> app::Result<SecretView> {
        Ok(SecretView {
            fields: self.fields_of(&secret.id)?,
            id: secret.id,
            kind: secret.kind,
            name: secret.name,
            tags: secret.tags,
            created_at: secret.created_at,
            created_by: secret.created_by,
            updated_at: secret.updated_at,
            updated_by: secret.updated_by,
            trashed: secret.trashed,
            trashed_at: secret.trashed_at,
        })
    }

    // ── the vault ────────────────────────────────────────────────────────────

    /// The vault's name, key, default role, and the caller's account and role.
    /// `defaultRole` is `editor` until an admin sets it; `currentKey` is empty
    /// until the first `rotateKey`.
    #[app::view]
    pub fn vault_info(&self) -> app::Result<VaultInfo> {
        let me = account()?;
        let default_role = match self.default_role.get()? {
            Some(role) if !role.is_empty() => role,
            _ => ROLE_EDITOR.to_owned(),
        };
        Ok(VaultInfo {
            name: self.vault_name()?,
            current_key: self.current_key.get()?.unwrap_or_default(),
            default_role,
            my_role: self.role_of(&me)?,
            my_account: me,
            rotation_due: self.rotation_due.get()?.unwrap_or_default(),
        })
    }

    /// The vault's name; empty until the first `renameVault`.
    #[app::view]
    pub fn vault_name(&self) -> app::Result<String> {
        Ok(self.vault_name.get()?.unwrap_or_default())
    }

    /// Rename the vault. Editors and admins (`Forbidden` for anyone else).
    /// Emits `VaultRenamed`.
    pub fn rename_vault(&mut self, name: String) -> app::Result<()> {
        let me = self.require_editor()?;
        check_envelope(&name)?;
        self.vault_name.set(&name)?;
        self.audit("vault_renamed", "vault", &me)?;
        env::emit(Event::VaultRenamed, Audience::All)?;
        Ok(())
    }

    // ── roles ────────────────────────────────────────────────────────────────

    /// Everyone this vault knows about, by account: each role holder, plus
    /// every account that registered an unrevoked device without being given a
    /// role (`pending`, or `removed` after an admin removed it).
    #[app::view]
    pub fn list_members(&self) -> app::Result<Vec<MemberView>> {
        let mut rows: BTreeMap<String, (String, u32)> = BTreeMap::new();
        for m in all(|o| self.members.scan(o))? {
            let _ = rows.insert(m.account, (m.role, 0));
        }
        for d in all(|o| self.devices.scan(o))? {
            if d.revoked {
                continue;
            }
            let row = match rows.get_mut(&d.account) {
                Some(row) => row,
                None => {
                    let fallback = if self.removed.contains(&d.account)? {
                        ROLE_REMOVED
                    } else {
                        ROLE_PENDING
                    };
                    rows.entry(d.account.clone())
                        .or_insert_with(|| (fallback.to_owned(), 0))
                }
            };
            row.1 += 1;
        }
        rows.into_iter()
            .map(|(account, (role, devices))| {
                Ok(MemberView {
                    had_key: self.had_key.contains(&account)?,
                    account,
                    role,
                    devices,
                })
            })
            .collect()
    }

    /// Give `account` a role: `admin`, `editor` or `viewer`. Admin only
    /// (`Forbidden`). `NotFound` for an account the organization does not hold;
    /// `Invalid` for another role; `Conflict` for the last Admin stepping down.
    /// An explicit role re-admits a removed account: the devices it had are
    /// forgotten, so its browsers can register again and ask to be let in. Emits
    /// `MembersChanged`.
    pub fn set_role(&mut self, account: String, role: String) -> app::Result<()> {
        let me = self.require_admin()?;
        check_name("account", &account)?;
        if ![ROLE_ADMIN, ROLE_EDITOR, ROLE_VIEWER].contains(&role.as_str()) {
            return Err(invalid(format!(
                "unknown role '{role}': expected admin, editor or viewer"
            )));
        }
        if env::org().is_some() && env::org_role(&account).is_none() {
            return Err(not_found("not a member of this team"));
        }
        if role != ROLE_ADMIN && self.is_admin(&account)? && self.admins()? <= 1 {
            return Err(conflict(
                "a vault needs at least one Admin — promote someone else first",
            ));
        }
        self.members.upsert(Member {
            account: account.clone(),
            role: role.clone(),
        })?;
        if self.removed.remove(&account)? {
            for d in all(|o| self.devices.find("byAccount", &[s(&account)], o))? {
                self.forget(&d.fingerprint, &d.account)?;
            }
        }
        self.audit(&format!("role_set:{role}"), &account, &me)?;
        self.alert_role(
            &account,
            &me,
            &format!("You are now {}", with_article(&role)),
        )?;
        env::emit(Event::MembersChanged, Audience::All)?;
        Ok(())
    }

    /// Remove an account from the vault: drop its role and revoke every device
    /// it registered, and nobody else's. Admin only (`Forbidden`); `Invalid` for
    /// the caller themselves. When one of those devices had the key,
    /// `rotationDue` is set until an Admin rotates it (the client does, via
    /// `rotateKey`), so nothing written afterwards is readable with the key the
    /// removed account already holds. Emits `MembersChanged`.
    pub fn remove_member(&mut self, account: String) -> app::Result<()> {
        let me = self.require_admin()?;
        check_name("account", &account)?;
        if account == me {
            return Err(invalid(
                "you cannot remove yourself — leave the team instead",
            ));
        }
        let _ = self.members.remove(&account)?;
        let _ = self.removed.insert(&account)?;
        let theirs = all(|o| self.devices.find("byAccount", &[s(&account)], o))?;
        for d in theirs {
            if self.mark_revoked(d)? {
                self.rotation_due.set(&true)?;
            }
        }
        self.audit("member_removed", &account, &me)?;
        self.alert_role(&account, &me, "You were removed from this vault")?;
        if let Some(link) = self.feeds.remove(&account)? {
            env::xcall(&link.feed, feed_link::LEAVE, &serde_json::json!({}))?;
        }
        env::emit(Event::MembersChanged, Audience::All)?;
        Ok(())
    }

    /// The role newcomers are admitted with: `editor` or `viewer` (`Invalid`
    /// otherwise). Admin only (`Forbidden`).
    pub fn set_default_role(&mut self, role: String) -> app::Result<()> {
        let me = self.require_admin()?;
        if role != ROLE_EDITOR && role != ROLE_VIEWER {
            return Err(invalid("default role must be editor or viewer"));
        }
        self.default_role.set(&role)?;
        self.audit(&format!("default_role:{role}"), "vault", &me)?;
        Ok(())
    }

    // ── devices and keys ─────────────────────────────────────────────────────

    /// Register this browser's public key under the caller's account, so the
    /// vault key can be wrapped to it. Anyone the organization lets reach the
    /// vault may, including `pending` accounts, but not one an admin removed
    /// (`Forbidden`). `publicKey` must be the base64 of an uncompressed P-256
    /// point (65 bytes from `0x04`), `fingerprint` the hex SHA-256 of those
    /// bytes, `label` at most 128 bytes and `kind` `browser`, `recovery` or
    /// `agent`; else `Invalid`. An API key registers an `agent` only
    /// (`Forbidden`). `Conflict` past 32 devices for one account.
    ///
    /// A repeat of the caller's own registration is a no-op, and `Forbidden` for
    /// a device that was revoked. Emits `KeysChanged`.
    pub fn register_device(
        &mut self,
        fingerprint: String,
        public_key: String,
        label: String,
        kind: String,
    ) -> app::Result<()> {
        if !DEVICE_KINDS.contains(&kind.as_str()) {
            return Err(invalid("device kind must be browser, recovery or agent"));
        }
        let me = if kind == DEVICE_AGENT {
            account()?
        } else {
            signed_in()?
        };
        if self.removed.contains(&me)? {
            return Err(forbidden("you were removed from this vault"));
        }
        if !is_hex64(&fingerprint) {
            return Err(invalid("fingerprint must be 64 hex characters"));
        }
        let raw = BASE64_STANDARD.decode(&public_key).unwrap_or_default();
        if raw.len() != PUBLIC_KEY_LEN || raw[0] != 4 {
            return Err(invalid(
                "publicKey must be the base64 of an uncompressed P-256 point",
            ));
        }
        if sha256_hex(&raw) != fingerprint {
            return Err(invalid("fingerprint is not the SHA-256 of publicKey"));
        }
        if label.len() > MAX_LABEL_LEN {
            return Err(invalid(format!(
                "label must be at most {MAX_LABEL_LEN} bytes"
            )));
        }
        let mine = all(|o| self.devices.find("byAccount", &[s(&me)], o))?;
        if let Some(d) = mine.iter().find(|d| d.fingerprint == fingerprint) {
            return if d.revoked {
                Err(forbidden(
                    "this device was revoked in this vault: an Admin can let it ask again",
                ))
            } else {
                Ok(())
            };
        }
        if mine.len() >= MAX_DEVICES {
            return Err(conflict(
                "this account has too many devices here: an Admin can clear the revoked ones",
            ));
        }
        self.devices.insert(Device {
            fingerprint: fingerprint.clone(),
            account: me.clone(),
            public_key,
            label,
            kind: kind.clone(),
            added_at: env::time_now(),
            revoked: false,
        })?;
        self.audit("device_registered", &fingerprint, &me)?;
        self.alert_device(&fingerprint, &me, &kind)?;
        env::emit(Event::KeysChanged, Audience::All)?;
        Ok(())
    }

    /// Every registered device, by fingerprint, with the account that
    /// registered it. Clients decide whom to wrap the vault key to by this
    /// account, so it is the registrant's own, never a value they wrote.
    #[app::view]
    pub fn list_devices(&self) -> app::Result<Vec<DeviceView>> {
        Ok(all(|o| self.devices.scan(o))?
            .into_iter()
            .map(|d| DeviceView {
                revoked: d.revoked,
                fingerprint: d.fingerprint,
                public_key: d.public_key,
                label: d.label,
                kind: d.kind,
                account: d.account,
                added_at: d.added_at,
            })
            .collect())
    }

    /// Revoke the device `account` registered as `fingerprint`: no key is given
    /// to it any more, the ones it had are not answered, and it cannot register
    /// again until an Admin forgets it. Your own you may always revoke; anyone
    /// else's needs an Admin (`Forbidden`). `NotFound` for a device that is not
    /// registered. `Conflict` for the only device that has the vault's key:
    /// nobody could open the vault afterwards.
    ///
    /// When it had a key, `rotationDue` is set until an Admin calls `rotateKey`.
    /// Your own request that was never given a key is withdrawn instead: its row
    /// is deleted. Emits `KeysChanged`.
    pub fn revoke_device(&mut self, fingerprint: String, account: String) -> app::Result<()> {
        let me = signed_in()?;
        if account != me && !self.is_admin(&me)? {
            return Err(forbidden(
                "only the device's owner or a vault Admin can revoke it",
            ));
        }
        let d = self.live_device(&fingerprint, &account)?;
        if account == me && self.wraps_to(&fingerprint, &account)?.is_empty() {
            self.forget(&fingerprint, &account)?;
        } else if self.mark_revoked(d)? {
            self.rotation_due.set(&true)?;
        }
        self.audit("device_revoked", &fingerprint, &me)?;
        env::emit(Event::KeysChanged, Audience::All)?;
        Ok(())
    }

    /// Withdraw your own device after its keys moved to another one of yours
    /// (a browser whose key was sealed anew, say). As `revokeDevice`, but the
    /// vault key stays: nobody lost anything. One that was never given a key is
    /// deleted, so the other may still be the account's first. `NotFound` for a device that is not
    /// yours, `Conflict` for the only one that has the key. Emits `KeysChanged`.
    pub fn retire_device(&mut self, fingerprint: String) -> app::Result<()> {
        let me = signed_in()?;
        let d = self.live_device(&fingerprint, &me)?;
        if self.wraps_to(&fingerprint, &me)?.is_empty() {
            self.forget(&fingerprint, &me)?;
        } else {
            let _ = self.mark_revoked(d)?;
        }
        self.audit("device_retired", &fingerprint, &me)?;
        env::emit(Event::KeysChanged, Audience::All)?;
        Ok(())
    }

    /// Delete a revoked device's row and its wraps, so the same browser may
    /// register again and ask to be let in. Admin only (`Forbidden`); `NotFound`
    /// for a device that is not registered, `Invalid` for one that is not
    /// revoked. Emits `KeysChanged`.
    pub fn forget_device(&mut self, fingerprint: String, account: String) -> app::Result<()> {
        let _ = signed_in()?;
        let me = self.require_admin()?;
        match self.devices.get(&(fingerprint.clone(), account.clone()))? {
            None => return Err(not_found("no such device")),
            Some(d) if !d.revoked => return Err(invalid("revoke the device first")),
            Some(_) => self.forget(&fingerprint, &account)?,
        }
        self.audit("device_forgotten", &fingerprint, &me)?;
        env::emit(Event::KeysChanged, Audience::All)?;
        Ok(())
    }

    /// A registered, unrevoked device that may be taken out of the vault.
    fn live_device(&self, fingerprint: &str, account: &str) -> app::Result<Device> {
        let key = (fingerprint.to_owned(), account.to_owned());
        let Some(d) = self.devices.get(&key)?.filter(|d| !d.revoked) else {
            return Err(not_found("no such device"));
        };
        let current = self.current_key.get()?.unwrap_or_default();
        if self.holds(fingerprint, account, &current)? && !self.held_elsewhere(&d, &current)? {
            return Err(conflict(
                "this is the only device that has the vault's key: give it to another one first",
            ));
        }
        Ok(d)
    }

    /// Store wraps of a vault key and answer how many were stored. Any account
    /// with a role may (`Forbidden` for anyone else, and for an API key); that is
    /// how a newcomer or a new device gets in without the creator being online.
    /// `Conflict` for a non-Admin while `rotationDue`: the key is about to
    /// change, and an Admin has to do that first. `Invalid` for an envelope over
    /// 1 KiB or an `approval` that is not 64 hex characters.
    ///
    /// Skipped, not refused: a wrap to a device that is unknown, revoked or of an
    /// account without a role; a `keyId` with `:` in it or longer than 256 bytes;
    /// a repeat (one wrap per author, key and device); and, from a non-Admin, one
    /// to an agent's key, one of a key other than the current one to somebody
    /// else's device, and one past 200 to a device. Emits `KeysChanged` when
    /// anything was stored.
    pub fn add_key_wraps(&mut self, wraps: Vec<KeyWrapInput>) -> app::Result<u32> {
        let me = signed_in()?;
        let role = self.role_of(&me)?;
        if role == ROLE_PENDING {
            return Err(forbidden("only a member with a role can hand on a key"));
        }
        let is_admin = role == ROLE_ADMIN;
        if !is_admin && self.rotation_due.get()?.unwrap_or_default() {
            return Err(conflict(
                "the vault's key is about to change: an Admin has to open the vault first",
            ));
        }
        let current = self.current_key.get()?.unwrap_or_default();
        // How many wraps the caller has stored for each device it names, read once.
        let mut stored: BTreeMap<(String, String), usize> = BTreeMap::new();
        let mut added = 0;
        for w in wraps {
            if w.envelope.len() > MAX_WRAP_LEN {
                return Err(invalid(format!(
                    "a wrap must be at most {MAX_WRAP_LEN} bytes"
                )));
            }
            if !is_hex64(&w.approval) {
                return Err(invalid("approval must be 64 hex characters"));
            }
            if w.key_id.contains(':') || w.key_id.is_empty() || w.key_id.len() > MAX_NAME_LEN {
                continue;
            }
            let Some(device) = self
                .devices
                .get(&(w.recipient.clone(), w.account.clone()))?
                .filter(|d| !d.revoked)
            else {
                continue;
            };
            if self.role_of(&w.account)? == ROLE_PENDING
                || self.key_wraps.contains(&(
                    w.recipient.clone(),
                    w.account.clone(),
                    w.key_id.clone(),
                    me.clone(),
                ))?
            {
                continue;
            }
            if !is_admin {
                if device.kind == DEVICE_AGENT || (w.key_id != current && w.account != me) {
                    continue;
                }
                let to = (w.recipient.clone(), w.account.clone());
                let mine = match stored.get(&to) {
                    Some(n) => *n,
                    None => self
                        .wraps_to(&w.recipient, &w.account)?
                        .iter()
                        .filter(|x| x.wrapped_by == me)
                        .count(),
                };
                if mine >= MAX_WRAPS {
                    continue;
                }
                let _ = stored.insert(to, mine + 1);
            }
            if device.kind == DEVICE_BROWSER {
                let _ = self.had_key.insert(&w.account)?;
            }
            self.key_wraps.insert(KeyWrap {
                key_id: w.key_id,
                recipient: w.recipient,
                account: w.account,
                approval: w.approval,
                envelope: w.envelope,
                wrapped_by: me.clone(),
                wrapped_at: env::time_now(),
            })?;
            added += 1;
        }
        if added > 0 {
            env::emit(Event::KeysChanged, Audience::All)?;
        }
        Ok(added)
    }

    /// Every wrap addressed to the caller's own device `recipient`, with the
    /// account that stored it; `[]` for a device that is not theirs, or revoked.
    #[app::view]
    pub fn key_wraps_for(&self, recipient: String) -> app::Result<Vec<KeyWrapView>> {
        let me = account()?;
        let live = self
            .devices
            .get(&(recipient.clone(), me.clone()))?
            .is_some_and(|d| !d.revoked);
        if !live {
            return Ok(Vec::new());
        }
        Ok(self
            .wraps_to(&recipient, &me)?
            .into_iter()
            .map(|w| KeyWrapView {
                key_id: w.key_id,
                recipient: w.recipient,
                envelope: w.envelope,
                wrapped_by: w.wrapped_by,
            })
            .collect())
    }

    /// The approvals stored with the wraps of the current key, by device. The
    /// contract does not judge them: a client treats a device as approved only
    /// when one of its approvals checks out under the current key.
    #[app::view]
    pub fn key_approvals(&self) -> app::Result<Vec<ApprovalView>> {
        let current = self.current_key.get()?.unwrap_or_default();
        if current.is_empty() {
            return Ok(Vec::new());
        }
        Ok(all(|o| self.key_wraps.find("byKey", &[s(&current)], o))?
            .into_iter()
            .map(|w| ApprovalView {
                recipient: w.recipient,
                account: w.account,
                approval: w.approval,
            })
            .collect())
    }

    /// Make `keyId` the key new writes use, and clear `rotationDue`. The first
    /// call bootstraps the vault (audited `key_created`); every later one is a
    /// rotation (`key_rotated`). Admin only (`Forbidden`). The caller must have
    /// stored a wrap of the new key first (`Invalid` otherwise), or members would
    /// be told to write with a key they cannot open. `from` is the key it
    /// replaces, `""` for the first one: `Conflict` when that is not the current
    /// key any more, or when a device that was given the new key has been revoked
    /// since. Start over then. Emits `KeysChanged`.
    pub fn rotate_key(&mut self, key_id: String, from: String) -> app::Result<()> {
        let _ = signed_in()?;
        let me = self.require_admin()?;
        let current = self.current_key.get()?.unwrap_or_default();
        if from != current {
            return Err(conflict("somebody else changed the vault's key just now"));
        }
        let wrapped = all(|o| self.key_wraps.find("byKey", &[s(&key_id)], o))?;
        if wrapped.is_empty() {
            return Err(invalid(
                "wrap the new key to at least one device before switching to it",
            ));
        }
        for w in wrapped {
            let live = self
                .devices
                .get(&(w.recipient, w.account))?
                .is_some_and(|d| !d.revoked);
            if !live {
                return Err(conflict(
                    "a device that was given the new key has been revoked since: rotate again",
                ));
            }
        }
        self.current_key.set(&key_id)?;
        self.rotation_due.set(&false)?;
        self.audit(
            if current.is_empty() {
                "key_created"
            } else {
                "key_rotated"
            },
            &key_id,
            &me,
        )?;
        env::emit(Event::KeysChanged, Audience::All)?;
        Ok(())
    }

    // ── the person's Hyperfeed feed ──────────────────────────────────────────

    /// Sends what needs the caller in this vault (a device waiting for approval,
    /// a change to their access) to their Hyperfeed feed too, from now on. Never
    /// anything about a secret. `feed` and `code` come from the feed; `name` is
    /// this vault's, as the feed lists it; `team` is the organization's team that
    /// gives the caller the vault, checked before every alert, and `null` where
    /// everyone in the organization has it.
    pub fn connect_feed(
        &mut self,
        feed: String,
        code: String,
        name: String,
        team: Option<String>,
    ) -> app::Result<()> {
        let me = person()?;
        if self.removed.contains(&me)? {
            return Err(forbidden("you were removed from this vault"));
        }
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
        if let Some(link) = self.feeds.remove(&person()?)? {
            env::xcall(&link.feed, feed_link::LEAVE, &feed_link::turned_off())?;
        }
        Ok(())
    }

    /// The feed the caller's alerts go to; `null` when none, or when it lapsed.
    #[app::view]
    pub fn my_feed(&self) -> app::Result<Option<MyFeed>> {
        let link = self.feeds.get(&person()?)?;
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
            return Err(forbidden("only a feed says this"));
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

    /// The feed `who`'s alerts go to, while they may still reach this vault.
    fn feed_of(&self, who: &String) -> app::Result<Option<feed_link::Link>> {
        if env::org_role(who).is_none() {
            return Ok(None);
        }
        let link = self.feeds.get(who)?;
        Ok(link.filter(|l| {
            l.live(env::time_now()) && l.team.as_ref().is_none_or(|t| env::in_team(who, t))
        }))
    }

    /// Asks whoever can answer a device that will not be let in by itself: its
    /// own account (from a browser it already uses) and the admins. A person's
    /// first browser needs nobody; a pending person's needs an admin to open the
    /// vault. Which is which is the client's
    /// rule (`classifyDevices`, `packages/mero-pass/src/vaultSession.ts`).
    fn alert_device(&self, fingerprint: &str, owner: &String, kind: &str) -> app::Result<()> {
        if self.current_key.get()?.unwrap_or_default().is_empty() || self.removed.contains(owner)? {
            return Ok(());
        }
        let pending = self.role_of(owner)? == ROLE_PENDING;
        let (what, detail, asks_owner) = match kind {
            DEVICE_AGENT => (
                "An agent asks for this vault",
                "It could read every secret here. Open the vault, compare its code, then approve it or not.",
                false,
            ),
            DEVICE_BROWSER if pending => (
                "Someone is waiting to get in",
                "Open the vault to let them in.",
                false,
            ),
            DEVICE_BROWSER if self.had_key.contains(owner)? => (
                "A new browser asks for this vault",
                "Open the vault on a device you already use, compare the code, then approve it or not.",
                true,
            ),
            _ => return Ok(()),
        };
        let mut to: BTreeSet<String> = all(|o| self.members.find("byRole", &[s(ROLE_ADMIN)], o))?
            .into_iter()
            .map(|m| m.account)
            .filter(|a| a != owner)
            .collect();
        if asks_owner {
            let _ = to.insert(owner.clone());
        }
        for who in to.iter().take(feed_link::MAX_ALERTS) {
            let Some(link) = self.feed_of(who)? else {
                continue;
            };
            let note = feed_link::Note {
                key: format!("device:{fingerprint}"),
                event: "KeysChanged",
                kind: feed_link::Kind::Assignment,
                title: what.to_owned(),
                body: detail.to_owned(),
                from: String::new(),
                place: link.name.clone(),
                needs_you: true,
                fields: serde_json::json!({
                    "from_id": owner, "what": what, "detail": detail, "where": link.name,
                }),
                reply: None,
            };
            env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))?;
        }
        Ok(())
    }

    /// Tells `who` that an admin (`by`) changed what they may do here.
    fn alert_role(&self, who: &String, by: &str, summary: &str) -> app::Result<()> {
        if who == by {
            return Ok(());
        }
        let Some(link) = self.feed_of(who)? else {
            return Ok(());
        };
        let note = feed_link::Note {
            key: format!("role:{}", env::time_now()),
            event: "MembersChanged",
            kind: feed_link::Kind::Change,
            title: format!("{summary}: {}", link.name),
            body: String::new(),
            from: String::new(),
            place: link.name.clone(),
            needs_you: false,
            fields: serde_json::json!({
                "from_id": by, "what": link.name, "summary": summary, "where": link.name,
            }),
            reply: None,
        };
        env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))
    }

    // ── secrets ──────────────────────────────────────────────────────────────

    /// Add a secret under an id the CLIENT chose, and answer the id. Editors and
    /// admins (`Forbidden`).
    ///
    /// Client-chosen because the id is bound into every field's ciphertext as
    /// associated data, which stops a member from pasting one secret's password
    /// envelope into another secret: the id has to exist before the encryption
    /// does. It must be `secret_` and 32 hex characters (`Invalid`), and an id
    /// already taken is `Conflict`, not an upsert. `kind` is one of the eight
    /// kinds, at most 64 fields with names up to 256 bytes, each envelope at
    /// most 128 KiB (`Invalid`). Emits `SecretChanged`.
    pub fn add_secret(
        &mut self,
        id: String,
        kind: String,
        name: String,
        tags: String,
        fields: BTreeMap<String, String>,
    ) -> app::Result<String> {
        let me = self.require_editor()?;
        if !SECRET_KINDS.contains(&kind.as_str()) {
            return Err(invalid(format!("unknown secret kind '{kind}'")));
        }
        if fields.len() > MAX_FIELDS {
            return Err(invalid("too many fields"));
        }
        check_envelope(&name)?;
        check_envelope(&tags)?;
        for (field, value) in &fields {
            check_name("field name", field)?;
            check_envelope(value)?;
        }
        let well_formed = id
            .strip_prefix("secret_")
            .is_some_and(|h| h.len() == 32 && h.chars().all(|c| c.is_ascii_hexdigit()));
        if !well_formed {
            return Err(invalid(
                "secret id must be 'secret_' followed by 32 hex characters",
            ));
        }
        if self.secrets.contains(&id)? {
            return Err(Error::Conflict {
                message: "a secret with this id already exists".to_owned(),
            }
            .into());
        }
        let now = env::time_now();
        self.secrets.insert(Secret {
            id: id.clone(),
            kind,
            name,
            tags,
            created_at: now,
            created_by: me.clone(),
            updated_at: now,
            updated_by: me.clone(),
            trashed: false,
            trashed_at: 0,
        })?;
        for (field, value) in fields {
            if !value.is_empty() {
                let _ = self.secret_fields.insert(&(id.clone(), field), &value)?;
            }
        }
        self.audit("secret_added", &id, &me)?;
        env::emit(
            Event::SecretChanged {
                secret_id: id.clone(),
            },
            Audience::All,
        )?;
        Ok(id)
    }

    /// Change some of a secret's fields. Editors and admins (`Forbidden`);
    /// `NotFound` for an unknown id. Only what is passed is touched: `name` and
    /// `tags` when not null, and each field in `fields`; an empty string clears a
    /// field. Every superseded non-empty value is kept in the history, still
    /// encrypted. `rekey` marks a re-encryption under a rotated key: the
    /// plaintext did not change, so nothing is added to the history, and only an
    /// Admin may pass it (`Forbidden`). More than
    /// 64 fields afterwards is `Invalid` and changes nothing. Emits
    /// `SecretChanged`.
    pub fn update_secret(
        &mut self,
        id: String,
        name: Option<String>,
        tags: Option<String>,
        fields: BTreeMap<String, String>,
        rekey: bool,
    ) -> app::Result<()> {
        let me = if rekey {
            self.require_admin()?
        } else {
            self.require_editor()?
        };
        for v in fields.values().chain(name.iter()).chain(tags.iter()) {
            check_envelope(v)?;
        }
        for field in fields.keys() {
            check_name("field name", field)?;
        }
        let Some(mut secret) = self.secrets.get(&id)? else {
            return Err(not_found("secret not found"));
        };
        let now = env::time_now();
        let mut superseded: Vec<(String, String)> = Vec::new();
        if let Some(name) = name {
            superseded.push(("name".to_owned(), std::mem::replace(&mut secret.name, name)));
        }
        if let Some(tags) = tags {
            superseded.push(("tags".to_owned(), std::mem::replace(&mut secret.tags, tags)));
        }
        for (field, value) in fields {
            let key = (id.clone(), field.clone());
            let previous = self.secret_fields.get(&key)?.unwrap_or_default();
            if previous == value {
                continue;
            }
            if value.is_empty() {
                let _ = self.secret_fields.remove(&key)?;
            } else {
                let _ = self.secret_fields.insert(&key, &value)?;
            }
            superseded.push((field, previous));
        }
        if self.fields_of(&id)?.len() > MAX_FIELDS {
            return Err(invalid("too many fields"));
        }
        secret.updated_at = now;
        secret.updated_by = me.clone();
        self.secrets.upsert(secret)?;
        if !rekey {
            for (field, previous) in superseded {
                if previous.is_empty() {
                    continue;
                }
                let seq = self.revision_seq.increment()?;
                self.history.insert(RevisionRow {
                    secret_id: id.clone(),
                    seq,
                    field,
                    previous,
                    replaced_at: now,
                    replaced_by: me.clone(),
                })?;
            }
        }
        self.audit(
            if rekey {
                "secret_rekeyed"
            } else {
                "secret_updated"
            },
            &id,
            &me,
        )?;
        env::emit(Event::SecretChanged { secret_id: id }, Audience::All)?;
        Ok(())
    }

    /// Superseded values of one secret, newest first; `[]` for an unknown id.
    #[app::view]
    pub fn secret_history(&self, id: String) -> app::Result<Vec<RevisionView>> {
        let rows = all(|o| self.history.find("bySecret", &[s(&id)], o.reverse()))?;
        Ok(rows
            .into_iter()
            .map(|r| RevisionView {
                field: r.field,
                previous: r.previous,
                replaced_at: r.replaced_at,
                replaced_by: r.replaced_by,
            })
            .collect())
    }

    fn set_trashed(&mut self, id: &str, trashed: bool) -> app::Result<String> {
        let me = self.require_editor()?;
        let now = env::time_now();
        let found = self.secrets.update(id, |s| {
            s.trashed = trashed;
            s.trashed_at = if trashed { now } else { 0 };
        })?;
        if !found {
            return Err(not_found("secret not found"));
        }
        Ok(me)
    }

    /// Move a secret to the trash: recoverable until an admin purges it.
    /// Editors and admins (`Forbidden`); `NotFound` for an unknown id. Emits
    /// `SecretChanged`.
    pub fn trash_secret(&mut self, id: String) -> app::Result<()> {
        let me = self.set_trashed(&id, true)?;
        self.audit("secret_trashed", &id, &me)?;
        env::emit(Event::SecretChanged { secret_id: id }, Audience::All)?;
        Ok(())
    }

    /// Take a secret out of the trash. Editors and admins (`Forbidden`);
    /// `NotFound` for an unknown id. Emits `SecretChanged`.
    pub fn restore_secret(&mut self, id: String) -> app::Result<()> {
        let me = self.set_trashed(&id, false)?;
        self.audit("secret_restored", &id, &me)?;
        env::emit(Event::SecretChanged { secret_id: id }, Audience::All)?;
        Ok(())
    }

    /// Delete a trashed secret, its fields and its history for good. Admin only
    /// (`Forbidden`); `NotFound` for an unknown id, `Invalid` for one not in the
    /// trash. Emits `SecretChanged`.
    pub fn purge_secret(&mut self, id: String) -> app::Result<()> {
        let me = account()?;
        if !self.is_admin(&me)? {
            return Err(forbidden(
                "only a vault Admin can permanently delete a secret",
            ));
        }
        let Some(secret) = self.secrets.get(&id)? else {
            return Err(not_found("secret not found"));
        };
        if !secret.trashed {
            return Err(invalid("move the secret to the trash first"));
        }
        let _ = self.secrets.remove(&id)?;
        for field in self.fields_of(&id)?.into_keys() {
            let _ = self.secret_fields.remove(&(id.clone(), field))?;
        }
        let revisions = all(|o| self.history.find("bySecret", &[s(&id)], o))?;
        for r in revisions {
            let _ = self.history.remove(&(r.secret_id, r.seq))?;
        }
        self.audit("secret_purged", &id, &me)?;
        env::emit(Event::SecretChanged { secret_id: id }, Audience::All)?;
        Ok(())
    }

    /// One secret, or `null` for an unknown id.
    #[app::view]
    pub fn get_secret(&self, id: String) -> app::Result<Option<SecretView>> {
        match self.secrets.get(&id)? {
            Some(secret) => Ok(Some(self.view_of(secret)?)),
            None => Ok(None),
        }
    }

    /// Every secret, trashed ones included (the client splits them), by id.
    /// Search and filtering happen in the browser, after decryption: the
    /// contract holds ciphertext and has nothing to match against.
    #[app::view]
    pub fn list_secrets(&self) -> app::Result<Vec<SecretView>> {
        all(|o| self.secrets.scan(o))?
            .into_iter()
            .map(|secret| self.view_of(secret))
            .collect()
    }

    // ── audit ────────────────────────────────────────────────────────────────

    /// The trail, newest first: at most the newest 1,000 lines. Each line's
    /// account is the caller of the method that wrote it.
    #[app::view]
    pub fn get_audit_logs(&self) -> app::Result<Vec<AuditView>> {
        let page = self.audit.scan(FindOpts::default().limit(PAGE).reverse())?;
        Ok(page
            .items
            .into_iter()
            .map(|e| AuditView {
                action: e.action,
                target: e.target,
                account: e.account,
                device: String::new(),
                timestamp: e.timestamp,
                redacted: false,
            })
            .collect())
    }
}

/// A typed failure: `422 APP_ERROR` with `{ code, fields }` on the wire. Each
/// `message` is v1's wording.
#[app::error]
pub enum Error {
    /// The caller's vault role does not allow this.
    Forbidden { message: String },
    /// No such secret, device, or organization member.
    NotFound { message: String },
    /// An argument broke a rule.
    Invalid { message: String },
    /// The id is taken, or the change would leave the vault without an Admin.
    Conflict { message: String },
}

/// Events carry ids only. A subscriber learns THAT something changed and
/// re-reads it through the encrypted view; nothing sensitive rides the event.
/// Sent to everyone the app reaches (guests included), as in v1.
#[app::event]
pub enum Event {
    SecretChanged { secret_id: String },
    MembersChanged,
    KeysChanged,
    VaultRenamed,
}
