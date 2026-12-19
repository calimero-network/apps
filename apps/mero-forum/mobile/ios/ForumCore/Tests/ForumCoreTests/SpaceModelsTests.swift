import Foundation
import MeroKit
import MeroKitTestSupport
import XCTest

@testable import ForumCore

@MainActor
final class SpacesModelTests: XCTestCase {
    func testLoadsSpacesByName() async {
        let (backend, _) = makeBackend()
        backend.organizations = [
            Organization(id: "2", name: "zeta", applicationId: "app"),
            Organization(id: "1", name: "Alpha", applicationId: "app"),
        ]
        let model = SpacesModel(backend: backend)
        await model.load()
        XCTAssertEqual(model.phase, .loaded)
        XCTAssertEqual(model.spaces.map(\.id), ["1", "2"])
    }

    func testCreateFoundsANamespace() async throws {
        let (backend, _) = makeBackend()
        let model = SpacesModel(backend: backend)
        let space = try await model.create(name: "  Design  ")
        XCTAssertEqual(space.name, "Design")
        XCTAssertTrue(backend.log.contains("foundOrganization Design"))
        XCTAssertEqual(model.spaces.count, 1)
    }

    func testCreateNeedsAName() async {
        let (backend, _) = makeBackend()
        let model = SpacesModel(backend: backend)
        do {
            try await model.create(name: " ")
            XCTFail("expected a refusal")
        } catch {
            XCTAssertEqual(error as? ForumModelError, .message("Give the space a name."))
        }
        XCTAssertTrue(backend.log.isEmpty)
    }

    func testAFailedFirstLoadSaysWhy() async {
        let (backend, _) = makeBackend()
        backend.failure = URLError(.notConnectedToInternet)
        let model = SpacesModel(backend: backend)
        await model.load()
        XCTAssertEqual(model.phase, .failed("You're offline. Check your connection and try again."))
    }
}

@MainActor
final class ForumsModelTests: XCTestCase {
    private func model(_ backend: InMemoryAppBackend) -> ForumsModel {
        ForumsModel(backend: backend, orgId: ns, spaceName: "Design", applicationId: backend.applicationId)
    }

    func testListsTheAppInstancesInTheSpace() async {
        let (backend, _) = makeBackend()
        backend.rootInstances = [ns: ["c2", "c1", "c3"]]
        backend.instanceNames = ["c1": "General", "c2": "Random"]
        let forums = model(backend)
        await forums.load()
        XCTAssertEqual(forums.forums.map(\.name), ["Forum c3", "General", "Random"])
        XCTAssertEqual(forums.forums.first { $0.name == "General" }?.instanceId, "c1")
        XCTAssertTrue(forums.forums.allSatisfy(\.joined), "every member of the org reaches its instances")
    }

    func testCreateMakesAnAppInstanceInTheOrgWithNoInitArgs() async throws {
        let (backend, _) = makeBackend()
        let forums = model(backend)
        let ref = try await forums.create(name: "General")
        XCTAssertEqual(ref.forumName, "General")
        XCTAssertEqual(ref.forumId, ref.instanceId, "a forum is its app instance")
        XCTAssertEqual(backend.rootInstances[ns], [ref.instanceId], "directly in the org, in no team")
        XCTAssertTrue(backend.publicTeams.isEmpty)
        XCTAssertEqual(backend.initArgs[ref.instanceId], .object([:]))
    }

    func testEnterOpensWithoutJoining() async throws {
        let (backend, _) = makeBackend()
        let ref = try await model(backend).enter(ForumRow(id: "c1", name: "General", instanceId: "c1", joined: true))
        XCTAssertEqual(ref.instanceId, "c1")
        XCTAssertFalse(backend.log.contains { $0.hasPrefix("joinInstance") })
    }

    func testInvitesParseBack() async throws {
        let (backend, _) = makeBackend()
        let forums = model(backend)
        let spaceLink = try await forums.spaceInvite()
        let space = try XCTUnwrap(ForumInvitation.parse(spaceLink))
        XCTAssertEqual(space.kind, .space)
        XCTAssertEqual(space.spaceName, "Design")
        let forumLink = try await forums.forumInvite(ForumRow(id: "g1", name: "General", instanceId: "c1", joined: true))
        let forum = try XCTUnwrap(ForumInvitation.parse(forumLink))
        XCTAssertEqual(forum.kind, .forum)
        XCTAssertEqual(forum.instanceId, "c1")
        XCTAssertEqual(forum.orgId, ns)
    }
}

@MainActor
final class InvitationModelTests: XCTestCase {
    func testRejectsALinkThatIsNotAnInvitation() {
        let model = InvitationModel()
        XCTAssertFalse(model.open("https://example.com"))
        XCTAssertEqual(model.stage, .failed("This isn't a Hyperfeed Forum invitation. Check the link and try again."))
    }

    func testJoinsASpace() async throws {
        let (backend, _) = makeBackend()
        backend.hasRelay = false
        let link = try ForumInvitation(invitation: InMemoryAppBackend.invitation(orgId: ns), spaceName: "Design").link()
        let model = InvitationModel()
        XCTAssertTrue(model.open(link))
        XCTAssertEqual(model.stage, .confirm(title: "Design", isForum: false))
        var joined = false
        await model.accept(backend: { backend }, didJoin: { joined = true })
        XCTAssertTrue(joined)
        XCTAssertTrue(backend.hasRelay)
        XCTAssertEqual(model.stage, .joined(InvitationDestination(orgId: ns, spaceName: "Design", forum: nil)))
    }

    func testAForumInviteLandsInTheForum() async throws {
        let (backend, _) = makeBackend()
        let link = try ForumInvitation(
            invitation: InMemoryAppBackend.invitation(orgId: ns), kind: .forum, spaceName: "Design",
            forumId: "g1", forumName: "General", instanceId: "c1"
        ).link()
        let model = InvitationModel(forumAttempts: 1, forumRetryDelay: .zero)
        model.open(link)
        await model.accept(backend: { backend }, didJoin: {})
        guard case .joined(let destination) = model.stage else { return XCTFail("not joined: \(model.stage)") }
        XCTAssertEqual(destination.forum?.instanceId, "c1")
        XCTAssertTrue(backend.log.contains("joinInstance c1"))
    }

    func testAFailedJoinSaysWhy() async throws {
        let (backend, _) = makeBackend()
        backend.failure = URLError(.timedOut)
        let model = InvitationModel()
        model.open(try ForumInvitation(invitation: InMemoryAppBackend.invitation(orgId: ns)).token())
        await model.accept(backend: { backend }, didJoin: {})
        XCTAssertEqual(model.stage, .failed("Your cluster took too long to answer. Try again."))
    }
}
