//! Cloud AI calls through the workspace's Billing member, on core's real wasmtime engine
//! (`TestApp`), with the stand-in in `common` answering as Billing does: one call held per
//! meeting transcript, review (meeting, collection, brief) or comparison run, whatever its
//! requests, spent on the first answer saved, given back on a fatal failure before any,
//! free again for the same work charged before, no free calls ever, nothing charged while
//! billing is not set up, and the page's billing calls passed on to who may make them.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use std::path::PathBuf;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};

const MODEL: &str = "Qwen/Qwen3.6-35B-A3B-FP8";
const PIECE: &str = "T2dnUwACAAAAAAAAAAA";

/// The owner, an admin, two members and a guest.
fn app() -> TestApp {
    common::app(
        Org::new()
            .admins(["ada"])
            .members(["bob", "cy"])
            .guests(["gus"]),
    )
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

/// An app refusal's code and fields.
fn refusal(result: Result<Value, Failure>) -> (String, Value) {
    match result {
        Err(Failure::App { code, fields }) => (code, fields),
        other => panic!("expected an app error, got {other:?}"),
    }
}

fn seg(seq: u32, name: &str, text: &str) -> Value {
    json!({ "seq": seq, "startMs": seq * 3_000, "endMs": seq * 3_000 + 2_500,
            "speaker": "others", "name": name, "text": text })
}

/// A meeting bob recorded, two people speaking: Analyze sends three requests. One append:
/// its transcript is at version 1.
fn meeting(t: &mut TestApp, title: &str) -> String {
    let id = call(
        t,
        "bob",
        "startMeeting",
        json!({ "title": title, "platform": "meet", "url": "https://meet.google.com/abc-defg-hij",
                "model": "whisper-large-v3-turbo", "language": "en" }),
    )
    .as_str()
    .expect("an id")
    .to_owned();
    call(
        t,
        "bob",
        "appendSegments",
        json!({ "meetingId": id, "segments": [
            seg(0, "Eve", "When do we launch?"),
            seg(1, "John", "Friday. Eve, can you send the deck?")] }),
    );
    id
}

fn analyze(t: &mut TestApp, id: &str) -> Result<Value, Failure> {
    t.as_("bob")
        .call("analyzeWithAi", json!({ "meetingId": id, "model": MODEL }))
}

fn model_answer(request: &Value) -> common::Answer {
    let content = if common::instructions(request).contains("one participant") {
        json!({ "tone": "curious", "profile": "Asked about the launch.",
                "emotions": [{ "label": "curious", "share": 1000 }], "keyPoints": ["Friday"] })
    } else {
        json!({ "summary": "Launch on Friday.", "actions": [{ "text": "Send the deck", "assignee": "Eve" }] })
    };
    Ok(content.to_string())
}

fn sent(results: Vec<Result<Value, Failure>>) {
    for result in results {
        result.expect("handed to Cloud AI");
    }
}

/// Analyzes the meeting and lands every answer.
fn analyze_and_land(t: &mut TestApp, ai: &common::FakeInference, id: &str) {
    analyze(t, id).expect("analyzed");
    sent(t.run_started_actions());
    sent(ai.land(t, model_answer));
}

/// A workspace with Cloud AI, billing set up, and `calls` calls bought.
fn billed(calls: i64) -> (TestApp, common::FakeInference, common::FakeBilling) {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let bill = common::FakeBilling::install(&mut t);
    bill.configure();
    bill.set_balance("calls", calls);
    (t, ai, bill)
}

/// The hold key of the meeting's Cloud AI work on version `content` of its transcript.
fn key(id: &str, content: u32) -> String {
    format!("meeting:{id}:{content}")
}

/// The keys held so far, in order.
fn held_keys(bill: &common::FakeBilling) -> Vec<String> {
    bill.calls("hold")
        .iter()
        .map(|h| h["key"].as_str().unwrap().to_owned())
        .collect()
}

/// An upload bob started for Cloud AI to transcribe: no lines yet, transcript version 0.
fn upload(t: &mut TestApp) -> String {
    call(
        t,
        "bob",
        "startMeeting",
        json!({ "title": "Upload", "platform": "upload", "url": "", "model": "Cloud AI", "language": "en" }),
    )
    .as_str()
    .unwrap()
    .to_owned()
}

/// A review the model wrote.
fn review_answer(request: &Value) -> common::Answer {
    let content = if common::instructions(request).contains("read one interview") {
        json!({ "attitude": { "score": 1, "note": "" },
                "answers": [{ "question": "Leader election", "score": 4, "note": "", "quotes": [] }],
                "criteria": [{ "name": "Systems", "score": 4, "note": "" }],
                "risk": "", "summary": "Strong." })
    } else {
        json!({ "best": "C1", "reason": "Deepest answers on consensus.", "risks": {} })
    };
    Ok(content.to_string())
}

/// A hiring collection with a brief for `role`, and its id.
fn collection(t: &mut TestApp, role: &str) -> String {
    let folder = call(
        t,
        "bob",
        "createFolder",
        json!({ "name": "Hiring", "kind": "interview" }),
    );
    let f = folder["id"].as_str().unwrap().to_owned();
    set_brief(t, &f, role);
    f
}

fn set_brief(t: &mut TestApp, f: &str, role: &str) {
    call(
        t,
        "bob",
        "setBrief",
        json!({ "folderId": f, "brief": { "role": role, "needs": "", "lookFor": "",
                 "questions": ["Leader election"], "criteria": [{ "name": "Systems", "weight": 1 }] } }),
    );
}

fn review(t: &mut TestApp, f: &str, m: &str) -> Result<Value, Failure> {
    t.as_("cy").call(
        "reviewWithAi",
        json!({ "folderId": f, "meetingId": m, "candidate": "Eve", "name": "Eve", "attitude": null,
                "model": MODEL, "key": "k1" }),
    )
}

fn rank(t: &mut TestApp, f: &str) -> Result<Value, Failure> {
    t.as_("cy").call(
        "rankWithAi",
        json!({ "folderId": f, "model": MODEL, "key": "r1" }),
    )
}

/// A collection with one meeting reviewed and its review saved: ready to compare.
fn reviewed(t: &mut TestApp, ai: &common::FakeInference) -> (String, String) {
    let f = collection(t, "Engineer");
    let m = meeting(t, "Eve, round 1");
    call(
        t,
        "bob",
        "addToFolder",
        json!({ "folderId": f, "meetingId": m }),
    );
    review(t, &f, &m).expect("reviewed");
    sent(t.run_started_actions());
    sent(ai.land(t, review_answer));
    (f, m)
}

#[test]
fn the_release_uses_billing_created_with_each_workspace() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let declared = calimero_app_build::uses::declared(&dir).expect("uses");
    let billing = &declared["billing"];
    assert_eq!(billing.package, "com.calimero.billing");
    assert_eq!(billing.mode, "create", "one Billing member per workspace");
    assert!(
        billing.methods.is_empty(),
        "Sylence calls as itself: it is the member's admin"
    );
    let refs = calimero_app_build::uses::check(&dir).expect("calimero.lock and calimero/abi");
    let pinned = refs.iter().find(|r| r.name == "billing").expect("pinned");
    assert_eq!(pinned.locked.version, "0.1.0");
    for m in [
        "hold", "spend", "release", "grant", "require", "account", "catalog", "checkout",
        "confirm", "portal", "refresh",
    ] {
        assert!(
            pinned.abi.methods.contains_key(m),
            "the vendored ABI has {m}"
        );
    }
}

#[test]
fn a_meeting_costs_one_call_whatever_its_requests() {
    let (mut t, ai, bill) = billed(5);
    let id = meeting(&mut t, "Launch sync");

    assert_eq!(analyze(&mut t, &id).unwrap(), json!(3));
    // One hold for the meeting's transcript, before anything is sent.
    assert_eq!(
        bill.calls("hold"),
        [json!({ "balance": "calls", "key": key(&id, 1), "units": 1, "ttlSecs": 900 })]
    );
    assert!(bill.held(&key(&id, 1)));
    assert_eq!(bill.balance("calls"), 4);
    assert_eq!(
        view(&mut t, "bob", "cloudAiCall", json!({ "meetingId": id })),
        "held"
    );
    sent(t.run_started_actions());
    assert_eq!(ai.requests().len(), 3);

    // The first answer saved spends it; the others find it charged.
    sent(ai.land(&mut t, model_answer));
    assert_eq!(bill.calls("spend"), [json!({ "key": key(&id, 1) })]);
    assert!(bill.charged(&key(&id, 1)));
    assert!(bill.calls("release").is_empty());
    assert_eq!(bill.balance("calls"), 4);
    assert_eq!(
        view(&mut t, "bob", "cloudAiCall", json!({ "meetingId": id })),
        "charged"
    );
    let saved = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(saved["summary"], "Launch on Friday.");
}

#[test]
fn re_analysing_the_same_transcript_is_free() {
    let (mut t, ai, bill) = billed(1);
    let id = meeting(&mut t, "Launch sync");
    analyze_and_land(&mut t, &ai, &id);
    assert_eq!(bill.balance("calls"), 0);

    // Sylence's own note: the member is not asked again.
    analyze_and_land(&mut t, &ai, &id);
    assert_eq!(bill.calls("hold").len(), 1);
    assert_eq!(bill.calls("spend").len(), 1);

    // Past Sylence's note, the member answers the key charged before (`already`).
    t.advance(90 * 24 * 60 * 60 * 1_000);
    analyze_and_land(&mut t, &ai, &id);
    assert_eq!(held_keys(&bill), [key(&id, 1), key(&id, 1)]);
    assert_eq!(bill.balance("calls"), 0);
    assert!(common::ai_failures(&t, "bob").is_empty());
}

#[test]
fn a_changed_transcript_costs_again() {
    let (mut t, ai, bill) = billed(5);
    let id = meeting(&mut t, "Launch sync");
    analyze_and_land(&mut t, &ai, &id);
    assert_eq!(bill.balance("calls"), 4);

    // An edited line: the next run is new work.
    call(
        &mut t,
        "bob",
        "editSegment",
        json!({ "meetingId": id, "seq": 1, "text": "Friday. Eve, send the deck." }),
    );
    assert_eq!(
        view(&mut t, "bob", "cloudAiCall", json!({ "meetingId": id })),
        "none"
    );
    analyze_and_land(&mut t, &ai, &id);
    assert_eq!(bill.balance("calls"), 3);

    // More lines appended, then some cut: each change is new work.
    call(
        &mut t,
        "bob",
        "appendSegments",
        json!({ "meetingId": id, "segments": [seg(2, "Eve", "Sure, by Thursday.")] }),
    );
    analyze_and_land(&mut t, &ai, &id);
    call(
        &mut t,
        "bob",
        "dropSegments",
        json!({ "meetingId": id, "fromSeq": 2, "beforeSeq": 3 }),
    );
    analyze_and_land(&mut t, &ai, &id);
    assert_eq!(
        held_keys(&bill),
        [key(&id, 1), key(&id, 2), key(&id, 3), key(&id, 4)]
    );
    assert_eq!(bill.calls("spend").len(), 4);
    assert_eq!(bill.balance("calls"), 1);

    // Unchanged since: free again.
    analyze_and_land(&mut t, &ai, &id);
    assert_eq!(bill.calls("hold").len(), 4);
    assert_eq!(bill.balance("calls"), 1);
}

#[test]
fn every_piece_of_a_recording_and_its_analysis_share_the_meetings_call() {
    let (mut t, ai, bill) = billed(3);
    let id = upload(&mut t);
    for index in 0..3 {
        call(
            &mut t,
            "bob",
            "transcribePiece",
            json!({ "meetingId": id, "index": index, "startMs": index * 30_000, "mime": "audio/ogg",
                    "audio": PIECE, "language": "en" }),
        );
    }
    // Held once: the later pieces read Sylence's note and ask the member nothing.
    assert_eq!(held_keys(&bill), [key(&id, 0)]);
    assert_eq!(bill.balance("calls"), 2);
    sent(t.run_started_actions());
    let transcript =
        json!({ "text": "", "segments": [{ "start": 0.0, "end": 2.0, "text": "Hello there" }],
                             "duration": 30.0 })
        .to_string();
    sent(ai.land(&mut t, |_| Ok(transcript.clone())));
    assert_eq!(bill.calls("spend").len(), 1);

    // Cloud AI's own lines leave the transcript's version: analysing it is the same call.
    analyze(&mut t, &id).expect("analyzed");
    sent(t.run_started_actions());
    sent(ai.land(&mut t, model_answer));
    assert_eq!(bill.calls("hold").len(), 1);
    assert_eq!(bill.calls("spend").len(), 1);
    assert_eq!(bill.balance("calls"), 2);
}

#[test]
fn out_of_calls_nothing_is_sent_and_the_page_hears_no_credits() {
    let (mut t, ai, bill) = billed(0);
    let id = meeting(&mut t, "Launch sync");
    let (code, fields) = refusal(analyze(&mut t, &id));
    assert_eq!(code, "CloudAi");
    assert_eq!(fields["code"], "no_credits");
    assert_eq!(fields["fatal"], true);
    assert!(fields["message"]
        .as_str()
        .unwrap()
        .starts_with("NoCredits: "));
    assert!(t.run_started_actions().is_empty(), "no action started");
    assert!(ai.requests().is_empty(), "nothing sent to Cloud AI");
    assert_eq!(
        view(&mut t, "bob", "cloudAiCall", json!({ "meetingId": id })),
        "none"
    );

    // A pack bought: the same meeting goes through.
    bill.set_balance("calls", 10);
    analyze_and_land(&mut t, &ai, &id);
    assert_eq!(bill.balance("calls"), 9);
}

#[test]
fn there_are_no_free_calls() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let bill = common::FakeBilling::install(&mut t);
    bill.configure();
    let status = view(&mut t, "bob", "billingStatus", json!({}));
    assert_eq!(status["account"]["balances"], json!({}));
    assert!(
        status.get("trialCalls").is_none(),
        "no trial on the page: {status}"
    );

    // A set-up workspace that never bought anything: refused at once, nothing granted.
    let id = meeting(&mut t, "One");
    let (_, fields) = refusal(analyze(&mut t, &id));
    assert_eq!(fields["code"], "no_credits");
    let upload = upload(&mut t);
    let (_, fields) = refusal(t.as_("bob").call(
        "transcribePiece",
        json!({ "meetingId": upload, "index": 0, "startMs": 0, "mime": "audio/ogg", "audio": PIECE, "language": "en" }),
    ));
    assert_eq!(fields["code"], "no_credits");
    assert!(bill.calls("grant").is_empty(), "nothing granted, ever");
    assert_eq!(bill.balance("calls"), 0);
    assert!(ai.requests().is_empty());
}

#[test]
fn a_piece_out_of_calls_is_refused_before_it_is_sent() {
    let (mut t, ai, _bill) = billed(0);
    let id = upload(&mut t);
    let (code, fields) = refusal(t.as_("bob").call(
        "transcribePiece",
        json!({ "meetingId": id, "index": 0, "startMs": 0, "mime": "audio/ogg", "audio": PIECE, "language": "en" }),
    ));
    assert_eq!(
        (code.as_str(), &fields["code"]),
        ("CloudAi", &json!("no_credits"))
    );
    assert!(t.run_started_actions().is_empty());
    assert!(ai.requests().is_empty());
    let pieces = view(
        &mut t,
        "bob",
        "transcribing",
        json!({ "meetingId": id, "fromIndex": 0 }),
    );
    assert_eq!(pieces, json!([]), "the piece is not recorded as sent");
}

#[test]
fn while_billing_is_not_set_up_nothing_is_charged() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let bill = common::FakeBilling::install(&mut t);
    let id = meeting(&mut t, "Launch sync");
    analyze_and_land(&mut t, &ai, &id);
    let saved = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(saved["summary"], "Launch on Friday.");
    assert_eq!(bill.calls("hold").len(), 1);
    assert!(
        bill.calls("spend").is_empty(),
        "nothing held, nothing spent"
    );
    assert!(bill.calls("grant").is_empty());
    assert_eq!(bill.balance("calls"), 0);
    assert_eq!(
        view(&mut t, "bob", "cloudAiCall", json!({ "meetingId": id })),
        "free"
    );
    let status = view(&mut t, "bob", "billingStatus", json!({}));
    assert_eq!(status["linked"], true);
    assert_eq!(status["account"]["configured"], false);
    assert_eq!(view(&mut t, "bob", "billingCatalog", json!({})), json!([]));
}

#[test]
fn a_workspace_without_a_billing_member_works_as_before() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = meeting(&mut t, "Launch sync");
    analyze_and_land(&mut t, &ai, &id);
    let saved = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(saved["summary"], "Launch on Friday.");
    let status = view(&mut t, "bob", "billingStatus", json!({}));
    assert_eq!(status["linked"], false);
    assert_eq!(status["account"], Value::Null);
    assert_eq!(view(&mut t, "bob", "billingCatalog", json!({})), json!([]));
    let (code, fields) = refusal(t.as_("bob").call(
        "billingCheckout",
        json!({ "priceId": "price_x", "returnUrl": "https://sylence.example/#/billing" }),
    ));
    assert_eq!(
        (code.as_str(), &fields["code"]),
        ("Billing", &json!("NotLinked"))
    );
}

#[test]
fn a_fatal_refusal_when_sent_gives_the_call_back() {
    let (mut t, ai, bill) = billed(2);
    let id = meeting(&mut t, "Launch sync");
    ai.refuse("NoAccess", json!({}));
    analyze(&mut t, &id).expect("held and started");
    assert_eq!(bill.balance("calls"), 1);
    let failed = t
        .run_started_actions()
        .into_iter()
        .filter(Result::is_err)
        .count();
    assert_eq!(failed, 3, "every request refused");
    assert_eq!(bill.calls("release"), [json!({ "key": key(&id, 1) })]);
    assert_eq!(bill.balance("calls"), 2, "given back");
    assert!(!bill.held(&key(&id, 1)));
    assert_eq!(
        view(&mut t, "bob", "cloudAiCall", json!({ "meetingId": id })),
        "none"
    );

    // Set up again, the next run holds anew.
    ai.accept();
    analyze_and_land(&mut t, &ai, &id);
    assert_eq!(bill.calls("hold").len(), 2);
    assert_eq!(bill.balance("calls"), 1);
}

#[test]
fn a_fatal_failure_after_sending_gives_the_call_back_and_a_retryable_one_keeps_it() {
    let (mut t, ai, bill) = billed(2);
    let id = meeting(&mut t, "Launch sync");

    // Worth a retry: the call stays held for it.
    ai.fail_with_code("timed_out");
    analyze(&mut t, &id).unwrap();
    sent(t.run_started_actions());
    sent(ai.land(&mut t, |_| Err("no answer".to_owned())));
    assert!(bill.calls("release").is_empty());
    assert!(bill.held(&key(&id, 1)));
    assert_eq!(bill.balance("calls"), 1);

    // The retry uses the same hold; this time the setup is broken for good.
    ai.fail_with_code("egress_off");
    analyze(&mut t, &id).unwrap();
    assert_eq!(bill.calls("hold").len(), 1, "the held call is reused");
    sent(t.run_started_actions());
    sent(ai.land(&mut t, |_| Err("no answer".to_owned())));
    assert_eq!(bill.calls("release").len(), 1);
    assert_eq!(bill.balance("calls"), 2, "nothing was saved: given back");
    let failures = common::ai_failures(&t, "bob");
    assert_eq!(failures.last().unwrap()["code"], "egress_off");
}

#[test]
fn a_failure_after_an_answer_was_saved_keeps_the_meeting_charged() {
    let (mut t, ai, bill) = billed(2);
    let id = meeting(&mut t, "Launch sync");
    analyze(&mut t, &id).unwrap();
    sent(t.run_started_actions());
    // The people land; the summary fails for good afterwards.
    sent(ai.land_where(
        &mut t,
        |r| common::instructions(r).contains("one participant"),
        model_answer,
    ));
    assert_eq!(bill.calls("spend").len(), 1);
    ai.fail_with_code("egress_off");
    sent(ai.land(&mut t, |_| Err("no answer".to_owned())));
    assert!(bill.calls("release").is_empty(), "something was saved");
    assert!(bill.charged(&key(&id, 1)));
    assert_eq!(bill.balance("calls"), 1);
}

#[test]
fn a_review_costs_one_call_per_meeting_collection_and_brief() {
    let (mut t, ai, bill) = billed(10);
    let (f, m) = reviewed(&mut t, &ai);
    let first = held_keys(&bill);
    assert_eq!(first.len(), 1);
    assert!(
        first[0].starts_with(&format!("review:{m}:{f}:")),
        "{first:?}"
    );
    assert!(bill.charged(&first[0]));
    assert_eq!(bill.calls("spend"), [json!({ "key": first[0] })]);
    assert_eq!(bill.balance("calls"), 9);

    // The same brief: the same answer, free.
    review(&mut t, &f, &m).unwrap();
    sent(t.run_started_actions());
    sent(ai.land(&mut t, review_answer));
    assert_eq!(bill.calls("hold").len(), 1);
    assert_eq!(bill.balance("calls"), 9);

    // The brief edited: a new review, a new call.
    set_brief(&mut t, &f, "Staff engineer");
    review(&mut t, &f, &m).unwrap();
    sent(t.run_started_actions());
    sent(ai.land(&mut t, review_answer));
    let keys = held_keys(&bill);
    assert_eq!(keys.len(), 2);
    assert_ne!(keys[1], keys[0]);
    assert!(keys[1].starts_with(&format!("review:{m}:{f}:")));
    assert_eq!(bill.balance("calls"), 8);

    // Back to the first brief: charged before, free again.
    set_brief(&mut t, &f, "Engineer");
    review(&mut t, &f, &m).unwrap();
    sent(t.run_started_actions());
    sent(ai.land(&mut t, review_answer));
    assert_eq!(bill.calls("hold").len(), 2, "Sylence's note: charged");
    assert_eq!(bill.balance("calls"), 8);

    // Another collection with the same brief is its own review.
    let g = collection(&mut t, "Engineer");
    call(
        &mut t,
        "bob",
        "addToFolder",
        json!({ "folderId": g, "meetingId": m }),
    );
    review(&mut t, &g, &m).unwrap();
    sent(t.run_started_actions());
    sent(ai.land(&mut t, review_answer));
    assert!(held_keys(&bill)[2].starts_with(&format!("review:{m}:{g}:")));
    assert_eq!(bill.balance("calls"), 7);

    // Analysing the reviewed meeting is its own call too.
    analyze_and_land(&mut t, &ai, &m);
    assert_eq!(held_keys(&bill)[3], key(&m, 1));
    assert_eq!(bill.balance("calls"), 6);
}

#[test]
fn a_review_out_of_calls_is_refused_before_it_is_sent() {
    let (mut t, ai, bill) = billed(0);
    let f = collection(&mut t, "Engineer");
    let m = meeting(&mut t, "Eve, round 1");
    call(
        &mut t,
        "bob",
        "addToFolder",
        json!({ "folderId": f, "meetingId": m }),
    );
    let (code, fields) = refusal(review(&mut t, &f, &m));
    assert_eq!(
        (code.as_str(), &fields["code"]),
        ("CloudAi", &json!("no_credits"))
    );
    assert!(t.run_started_actions().is_empty());
    assert!(ai.requests().is_empty());
    assert!(bill.calls("grant").is_empty());
}

#[test]
fn every_comparison_run_costs_one_call() {
    let (mut t, ai, bill) = billed(3);
    let (f, _) = reviewed(&mut t, &ai);
    assert_eq!(bill.balance("calls"), 2);

    rank(&mut t, &f).expect("compared");
    let keys = held_keys(&bill);
    assert_eq!(keys.len(), 2);
    assert!(keys[1].starts_with("rank:"), "{keys:?}");
    assert!(bill.held(&keys[1]), "held before anything is sent");
    assert_eq!(bill.balance("calls"), 1);
    let sent_before = ai.requests().len();
    sent(t.run_started_actions());
    assert_eq!(ai.requests().len(), sent_before + 1);
    sent(ai.land(&mut t, review_answer));
    assert!(bill.charged(&keys[1]));
    assert_eq!(bill.calls("spend").len(), 2);
    let report = view(&mut t, "bob", "lensReport", json!({ "folderId": f }));
    assert_eq!(report["reason"], "Deepest answers on consensus.");

    // The same collection compared again: another run, another call.
    rank(&mut t, &f).unwrap();
    sent(t.run_started_actions());
    sent(ai.land(&mut t, review_answer));
    let keys = held_keys(&bill);
    assert_eq!(keys.len(), 3);
    assert!(keys[2].starts_with("rank:"));
    assert_ne!(keys[2], keys[1], "a key per run");
    assert_eq!(bill.balance("calls"), 0);

    // Out of calls: refused before anything is sent.
    let sent_before = ai.requests().len();
    let (code, fields) = refusal(rank(&mut t, &f));
    assert_eq!(
        (code.as_str(), &fields["code"]),
        ("CloudAi", &json!("no_credits"))
    );
    assert!(fields["message"]
        .as_str()
        .unwrap()
        .starts_with("NoCredits: "));
    assert!(t.run_started_actions().is_empty());
    assert_eq!(ai.requests().len(), sent_before);
}

#[test]
fn a_comparison_that_fails_for_good_gives_its_call_back() {
    let (mut t, ai, bill) = billed(2);
    let (f, _) = reviewed(&mut t, &ai);
    assert_eq!(bill.balance("calls"), 1);

    // Refused when sent.
    ai.refuse("NoAccess", json!({}));
    rank(&mut t, &f).unwrap();
    assert_eq!(bill.balance("calls"), 0);
    let failed = t
        .run_started_actions()
        .into_iter()
        .filter(Result::is_err)
        .count();
    assert_eq!(failed, 1);
    let run = held_keys(&bill)[1].clone();
    assert_eq!(bill.calls("release"), [json!({ "key": run })]);
    assert_eq!(bill.balance("calls"), 1, "given back");

    // Failed for good after it was sent, nothing saved.
    ai.accept();
    ai.fail_with_code("egress_off");
    rank(&mut t, &f).unwrap();
    sent(t.run_started_actions());
    sent(ai.land(&mut t, |_| Err("no answer".to_owned())));
    assert_eq!(bill.calls("release").len(), 2);
    assert_eq!(bill.balance("calls"), 1, "given back");
    assert_eq!(bill.calls("spend").len(), 1, "only the review was spent");
}

#[test]
fn the_page_reads_and_buys_billing_through_sylence() {
    let (mut t, _ai, bill) = billed(3);
    bill.entitle("pro", "active");
    let status = view(&mut t, "bob", "billingStatus", json!({}));
    assert_eq!(status["linked"], true);
    assert_eq!(status["account"]["configured"], true);
    assert_eq!(status["account"]["balances"]["calls"], 3);
    assert_eq!(status["account"]["entitlements"][0]["name"], "pro");
    // A member buys; only the owner and admins manage billing.
    assert_eq!(
        (&status["canBuy"], &status["canManage"], &status["owner"]),
        (&json!(true), &json!(false), &json!(false))
    );
    let owner = view(&mut t, "owner", "billingStatus", json!({}));
    assert_eq!(
        (&owner["canBuy"], &owner["canManage"], &owner["owner"]),
        (&json!(true), &json!(true), &json!(true))
    );
    let admin = view(&mut t, "ada", "billingStatus", json!({}));
    assert_eq!(
        (&admin["canBuy"], &admin["canManage"], &admin["owner"]),
        (&json!(true), &json!(true), &json!(false))
    );
    let guest = view(&mut t, "gus", "billingStatus", json!({}));
    assert_eq!(
        (&guest["canBuy"], &guest["canManage"]),
        (&json!(false), &json!(false))
    );

    let catalog = view(&mut t, "bob", "billingCatalog", json!({}));
    assert_eq!(catalog[0]["priceId"], common::PACK_PRICE);
    assert_eq!(catalog[0]["unitAmount"], "1400");
    assert_eq!(catalog[0]["units"], 10);

    // A guest does not buy for the workspace.
    let (code, _) = refusal(t.as_("gus").call(
        "billingCheckout",
        json!({ "priceId": common::PACK_PRICE, "returnUrl": "https://sylence.example/#/billing" }),
    ));
    assert_eq!(code, "Forbidden");
    assert!(bill.calls("checkout").is_empty());

    let checkout = call(
        &mut t,
        "cy",
        "billingCheckout",
        json!({ "priceId": common::PACK_PRICE, "returnUrl": "https://sylence.example/#/billing" }),
    );
    assert_eq!(
        bill.calls("checkout"),
        [
            json!({ "priceId": common::PACK_PRICE, "returnUrl": "https://sylence.example/#/billing" })
        ]
    );
    let session = checkout["sessionId"].as_str().unwrap().to_owned();
    assert!(checkout["url"].as_str().unwrap().starts_with("https://"));

    let confirmed = call(
        &mut t,
        "cy",
        "billingConfirm",
        json!({ "sessionId": session }),
    );
    assert_eq!(confirmed["applied"], true);
    assert_eq!(confirmed["account"]["balances"]["calls"], 13);
    // Confirmed again, nothing more is added.
    let again = call(
        &mut t,
        "cy",
        "billingConfirm",
        json!({ "sessionId": session }),
    );
    assert_eq!(again["applied"], false);
    assert_eq!(bill.balance("calls"), 13);

    let refreshed = call(&mut t, "cy", "billingRefresh", json!({}));
    assert_eq!(refreshed["checked"], "none");
    let catalog = call(&mut t, "cy", "billingRefreshCatalog", json!({}));
    assert_eq!(catalog.as_array().unwrap().len(), 1);
}

#[test]
fn only_the_owner_and_admins_open_the_customer_portal() {
    let (mut t, _ai, bill) = billed(3);
    let back = json!({ "returnUrl": "https://sylence.example/#/billing" });
    // A member bought once: the workspace has a customer.
    let checkout = call(
        &mut t,
        "cy",
        "billingCheckout",
        json!({ "priceId": common::PACK_PRICE, "returnUrl": "https://sylence.example/#/billing" }),
    );
    call(
        &mut t,
        "cy",
        "billingConfirm",
        json!({ "sessionId": checkout["sessionId"] }),
    );
    for who in ["bob", "gus"] {
        let (code, fields) = refusal(t.as_(who).call("billingPortal", back.clone()));
        assert_eq!(code, "Forbidden", "{who}");
        assert!(
            fields["message"].as_str().unwrap().contains("admins"),
            "{who}: {fields}"
        );
    }
    assert!(
        bill.calls("portal").is_empty(),
        "refused before Billing is asked"
    );
    for who in ["owner", "ada"] {
        let portal = call(&mut t, who, "billingPortal", back.clone());
        assert!(portal["url"].as_str().unwrap().starts_with("https://"));
    }
    assert_eq!(bill.calls("portal").len(), 2);
}

#[test]
fn the_members_refusals_reach_the_page_by_code() {
    let (mut t, _ai, bill) = billed(0);
    let (code, fields) = refusal(t.as_("owner").call(
        "billingPortal",
        json!({ "returnUrl": "https://sylence.example/#/billing" }),
    ));
    assert_eq!(
        (code.as_str(), &fields["code"]),
        ("Billing", &json!("NoCustomer"))
    );
    assert!(fields["message"]
        .as_str()
        .unwrap()
        .starts_with("NoCustomer: "));

    bill.refuse_next(
        "Stripe",
        json!({ "status": 402, "kind": "card_error", "code": "card_declined" }),
    );
    let (_, fields) = refusal(t.as_("bob").call(
        "billingCheckout",
        json!({ "priceId": common::PACK_PRICE, "returnUrl": "https://sylence.example/#/billing" }),
    ));
    assert_eq!(fields["code"], "Stripe");
    assert!(fields["message"]
        .as_str()
        .unwrap()
        .contains("card_declined"));

    let (_, fields) = refusal(t.as_("bob").call(
        "billingCheckout",
        json!({ "priceId": "price_gone", "returnUrl": "https://sylence.example/#/billing" }),
    ));
    assert_eq!(fields["code"], "UnknownPrice");

    // The node has not approved the payment service's host for this release yet.
    bill.refuse_next(
        "Fetch",
        json!({ "message": "NotApproved: api.stripe.com is not approved for this release" }),
    );
    let (_, fields) = refusal(t.as_("bob").call(
        "billingCheckout",
        json!({ "priceId": common::PACK_PRICE, "returnUrl": "https://sylence.example/#/billing" }),
    ));
    assert_eq!(fields["code"], "NotApproved");
}

#[test]
fn only_the_apps_own_actions_and_cloud_ai_settle_a_call() {
    let (mut t, _ai, bill) = billed(2);
    let id = meeting(&mut t, "Launch sync");
    analyze(&mut t, &id).unwrap();
    // Another app cannot drop the meeting's held call, nor read Sylence's notes.
    let other = t.deliver("other-app", "dropHeldCall", json!({ "key": key(&id, 1) }));
    assert_eq!(refusal(other).0, "Forbidden");
    assert!(bill.held(&key(&id, 1)));
}

#[test]
fn an_answer_saved_after_the_call_was_given_back_is_charged() {
    let (mut t, ai, bill) = billed(1);
    let id = upload(&mut t);
    let piece = |t: &mut TestApp, index: u32| {
        call(
            t,
            "bob",
            "transcribePiece",
            json!({ "meetingId": id, "index": index, "startMs": index * 30_000, "mime": "audio/ogg",
                    "audio": PIECE, "language": "en" }),
        );
    };
    // The first piece is out with Cloud AI; the second is refused for good.
    piece(&mut t, 0);
    sent(t.run_started_actions());
    ai.refuse("NoAccess", json!({}));
    piece(&mut t, 1);
    let _ = t.run_started_actions();
    assert_eq!(bill.calls("release").len(), 1);
    assert_eq!(bill.balance("calls"), 1);

    // The first piece's answer is saved after all: the meeting is charged, not free.
    let transcript =
        json!({ "text": "", "segments": [{ "start": 0.0, "end": 2.0, "text": "Hello there" }],
                             "duration": 30.0 })
        .to_string();
    sent(ai.land(&mut t, |_| Ok(transcript.clone())));
    assert!(bill.charged(&key(&id, 0)));
    assert_eq!(bill.balance("calls"), 0);

    // Its later Cloud AI work asks the member, which answers it charged.
    ai.accept();
    piece(&mut t, 2);
    assert_eq!(bill.calls("hold").len(), 3);
    assert_eq!(bill.balance("calls"), 0);
}

#[test]
fn the_page_reads_whether_a_review_would_use_a_call() {
    let (mut t, ai, _bill) = billed(5);
    let state = |t: &mut TestApp, f: &str, m: &str| {
        view(
            t,
            "cy",
            "cloudAiReviewCall",
            json!({ "folderId": f, "meetingId": m }),
        )
    };
    let f = collection(&mut t, "Engineer");
    let m = meeting(&mut t, "Eve, round 1");
    call(
        &mut t,
        "bob",
        "addToFolder",
        json!({ "folderId": f, "meetingId": m }),
    );
    assert_eq!(state(&mut t, &f, &m), "none");
    review(&mut t, &f, &m).unwrap();
    assert_eq!(state(&mut t, &f, &m), "held");
    sent(t.run_started_actions());
    sent(ai.land(&mut t, review_answer));
    assert_eq!(state(&mut t, &f, &m), "charged");
    set_brief(&mut t, &f, "Staff engineer");
    assert_eq!(state(&mut t, &f, &m), "none", "a new brief is a new review");
}
