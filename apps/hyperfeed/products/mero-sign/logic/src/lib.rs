//! MeroSign: document signing (a PDF, its signers, their consents and their
//! signatures) on core's component SDK (`calimero-sdk`).
//!
//! One app instance is either an account's **private** library (its saved
//! signatures and the agreements it joined, v1's "default private context") or
//! one **shared** agreement (its participants, documents, consents and
//! signatures, v1's shared context). The owner picks which, once, with
//! [`MeroSign::setup`] right after creating the instance.
//!
//! The app runs on its cluster's leader, which applies every write in one
//! replicated log, so the state is plain maps: v1's CRDT plumbing (the
//! `lww_take` tie-break, `Mergeable` rules, per-owner keys and the "lowest
//! holder" pick, write-once entries and the signature-chain fork resolution)
//! has nothing left to decide.
//!
//! A document is one file that never changes. Everyone signs that file: a
//! signature names its SHA-256 and holds the signer's marks (an image and where
//! it goes on which page) beside it. Clients draw the marks over the original
//! to show the signed document.
//!
//! | v1 (`calimero-storage`) | here |
//! |---|---|
//! | `Frozen<bool>` / `Frozen<UserId>` / `Frozen<String>` set by `init(is_private, context_name)` | `info: Cell<Info>`, set once by `setup(isPrivate, contextName)` |
//! | `UnorderedMap<String, SignatureRecord>` | `signatures: UnorderedMap<u64, SignatureRecord>` |
//! | `UnorderedMap<String, ContextMetadata>` / `<String, IdentityMapping>` | the same maps, keyed by the agreement's app id |
//! | `AccessControl` (admin tier, `signer` / `viewer` / `removed` roles) + `UserStorage` self-registrations | `participants: UnorderedMap<account, PermissionLevel>`, `admins: Set`, `removed: Set` |
//! | `ModeratedOnce<UnorderedMap<String, StoredDocument>>` | `documents`, with the search content in `documentContent` and `documentChunks` |
//! | `WriteOnce<SortedMap<"{doc}/{signer}/{nonce}", SignedVersion>>` | `documentSignatures: UnorderedMap<(doc, position), DocumentSignature>` |
//! | `UserStorage<Consents>` | `consents: UnorderedMap<(doc, account), time>` |
//!
//! # Blobs
//!
//! PDFs and signature images are files the app holds. The client sends the
//! bytes as the byte body of [`MeroSign::add_file`] (at most 16 MiB), which
//! answers the file's id (64 lowercase hex digits), and passes
//! that id to `createSignature`, `uploadDocument` or `signDocument`, which
//! keep the file for as long as a record names it. [`MeroSign::file_content`]
//! streams a file back. A file the app does not hold is refused (`NotFound`).
//! The contract never reads the bytes: a file's size and SHA-256 are the
//! node's, not the client's.
//!
//! # Who may do what
//!
//! The organization decides who reaches a shared agreement: its owner,
//! admins, members and guests. The contract's own roster decides what each may
//! do there, checked in each method against `env::caller()`:
//!
//! - **Admin** (the agreement's creator, then whoever an admin promotes):
//!   add, remove and re-level participants, choose any document's signers,
//!   delete documents. The last admin cannot step down or be removed.
//! - **Sign**: upload documents, choose who must sign the ones they uploaded,
//!   consent and sign.
//! - **Read**: read.
//! - A member of the organization (not a guest) joins as `Sign` with
//!   `registerSelfAsParticipant`, unless an admin removed them.
//! - Consent and signatures are the person's own: an API key of theirs is
//!   refused (`LoginRequired`).
//!
//! A private library answers its owner only (`Forbidden` for anyone else).
//!
//! Everything a client sees differently from v1 is in
//! `apps/hyperfeed/products/mero-sign/README.md`, "What changed in the port".

use calimero_feed_link as feed_link;
use calimero_sdk::env::{Caller, OrgRole};
use calimero_sdk::files;
use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};

/// Most rows one read returns: participants, signatures, chunks.
const PAGE: u32 = 1000;
/// The largest integer a JS number holds exactly (`Number.MAX_SAFE_INTEGER`):
/// signature ids stay below it, as in v1.
const MAX_SAFE_ID: u64 = (1 << 53) - 1;
/// Files one account may have sent with `addFile` and not used yet. Sending
/// one more past it forgets the earlier ones (abandoned uploads).
const MAX_PENDING_FILES: u32 = 16;
/// Documents one `listDocuments` page holds.
const DOCUMENT_PAGE: u32 = 50;
/// Most bytes of a document's name.
const MAX_NAME: usize = 255;
/// Most marks one signature puts on a document.
const MAX_MARKS: usize = 10;
/// Most bytes of a mark's image.
const MAX_MARK_IMAGE: u64 = 1024 * 1024;
/// Most changes to a document's signers that are kept, and so allowed.
const MAX_SIGNER_CHANGES: u64 = 1000;

// ── stored records and results ───────────────────────────────────────────────

/// What `setup` fixed: which kind of instance this is, and its name.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub is_private: bool,
    pub context_name: String,
    /// The account that set it up: the app's owner.
    pub owner: String,
    /// Unix milliseconds.
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub created_at: u64,
}

/// A saved signature image (private library).
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SignatureRecord {
    /// Below 2^53, a decimal string on the wire.
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub id: u64,
    pub name: String,
    /// The image's blob id, 64 lowercase hex digits.
    pub blob_id: String,
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub size: u64,
    /// Unix milliseconds.
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub created_at: u64,
}

/// Participant roles in shared contexts, as recorded in the private library.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
pub enum ParticipantRole {
    Owner,
    Signer,
    Viewer,
    Unknown,
}

/// A shared agreement the owner of a private library joined.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ContextMetadata {
    /// The agreement's app id.
    pub context_id: String,
    pub context_name: String,
    pub role: ParticipantRole,
    /// Unix milliseconds.
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub joined_at: u64,
    pub private_identity: String,
    pub shared_identity: String,
}

/// Which identity the owner uses in a joined agreement. Under 1.0 both are
/// the owner's account; kept so v1 clients read the same record.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct IdentityMapping {
    pub private_identity: String,
    pub shared_identity: String,
    pub context_id: String,
    /// Unix milliseconds.
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub created_at: u64,
}

/// A document chunk with its embedding, for semantic search.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DocumentChunk {
    pub text: String,
    pub embedding: Vec<f32>,
    pub start_position: u32,
    pub end_position: u32,
}

/// Permission levels for participants.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
pub enum PermissionLevel {
    Read,
    Sign,
    Admin,
}

impl PermissionLevel {
    fn rank(self) -> u8 {
        match self {
            Self::Read => 0,
            Self::Sign => 1,
            Self::Admin => 2,
        }
    }
}

/// Document status: whether everyone it waits for has signed. Asking one more
/// person to sign a `FullySigned` document makes it `PartiallySigned` again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, AbiType)]
pub enum DocumentStatus {
    Pending,
    PartiallySigned,
    FullySigned,
}

/// A document as stored. Its file is set at upload and never changes.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredDocument {
    pub name: String,
    pub uploaded_by: String,
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub uploaded_at: u64,
    /// The PDF: its file id, 64 lowercase hex digits.
    pub pdf_blob_id: String,
    /// The PDF's SHA-256, 64 lowercase hex digits: what everyone signs.
    pub hash: String,
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub size: u64,
    /// At most one page of participants (1,000), in account order.
    pub required_signers: Vec<String>,
    /// Who has signed, in order: the signers of its `documentSignatures`.
    pub signed_by: Vec<String>,
    /// How many changes `signerChanges` holds for it.
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub signer_changes: u64,
}

/// The search content of a document, kept apart from it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentContent {
    pub embeddings: Option<Vec<f32>>,
    pub extracted_text: Option<String>,
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub chunk_count: u64,
}

/// Where a signer's mark goes on the document, and its image.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    /// The image (PNG): a file sent with `addFile`, 64 lowercase hex digits.
    pub image: String,
    /// The page, from 1.
    pub page: u32,
    /// The rectangle in PDF points, from the top left of the page as it is
    /// shown (its crop box, turned by its rotation).
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

/// A signature on a document. Never changed.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSignature {
    pub signer: String,
    /// The SHA-256 of the file they signed: the document's.
    pub hash: String,
    /// When they agreed to sign it electronically, Unix milliseconds.
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub consented_at: u64,
    /// Unix milliseconds.
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub signed_at: u64,
    pub marks: Vec<Mark>,
}

/// Someone added to, or taken off, the people a document waits for.
#[derive(Clone, Debug, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct SignerChange {
    pub user_id: String,
    /// `true`: added. `false`: taken off.
    pub added: bool,
    pub changed_by: String,
    /// Unix milliseconds.
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub changed_at: u64,
}

/// A document as read, with its status. `embeddings`,
/// `extractedText` and `chunks` are always `null` (as in v1's
/// `list_documents`); search reads them in place.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DocumentInfo {
    pub id: String,
    pub name: String,
    pub hash: String,
    pub uploaded_by: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub uploaded_at: u64,
    pub status: DocumentStatus,
    pub pdf_blob_id: String,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub size: u64,
    pub required_signers: Vec<String>,
    /// Who has signed, in order.
    pub signed_by: Vec<String>,
    pub embeddings: Option<Vec<f32>>,
    pub extracted_text: Option<String>,
    pub chunks: Option<Vec<DocumentChunk>>,
}

/// One page of an agreement's documents.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct DocumentPage {
    /// In id order, which says nothing about when they were added.
    pub documents: Vec<DocumentInfo>,
    /// `after` for the next page; `null` on the last one.
    pub next: Option<String>,
}

/// A participant and their level.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ParticipantInfo {
    pub user_id: String,
    pub permission_level: PermissionLevel,
}

/// Detailed information about an agreement.
#[derive(Serialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct ContextDetails {
    pub context_id: String,
    pub context_name: String,
    pub owner: String,
    pub is_private: bool,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub participant_count: u64,
    /// At most 1,000, in account order.
    pub participants: Vec<ParticipantInfo>,
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub document_count: u64,
    /// When the agreement was set up, Unix milliseconds.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub created_at: u64,
}

/// A file the records name, and how many of them do: it goes when none does.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldFile {
    pub file: BlobRef,
    #[serde(with = "calimero_sdk::json::u64_auto")]
    pub uses: u64,
}

/// Where the caller's alerts go, as `myFeed` returns it to them alone: enough to
/// connect their other agreements to the same feed.
#[derive(Debug, Clone, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct MyFeed {
    pub feed: String,
    pub code: String,
    /// When it lapses unless they keep using this app: ms since the epoch.
    #[serde(with = "calimero_sdk::json::u64_str")]
    pub until: u64,
}

// ── state ────────────────────────────────────────────────────────────────────

/// A private library or a shared agreement (see the crate docs).
#[app::state(version = 1)]
pub struct MeroSign {
    /// Set once by `setup`; nothing else works before it.
    info: Cell<Info>,

    // Private library.
    signatures: UnorderedMap<u64, SignatureRecord>,
    joined_contexts: UnorderedMap<String, ContextMetadata>,
    identity_mappings: UnorderedMap<String, IdentityMapping>,

    // Shared agreement.
    /// Every participant's level.
    participants: UnorderedMap<String, PermissionLevel>,
    /// The participants at `Admin`, for the last-admin check.
    admins: Set<String>,
    /// Accounts an admin removed: they cannot register themselves again.
    removed: Set<String>,
    documents: UnorderedMap<String, StoredDocument>,
    document_content: UnorderedMap<String, DocumentContent>,
    /// `(documentId, position)`.
    document_chunks: UnorderedMap<(String, u64), DocumentChunk>,
    /// `(documentId, position)`: a document's signatures in the order applied.
    document_signatures: UnorderedMap<(String, u64), DocumentSignature>,
    /// `(documentId, position)`: changes to who a document waits for.
    signer_changes: UnorderedMap<(String, u64), SignerChange>,
    /// `(documentId, account)` → when they consented, Unix milliseconds.
    consents: UnorderedMap<(String, String), u64>,
    /// Account → the Hyperfeed feed the documents it must sign are also sent to.
    feeds: UnorderedMap<String, feed_link::Link>,

    // Files (both kinds).
    /// `(account, fileId)`: files sent with `addFile` and not used yet.
    pending_files: UnorderedMap<(String, String), BlobRef>,
    /// File id → the file, while a signature or a document names it.
    files: UnorderedMap<String, HeldFile>,
}

#[app::logic]
impl MeroSign {
    /// The empty instance. The node runs it once, when the app is created;
    /// the owner then calls `setup`.
    #[app::init]
    pub fn init() -> app::Result<Self> {
        Ok(Self::load())
    }

    /// Makes this instance a private library (`isPrivate`) or a shared
    /// agreement named `contextName` (v1's `init(is_private, context_name)`).
    /// The app's owner only (`Forbidden`), once (`Conflict`). A shared
    /// agreement's owner is its first admin.
    pub fn setup(&mut self, is_private: bool, context_name: String) -> app::Result<()> {
        let me = account()?;
        if me != env::app_owner() {
            return Err(forbidden("only the app's owner can set it up"));
        }
        if self.info.get()?.is_some() {
            return Err(conflict("This agreement is already set up"));
        }
        self.info.set(&Info {
            is_private,
            context_name,
            owner: me.clone(),
            created_at: env::time_now(),
        })?;
        if !is_private {
            let _ = self.participants.insert(&me, &PermissionLevel::Admin)?;
            let _ = self.admins.insert(&me)?;
        }
        Ok(())
    }

    /// Whether this is the account's default private library (set up private
    /// and named `"default"`). `false` before `setup`.
    #[app::view]
    pub fn is_default_private_context(&self) -> app::Result<bool> {
        Ok(self
            .info
            .get()?
            .is_some_and(|i| i.is_private && i.context_name == "default"))
    }

    // ── private library ──────────────────────────────────────────────────────

    /// Saves a signature image the caller sent with `addFile` as file
    /// `blobIdStr` and returns its id (below 2^53). Private library, owner
    /// only.
    /// Emits `SignatureCreated`.
    pub fn create_signature(
        &mut self,
        name: String,
        blob_id_str: String,
        data_size: u64,
    ) -> app::Result<u64> {
        let me = self.private_owner("Signatures can only be created in private context")?;
        let (blob_id, _) = self.use_file(&me, &blob_id_str)?;
        let id = loop {
            let bytes = env::random_bytes(8);
            let mut raw = [0_u8; 8];
            raw.copy_from_slice(&bytes);
            let id = u64::from_le_bytes(raw) & MAX_SAFE_ID;
            if !self.signatures.contains(&id)? {
                break id;
            }
        };
        let _ = self.signatures.insert(
            &id,
            &SignatureRecord {
                id,
                name: name.clone(),
                blob_id,
                size: data_size,
                created_at: env::time_now(),
            },
        )?;
        env::emit(
            Event::SignatureCreated {
                id,
                name,
                size: data_size,
            },
            Audience::All,
        )?;
        Ok(id)
    }

    /// Deletes a saved signature. Private library, owner only; `NotFound` for
    /// an unknown id. Emits `SignatureDeleted`.
    pub fn delete_signature(&mut self, signature_id: u64) -> app::Result<()> {
        self.private_owner("Signatures can only be deleted in private context")?;
        let Some(removed) = self.signatures.remove(&signature_id)? else {
            return Err(not_found("signature", &signature_id.to_string()));
        };
        self.release_file(&removed.blob_id)?;
        env::emit(Event::SignatureDeleted { id: signature_id }, Audience::All)?;
        Ok(())
    }

    /// The saved signatures, at most 1,000, in id order. Private library,
    /// owner only.
    #[app::view]
    pub fn list_signatures(&self) -> app::Result<Vec<SignatureRecord>> {
        self.private_owner("Signatures can only be accessed in private context")?;
        Ok(self
            .signatures
            .page(FindOpts::default().limit(PAGE))?
            .items
            .into_iter()
            .map(|(_, s)| s)
            .collect())
    }

    /// Records that the owner joined the agreement `contextIdStr` (its app id)
    /// as `sharedIdentityStr` (their account). Private library, owner only;
    /// `Conflict` if already recorded. Emits `ContextJoined`.
    pub fn join_shared_context(
        &mut self,
        context_id_str: String,
        shared_identity_str: String,
        context_name: String,
    ) -> app::Result<()> {
        let owner = self.private_owner("Context joining can only be managed in private context")?;
        let context_id = non_empty("contextIdStr", context_id_str)?;
        let shared_identity = non_empty("sharedIdentityStr", shared_identity_str)?;
        if self.joined_contexts.contains(&context_id)? {
            return Err(conflict("Already joined this context"));
        }
        let now = env::time_now();
        let _ = self.joined_contexts.insert(
            &context_id,
            &ContextMetadata {
                context_id: context_id.clone(),
                context_name: context_name.clone(),
                role: ParticipantRole::Unknown,
                joined_at: now,
                private_identity: owner.clone(),
                shared_identity: shared_identity.clone(),
            },
        )?;
        let _ = self.identity_mappings.insert(
            &context_id,
            &IdentityMapping {
                private_identity: owner,
                shared_identity,
                context_id: context_id.clone(),
                created_at: now,
            },
        )?;
        env::emit(
            Event::ContextJoined {
                context_id,
                context_name,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Forgets a joined agreement. Private library, owner only; `NotFound` if
    /// it was not recorded. Emits `ContextLeft`.
    pub fn leave_shared_context(&mut self, context_id_str: String) -> app::Result<()> {
        self.private_owner("Context leaving can only be managed in private context")?;
        if self.joined_contexts.remove(&context_id_str)?.is_none() {
            return Err(not_found("context", &context_id_str));
        }
        let _ = self.identity_mappings.remove(&context_id_str)?;
        env::emit(
            Event::ContextLeft {
                context_id: context_id_str,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// The joined agreements, at most 1,000, in app-id order. Private library,
    /// owner only.
    #[app::view]
    pub fn list_joined_contexts(&self) -> app::Result<Vec<ContextMetadata>> {
        self.private_owner("Joined contexts can only be accessed in private context")?;
        Ok(self
            .joined_contexts
            .page(FindOpts::default().limit(PAGE))?
            .items
            .into_iter()
            .map(|(_, c)| c)
            .collect())
    }

    /// The identity mapping recorded for a joined agreement. Private library,
    /// owner only; `NotFound` if none.
    #[app::view]
    pub fn get_identity_mapping(&self, context_id_str: String) -> app::Result<IdentityMapping> {
        self.private_owner("Identity mappings can only be accessed in private context")?;
        self.identity_mappings
            .get(&context_id_str)?
            .ok_or_else(|| not_found("identity mapping", &context_id_str))
    }

    /// The shared identity recorded for a joined agreement. Private library,
    /// owner only; `NotFound` if none.
    #[app::view]
    pub fn get_shared_identity(&self, context_id_str: String) -> app::Result<String> {
        Ok(self.get_identity_mapping(context_id_str)?.shared_identity)
    }

    /// The private identity behind a shared one, if recorded. Private library,
    /// owner only.
    #[app::view]
    pub fn resolve_private_identity(
        &self,
        shared_identity_str: String,
    ) -> app::Result<Option<String>> {
        self.private_owner("Cannot resolve private identity from shared context")?;
        Ok(self
            .identity_mappings
            .page(FindOpts::default().limit(PAGE))?
            .items
            .into_iter()
            .find(|(_, m)| m.shared_identity == shared_identity_str)
            .map(|(_, m)| m.private_identity))
    }

    // ── agreement: who ───────────────────────────────────────────────────────

    /// The caller's account, as this contract sees it.
    #[app::view]
    pub fn whoami(&self) -> app::Result<String> {
        account()
    }

    /// This instance's app id (v1's context id).
    #[app::view]
    pub fn get_context_id(&self) -> app::Result<String> {
        Ok(env::app_id())
    }

    /// The agreement's name, owner, participants (at most 1,000) and document
    /// count. `contextIdStr` is echoed back as `contextId`.
    #[app::view]
    pub fn get_context_details(&self, context_id_str: String) -> app::Result<ContextDetails> {
        let info = self.info()?;
        let participants = self.participant_page()?;
        Ok(ContextDetails {
            context_id: context_id_str,
            context_name: info.context_name,
            owner: info.owner,
            is_private: info.is_private,
            participant_count: self.participants.len()?,
            participants: participants
                .into_iter()
                .map(|(user_id, permission_level)| ParticipantInfo {
                    user_id,
                    permission_level,
                })
                .collect(),
            document_count: self.documents.len()?,
            created_at: info.created_at,
        })
    }

    /// Every participant's account, at most 1,000, in account order.
    #[app::view]
    pub fn list_participants(&self) -> app::Result<Vec<String>> {
        Ok(self
            .participant_page()?
            .into_iter()
            .map(|(a, _)| a)
            .collect())
    }

    /// A participant's level; `NotFound` for someone who is not one.
    #[app::view]
    pub fn get_user_permission(&self, user_id_str: String) -> app::Result<PermissionLevel> {
        self.participants
            .get(&user_id_str)?
            .ok_or_else(|| not_found("participant", &user_id_str))
    }

    /// Joins the agreement as `Sign` (v1: after redeeming an open invitation).
    /// Members of the organization only (a guest gets `Forbidden`), not after
    /// an admin removed you (`Forbidden`), and once (`Conflict`). Emits
    /// `ParticipantJoined`.
    pub fn register_self_as_participant(&mut self) -> app::Result<()> {
        self.shared("Cannot register as participant in private context")?;
        let me = account()?;
        if self.removed.contains(&me)? {
            return Err(forbidden("An admin removed you from this agreement"));
        }
        if self.participants.contains(&me)? {
            return Err(conflict("Already registered as participant"));
        }
        let member =
            me == env::app_owner() || env::org_role(&me).is_some_and(|r| r >= OrgRole::Member);
        if !member {
            return Err(forbidden(
                "Only members of the organization can join an agreement",
            ));
        }
        let _ = self.participants.insert(&me, &PermissionLevel::Sign)?;
        env::emit(Event::ParticipantJoined { user_id: me }, Audience::All)?;
        Ok(())
    }

    /// Adds an account of the organization (guests included) at `permission`.
    /// Admins only (`Forbidden`); `Conflict` for a participant (use
    /// `setParticipantPermission`), `Invalid` for an account outside the
    /// organization. Clears an earlier removal. Emits `ParticipantJoined`.
    pub fn add_participant(
        &mut self,
        user_id_str: String,
        permission: PermissionLevel,
    ) -> app::Result<()> {
        self.require_admin()?;
        let user = non_empty("userIdStr", user_id_str)?;
        if self.participants.contains(&user)? {
            return Err(conflict("User is already a participant"));
        }
        if user != env::app_owner() && env::org_role(&user).is_none() {
            return Err(invalid(format!(
                "{user} is not in this agreement's organization"
            )));
        }
        self.set_level(&user, permission)?;
        env::emit(Event::ParticipantJoined { user_id: user }, Audience::All)?;
        Ok(())
    }

    /// Removes a participant, and keeps them from registering again. Admins
    /// only (`Forbidden`); `NotFound` for someone who is not one; `Conflict`
    /// for the last admin. Emits `ParticipantLeft`.
    pub fn remove_participant(&mut self, user_id_str: String) -> app::Result<()> {
        self.require_admin()?;
        let Some(level) = self.participants.get(&user_id_str)? else {
            return Err(not_found("participant", &user_id_str));
        };
        if level == PermissionLevel::Admin && self.admins.len()? <= 1 {
            return Err(conflict(
                "An agreement needs at least one admin: promote someone else first",
            ));
        }
        let _ = self.participants.remove(&user_id_str)?;
        let _ = self.admins.remove(&user_id_str)?;
        let _ = self.removed.insert(&user_id_str)?;
        env::emit(
            Event::ParticipantLeft {
                user_id: user_id_str,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Changes an existing participant's level, up or down. Admins only
    /// (`Forbidden`); `NotFound` for someone who is not one; `Conflict` for the
    /// last admin stepping down. Setting the level they hold is a no-op.
    /// Emits `ParticipantPermissionChanged`.
    pub fn set_participant_permission(
        &mut self,
        user_id_str: String,
        permission: PermissionLevel,
    ) -> app::Result<()> {
        self.require_admin()?;
        let Some(current) = self.participants.get(&user_id_str)? else {
            return Err(not_found("participant", &user_id_str));
        };
        if current == permission {
            return Ok(());
        }
        if current == PermissionLevel::Admin && self.admins.len()? <= 1 {
            return Err(conflict(
                "An agreement needs at least one admin: promote someone else first",
            ));
        }
        self.set_level(&user_id_str, permission)?;
        env::emit(
            Event::ParticipantPermissionChanged {
                user_id: user_id_str,
                permission,
            },
            Audience::All,
        )?;
        Ok(())
    }

    // ── agreement: documents ─────────────────────────────────────────────────

    /// Adds a document the caller sent with `addFile` as file `pdfBlobIdStr` and returns
    /// its id. `Sign` or above (`Forbidden`). `signers` are who must sign it:
    /// participants at `Sign` or above (`Invalid` otherwise), at least one and
    /// at most 1,000; `null` is every one of them now. Emits
    /// `DocumentUploaded`.
    pub fn upload_document(
        &mut self,
        name: String,
        pdf_blob_id_str: String,
        signers: Option<Vec<String>>,
        embeddings: Option<Vec<f32>>,
        extracted_text: Option<String>,
        chunks: Option<Vec<DocumentChunk>>,
    ) -> app::Result<String> {
        let me = self.require_level(PermissionLevel::Sign)?;
        let name = non_empty("name", name)?;
        if name.len() > MAX_NAME {
            return Err(invalid(format!(
                "A document's name is at most {MAX_NAME} bytes"
            )));
        }
        let chunks = chunks.unwrap_or_default();
        if chunks.len() > PAGE as usize {
            return Err(invalid(format!("A document has at most {PAGE} chunks")));
        }
        let required_signers = self.chosen_signers(signers)?;
        let (pdf_blob_id, file) = self.use_file(&me, &pdf_blob_id_str)?;
        let id = format!("doc_{}", hex(&env::random_bytes(16)));
        let doc = StoredDocument {
            name: name.clone(),
            uploaded_by: me.clone(),
            uploaded_at: env::time_now(),
            pdf_blob_id,
            hash: hex(&file.sha256),
            size: file.size,
            required_signers,
            signed_by: Vec::new(),
            signer_changes: 0,
        };
        let _ = self.documents.insert(&id, &doc)?;
        for (i, chunk) in chunks.iter().enumerate() {
            let _ = self
                .document_chunks
                .insert(&(id.clone(), i as u64), chunk)?;
        }
        if embeddings.is_some() || extracted_text.is_some() || !chunks.is_empty() {
            let _ = self.document_content.insert(
                &id,
                &DocumentContent {
                    embeddings,
                    extracted_text,
                    chunk_count: chunks.len() as u64,
                },
            )?;
        }
        env::emit(
            Event::DocumentUploaded {
                id: id.clone(),
                name,
                uploaded_by: me.clone(),
            },
            Audience::All,
        )?;
        self.alert_signers(&me, &id, &doc, &doc.required_signers, News::ToSign)?;
        Ok(id)
    }

    /// Asks one more participant at `Sign` or above (`Invalid` otherwise) to
    /// sign a document, also one that everyone else has signed. Whoever
    /// uploaded it, or an admin (`Forbidden`); `Conflict` for someone it waits
    /// for already. Kept in `listSignerChanges`. Emits `SignersChanged`.
    pub fn add_signer(&mut self, document_id: String, user_id_str: String) -> app::Result<()> {
        let (me, mut doc) = self.signers_editor(&document_id)?;
        if doc.required_signers.contains(&user_id_str) {
            return Err(conflict("This document waits for them already"));
        }
        if doc.required_signers.len() >= PAGE as usize {
            return Err(invalid(format!("A document has at most {PAGE} signers")));
        }
        self.may_be_signer(&user_id_str)?;
        doc.required_signers.push(user_id_str.clone());
        doc.required_signers.sort();
        self.signers_changed(&me, &document_id, &mut doc, &user_id_str, true)?;
        if !doc.signed_by.contains(&user_id_str) {
            self.alert_signers(&me, &document_id, &doc, &[user_id_str], News::ToSign)?;
        }
        Ok(())
    }

    /// Stops a document waiting for someone who has not signed it. Whoever
    /// uploaded it, or an admin (`Forbidden`); `NotFound` for someone it does
    /// not wait for; `Conflict` for someone who signed, and for the last one.
    /// Kept in `listSignerChanges`. Emits `SignersChanged`.
    pub fn remove_signer(&mut self, document_id: String, user_id_str: String) -> app::Result<()> {
        let (me, mut doc) = self.signers_editor(&document_id)?;
        if !doc.required_signers.contains(&user_id_str) {
            return Err(not_found("signer", &user_id_str));
        }
        if doc.signed_by.contains(&user_id_str) {
            return Err(conflict("They have signed this document"));
        }
        if doc.required_signers.len() == 1 {
            return Err(conflict("A document needs at least one signer"));
        }
        doc.required_signers.retain(|who| *who != user_id_str);
        self.signers_changed(&me, &document_id, &mut doc, &user_id_str, false)?;
        self.alert_signers(&me, &document_id, &doc, &[user_id_str], News::NotNeeded)?;
        if status_of(&doc) == DocumentStatus::FullySigned {
            self.alert_uploader(&me, &document_id, &doc)?;
        }
        Ok(())
    }

    /// Who was added to, or taken off, the people a document waits for since
    /// its upload, in order (at most 1,000).
    #[app::view]
    pub fn list_signer_changes(&self, document_id: String) -> app::Result<Vec<SignerChange>> {
        Ok(self
            .signer_changes
            .prefix(
                &[KeyPart::Str(document_id)],
                FindOpts::default().limit(PAGE),
            )?
            .items
            .into_iter()
            .map(|(_, c)| c)
            .collect())
    }

    /// Deletes a document with its search content, signatures and consents.
    /// Admins only (`Forbidden`); `NotFound` for an unknown id. Its files go
    /// when no other record names them. Emits `DocumentDeleted`.
    pub fn delete_document(&mut self, document_id: String) -> app::Result<()> {
        let me = self.require_admin()?;
        let Some(removed) = self.documents.remove(&document_id)? else {
            return Err(not_found("document", &document_id));
        };
        let mut waiting = removed.required_signers.clone();
        waiting.retain(|who| !removed.signed_by.contains(who));
        self.alert_signers(&me, &document_id, &removed, &waiting, News::Deleted)?;
        self.release_file(&removed.pdf_blob_id)?;
        for signature in self.signature_page(&document_id)? {
            for mark in &signature.marks {
                self.release_file(&mark.image)?;
            }
        }
        let _ = self.document_content.remove(&document_id)?;
        clear_prefix(&mut self.document_chunks, &document_id)?;
        clear_prefix(&mut self.document_signatures, &document_id)?;
        clear_prefix(&mut self.signer_changes, &document_id)?;
        clear_prefix(&mut self.consents, &document_id)?;
        env::emit(Event::DocumentDeleted { id: document_id }, Audience::All)?;
        Ok(())
    }

    /// The agreement's documents with their status, without their search
    /// content: at most 50 a page, continued from `after` (`next` of the page
    /// before; `null` for the first).
    #[app::view]
    pub fn list_documents(&self, after: Option<String>) -> app::Result<DocumentPage> {
        self.info()?;
        let mut opts = FindOpts::default().limit(DOCUMENT_PAGE);
        if let Some(after) = after {
            opts = opts.cursor(after);
        }
        let page = self.documents.page(opts)?;
        Ok(DocumentPage {
            documents: page
                .items
                .into_iter()
                .map(|(id, doc)| document_info(id, doc))
                .collect(),
            next: page.next,
        })
    }

    /// Records the CALLER's consent to sign a document electronically. `Sign`
    /// or above (`Forbidden`), in person: not with an API key
    /// (`LoginRequired`). `NotFound` for an unknown document. Nobody can
    /// consent for you, so there is no account parameter.
    pub fn set_consent(&mut self, document_id: String) -> app::Result<()> {
        let me = self.signing_person()?;
        self.stored(&document_id)?;
        let key = (document_id, me);
        if self.consents.get(&key)?.is_none() {
            let _ = self.consents.insert(&key, &env::time_now())?;
        }
        Ok(())
    }

    /// Whether `userIdStr` consented to sign a document.
    #[app::view]
    pub fn has_consented(&self, user_id_str: String, document_id: String) -> app::Result<bool> {
        Ok(self.consents.get(&(document_id, user_id_str))?.is_some())
    }

    /// Records the CALLER's signature on the document's file, whose SHA-256 is
    /// `hash`, with their `marks` on it: one to ten, each an image they sent
    /// with `addFile` (at most 1 MiB) and where it goes. `Sign` or above
    /// (`Forbidden`), in person: not with an API key (`LoginRequired`), after
    /// consenting (`Forbidden`). `Conflict` for another `hash` than the
    /// document's, a second signature, and a document that waits for nobody.
    /// Emits `DocumentSigned`.
    pub fn sign_document(
        &mut self,
        document_id: String,
        hash: String,
        marks: Vec<Mark>,
    ) -> app::Result<()> {
        let me = self.signing_person()?;
        let mut doc = self.stored(&document_id)?;
        let Some(consented_at) = self.consents.get(&(document_id.clone(), me.clone()))? else {
            return Err(forbidden(
                "You must provide consent before signing this document",
            ));
        };
        if status_of(&doc) == DocumentStatus::FullySigned {
            return Err(conflict(
                "This document is fully signed and takes no more signatures",
            ));
        }
        if doc.signed_by.contains(&me) {
            return Err(conflict("You have already signed this document"));
        }
        if doc.signed_by.len() >= PAGE as usize {
            return Err(conflict(format!(
                "A document has at most {PAGE} signatures"
            )));
        }
        if doc.hash != hash.to_ascii_lowercase() {
            return Err(conflict(
                "This is not the file you opened. Reopen the document and sign again.",
            ));
        }
        let marks = self.use_marks(&me, marks)?;
        let _ = self.document_signatures.insert(
            &(document_id.clone(), doc.signed_by.len() as u64),
            &DocumentSignature {
                signer: me.clone(),
                hash: doc.hash.clone(),
                consented_at,
                signed_at: env::time_now(),
                marks,
            },
        )?;
        doc.signed_by.push(me.clone());
        let _ = self.documents.insert(&document_id, &doc)?;
        env::emit(
            Event::DocumentSigned {
                document_id: document_id.clone(),
                signer: me.clone(),
            },
            Audience::All,
        )?;
        if status_of(&doc) == DocumentStatus::FullySigned {
            self.alert_uploader(&me, &document_id, &doc)?;
        }
        self.keep_feed(&me)
    }

    /// The signatures on a document, in the order they were applied; empty
    /// for an unknown document.
    #[app::view]
    pub fn get_document_signatures(
        &self,
        document_id: String,
    ) -> app::Result<Vec<DocumentSignature>> {
        self.signature_page(&document_id)
    }

    /// Confirms the CALLER's signature is on a document: `Forbidden` without
    /// consent, `Invalid` if they have not signed it. Writes nothing.
    pub fn mark_participant_signed(&mut self, document_id: String) -> app::Result<()> {
        let me = account()?;
        let doc = self.stored(&document_id)?;
        if !self.consents.contains(&(document_id, me.clone()))? {
            return Err(forbidden(
                "You must provide consent before being marked as signed",
            ));
        }
        if !doc.signed_by.contains(&me) {
            return Err(invalid("You have not signed this document yet"));
        }
        Ok(())
    }

    // ── the person's Hyperfeed feed ──────────────────────────────────────────

    /// Sends what needs the caller here (a document to sign,
    /// one that was deleted before they signed it, and one of theirs that everyone signed) to their
    /// Hyperfeed feed too, from now on. `feed` and `code` come from the feed; `name` is
    /// this agreement's, as the feed lists it; `team` is the team that gives the caller the
    /// agreement, checked before every alert, and `null` where everyone in the organization
    /// has it.
    /// `Invalid` in a private library, which has nobody else in it.
    pub fn connect_feed(
        &mut self,
        feed: String,
        code: String,
        name: String,
        team: Option<String>,
    ) -> app::Result<()> {
        self.shared("A private library has no feed")?;
        let me = person()?;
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
            return Err(invalid("only a feed says this"));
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

    // ── files ────────────────────────────────────────────────────────────────

    /// Keeps this call's byte body (at most 16 MiB: a PDF or a signature
    /// image) for the caller's next `createSignature`, `uploadDocument` or
    /// `signDocument`, and answers its id (64 lowercase hex digits). Whoever
    /// may write here: the owner of a private library, a participant at
    /// `Sign` or above in an agreement (`Forbidden`).
    #[app::accepts_body]
    pub fn add_file(&mut self) -> app::Result<String> {
        let me = if self.info()?.is_private {
            self.private_owner("")?
        } else {
            self.require_level(PermissionLevel::Sign)?
        };
        let Some(file) = files::body() else {
            return Err(invalid("Send the file as the call's byte body"));
        };
        if files::info(&file).is_none_or(|i| i.size == 0) {
            return Err(invalid("The file is empty"));
        }
        let pending = self
            .pending_files
            .prefix(
                &[KeyPart::Str(me.clone())],
                FindOpts::default().limit(MAX_PENDING_FILES),
            )?
            .items;
        if pending.len() >= MAX_PENDING_FILES as usize {
            clear_prefix(&mut self.pending_files, &me)?;
        }
        let id = file.id();
        let _ = self.pending_files.insert(&(me, id.clone()), &file)?;
        Ok(id)
    }

    /// The bytes of file `blobId`: a saved signature image (private library,
    /// owner only), a document or a signer's mark on one (an agreement: whoever
    /// reads its documents). `NotFound` for a file the app does not hold.
    #[app::view]
    #[app::answers_stream]
    pub fn file_content(&self, blob_id: String) -> app::Result<()> {
        if self.info()?.is_private {
            self.private_owner("")?;
        }
        let file = BlobRef::parse(&blob_id.to_ascii_lowercase())
            .filter(|f| files::info(f).is_some())
            .ok_or_else(|| not_found("file", &blob_id))?;
        app::stream(&[files::StreamPart { file, range: None }])
    }

    /// The most relevant passages of a document for a query embedding, as
    /// text: by chunk when the document has chunks, else by its whole-document
    /// embedding. `NotFound` for an unknown document; `Invalid` for a document
    /// with nothing to search or an embedding of another dimension.
    #[app::view]
    pub fn search_document_by_embedding(
        &self,
        query_embedding: Vec<f32>,
        document_id: String,
    ) -> app::Result<String> {
        let document = self.stored(&document_id)?;
        let content = self.document_content.get(&document_id)?;
        if content.as_ref().is_some_and(|c| c.chunk_count > 0) {
            let chunks: Vec<DocumentChunk> = self
                .document_chunks
                .prefix(
                    &[KeyPart::Str(document_id.clone())],
                    FindOpts::default().limit(PAGE),
                )?
                .items
                .into_iter()
                .map(|(_, c)| c)
                .collect();
            return search_chunks(&document.name, &query_embedding, &chunks);
        }
        let content = content.unwrap_or(DocumentContent {
            embeddings: None,
            extracted_text: None,
            chunk_count: 0,
        });
        let Some(doc_embedding) = content.embeddings else {
            return Err(invalid("Document has no embeddings for semantic search"));
        };
        if doc_embedding.len() != query_embedding.len() {
            return Err(invalid(format!(
                "Embedding dimension mismatch: query={}, document={}",
                query_embedding.len(),
                doc_embedding.len()
            )));
        }
        let similarity = cosine_similarity(&query_embedding, &doc_embedding);
        if similarity < 0.05 {
            return Ok(format!(
                "Document: {} (Low relevance: {:.2})\nNo highly relevant content found for your query.",
                document.name, similarity
            ));
        }
        let text_snippet = match content.extracted_text {
            Some(full_text) => {
                let clean_text = full_text.replace(['\n', '\r'], " ").replace("  ", " ");
                let max_chars = if similarity > 0.4 {
                    400
                } else if similarity > 0.2 {
                    250
                } else {
                    150
                };
                truncate(clean_text, max_chars)
            }
            None => format!("Document: {} (No extracted text available)", document.name),
        };
        Ok(format!(
            "Document: {} (Similarity: {:.2})\n{}",
            document.name, similarity, text_snippet
        ))
    }
}

/// A typed failure: `422 APP_ERROR` with `{ code, fields }` on the wire.
#[app::error]
pub enum Error {
    /// No `what` has this id.
    NotFound { what: String, id: String },
    /// The caller may not do this: not the owner, not an admin, not a signer,
    /// no consent, removed, a guest.
    Forbidden { message: String },
    /// An argument is unusable, or the instance is not set up yet.
    Invalid { message: String },
    /// The state does not allow it now: already set up, already a
    /// participant, already signed, fully signed, another file, the last
    /// admin, the last signer.
    Conflict { message: String },
}

/// A change, emitted after the write that caused it, to everyone the app
/// reaches.
#[app::event]
pub enum Event {
    SignatureCreated {
        id: u64,
        name: String,
        size: u64,
    },
    SignatureDeleted {
        id: u64,
    },
    ContextJoined {
        context_id: String,
        context_name: String,
    },
    ContextLeft {
        context_id: String,
    },
    DocumentUploaded {
        id: String,
        name: String,
        uploaded_by: String,
    },
    DocumentDeleted {
        id: String,
    },
    DocumentSigned {
        document_id: String,
        signer: String,
    },
    /// Someone was added to (`added`) or taken off the people a document
    /// waits for.
    SignersChanged {
        document_id: String,
        user_id: String,
        added: bool,
    },
    ParticipantJoined {
        user_id: String,
    },
    ParticipantLeft {
        user_id: String,
    },
    /// An admin changed an existing participant's level.
    ParticipantPermissionChanged {
        user_id: String,
        permission: PermissionLevel,
    },
}

// ── helpers on the state ─────────────────────────────────────────────────────

/// What a document's signers are told.
#[derive(Clone, Copy)]
enum News {
    ToSign,
    NotNeeded,
    Deleted,
}

impl MeroSign {
    /// The feed `who`'s alerts go to, while they may still see this agreement: not for
    /// what they did themselves (`by`).
    fn feed_of(&self, who: &String, by: &str) -> app::Result<Option<feed_link::Link>> {
        if who == by || env::org_role(who).is_none() {
            return Ok(None);
        }
        let link = self.feeds.get(who)?;
        Ok(link.filter(|l| {
            l.live(env::time_now()) && l.team.as_ref().is_none_or(|t| env::in_team(who, t))
        }))
    }

    /// Renews `who`'s link to their feed: they just used the agreement, so they still reach it.
    fn keep_feed(&mut self, who: &String) -> app::Result<()> {
        let now = env::time_now();
        if let Some(link) = self.feeds.get(who)?.and_then(|l| l.renewed(now)) {
            let _ = self.feeds.insert(who, &link)?;
        }
        Ok(())
    }

    /// Tells those of `signers` with a feed about `doc`. Signing takes the app: there is
    /// nothing to answer with.
    fn alert_signers(
        &mut self,
        by: &String,
        document_id: &str,
        doc: &StoredDocument,
        signers: &[String],
        news: News,
    ) -> app::Result<()> {
        self.keep_feed(by)?;
        let (event, kind, title) = match news {
            News::ToSign => (
                "DocumentUploaded",
                feed_link::Kind::Assignment,
                format!("Needs your signature: {}", doc.name),
            ),
            News::NotNeeded => (
                "DocumentDeleted",
                feed_link::Kind::Change,
                format!("No longer needs your signature: {}", doc.name),
            ),
            News::Deleted => (
                "DocumentDeleted",
                feed_link::Kind::Change,
                format!("Deleted {}", doc.name),
            ),
        };
        let mut sent = 0;
        for who in signers {
            let Some(link) = self.feed_of(who, by)? else {
                continue;
            };
            if sent == feed_link::MAX_ALERTS {
                break;
            }
            sent += 1;
            let mut fields = serde_json::json!({
                "from_id": by, "what": doc.name, "where": link.name,
            });
            match news {
                News::ToSign => fields["document_id"] = document_id.into(),
                News::NotNeeded | News::Deleted => {
                    fields["summary"] = "You no longer need to sign it.".into();
                }
            }
            send(&link, document_id, event, kind, title.clone(), fields)?;
        }
        Ok(())
    }

    /// Tells whoever uploaded `doc` that everyone has signed it, unless they signed last.
    fn alert_uploader(
        &mut self,
        by: &String,
        document_id: &str,
        doc: &StoredDocument,
    ) -> app::Result<()> {
        let Some(link) = self.feed_of(&doc.uploaded_by, by)? else {
            return Ok(());
        };
        let fields = serde_json::json!({
            "from_id": by, "what": doc.name, "where": link.name, "document_id": document_id,
        });
        let title = format!("Everyone signed {}", doc.name);
        send(
            &link,
            document_id,
            "DocumentSigned",
            feed_link::Kind::Change,
            title,
            fields,
        )
    }

    fn info(&self) -> app::Result<Info> {
        self.info
            .get()?
            .ok_or_else(|| invalid("This instance is not set up yet: its owner calls setup first"))
    }

    /// The caller, on a private library they own.
    fn private_owner(&self, not_private: &str) -> app::Result<String> {
        let info = self.info()?;
        if !info.is_private {
            return Err(invalid(not_private));
        }
        let me = account()?;
        if me != info.owner {
            return Err(forbidden("A private library answers its owner only"));
        }
        Ok(me)
    }

    fn shared(&self, private: &str) -> app::Result<()> {
        if self.info()?.is_private {
            return Err(invalid(private));
        }
        Ok(())
    }

    /// The caller, holding at least `minimum` in this agreement.
    fn require_level(&self, minimum: PermissionLevel) -> app::Result<String> {
        self.shared("This method can only be called from shared context")?;
        let me = account()?;
        match self.participants.get(&me)? {
            Some(level) if level.rank() >= minimum.rank() => Ok(me),
            Some(_) => Err(forbidden(format!(
                "{minimum:?} permission or higher is required for this operation"
            ))),
            None => Err(forbidden("You are not a participant in this agreement")),
        }
    }

    /// The caller at `Sign` or above, in person: signing is never done by a key.
    fn signing_person(&self) -> app::Result<String> {
        self.require_level(PermissionLevel::Sign)?;
        person()
    }

    /// Whoever may choose a document's signers, and the document: an admin, or
    /// the participant who uploaded it.
    fn signers_editor(&self, document_id: &str) -> app::Result<(String, StoredDocument)> {
        let me = self.require_level(PermissionLevel::Sign)?;
        let doc = self.stored(document_id)?;
        if doc.uploaded_by != me && !self.admins.contains(&me)? {
            return Err(forbidden(
                "Only whoever uploaded this document, or an admin, chooses who signs it",
            ));
        }
        if doc.signer_changes >= MAX_SIGNER_CHANGES {
            return Err(conflict("This document's signers changed too many times"));
        }
        Ok((me, doc))
    }

    fn may_be_signer(&self, who: &String) -> app::Result<()> {
        match self.participants.get(who)? {
            Some(level) if level.rank() >= PermissionLevel::Sign.rank() => Ok(()),
            _ => Err(invalid(format!(
                "{who} cannot sign in this agreement: add them to it as a signer first"
            ))),
        }
    }

    /// The signers `chosen` for a document, in account order, each once:
    /// everyone who may sign when none are chosen.
    fn chosen_signers(&self, chosen: Option<Vec<String>>) -> app::Result<Vec<String>> {
        let Some(mut chosen) = chosen else {
            return Ok(self
                .participant_page()?
                .into_iter()
                .filter(|(_, l)| l.rank() >= PermissionLevel::Sign.rank())
                .map(|(a, _)| a)
                .collect());
        };
        chosen.sort();
        chosen.dedup();
        if chosen.is_empty() || chosen.len() > PAGE as usize {
            return Err(invalid(format!(
                "Choose at least one signer, and at most {PAGE}"
            )));
        }
        for who in &chosen {
            self.may_be_signer(who)?;
        }
        Ok(chosen)
    }

    /// Stores `doc` with its changed signers, and keeps the change.
    fn signers_changed(
        &mut self,
        by: &str,
        document_id: &str,
        doc: &mut StoredDocument,
        who: &str,
        added: bool,
    ) -> app::Result<()> {
        let _ = self.signer_changes.insert(
            &(document_id.to_owned(), doc.signer_changes),
            &SignerChange {
                user_id: who.to_owned(),
                added,
                changed_by: by.to_owned(),
                changed_at: env::time_now(),
            },
        )?;
        doc.signer_changes += 1;
        let _ = self.documents.insert(&document_id.to_owned(), doc)?;
        env::emit(
            Event::SignersChanged {
                document_id: document_id.to_owned(),
                user_id: who.to_owned(),
                added,
            },
            Audience::All,
        )?;
        Ok(())
    }

    /// Checks a signature's `marks` and holds their images.
    fn use_marks(&mut self, me: &str, mut marks: Vec<Mark>) -> app::Result<Vec<Mark>> {
        if marks.is_empty() || marks.len() > MAX_MARKS {
            return Err(invalid(format!(
                "A signature has at least one mark, and at most {MAX_MARKS}"
            )));
        }
        for mark in &mut marks {
            let placed = [mark.x, mark.y, mark.width, mark.height]
                .iter()
                .all(|v| v.is_finite());
            if mark.page == 0 || !placed || mark.width <= 0.0 || mark.height <= 0.0 {
                return Err(invalid("A mark goes on a page, in a rectangle with a size"));
            }
            let (image, file) = self.use_file(me, &mark.image)?;
            if file.size > MAX_MARK_IMAGE {
                return Err(invalid("A mark's image is at most 1 MiB"));
            }
            mark.image = image;
        }
        Ok(marks)
    }

    fn require_admin(&self) -> app::Result<String> {
        self.require_level(PermissionLevel::Admin)
            .map_err(|e| match e.code.as_str() {
                "Forbidden" => forbidden("Admin permissions required for this operation"),
                _ => e,
            })
    }

    fn set_level(&mut self, user: &String, level: PermissionLevel) -> app::Result<()> {
        let _ = self.participants.insert(user, &level)?;
        if level == PermissionLevel::Admin {
            let _ = self.admins.insert(user)?;
        } else {
            let _ = self.admins.remove(user)?;
        }
        let _ = self.removed.remove(user)?;
        Ok(())
    }

    fn participant_page(&self) -> app::Result<Vec<(String, PermissionLevel)>> {
        Ok(self
            .participants
            .page(FindOpts::default().limit(PAGE))?
            .items)
    }

    fn stored(&self, document_id: &str) -> app::Result<StoredDocument> {
        self.documents
            .get(&document_id.to_owned())?
            .ok_or_else(|| not_found("document", document_id))
    }

    fn signature_page(&self, document_id: &str) -> app::Result<Vec<DocumentSignature>> {
        Ok(self
            .document_signatures
            .prefix(
                &[KeyPart::Str(document_id.to_owned())],
                FindOpts::default().limit(PAGE),
            )?
            .items
            .into_iter()
            .map(|(_, v)| v)
            .collect())
    }

    /// Holds file `id` for one more record: a file `account` sent with
    /// `addFile`, or one a record already names. Answers the id in lowercase
    /// and what the node knows of the file; `NotFound` when the app does not
    /// hold it.
    fn use_file(&mut self, account: &str, id: &str) -> app::Result<(String, files::FileInfo)> {
        let id = blob_id(id)?;
        let pending = self
            .pending_files
            .remove(&(account.to_owned(), id.clone()))?;
        let mut held = match self.files.get(&id)? {
            Some(held) => held,
            None => HeldFile {
                file: pending
                    .or_else(|| BlobRef::parse(&id))
                    .ok_or_else(|| not_found("file", &id))?,
                uses: 0,
            },
        };
        let info = files::info(&held.file).ok_or_else(|| not_found("file", &id))?;
        held.uses += 1;
        let _ = self.files.insert(&id, &held)?;
        Ok((id, info))
    }

    /// One record less names file `id`; it goes when none does.
    fn release_file(&mut self, id: &str) -> app::Result<()> {
        let id = id.to_owned();
        let Some(mut held) = self.files.get(&id)? else {
            return Ok(());
        };
        if held.uses <= 1 {
            let _ = self.files.remove(&id)?;
        } else {
            held.uses -= 1;
            let _ = self.files.insert(&id, &held)?;
        }
        Ok(())
    }
}

// ── free helpers ─────────────────────────────────────────────────────────────

fn document_info(id: String, doc: StoredDocument) -> DocumentInfo {
    DocumentInfo {
        id,
        status: status_of(&doc),
        name: doc.name,
        hash: doc.hash,
        uploaded_by: doc.uploaded_by,
        uploaded_at: doc.uploaded_at,
        pdf_blob_id: doc.pdf_blob_id,
        size: doc.size,
        required_signers: doc.required_signers,
        signed_by: doc.signed_by,
        embeddings: None,
        extracted_text: None,
        chunks: None,
    }
}

/// The calling account; `LoginRequired` for anything that is not one.
fn account() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) | Caller::ApiKey { account, .. } => Ok(account),
        Caller::Public | Caller::System | Caller::App(_) | Caller::Visitor { .. } => {
            Err(AppError::login_required())
        }
    }
}

/// The account itself, not a key acting for it: a key must not say where its
/// owner's alerts go.
fn person() -> app::Result<String> {
    match env::caller() {
        Caller::Account(account) => Ok(account),
        _ => Err(AppError::login_required()),
    }
}

/// Sends one note about a document, once per `event`.
fn send(
    link: &feed_link::Link,
    document_id: &str,
    event: &'static str,
    kind: feed_link::Kind,
    title: String,
    fields: serde_json::Value,
) -> app::Result<()> {
    let note = feed_link::Note {
        key: format!("{document_id}:{event}"),
        event,
        kind,
        title,
        body: fields["summary"].as_str().unwrap_or_default().to_owned(),
        // Names live in the organization: the feed reads it from `from_id`.
        from: String::new(),
        place: link.name.clone(),
        needs_you: true,
        fields,
        reply: None,
    };
    env::xcall(&link.feed, feed_link::POST, &feed_link::post_args(&note))
}

fn status_of(doc: &StoredDocument) -> DocumentStatus {
    if doc.signed_by.is_empty() {
        DocumentStatus::Pending
    } else if doc
        .required_signers
        .iter()
        .all(|r| doc.signed_by.contains(r))
    {
        DocumentStatus::FullySigned
    } else {
        DocumentStatus::PartiallySigned
    }
}

/// A blob id: 64 hex digits, answered in lowercase.
fn blob_id(id: &str) -> app::Result<String> {
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid(format!(
            "Invalid blob ID '{id}': expected 64 hex digits"
        )));
    }
    Ok(id.to_ascii_lowercase())
}

fn non_empty(field: &str, value: String) -> app::Result<String> {
    if value.trim().is_empty() {
        return Err(invalid(format!("{field} must not be empty")));
    }
    Ok(value)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Every entry whose key starts with `first`, a page at a time.
fn clear_prefix<K, V>(map: &mut UnorderedMap<K, V>, first: &str) -> app::Result<()>
where
    K: ToKey + FromKey,
    V: Serialize + serde::de::DeserializeOwned,
{
    loop {
        let page = map.prefix(
            &[KeyPart::Str(first.to_owned())],
            FindOpts::default().limit(PAGE),
        )?;
        if page.items.is_empty() {
            return Ok(());
        }
        for (key, _) in page.items {
            let _ = map.remove(&key)?;
        }
    }
}

fn truncate(text: String, max_chars: usize) -> String {
    match text.char_indices().nth(max_chars) {
        Some((at, _)) => format!("{}...", &text[..at]),
        None => text,
    }
}

fn search_chunks(name: &str, query: &[f32], chunks: &[DocumentChunk]) -> app::Result<String> {
    let Some(first) = chunks.first() else {
        return Err(invalid("Document has no chunks for semantic search"));
    };
    if first.embedding.len() != query.len() {
        return Err(invalid(format!(
            "Embedding dimension mismatch: query={}, document chunks={}",
            query.len(),
            first.embedding.len()
        )));
    }
    let mut scored: Vec<(&DocumentChunk, f32)> = chunks
        .iter()
        .map(|c| (c, cosine_similarity(query, &c.embedding)))
        .filter(|(_, s)| *s > 0.1)
        .collect();
    if scored.is_empty() {
        return Ok(format!(
            "Document: {name}\nNo relevant sections found for your query. The document may not contain information related to your question."
        ));
    }
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let top: Vec<String> = scored
        .into_iter()
        .take(3)
        .map(|(chunk, similarity)| {
            let clean = chunk
                .text
                .trim()
                .replace(['\n', '\r'], " ")
                .replace("  ", " ");
            let max_chars = if similarity > 0.5 {
                300
            } else if similarity > 0.3 {
                200
            } else {
                150
            };
            format!(
                "[Relevance: {:.2}] {}",
                similarity,
                truncate(clean, max_chars)
            )
        })
        .collect();
    Ok(format!(
        "Document: {name}\nMost relevant sections:\n\n{}",
        top.join("\n\n")
    ))
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    let dot: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let norm_a = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let norm_b = b.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm_a == 0.0 || norm_b == 0.0 {
        0.0
    } else {
        dot / (norm_a * norm_b)
    }
}

fn not_found(what: &str, id: &str) -> AppError {
    Error::NotFound {
        what: what.to_owned(),
        id: id.to_owned(),
    }
    .into()
}

fn forbidden(message: impl Into<String>) -> AppError {
    Error::Forbidden {
        message: message.into(),
    }
    .into()
}

fn invalid(message: impl Into<String>) -> AppError {
    Error::Invalid {
        message: message.into(),
    }
    .into()
}

fn conflict(message: impl Into<String>) -> AppError {
    Error::Conflict {
        message: message.into(),
    }
    .into()
}
