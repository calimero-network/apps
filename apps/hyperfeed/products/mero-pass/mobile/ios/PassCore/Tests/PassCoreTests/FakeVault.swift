import Foundation

@testable import PassCore

/// A shared in-memory vault, and one ``VaultAPI`` handle per account: the
/// web's `FakeVault` from `vaultSession.test.ts`, with the contract's rules
/// (roles, one device row per account and fingerprint, wraps that land only on a
/// role holder's unrevoked device, what a non-admin may wrap, `rotationDue` after
/// a revocation, field-level updates). Android's `FakeVault.kt` is the same.
final class FakeVault: @unchecked Sendable {
    struct StoredWrap {
        var wrap: WrapRecord
        var by: String
    }

    private let lock = NSLock()
    var name = "Team vault"
    var currentKey = ""
    var defaultRole = "editor"
    var roles: [String: Role] = [:]
    /// By ``DeviceRecord/id``.
    var devices: [String: DeviceRecord] = [:]
    var hadKey: Set<String> = []
    var rotationDue = false
    var deviceOrder: [String] = []
    var wraps: [String: StoredWrap] = [:]
    var secrets: [String: SecretRecord] = [:]
    var secretOrder: [String] = []
    var history: [(id: String, field: String, previous: String)] = []

    init(creator: String) { roles[creator] = .admin }

    func sync<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }

    /// A device by who registered it.
    func device(_ fingerprint: String, _ account: String) -> DeviceRecord? { devices[deviceId(fingerprint, account)] }

    /// The fingerprints given the current key.
    func holding() -> [String] {
        wraps.values.filter { $0.wrap.keyId == currentKey }.map(\.wrap.recipient).sorted()
    }

    private func slots(to id: String) -> [String] {
        wraps.filter { deviceId($0.value.wrap.recipient, $0.value.wrap.account) == id }.map(\.key)
    }

    private func forget(_ id: String) {
        for slot in slots(to: id) { wraps[slot] = nil }
        devices[id] = nil
        deviceOrder.removeAll { $0 == id }
    }

    private func revoke(_ id: String) {
        devices[id]?.revoked = true
        if !slots(to: id).isEmpty { rotationDue = true }
    }

    var audit: [AuditRecord] = []

    func api(_ account: String) -> Handle { Handle(vault: self, account: account) }

    struct Handle: VaultScreenAPI {
        let vault: FakeVault
        let account: String

        private func role() -> Role { vault.roles[account] ?? .pending }
        private func mustWrite() throws {
            if role() != .admin && role() != .editor { throw FakeError.denied("view-only") }
        }

        func vaultInfo() async throws -> VaultInfoRecord {
            vault.sync {
                VaultInfoRecord(
                    name: vault.name, currentKey: vault.currentKey, defaultRole: vault.defaultRole, myAccount: account,
                    myRole: role(), rotationDue: vault.rotationDue)
            }
        }

        func registerDevice(fingerprint: String, publicKey: String, label: String, kind: DeviceKind) async throws {
            try vault.sync {
                let id = deviceId(fingerprint, account)
                if let d = vault.devices[id] {
                    if d.revoked { throw FakeError.denied("this device was revoked") }
                    return
                }
                vault.devices[id] = DeviceRecord(
                    fingerprint: fingerprint, publicKey: publicKey, label: label, kind: kind.rawValue,
                    account: account, addedAt: UInt64(vault.deviceOrder.count))
                vault.deviceOrder.append(id)
            }
        }

        func revokeDevice(fingerprint: String, account target: String) async throws {
            try vault.sync {
                guard let d = vault.device(fingerprint, target), !d.revoked else {
                    throw FakeError.denied("no such device")
                }
                let own = target == account
                guard own || role() == .admin else { throw FakeError.denied("owner or admin only") }
                if own && vault.slots(to: d.id).isEmpty { vault.forget(d.id) } else { vault.revoke(d.id) }
            }
        }

        func listDevices() async throws -> [DeviceRecord] {
            vault.sync { vault.deviceOrder.compactMap { vault.devices[$0] } }
        }

        func listMembers() async throws -> [MemberRecord] {
            vault.sync {
                var out = vault.roles.map { MemberRecord(account: $0.key, role: $0.value, devices: 0) }
                for id in vault.deviceOrder {
                    guard let d = vault.devices[id] else { continue }
                    if !out.contains(where: { $0.account == d.account }) {
                        out.append(MemberRecord(account: d.account, role: .pending, devices: 0))
                    }
                }
                for i in out.indices { out[i].hadKey = vault.hadKey.contains(out[i].account) }
                return out
            }
        }

        func keyWrapsFor(recipient: String) async throws -> [OwnWrapRecord] {
            vault.sync {
                guard let d = vault.device(recipient, account), !d.revoked else { return [] }
                return vault.slots(to: d.id).compactMap { vault.wraps[$0]?.wrap }.map {
                    OwnWrapRecord(keyId: $0.keyId, envelope: $0.envelope)
                }
            }
        }

        func keyApprovals() async throws -> [ApprovalRecord] {
            vault.sync {
                vault.wraps.values.filter { $0.wrap.keyId == vault.currentKey }.map {
                    ApprovalRecord(
                        recipient: $0.wrap.recipient, account: $0.wrap.account, approval: $0.wrap.approval)
                }
            }
        }

        private func lands(_ w: WrapRecord, admin: Bool) -> Bool {
            guard let d = vault.device(w.recipient, w.account), !d.revoked,
                vault.roles[d.account]?.holdsKey == true
            else { return false }
            if admin { return true }
            return d.kind != DeviceKind.agent.rawValue && (w.keyId == vault.currentKey || w.account == account)
        }

        func addKeyWraps(_ wraps: [WrapRecord]) async throws -> Int {
            try vault.sync {
                guard role().holdsKey else { throw FakeError.denied("only a member with a role") }
                let admin = role() == .admin
                if vault.rotationDue && !admin { throw FakeError.denied("the key is to change") }
                var n = 0
                for w in wraps {
                    let slot = [w.recipient, w.account, w.keyId, account].joined(separator: ":")
                    if !lands(w, admin: admin) || vault.wraps[slot] != nil { continue }
                    vault.wraps[slot] = StoredWrap(wrap: w, by: account)
                    if vault.device(w.recipient, w.account)?.kind == DeviceKind.browser.rawValue {
                        vault.hadKey.insert(w.account)
                    }
                    n += 1
                }
                return n
            }
        }

        func rotateKey(keyId: String, from: String) async throws {
            try vault.sync {
                guard role() == .admin else { throw FakeError.denied("admin only") }
                guard from == vault.currentKey else { throw FakeError.denied("changed just now") }
                vault.currentKey = keyId
                vault.rotationDue = false
            }
        }

        func setRole(account target: String, role newRole: Role) async throws {
            try vault.sync {
                guard role() == .admin else { throw FakeError.denied("admin only") }
                vault.roles[target] = newRole
            }
        }

        func removeMember(account target: String) async throws {
            try vault.sync {
                guard role() == .admin else { throw FakeError.denied("admin only") }
                vault.roles[target] = .removed
                for d in Array(vault.devices.values) where d.account == target && !d.revoked { vault.revoke(d.id) }
            }
        }

        func listSecrets() async throws -> [SecretRecord] {
            vault.sync { vault.secretOrder.compactMap { vault.secrets[$0] } }
        }

        func addSecret(id: String, kind: String, name: String, tags: String, fields: [String: String]) async throws
            -> String
        {
            try vault.sync {
                try mustWrite()
                vault.secrets[id] = SecretRecord(
                    id: id, kind: kind, name: name, tags: tags, fields: fields, createdAt: 1, createdBy: account,
                    updatedAt: 1, updatedBy: account)
                vault.secretOrder.append(id)
                return id
            }
        }

        func updateSecret(id: String, name: String?, tags: String?, fields: [String: String], rekey: Bool) async throws {
            try vault.sync {
                try mustWrite()
                if rekey && role() != .admin { throw FakeError.denied("admin only") }
                guard var s = vault.secrets[id] else { throw FakeError.denied("secret not found") }
                func note(_ field: String, _ previous: String) {
                    if !rekey && !previous.isEmpty { vault.history.append((id, field, previous)) }
                }
                if let name {
                    note("name", s.name)
                    s.name = name
                }
                if let tags {
                    note("tags", s.tags)
                    s.tags = tags
                }
                for (f, value) in fields {
                    note(f, s.fields[f] ?? "")
                    s.fields[f] = value.isEmpty ? nil : value
                }
                vault.secrets[id] = s
            }
        }

        func trashSecret(id: String) async throws {
            try vault.sync {
                try mustWrite()
                vault.secrets[id]?.trashed = true
                vault.secrets[id]?.trashedAt = 2
                vault.audit.append(AuditRecord(action: "trash", target: id, account: account, device: "", timestamp: 2, redacted: false))
            }
        }

        func restoreSecret(id: String) async throws {
            try vault.sync {
                try mustWrite()
                vault.secrets[id]?.trashed = false
            }
        }

        func purgeSecret(id: String) async throws {
            try vault.sync {
                guard role() == .admin else { throw FakeError.denied("admin only") }
                vault.secrets[id] = nil
                vault.secretOrder.removeAll { $0 == id }
            }
        }

        func auditLogs() async throws -> [AuditRecord] { vault.sync { vault.audit } }

        func setDefaultRole(_ role: Role) async throws {
            try vault.sync {
                guard self.role() == .admin else { throw FakeError.denied("admin only") }
                vault.defaultRole = role.rawValue
            }
        }

        func forgetDevice(fingerprint: String, account: String) async throws {
            try vault.sync {
                guard role() == .admin else { throw FakeError.denied("admin only") }
                vault.forget(deviceId(fingerprint, account))
            }
        }

        func secretHistory(id: String) async throws -> [RevisionRecord] {
            vault.sync {
                vault.history.filter { $0.id == id }.map {
                    RevisionRecord(field: $0.field, previous: $0.previous, replacedAt: 1, replacedBy: "")
                }
            }
        }
    }
}

enum FakeError: Error, Equatable {
    case denied(String)
}

let alice = String(repeating: "a", count: 64)
let bob = String(repeating: "b", count: 64)
let carol = String(repeating: "d", count: 64)

/// A device of `account` in `vault`, with a session over it.
func browser(_ vault: FakeVault, _ account: String) -> (fp: String, device: DeviceKeyPair, session: VaultSession) {
    let device = DeviceKeyPair.generate()
    let fp = PassCrypto.fingerprint(of: device.publicRaw)
    return (fp, device, VaultSession(api: vault.api(account), device: device, fingerprint: fp, label: "test"))
}
