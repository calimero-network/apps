import Foundation
import MeroKit
import XCTest

/// One contract call a test double saw.
struct RecordedContractCall: Equatable, Sendable {
    enum Path: String, Sendable {
        case query
        case execute
    }

    let path: Path
    let instanceId: String
    let method: String
    let args: JSONValue
}

/// A ``ChatContract`` that records every call and answers from a handler.
final class RecordingChatContract: ChatContract, @unchecked Sendable {
    typealias Handler = @Sendable (RecordedContractCall) throws -> JSONValue?

    private let lock = NSLock()
    private var recorded: [RecordedContractCall] = []
    private var handler: Handler

    init(handler: @escaping Handler = { _ in .null }) {
        self.handler = handler
    }

    var calls: [RecordedContractCall] {
        lock.lock()
        defer { lock.unlock() }
        return recorded
    }

    func setHandler(_ handler: @escaping Handler) {
        lock.lock()
        defer { lock.unlock() }
        self.handler = handler
    }

    func calls(_ method: String) -> [RecordedContractCall] {
        calls.filter { $0.method == method }
    }

    func query(instanceId: String, method: String, args: JSONValue) async throws -> JSONValue? {
        try record(RecordedContractCall(path: .query, instanceId: instanceId, method: method, args: args))
    }

    func execute(instanceId: String, method: String, args: JSONValue) async throws -> JSONValue? {
        try record(RecordedContractCall(path: .execute, instanceId: instanceId, method: method, args: args))
    }

    private func record(_ call: RecordedContractCall) throws -> JSONValue? {
        lock.lock()
        recorded.append(call)
        let current = handler
        lock.unlock()
        return try current(call)
    }
}

/// A ``ChatBackend`` whose admin side is scripted and whose contract is a
/// ``RecordingChatContract``.
final class FakeChatBackend: ChatBackend, @unchecked Sendable {
    let account: String
    let recording: RecordingChatContract
    var contract: any ChatContract { recording }
    var hasRelay = true
    var canSubscribe = false

    var workspaces: [Workspace] = []
    var groups: [String: [ChannelGroupListing]] = [:]
    var members: Set<String> = []
    var founded = FoundedWorkspace(orgId: String(repeating: "ab", count: 32), haEnabled: true, haError: nil)
    var joinResult = JoinedWorkspace(published: true, nodeURL: "https://node.test")
    var failure: Error?
    var liveEvents: [ChatLiveEvent] = []

    private(set) var log: [String] = []
    private(set) var createdContextInitArgs: [JSONValue] = []
    private(set) var joinedNamespaces: [String] = []
    /// Blobs uploaded, by id, and the context each went to.
    private(set) var blobs: [String: (instanceId: String, data: Data)] = [:]
    var blobFailure: Error?
    private var nextGroup = 0

    init(account: String = ChatFixtures.account, contract: RecordingChatContract = RecordingChatContract()) {
        self.account = account
        self.recording = contract
    }

    private func check(_ entry: String) throws {
        log.append(entry)
        if let failure { throw failure }
    }

    func listWorkspaces() async throws -> [Workspace] {
        try check("listWorkspaces")
        return workspaces
    }

    func listChannelGroups(orgId: String) async throws -> [ChannelGroupListing] {
        try check("listChannelGroups \(orgId)")
        return groups[orgId] ?? []
    }

    func isMember(instanceId: String) async throws -> Bool {
        members.contains(instanceId)
    }

    func joinChannel(instanceId: String) async throws {
        try check("joinChannel \(instanceId)")
        members.insert(instanceId)
    }

    func foundWorkspace(name: String) async throws -> FoundedWorkspace {
        try check("foundWorkspace \(name)")
        return founded
    }

    func createChannelGroup(orgId: String, name: String, isPublic: Bool) async throws -> String {
        try check("createChannelGroup \(orgId) \(name) \(isPublic ? "open" : "restricted")")
        nextGroup += 1
        return "group-\(nextGroup)"
    }

    func createInstance(
        groupId: String, applicationId: String, name: String, initArgs: JSONValue
    ) async throws -> String {
        try check("createInstance \(groupId) \(applicationId) \(name)")
        createdContextInitArgs.append(initArgs)
        return "ctx-\(groupId)"
    }

    func createInvitation(orgId: String) async throws -> OrgInvitation {
        try check("createInvitation \(orgId)")
        return ChatFixtures.orgInvitation
    }

    func joinWorkspace(orgId: String, invitation: OrgInvitation) async throws -> JoinedWorkspace {
        try check("joinWorkspace \(orgId)")
        joinedNamespaces.append(orgId)
        return joinResult
    }

    func uploadBlob(instanceId: String, data: Data) async throws -> String {
        try check("uploadBlob \(instanceId) \(data.count)")
        if let blobFailure { throw blobFailure }
        let id = String(format: "%064x", blobs.count + 1)
        blobs[id] = (instanceId, data)
        return id
    }

    func downloadBlob(blobId: String, instanceId: String) async throws -> Data {
        try check("downloadBlob \(blobId) \(instanceId)")
        guard let stored = blobs[blobId] else { throw ChatError.invalidInput("no blob \(blobId)") }
        return stored.data
    }

    func events(instanceId: String) -> AsyncThrowingStream<ChatLiveEvent, Error> {
        let events = liveEvents
        return AsyncThrowingStream { continuation in
            for event in events { continuation.yield(event) }
            continuation.finish()
        }
    }
}

extension JSONValue {
    /// Parse a JSON literal in a test.
    static func parse(_ json: String, file: StaticString = #filePath, line: UInt = #line) -> JSONValue {
        do {
            return try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
        } catch {
            XCTFail("bad JSON fixture: \(error)", file: file, line: line)
            return .null
        }
    }
}
