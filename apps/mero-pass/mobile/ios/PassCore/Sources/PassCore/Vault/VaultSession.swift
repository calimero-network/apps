import Foundation

// One unlocked vault: the native twin of the web's
// `packages/mero-pass/src/vaultSession.ts`, with the same rules. Registering
// this device, opening the vault keys wrapped to it, bootstrapping a key for a
// new vault, handing keys on to entitled devices, approving or denying
// devices, rotating, recovery keys, and sealing or opening every field.
//
// It talks to the contract through `VaultAPI`, so the logic is tested against
// an in-memory fake (`Tests/PassCoreTests/FakeVault.swift`).

public enum Role: String, Sendable {
    case admin, editor, viewer, pending, removed

    var holdsKey: Bool { self == .admin || self == .editor || self == .viewer }
}

/// What a device's key is: a phone or browser used day to day, a recovery
/// key kept as a printed code, or an agent (mero-bot). A phone registers as
/// `browser`: the contract knows these three kinds, and a phone is the same
/// thing as far as the vault is concerned.
public enum DeviceKind: String, Sendable { case browser, recovery, agent }

public struct VaultInfoRecord: Equatable, Sendable {
    public var name: String
    public var currentKey: String
    public var defaultRole: String
    public var myAccount: String
    public var myRole: Role
    /// A device that had the key was revoked, or a member who had it removed,
    /// and the key has not changed since. An admin's session changes it.
    public var rotationDue: Bool

    public init(
        name: String, currentKey: String, defaultRole: String, myAccount: String, myRole: Role,
        rotationDue: Bool = false
    ) {
        self.name = name
        self.currentKey = currentKey
        self.defaultRole = defaultRole
        self.myAccount = myAccount
        self.myRole = myRole
        self.rotationDue = rotationDue
    }
}

public struct SecretRecord: Equatable, Sendable {
    public var id: String
    public var kind: String
    public var name: String
    public var tags: String
    public var fields: [String: String]
    public var createdAt: UInt64
    public var createdBy: String
    public var updatedAt: UInt64
    public var updatedBy: String
    public var trashed: Bool
    public var trashedAt: UInt64

    public init(
        id: String, kind: String, name: String, tags: String, fields: [String: String], createdAt: UInt64 = 0,
        createdBy: String = "", updatedAt: UInt64 = 0, updatedBy: String = "", trashed: Bool = false,
        trashedAt: UInt64 = 0
    ) {
        self.id = id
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
}

public struct RevisionRecord: Equatable, Sendable {
    public var field: String
    public var previous: String
    public var replacedAt: UInt64
    public var replacedBy: String

    public init(field: String, previous: String, replacedAt: UInt64, replacedBy: String) {
        self.field = field
        self.previous = previous
        self.replacedAt = replacedAt
        self.replacedBy = replacedBy
    }
}

public struct DeviceRecord: Identifiable, Hashable, Sendable {
    public var fingerprint: String
    /// Base64 of the raw public key.
    public var publicKey: String
    public var label: String
    public var kind: String
    /// The account that registered it, written by the contract from the caller.
    public var account: String
    public var addedAt: UInt64
    public var revoked: Bool

    /// One registered device: an account's row at a fingerprint.
    public var id: String { deviceId(fingerprint, account) }

    public init(
        fingerprint: String, publicKey: String, label: String, kind: String, account: String, addedAt: UInt64 = 0,
        revoked: Bool = false
    ) {
        self.fingerprint = fingerprint
        self.publicKey = publicKey
        self.label = label
        self.kind = kind
        self.account = account
        self.addedAt = addedAt
        self.revoked = revoked
    }
}

public func deviceId(_ fingerprint: String, _ account: String) -> String { "\(fingerprint):\(account)" }

public struct MemberRecord: Identifiable, Hashable, Sendable {
    public var account: String
    public var role: Role
    public var devices: Int
    /// A browser of it has had a key of this vault, now or earlier.
    public var hadKey: Bool

    public var id: String { account }

    public init(account: String, role: Role, devices: Int, hadKey: Bool = false) {
        self.account = account
        self.role = role
        self.devices = devices
        self.hadKey = hadKey
    }
}

/// A vault key wrapped to one registered device, and the approval with it.
public struct WrapRecord: Equatable, Sendable {
    public var keyId: String
    /// The device's fingerprint.
    public var recipient: String
    /// The device's account.
    public var account: String
    public var envelope: String
    /// See ``PassCrypto/approval(for:account:kind:fingerprint:)``.
    public var approval: String

    public init(keyId: String, recipient: String, account: String, envelope: String, approval: String) {
        self.keyId = keyId
        self.recipient = recipient
        self.account = account
        self.envelope = envelope
        self.approval = approval
    }
}

/// A wrap addressed to this device.
public struct OwnWrapRecord: Equatable, Sendable {
    public var keyId: String
    public var envelope: String

    public init(keyId: String, envelope: String) {
        self.keyId = keyId
        self.envelope = envelope
    }
}

/// An approval stored with a wrap of the vault's current key.
public struct ApprovalRecord: Equatable, Sendable {
    public var recipient: String
    public var account: String
    public var approval: String

    public init(recipient: String, account: String, approval: String) {
        self.recipient = recipient
        self.account = account
        self.approval = approval
    }
}

/// The contract surface a session needs (the web's `VaultApi`).
public protocol VaultAPI: Sendable {
    func vaultInfo() async throws -> VaultInfoRecord
    func registerDevice(fingerprint: String, publicKey: String, label: String, kind: DeviceKind) async throws
    func revokeDevice(fingerprint: String, account: String) async throws
    func listDevices() async throws -> [DeviceRecord]
    func listMembers() async throws -> [MemberRecord]
    /// The wraps addressed to this account's own device.
    func keyWrapsFor(recipient: String) async throws -> [OwnWrapRecord]
    func keyApprovals() async throws -> [ApprovalRecord]
    @discardableResult func addKeyWraps(_ wraps: [WrapRecord]) async throws -> Int
    /// Switch from the key `from` (empty for none yet) to `keyId`.
    func rotateKey(keyId: String, from: String) async throws
    func setRole(account: String, role: Role) async throws
    func removeMember(account: String) async throws
    func listSecrets() async throws -> [SecretRecord]
    @discardableResult func addSecret(
        id: String, kind: String, name: String, tags: String, fields: [String: String]
    ) async throws -> String
    func updateSecret(id: String, name: String?, tags: String?, fields: [String: String], rekey: Bool) async throws
    func secretHistory(id: String) async throws -> [RevisionRecord]
}

/// One line of the vault's activity trail.
public struct AuditRecord: Hashable, Sendable {
    public var action: String
    public var target: String
    public var account: String
    public var device: String
    public var timestamp: UInt64
    public var redacted: Bool

    public init(action: String, target: String, account: String, device: String, timestamp: UInt64, redacted: Bool) {
        self.action = action
        self.target = target
        self.account = account
        self.device = device
        self.timestamp = timestamp
        self.redacted = redacted
    }
}

/// The calls the vault screens make beside the session's: the trash, the
/// activity trail and the default role.
public protocol VaultScreenAPI: VaultAPI {
    func trashSecret(id: String) async throws
    func restoreSecret(id: String) async throws
    func purgeSecret(id: String) async throws
    func auditLogs() async throws -> [AuditRecord]
    func setDefaultRole(_ role: Role) async throws
    /// Let a revoked device register again. Admin only.
    func forgetDevice(fingerprint: String, account: String) async throws
}

// MARK: - Plaintext shapes

public struct Secret: Identifiable, Equatable, Sendable {
    public var id: String
    public var kind: String
    public var name: String
    public var tags: [String]
    public var fields: [String: String]
    public var createdAt: UInt64
    public var createdBy: String
    public var updatedAt: UInt64
    public var updatedBy: String
    public var trashed: Bool
    public var trashedAt: UInt64
    /// Some envelope did not open on this device.
    public var unreadable: Bool

    public init(
        id: String, kind: String, name: String, tags: [String], fields: [String: String], createdAt: UInt64 = 0,
        createdBy: String = "", updatedAt: UInt64 = 0, updatedBy: String = "", trashed: Bool = false,
        trashedAt: UInt64 = 0, unreadable: Bool = false
    ) {
        self.id = id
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
        self.unreadable = unreadable
    }
}

public struct Revision: Equatable, Sendable {
    public var field: String
    public var previous: String
    public var replacedAt: UInt64
    public var replacedBy: String
    public var unreadable: Bool
}

public struct SecretDraft: Equatable, Sendable {
    public var kind: String
    public var name: String
    public var tags: [String]
    public var fields: [String: String]

    public init(kind: String, name: String, tags: [String], fields: [String: String]) {
        self.kind = kind
        self.name = name
        self.tags = tags
        self.fields = fields
    }
}

public enum SessionState: String, Sendable {
    /// Holds the current key: can read and (role permitting) write.
    case ready
    /// Registered, but nobody holding the key has wrapped it to this device yet.
    case waiting
    /// A fresh vault whose admin has not opened it yet, so there is no key.
    case uninitialised
}

public struct Holders: Equatable, Sendable {
    public var browsers: Int
    public var recovery: Int
    public var agents: Int

    public init(browsers: Int, recovery: Int, agents: Int) {
        self.browsers = browsers
        self.recovery = recovery
        self.agents = agents
    }
}

public struct Chores: Equatable, Sendable {
    public var admitted: Int
    public var wrapped: Int
    public var removed: Int

    public init(admitted: Int, wrapped: Int, removed: Int) {
        self.admitted = admitted
        self.wrapped = wrapped
        self.removed = removed
    }
}

public enum VaultSessionError: Error, Equatable, LocalizedError {
    case noKey
    case adminOnly(String)
    case agent(String)
    /// An approval that could not be given, in words.
    case notLetIn(String)

    public var errorDescription: String? {
        switch self {
        case .noKey: return "This device has not been given the vault key yet."
        case .adminOnly(let text), .agent(let text), .notLetIn(let text): return text
        }
    }
}

/// How a recovery key is listed among a vault's devices.
public let recoveryLabel = "Recovery key"

/// Which devices a key holder may wrap keys to without anyone being asked, and
/// which wait for approval: an approved device (an id in `approved`: a holder of
/// the current key let it in), and an account's first browser while it never had
/// a key. See the web's `classifyDevices`.
public func classifyDevices(
    _ devices: [DeviceRecord], members: [MemberRecord], approved: Set<String>, allowed: Set<String>?
) -> (entitled: [DeviceRecord], awaiting: [DeviceRecord]) {
    let member = Dictionary(members.map { ($0.account, $0) }, uniquingKeysWith: { first, _ in first })
    let live = devices.filter { d in
        !d.revoked && (member[d.account]?.role ?? .pending).holdsKey && (allowed?.contains(d.account) ?? true)
    }
    var first: [String: DeviceRecord] = [:]
    for d in live where d.kind == DeviceKind.browser.rawValue && member[d.account]?.hadKey != true {
        if let f = first[d.account], (f.addedAt, f.fingerprint) <= (d.addedAt, d.fingerprint) { continue }
        first[d.account] = d
    }
    var entitled: [DeviceRecord] = []
    var awaiting: [DeviceRecord] = []
    for d in live {
        if approved.contains(d.id) || first[d.account]?.id == d.id {
            entitled.append(d)
        } else if d.kind != DeviceKind.recovery.rawValue {
            awaiting.append(d)
        }
    }
    return (entitled, awaiting)
}

/// Accounts that registered only agent keys: software, not people.
public func agentOnlyAccounts(_ devices: [DeviceRecord]) -> Set<String> {
    var kinds: [String: Set<String>] = [:]
    for d in devices where !d.revoked { kinds[d.account, default: []].insert(d.kind) }
    return Set(kinds.filter { $0.value == [DeviceKind.agent.rawValue] }.keys)
}

/// One vault, opened with this device's key.
public actor VaultSession {
    private static let nameField = "name"
    private static let tagsField = "tags"

    public let api: any VaultAPI
    private let device: DeviceKeyPair
    public nonisolated let fingerprint: String
    private let label: String
    public nonisolated let kind: DeviceKind

    public private(set) var keyring = Keyring()
    public private(set) var info: VaultInfoRecord?
    public private(set) var state: SessionState = .waiting

    public init(api: any VaultAPI, device: DeviceKeyPair, fingerprint: String, label: String, kind: DeviceKind = .browser) {
        self.api = api
        self.device = device
        self.fingerprint = fingerprint
        self.label = label
        self.kind = kind
    }

    private var isAgent: Bool { kind == .agent }
    private var current: VaultKey? { info.flatMap { keyring.get($0.currentKey) } }

    public var canWrite: Bool {
        state == .ready && (info?.myRole == .admin || info?.myRole == .editor)
    }

    public var isAdmin: Bool { info?.myRole == .admin }

    /// Register this device, open every key wrapped to it, and bootstrap a key
    /// if this is a new vault this account administers.
    @discardableResult
    public func open() async throws -> SessionState {
        try await api.registerDevice(
            fingerprint: fingerprint, publicKey: Bytes.b64(device.publicRaw), label: label, kind: kind)
        try await refreshKeys()
        if let info, info.currentKey.isEmpty, isAdmin, !isAgent { try await bootstrap() }
        return state
    }

    /// Re-read the vault info and pull in any wraps that arrived since.
    @discardableResult
    public func refreshKeys() async throws -> SessionState {
        let info = try await api.vaultInfo()
        self.info = info
        for wrap in try await api.keyWrapsFor(recipient: fingerprint) where !keyring.has(wrap.keyId) {
            if let key = PassCrypto.unwrapVaultKey(wrap.envelope, keyId: wrap.keyId, device: device) { keyring.add(key) }
        }
        state = info.currentKey.isEmpty ? .uninitialised : keyring.has(info.currentKey) ? .ready : .waiting
        return state
    }

    private func bootstrap() async throws {
        let key = VaultKey.generate()
        try await api.addKeyWraps([try ownWrap(key)])
        try await api.rotateKey(keyId: key.keyId, from: "")
        keyring.add(key)
        try await refreshKeys()
    }

    /// `key` wrapped to one device and approved for it, by a holder of the key.
    private func wrap(_ key: VaultKey, account: String, kind: String, publicRaw: Data) throws -> WrapRecord {
        let fp = PassCrypto.fingerprint(of: publicRaw)
        return WrapRecord(
            keyId: key.keyId, recipient: fp, account: account,
            envelope: try PassCrypto.wrapVaultKey(key, to: publicRaw),
            approval: PassCrypto.approval(for: key, account: account, kind: kind, fingerprint: fp))
    }

    private func ownWrap(_ key: VaultKey) throws -> WrapRecord {
        try wrap(key, account: info?.myAccount ?? "", kind: kind.rawValue, publicRaw: device.publicRaw)
    }

    /// The device ids a holder of the current key let in. Empty while this
    /// device does not hold that key itself: it has nothing to check an
    /// approval with.
    private func approvedDevices(_ devices: [DeviceRecord]) async throws -> Set<String> {
        guard let key = current else { return [] }
        let byId = Dictionary(devices.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var out: Set<String> = []
        for a in try await api.keyApprovals() {
            let id = deviceId(a.recipient, a.account)
            if let d = byId[id], PassCrypto.isApproval(a.approval, of: d, under: key) { out.insert(id) }
        }
        return out
    }

    private func classify(_ allowed: Set<String>?) async throws -> (
        entitled: [DeviceRecord], awaiting: [DeviceRecord], approved: Set<String>
    ) {
        async let devices = api.listDevices()
        async let members = api.listMembers()
        let (d, m) = try await (devices, members)
        let approved = try await approvedDevices(d)
        let split = classifyDevices(d, members: m, approved: approved, allowed: allowed)
        return (split.entitled, split.awaiting, approved)
    }

    /// Wraps of `key` to each of `devices` whose registered key is a real one;
    /// the rest go without.
    private func makeWraps(_ key: VaultKey, to devices: [DeviceRecord]) -> [WrapRecord] {
        devices.compactMap { d in
            guard let publicRaw = PassCrypto.publicKey(of: d) else { return nil }
            return try? wrap(key, account: d.account, kind: d.kind, publicRaw: publicRaw)
        }
    }

    /// Give the current key to every entitled device that lacks it: each
    /// account's first browser.
    private func wrapToEntitled(_ key: VaultKey, allowed: Set<String>?) async throws -> Int {
        let classified = try await classify(allowed)
        let wraps = makeWraps(key, to: classified.entitled.filter { !classified.approved.contains($0.id) })
        return wraps.isEmpty ? 0 : try await api.addKeyWraps(wraps)
    }

    /// The chores a key holder does whenever it opens the vault: admins finish
    /// removals (only against a listing that includes themselves), change the
    /// key when that is due, seal anew what an interrupted change left under an
    /// old one, and admit pending accounts with the default role; everyone
    /// holding the current key hands it to entitled devices that lack it, unless
    /// it is about to change.
    @discardableResult
    public func housekeep(allowed: Set<String>? = nil) async throws -> Chores {
        var admitted = 0
        var removed = 0
        if isAgent { return Chores(admitted: 0, wrapped: 0, removed: 0) }
        if isAdmin, let info {
            let me = info.myAccount
            let members = try await api.listMembers()
            if let allowed, allowed.contains(me) {
                for m in members where m.role.holdsKey && m.account != me && !allowed.contains(m.account) {
                    try await api.removeMember(account: m.account)
                    removed += 1
                }
            }
            if removed > 0 { try await refreshKeys() }
            try await settleKey(allowed)
            let role: Role = info.defaultRole == "viewer" ? .viewer : .editor
            let agents = agentOnlyAccounts(try await api.listDevices())
            for m in members where m.role == .pending {
                if let allowed, !allowed.contains(m.account) { continue }
                if agents.contains(m.account) { continue }
                try await api.setRole(account: m.account, role: role)
                admitted += 1
            }
        }
        var wrapped = 0
        let handsOn = isAdmin || info?.rotationDue != true
        if handsOn, let key = current { wrapped = try await wrapToEntitled(key, allowed: allowed) }
        return Chores(admitted: admitted, wrapped: wrapped, removed: removed)
    }

    /// Change the key when that is due; otherwise finish a change that stopped
    /// before everything was sealed.
    private func settleKey(_ allowed: Set<String>?) async throws {
        guard let key = current else { return }
        if info?.rotationDue == true {
            try await rotate(allowed: allowed)
        } else {
            try await reseal(key)
        }
    }

    /// Mint a new key, give it to every device still entitled, switch to it and
    /// re-seal every secret under it. Admin only. Who is entitled is read from
    /// the approvals under the key being replaced, so this device must hold it.
    @discardableResult
    public func rotate(allowed: Set<String>?, progress: (@Sendable (Int, Int) -> Void)? = nil) async throws -> Int {
        guard isAdmin, !isAgent else { throw VaultSessionError.adminOnly("Only a vault Admin can rotate the key.") }
        let from = try requireKey().keyId
        let key = VaultKey.generate()
        let own = deviceId(fingerprint, info?.myAccount ?? "")
        let others = try await classify(allowed).entitled.filter { $0.id != own }
        try await api.addKeyWraps([try ownWrap(key)] + makeWraps(key, to: others))
        try await api.rotateKey(keyId: key.keyId, from: from)
        keyring.add(key)
        try await refreshKeys()
        return try await reseal(key, progress: progress)
    }

    /// Seal under `key` every secret that has a value under another one.
    @discardableResult
    private func reseal(_ key: VaultKey, progress: (@Sendable (Int, Int) -> Void)? = nil) async throws -> Int {
        let records = try await api.listSecrets().filter { r in
            ([r.name, r.tags] + r.fields.values).contains { envelope in
                guard let id = PassCrypto.keyId(of: envelope) else { return false }
                return id != key.keyId
            }
        }
        var done = 0
        for r in records {
            let plain = decrypt(r)
            if plain.unreadable { continue }
            var sealed: [String: String] = [:]
            for (f, v) in plain.fields {
                sealed[f] = try PassCrypto.sealField(key, secretId: r.id, field: f, plaintext: v)
            }
            try await api.updateSecret(
                id: r.id, name: try PassCrypto.sealField(key, secretId: r.id, field: Self.nameField, plaintext: plain.name),
                tags: try PassCrypto.sealField(
                    key, secretId: r.id, field: Self.tagsField, plaintext: Self.tagsJSON(plain.tags)),
                fields: sealed, rekey: true)
            done += 1
            progress?(done, records.count)
        }
        return done
    }

    /// Wrap every key in the keyring, the current one first and old ones too, to
    /// one device. Returns how many were stored.
    private func grant(account: String, kind: String, publicRaw: Data) async throws -> Int {
        let current = info?.currentKey ?? ""
        let wraps = try ([current] + keyring.ids.filter { $0 != current })
            .compactMap { keyring.get($0) }
            .map { try wrap($0, account: account, kind: kind, publicRaw: publicRaw) }
        return wraps.isEmpty ? 0 : try await api.addKeyWraps(wraps)
    }

    /// Register `next` and give it every key this device holds.
    @discardableResult
    public func handOver(
        publicRaw: Data, fingerprint nextFingerprint: String, label: String, kind: DeviceKind = .browser
    ) async throws -> Int {
        try await api.registerDevice(
            fingerprint: nextFingerprint, publicKey: Bytes.b64(publicRaw), label: label, kind: kind)
        return try await grant(account: info?.myAccount ?? "", kind: kind.rawValue, publicRaw: publicRaw)
    }

    /// Give this account's recovery key every key in this vault. With
    /// `replace`, any other recovery key the account registered here is then
    /// revoked (an admin's session changes the vault key after that); without
    /// it, a different one already here wins.
    @discardableResult
    public func adoptRecoveryKey(_ recovery: RecoveryPublic, replace: Bool = false) async throws -> Int {
        guard state == .ready, let info else { return 0 }
        let me = info.myAccount
        let devices = try await api.listDevices()
        let others = devices.filter {
            $0.kind == DeviceKind.recovery.rawValue && $0.account == me && !$0.revoked
                && $0.fingerprint != recovery.fingerprint
        }
        if !others.isEmpty && !replace { return 0 }
        if info.rotationDue && !isAdmin && !replace { return 0 }
        if let listed = devices.first(where: { $0.fingerprint == recovery.fingerprint && $0.account == me }) {
            if listed.revoked { return 0 }
            if try await approvedDevices(devices).contains(listed.id) { return 0 }
        }
        let given = try await handOver(
            publicRaw: recovery.publicRaw, fingerprint: recovery.fingerprint, label: recoveryLabel, kind: .recovery)
        if given == 0 { return 0 }
        for d in others { try await api.revokeDevice(fingerprint: d.fingerprint, account: me) }
        return given
    }

    // MARK: Device approval

    /// Whether this device waits for an approval rather than for any key holder.
    public func awaitingApproval(allowed: Set<String>? = nil) async throws -> Bool {
        try await classify(allowed).awaiting.contains {
            $0.fingerprint == fingerprint && $0.account == info?.myAccount
        }
    }

    /// Devices this one could approve: its own account's, or everyone's for an admin.
    public func pendingApprovals(allowed: Set<String>? = nil) async throws -> [DeviceRecord] {
        guard state == .ready, let info, !isAgent else { return [] }
        let me = info.myAccount
        return try await classify(allowed).awaiting.filter {
            $0.id != deviceId(fingerprint, me) && (isAdmin || ($0.account == me && $0.kind != DeviceKind.agent.rawValue))
        }
    }

    /// Let a waiting device in: hand it every key this device holds. Refused
    /// when two waiting devices show the same confirmation code, which then does
    /// not say which one is meant.
    @discardableResult
    public func approve(_ request: DeviceRecord) async throws -> Int {
        guard state == .ready else { throw VaultSessionError.noKey }
        if isAgent { throw VaultSessionError.agent("An agent cannot approve devices.") }
        if request.kind == DeviceKind.agent.rawValue && !isAdmin {
            throw VaultSessionError.adminOnly("Only a vault Admin can let an agent in.")
        }
        guard let publicRaw = PassCrypto.publicKey(of: request) else {
            throw VaultSessionError.notLetIn("That device registered a key that cannot be used.")
        }
        let code = PassCrypto.confirmationCode(request.fingerprint)
        let twin = try await classify(nil).awaiting.contains {
            $0.fingerprint != request.fingerprint && PassCrypto.confirmationCode($0.fingerprint) == code
        }
        if twin {
            throw VaultSessionError.notLetIn("Two waiting devices show the same code. Turn both down and ask again.")
        }
        let given = try await grant(account: request.account, kind: request.kind, publicRaw: publicRaw)
        if given == 0 {
            throw VaultSessionError.notLetIn(
                "That device was not let in. Turn the request down and ask again, or ask a vault Admin.")
        }
        return given
    }

    /// Turn a request down: an owner's revocation withdraws it, an admin's marks it revoked.
    public func deny(_ request: DeviceRecord) async throws {
        try await api.revokeDevice(fingerprint: request.fingerprint, account: request.account)
    }

    /// How many devices hold the current key.
    public func holders() async throws -> Holders {
        let devices = try await api.listDevices()
        let holding = try await approvedDevices(devices)
        var out = Holders(browsers: 0, recovery: 0, agents: 0)
        for device in devices where !device.revoked && holding.contains(device.id) {
            switch device.kind {
            case DeviceKind.recovery.rawValue: out.recovery += 1
            case DeviceKind.agent.rawValue: out.agents += 1
            default: out.browsers += 1
            }
        }
        return out
    }

    // MARK: Secrets

    private func open1(_ id: String, _ field: String, _ envelope: String) -> (value: String, ok: Bool) {
        do {
            return (try PassCrypto.openField(keyring, secretId: id, field: field, envelope: envelope), true)
        } catch {
            return ("", false)
        }
    }

    static func tagsJSON(_ tags: [String]) -> String {
        // `JSON.stringify(string[])`: no spaces, `/` not escaped.
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return (try? String(data: encoder.encode(tags), encoding: .utf8) ?? "[]") ?? "[]"
    }

    public func decrypt(_ r: SecretRecord) -> Secret {
        var unreadable = false
        let name = open1(r.id, Self.nameField, r.name)
        let tagsRaw = open1(r.id, Self.tagsField, r.tags)
        unreadable = unreadable || !name.ok || !tagsRaw.ok
        let tags = tagsRaw.value.isEmpty
            ? [] : ((try? JSONDecoder().decode([String].self, from: Data(tagsRaw.value.utf8))) ?? [])
        var fields: [String: String] = [:]
        for (f, env) in r.fields {
            let v = open1(r.id, f, env)
            unreadable = unreadable || !v.ok
            fields[f] = v.value
        }
        return Secret(
            id: r.id, kind: r.kind, name: name.ok ? name.value : "Locked item", tags: tags, fields: fields,
            createdAt: r.createdAt, createdBy: r.createdBy, updatedAt: r.updatedAt, updatedBy: r.updatedBy,
            trashed: r.trashed, trashedAt: r.trashedAt, unreadable: unreadable)
    }

    public func list() async throws -> [Secret] {
        try await api.listSecrets().map { decrypt($0) }
    }

    private func requireKey() throws -> VaultKey {
        guard let key = current else { throw VaultSessionError.noKey }
        return key
    }

    @discardableResult
    public func add(_ draft: SecretDraft) async throws -> String {
        let key = try requireKey()
        let id = PassCrypto.newSecretId()
        var fields: [String: String] = [:]
        for (f, v) in draft.fields where !v.isEmpty {
            fields[f] = try PassCrypto.sealField(key, secretId: id, field: f, plaintext: v)
        }
        return try await api.addSecret(
            id: id, kind: draft.kind,
            name: try PassCrypto.sealField(key, secretId: id, field: Self.nameField, plaintext: draft.name),
            tags: try PassCrypto.sealField(key, secretId: id, field: Self.tagsField, plaintext: Self.tagsJSON(draft.tags)),
            fields: fields)
    }

    /// Write only what changed relative to `before`, so an untouched field
    /// cannot overwrite a concurrent edit made on another device.
    public func update(_ before: Secret, to after: SecretDraft) async throws {
        let key = try requireKey()
        let id = before.id
        var fields: [String: String] = [:]
        for f in Set(before.fields.keys).union(after.fields.keys) {
            let next = after.fields[f] ?? ""
            if next == (before.fields[f] ?? "") { continue }
            fields[f] = try PassCrypto.sealField(key, secretId: id, field: f, plaintext: next)
        }
        let name = after.name != before.name
            ? try PassCrypto.sealField(key, secretId: id, field: Self.nameField, plaintext: after.name) : nil
        let tags = after.tags != before.tags
            ? try PassCrypto.sealField(key, secretId: id, field: Self.tagsField, plaintext: Self.tagsJSON(after.tags))
            : nil
        if name == nil && tags == nil && fields.isEmpty { return }
        try await api.updateSecret(id: id, name: name, tags: tags, fields: fields, rekey: false)
    }

    public func history(_ id: String) async throws -> [Revision] {
        try await api.secretHistory(id: id).map { r in
            let v = open1(id, r.field, r.previous)
            return Revision(
                field: r.field, previous: v.value, replacedAt: r.replacedAt, replacedBy: r.replacedBy,
                unreadable: !v.ok)
        }
    }
}
