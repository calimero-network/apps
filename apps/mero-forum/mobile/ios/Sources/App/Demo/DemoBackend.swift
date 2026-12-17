#if DEBUG
import Foundation
import MeroKit

/// One contract call the demo answers: which context, which method, its
/// arguments (decoded JSON object), and whether it was a write (`execute`).
struct DemoCall: @unchecked Sendable {
    let instanceId: String
    let method: String
    let args: [String: Any]
    let isWrite: Bool

    func string(_ key: String) -> String? { args[key] as? String }
    func int(_ key: String) -> Int? { (args[key] as? NSNumber)?.intValue }
    func strings(_ key: String) -> [String]? { args[key] as? [String] }
}

/// A contract error, in the words the node would use.
struct DemoContractError: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

/// The cluster and contract of a signed-in account, in memory: orgs (namespaces),
/// subgroups, contexts and membership, plus a handler that answers contract
/// calls with the return value's JSON bytes. Same idea as MeroKitTestSupport's
/// `InMemoryAppBackend` + `RecordingInstanceContract`, without linking test
/// support into the app.
final class DemoBackend: MeroInstanceBackend, InstanceContract, @unchecked Sendable {
    typealias Handler = @Sendable (DemoCall) throws -> Data

    let account: String
    let applicationId: String
    private let handler: Handler
    private let latency: Duration
    private let lock = NSLock()
    private var namespaces: [Organization]
    private var subgroups: [String: [Team]]
    private var members: Set<String>
    private var next = 0

    init(
        account: String, applicationId: String, namespaces: [Organization], subgroups: [String: [Team]],
        members: Set<String>, latency: Duration = .milliseconds(120), handler: @escaping Handler
    ) {
        self.account = account
        self.applicationId = applicationId
        self.namespaces = namespaces
        self.subgroups = subgroups
        self.members = members
        self.latency = latency
        self.handler = handler
    }

    // MARK: MeroInstanceBackend

    var contract: any InstanceContract { self }
    var hasRelay: Bool { true }
    var canSubscribe: Bool { true }

    func listOrganizations() async throws -> [Organization] {
        try await pause()
        return locked { namespaces }
    }

    func listTeams(orgId: String) async throws -> [Team] {
        try await pause()
        return locked { subgroups[orgId] ?? [] }
    }

    func listInstances(groupId: String) async throws -> [String] {
        locked { subgroups.values.joined().first { $0.groupId == groupId }?.instanceIds ?? [] }
    }

    func isMember(instanceId: String) async throws -> Bool { locked { members.contains(instanceId) } }

    func joinInstance(instanceId: String) async throws {
        try await pause()
        locked { _ = members.insert(instanceId) }
    }

    func foundOrganization(name: String) async throws -> AppFoundedOrganization {
        try await pause()
        return locked {
            let id = mint()
            namespaces.append(Organization(id: id, name: name, applicationId: applicationId, memberCount: 1))
            return AppFoundedOrganization(orgId: id, haEnabled: true)
        }
    }

    func createTeam(orgId: String, name: String, isPublic: Bool) async throws -> String {
        locked {
            let id = mint()
            subgroups[orgId, default: []].append(Team(groupId: id, name: name, instanceIds: []))
            return id
        }
    }

    func createInstance(groupId: String, applicationId: String, name: String, initArgs: JSONValue) async throws -> String {
        locked {
            let id = mint()
            if subgroups[groupId] != nil {
                // An app instance directly in the org (how forums are made on 1.0): kept as a
                // one-instance entry so the demo's forum list reads it back.
                subgroups[groupId]?.append(Team(groupId: id, name: name, instanceIds: [id]))
                members.insert(id)
                return id
            }
            for (namespace, list) in subgroups {
                guard let index = list.firstIndex(where: { $0.groupId == groupId }) else { continue }
                let old = list[index]
                subgroups[namespace]?[index] = Team(groupId: old.groupId, name: old.name, instanceIds: old.instanceIds + [id])
            }
            members.insert(id)
            return id
        }
    }

    /// The forums of a space: each demo forum's app instance, under the forum's name.
    func listInstanceEntries(groupId: String) async throws -> [AppInstanceEntry] {
        try await pause()
        return locked {
            (subgroups[groupId] ?? []).compactMap { group in
                group.instanceIds.first.map { AppInstanceEntry(id: $0, name: group.name) }
            }
        }
    }

    func createInvitation(orgId: String) async throws -> OrgInvitation {
        try await pause()
        return OrgInvitation(orgId: orgId, token: "inv_demo" + String(orgId.prefix(12)))
    }

    func joinOrganization(orgId: String, invitation: OrgInvitation) async throws -> AppJoinedOrganization {
        try await pause()
        locked {
            if !namespaces.contains(where: { $0.id == orgId }) {
                namespaces.append(Organization(id: orgId, name: nil, applicationId: applicationId))
            }
        }
        return AppJoinedOrganization(orgId: orgId, published: true, nodeURL: "https://node.demo")
    }

    /// Open, never yields: every screen reloads after its own writes, so nothing needs pushing.
    func events(instanceId: String) -> AsyncThrowingStream<AppInstanceEvent, Error> {
        AsyncThrowingStream { _ in }
    }

    // MARK: InstanceContract

    func query(instanceId: String, method: String, args: JSONValue) async throws -> JSONValue? {
        let data = try await call(instanceId, method, CanonicalJSON.data(args), write: false)
        return try JSONDecoder().decode(JSONValue.self, from: data)
    }

    func execute(instanceId: String, method: String, args: JSONValue) async throws -> JSONValue? {
        let data = try await call(instanceId, method, CanonicalJSON.data(args), write: true)
        return try JSONDecoder().decode(JSONValue.self, from: data)
    }

    func query(instanceId: String, method: String, argsJSON: Data) async throws -> Data {
        try await call(instanceId, method, argsJSON, write: false)
    }

    func execute(instanceId: String, method: String, argsJSON: Data) async throws -> Data {
        try await call(instanceId, method, argsJSON, write: true)
    }

    private func call(_ instanceId: String, _ method: String, _ argsJSON: Data, write: Bool) async throws -> Data {
        try await pause()
        let args = (try? JSONSerialization.jsonObject(with: argsJSON.isEmpty ? Data("{}".utf8) : argsJSON)) as? [String: Any]
        return try handler(DemoCall(instanceId: instanceId, method: method, args: args ?? [:], isWrite: write))
    }

    // MARK: Plumbing

    private func pause() async throws { try await Task.sleep(for: latency) }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    private func mint() -> String {
        next += 1
        let digits = String(next, radix: 16)
        return "d0" + String(repeating: "0", count: 62 - digits.count) + digits
    }
}

/// The JSON bytes of a return value, for a ``DemoBackend`` handler.
enum DemoReply {
    static let null = Data("null".utf8)

    static func json<T: Encodable>(_ value: T) throws -> Data { try JSONEncoder().encode(value) }
}

/// Stable 64-hex ids from names, so fixtures read like real accounts and contexts.
enum DemoIds {
    static func hex(_ seed: String) -> String {
        var out = ""
        var state: UInt64 = 1469598103934665603
        for byte in seed.utf8 { state = (state ^ UInt64(byte)) &* 1099511628211 }
        while out.count < 64 {
            state = state &* 6364136223846793005 &+ 1442695040888963407
            out += String(format: "%016llx", state)
        }
        return String(out.prefix(64))
    }

    /// A contract timestamp (nanoseconds since 1970) `seconds` before now.
    static func stamp(ago seconds: TimeInterval, from now: Date = Date()) -> UInt64 {
        UInt64((now.timeIntervalSince1970 - seconds) * 1_000_000_000)
    }
}
#endif
