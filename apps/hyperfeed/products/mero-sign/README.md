# MeroSign

**MeroSign** is a privacy-first e-signature app on **Calimero**: upload a PDF,
collect signatures from the members of your organization, and download the signed
copy with a record of who signed and when.

A component app on Calimero 1.0: the contract is on core's component SDK
(`calimero-sdk`, `wasm32-wasip2`), the PDFs and signature images are the
app's files, local development runs on `merod local`, and the frontend talks to
the local nodes in development and to Calimero Cloud in production through
mero-js's `CalimeroClient` (`@calimero-apps/connect`). See
[`docs/COMPONENT-APPS.md`](../../../../docs/COMPONENT-APPS.md).

| | |
|---|---|
| `logic/` | the contract (a standalone crate: its own `[workspace]` and `Cargo.lock`) |
| `logic/tests/` | `harness.rs` (every method on core's wasmtime engine, `TestApp`), `scenarios.rs` (every `scenarios/*.json`) |
| `logic/scenarios/` | `signing.json` (v1's merobox workflow, extended to the whole signing flow), `library.json` (the private library), `access.json` (the org's gate, guests, roles, the wire); run by `cargo test` and on `merod local` |
| `app/` | Vite + React frontend |
| `mobile/` | native iOS and Android apps, **still v1** (see [Mobile](#mobile)) |

## The model

| | Calimero 1.0 | v1 |
|---|---|---|
| a workspace | an organization | a namespace |
| an agreement | an instance of this app in the workspace's org, set up shared (`setup(false, name)`) | a shared context in the namespace |
| your signature library | your own instance of this app, in one of your organizations and reached by you alone, set up private (`setup(true, "default")`) | your private "default" context |
| a PDF or a signature image | a file of the instance, sent as the byte body of `addFile`, its id in the contract | a blob announced to the context |
| joining | an org invite link, joined by the sign-up that carries it or redeemed after a passkey sign-in, then `registerSelfAsParticipant` | a namespace invitation, joining the context, waiting for it to sync |
| who you are | an account, signed in with a passkey | a node identity (an account and a device key), signed in through the node |

Every member of a workspace (owner, admins, members, guests) reaches every
agreement in it. Anyone else is refused before the contract runs
(`404 NOT_FOUND` for an outsider, `401 UNAUTHENTICATED` for an anonymous caller).
Inside an agreement the contract's own roster decides:

| Level | What it allows |
| --- | --- |
| `Read` | Read the agreement and its documents. |
| `Sign` | Upload documents, choose who signs the ones you uploaded, and sign. What joining gives a member of the org. |
| `Admin` | Everything a signer can do, plus choosing who signs any document, deleting documents and managing participants. |

The agreement's creator is its first `Admin`. An admin adds an account of the
organization at any level, changes anyone's level, or removes them (a removed
account cannot register itself again); the last admin cannot step down or be
removed. A guest of the organization can read, and joins only when an admin adds
them.

### Signing

A signature is recorded for the **caller's account**: `signDocument`,
`setConsent` and `markParticipantSigned` take only the document. To sign you
hold `Sign` or `Admin` and have consented to that document yourself, signed in
with your passkey: an API key cannot consent or sign. The uploader picks who must
sign a document when uploading it (everyone at `Sign` or above, unless they say
otherwise). They and the agreement's admins can add a signer, or take one off who
has not signed, until the document is complete; `listSignerChanges` keeps who
changed what. It becomes `FullySigned` once everyone asked has signed, and that is
terminal.

**Everyone signs the same file.** A document stays the PDF that was uploaded, with
the size and SHA-256 the node measured. `signDocument(documentId, hash, marks)`
records that the caller signed the file with that hash, when they consented and
signed, and their marks: up to 10 PNGs (1 MiB each) with the page and the
rectangle each goes in, in PDF points from the top left of the page as shown. A
`hash` that is not the document's is refused.

**The signed copy is drawn, not stored.** Opening a document fetches the original,
compares it with the recorded SHA-256 (one that does not match cannot be signed),
and draws everyone's marks over it (`app/src/lib/signedCopy.ts`). "Download signed"
adds a last page with who signed, when, and the original's SHA-256; "Download
original" gives the uploaded file.

### Alerts in Hyperfeed

Connected from Hyperfeed, an agreement tells a person's own feed when a document
needs their signature, when everyone has signed a document they uploaded, and
when a document they still had to sign was deleted. The workspace page has the
button that disconnects it. The private signature library sends nothing.
`/agreements/:agreementId?document=<id>` opens that document.

### Signature library and the legal assistant

Your signature library is your own private instance: draw a signature, keep it,
reuse it. An uploaded PDF can carry embeddings of its text, computed in the
browser; `searchDocumentByEmbedding` answers the assistant's questions from them.

<p align="center">
  <img src="assets/MeroSign_Dark.png" alt="MeroSign Workflow" width="700"/>
</p>
<p align="center">
  <img src="assets/Legal_Chatbot_dark.png" alt="Legal Chatbot" width="700"/>
</p>


## Hyperfeed Sign's app team

An organization can hold several apps, each with its own **app team**
(core#4890; see Calimero Home's README). Hyperfeed Sign reaches its organization only
through `@calimero-apps/connect`'s org-app module
(`scripts/check-org-app-module.py` fails CI otherwise):

- A new organization made here gets Hyperfeed Sign's team at once, **open**
  (`standalone`: everyone in the org has the app). New agreements use
  a `{ kind: "team" }` grant on it, invites name it (`appInvite`), and the
  people shown are its people (`appPeople`).
- Once an admin keeps the org's apps apart in Calimero Home (`shared`), an
  invite gives Hyperfeed Sign only (the dialog says so) and only its people are shown.
  Sign has no organization-level Remove or Leave: an agreement's roster is
  the contract's. The private signature library is an instance in one
  of your organizations that only you reach, never listed as an agreement.
- Adding Hyperfeed Sign to an organization whose apps have teams makes its team
  first: owners and admins only (anyone else is told so), open in an open org
  and closed in one that keeps its apps apart.
- An organization from before app teams stays **legacy** (organization
  access, org-wide invites). Under `pnpm dev:local` the app runs from a raw
  bundle, which has no package, so every organization is legacy there.

## Run it

```bash
rustup target add wasm32-wasip2
# merod at component-core-tag (root Cargo.toml), once: see docs/COMPONENT-APPS.md
pnpm dev:local mero-sign     # merod local + the contract + the app on http://localhost:5173/
meroctl local dev apps/hyperfeed/products/mero-sign  # the same with core's meroctl (1.0.0-rc.24 or later)
```

Sign up with a passkey, create a workspace and an agreement in it. To try a
second person, open the workspace's invite link in another browser profile.

## Test it

```bash
cargo fmt --manifest-path apps/hyperfeed/products/mero-sign/logic/Cargo.toml -- --check
cargo clippy --manifest-path apps/hyperfeed/products/mero-sign/logic/Cargo.toml --all-targets -- -D warnings
cargo clippy --manifest-path apps/hyperfeed/products/mero-sign/logic/Cargo.toml --target wasm32-wasip2 -- -D warnings
cargo test --manifest-path apps/hyperfeed/products/mero-sign/logic/Cargo.toml       # harness + scenarios
scripts/component-build.sh apps/hyperfeed/products/mero-sign/logic                        # res/abi.json
pnpm merod-local e2e mero-sign                                   # the scenarios on merod local
pnpm -F mero-sign lint && pnpm -F mero-sign typecheck && pnpm -F mero-sign test && pnpm -F mero-sign build
```

## What changed in the port, and why

The component runtime runs the app on its cluster's leader, which applies every
write in one replicated log. So the state is plain maps, and the CRDT defences
v1 needed (the `lww_take` tie-break, `Mergeable` rules, per-owner keys and the
"lowest holder" pick, write-once entries, resolving two signatures built on the
same version) have nothing left to decide.

### Storage

| v1 (`calimero-storage`) | component SDK |
|---|---|
| `Frozen<bool>`, `Frozen<UserId>`, `Frozen<String>` from `init(is_private, context_name)` | `info: Cell<Info>` (`isPrivate`, `contextName`, `owner`, `createdAt`), written once by `setup` |
| `signatures: UnorderedMap<String, SignatureRecord>` | `signatures: UnorderedMap<u64, SignatureRecord>` |
| `joined_contexts`, `identity_mappings`: `UnorderedMap<String, …>` | the same maps, keyed by the agreement's app id |
| `roles: AccessControl` (admin tier, `signer`/`viewer`/`removed` roles) + `joined: UserStorage` | `participants: UnorderedMap<account, PermissionLevel>`, `admins: Set`, `removed: Set` |
| `documents: ModeratedOnce<UnorderedMap<String, StoredDocument>>`, search content inside the document | `documents: UnorderedMap<id, StoredDocument>` (one file, its required signers, who signed); embeddings and text in `documentContent`, chunks in `documentChunks: UnorderedMap<(id, position), DocumentChunk>` |
| `document_signatures: WriteOnce<SortedMap<"{doc}/{signer}/{nonce}", SignedVersion>>`, the chain rebuilt on every read | `documentSignatures: UnorderedMap<(doc, position), DocumentSignature>`, appended in order |
| `consents: UserStorage<Consents>` | `consents: UnorderedMap<(doc, account), time>` |

The write rules v1 kept in storage types are checks in each method against
`env::caller()`. v1's forged-write tests (a signature written under another's
name, a self-granted admin, an edited signature) are the same calls made as
another account, in `tests/harness.rs` and `scenarios/access.json`.

### Blobs

The contract stores a file's id (64 lowercase hex digits) and never
reads the bytes, as in v1; the size and SHA-256 it records are the node's. What moved is where the bytes go:

- **Upload** is the contract's `addFile`, whose byte body (at most 16 MiB) is the
  file: it answers the id, and keeps the file for the caller's next
  `createSignature`, `uploadDocument` or `signDocument`, which take that id as
  before. A saved signature image is a file of your library, a PDF and the
  images placed on it files of the agreement. At most 16 files sent and not used are kept
  per account; one more forgets them.
- **Download** is the `fileContent` view, which streams the bytes: the library's
  owner only, in an agreement whoever reads its documents.
- **Retention.** The contract holds a `BlobRef` to each file a record names
  (`files`, counted per record), so the node keeps it; deleting the last
  signature or document that names it lets the node collect it.
- **No announce.** v1 called `blob_announce_to_context` on every upload (a
  prefetch hint); a 1.0 cluster stores a file on a majority of its nodes, so
  there is nothing to announce.

### What a client sees

| | v1 | now |
|---|---|---|
| creating an instance | `init(is_private, context_name)` | `init()` takes no arguments; the owner then calls `setup(isPrivate, contextName)`, once (`Conflict` after). Before it every method but `setup` and `isDefaultPrivateContext` answers `Invalid` |
| method names | `upload_document`, `sign_document`, … | the same methods, camelCase: `uploadDocument`, `signDocument`, … |
| argument names | `pdf_blob_id_str`, `user_id_str`, `context_id_str`, … | camelCase, otherwise the same: `pdfBlobIdStr`, `userIdStr`, `contextIdStr`, … |
| accounts (`uploaded_by`, `signer`, `user_id`, `owner`, `whoami`, `listParticipants`, …) | 32-byte arrays (JSON arrays of numbers) | account id strings |
| blob ids (`pdf_blob_id`, `blob_id`) | 32-byte arrays | 64 lowercase hex digits; an argument that is not 64 hex digits is `Invalid` (upper case is accepted and stored lower case) |
| context ids (`getContextId`, `contextIdStr`, `ContextMetadata.context_id`) | 32 bytes, hex in arguments | the agreement's app id, any non-empty string |
| sizes, timestamps, counts, signature ids | JSON numbers | decimal strings (`"1024"`), in arguments too (`dataSize`, `signatureId`) |
| timestamps | nanoseconds | milliseconds (the log entry's time) |
| answers' field names | snake_case | camelCase (`uploadedBy`, `pdfBlobId`, `requiredSigners`, `permissionLevel`, …) |
| `DocumentChunk.start_position` / `end_position` | `usize` | `startPosition` / `endPosition`, `u32`, still JSON numbers |
| `getContextDetails().created_at` | the time of the read | when the agreement was set up |
| `getContextDetails().participants`, `listParticipants`, `listSignatures`, `listJoinedContexts` | every entry | at most 1,000, in key order |
| `listDocuments` | every document | a page of 50, `{ documents, next }`; pass `next` as `after` for the following one |
| uploading | `hash` and `fileSize` from the client | the node's; `signers` says who must sign (`null`: everyone at `Sign` or above) |
| signing | a new PDF with the mark in it, `baseHash` to `newHash` | `hash` and `marks`; the PDF stays as uploaded |
| who reaches an agreement | every member of the context | everyone in the workspace's org (guests included); anonymous `401`, outsiders `404` |
| `registerSelfAsParticipant` | anyone in the context | a member of the org (not a guest: `Forbidden`) |
| `addParticipant` | any public key | an account of the org, guests included (`Invalid` otherwise) |
| private-library methods | any member of the private context | its owner only (`Forbidden`) |
| a signature by someone who was not a required signer and was later demoted below `Sign` | dropped off the document (a CRDT defence) | it stays: it was valid when made |
| two people signing at once | both stored, one kept on the document by a fork rule, the other could re-sign | both count: neither changes the file |
| `deleteDocument` | removed the document | removes the document with its search content, chunks, signatures, signer changes and consents; its files go when no other record names them |
| `setConsent` | in the caller's `UserStorage` | the same rule (the caller's own consent), stored by document |
| `markParticipantSigned` without having signed | `"You have not signed this document yet"` | the same, as `Invalid` |
| search snippets | cut at a byte offset (could panic on a multi-byte character) | cut at a character |
| errors | `FunctionCallError` with a message string | `422 APP_ERROR`: `NotFound { what, id }`, `Forbidden { message }`, `Invalid { message }`, `Conflict { message }`; the messages are v1's |
| events | to every member of the context; fields snake_case, accounts as byte arrays | to everyone the instance reaches (`Audience::All`); camelCase fields, accounts as strings, `SignatureCreated.id`/`size` decimal strings. `ParticipantInvited` (never emitted in v1) is gone |
| migrations | none | none (the component SDK has none yet) |

### Frontend

- `MeroProvider` and the calimero-client login, the node picker and URL, the
  desktop hand-off, `useApplicationId`, the generated `MeroSignClient` and its
  codegen, the bs58/fflate invitation codecs, mero-platform deep links and the
  namespace/context plumbing are gone. The session is `@calimero-apps/connect`
  (`src/session.ts`, `src/sessionContext.tsx`): passkey sign-in or sign-up, the
  session stored per app and per target.
- The contract is called through `MeroSignClient` (`src/generated/client.ts`),
  which `meroctl app codegen` writes from `logic/res/abi.json` (committed;
  `pnpm -F mero-sign codegen` after a contract change, and CI fails when it is
  stale); `src/client.test.ts` checks it against the ABI. The ABI names its
  records without their shapes, so the generated types are `unknown`:
  `src/lib/meroSign.ts` is the **one adapter** that turns each answer back into
  the shapes the screens were written against (snake_case, numbers,
  nanosecond-free), so the pages keep their UI.
- `src/lib/agreements.ts`: workspaces are orgs (creating one also lets members
  create agreements and invite, a passkey step-up); agreements are instances in
  the org, then `setup(false, name)`; the library is your own instance
  `mero-sign:library`, in an org you own where you own one (an org's admins can
  export its data), with no grants, `setup(true, "default")`. Opening an agreement
  registers you as a signer if you are not on its roster, and records it in
  your library (`joinSharedContext`).
- Invitations are org invites approved with the inviter's passkey; the link is
  the app's own URL, `?invite=<token>`, plus `&agreement=<app id>` to land in one
  agreement. "Invite one person" now adds an account already in the workspace to
  the roster at a level.
- Files go through the generated client's `addFile` (byte body) and
  `fileContent` (stream) on the instance.
- The "Syncing…" states, the TEE badge and the node host in the shell are gone;
  errors show the contract's own message. Display names are org member
  metadata.
- The Playwright suites (journey, shell, landing spec, screenshots, live node
  tests) are removed: the end-to-end run is `pnpm merod-local e2e mero-sign`, and
  the screens are tested with a mocked client (`App.test.tsx`).

## Mobile

`mobile/ios` and `mobile/android` are **unchanged and still v1**: they are built
on the v1 Swift and Kotlin SDKs (`MeroAppSession`: relay, contexts, namespace
invitations) and a client generated from the v1 ABI, and the pinned SDKs have no
1.0 client to port them to yet. They work only against a v1 deployment of the
app until those SDKs speak the 1.0 API. `mobile/scripts/regenerate-client.sh`
refuses the component ABI meanwhile.

## Production

The production frontend is the one bundled into the `.mpk` (`frontend-dir`), so
the cluster serves it from the package's own origin, where passkeys work. Build it
with `VITE_CALIMERO_CLUSTER` and `VITE_CALIMERO_MIN_RELEASE` set (see
`app/.env.example`); without them the production build refuses to connect.
