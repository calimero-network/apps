import Foundation
import MeroKit
import XCTest
@testable import KombatCore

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
             "items":[{"app":"app1","group":1,"scope":\(scope),"bundle":"b","package":{"package":"com.calimero.app","version":"1.0.0"},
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
            items[0].request(returnTo: "mero-kombat://enrol"),
            .release(scope: .account, version: "2.3.110", returnTo: "mero-kombat://enrol"))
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
            consent: { build, _ in
                asked.append(build("mero-kombat://enrol"))
                return approved
            })
        await model.refresh(orgs: ["org1", "denied"])
        XCTAssertEqual(loads, [nil, "org1", "denied"])
        // The account's release, its upgrade, and the org's release (the same upgrade only once).
        XCTAssertEqual(model.items.count, 3)
        await model.approve(model.items[0])
        XCTAssertEqual(asked, [.release(scope: .account, version: "2.3.110", returnTo: "mero-kombat://enrol")])
        XCTAssertEqual(model.message, "Approved.")
        XCTAssertNil(model.busy)
        XCTAssertEqual(loads.count, 6)
    }

    func testTheCodeIsShownFirstAndCancellingOpensNothing() async throws {
        let account = try pending()
        var opened = 0
        let model = ApprovalsModel(
            load: { _ in account },
            consent: { _, confirm in
                guard await confirm("ABC-DEF") else { return nil }
                opened += 1
                return nil
            })
        await model.refresh()
        let item = model.items[0]
        let task = Task { await model.approve(item) }
        while model.confirmationCode == nil { await Task.yield() }
        XCTAssertEqual(model.confirmationCode, "ABC-DEF")
        model.answerConfirmation(false)
        await task.value
        XCTAssertEqual(opened, 0)
        XCTAssertEqual(model.message, "Cancelled. Nothing was approved.")
        XCTAssertNil(model.confirmationCode)
    }
}
