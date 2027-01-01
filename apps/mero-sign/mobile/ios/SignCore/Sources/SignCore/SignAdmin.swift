import Foundation
import MeroKit

/// One app instance of Hyperfeed Sign the account reaches: an agreement or the
/// account's signature library.
public struct SignInstance: Hashable, Sendable {
    public let appId: String
    public let name: String
    /// The account that created it.
    public let owner: String
    /// The organization it is in.
    public let org: String?

    public init(appId: String, name: String, owner: String, org: String?) {
        self.appId = appId
        self.name = name
        self.owner = owner
        self.org = org
    }
}

/// What Hyperfeed Sign needs beyond ``MeroInstanceBackend``'s screens, from the signed-in
/// ``CalimeroClient``, the same calls the web makes (`app/src/lib/agreements.ts`):
///
/// - files: a document's PDF, the signature images
///   (the contract's `addFile` with the bytes as the call's body, which
///   answers the 64-hex id the contract stores; read back with its
///   `fileContent` stream view);
/// - this app's instances (`GET /apps?package=`) and creating the library
///   (`POST /apps`, with no grants);
/// - member names (the org's member metadata).
///
/// The app uses ``ClientSignAdmin``; tests use a fake.
public protocol SignAdmin: Sendable {
    /// Send bytes to an app instance (`addFile`); returns the file's id as 64 lowercase hex.
    /// The node keeps them once a contract method names the id.
    func uploadBlob(_ data: Data, contentType: String, contextId: String) async throws -> String
    /// A file's bytes, streamed by the instance that holds it (`fileContent`).
    func getBlob(_ blobId: String, contextId: String) async throws -> Data
    /// Hyperfeed Sign's instances the account reaches.
    func instances() async throws -> [SignInstance]
    /// The ids of the organizations the account owns.
    func ownedOrgs() async throws -> Set<String>
    /// Create an instance of Hyperfeed Sign named `name` in `org` that only the account reaches. Without
    /// `org` the node uses the account's only organization, or makes one. Returns its app id.
    func createPrivateInstance(name: String, org: String?) async throws -> String
    /// The name a member set for themselves in an organization (its member metadata).
    func memberName(namespaceId: String, account: String) async throws -> String?
}

/// ``SignAdmin`` over the signed-in ``CalimeroClient`` (blobs, instances) and
/// the account's ``MeroInstanceBackend`` (member names).
public struct ClientSignAdmin: SignAdmin {
    public let backend: any MeroInstanceBackend
    public let client: CalimeroClient?
    /// The app's package, or a bundle hash on a development cluster.
    public let applicationId: String

    public init(backend: any MeroInstanceBackend, client: CalimeroClient?, applicationId: String = SignConstants.packageName) {
        self.backend = backend
        self.client = client
        self.applicationId = applicationId
    }

    private func signedIn() throws -> CalimeroClient {
        guard let client else { throw SignModelError.message("You're signed out. Sign in again and retry.") }
        return client
    }

    private var isBundle: Bool { Hex.is32(applicationId) }

    public func uploadBlob(_ data: Data, contentType: String, contextId: String) async throws -> String {
        // The body travels as `application/octet-stream`; the contract keeps no type.
        let answer = try await signedIn().callWithBody(app: contextId, method: "addFile", data: data)
        let id = SignIds.blobHex(answer.result?.stringValue ?? "")
        guard !id.isEmpty else { throw SignModelError.message("Your cluster returned a file id this app can't use.") }
        return id
    }

    public func getBlob(_ blobId: String, contextId: String) async throws -> Data {
        let stream = try await signedIn().viewStream(
            app: contextId, method: "fileContent", args: ["blobId": .string(blobId)])
        var out = Data()
        for try await chunk in stream.bytes { out.append(chunk) }
        return out
    }

    public func instances() async throws -> [SignInstance] {
        let client = try signedIn()
        let bundle: String? = isBundle ? applicationId : nil
        let package: String? = isBundle ? nil : applicationId
        let listed = try await allPages { page in
            let answer = try await client.apps.list(package: package, bundle: bundle, cursor: page.cursor)
            return (items: answer.items, next: answer.next)
        }
        let apps = try MeroJSON.decode([AppInfo].self, from: MeroJSON.encode(listed))
        return apps.map { SignInstance(appId: $0.appId, name: $0.name, owner: $0.owner, org: $0.org) }
    }

    public func ownedOrgs() async throws -> Set<String> {
        let orgs = try await signedIn().auth.me().orgs
        return Set(orgs.filter { $0.role == .owner }.map(\.orgId))
    }

    public func createPrivateInstance(name: String, org: String?) async throws -> String {
        let client = try signedIn()
        let bundle: String? = isBundle ? applicationId : nil
        let package: String? = isBundle ? nil : applicationId
        // No grant: nobody else in the organization reaches it.
        return try await client.apps.create(name: name, bundle: bundle, package: package, org: org, grants: []).appId
    }

    public func memberName(namespaceId: String, account: String) async throws -> String? {
        try await backend.listMembers(groupId: namespaceId).first { SignIds.same($0.identity, account) }?.name
    }
}
