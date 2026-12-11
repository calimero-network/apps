//! Cloud AI calls through the workspace's Billing member, on core's real wasmtime engine
//! (`TestApp`), with the stand-in in `common` answering as Billing does: one call held per
//! meeting whatever its requests, spent on the first answer saved, given back on a fatal
//! failure before any, free again for a meeting charged before, the trial once billing is
//! set up, nothing charged while it is not, and the page's billing calls passed on.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use std::path::PathBuf;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};

const MODEL: &str = "Qwen/Qwen3.6-35B-A3B-FP8";
const PIECE: &str = "T2dnUwACAAAAAAAAAAA";

/// The owner, two members and a guest.
fn app() -> TestApp {
    common::app(Org::new().members(["bob", "cy"]).guests(["gus"]))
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

/// A meeting bob recorded, two people speaking: Analyze sends three requests.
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

/// Uses the workspace's trial up: two meetings analysed, out of calls after.
fn use_trial(t: &mut TestApp, ai: &common::FakeInference, bill: &common::FakeBilling) {
    assert_eq!(bill.balance("calls"), 0);
    for title in ["Trial one", "Trial two"] {
        let id = meeting(t, title);
        analyze_and_land(t, ai, &id);
    }
    assert_eq!(bill.calls("grant").len(), 1);
    assert_eq!(bill.balance("calls"), 0);
}

fn key(id: &str) -> String {
    format!("meeting:{id}")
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
    // One hold for the meeting, before anything is sent.
    assert_eq!(
        bill.calls("hold"),
        [json!({ "balance": "calls", "key": key(&id), "units": 1, "ttlSecs": 900 })]
    );
    assert!(bill.held(&key(&id)));
    assert_eq!(bill.balance("calls"), 4);
    assert_eq!(
        view(&mut t, "bob", "cloudAiCall", json!({ "meetingId": id })),
        "held"
    );
    sent(t.run_started_actions());
    assert_eq!(ai.requests().len(), 3);

    // The first answer saved spends it; the others find it charged.
    sent(ai.land(&mut t, model_answer));
    assert_eq!(bill.calls("spend"), [json!({ "key": key(&id) })]);
    assert!(bill.charged(&key(&id)));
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
fn running_cloud_ai_again_on_a_charged_meeting_is_free() {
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
    assert_eq!(bill.calls("hold").len(), 2);
    assert_eq!(bill.balance("calls"), 0);
    assert!(common::ai_failures(&t, "bob").is_empty());
}

#[test]
fn every_piece_of_a_recording_and_its_analysis_share_the_meetings_call() {
    let (mut t, ai, bill) = billed(3);
    let id = call(
        &mut t,
        "bob",
        "startMeeting",
        json!({ "title": "Upload", "platform": "upload", "url": "", "model": "Cloud AI", "language": "en" }),
    )
    .as_str()
    .unwrap()
    .to_owned();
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
    assert_eq!(bill.calls("hold").len(), 1);
    assert_eq!(bill.balance("calls"), 2);
    sent(t.run_started_actions());
    let transcript =
        json!({ "text": "", "segments": [{ "start": 0.0, "end": 2.0, "text": "Hello there" }],
                             "duration": 30.0 })
        .to_string();
    sent(ai.land(&mut t, |_| Ok(transcript.clone())));
    assert_eq!(bill.calls("spend").len(), 1);

    // Analysing the transcribed meeting is part of the same call.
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
    use_trial(&mut t, &ai, &bill);
    let sent_before = ai.requests().len();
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
    assert_eq!(ai.requests().len(), sent_before, "nothing sent to Cloud AI");
    // Its trial was had: no second grant.
    assert_eq!(bill.calls("grant").len(), 1);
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
fn a_piece_out_of_calls_is_refused_before_it_is_sent() {
    let (mut t, ai, bill) = billed(0);
    use_trial(&mut t, &ai, &bill);
    let sent_before = ai.requests().len();
    let id = call(
        &mut t,
        "bob",
        "startMeeting",
        json!({ "title": "Upload", "platform": "upload", "url": "", "model": "Cloud AI", "language": "en" }),
    )
    .as_str()
    .unwrap()
    .to_owned();
    let (code, fields) = refusal(t.as_("bob").call(
        "transcribePiece",
        json!({ "meetingId": id, "index": 0, "startMs": 0, "mime": "audio/ogg", "audio": PIECE, "language": "en" }),
    ));
    assert_eq!(
        (code.as_str(), &fields["code"]),
        ("CloudAi", &json!("no_credits"))
    );
    assert!(t.run_started_actions().is_empty());
    assert_eq!(ai.requests().len(), sent_before);
    let pieces = view(
        &mut t,
        "bob",
        "transcribing",
        json!({ "meetingId": id, "fromIndex": 0 }),
    );
    assert_eq!(pieces, json!([]), "the piece is not recorded as sent");
}

#[test]
fn the_trial_is_granted_once_the_first_time_a_set_up_workspace_runs_out() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let bill = common::FakeBilling::install(&mut t);
    bill.configure();
    let status = view(&mut t, "bob", "billingStatus", json!({}));
    assert_eq!(status["trialCalls"], 2);
    assert_eq!(status["account"]["balances"], json!({}));

    let first = meeting(&mut t, "One");
    analyze_and_land(&mut t, &ai, &first);
    assert_eq!(
        bill.calls("grant"),
        [json!({ "balance": "calls", "units": 2, "reason": "trial" })]
    );
    assert_eq!(bill.balance("calls"), 1);
    let status = view(&mut t, "bob", "billingStatus", json!({}));
    assert_eq!(status["trialCalls"], 0);
    assert_eq!(status["account"]["balances"]["calls"], 1);

    let second = meeting(&mut t, "Two");
    analyze_and_land(&mut t, &ai, &second);
    assert_eq!(bill.balance("calls"), 0);

    let third = meeting(&mut t, "Three");
    let (_, fields) = refusal(analyze(&mut t, &third));
    assert_eq!(fields["code"], "no_credits");
    assert_eq!(bill.calls("grant").len(), 1, "granted once");
}

#[test]
fn while_billing_is_not_set_up_nothing_is_charged_or_granted() {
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
    assert!(
        bill.calls("grant").is_empty(),
        "no trial before billing is set up"
    );
    assert_eq!(bill.balance("calls"), 0);
    assert_eq!(
        view(&mut t, "bob", "cloudAiCall", json!({ "meetingId": id })),
        "free"
    );
    let status = view(&mut t, "bob", "billingStatus", json!({}));
    assert_eq!(status["linked"], true);
    assert_eq!(status["account"]["configured"], false);
    assert_eq!(status["trialCalls"], 0);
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
    assert_eq!(bill.calls("release"), [json!({ "key": key(&id) })]);
    assert_eq!(bill.balance("calls"), 2, "given back");
    assert!(!bill.held(&key(&id)));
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
    assert!(bill.held(&key(&id)));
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
    assert!(bill.charged(&key(&id)));
    assert_eq!(bill.balance("calls"), 1);
}

#[test]
fn a_review_holds_its_calls_call_and_a_comparison_holds_none() {
    let (mut t, ai, bill) = billed(5);
    let folder = call(
        &mut t,
        "bob",
        "createFolder",
        json!({ "name": "Hiring", "kind": "interview" }),
    );
    let f = folder["id"].as_str().unwrap().to_owned();
    call(
        &mut t,
        "bob",
        "setBrief",
        json!({ "folderId": f, "brief": { "role": "Engineer", "needs": "", "lookFor": "",
                 "questions": ["Leader election"], "criteria": [{ "name": "Systems", "weight": 1 }] } }),
    );
    let m = meeting(&mut t, "Eve, round 1");
    call(
        &mut t,
        "bob",
        "addToFolder",
        json!({ "folderId": f, "meetingId": m }),
    );
    call(
        &mut t,
        "cy",
        "reviewWithAi",
        json!({ "folderId": f, "meetingId": m, "candidate": "Eve", "name": "Eve", "attitude": null,
                "model": MODEL, "key": "k1" }),
    );
    assert_eq!(
        bill.calls("hold"),
        [json!({ "balance": "calls", "key": key(&m), "units": 1, "ttlSecs": 900 })]
    );
    assert_eq!(bill.balance("calls"), 4);
    sent(t.run_started_actions());
    let _ = ai.requests();
    let answer = json!({ "attitude": { "score": 1, "note": "" },
                         "answers": [{ "question": "Leader election", "score": 4, "note": "",
                                       "quotes": [] }],
                         "criteria": [{ "name": "Systems", "score": 4, "note": "" }],
                         "risk": "", "summary": "Strong." })
    .to_string();
    sent(ai.land(&mut t, |_| Ok(answer.clone())));
    assert_eq!(bill.calls("spend").len(), 1);

    // Analysing the reviewed call is free: it is the same call.
    analyze_and_land(&mut t, &ai, &m);
    assert_eq!(bill.calls("hold").len(), 1);
    assert_eq!(bill.balance("calls"), 4);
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
    // Not out of calls yet: the trial is still to come.
    assert_eq!(status["trialCalls"], 2);
    assert_eq!(
        (&status["canBuy"], &status["owner"]),
        (&json!(true), &json!(false))
    );
    let owner = view(&mut t, "owner", "billingStatus", json!({}));
    assert_eq!(
        (&owner["canBuy"], &owner["owner"]),
        (&json!(true), &json!(true))
    );
    let guest = view(&mut t, "gus", "billingStatus", json!({}));
    assert_eq!(guest["canBuy"], false);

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

    let portal = call(
        &mut t,
        "cy",
        "billingPortal",
        json!({ "returnUrl": "https://sylence.example/#/billing" }),
    );
    assert!(portal["url"].as_str().unwrap().starts_with("https://"));
    let refreshed = call(&mut t, "cy", "billingRefresh", json!({}));
    assert_eq!(refreshed["checked"], "none");
    let catalog = call(&mut t, "cy", "billingRefreshCatalog", json!({}));
    assert_eq!(catalog.as_array().unwrap().len(), 1);
}

#[test]
fn the_members_refusals_reach_the_page_by_code() {
    let (mut t, _ai, bill) = billed(0);
    let (code, fields) = refusal(t.as_("bob").call(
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
    // Another app cannot drop the meeting's held call.
    let other = t.deliver("other-app", "dropHeldCall", json!({ "meetingId": id }));
    assert_eq!(refusal(other).0, "Forbidden");
    assert!(bill.held(&key(&id)));
}

#[test]
fn an_answer_saved_after_the_call_was_given_back_is_charged() {
    let (mut t, ai, bill) = billed(1);
    let id = call(
        &mut t,
        "bob",
        "startMeeting",
        json!({ "title": "Upload", "platform": "upload", "url": "", "model": "Cloud AI", "language": "en" }),
    )
    .as_str()
    .unwrap()
    .to_owned();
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
    assert!(bill.charged(&key(&id)));
    assert_eq!(bill.balance("calls"), 0);

    // Its later Cloud AI work asks the member, which answers it charged.
    ai.accept();
    piece(&mut t, 2);
    assert_eq!(bill.calls("hold").len(), 3);
    assert_eq!(bill.balance("calls"), 0);
}
