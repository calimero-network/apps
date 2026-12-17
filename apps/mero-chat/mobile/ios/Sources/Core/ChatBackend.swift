import Foundation
import MeroKit

/// Everything the chat screens need from a signed-in account on a Calimero
/// 1.0 cluster. In 1.0 words a workspace is an **org**, a channel-group is a
/// **team** in it and a channel is an **app instance** of chat in that team.
///
/// ``CloudChatBackend`` is the real one. Tests substitute a fake.
protocol ChatBackend: Sendable {
    /// The account, 64 hex.
    var account: String { get }
    /// The contract in an app instance: `/views` for reads, `/intents` for writes.
    var contract: any ChatContract { get }
    /// Whether the account is connected to its cluster (always, once signed in on 1.0).
    var hasRelay: Bool { get }
    /// Whether ``events(instanceId:)`` streams (sealed SSE); when not, the channel screen polls.
    var canSubscribe: Bool { get }

    /// The orgs this account is in that run chat.
    func listWorkspaces() async throws -> [Workspace]
    /// The channel-groups (teams) of an org and the app instances in each.
    func listChannelGroups(orgId: String) async throws -> [ChannelGroupListing]
    /// Whether the account can reach the app instance (its calls work).
    func isMember(instanceId: String) async throws -> Bool
    /// Join an open channel: open teams inherit org membership, so this checks it is reachable.
    func joinChannel(instanceId: String) async throws

    /// Found an org for chat, named `name`.
    func foundWorkspace(name: String) async throws -> FoundedWorkspace
    /// Create a channel's team in the org (`join: everyone`, or `invite` when private).
    func createChannelGroup(orgId: String, name: String, isPublic: Bool) async throws -> String
    /// Create the channel's app instance in team `groupId` (`POST /apps`).
    func createInstance(groupId: String, applicationId: String, name: String, initArgs: JSONValue) async throws -> String

    /// Mint an invite token to an org (`POST /orgs/{org}/invites`).
    func createInvitation(orgId: String) async throws -> OrgInvitation
    /// Redeem an invitation (`POST /invites/{token}/redeem`).
    func joinWorkspace(orgId: String, invitation: OrgInvitation) async throws -> JoinedWorkspace

    /// Live events for one app instance.
    func events(instanceId: String) -> AsyncThrowingStream<ChatLiveEvent, Error>

    /// Store `data` as a file of the app instance `instanceId` (an attachment or an avatar); its id.
    func uploadBlob(instanceId: String, data: Data) async throws -> String
    /// A file's bytes, read through the app instance `instanceId`.
    func downloadBlob(blobId: String, instanceId: String) async throws -> Data
}

/// The bytes of a chat app instance's files: the contract keeps them itself
/// (core `1.0.0-rc.41`). `uploadFile` takes them as a call's byte body (at most
/// 16 MiB) and answers the file's id; `downloadFile` streams them back.
protocol ChatFiles: Sendable {
    func upload(instanceId: String, data: Data) async throws -> String
    func download(blobId: String, instanceId: String) async throws -> Data
}

/// ``ChatFiles`` over a signed-in `CalimeroClient` (`callWithBody` / `viewStream`).
struct ClientChatFiles: ChatFiles {
    let client: CalimeroClient

    func upload(instanceId: String, data: Data) async throws -> String {
        let answer = try await client.callWithBody(app: instanceId, method: "uploadFile", data: data)
        guard let id = answer.result?["blobId"]?.stringValue, !id.isEmpty else {
            throw ChatError.invalidInput("uploadFile answered no file id")
        }
        return id
    }

    func download(blobId: String, instanceId: String) async throws -> Data {
        let stream = try await client.viewStream(
            app: instanceId, method: "downloadFile", args: ["blobId": .string(blobId)])
        var out = Data()
        for try await chunk in stream.bytes { out.append(chunk) }
        return out
    }
}

/// ``ChatBackend`` on MeroKit's app layer (`MeroInstanceBackend`; in the app
/// `MeroKitUI.CalimeroAppBackend` over a `CalimeroClient`, in tests `InMemoryAppBackend`):
///
/// - Contract calls: ``AppChatContract`` over the backend's `InstanceContract`
///   (`POST /apps/{app}/views` and `/intents`, sealed).
/// - Workspaces: `listOrganizations` / `foundOrganization` (orgs whose metadata names chat).
/// - Channel-groups: `listTeams` (teams and their app instances); a team
///   that only admits by invitation is a private channel (``privateTeams``).
/// - Invitations: org invite tokens, redeemed at `POST /invites/{token}/redeem`.
/// - Live updates: `events(instanceId:)` (`GET /apps/{app}/events`, sealed SSE).
/// - Attachments and avatars: ``ChatFiles`` (the contract's `uploadFile` /
///   `downloadFile`); none without a client, as in tests over `InMemoryAppBackend`.
struct CloudChatBackend: ChatBackend {
    let app: any MeroInstanceBackend
    let files: (any ChatFiles)?
    /// The ids of an org's teams that only admit by invitation (private
    /// channels), as `{org}/{team}` group ids. The app reads them from `GET /orgs/{org}`; `nil` treats
    /// every channel as open.
    let privateTeams: (@Sendable (_ orgId: String) async -> Set<String>)?

    init(
        app: any MeroInstanceBackend, files: (any ChatFiles)? = nil,
        privateTeams: (@Sendable (_ orgId: String) async -> Set<String>)? = nil
    ) {
        self.app = app
        self.files = files
        self.privateTeams = privateTeams
    }

    var account: String { app.account }
    var contract: any ChatContract { ComponentChatContract(inner: AppChatContract(inner: app.contract)) }
    var hasRelay: Bool { app.hasRelay }
    var canSubscribe: Bool { app.canSubscribe }

    func listWorkspaces() async throws -> [Workspace] {
        try await app.listOrganizations().map {
            Workspace(id: $0.id, name: $0.name ?? ChatIdentity.short($0.id), applicationId: $0.applicationId)
        }
    }

    /// The org's own instances (open channels and DMs, as the web makes
    /// them), each as a listing of its own, then its teams (private channels).
    func listChannelGroups(orgId: String) async throws -> [ChannelGroupListing] {
        let own = try await app.listInstanceEntries(groupId: orgId).map {
            ChannelGroupListing(groupId: orgId, name: $0.name, instanceIds: [$0.id])
        }
        let subgroups = try await app.listTeams(orgId: orgId)
        let restricted = await privateTeams?(orgId) ?? []
        return own
            + subgroups.map {
                ChannelGroupListing(
                    groupId: $0.groupId, name: $0.name, instanceIds: $0.instanceIds,
                    isPrivate: restricted.contains($0.groupId))
            }
    }

    func isMember(instanceId: String) async throws -> Bool {
        try await app.isMember(instanceId: instanceId)
    }

    func joinChannel(instanceId: String) async throws {
        try await app.joinInstance(instanceId: instanceId)
    }

    func foundWorkspace(name: String) async throws -> FoundedWorkspace {
        let founded = try await app.foundOrganization(name: name)
        return FoundedWorkspace(orgId: founded.orgId, haEnabled: founded.haEnabled, haError: founded.haError)
    }

    func createChannelGroup(orgId: String, name: String, isPublic: Bool) async throws -> String {
        try await app.createTeam(orgId: orgId, name: name, isPublic: isPublic)
    }

    func createInstance(groupId: String, applicationId: String, name: String, initArgs: JSONValue) async throws -> String {
        try await app.createInstance(groupId: groupId, applicationId: applicationId, name: name, initArgs: initArgs)
    }

    func createInvitation(orgId: String) async throws -> OrgInvitation {
        try await app.createInvitation(orgId: orgId)
    }

    func joinWorkspace(orgId: String, invitation: OrgInvitation) async throws -> JoinedWorkspace {
        let joined = try await app.joinOrganization(orgId: orgId, invitation: invitation)
        return JoinedWorkspace(orgId: joined.orgId, published: joined.published, nodeURL: joined.nodeURL)
    }

    func uploadBlob(instanceId: String, data: Data) async throws -> String {
        guard let files else { throw MeroInstanceBackendUnsupported(method: "uploadFile") }
        return try await files.upload(instanceId: instanceId, data: data)
    }

    func downloadBlob(blobId: String, instanceId: String) async throws -> Data {
        guard let files else { throw MeroInstanceBackendUnsupported(method: "downloadFile") }
        return try await files.download(blobId: blobId, instanceId: instanceId)
    }

    func events(instanceId: String) -> AsyncThrowingStream<ChatLiveEvent, Error> {
        let upstream = app.events(instanceId: instanceId)
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    for try await event in upstream {
                        continuation.yield(ChatLiveEvent(instanceId: event.instanceId, kind: event.kind))
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
