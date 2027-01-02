import Foundation
import MeroKit
import XCTest

@testable import SignCore

/// The client against the contract's component ABI (`logic/res/abi.json`): every
/// method by its camelCase name, sent the right way (view or call), with exactly
/// the ABI's parameters but an unset `option` (left out), and a u64 as a decimal string.
final class ContractSurfaceTests: XCTestCase {
    /// The `option` parameters the calls below leave unset: the client leaves them out.
    static let unsetOptions: [String: Set<String>] = [
        "connectFeed": ["team"], "listDocuments": ["after"],
        "uploadDocument": ["signers", "embeddings", "extractedText", "chunks"],
    ]

    /// `methods` of the ABI, without `init`: name → parameter names.
    static let abi: [String: [String]] = [
        "addParticipant": ["userIdStr", "permission"],
        "addSigner": ["documentId", "userIdStr"],
        "connectFeed": ["feed", "code", "name", "team"],
        "createSignature": ["name", "blobIdStr", "dataSize"],
        "deleteDocument": ["documentId"],
        "deleteSignature": ["signatureId"],
        "disconnectFeed": [],
        "feedClosed": [],
        "getContextDetails": ["contextIdStr"],
        "getContextId": [],
        "getDocumentSignatures": ["documentId"],
        "getIdentityMapping": ["contextIdStr"],
        "getSharedIdentity": ["contextIdStr"],
        "getUserPermission": ["userIdStr"],
        "hasConsented": ["userIdStr", "documentId"],
        "isDefaultPrivateContext": [],
        "joinSharedContext": ["contextIdStr", "sharedIdentityStr", "contextName"],
        "leaveSharedContext": ["contextIdStr"],
        "listDocuments": ["after"],
        "listJoinedContexts": [],
        "listParticipants": [],
        "listSignatures": [],
        "listSignerChanges": ["documentId"],
        "markParticipantSigned": ["documentId"],
        "myFeed": [],
        "registerSelfAsParticipant": [],
        "removeParticipant": ["userIdStr"],
        "removeSigner": ["documentId", "userIdStr"],
        "resolvePrivateIdentity": ["sharedIdentityStr"],
        "searchDocumentByEmbedding": ["queryEmbedding", "documentId"],
        "setConsent": ["documentId"],
        "setParticipantPermission": ["userIdStr", "permission"],
        "setup": ["isPrivate", "contextName"],
        "signDocument": ["documentId", "hash", "marks"],
        "uploadDocument": ["name", "pdfBlobIdStr", "signers", "embeddings", "extractedText", "chunks"],
        "whoami": [],
    ]

    static let viewNames: Set<String> = [
        "getContextDetails", "getContextId", "getDocumentSignatures", "getIdentityMapping", "getSharedIdentity",
        "getUserPermission", "hasConsented", "isDefaultPrivateContext", "listDocuments", "listJoinedContexts",
        "listParticipants", "listSignatures", "listSignerChanges", "myFeed", "resolvePrivateIdentity", "searchDocumentByEmbedding",
        "whoami",
    ]

    /// Records each request and answers with a canned result.
    final class Recorder: MeroKit.InstanceContractCalling, @unchecked Sendable {
        var sent: [(method: String, view: Bool, args: [String: Any])] = []

        func query(method: String, argsJSON: Data) async throws -> Data {
            record(method, argsJSON, view: true)
            return Data(Self.answers[method, default: "null"].utf8)
        }

        func execute(method: String, argsJSON: Data) async throws -> Data {
            record(method, argsJSON, view: false)
            return Data(Self.answers[method, default: "null"].utf8)
        }

        private func record(_ method: String, _ args: Data, view: Bool) {
            sent.append((method, view, (try? JSONSerialization.jsonObject(with: args)) as? [String: Any] ?? [:]))
        }

        static let answers: [String: String] = [
            "createSignature": #""7""#,
            "getContextDetails": detailsJSON(),
            "getContextId": quoted(IDs.agreementContext),
            "getDocumentSignatures": "[]",
            "getIdentityMapping":
                #"{"privateIdentity":"a","sharedIdentity":"a","contextId":"c","createdAt":"1"}"#,
            "getSharedIdentity": quoted(IDs.me),
            "getUserPermission": #""Sign""#,
            "hasConsented": "false",
            "isDefaultPrivateContext": "true",
            "listDocuments": pageJSON(documentJSON(hash: "h")),
            "listJoinedContexts": "[]",
            "listParticipants": "[\(quoted(IDs.me))]",
            "listSignatures": "[]",
            "listSignerChanges": "[]",
            "resolvePrivateIdentity": "null",
            "searchDocumentByEmbedding": #""""#,
            "uploadDocument": #""doc_9""#,
            "whoami": quoted(IDs.me),
        ]
    }

    func testEveryMethodIsTheABIsNameWithItsParameters() async throws {
        let r = Recorder()
        let c = SignClient(contract: r)
        try await c.addParticipant(userIdStr: IDs.bob, permission: .sign)
        try await c.addSigner(documentId: "d", userIdStr: IDs.bob)
        try await c.connectFeed(feed: "f", code: "k", name: "Lease")
        _ = try await c.createSignature(name: "S", blobIdStr: IDs.blob, dataSize: 3)
        try await c.deleteDocument(documentId: "d")
        try await c.deleteSignature(signatureId: 7)
        try await c.disconnectFeed()
        try await c.feedClosed()
        _ = try await c.getContextDetails(contextIdStr: "c")
        _ = try await c.getContextId()
        _ = try await c.getDocumentSignatures(documentId: "d")
        _ = try await c.getIdentityMapping(contextIdStr: "c")
        _ = try await c.getSharedIdentity(contextIdStr: "c")
        _ = try await c.getUserPermission(userIdStr: IDs.me)
        _ = try await c.hasConsented(userIdStr: IDs.me, documentId: "d")
        _ = try await c.isDefaultPrivateContext()
        try await c.joinSharedContext(contextIdStr: "c", sharedIdentityStr: IDs.me, contextName: "n")
        try await c.leaveSharedContext(contextIdStr: "c")
        _ = try await c.listDocuments()
        _ = try await c.listJoinedContexts()
        _ = try await c.listParticipants()
        _ = try await c.listSignatures()
        _ = try await c.listSignerChanges(documentId: "d")
        try await c.markParticipantSigned(documentId: "d")
        _ = try await c.myFeed()
        try await c.registerSelfAsParticipant()
        try await c.removeParticipant(userIdStr: IDs.bob)
        try await c.removeSigner(documentId: "d", userIdStr: IDs.bob)
        _ = try await c.resolvePrivateIdentity(sharedIdentityStr: IDs.me)
        _ = try await c.searchDocumentByEmbedding(queryEmbedding: [0.5], documentId: "d")
        try await c.setConsent(documentId: "d")
        try await c.setParticipantPermission(userIdStr: IDs.bob, permission: .read)
        try await c.setup(isPrivate: false, contextName: "Lease")
        try await c.signDocument(
            documentId: "d", hash: "a", marks: [Mark(image: IDs.blob, page: 2, x: 1, y: 2, width: 90, height: 30)])
        _ = try await c.uploadDocument(name: "n", pdfBlobIdStr: IDs.blob)
        _ = try await c.whoami()

        XCTAssertEqual(Set(r.sent.map(\.method)), Set(Self.abi.keys), "every ABI method, and only those")
        XCTAssertEqual(SignClient.views, Self.viewNames)
        XCTAssertEqual(SignClient.calls, Set(Self.abi.keys).subtracting(Self.viewNames))
        for request in r.sent {
            XCTAssertEqual(
                Set(request.args.keys),
                Set(Self.abi[request.method] ?? []).subtracting(Self.unsetOptions[request.method] ?? []),
                request.method)
            XCTAssertEqual(request.view, Self.viewNames.contains(request.method), request.method)
        }
        let sign = try XCTUnwrap(r.sent.first { $0.method == "signDocument" }?.args)
        let mark = try XCTUnwrap((sign["marks"] as? [[String: Any]])?.first)
        XCTAssertEqual(Set(mark.keys), ["image", "page", "x", "y", "width", "height"])
        XCTAssertEqual(mark["page"] as? Int, 2)
        let upload = try XCTUnwrap(r.sent.first { $0.method == "uploadDocument" }?.args)
        XCTAssertNil(upload["embeddings"], "an unset option is left out")
        XCTAssertEqual(r.sent.first { $0.method == "deleteSignature" }?.args["signatureId"] as? String, "7")
        XCTAssertEqual(r.sent.first { $0.method == "addParticipant" }?.args["permission"] as? String, "Sign")
    }

    func testAnswersReadTheComponentWire() async throws {
        let c = SignClient(contract: Recorder())
        let documents = try await c.listDocuments().documents
        let document = try XCTUnwrap(documents.first)
        XCTAssertEqual(document.size, 1234)
        XCTAssertEqual(document.uploadedAt, 1_788_952_411_519)
        XCTAssertEqual(ContractBytes.text(document.pdfBlobId).hex, IDs.blob)
        XCTAssertEqual(document.requiredSigners.map { ContractBytes.text($0).hex }, [IDs.me, IDs.alice])
        let details = try await c.getContextDetails(contextIdStr: "c")
        XCTAssertEqual(details.participantCount, 2)
        XCTAssertEqual(details.participants.first?.permissionLevel, .sign)
        let created = try await c.createSignature(name: "S", blobIdStr: IDs.blob, dataSize: 3)
        XCTAssertEqual(created, 7)
        let resolved = try await c.resolvePrivateIdentity(sharedIdentityStr: IDs.me)
        XCTAssertNil(resolved)
    }
}
