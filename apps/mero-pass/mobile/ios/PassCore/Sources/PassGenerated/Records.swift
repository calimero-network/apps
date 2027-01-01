import Foundation
import MeroKit

// The vault's types, in the generated client's module (PassCore has a `Secret` and a `Revision` of
// its own). The calls and the answer types are the generated `PassClient` (`PassClient.swift`,
// `scripts/mobile-codegen.sh` at the repo root); the state types below the answers are kept by hand.

// MARK: - The answers

// The answer types are the generated client's (`PassClient.swift`, from the ABI); u64 fields are
// decimal strings on the wire and `UInt64` here.

public typealias ApprovalView = PassClient.ApprovalView
public typealias AuditView = PassClient.AuditView
public typealias DeviceView = PassClient.DeviceView
public typealias KeyWrapInput = PassClient.KeyWrapInput
public typealias KeyWrapView = PassClient.KeyWrapView
public typealias MemberView = PassClient.MemberView
public typealias RevisionView = PassClient.RevisionView
public typealias SecretView = PassClient.SecretView
public typealias VaultInfo = PassClient.VaultInfo

// MARK: - The contract's state types


/// One line of the activity trail. Who wrote it is the slot's owner stamp,
/// not a field: an author can claim anything in their own entry.
public struct AuditLogEntry: Codable, Sendable, Equatable {
    public var action: String
    /// The object acted on: a secret id, an account, a device fingerprint.
    /// Never a secret's name — names are ciphertext, and a trail that echoed
    /// them in the clear would undo the encryption.
    public var target: String
    /// The author's node device, as the author's node reported it.
    public var device: String
    public var timestamp: UInt64

    public init(action: String, target: String, device: String, timestamp: UInt64) {
        self.action = action
        self.target = target
        self.device = device
        self.timestamp = timestamp
    }
}

public struct Event_SecretChanged: Codable, Sendable, Equatable {
    public var secretId: String

    public init(secretId: String) {
        self.secretId = secretId
    }

    enum CodingKeys: String, CodingKey {
        case secretId
    }
}

/// A superseded field value. Written once, never edited.
public struct Revision: Codable, Sendable, Equatable {
    /// The field that changed; `name` and `tags` use those reserved names.
    public var field: String
    /// The value it held before, still encrypted (under whichever vault key it
    /// was written with — the envelope names its key).
    public var previous: String
    public var replacedAt: UInt64
    public var replacedBy: String

    public init(field: String, previous: String, replacedAt: UInt64, replacedBy: String) {
        self.field = field
        self.previous = previous
        self.replacedAt = replacedAt
        self.replacedBy = replacedBy
    }

    enum CodingKeys: String, CodingKey {
        case field
        case previous
        case replacedAt
        case replacedBy
    }
}

/// One secret, as independent registers rather than one record.
///
/// Field-level registers are the point: Alice fixing the URL while Bob rotates
/// the password are writes to two different registers, so BOTH survive the
/// merge. A single last-writer-wins record would keep one edit and silently
/// discard the other. Within one field, last writer wins by HLC — there is no
/// meaningful way to merge two different passwords.
public struct Secret: Codable, Sendable, Equatable {
    /// Cleartext kind — `login`, `totp`, … — so the UI can pick an icon.
    public var kind: String
    /// Encrypted display name.
    public var name: String
    /// Encrypted tag list (one envelope over a JSON array).
    public var tags: String
    /// Field name (`password`, `url`, …) → encrypted value.
    public var fields: [String: String]
    public var createdAt: UInt64
    public var createdBy: String
    public var updatedAt: UInt64
    public var updatedBy: String
    /// Tombstone. Trashing is a flag rather than a `remove`, because the map is
    /// add-wins: a hard remove loses to a concurrent edit and the secret comes
    /// back. The flag resolves edit-vs-trash by HLC instead.
    public var trashed: Bool
    public var trashedAt: UInt64

    public init(kind: String, name: String, tags: String, fields: [String: String], createdAt: UInt64, createdBy: String, updatedAt: UInt64, updatedBy: String, trashed: Bool, trashedAt: UInt64) {
        self.kind = kind
        self.name = name
        self.tags = tags
        self.fields = fields
        self.createdAt = createdAt
        self.createdBy = createdBy
        self.updatedAt = updatedAt
        self.updatedBy = updatedBy
        self.trashed = trashed
        self.trashedAt = trashedAt
    }

    enum CodingKeys: String, CodingKey {
        case kind
        case name
        case tags
        case fields
        case createdAt
        case createdBy
        case updatedAt
        case updatedBy
        case trashed
        case trashedAt
    }
}
