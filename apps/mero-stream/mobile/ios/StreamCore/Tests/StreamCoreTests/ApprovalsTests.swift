import Foundation
import MeroKit
import XCTest
@testable import StreamCore

@MainActor
final class ApprovalsTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    /// A report as `GET /auth/apps` answers it: one unapproved release, one app with a newer version.
    private func pending(scope: String = #"{"kind":"account"}"#, releasesHeldBy: String = "owner") throws
        -> PendingApprovals
    {
        let governance = #"{"releases":"\#(releasesHeldBy)","appUpgrades":"owner","outbound":"owner"}"#
        let report = try decode(
            AppsReport.self,
            """
            {"scope":\(scope),"governance":\(governance),"approvedReleases":["2.3.109"],
             "clusterReleases":[{"release":"2.3.110","nodes":3,"approved":false},{"release":"2.3.109","nodes":3,"approved":true}],
             "items":[{"app":"app1","group":1,"scope":\(scope),"bundle":"b","package":{"package":"com.calimero.mero-stream","version":"1.0.0"},
               "upgradesHeldBy":"owner","replicas":[],"name":"Crate kit","availableVersions":["1.1.0"]}]}
            """)
        let rules = try decode(
            ReleaseRules.self,
            #"{"governance":\#(governance),"deadlines":[{"version":"2.3.110","after":"2026-11-30T00:00:00Z","afterSecs":1796000000}]}"#)
        return pendingApprovalsFrom(report, rules: rules, now: 0)
    }

    func testTheAccountsDecisionsBecomeItems() throws {
        let items = ApprovalItem.from(try pending())
        XCTAssertEqual(
            items,
            [
                .release(scope: .account, version: "2.3.110", deadline: "2026-11-30T00:00:00Z"),
                .upgrade(app: "app1", name: "Crate kit", from: "1.0.0", to: "1.1.0"),
            ])
        XCTAssertEqual(items[1].title, "Upgrade Crate kit to 1.1.0")
        XCTAssertEqual(
            items[0].request(returnTo: "mero-stream://enrol"),
            .release(scope: .account, version: "2.3.110", returnTo: "mero-stream://enrol"))
    }

    func testAnOperatorsDecisionIsNotTheAccounts() throws {
        let items = ApprovalItem.from(try pending(releasesHeldBy: "operator"))
        XCTAssertEqual(items.map(\.id), ["upgrade:app1:1.1.0"])
    }

    func testApprovingOpensTheConsentPageThenRereads() async throws {
        let account = try pending()
        let org = try pending(scope: #"{"kind":"org","org":"org1"}"#)
        var loads: [String?] = []
        var asked: [ConsentRequest] = []
        let approved = try decode(ConsentResult.self, #"{"requestId":"r1","kind":"release","status":"approved"}"#)
        let model = ApprovalsModel(
            load: { scope in
                loads.append(scope)
                if scope == "denied" { throw URLError(.userAuthenticationRequired) }
                return scope == nil ? account : org
            },
            consent: { build, confirm in
                asked.append(build("mero-stream://enrol"))
                let started = try JSONDecoder().decode(
                    ConsentStarted.self, from: Data(#"{"requestId":"r1","url":"https://n/consent/r1","expiresAt":0,"code":"ABC-DEF"}"#.utf8))
                return await confirm(started) ? approved : nil
            })
        await model.refresh(orgs: ["org1", "denied"])
        XCTAssertEqual(loads, [nil, "org1", "denied"])
        // The account's release, its upgrade, and the org's release (the same upgrade only once).
        XCTAssertEqual(model.items.count, 3)
        let first = model.items[0]
        let approving = Task { await model.approve(first) }
        // The code shows before the page opens; the person goes on.
        for _ in 0..<200 where model.confirmation == nil { await Task.yield() }
        XCTAssertEqual(model.confirmation?.code, "ABC-DEF")
        model.answerConfirmation(true)
        await approving.value
        XCTAssertNil(model.confirmation)
        XCTAssertEqual(asked, [.release(scope: .account, version: "2.3.110", returnTo: "mero-stream://enrol")])
        XCTAssertEqual(model.message, "Approved.")
        XCTAssertNil(model.busy)
        XCTAssertEqual(loads.count, 6)
    }

    func testDecliningTheCodeOpensNothing() async throws {
        let account = try pending()
        let model = ApprovalsModel(
            load: { _ in account },
            consent: { _, confirm in
                let started = try JSONDecoder().decode(
                    ConsentStarted.self, from: Data(#"{"requestId":"r2","url":"https://n/consent/r2","expiresAt":0}"#.utf8))
                let opened = await confirm(started)
                XCTAssertFalse(opened)
                return nil
            })
        await model.refresh()
        let approving = Task { await model.approve(model.items[0]) }
        for _ in 0..<200 where model.confirmation == nil { await Task.yield() }
        // A node that sent no code: the app derives it from the request id, as the page does.
        XCTAssertEqual(model.confirmation?.code, confirmationCode("r2"))
        model.answerConfirmation(false)
        await approving.value
        XCTAssertEqual(model.message, "Not opened. Nothing changed.")
    }
}
