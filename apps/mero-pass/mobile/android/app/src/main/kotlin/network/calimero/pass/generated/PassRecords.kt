// Hyperfeed Pass's vault types on Calimero 1.0 (the component ABI, `logic/res/abi.json`), in step with the
// web app's `app/src/lib/meroPass.ts` / `vaultApi.ts` and iOS `Records.swift`. The calls and the
// answer types are the generated [PassClient] (`scripts/mobile-codegen.sh` at the repo root); the
// contract's state types below them are kept by hand.
//
// - methods, arguments and answer fields are camelCase (`addSecret`, `publicKey`, `createdAt`);
// - every u64 in an answer (`addedAt`, `createdAt`, `updatedAt`, `trashedAt`, `replacedAt`,
//   `timestamp`) is a decimal string, a [ULong] in the generated types;
// - `init` takes no arguments: a new vault is named with `renameVault` right after it is created;
// - `getSecret` answers `null` for an unknown id;
// - a refusal is `422 APP_ERROR {code: Forbidden|NotFound|Invalid|Conflict, fields: {message}}`.

package network.calimero.pass.generated

import kotlinx.serialization.Serializable
import network.calimero.pass.generated.client.PassClient

// The answer types are the generated client's ([PassClient], from the ABI); u64 fields are decimal
// strings on the wire and [ULong] here.

typealias ApprovalView = PassClient.ApprovalView

typealias AuditView = PassClient.AuditView

typealias DeviceView = PassClient.DeviceView

typealias KeyWrapInput = PassClient.KeyWrapInput

typealias KeyWrapView = PassClient.KeyWrapView

typealias MemberView = PassClient.MemberView

typealias RevisionView = PassClient.RevisionView

typealias SecretView = PassClient.SecretView

typealias VaultInfo = PassClient.VaultInfo

// The contract's state types, kept by hand.

/**
 * One line of the activity trail. Who wrote it is the slot's owner stamp,
 * not a field: an author can claim anything in their own entry.
 */
@Serializable
data class AuditLogEntry(
    val action: String,
    /**
     * The object acted on: a secret id, an account, a device fingerprint.
     * Never a secret's name — names are ciphertext, and a trail that echoed
     * them in the clear would undo the encryption.
     */
    val target: String,
    /** The author's node device, as the author's node reported it. */
    val device: String,
    val timestamp: ULong,
)

@Serializable
data class Event_SecretChanged(
    val secretId: String,
)

/** A superseded field value. Written once, never edited. */
@Serializable
data class Revision(
    /** The field that changed; `name` and `tags` use those reserved names. */
    val field: String,
    /**
     * The value it held before, still encrypted (under whichever vault key it
     * was written with — the envelope names its key).
     */
    val previous: String,
    val replacedAt: ULong,
    val replacedBy: String,
)

/**
 * One secret, as independent registers rather than one record.
 *
 * Field-level registers are the point: Alice fixing the URL while Bob rotates
 * the password are writes to two different registers, so BOTH survive the
 * merge. A single last-writer-wins record would keep one edit and silently
 * discard the other. Within one field, last writer wins by HLC — there is no
 * meaningful way to merge two different passwords.
 */
@Serializable
data class Secret(
    /** Cleartext kind — `login`, `totp`, … — so the UI can pick an icon. */
    val kind: String,
    /** Encrypted display name. */
    val name: String,
    /** Encrypted tag list (one envelope over a JSON array). */
    val tags: String,
    /** Field name (`password`, `url`, …) → encrypted value. */
    val fields: Map<String, String>,
    val createdAt: ULong,
    val createdBy: String,
    val updatedAt: ULong,
    val updatedBy: String,
    /**
     * Tombstone. Trashing is a flag rather than a `remove`, because the map is
     * add-wins: a hard remove loses to a concurrent edit and the secret comes
     * back. The flag resolves edit-vs-trash by HLC instead.
     */
    val trashed: Boolean,
    val trashedAt: ULong,
)
