import Foundation
import MeroKit
import PassGenerated

extension PassClient {
    /// The vault client for one context, over the account's node session.
    public static func make(contract: any InstanceContract, contextId: String) -> PassClient {
        PassClient(contract: contract.bound(to: contextId))
    }
}

/// The generated client, adapted to the narrow ``VaultAPI`` a session needs
/// (the web's `vaultApi.ts`), plus the calls the screens make directly.
public struct PassVaultAPI: VaultScreenAPI {
    public let client: PassClient

    public init(client: PassClient) { self.client = client }

    public init(contract: any InstanceContract, contextId: String) {
        client = PassClient.make(contract: contract, contextId: contextId)
    }

    public func vaultInfo() async throws -> VaultInfoRecord {
        let i = try await client.vaultInfo()
        return VaultInfoRecord(
            name: i.name, currentKey: i.currentKey, defaultRole: i.defaultRole, myAccount: i.myAccount,
            myRole: Role(rawValue: i.myRole) ?? .pending, rotationDue: i.rotationDue)
    }

    public func registerDevice(fingerprint: String, publicKey: String, label: String, kind: DeviceKind) async throws {
        try await client.registerDevice(fingerprint: fingerprint, publicKey: publicKey, label: label, kind: kind.rawValue)
    }

    public func revokeDevice(fingerprint: String, account: String) async throws {
        try await client.revokeDevice(fingerprint: fingerprint, account: account)
    }

    public func forgetDevice(fingerprint: String, account: String) async throws {
        try await client.forgetDevice(fingerprint: fingerprint, account: account)
    }

    public func listDevices() async throws -> [DeviceRecord] {
        try await client.listDevices().map {
            DeviceRecord(
                fingerprint: $0.fingerprint, publicKey: $0.publicKey, label: $0.label, kind: $0.kind,
                account: $0.account, addedAt: $0.addedAt, revoked: $0.revoked)
        }
    }

    public func listMembers() async throws -> [MemberRecord] {
        try await client.listMembers().map {
            MemberRecord(
                account: $0.account, role: Role(rawValue: $0.role) ?? .pending, devices: Int($0.devices),
                hadKey: $0.hadKey)
        }
    }

    public func keyWrapsFor(recipient: String) async throws -> [OwnWrapRecord] {
        try await client.keyWrapsFor(recipient: recipient).map {
            OwnWrapRecord(keyId: $0.keyId, envelope: $0.envelope)
        }
    }

    public func keyApprovals() async throws -> [ApprovalRecord] {
        try await client.keyApprovals().map {
            ApprovalRecord(recipient: $0.recipient, account: $0.account, approval: $0.approval)
        }
    }

    @discardableResult
    public func addKeyWraps(_ wraps: [WrapRecord]) async throws -> Int {
        Int(
            try await client.addKeyWraps(
                wraps: wraps.map {
                    KeyWrapInput(
                        keyId: $0.keyId, recipient: $0.recipient, account: $0.account, envelope: $0.envelope,
                        approval: $0.approval)
                }))
    }

    public func rotateKey(keyId: String, from: String) async throws {
        try await client.rotateKey(keyId: keyId, from: from)
    }

    public func setRole(account: String, role: Role) async throws {
        try await client.setRole(account: account, role: role.rawValue)
    }

    public func removeMember(account: String) async throws { try await client.removeMember(account: account) }

    public func listSecrets() async throws -> [SecretRecord] {
        try await client.listSecrets().map {
            SecretRecord(
                id: $0.id, kind: $0.kind, name: $0.name, tags: $0.tags, fields: $0.fields, createdAt: $0.createdAt,
                createdBy: $0.createdBy, updatedAt: $0.updatedAt, updatedBy: $0.updatedBy, trashed: $0.trashed,
                trashedAt: $0.trashedAt)
        }
    }

    @discardableResult
    public func addSecret(id: String, kind: String, name: String, tags: String, fields: [String: String]) async throws
        -> String
    {
        try await client.addSecret(id: id, kind: kind, name: name, tags: tags, fields: fields)
    }

    public func updateSecret(id: String, name: String?, tags: String?, fields: [String: String], rekey: Bool)
        async throws
    {
        try await client.updateSecret(id: id, name: name, tags: tags, fields: fields, rekey: rekey)
    }

    public func secretHistory(id: String) async throws -> [RevisionRecord] {
        try await client.secretHistory(id: id).map {
            RevisionRecord(field: $0.field, previous: $0.previous, replacedAt: $0.replacedAt, replacedBy: $0.replacedBy)
        }
    }

    public func trashSecret(id: String) async throws { try await client.trashSecret(id: id) }
    public func restoreSecret(id: String) async throws { try await client.restoreSecret(id: id) }
    public func purgeSecret(id: String) async throws { try await client.purgeSecret(id: id) }

    public func auditLogs() async throws -> [AuditRecord] {
        try await client.getAuditLogs().map {
            AuditRecord(
                action: $0.action, target: $0.target, account: $0.account, device: $0.device, timestamp: $0.timestamp,
                redacted: $0.redacted)
        }
    }

    public func setDefaultRole(_ role: Role) async throws { try await client.setDefaultRole(role: role.rawValue) }
}
