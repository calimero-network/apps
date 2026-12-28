//! MeroSign on core's real wasmtime engine (`TestApp`): v1's `TestHost` tests
//! method for method, v1's forged-write and fork tests as what they become
//! under one log and method checks, and the access and wire checks v1 could
//! not express.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};

/// The id of a file the app holds (64 lowercase hex digits), as if sent
/// earlier: the methods that take an id take a file the app holds.
fn blob(t: &TestApp, n: u8) -> String {
    t.add_file(&[n; 64]).id()
}

/// Sends `bytes` as `who` with `addFile`: the file's id.
fn send(t: &mut TestApp, who: &str, bytes: &[u8]) -> Result<Value, Failure> {
    t.as_(who).call_with_body("addFile", json!({}), bytes)
}

/// A shared agreement set up by `owner` (its first admin), in an org with
/// members `bob` and `cy` and a guest `gus`.
fn agreement() -> TestApp {
    let mut t = common::app(Org::new().members(["bob", "cy"]).guests(["gus"]));
    call(
        &mut t,
        "owner",
        "setup",
        json!({ "isPrivate": false, "contextName": "NDA with Acme" }),
    );
    t
}

/// The owner's private library.
fn library() -> TestApp {
    let mut t = common::app(Org::new().members(["bob"]));
    call(
        &mut t,
        "owner",
        "setup",
        json!({ "isPrivate": true, "contextName": "default" }),
    );
    t
}

fn call(t: &mut TestApp, who: &str, method: &str, args: Value) -> Value {
    t.as_(who)
        .call(method, args)
        .unwrap_or_else(|e| panic!("{who} {method}: {e:?}"))
}

fn view(t: &mut TestApp, who: &str, method: &str, args: Value) -> Value {
    t.as_(who)
        .view(method, args)
        .unwrap_or_else(|e| panic!("{who} {method}: {e:?}"))
}

/// The app error's code and `fields.message` (empty when it has none).
fn error(result: Result<Value, Failure>) -> (String, String) {
    match result {
        Err(Failure::App { code, fields }) => {
            let message = fields["message"].as_str().unwrap_or_default().to_owned();
            (code, message)
        }
        other => panic!("expected an app error, got {other:?}"),
    }
}

fn code(result: Result<Value, Failure>) -> String {
    error(result).0
}

fn join(t: &mut TestApp, who: &str) {
    call(t, who, "registerSelfAsParticipant", json!({}));
}

fn level(t: &mut TestApp, who: &str) -> Value {
    view(t, "owner", "getUserPermission", json!({ "userIdStr": who }))
}

fn set_level(t: &mut TestApp, by: &str, who: &str, level: &str) -> Result<Value, Failure> {
    t.as_(by).call(
        "setParticipantPermission",
        json!({ "userIdStr": who, "permission": level }),
    )
}

fn upload(t: &mut TestApp, who: &str) -> String {
    let pdf = blob(t, 1);
    call(
        t,
        who,
        "uploadDocument",
        json!({
            "name": "nda.pdf",
            "hash": "h0",
            "pdfBlobIdStr": pdf,
            "fileSize": "1000",
            "embeddings": null,
            "extractedText": null,
            "chunks": null,
        }),
    )
    .as_str()
    .expect("an id")
    .to_owned()
}

fn document(t: &mut TestApp, id: &str) -> Value {
    view(t, "owner", "listDocuments", json!({}))
        .as_array()
        .expect("a list")
        .iter()
        .find(|d| d["id"] == json!(id))
        .cloned()
        .unwrap_or_else(|| panic!("{id} not listed"))
}

fn consent(t: &mut TestApp, who: &str, doc: &str) {
    call(t, who, "setConsent", json!({ "documentId": doc }));
}

/// Signs `doc` as `who` from its current version, to `new`.
fn sign(t: &mut TestApp, who: &str, doc: &str, new: &str) -> Result<Value, Failure> {
    let base = document(t, doc)["hash"].as_str().expect("hash").to_owned();
    sign_from(t, who, doc, &base, new)
}

fn sign_from(
    t: &mut TestApp,
    who: &str,
    doc: &str,
    base: &str,
    new: &str,
) -> Result<Value, Failure> {
    let pdf = blob(t, 9);
    t.as_(who).call(
        "signDocument",
        json!({
            "documentId": doc,
            "baseHash": base,
            "pdfBlobIdStr": pdf,
            "fileSize": "2000",
            "newHash": new,
        }),
    )
}

fn status(t: &mut TestApp, doc: &str) -> Value {
    document(t, doc)["status"].clone()
}

fn signers(t: &mut TestApp, doc: &str) -> Vec<Value> {
    view(
        t,
        "bob",
        "getDocumentSignatures",
        json!({ "documentId": doc }),
    )
    .as_array()
    .expect("a list")
    .iter()
    .map(|s| s["signer"].clone())
    .collect()
}

// ── setup ────────────────────────────────────────────────────────────────────

#[test]
fn nothing_works_before_setup_and_setup_runs_once() {
    let mut t = common::app(Org::new().members(["bob"]));
    assert_eq!(
        code(t.as_("owner").view("listDocuments", json!({}))),
        "Invalid"
    );
    assert_eq!(
        view(&mut t, "owner", "isDefaultPrivateContext", json!({})),
        json!(false)
    );
    let args = json!({ "isPrivate": false, "contextName": "x" });
    assert_eq!(code(t.as_("bob").call("setup", args.clone())), "Forbidden");
    call(&mut t, "owner", "setup", args.clone());
    assert_eq!(code(t.as_("owner").call("setup", args)), "Conflict");
}

#[test]
fn the_creator_is_the_first_admin() {
    let mut t = agreement();
    assert_eq!(level(&mut t, "owner"), json!("Admin"));
    let details = view(
        &mut t,
        "bob",
        "getContextDetails",
        json!({ "contextIdStr": "ctx" }),
    );
    assert_eq!(details["contextId"], json!("ctx"));
    assert_eq!(details["contextName"], json!("NDA with Acme"));
    assert_eq!(details["owner"], json!("owner"));
    assert_eq!(details["isPrivate"], json!(false));
    assert_eq!(details["participantCount"], json!("1"));
    assert_eq!(
        details["participants"],
        json!([{ "userId": "owner", "permissionLevel": "Admin" }])
    );
    assert_eq!(details["documentCount"], json!("0"));
    assert_eq!(details["createdAt"], json!(common::T0.to_string()));
}

// ── the admin gate ───────────────────────────────────────────────────────────

#[test]
fn a_plain_participant_is_not_an_admin() {
    let mut t = agreement();
    join(&mut t, "bob");
    let (code, message) = error(set_level(&mut t, "bob", "bob", "Admin"));
    assert_eq!(code, "Forbidden");
    assert_eq!(message, "Admin permissions required for this operation");
    assert_eq!(level(&mut t, "bob"), json!("Sign"));
}

#[test]
fn a_participant_cannot_delete_a_document() {
    let mut t = agreement();
    join(&mut t, "bob");
    let doc = upload(&mut t, "bob");
    assert_eq!(
        code(
            t.as_("bob")
                .call("deleteDocument", json!({ "documentId": doc }))
        ),
        "Forbidden"
    );
    call(
        &mut t,
        "owner",
        "deleteDocument",
        json!({ "documentId": doc }),
    );
    assert_eq!(view(&mut t, "owner", "listDocuments", json!({})), json!([]));
}

#[test]
fn a_stranger_who_never_joined_is_not_an_admin() {
    let mut t = agreement();
    assert_eq!(
        code(t.as_("cy").call(
            "addParticipant",
            json!({ "userIdStr": "cy", "permission": "Admin" })
        )),
        "Forbidden"
    );
}

#[test]
fn an_admin_can_promote_a_participant_who_can_then_do_admin_things() {
    let mut t = agreement();
    join(&mut t, "bob");
    set_level(&mut t, "owner", "bob", "Admin").expect("promote");
    assert_eq!(level(&mut t, "bob"), json!("Admin"));
    call(
        &mut t,
        "bob",
        "addParticipant",
        json!({ "userIdStr": "cy", "permission": "Read" }),
    );
    assert_eq!(level(&mut t, "cy"), json!("Read"));
    assert!(t
        .events_for("owner")
        .iter()
        .any(|(n, d)| n == "ParticipantPermissionChanged"
            && *d == json!({ "userId": "bob", "permission": "Admin" })));
}

#[test]
fn setting_the_level_somebody_already_holds_is_a_no_op_not_an_error() {
    let mut t = agreement();
    join(&mut t, "bob");
    set_level(&mut t, "owner", "bob", "Sign").expect("no-op");
    assert_eq!(level(&mut t, "bob"), json!("Sign"));
}

#[test]
fn a_demotion_takes_the_power_away() {
    let mut t = agreement();
    join(&mut t, "bob");
    set_level(&mut t, "owner", "bob", "Admin").expect("promote");
    set_level(&mut t, "bob", "owner", "Sign").expect("demote the owner");
    assert_eq!(level(&mut t, "owner"), json!("Sign"));
    assert_eq!(code(set_level(&mut t, "owner", "bob", "Read")), "Forbidden");
}

#[test]
fn the_last_admin_cannot_step_down_or_be_removed() {
    let mut t = agreement();
    let (code1, message) = error(set_level(&mut t, "owner", "owner", "Sign"));
    assert_eq!(code1, "Conflict");
    assert_eq!(
        message,
        "An agreement needs at least one admin: promote someone else first"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("removeParticipant", json!({ "userIdStr": "owner" }))
        ),
        "Conflict"
    );
}

#[test]
fn a_non_participant_cannot_be_given_a_permission() {
    let mut t = agreement();
    assert_eq!(code(set_level(&mut t, "owner", "bob", "Sign")), "NotFound");
    assert_eq!(
        code(
            t.as_("owner")
                .view("getUserPermission", json!({ "userIdStr": "bob" }))
        ),
        "NotFound"
    );
}

#[test]
fn only_accounts_of_the_organization_can_be_added() {
    let mut t = agreement();
    assert_eq!(
        code(t.as_("owner").call(
            "addParticipant",
            json!({ "userIdStr": "mallory", "permission": "Sign" })
        )),
        "Invalid"
    );
    // A guest may be added by an admin, at any level.
    call(
        &mut t,
        "owner",
        "addParticipant",
        json!({ "userIdStr": "gus", "permission": "Read" }),
    );
    assert_eq!(level(&mut t, "gus"), json!("Read"));
    assert_eq!(
        code(t.as_("owner").call(
            "addParticipant",
            json!({ "userIdStr": "gus", "permission": "Sign" })
        )),
        "Conflict"
    );
}

#[test]
fn removing_a_participant_takes_their_permission_and_keeps_them_out() {
    let mut t = agreement();
    join(&mut t, "bob");
    call(
        &mut t,
        "owner",
        "removeParticipant",
        json!({ "userIdStr": "bob" }),
    );
    assert_eq!(
        view(&mut t, "owner", "listParticipants", json!({})),
        json!(["owner"])
    );
    let (c, message) = error(t.as_("bob").call("registerSelfAsParticipant", json!({})));
    assert_eq!(c, "Forbidden");
    assert_eq!(message, "An admin removed you from this agreement");
    // An admin's add clears the removal.
    call(
        &mut t,
        "owner",
        "addParticipant",
        json!({ "userIdStr": "bob", "permission": "Sign" }),
    );
    assert_eq!(level(&mut t, "bob"), json!("Sign"));
}

#[test]
fn registering_twice_is_a_conflict_and_guests_cannot_register() {
    let mut t = agreement();
    join(&mut t, "bob");
    let (c, message) = error(t.as_("bob").call("registerSelfAsParticipant", json!({})));
    assert_eq!(c, "Conflict");
    assert_eq!(message, "Already registered as participant");
    assert_eq!(
        code(t.as_("gus").call("registerSelfAsParticipant", json!({}))),
        "Forbidden"
    );
}

#[test]
fn whoami_is_the_account() {
    let mut t = agreement();
    assert_eq!(view(&mut t, "bob", "whoami", json!({})), json!("bob"));
    assert_eq!(
        view(&mut t, "bob", "getContextId", json!({})),
        json!(view(&mut t, "owner", "getContextId", json!({})))
    );
}

// ── documents and signatures ─────────────────────────────────────────────────

#[test]
fn a_document_is_attributed_to_whoever_uploaded_it() {
    let mut t = agreement();
    join(&mut t, "bob");
    let doc = upload(&mut t, "bob");
    let d = document(&mut t, &doc);
    assert!(doc.starts_with("doc_") && doc.len() == 36, "{doc}");
    assert_eq!(d["uploadedBy"], json!("bob"));
    assert_eq!(d["name"], json!("nda.pdf"));
    assert_eq!(d["hash"], json!("h0"));
    assert_eq!(d["pdfBlobId"], json!(blob(&t, 1)));
    assert_eq!(d["size"], json!("1000"));
    assert_eq!(d["uploadedAt"], json!(common::T0.to_string()));
    assert_eq!(d["status"], json!("Pending"));
    assert_eq!(d["requiredSigners"], json!(["bob", "owner"]));
    assert_eq!(
        t.events_for("cy").last().cloned(),
        Some((
            "DocumentUploaded".to_owned(),
            json!({ "id": doc, "name": "nda.pdf", "uploadedBy": "bob" })
        ))
    );
}

#[test]
fn a_blob_id_must_be_64_hex_digits() {
    let mut t = agreement();
    let result = t.as_("owner").call(
        "uploadDocument",
        json!({
            "name": "x", "hash": "h", "pdfBlobIdStr": "2Xk9base58", "fileSize": "1",
            "embeddings": null, "extractedText": null, "chunks": null,
        }),
    );
    assert_eq!(code(result), "Invalid");
    // Upper case is accepted and stored lower case.
    let held = blob(&t, 4);
    let doc = call(
        &mut t,
        "owner",
        "uploadDocument",
        json!({
            "name": "x", "hash": "h", "pdfBlobIdStr": held.to_uppercase(), "fileSize": "1",
            "embeddings": null, "extractedText": null, "chunks": null,
        }),
    );
    let doc = doc.as_str().expect("id").to_owned();
    assert_eq!(document(&mut t, &doc)["pdfBlobId"], json!(held));
    // An id of bytes the app does not hold is recorded, with nothing to stream.
    let unheld = "ab".repeat(32);
    let doc = call(
        &mut t,
        "owner",
        "uploadDocument",
        json!({
            "name": "x", "hash": "h", "pdfBlobIdStr": unheld, "fileSize": "1",
            "embeddings": null, "extractedText": null, "chunks": null,
        }),
    );
    let doc = doc.as_str().expect("id").to_owned();
    assert_eq!(document(&mut t, &doc)["pdfBlobId"], json!(unheld));
    let read = t
        .as_("owner")
        .view("fileContent", json!({ "blobId": unheld }));
    assert_eq!(code(read), "NotFound");
}

#[test]
fn a_signature_is_always_attributed_to_the_caller() {
    let mut t = agreement();
    join(&mut t, "bob");
    let doc = upload(&mut t, "owner");
    consent(&mut t, "bob", &doc);
    sign(&mut t, "bob", &doc, "h1").expect("bob signs");
    assert_eq!(signers(&mut t, &doc), [json!("bob")]);
    let sigs = view(
        &mut t,
        "cy",
        "getDocumentSignatures",
        json!({ "documentId": doc }),
    );
    assert_eq!(sigs[0]["signedAt"], json!(common::T0.to_string()));
    assert!(t.events_for("owner").contains(&(
        "DocumentSigned".to_owned(),
        json!({ "documentId": doc, "signer": "bob" })
    )));
}

#[test]
fn consent_is_recorded_for_the_caller_and_nobody_else() {
    let mut t = agreement();
    join(&mut t, "bob");
    let doc = upload(&mut t, "owner");
    consent(&mut t, "bob", &doc);
    let has = |t: &mut TestApp, who: &str| {
        view(
            t,
            "cy",
            "hasConsented",
            json!({ "userIdStr": who, "documentId": doc }),
        )
    };
    assert_eq!(has(&mut t, "bob"), json!(true));
    assert_eq!(has(&mut t, "owner"), json!(false));
    let (c, message) = error(sign(&mut t, "owner", &doc, "h1"));
    assert_eq!(c, "Forbidden");
    assert_eq!(
        message,
        "You must provide consent before signing this document"
    );
}

#[test]
fn a_non_participant_cannot_sign() {
    let mut t = agreement();
    let doc = upload(&mut t, "owner");
    consent(&mut t, "cy", &doc);
    let (c, message) = error(sign(&mut t, "cy", &doc, "h1"));
    assert_eq!(c, "Forbidden");
    assert_eq!(message, "You are not a participant in this agreement");
}

#[test]
fn a_reader_can_neither_upload_nor_sign_until_promoted() {
    let mut t = agreement();
    call(
        &mut t,
        "owner",
        "addParticipant",
        json!({ "userIdStr": "bob", "permission": "Read" }),
    );
    let doc = upload(&mut t, "owner");
    consent(&mut t, "bob", &doc);
    let (c, message) = error(sign(&mut t, "bob", &doc, "h1"));
    assert_eq!(c, "Forbidden");
    assert_eq!(
        message,
        "Sign permission or higher is required for this operation"
    );
    let pdf = blob(&t, 2);
    assert_eq!(
        code(t.as_("bob").call(
            "uploadDocument",
            json!({
                "name": "x", "hash": "h", "pdfBlobIdStr": pdf, "fileSize": "1",
                "embeddings": null, "extractedText": null, "chunks": null,
            }),
        )),
        "Forbidden"
    );
    set_level(&mut t, "owner", "bob", "Sign").expect("promote");
    sign(&mut t, "bob", &doc, "h1").expect("now bob signs");
}

#[test]
fn a_document_reaches_fully_signed_once_every_required_signer_signed() {
    let mut t = agreement();
    join(&mut t, "bob");
    let doc = upload(&mut t, "owner");
    consent(&mut t, "owner", &doc);
    consent(&mut t, "bob", &doc);
    sign(&mut t, "owner", &doc, "h1").expect("owner");
    assert_eq!(status(&mut t, &doc), json!("PartiallySigned"));
    // The document now reads at the signed version.
    let d = document(&mut t, &doc);
    assert_eq!(d["hash"], json!("h1"));
    assert_eq!(d["pdfBlobId"], json!(blob(&t, 9)));
    assert_eq!(d["size"], json!("2000"));
    sign(&mut t, "bob", &doc, "h2").expect("bob");
    assert_eq!(status(&mut t, &doc), json!("FullySigned"));
    assert_eq!(signers(&mut t, &doc), [json!("owner"), json!("bob")]);
    // Terminal: no more signatures, from anyone.
    join(&mut t, "cy");
    consent(&mut t, "cy", &doc);
    assert_eq!(code(sign(&mut t, "cy", &doc, "h3")), "Conflict");
}

#[test]
fn signing_twice_is_refused() {
    let mut t = agreement();
    join(&mut t, "bob");
    let doc = upload(&mut t, "owner");
    consent(&mut t, "owner", &doc);
    sign(&mut t, "owner", &doc, "h1").expect("owner");
    let (c, message) = error(sign(&mut t, "owner", &doc, "h2"));
    assert_eq!(c, "Conflict");
    assert_eq!(message, "You have already signed this document");
}

#[test]
fn marking_yourself_signed_without_having_signed_is_refused() {
    let mut t = agreement();
    let doc = upload(&mut t, "owner");
    let mark = |t: &mut TestApp| {
        t.as_("owner")
            .call("markParticipantSigned", json!({ "documentId": doc }))
    };
    assert_eq!(code(mark(&mut t)), "Forbidden");
    consent(&mut t, "owner", &doc);
    assert_eq!(code(mark(&mut t)), "Invalid");
    sign(&mut t, "owner", &doc, "h1").expect("sign");
    mark(&mut t).expect("signed");
}

/// v1's fork: two signers built on the same version. One log orders them, so
/// the second is refused and re-signs from the new version.
#[test]
fn a_signature_built_from_a_stale_copy_is_refused_and_re_signing_works() {
    let mut t = agreement();
    join(&mut t, "bob");
    let doc = upload(&mut t, "owner");
    consent(&mut t, "owner", &doc);
    consent(&mut t, "bob", &doc);
    sign_from(&mut t, "owner", &doc, "h0", "h-owner").expect("owner first");
    let (c, message) = error(sign_from(&mut t, "bob", &doc, "h0", "h-bob"));
    assert_eq!(c, "Conflict");
    assert!(
        message.starts_with("This document changed while you were signing it"),
        "{message}"
    );
    sign_from(&mut t, "bob", &doc, "h-owner", "h-both").expect("bob re-signs");
    assert_eq!(status(&mut t, &doc), json!("FullySigned"));
    assert_eq!(document(&mut t, &doc)["hash"], json!("h-both"));
}

#[test]
fn a_viewer_does_not_block_completion() {
    let mut t = agreement();
    call(
        &mut t,
        "owner",
        "addParticipant",
        json!({ "userIdStr": "bob", "permission": "Read" }),
    );
    let doc = upload(&mut t, "owner");
    assert_eq!(document(&mut t, &doc)["requiredSigners"], json!(["owner"]));
    consent(&mut t, "owner", &doc);
    sign(&mut t, "owner", &doc, "h1").expect("owner");
    assert_eq!(status(&mut t, &doc), json!("FullySigned"));
}

#[test]
fn a_completed_document_stays_completed_when_somebody_new_joins() {
    let mut t = agreement();
    let doc = upload(&mut t, "owner");
    consent(&mut t, "owner", &doc);
    sign(&mut t, "owner", &doc, "h1").expect("owner");
    join(&mut t, "bob");
    assert_eq!(status(&mut t, &doc), json!("FullySigned"));
}

#[test]
fn deleting_a_document_takes_its_signatures_and_consents_with_it() {
    let mut t = agreement();
    let doc = upload(&mut t, "owner");
    consent(&mut t, "owner", &doc);
    sign(&mut t, "owner", &doc, "h1").expect("owner");
    call(
        &mut t,
        "owner",
        "deleteDocument",
        json!({ "documentId": doc }),
    );
    assert_eq!(signers(&mut t, &doc), Vec::<Value>::new());
    assert_eq!(
        view(
            &mut t,
            "owner",
            "hasConsented",
            json!({ "userIdStr": "owner", "documentId": doc })
        ),
        json!(false)
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("deleteDocument", json!({ "documentId": doc }))
        ),
        "NotFound"
    );
}

// ── search ───────────────────────────────────────────────────────────────────

fn upload_with(t: &mut TestApp, embeddings: Value, text: Value, chunks: Value) -> String {
    let pdf = blob(t, 1);
    call(
        t,
        "owner",
        "uploadDocument",
        json!({
            "name": "nda.pdf", "hash": "h0", "pdfBlobIdStr": pdf, "fileSize": "10",
            "embeddings": embeddings, "extractedText": text, "chunks": chunks,
        }),
    )
    .as_str()
    .expect("id")
    .to_owned()
}

fn search(t: &mut TestApp, doc: &str, query: Value) -> Result<Value, Failure> {
    t.as_("bob").view(
        "searchDocumentByEmbedding",
        json!({ "queryEmbedding": query, "documentId": doc }),
    )
}

#[test]
fn list_documents_leaves_out_the_search_content() {
    let mut t = agreement();
    let doc = upload_with(&mut t, json!([1.0, 0.0]), json!("text"), json!(null));
    let d = document(&mut t, &doc);
    assert_eq!(d["embeddings"], json!(null));
    assert_eq!(d["extractedText"], json!(null));
    assert_eq!(d["chunks"], json!(null));
}

#[test]
fn search_by_chunk_returns_the_most_relevant_sections() {
    let mut t = agreement();
    let doc = upload_with(
        &mut t,
        json!(null),
        json!(null),
        json!([
            { "text": "Payment terms: net 30.", "embedding": [1.0, 0.0], "startPosition": 0, "endPosition": 22 },
            { "text": "Governing law: Delaware.", "embedding": [0.0, 1.0], "startPosition": 23, "endPosition": 47 },
        ]),
    );
    let answer = search(&mut t, &doc, json!([1.0, 0.0])).expect("search");
    assert_eq!(
        answer,
        json!("Document: nda.pdf\nMost relevant sections:\n\n[Relevance: 1.00] Payment terms: net 30.")
    );
    assert_eq!(
        code(search(&mut t, &doc, json!([1.0, 0.0, 0.0]))),
        "Invalid"
    );
}

#[test]
fn search_by_document_embedding_and_its_failures() {
    let mut t = agreement();
    let doc = upload_with(
        &mut t,
        json!([0.0, 1.0]),
        json!("Line one\nline two"),
        json!(null),
    );
    assert_eq!(
        search(&mut t, &doc, json!([0.0, 1.0])).expect("search"),
        json!("Document: nda.pdf (Similarity: 1.00)\nLine one line two")
    );
    let bare = upload_with(&mut t, json!(null), json!(null), json!(null));
    assert_eq!(code(search(&mut t, &bare, json!([1.0]))), "Invalid");
    assert_eq!(
        code(search(&mut t, "doc_missing", json!([1.0]))),
        "NotFound"
    );
}

// ── private library ──────────────────────────────────────────────────────────

#[test]
fn a_signature_round_trips_with_an_id_a_js_number_holds() {
    let mut t = library();
    assert_eq!(
        view(&mut t, "owner", "isDefaultPrivateContext", json!({})),
        json!(true)
    );
    let image = blob(&t, 3);
    let id = call(
        &mut t,
        "owner",
        "createSignature",
        json!({ "name": "mine", "blobIdStr": image, "dataSize": "512" }),
    );
    let id = id.as_str().expect("a decimal string").to_owned();
    assert!(id.parse::<u64>().expect("decimal") < (1 << 53));
    let list = view(&mut t, "owner", "listSignatures", json!({}));
    assert_eq!(
        list,
        json!([{ "id": id, "name": "mine", "blobId": image, "size": "512",
                 "createdAt": common::T0.to_string() }])
    );
    call(
        &mut t,
        "owner",
        "deleteSignature",
        json!({ "signatureId": id }),
    );
    assert_eq!(
        view(&mut t, "owner", "listSignatures", json!({})),
        json!([])
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("deleteSignature", json!({ "signatureId": id }))
        ),
        "NotFound"
    );
    let names: Vec<String> = t.events_for("owner").into_iter().map(|(n, _)| n).collect();
    assert_eq!(names, ["SignatureCreated", "SignatureDeleted"]);
}

#[test]
fn joined_contexts_and_identity_mappings() {
    let mut t = library();
    let join =
        json!({ "contextIdStr": "app-1", "sharedIdentityStr": "owner", "contextName": "NDA" });
    call(&mut t, "owner", "joinSharedContext", join.clone());
    assert_eq!(
        code(t.as_("owner").call("joinSharedContext", join)),
        "Conflict"
    );
    let list = view(&mut t, "owner", "listJoinedContexts", json!({}));
    assert_eq!(list[0]["contextId"], json!("app-1"));
    assert_eq!(list[0]["contextName"], json!("NDA"));
    assert_eq!(list[0]["role"], json!("Unknown"));
    assert_eq!(list[0]["privateIdentity"], json!("owner"));
    assert_eq!(list[0]["joinedAt"], json!(common::T0.to_string()));
    assert_eq!(
        view(
            &mut t,
            "owner",
            "getSharedIdentity",
            json!({ "contextIdStr": "app-1" })
        ),
        json!("owner")
    );
    assert_eq!(
        view(
            &mut t,
            "owner",
            "resolvePrivateIdentity",
            json!({ "sharedIdentityStr": "owner" })
        ),
        json!("owner")
    );
    assert_eq!(
        view(
            &mut t,
            "owner",
            "resolvePrivateIdentity",
            json!({ "sharedIdentityStr": "x" })
        ),
        json!(null)
    );
    call(
        &mut t,
        "owner",
        "leaveSharedContext",
        json!({ "contextIdStr": "app-1" }),
    );
    assert_eq!(
        code(
            t.as_("owner")
                .view("getIdentityMapping", json!({ "contextIdStr": "app-1" }))
        ),
        "NotFound"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("leaveSharedContext", json!({ "contextIdStr": "app-1" }))
        ),
        "NotFound"
    );
}

#[test]
fn a_private_library_answers_its_owner_only() {
    let mut t = library();
    assert_eq!(
        code(t.as_("bob").view("listSignatures", json!({}))),
        "Forbidden"
    );
    let image = blob(&t, 3);
    assert_eq!(
        code(t.as_("bob").call(
            "createSignature",
            json!({ "name": "x", "blobIdStr": image, "dataSize": "1" })
        )),
        "Forbidden"
    );
    // Agreement methods refuse a library, and library methods an agreement.
    assert_eq!(
        code(t.as_("owner").call("registerSelfAsParticipant", json!({}))),
        "Invalid"
    );
    let mut a = agreement();
    assert_eq!(
        code(a.as_("owner").view("listSignatures", json!({}))),
        "Invalid"
    );
}

// ── files ────────────────────────────────────────────────────────────────────

fn file_id(sent: Result<Value, Failure>) -> String {
    sent.expect("sent").as_str().expect("a file id").to_owned()
}

fn upload_file(t: &mut TestApp, who: &str, pdf: &str) -> String {
    call(
        t,
        who,
        "uploadDocument",
        json!({
            "name": "nda.pdf", "hash": "h0", "pdfBlobIdStr": pdf, "fileSize": "15",
            "embeddings": null, "extractedText": null, "chunks": null,
        }),
    )
    .as_str()
    .expect("an id")
    .to_owned()
}

#[test]
fn a_document_s_files_are_sent_streamed_and_go_with_it() {
    let mut t = agreement();
    join(&mut t, "bob");
    join(&mut t, "cy");
    let original = b"%PDF-1.7 original".to_vec();
    let pdf = file_id(send(&mut t, "bob", &original));
    assert_eq!(pdf.len(), 64);
    // Kept while it waits for the method that uses it, then by the document.
    assert_eq!(t.blob_refs(&pdf), 1);
    let doc = upload_file(&mut t, "bob", &pdf);
    assert_eq!(t.blob_refs(&pdf), 1);
    assert_eq!(document(&mut t, &doc)["pdfBlobId"], json!(pdf));
    t.as_("cy")
        .view("fileContent", json!({ "blobId": pdf }))
        .expect("streamed");
    assert_eq!(t.last_stream_bytes(), Some(original));

    // A signature's version is sent the same way.
    consent(&mut t, "owner", &doc);
    let signed = b"%PDF-1.7 signed by owner".to_vec();
    let next = file_id(send(&mut t, "owner", &signed));
    t.as_("owner")
        .call(
            "signDocument",
            json!({
                "documentId": doc, "baseHash": "h0", "pdfBlobIdStr": next,
                "fileSize": "24", "newHash": "h1",
            }),
        )
        .expect("signed");
    assert_eq!(document(&mut t, &doc)["pdfBlobId"], json!(next));
    t.as_("bob")
        .view("fileContent", json!({ "blobId": next.to_uppercase() }))
        .expect("streamed");
    assert_eq!(t.last_stream_bytes(), Some(signed));

    // Deleting the document lets every version go: no stored value names
    // them, so the node collects their bytes (the harness keeps its files).
    call(
        &mut t,
        "owner",
        "deleteDocument",
        json!({ "documentId": doc }),
    );
    assert_eq!(t.blob_refs(&pdf), 0);
    assert_eq!(t.blob_refs(&next), 0);
}

#[test]
fn a_file_two_documents_name_stays_until_both_go() {
    let mut t = agreement();
    let pdf = file_id(send(&mut t, "owner", b"%PDF same bytes"));
    let first = upload_file(&mut t, "owner", &pdf);
    // Already held: the second upload needs no new send.
    let second = upload_file(&mut t, "owner", &pdf);
    call(
        &mut t,
        "owner",
        "deleteDocument",
        json!({ "documentId": first }),
    );
    assert_eq!(t.blob_refs(&pdf), 1);
    t.as_("owner")
        .view("fileContent", json!({ "blobId": pdf }))
        .expect("still held");
    call(
        &mut t,
        "owner",
        "deleteDocument",
        json!({ "documentId": second }),
    );
    assert_eq!(t.blob_refs(&pdf), 0);
}

#[test]
fn only_a_writer_sends_files_and_unused_ones_are_dropped() {
    let mut t = agreement();
    // A guest and a reader may not send; an empty body is refused.
    assert_eq!(code(send(&mut t, "gus", b"x")), "Forbidden");
    call(
        &mut t,
        "owner",
        "addParticipant",
        json!({ "userIdStr": "bob", "permission": "Read" }),
    );
    assert_eq!(code(send(&mut t, "bob", b"x")), "Forbidden");
    assert_eq!(code(send(&mut t, "owner", b"")), "Invalid");
    assert_eq!(
        code(
            t.as_("owner")
                .view("fileContent", json!({ "blobId": "nope" }))
        ),
        "NotFound"
    );

    // Past the cap of files sent and not used, the earlier ones are forgotten.
    let first = file_id(send(&mut t, "owner", b"file 0"));
    for n in 1..16_u8 {
        send(&mut t, "owner", format!("file {n}").as_bytes()).expect("sent");
    }
    assert_eq!(t.blob_refs(&first), 1);
    let last = file_id(send(&mut t, "owner", b"file 16"));
    assert_eq!(t.blob_refs(&first), 0);
    assert_eq!(t.blob_refs(&last), 1);
}

#[test]
fn a_signature_image_is_sent_streamed_to_its_owner_and_goes_with_it() {
    let mut t = library();
    let png = b"\x89PNG signature".to_vec();
    let image = file_id(send(&mut t, "owner", &png));
    let id = call(
        &mut t,
        "owner",
        "createSignature",
        json!({ "name": "mine", "blobIdStr": image, "dataSize": "15" }),
    );
    t.as_("owner")
        .view("fileContent", json!({ "blobId": image }))
        .expect("streamed");
    assert_eq!(t.last_stream_bytes(), Some(png));
    assert_eq!(
        code(t.as_("bob").view("fileContent", json!({ "blobId": image }))),
        "Forbidden"
    );
    assert_eq!(code(send(&mut t, "bob", b"x")), "Forbidden");
    call(
        &mut t,
        "owner",
        "deleteSignature",
        json!({ "signatureId": id }),
    );
    assert_eq!(t.blob_refs(&image), 0);
}

// ── access and the wire ──────────────────────────────────────────────────────

#[test]
fn anonymous_callers_and_outsiders_are_refused_before_the_app_runs() {
    let mut t = agreement();
    match t.anonymous().view("listDocuments", json!({})) {
        Err(Failure::Refused { status, code }) => {
            assert_eq!((status, code.as_str()), (401, "UNAUTHENTICATED"));
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
    match t.as_("mallory").view("listDocuments", json!({})) {
        Err(Failure::Refused { status, code }) => {
            assert_eq!((status, code.as_str()), (404, "NOT_FOUND"));
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn a_guest_reads_but_cannot_upload() {
    let mut t = agreement();
    let doc = upload(&mut t, "owner");
    assert_eq!(document(&mut t, &doc)["id"], json!(doc));
    view(&mut t, "gus", "listDocuments", json!({}));
    let pdf = blob(&t, 2);
    assert_eq!(
        code(t.as_("gus").call(
            "uploadDocument",
            json!({
                "name": "x", "hash": "h", "pdfBlobIdStr": pdf, "fileSize": "1",
                "embeddings": null, "extractedText": null, "chunks": null,
            }),
        )),
        "Forbidden"
    );
}

#[test]
fn bad_args_unknown_methods_and_calls_as_views_are_refused() {
    let mut t = agreement();
    assert_eq!(
        code(
            t.as_("owner")
                .call("setConsent", json!({ "document_id": "x" }))
        ),
        "BadArgs"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("setConsent", json!({ "documentId": 7 }))
        ),
        "BadArgs"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("deleteSignature", json!({ "signatureId": 5 }))
        ),
        "BadArgs"
    );
    assert_eq!(
        code(t.as_("owner").call("set_consent", json!({}))),
        "UnknownMethod"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .view("setConsent", json!({ "documentId": "x" }))
        ),
        "NotAView"
    );
}

// ── the person's Hyperfeed feed ──────────────────────────────────────────────

/// What was sent since the last look, as `(feed, method, input or args)`.
fn sent(t: &mut TestApp) -> Vec<(String, String, Value)> {
    t.take_xcalls()
        .into_iter()
        .map(|x| {
            let args = x.args.get("input").cloned().unwrap_or(x.args);
            (x.app, x.method, args)
        })
        .collect()
}

/// The notes sent since the last look, as `(feed, title)`.
fn notes(t: &mut TestApp) -> Vec<(String, String)> {
    sent(t)
        .into_iter()
        .map(|(feed, _, note)| (feed, note["title"].as_str().expect("a title").to_owned()))
        .collect()
}

fn told(who: &str, title: &str) -> (String, String) {
    (format!("feed-{who}"), title.to_owned())
}

fn connect(t: &mut TestApp, who: &str, name: &str) {
    let feed = format!("feed-{who}");
    let args = json!({ "feed": feed, "code": "c", "name": name, "team": null });
    call(t, who, "connectFeed", args);
    let hello = sent(t);
    assert_eq!(
        (hello[0].0.as_str(), hello[0].1.as_str()),
        (feed.as_str(), "connectApp")
    );
}

/// `agreement()` with `bob` and `cy` as signers, `gus` as a viewer, and a feed for each of the four.
fn connected_agreement() -> TestApp {
    let mut t = agreement();
    join(&mut t, "bob");
    join(&mut t, "cy");
    let viewer = json!({ "userIdStr": "gus", "permission": "Read" });
    call(&mut t, "owner", "addParticipant", viewer);
    for who in ["owner", "bob", "cy", "gus"] {
        connect(&mut t, who, "NDA with Acme");
    }
    t
}

#[test]
fn a_document_asks_its_signers_and_its_uploader_hears_when_all_signed() {
    let mut t = connected_agreement();
    let doc = upload(&mut t, "bob");
    let got = sent(&mut t);
    let feeds: Vec<_> = got.iter().map(|g| g.0.as_str()).collect();
    assert_eq!(
        feeds,
        ["feed-cy", "feed-owner"],
        "not a viewer, nor whoever sent it"
    );
    let note = &got[0].2;
    assert_eq!(note["title"], "Needs your signature: nda.pdf");
    assert_eq!(
        (&note["event"], &note["item_type"], &note["needs_you"]),
        (
            &json!("DocumentUploaded"),
            &json!("assignment"),
            &json!(true)
        )
    );
    assert_eq!(note["reply_call"], "", "signing happens in the app");
    assert_eq!(note["ask"]["kind"], "");
    let fields: Value = serde_json::from_str(note["fields"].as_str().unwrap()).unwrap();
    assert_eq!(
        fields,
        json!({ "from_id": "bob", "what": "nda.pdf", "where": "NDA with Acme", "document_id": doc })
    );

    for (who, hash) in [("owner", "h1"), ("bob", "h2")] {
        consent(&mut t, who, &doc);
        sign(&mut t, who, &doc, hash).unwrap();
        assert!(notes(&mut t).is_empty(), "{who}: not everyone signed yet");
    }
    consent(&mut t, "cy", &doc);
    sign(&mut t, "cy", &doc, "h3").unwrap();
    let got = sent(&mut t);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].0, "feed-bob");
    assert_eq!(got[0].2["title"], "Everyone signed nda.pdf");
    assert_eq!(
        (&got[0].2["event"], &got[0].2["item_type"]),
        (&json!("DocumentSigned"), &json!("change"))
    );
}

#[test]
fn whoever_signs_last_is_not_told_of_their_own_document() {
    let mut t = agreement();
    connect(&mut t, "owner", "NDA with Acme");
    let doc = upload(&mut t, "owner");
    consent(&mut t, "owner", &doc);
    sign(&mut t, "owner", &doc, "h1").unwrap();
    assert!(notes(&mut t).is_empty());
}

#[test]
fn a_deleted_document_tells_whoever_still_had_to_sign_it() {
    let mut t = connected_agreement();
    let doc = upload(&mut t, "bob");
    consent(&mut t, "cy", &doc);
    sign(&mut t, "cy", &doc, "h1").unwrap();
    let _ = sent(&mut t);
    call(
        &mut t,
        "owner",
        "deleteDocument",
        json!({ "documentId": doc }),
    );
    assert_eq!(
        notes(&mut t),
        [told("bob", "Deleted nda.pdf")],
        "cy signed, the owner did it"
    );

    // One that everyone signed asked nothing more of anyone.
    let mut t = agreement();
    let doc = upload(&mut t, "owner");
    consent(&mut t, "owner", &doc);
    sign(&mut t, "owner", &doc, "h1").unwrap();
    join(&mut t, "bob");
    connect(&mut t, "bob", "NDA with Acme");
    set_level(&mut t, "owner", "bob", "Admin").unwrap();
    call(
        &mut t,
        "bob",
        "deleteDocument",
        json!({ "documentId": doc }),
    );
    assert!(notes(&mut t).is_empty());
}

#[test]
fn nobody_who_left_and_no_closed_feed_is_asked_to_sign() {
    let mut t = connected_agreement();
    t.remove_member("cy");
    t.deliver("feed-owner", "feedClosed", json!({})).unwrap();
    assert_eq!(view(&mut t, "owner", "myFeed", json!({})), Value::Null);
    let _ = upload(&mut t, "bob");
    assert!(notes(&mut t).is_empty());

    assert_eq!(view(&mut t, "bob", "myFeed", json!({}))["feed"], "feed-bob");
    call(&mut t, "bob", "disconnectFeed", json!({}));
    let bye = sent(&mut t);
    assert_eq!(
        (bye[0].0.as_str(), bye[0].1.as_str()),
        ("feed-bob", "leaveFeed")
    );
    assert_eq!(bye[0].2, json!({ "off": true }));
    let _ = upload(&mut t, "owner");
    assert!(notes(&mut t).is_empty());
}

#[test]
fn a_private_library_and_a_key_of_someones_connect_no_feed() {
    let args = json!({ "feed": "theirs", "code": "c", "name": "x", "team": null });
    let mut t = library();
    assert_eq!(
        code(t.as_("owner").call("connectFeed", args.clone())),
        "Invalid"
    );
    assert!(sent(&mut t).is_empty());

    let mut t = connected_agreement();
    for (method, args) in [
        ("connectFeed", args),
        ("disconnectFeed", json!({})),
        ("feedClosed", json!({})),
    ] {
        assert!(
            t.api_key("k", "owner").call(method, args).is_err(),
            "{method}"
        );
    }
    assert_eq!(
        view(&mut t, "owner", "myFeed", json!({}))["feed"],
        "feed-owner"
    );
}

/// A run sends a limited number of messages: past it the document is still taken.
#[test]
fn a_document_with_very_many_signers_is_still_taken() {
    let people: Vec<String> = (0..120).map(|i| format!("p{i:03}")).collect();
    let mut t = common::app(Org::new().members(people.iter().map(String::as_str)));
    let shared = json!({ "isPrivate": false, "contextName": "All hands" });
    call(&mut t, "owner", "setup", shared);
    for who in &people {
        join(&mut t, who);
        connect(&mut t, who, "All hands");
    }
    let _ = upload(&mut t, "owner");
    assert_eq!(notes(&mut t).len(), 90);
}
