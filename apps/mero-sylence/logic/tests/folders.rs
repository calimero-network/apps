//! Collections and their lens on core's real wasmtime engine (`TestApp`): who
//! may make, change and delete a collection, the limits, meetings in several
//! collections, a deleted meeting leaving every collection, the brief, saved
//! reviews and comparisons, and the Cloud AI path with a mocked model.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};

/// The owner, an org admin, two members and a guest.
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

fn code(result: Result<Value, Failure>) -> String {
    match result {
        Err(Failure::App { code, .. }) => code,
        other => panic!("expected an app error, got {other:?}"),
    }
}

fn folder(t: &mut TestApp, who: &str, name: &str, kind: &str) -> String {
    call(
        t,
        who,
        "createFolder",
        json!({ "name": name, "kind": kind }),
    )["id"]
        .as_str()
        .expect("an id")
        .to_owned()
}

/// A call by `who`: an interviewer (the recorder) and Eve, the candidate.
fn meeting(t: &mut TestApp, who: &str, title: &str) -> String {
    let id = call(
        t,
        who,
        "startMeeting",
        json!({ "title": title, "platform": "meet", "url": "", "model": "m", "language": "en" }),
    )
    .as_str()
    .expect("an id")
    .to_owned();
    let line = |seq: u32, speaker: &str, name: &str, text: &str| {
        json!({ "seq": seq, "startMs": seq * 10_000, "endMs": seq * 10_000 + 5_000,
                "speaker": speaker, "name": name, "text": text })
    };
    call(
        t,
        who,
        "appendSegments",
        json!({ "meetingId": id, "segments": [
            line(0, "you", "", "How would you design leader election?"),
            line(1, "others", "Eve", "I would use Raft with randomized timeouts."),
            line(2, "you", "", "What about split brain?"),
            line(3, "others", "Eve", "A majority quorum prevents two leaders."),
        ] }),
    );
    id
}

fn add(t: &mut TestApp, who: &str, folder: &str, meeting: &str) -> Result<Value, Failure> {
    t.as_(who).call(
        "addToFolder",
        json!({ "folderId": folder, "meetingId": meeting }),
    )
}

/// A Cloud AI model a lens may ask (`ai::CLOUD_MODELS`).
const MODEL: &str = "z-ai/glm-5.3-flash";

fn brief() -> Value {
    json!({
        "role": "Backend engineer",
        "needs": "Distributed systems",
        "lookFor": "Clear reasoning",
        "questions": ["Consensus", "  "],
        "criteria": [{ "name": "Systems", "weight": 3 }, { "name": "Communication", "weight": 1 }],
    })
}

fn review(key: &str) -> Value {
    json!({
        "key": key, "candidate": "Eve", "name": "Eve", "model": "local",
        "attitude": { "score": 80, "note": "Engaged" },
        "answers": [
            { "question": "Leader election", "score": 90, "note": "Correct", "confidence": 100,
              "quotes": [{ "seq": 1, "startMs": 10000, "text": "Raft with randomized timeouts" }] },
            { "question": "Split brain", "score": 70, "note": "Right idea", "confidence": 50, "quotes": [] },
        ],
        "criteria": [{ "name": "Systems", "score": 80, "note": "" }, { "name": "Communication", "score": 60, "note": "" }],
        "risk": "No production stories", "summary": "Solid.",
    })
}

#[test]
fn anyone_makes_a_collection_and_only_its_maker_the_owner_or_an_admin_changes_it() {
    let mut t = app();
    let f = folder(&mut t, "bob", "  Q1 hiring  ", "plain");
    let listed = view(&mut t, "bob", "listFolders", json!({}));
    assert_eq!(listed[0]["name"], "Q1 hiring");
    assert_eq!(listed[0]["kind"], "plain");
    assert_eq!(listed[0]["createdBy"], "bob");
    assert_eq!(listed[0]["canManage"], true);
    assert_eq!(
        view(&mut t, "cy", "listFolders", json!({}))[0]["canManage"],
        false
    );
    assert_eq!(
        view(&mut t, "ada", "listFolders", json!({}))[0]["canManage"],
        true
    );

    let other = t
        .as_("cy")
        .call("renameFolder", json!({ "folderId": f, "name": "Mine" }));
    assert_eq!(code(other), "Forbidden");
    let other = t.as_("cy").call("deleteFolder", json!({ "folderId": f }));
    assert_eq!(code(other), "Forbidden");
    let other = t.as_("cy").call(
        "setFolderKind",
        json!({ "folderId": f, "kind": "interview" }),
    );
    assert_eq!(code(other), "Forbidden");

    call(
        &mut t,
        "bob",
        "renameFolder",
        json!({ "folderId": f, "name": "Hiring" }),
    );
    call(
        &mut t,
        "owner",
        "setFolderKind",
        json!({ "folderId": f, "kind": "interview" }),
    );
    let got = view(&mut t, "cy", "getFolder", json!({ "folderId": f }));
    assert_eq!(got["name"], "Hiring");
    assert_eq!(got["kind"], "interview");
    call(&mut t, "ada", "deleteFolder", json!({ "folderId": f }));
    assert_eq!(view(&mut t, "bob", "listFolders", json!({})), json!([]));
    let gone = t.as_("bob").view("getFolder", json!({ "folderId": f }));
    assert_eq!(code(gone), "NotFound");
}

#[test]
fn names_and_kinds_are_checked() {
    let mut t = app();
    let empty = t
        .as_("bob")
        .call("createFolder", json!({ "name": "  ", "kind": "plain" }));
    assert_eq!(code(empty), "Invalid");
    let long = t.as_("bob").call(
        "createFolder",
        json!({ "name": "n".repeat(81), "kind": "plain" }),
    );
    assert_eq!(code(long), "Invalid");
    let kind = t
        .as_("bob")
        .call("createFolder", json!({ "name": "x", "kind": "secret" }));
    assert_eq!(code(kind), "Invalid");
    folder(&mut t, "bob", &"n".repeat(80), "INTERVIEW");
}

#[test]
fn a_workspace_keeps_at_most_200_collections() {
    let mut t = app();
    for i in 0..200 {
        folder(&mut t, "bob", &format!("F{i}"), "plain");
    }
    let over = t.as_("bob").call(
        "createFolder",
        json!({ "name": "one more", "kind": "plain" }),
    );
    assert_eq!(code(over), "Refused");
    let all = view(&mut t, "bob", "listFolders", json!({}));
    assert_eq!(all.as_array().unwrap().len(), 200);
}

#[test]
fn a_meeting_can_be_in_several_collections_and_leaves_them_when_deleted() {
    let mut t = app();
    let a = folder(&mut t, "bob", "A", "plain");
    let b = folder(&mut t, "cy", "B", "interview");
    let m = meeting(&mut t, "bob", "Eve, round 1");
    let other = meeting(&mut t, "bob", "Other");
    add(&mut t, "cy", &a, &m).unwrap();
    // Twice changes nothing.
    let again = add(&mut t, "cy", &a, &m).unwrap();
    assert_eq!(again["meetings"], 1);
    add(&mut t, "gus", &b, &m).unwrap();
    add(&mut t, "bob", &b, &other).unwrap();

    let mut ids: Vec<String> = view(&mut t, "bob", "meetingFolders", json!({ "meetingId": m }))
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    ids.sort();
    let mut want = vec![a.clone(), b.clone()];
    want.sort();
    assert_eq!(ids, want);
    let in_a = view(&mut t, "bob", "folderMeetings", json!({ "folderId": a }));
    assert_eq!(in_a[0]["meeting"]["title"], "Eve, round 1");
    assert_eq!(in_a[0]["addedBy"], "cy");

    call(
        &mut t,
        "cy",
        "saveReview",
        json!({ "folderId": b, "meetingId": m, "review": review("k1") }),
    );

    // Deleting the meeting takes it out of both, with its review.
    call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": m }));
    assert_eq!(
        view(&mut t, "bob", "getFolder", json!({ "folderId": a }))["meetings"],
        0
    );
    assert_eq!(
        view(&mut t, "bob", "getFolder", json!({ "folderId": b }))["meetings"],
        1
    );
    assert_eq!(
        view(&mut t, "bob", "folderMeetings", json!({ "folderId": a })),
        json!([])
    );
    assert_eq!(
        view(&mut t, "bob", "lensReviews", json!({ "folderId": b })),
        json!([])
    );
    let gone = add(&mut t, "bob", &a, &m);
    assert_eq!(code(gone), "NotFound");

    // Deleting a collection keeps its meetings.
    call(&mut t, "cy", "deleteFolder", json!({ "folderId": b }));
    view(&mut t, "bob", "getMeeting", json!({ "meetingId": other }));
    assert_eq!(
        view(
            &mut t,
            "bob",
            "meetingFolders",
            json!({ "meetingId": other })
        ),
        json!([])
    );
}

#[test]
fn removing_a_meeting_from_a_collection_keeps_the_meeting() {
    let mut t = app();
    let a = folder(&mut t, "bob", "A", "plain");
    let m = meeting(&mut t, "bob", "Call");
    add(&mut t, "bob", &a, &m).unwrap();
    let after = call(
        &mut t,
        "cy",
        "removeFromFolder",
        json!({ "folderId": a, "meetingId": m }),
    );
    assert_eq!(after["meetings"], 0);
    // Removing it again changes nothing.
    let again = call(
        &mut t,
        "cy",
        "removeFromFolder",
        json!({ "folderId": a, "meetingId": m }),
    );
    assert_eq!(again["meetings"], 0);
    view(&mut t, "bob", "getMeeting", json!({ "meetingId": m }));
}

#[test]
fn a_collection_holds_at_most_100_meetings() {
    let mut t = app();
    let a = folder(&mut t, "bob", "A", "plain");
    for i in 0..100 {
        let m = call(
            &mut t,
            "bob",
            "startMeeting",
            json!({ "title": format!("M{i}"), "platform": "meet", "url": "", "model": "m", "language": "en" }),
        );
        add(&mut t, "bob", &a, m.as_str().unwrap()).unwrap();
    }
    let extra = meeting(&mut t, "bob", "One more");
    assert_eq!(code(add(&mut t, "bob", &a, &extra)), "Refused");
    let all = view(&mut t, "bob", "folderMeetings", json!({ "folderId": a }));
    assert_eq!(all.as_array().unwrap().len(), 100);
}

#[test]
fn the_brief_is_bounded_and_cleaned() {
    let mut t = app();
    let f = folder(&mut t, "bob", "Hiring", "interview");
    let saved = call(
        &mut t,
        "cy",
        "setBrief",
        json!({ "folderId": f, "brief": brief() }),
    );
    assert_eq!(saved["brief"]["questions"], json!(["Consensus"]));
    assert_eq!(saved["briefBy"], "cy");

    let mut b = brief();
    b["criteria"] = json!([{ "name": "X", "weight": 0 }]);
    let bad = t
        .as_("cy")
        .call("setBrief", json!({ "folderId": f, "brief": b }));
    assert_eq!(code(bad), "Invalid");
    let mut b = brief();
    b["criteria"] = json!([{ "name": "X", "weight": 6 }]);
    let bad = t
        .as_("cy")
        .call("setBrief", json!({ "folderId": f, "brief": b }));
    assert_eq!(code(bad), "Invalid");
    let mut b = brief();
    b["criteria"] = json!([{ "name": "X", "weight": 1 }, { "name": "x", "weight": 2 }]);
    let bad = t
        .as_("cy")
        .call("setBrief", json!({ "folderId": f, "brief": b }));
    assert_eq!(code(bad), "Invalid");
    let mut b = brief();
    b["criteria"] = json!((0..9)
        .map(|i| json!({ "name": format!("C{i}"), "weight": 1 }))
        .collect::<Vec<_>>());
    let bad = t
        .as_("cy")
        .call("setBrief", json!({ "folderId": f, "brief": b }));
    assert_eq!(code(bad), "Invalid");
    let mut b = brief();
    b["questions"] = json!(vec!["q"; 13]);
    let bad = t
        .as_("cy")
        .call("setBrief", json!({ "folderId": f, "brief": b }));
    assert_eq!(code(bad), "Invalid");
    let mut b = brief();
    b["needs"] = json!("n".repeat(2_001));
    let bad = t
        .as_("cy")
        .call("setBrief", json!({ "folderId": f, "brief": b }));
    assert_eq!(code(bad), "Invalid");
    let mut b = brief();
    b["role"] = json!("r".repeat(121));
    let bad = t
        .as_("cy")
        .call("setBrief", json!({ "folderId": f, "brief": b }));
    assert_eq!(code(bad), "Invalid");
}

#[test]
fn reviews_are_scored_by_the_contract_and_ranked() {
    let mut t = app();
    let f = folder(&mut t, "bob", "Hiring", "interview");
    call(
        &mut t,
        "bob",
        "setBrief",
        json!({ "folderId": f, "brief": brief() }),
    );
    let m1 = meeting(&mut t, "bob", "Eve");
    let m2 = meeting(&mut t, "bob", "Sam");
    add(&mut t, "bob", &f, &m1).unwrap();
    add(&mut t, "bob", &f, &m2).unwrap();

    let saved = call(
        &mut t,
        "cy",
        "saveReview",
        json!({ "folderId": f, "meetingId": m1, "review": review("k1") }),
    );
    // knowledge = mean(90, 70) = 80; criteria = (80*3 + 60) / 4 = 75;
    // overall = (80*25 + 80*35 + 75*40) / 100 = 78.
    assert_eq!(saved["knowledge"], 80);
    assert_eq!(saved["overall"], 78);
    assert_eq!(saved["updatedBy"], "cy");

    let mut weaker = review("k2");
    weaker["name"] = json!("Sam");
    weaker["attitude"] = json!({ "score": 40, "note": "" });
    call(
        &mut t,
        "cy",
        "saveReview",
        json!({ "folderId": f, "meetingId": m2, "review": weaker }),
    );
    let reviews = view(&mut t, "gus", "lensReviews", json!({ "folderId": f }));
    assert_eq!(reviews[0]["meetingId"], m1.as_str());

    let report = call(
        &mut t,
        "cy",
        "saveReport",
        json!({ "folderId": f, "report": { "key": "r", "model": "local", "best": "", "reason": "", "risks": [] } }),
    );
    assert_eq!(report["best"], m1.as_str());
    assert_eq!(report["order"], json!([m1, m2]));
    assert!(report["reason"]
        .as_str()
        .unwrap()
        .contains("highest overall score"));
    let picked = call(
        &mut t,
        "cy",
        "saveReport",
        json!({ "folderId": f, "report": { "key": "r", "model": "local", "best": m2, "reason": "Better fit", "risks": [{ "meetingId": m1, "text": "Shallow on ops" }] } }),
    );
    assert_eq!(picked["best"], m2.as_str());
    let got = view(&mut t, "bob", "lensReport", json!({ "folderId": f }));
    assert_eq!(got["reason"], "Better fit");
    assert_eq!(got["risks"][0]["text"], "Shallow on ops");
    let stranger = t.as_("cy").call(
        "saveReport",
        json!({ "folderId": f, "report": { "key": "r", "model": "", "best": "abc", "reason": "", "risks": [] } }),
    );
    assert_eq!(code(stranger), "Invalid");
}

#[test]
fn reviews_are_checked() {
    let mut t = app();
    let plain = folder(&mut t, "bob", "Plain", "plain");
    let f = folder(&mut t, "bob", "Hiring", "interview");
    let m = meeting(&mut t, "bob", "Eve");
    let outside = meeting(&mut t, "bob", "Not filed");
    add(&mut t, "bob", &plain, &m).unwrap();
    add(&mut t, "bob", &f, &m).unwrap();
    let not_lens = t.as_("bob").call(
        "saveReview",
        json!({ "folderId": plain, "meetingId": m, "review": review("k") }),
    );
    assert_eq!(code(not_lens), "Refused");
    let not_in = t.as_("bob").call(
        "saveReview",
        json!({ "folderId": f, "meetingId": outside, "review": review("k") }),
    );
    assert_eq!(code(not_in), "NotFound");
    let mut r = review("k");
    r["attitude"]["score"] = json!(101);
    let bad = t.as_("bob").call(
        "saveReview",
        json!({ "folderId": f, "meetingId": m, "review": r }),
    );
    assert_eq!(code(bad), "Invalid");
    let mut r = review("k");
    r["answers"][0]["quotes"] = json!(vec![json!({ "seq": 1, "startMs": 0, "text": "q" }); 4]);
    let bad = t.as_("bob").call(
        "saveReview",
        json!({ "folderId": f, "meetingId": m, "review": r }),
    );
    assert_eq!(code(bad), "Invalid");
    let mut r = review("k");
    r["key"] = json!("k".repeat(65));
    let bad = t.as_("bob").call(
        "saveReview",
        json!({ "folderId": f, "meetingId": m, "review": r }),
    );
    assert_eq!(code(bad), "Invalid");
    let none = t.as_("bob").call(
        "saveReport",
        json!({ "folderId": f, "report": { "key": "r", "model": "", "best": "", "reason": "", "risks": [] } }),
    );
    assert_eq!(code(none), "Refused");
}

#[test]
fn who_is_who_in_a_call_can_be_confirmed() {
    let mut t = app();
    let f = folder(&mut t, "bob", "Hiring", "interview");
    let m = meeting(&mut t, "bob", "Eve");
    let roles = |candidate: &str, interviewers: Value| json!({ "folderId": f, "meetingId": m, "candidate": candidate, "interviewers": interviewers });
    let not_in = t.as_("cy").call("setRoles", roles("Eve", json!(["you"])));
    assert_eq!(code(not_in), "NotFound");
    add(&mut t, "bob", &f, &m).unwrap();
    let both = t.as_("cy").call("setRoles", roles("Eve", json!(["Eve"])));
    assert_eq!(code(both), "Invalid");
    let nobody = t.as_("cy").call("setRoles", roles("", json!(["you"])));
    assert_eq!(code(nobody), "Invalid");
    call(
        &mut t,
        "cy",
        "setRoles",
        roles("Eve", json!(["you", " you "])),
    );
    let row = &view(&mut t, "bob", "folderMeetings", json!({ "folderId": f }))[0];
    assert_eq!(row["candidate"], "Eve");
    assert_eq!(row["interviewers"], json!(["you"]));
    assert_eq!(row["rolesBy"], "cy");
    // An empty candidate goes back to the page's guess.
    call(&mut t, "cy", "setRoles", roles("", json!([])));
    let row = &view(&mut t, "bob", "folderMeetings", json!({ "folderId": f }))[0];
    assert_eq!(row["candidate"], "");
    assert_eq!(row["interviewers"], json!([]));
}

/// The model's answer: a review when asked about one call, else the comparison.
fn model_answer(request: &Value) -> common::Answer {
    let content = if common::instructions(request).contains("read one interview") {
        // Prose around the object, a score as text, a made-up line.
        format!(
            "Here you go: {}",
            json!({ "attitude": { "score": 1, "note": "the model's own, ignored" },
                    "answers": [{ "question": "Leader election", "score": "4.5", "note": "Correct",
                                  "quotes": [{ "line": 1, "text": "Raft with randomized timeouts" },
                                             { "line": 42, "text": "never said" }] }],
                    "criteria": [{ "name": "systems", "score": 4, "note": "" }],
                    "risk": "Little on operations", "summary": "Strong on fundamentals." })
        )
    } else {
        json!({ "best": "C1", "reason": "Deepest answers on consensus.",
                "risks": { "C1": "Little on operations" } })
        .to_string()
    };
    Ok(content)
}

fn sent(results: Vec<Result<Value, Failure>>) {
    for result in results {
        result.expect("handed to Cloud AI and saved");
    }
}

#[test]
fn cloud_ai_reads_each_call_and_then_compares_them() {
    let mut t = app();
    let f = folder(&mut t, "bob", "Hiring", "interview");
    call(
        &mut t,
        "bob",
        "setBrief",
        json!({ "folderId": f, "brief": brief() }),
    );
    let m = meeting(&mut t, "bob", "Eve, round 1");
    add(&mut t, "bob", &f, &m).unwrap();
    let ai = common::FakeInference::install(&mut t);

    call(
        &mut t,
        "cy",
        "reviewWithAi",
        json!({ "folderId": f, "meetingId": m, "candidate": "Eve", "name": "Eve P.", "attitude": { "score": 80, "note": "Calm, mostly positive" }, "model": MODEL, "key": "k1" }),
    );
    sent(t.run_started_actions());
    assert_eq!(
        view(&mut t, "bob", "lensReviews", json!({ "folderId": f })),
        json!([]),
        "nothing saved before the answer lands"
    );
    let asked = ai.requests();
    assert_eq!(asked[0]["model"], MODEL);
    assert_eq!(asked[0]["max_tokens"], 32_768);
    assert_eq!(asked[0]["callback"], "aiAnswered");
    sent(ai.land(&mut t, model_answer));
    let reviews = view(&mut t, "bob", "lensReviews", json!({ "folderId": f }));
    let r = &reviews[0];
    assert_eq!(r["name"], "Eve P.");
    assert_eq!(r["key"], "k1");
    assert_eq!(r["updatedBy"], "cy");
    assert_eq!(
        r["attitude"],
        json!({ "score": 80, "note": "Calm, mostly positive" })
    );
    assert_eq!(
        r["answers"][0]["quotes"],
        json!([{ "seq": 1, "startMs": 10000, "text": "Raft with randomized timeouts" }])
    );
    assert_eq!(
        r["criteria"],
        json!([{ "name": "Systems", "score": 80, "note": "" }])
    );

    call(
        &mut t,
        "cy",
        "rankWithAi",
        json!({ "folderId": f, "model": MODEL, "key": "r1" }),
    );
    sent(t.run_started_actions());
    assert_eq!(ai.requests()[1]["max_tokens"], 32_768);
    sent(ai.land(&mut t, model_answer));
    assert_eq!(ai.forgotten().len(), 2);
    let report = view(&mut t, "bob", "lensReport", json!({ "folderId": f }));
    assert_eq!(report["best"], m.as_str());
    assert_eq!(report["reason"], "Deepest answers on consensus.");
    assert_eq!(report["model"], MODEL);
    assert_eq!(
        report["risks"],
        json!([{ "meetingId": m, "text": "Little on operations" }])
    );

    // No client writes an answer itself.
    let forged = t.as_("bob").call(
        "saveAiReview",
        json!({ "requestId": "req-1", "review": review("x") }),
    );
    assert_eq!(code(forged), "Forbidden");
    assert!(common::ai_failures(&t, "cy").is_empty());
}

#[test]
fn only_the_lens_starts_a_review_or_a_comparison() {
    let mut t = app();
    let f = folder(&mut t, "bob", "Hiring", "interview");
    let m = meeting(&mut t, "bob", "Eve, round 1");
    add(&mut t, "bob", &f, &m).unwrap();
    let ai = common::FakeInference::install(&mut t);

    // Started by a client, with no reviewWithAi or rankWithAi to check and charge it:
    // refused before anything is sent, and nothing is saved.
    call(
        &mut t,
        "cy",
        "aiReview",
        json!({ "job": { "folderId": f, "meetingId": m, "key": "k", "candidate": "Eve",
        "name": "Eve", "model": MODEL, "title": "Eve", "brief": brief(), "attitude": null,
        "text": "forged", "lines": [] } }),
    );
    call(
        &mut t,
        "cy",
        "aiRank",
        json!({ "job": { "folderId": f, "key": "r", "model": MODEL, "brief": brief(),
        "ids": [m], "names": ["Eve"], "overall": [90], "text": "forged" } }),
    );
    let ran = t.run_started_actions();
    assert_eq!(ran.len(), 2);
    for result in ran {
        let failure = format!("{:?}", result.expect_err("not started by the lens"));
        assert!(failure.contains("only analyzeWithAi"), "{failure}");
    }
    assert!(ai.requests().is_empty());
    sent(ai.land(&mut t, model_answer));
    assert_eq!(
        view(&mut t, "bob", "lensReviews", json!({ "folderId": f })),
        json!([])
    );
    assert_eq!(
        view(&mut t, "bob", "lensReport", json!({ "folderId": f })),
        Value::Null
    );
}

#[test]
fn cloud_ai_refuses_what_it_cannot_read() {
    let mut t = app();
    let plain = folder(&mut t, "bob", "Plain", "plain");
    let f = folder(&mut t, "bob", "Hiring", "interview");
    let m = meeting(&mut t, "bob", "Eve");
    add(&mut t, "bob", &plain, &m).unwrap();
    let args = |folder: &str| json!({ "folderId": folder, "meetingId": m, "candidate": "Eve", "name": "", "attitude": null, "model": MODEL, "key": "k" });
    assert_eq!(
        code(t.as_("bob").call("reviewWithAi", args(&plain))),
        "Refused"
    );
    assert_eq!(
        code(t.as_("bob").call("reviewWithAi", args(&f))),
        "NotFound"
    );
    let none = t.as_("bob").call(
        "rankWithAi",
        json!({ "folderId": f, "model": MODEL, "key": "r" }),
    );
    assert_eq!(code(none), "Refused");

    // A model that is not one of Cloud AI's is refused before anything is sent.
    add(&mut t, "bob", &f, &m).unwrap();
    let mut other = args(&f);
    other["model"] = json!("m");
    assert_eq!(code(t.as_("bob").call("reviewWithAi", other)), "Invalid");

    // Refused at Private Inference: the starter's action fails with why.
    let ai = common::FakeInference::install(&mut t);
    ai.refuse("NoAccess", json!({}));
    call(&mut t, "bob", "reviewWithAi", args(&f));
    let ran = t.run_started_actions();
    assert_eq!(ran.len(), 1);
    for result in ran {
        let failure = result.expect_err("refused");
        assert_eq!(common::cloud_ai(&failure), ("no_access".to_owned(), true));
    }
    ai.accept();

    // An answer that does not read saves nothing, and whoever asked hears it.
    call(&mut t, "bob", "reviewWithAi", args(&f));
    sent(t.run_started_actions());
    sent(ai.land(&mut t, |_| Ok("I cannot help with that.".to_owned())));
    assert_eq!(
        view(&mut t, "bob", "lensReviews", json!({ "folderId": f })),
        json!([])
    );
    let failures = common::ai_failures(&t, "bob");
    assert_eq!(failures.len(), 1);
    assert_eq!(failures[0]["method"], "aiReview");
    assert_eq!(failures[0]["folderId"], f.as_str());
    assert_eq!(failures[0]["meetingId"], m.as_str());

    // A comparison that fails at the provider is told too.
    call(
        &mut t,
        "bob",
        "saveReview",
        json!({ "folderId": f, "meetingId": m, "review": review("k") }),
    );
    call(
        &mut t,
        "bob",
        "rankWithAi",
        json!({ "folderId": f, "model": MODEL, "key": "r" }),
    );
    sent(t.run_started_actions());
    sent(ai.land(&mut t, |_| Err("expired before an answer".to_owned())));
    let failures = common::ai_failures(&t, "bob");
    assert_eq!(failures.len(), 2);
    assert_eq!(failures[1]["method"], "aiRank");
    assert_eq!(failures[1]["reason"], "expired before an answer");
    assert_eq!(
        view(&mut t, "bob", "lensReport", json!({ "folderId": f })),
        Value::Null
    );
}
