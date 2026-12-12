//! Sylence on core's real wasmtime engine (`TestApp`): every method of the ABI,
//! who may write what, resent batches, paging, limits and deleting in batches.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};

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

fn code(result: Result<Value, Failure>) -> String {
    match result {
        Err(Failure::App { code, .. }) => code,
        other => panic!("expected an app error, got {other:?}"),
    }
}

fn start(t: &mut TestApp, who: &str, title: &str) -> String {
    let m = call(
        t,
        who,
        "startMeeting",
        json!({ "title": title, "platform": "meet", "url": "https://meet.google.com/abc-defg-hij",
                "model": "whisper-large-v3-turbo", "language": "en" }),
    );
    m.as_str().expect("an id").to_owned()
}

fn seg(seq: u32, speaker: &str, text: &str) -> Value {
    json!({ "seq": seq, "startMs": seq * 3_000, "endMs": seq * 3_000 + 2_500, "speaker": speaker, "text": text })
}

fn append(t: &mut TestApp, who: &str, id: &str, segments: Vec<Value>) -> Value {
    call(
        t,
        who,
        "appendSegments",
        json!({ "meetingId": id, "segments": segments }),
    )
}

#[test]
fn a_meeting_records_and_ends() {
    let mut t = app();
    let id = start(&mut t, "bob", "Weekly sync");
    let m = view(&mut t, "cy", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["title"], "Weekly sync");
    assert_eq!(m["platform"], "meet");
    assert_eq!(m["recorder"], "bob");
    assert_eq!(m["live"], true);
    assert_eq!(m["segments"], 0);

    let r = append(
        &mut t,
        "bob",
        &id,
        vec![
            seg(0, "you", "Good morning everyone"),
            seg(1, "others", "Morning, shall we start?"),
        ],
    );
    assert_eq!(r, json!({ "added": 2, "skipped": 0, "nextSeq": 2 }));

    t.advance(60_000);
    let m = call(
        &mut t,
        "bob",
        "endMeeting",
        json!({ "meetingId": id, "durationMs": 60_000 }),
    );
    assert_eq!(m["live"], false);
    assert_eq!(m["durationMs"], 60_000);
    assert_eq!(m["words"], 7);
    assert_eq!(m["segments"], 2);
    // Timestamps travel as strings (D20).
    assert!(m["endedAt"].is_string());

    // Ending again changes nothing.
    let again = call(
        &mut t,
        "bob",
        "endMeeting",
        json!({ "meetingId": id, "durationMs": 1 }),
    );
    assert_eq!(again["endedAt"], m["endedAt"]);
    assert_eq!(again["durationMs"], 60_000);
}

#[test]
fn a_resent_batch_is_stored_once() {
    let mut t = app();
    let id = start(&mut t, "bob", "Retry");
    let batch = vec![seg(0, "you", "one"), seg(1, "others", "two")];
    append(&mut t, "bob", &id, batch.clone());
    let r = append(
        &mut t,
        "bob",
        &id,
        vec![batch[0].clone(), batch[1].clone(), seg(2, "you", "three")],
    );
    assert_eq!(r, json!({ "added": 1, "skipped": 2, "nextSeq": 3 }));
    let m = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["segments"], 3);
    assert_eq!(m["words"], 3);
}

#[test]
fn empty_text_is_skipped_and_bad_segments_refused() {
    let mut t = app();
    let id = start(&mut t, "bob", "Shapes");
    let r = append(&mut t, "bob", &id, vec![seg(0, "you", "   ")]);
    assert_eq!(r["added"], 0);
    assert_eq!(r["skipped"], 1);

    let bad_speaker = t.as_("bob").call(
        "appendSegments",
        json!({ "meetingId": id, "segments": [seg(1, "someone", "hi")] }),
    );
    assert_eq!(code(bad_speaker), "Invalid");

    let backwards = t.as_("bob").call(
        "appendSegments",
        json!({ "meetingId": id, "segments": [{ "seq": 1, "startMs": 10, "endMs": 5, "speaker": "you", "text": "hi" }] }),
    );
    assert_eq!(code(backwards), "Invalid");

    let too_many: Vec<Value> = (0..101).map(|i| seg(i, "you", "x")).collect();
    let r = t.as_("bob").call(
        "appendSegments",
        json!({ "meetingId": id, "segments": too_many }),
    );
    assert_eq!(code(r), "Invalid");

    let long = "a".repeat(4_001);
    let r = t.as_("bob").call(
        "appendSegments",
        json!({ "meetingId": id, "segments": [seg(1, "you", &long)] }),
    );
    assert_eq!(code(r), "Invalid");
}

#[test]
fn only_the_recorder_writes_the_transcript() {
    let mut t = app();
    let id = start(&mut t, "bob", "Bob's call");
    append(&mut t, "bob", &id, vec![seg(0, "you", "hello")]);

    for (method, args) in [
        (
            "appendSegments",
            json!({ "meetingId": id, "segments": [seg(1, "you", "hi")] }),
        ),
        (
            "editSegment",
            json!({ "meetingId": id, "seq": 0, "text": "changed" }),
        ),
        ("endMeeting", json!({ "meetingId": id, "durationMs": 1 })),
        (
            "renameMeeting",
            json!({ "meetingId": id, "title": "Mine now" }),
        ),
        ("setSummary", json!({ "meetingId": id, "summary": "Nope" })),
        ("markNotified", json!({ "meetingId": id })),
    ] {
        assert_eq!(
            code(t.as_("cy").call(method, args)),
            "Forbidden",
            "{method}"
        );
    }
    // The owner of the instance is not the recorder either.
    assert_eq!(
        code(
            t.as_("owner")
                .call("renameMeeting", json!({ "meetingId": id, "title": "x" }))
        ),
        "Forbidden"
    );
}

#[test]
fn signed_out_callers_are_refused() {
    let mut t = app();
    let id = start(&mut t, "bob", "Private");
    let r = t.anonymous().view("getMeeting", json!({ "meetingId": id }));
    assert!(r.is_err());
    let r = t.anonymous().call(
        "startMeeting",
        json!({ "title": "x", "platform": "", "url": "", "model": "", "language": "" }),
    );
    assert!(r.is_err());
}

#[test]
fn an_api_key_acts_for_its_account() {
    let mut t = app();
    let id = t
        .api_key("key-1", "bob")
        .call(
            "startMeeting",
            json!({ "title": "From the extension", "platform": "zoom", "url": "", "model": "moonshine-base", "language": "" }),
        )
        .expect("start");
    let id = id.as_str().unwrap().to_owned();
    let m = view(&mut t, "cy", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["recorder"], "bob");
    // Bob signed in on the page writes the same meeting.
    append(&mut t, "bob", &id, vec![seg(0, "you", "works")]);
}

#[test]
fn start_checks_its_arguments() {
    let mut t = app();
    let r = t.as_("bob").call(
        "startMeeting",
        json!({ "title": "  ", "platform": "meet", "url": "", "model": "", "language": "" }),
    );
    assert_eq!(code(r), "Invalid");
    let r = t.as_("bob").call(
        "startMeeting",
        json!({ "title": "x", "platform": "meet", "url": "http://insecure", "model": "", "language": "" }),
    );
    assert_eq!(code(r), "Invalid");
    // An unknown platform is kept as "other".
    let id = call(
        &mut t,
        "bob",
        "startMeeting",
        json!({ "title": " Trimmed ", "platform": "Webex", "url": "", "model": "", "language": "" }),
    );
    let m = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["platform"], "other");
    assert_eq!(m["title"], "Trimmed");
}

#[test]
fn the_transcript_pages_in_order() {
    let mut t = app();
    let id = start(&mut t, "bob", "Long");
    for batch in 0..3u32 {
        let segs = (0..100)
            .map(|i| {
                seg(
                    batch * 100 + i,
                    "others",
                    &format!("line {}", batch * 100 + i),
                )
            })
            .collect();
        append(&mut t, "bob", &id, segs);
    }
    let first = view(
        &mut t,
        "cy",
        "transcript",
        json!({ "meetingId": id, "fromSeq": 0, "limit": 120 }),
    );
    let segs = first["segments"].as_array().unwrap();
    assert_eq!(segs.len(), 120);
    assert_eq!(segs[0]["seq"], 0);
    assert_eq!(segs[119]["seq"], 119);
    assert_eq!(first["next"], 120);

    let last = view(
        &mut t,
        "cy",
        "transcript",
        json!({ "meetingId": id, "fromSeq": 240, "limit": 500 }),
    );
    let segs = last["segments"].as_array().unwrap();
    assert_eq!(segs.len(), 60);
    assert_eq!(segs[0]["text"], "line 240");
    assert_eq!(last["next"], Value::Null);

    // A limit of 0 still returns one.
    let one = view(
        &mut t,
        "cy",
        "transcript",
        json!({ "meetingId": id, "fromSeq": 5, "limit": 0 }),
    );
    assert_eq!(one["segments"].as_array().unwrap().len(), 1);
    assert_eq!(one["next"], 6);
}

#[test]
fn segments_out_of_order_sort_by_number() {
    let mut t = app();
    let id = start(&mut t, "bob", "Two streams");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(3, "others", "d"), seg(1, "you", "b")],
    );
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "you", "a"), seg(2, "others", "c")],
    );
    let page = view(
        &mut t,
        "bob",
        "transcript",
        json!({ "meetingId": id, "fromSeq": 0, "limit": 10 }),
    );
    let texts: Vec<&str> = page["segments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["a", "b", "c", "d"]);
    let m = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["nextSeq"], 4);
}

#[test]
fn the_recorder_corrects_a_segment() {
    let mut t = app();
    let id = start(&mut t, "bob", "Typos");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "others", "the calamari network")],
    );
    let s = call(
        &mut t,
        "bob",
        "editSegment",
        json!({ "meetingId": id, "seq": 0, "text": "the Calimero network" }),
    );
    assert_eq!(s["edited"], true);
    assert_eq!(s["text"], "the Calimero network");
    let r = t.as_("bob").call(
        "editSegment",
        json!({ "meetingId": id, "seq": 9, "text": "x" }),
    );
    assert_eq!(code(r), "NotFound");
    let r = t.as_("bob").call(
        "editSegment",
        json!({ "meetingId": id, "seq": 0, "text": " " }),
    );
    assert_eq!(code(r), "Invalid");
}

#[test]
fn a_transcript_redone_after_the_call_replaces_the_live_one() {
    let mut t = app();
    let id = start(&mut t, "bob", "Redo");
    let live: Vec<Value> = (0..3)
        .map(|i| seg(i, "others", "live words here"))
        .collect();
    append(&mut t, "bob", &id, live);
    let m = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["revised"], false);
    let next = m["nextSeq"].as_u64().unwrap() as u32;
    assert_eq!(next, 3);
    append(
        &mut t,
        "bob",
        &id,
        vec![
            seg(next, "others", "the better words"),
            seg(next + 1, "you", "mine"),
        ],
    );
    let r = t.as_("cy").call(
        "dropSegments",
        json!({ "meetingId": id, "fromSeq": 0, "beforeSeq": next }),
    );
    assert_eq!(code(r), "Forbidden");
    let d = call(
        &mut t,
        "bob",
        "dropSegments",
        json!({ "meetingId": id, "fromSeq": 0, "beforeSeq": next }),
    );
    assert_eq!(d["removed"], 3);
    assert_eq!(d["remaining"], 0);
    let page = view(
        &mut t,
        "bob",
        "transcript",
        json!({ "meetingId": id, "fromSeq": 0, "limit": 100 }),
    );
    let texts: Vec<&str> = page["segments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["the better words", "mine"]);
    let m = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["revised"], true);
    assert_eq!(m["segments"], 2);
    assert_eq!(m["words"], 4);
    // Again: nothing left before it.
    let d = call(
        &mut t,
        "bob",
        "dropSegments",
        json!({ "meetingId": id, "fromSeq": 0, "beforeSeq": next }),
    );
    assert_eq!(d["removed"], 0);
}

#[test]
fn a_failed_redo_is_rolled_back() {
    let mut t = app();
    let id = start(&mut t, "bob", "Rollback");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "others", "live one"), seg(1, "you", "live two")],
    );
    append(&mut t, "bob", &id, vec![seg(2, "others", "half sent")]);
    let d = call(
        &mut t,
        "bob",
        "dropSegments",
        json!({ "meetingId": id, "fromSeq": 2, "beforeSeq": u32::MAX }),
    );
    assert_eq!(d["removed"], 1);
    let m = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["revised"], false);
    assert_eq!(m["segments"], 2);
}

#[test]
fn rename_and_summary() {
    let mut t = app();
    let id = start(&mut t, "bob", "Untitled call");
    let m = call(
        &mut t,
        "bob",
        "renameMeeting",
        json!({ "meetingId": id, "title": "Roadmap review" }),
    );
    assert_eq!(m["title"], "Roadmap review");
    let m = call(
        &mut t,
        "bob",
        "setSummary",
        json!({ "meetingId": id, "summary": "We agreed on Q1 scope." }),
    );
    assert_eq!(m["summary"], "We agreed on Q1 scope.");
}

#[test]
fn the_call_was_told_it_is_recorded() {
    let mut t = app();
    let id = start(&mut t, "bob", "Weekly sync");
    let m = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["notified"], false);
    let m = call(&mut t, "bob", "markNotified", json!({ "meetingId": id }));
    assert_eq!(m["notified"], true);
    // Once is enough: a second call changes nothing.
    let m = call(&mut t, "bob", "markNotified", json!({ "meetingId": id }));
    assert_eq!(m["notified"], true);
    assert_eq!(
        code(
            t.as_("bob")
                .call("markNotified", json!({ "meetingId": "nope" }))
        ),
        "NotFound"
    );
}

#[test]
fn meetings_list_newest_first() {
    let mut t = app();
    let a = start(&mut t, "bob", "First");
    t.advance(1_000);
    let b = start(&mut t, "cy", "Second");
    t.advance(1_000);
    let c = start(&mut t, "gus", "Guest's");
    let list = view(&mut t, "owner", "listMeetings", json!({}));
    let ids: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, [c.as_str(), b.as_str(), a.as_str()]);
}

#[test]
fn action_items_round_trip() {
    let mut t = app();
    let id = start(&mut t, "bob", "Planning");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "others", "Cy will send the deck by Friday")],
    );
    let aid = call(
        &mut t,
        "cy",
        "addAction",
        json!({ "meetingId": id, "text": "Send the deck", "assignee": "Cy", "sourceSeq": 0 }),
    );
    let aid = aid.as_str().unwrap().to_owned();
    let a = &view(&mut t, "bob", "listActions", json!({ "meetingId": id }))[0];
    assert_eq!(a["done"], false);
    assert_eq!(a["sourceSeq"], 0);
    assert_eq!(a["createdBy"], "cy");
    assert_eq!(a["id"], aid);
    let bid = call(
        &mut t,
        "bob",
        "addAction",
        json!({ "meetingId": id, "text": "Book the room", "assignee": "", "sourceSeq": null }),
    );
    let bid = bid.as_str().unwrap().to_owned();

    let m = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["openActions"], 2);
    assert_eq!(
        view(&mut t, "gus", "openActions", json!({}))
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let done = call(
        &mut t,
        "bob",
        "setActionDone",
        json!({ "actionId": aid, "done": true }),
    );
    assert_eq!(done["done"], true);
    let open = view(&mut t, "bob", "openActions", json!({}));
    assert_eq!(open.as_array().unwrap().len(), 1);
    assert_eq!(open[0]["id"], bid);
    // Ticking it again changes nothing; unticking reopens it.
    call(
        &mut t,
        "bob",
        "setActionDone",
        json!({ "actionId": aid, "done": true }),
    );
    call(
        &mut t,
        "cy",
        "setActionDone",
        json!({ "actionId": aid, "done": false }),
    );
    assert_eq!(
        view(&mut t, "bob", "openActions", json!({}))
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let edited = call(
        &mut t,
        "gus",
        "editAction",
        json!({ "actionId": bid, "text": "Book room 4", "assignee": "Gus" }),
    );
    assert_eq!(edited["text"], "Book room 4");
    assert_eq!(edited["assignee"], "Gus");

    let list = view(&mut t, "bob", "listActions", json!({ "meetingId": id }));
    let texts: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["Send the deck", "Book room 4"]);
}

#[test]
fn action_items_check_their_arguments() {
    let mut t = app();
    let id = start(&mut t, "bob", "Checks");
    let r = t.as_("bob").call(
        "addAction",
        json!({ "meetingId": id, "text": " ", "assignee": "", "sourceSeq": null }),
    );
    assert_eq!(code(r), "Invalid");
    let r = t.as_("bob").call(
        "addAction",
        json!({ "meetingId": id, "text": "x", "assignee": "", "sourceSeq": 7 }),
    );
    assert_eq!(code(r), "NotFound");
    let r = t.as_("bob").call(
        "addAction",
        json!({ "meetingId": "nope", "text": "x", "assignee": "", "sourceSeq": null }),
    );
    assert_eq!(code(r), "NotFound");
    let r = t
        .as_("bob")
        .call("setActionDone", json!({ "actionId": "nope", "done": true }));
    assert_eq!(code(r), "NotFound");
}

#[test]
fn who_removes_an_action_item() {
    let mut t = app();
    let id = start(&mut t, "bob", "Removal");
    let add = |t: &mut TestApp, who: &str| -> String {
        call(
            t,
            who,
            "addAction",
            json!({ "meetingId": id, "text": "x", "assignee": "", "sourceSeq": null }),
        )
        .as_str()
        .unwrap()
        .to_owned()
    };
    let by_cy = add(&mut t, "cy");
    // Someone else's item: refused for a member.
    assert_eq!(
        code(
            t.as_("gus")
                .call("removeAction", json!({ "actionId": by_cy }))
        ),
        "Forbidden"
    );
    // Its author, the recorder and the instance's owner may.
    call(&mut t, "cy", "removeAction", json!({ "actionId": by_cy }));
    let second = add(&mut t, "cy");
    call(&mut t, "bob", "removeAction", json!({ "actionId": second }));
    let third = add(&mut t, "gus");
    call(
        &mut t,
        "owner",
        "removeAction",
        json!({ "actionId": third }),
    );
    assert_eq!(
        view(&mut t, "bob", "listActions", json!({ "meetingId": id }))
            .as_array()
            .unwrap()
            .len(),
        0
    );
    assert_eq!(view(&mut t, "bob", "openActions", json!({})), json!([]));
}

#[test]
fn deleting_a_meeting_removes_everything_in_batches() {
    let mut t = app();
    let id = start(&mut t, "bob", "Big");
    for batch in 0..15u32 {
        let segs = (0..100).map(|i| seg(batch * 100 + i, "you", "w")).collect();
        append(&mut t, "bob", &id, segs);
    }
    call(
        &mut t,
        "cy",
        "addAction",
        json!({ "meetingId": id, "text": "x", "assignee": "", "sourceSeq": 3 }),
    );
    assert_eq!(
        code(
            t.as_("cy")
                .call("deleteMeeting", json!({ "meetingId": id }))
        ),
        "Forbidden"
    );

    let r = call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": id }));
    assert_eq!(r["remaining"], 500);
    // Gone from every read at once.
    assert_eq!(view(&mut t, "bob", "listMeetings", json!({})), json!([]));
    assert_eq!(view(&mut t, "bob", "openActions", json!({})), json!([]));
    assert_eq!(
        code(t.as_("bob").view("getMeeting", json!({ "meetingId": id }))),
        "NotFound"
    );
    let r = call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": id }));
    assert_eq!(r["remaining"], 0);
    assert_eq!(
        code(
            t.as_("bob")
                .call("deleteMeeting", json!({ "meetingId": id }))
        ),
        "NotFound"
    );
}

#[test]
fn the_owner_deletes_anyones_meeting() {
    let mut t = app();
    let id = start(&mut t, "bob", "Bob's");
    append(&mut t, "bob", &id, vec![seg(0, "you", "hi")]);
    let r = call(&mut t, "owner", "deleteMeeting", json!({ "meetingId": id }));
    assert_eq!(r["remaining"], 0);
}

#[test]
fn events_carry_ids_not_text() {
    let mut t = app();
    let id = start(&mut t, "bob", "Events");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "you", "secret words"), seg(1, "others", "more")],
    );
    let events = t.events_for("cy");
    let changed = events
        .iter()
        .find(|(name, _)| name == "TranscriptChanged")
        .expect("a TranscriptChanged event");
    assert_eq!(changed.1["meetingId"], id);
    assert_eq!(changed.1["from"], 0);
    assert_eq!(changed.1["to"], 2);
    let all = serde_json::to_string(&events).unwrap();
    assert!(!all.contains("secret words"));
}

#[test]
fn my_account_names_the_caller() {
    let mut t = app();
    assert_eq!(view(&mut t, "cy", "myAccount", json!({})), "cy");
}

fn upload_meeting(t: &mut TestApp, who: &str) -> String {
    let m = call(
        t,
        who,
        "startMeeting",
        json!({ "title": "standup.m4a", "platform": "upload", "url": "", "model": "whisper-base", "language": "" }),
    );
    m.as_str().expect("an id").to_owned()
}

#[test]
fn an_uploaded_recording_keeps_its_audio() {
    let mut t = app();
    let id = upload_meeting(&mut t, "bob");
    let m = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["platform"], "upload");
    assert_eq!(m["audio"], Value::Null);

    let m = attach(&mut t, "bob", &id, &[&[7_u8; 4_096]], "Audio/MP4", 61_000).unwrap();
    let blob = m["audio"]["blob"].as_str().unwrap().to_owned();
    assert_eq!(blob.len(), 64);
    assert_eq!(m["audio"].get("more"), None);
    assert_eq!(m["audio"]["mime"], "audio/mp4");
    assert_eq!(m["audio"]["size"], 4_096);
    assert_eq!(m["audio"]["durationMs"], 61_000);
    assert_eq!(m["durationMs"], 61_000);
    assert_eq!(t.blob_refs(&blob), 1);

    let m = call(&mut t, "bob", "removeAudio", json!({ "meetingId": id }));
    assert_eq!(m["audio"], Value::Null);
    assert_eq!(t.blob_refs(&blob), 0);
}

#[test]
fn a_long_recording_is_sent_in_parts_and_streams_back_whole() {
    let mut t = app();
    let id = upload_meeting(&mut t, "bob");
    let first = vec![1_u8; 3_000];
    let second = vec![2_u8; 1_000];
    let m = attach(
        &mut t,
        "bob",
        &id,
        &[&first, &second],
        "audio/webm",
        7_200_000,
    )
    .unwrap();
    assert_eq!(m["audio"]["size"], 4_000);
    assert_eq!(m["audio"]["more"].as_array().map(Vec::len), Some(1));
    let parts = [
        m["audio"]["blob"].as_str().unwrap().to_owned(),
        m["audio"]["more"][0].as_str().unwrap().to_owned(),
    ];
    assert_eq!(t.blob_refs(&parts[0]), 1);
    assert_eq!(t.blob_refs(&parts[1]), 1);

    // Anyone who reaches the workspace plays it as one recording.
    t.as_("cy")
        .view("audio", json!({ "meetingId": id }))
        .expect("streamed");
    let mut whole = first.clone();
    whole.extend_from_slice(&second);
    assert_eq!(t.last_stream_bytes(), Some(whole));

    // Removing it drops every part.
    call(&mut t, "bob", "removeAudio", json!({ "meetingId": id }));
    assert_eq!(t.blob_refs(&parts[0]), 0);
    assert_eq!(t.blob_refs(&parts[1]), 0);
    assert_eq!(
        code(t.as_("cy").view("audio", json!({ "meetingId": id }))),
        "NotFound"
    );
}

#[test]
fn audio_is_checked() {
    let mut t = app();
    let id = upload_meeting(&mut t, "bob");
    let part = |t: &mut TestApp, who: &str, index: u32, body: &[u8]| {
        t.as_(who).call_with_body(
            "audioPart",
            json!({ "meetingId": id, "index": index }),
            body,
        )
    };
    let attach_parts = |t: &mut TestApp, who: &str, parts: u32, mime: &str| {
        t.as_(who).call(
            "attachAudio",
            json!({ "meetingId": id, "parts": parts, "mime": mime, "durationMs": 1_000 }),
        )
    };
    // Only the recorder sends parts or attaches them.
    assert_eq!(code(part(&mut t, "cy", 0, &[1; 64])), "Forbidden");
    assert_eq!(code(part(&mut t, "owner", 0, &[1; 64])), "Forbidden");
    // At most four parts, and only as a byte body.
    assert_eq!(code(part(&mut t, "bob", 4, &[1; 64])), "Invalid");
    assert!(t
        .as_("bob")
        .call("audioPart", json!({ "meetingId": id, "index": 0 }))
        .is_err());
    // A part that was never sent.
    assert_eq!(
        code(attach_parts(&mut t, "bob", 1, "audio/mpeg")),
        "NotFound"
    );
    part(&mut t, "bob", 0, &[1; 64]).expect("kept");
    assert_eq!(
        code(attach_parts(&mut t, "cy", 1, "audio/mpeg")),
        "Forbidden"
    );
    assert_eq!(
        code(attach_parts(&mut t, "owner", 1, "audio/mpeg")),
        "Forbidden"
    );
    // Audio or video types only, and 1 to 4 parts.
    assert_eq!(
        code(attach_parts(&mut t, "bob", 1, "text/plain")),
        "Invalid"
    );
    assert_eq!(
        code(attach_parts(&mut t, "bob", 0, "audio/mpeg")),
        "Invalid"
    );
    assert_eq!(
        code(attach_parts(&mut t, "bob", 5, "audio/mpeg")),
        "Invalid"
    );
    assert_eq!(
        code(attach_parts(&mut t, "bob", 2, "audio/mpeg")),
        "NotFound"
    );
    attach_parts(&mut t, "bob", 1, "audio/mpeg").expect("attached");
    // Attached parts are used up: attaching again needs them sent again.
    assert_eq!(
        code(attach_parts(&mut t, "bob", 1, "audio/mpeg")),
        "NotFound"
    );
}

#[test]
fn speakers_get_names() {
    let mut t = app();
    let id = upload_meeting(&mut t, "bob");
    let name = |t: &mut TestApp, who: &str, label: &str, name: &str| {
        t.as_(who).call(
            "setSpeakerName",
            json!({ "meetingId": id, "label": label, "name": name }),
        )
    };
    let m = name(&mut t, "bob", "Speaker 1", "Eve").unwrap();
    assert_eq!(
        m["speakerNames"],
        json!([{ "label": "Speaker 1", "name": "Eve" }])
    );
    // Renaming replaces; the owner may too; a member may not.
    let m = name(&mut t, "owner", "Speaker 1", "Sam").unwrap();
    assert_eq!(
        m["speakerNames"],
        json!([{ "label": "Speaker 1", "name": "Sam" }])
    );
    assert_eq!(code(name(&mut t, "cy", "Speaker 1", "Cy")), "Forbidden");
    // An empty name clears it.
    let m = name(&mut t, "bob", "Speaker 1", " ").unwrap();
    assert_eq!(m["speakerNames"], json!([]));
    assert_eq!(code(name(&mut t, "bob", "", "Eve")), "Invalid");
}

#[test]
fn people_insights_round_trip() {
    let mut t = app();
    let id = upload_meeting(&mut t, "bob");
    assert_eq!(
        view(&mut t, "cy", "insights", json!({ "meetingId": id })),
        Value::Null
    );
    let person = json!({
        "label": "Speaker 1", "tone": "enthusiastic",
        "profile": "Drove the roadmap talk and asked the most questions.",
        "emotions": [{ "label": "excitement", "share": 420 }, { "label": "curiosity", "share": 210 }],
        "keyPoints": ["Ship the beta on Friday", " "]
    });
    let saved = call(
        &mut t,
        "bob",
        "setInsights",
        json!({ "meetingId": id, "insights": { "model": "go-emotions", "people": [person] } }),
    );
    assert_eq!(
        saved["people"][0]["keyPoints"],
        json!(["Ship the beta on Friday"])
    );
    assert_eq!(saved["updatedBy"], "bob");
    let read = view(&mut t, "cy", "insights", json!({ "meetingId": id }));
    assert_eq!(read["people"][0]["tone"], "enthusiastic");
    assert_eq!(read["people"][0]["emotions"][0]["share"], 420);
    assert!(t
        .events_for("cy")
        .iter()
        .any(|(n, _)| n == "InsightsChanged"));

    // Checks: who, shares, counts.
    let set = |t: &mut TestApp, who: &str, people: Value| {
        t.as_(who).call(
            "setInsights",
            json!({ "meetingId": id, "insights": { "model": "", "people": people } }),
        )
    };
    assert_eq!(code(set(&mut t, "cy", json!([]))), "Forbidden");
    let bad_share = json!([{ "label": "A", "tone": "", "profile": "", "emotions": [{ "label": "joy", "share": 1_001 }], "keyPoints": [] }]);
    assert_eq!(code(set(&mut t, "bob", bad_share)), "Invalid");
    let points: Vec<String> = (0..9).map(|i| format!("point {i}")).collect();
    let many =
        json!([{ "label": "A", "tone": "", "profile": "", "emotions": [], "keyPoints": points }]);
    assert_eq!(code(set(&mut t, "bob", many)), "Invalid");

    // No people clears them; deleting the meeting drops them too.
    assert_eq!(set(&mut t, "owner", json!([])).unwrap(), Value::Null);
    assert_eq!(
        view(&mut t, "cy", "insights", json!({ "meetingId": id })),
        Value::Null
    );
}

#[test]
fn deleting_a_meeting_drops_its_audio_and_insights() {
    let mut t = app();
    let id = upload_meeting(&mut t, "bob");
    let m = attach(&mut t, "bob", &id, &[&[3_u8; 128]], "audio/webm", 5_000).unwrap();
    let blob = m["audio"]["blob"].as_str().unwrap().to_owned();
    call(
        &mut t,
        "bob",
        "setInsights",
        json!({ "meetingId": id, "insights": { "model": "m", "people": [
            { "label": "Speaker 1", "tone": "neutral", "profile": "", "emotions": [], "keyPoints": [] }
        ] } }),
    );
    let r = call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": id }));
    assert_eq!(r["remaining"], 0);
    assert_eq!(t.blob_refs(&blob), 0);
    // A new meeting does not inherit them.
    let again = upload_meeting(&mut t, "bob");
    assert_eq!(
        view(&mut t, "bob", "insights", json!({ "meetingId": again })),
        Value::Null
    );
}

/// Sends `parts` with `audioPart`, then attaches them as `mime`.
fn attach(
    t: &mut TestApp,
    who: &str,
    id: &str,
    parts: &[&[u8]],
    mime: &str,
    ms: u32,
) -> Result<Value, Failure> {
    for (index, body) in parts.iter().enumerate() {
        t.as_(who).call_with_body(
            "audioPart",
            json!({ "meetingId": id, "index": index }),
            body,
        )?;
    }
    t.as_(who).call(
        "attachAudio",
        json!({ "meetingId": id, "parts": parts.len(), "mime": mime, "durationMs": ms }),
    )
}

#[test]
fn recordings_keep_audio_of_a_playable_type() {
    let mut t = app();
    // A call recorded by the extension keeps its audio, as an upload does.
    let call_id = start(&mut t, "bob", "Call");
    let m = attach(
        &mut t,
        "bob",
        &call_id,
        &[&[6_u8; 256]],
        "audio/mpeg",
        1_000,
    )
    .expect("a call keeps its audio");
    assert_eq!(m["audio"]["mime"], "audio/mpeg");
    // Only its recorder.
    assert_eq!(
        code(attach(
            &mut t,
            "cy",
            &call_id,
            &[&[6_u8; 256]],
            "audio/mpeg",
            1_000
        )),
        "Forbidden"
    );

    let id = upload_meeting(&mut t, "bob");
    let audio: &[u8] = &[5_u8; 256];
    // Not a playable type.
    assert_eq!(
        code(attach(
            &mut t,
            "bob",
            &id,
            &[audio],
            "audio/x-made-up",
            1_000
        )),
        "Invalid"
    );
    // Durations out of range.
    assert_eq!(
        code(attach(&mut t, "bob", &id, &[audio], "audio/mpeg", 0)),
        "Invalid"
    );
    assert_eq!(
        code(attach(
            &mut t,
            "bob",
            &id,
            &[audio],
            "audio/mpeg",
            6 * 3_600_000
        )),
        "Invalid"
    );
    attach(&mut t, "bob", &id, &[audio], "audio/mpeg", 1_000).expect("attached");
}

#[test]
fn a_new_recording_replaces_the_old_one() {
    let mut t = app();
    let id = upload_meeting(&mut t, "bob");
    let m = attach(&mut t, "bob", &id, &[&[1_u8; 100]], "audio/mpeg", 1_000).unwrap();
    let first = m["audio"]["blob"].as_str().unwrap().to_owned();
    let m = attach(&mut t, "bob", &id, &[&[2_u8; 100]], "audio/ogg", 2_000).unwrap();
    let second = m["audio"]["blob"].as_str().unwrap().to_owned();
    assert_ne!(first, second);
    assert_eq!(t.blob_refs(&first), 0);
    assert_eq!(t.blob_refs(&second), 1);
}

#[test]
fn a_part_or_a_recording_over_the_limit_is_refused() {
    let mut t = app();
    let id = upload_meeting(&mut t, "bob");
    // One part is at most one call body (16 MiB): the node refuses more before the call.
    let big = vec![0_u8; 16 * 1024 * 1024 + 1];
    assert!(t
        .as_("bob")
        .call_with_body("audioPart", json!({ "meetingId": id, "index": 0 }), &big)
        .is_err());
    // Four full parts pass 49,545,216 bytes in all.
    let full = vec![0_u8; 16 * 1024 * 1024];
    let parts: Vec<Vec<u8>> = (0..4_u8)
        .map(|i| {
            let mut p = full.clone();
            p[0] = i;
            p
        })
        .collect();
    let refs: Vec<&[u8]> = parts.iter().map(Vec::as_slice).collect();
    assert_eq!(
        code(attach(&mut t, "bob", &id, &refs, "audio/mpeg", 1_000)),
        "Invalid"
    );
}

#[test]
fn an_account_keeps_a_bounded_number_of_recordings() {
    let mut t = app();
    let mut n = 0_u32;
    let mut fresh = || {
        n += 1;
        n.to_le_bytes().to_vec()
    };
    let first = fresh();
    let mut ids = Vec::new();
    for i in 0..100 {
        let id = upload_meeting(&mut t, "bob");
        let audio = if i == 0 { first.clone() } else { fresh() };
        attach(&mut t, "bob", &id, &[&audio], "audio/mpeg", 1_000).unwrap();
        ids.push(id);
    }
    let extra = upload_meeting(&mut t, "bob");
    let b = fresh();
    assert_eq!(
        code(attach(&mut t, "bob", &extra, &[&b], "audio/mpeg", 1_000)),
        "Refused"
    );
    // Re-attaching to a meeting that has one does not count twice.
    attach(&mut t, "bob", &ids[0], &[&first], "audio/mpeg", 2_000).unwrap();
    // Another account has its own allowance.
    let cy = upload_meeting(&mut t, "cy");
    let b = fresh();
    attach(&mut t, "cy", &cy, &[&b], "audio/mpeg", 1_000).unwrap();
    // Removing one, or deleting a meeting, frees a place.
    call(&mut t, "bob", "removeAudio", json!({ "meetingId": ids[0] }));
    let on_extra = fresh();
    attach(&mut t, "bob", &extra, &[&on_extra], "audio/mpeg", 1_000).unwrap();
    let another = upload_meeting(&mut t, "bob");
    let b = fresh();
    assert_eq!(
        code(attach(&mut t, "bob", &another, &[&b], "audio/mpeg", 1_000)),
        "Refused"
    );
    assert_eq!(view(&mut t, "bob", "recordingsLeft", json!({})), 0);
    // Moving a recording between Bob's meetings takes no second place, there and back.
    for (to, from) in [(&another, &extra), (&extra, &another)] {
        assert_eq!(
            code(attach(&mut t, "bob", to, &[&on_extra], "audio/mpeg", 1_000)),
            "InAnotherMeeting"
        );
        move_audio(&mut t, "bob", to, 1).unwrap();
        assert!(get(&mut t, "bob", from)["audio"].is_null());
        assert_eq!(view(&mut t, "bob", "recordingsLeft", json!({})), 0);
    }
    // The owner deleting Bob's meeting frees Bob's place, not the owner's.
    call(
        &mut t,
        "owner",
        "deleteMeeting",
        json!({ "meetingId": ids[1] }),
    );
    assert_eq!(view(&mut t, "bob", "recordingsLeft", json!({})), 1);
    assert_eq!(view(&mut t, "owner", "recordingsLeft", json!({})), 100);
    let b = fresh();
    attach(&mut t, "bob", &another, &[&b], "audio/mpeg", 1_000).unwrap();
    // Removing twice, then deleting, never frees more than one place.
    call(&mut t, "bob", "removeAudio", json!({ "meetingId": ids[2] }));
    call(&mut t, "bob", "removeAudio", json!({ "meetingId": ids[2] }));
    call(
        &mut t,
        "bob",
        "deleteMeeting",
        json!({ "meetingId": ids[2] }),
    );
    assert_eq!(view(&mut t, "bob", "recordingsLeft", json!({})), 1);
}

#[test]
fn speaker_names_and_insights_have_limits() {
    let mut t = app();
    let id = upload_meeting(&mut t, "bob");
    // Naming a label as itself stores nothing.
    let m = call(
        &mut t,
        "bob",
        "setSpeakerName",
        json!({ "meetingId": id, "label": "Speaker 1", "name": "Speaker 1" }),
    );
    assert_eq!(m["speakerNames"], json!([]));
    for i in 0..50 {
        call(
            &mut t,
            "bob",
            "setSpeakerName",
            json!({ "meetingId": id, "label": format!("S{i}"), "name": "N" }),
        );
    }
    let over = t.as_("bob").call(
        "setSpeakerName",
        json!({ "meetingId": id, "label": "S50", "name": "N" }),
    );
    assert_eq!(code(over), "Refused");

    let person = |i: usize| json!({ "label": format!("P{i}"), "tone": "", "profile": "", "emotions": [], "keyPoints": [] });
    let many: Vec<Value> = (0..51).map(person).collect();
    let r = t.as_("bob").call(
        "setInsights",
        json!({ "meetingId": id, "insights": { "model": "m", "people": many } }),
    );
    assert_eq!(code(r), "Invalid");
    let emotions: Vec<Value> = (0..9)
        .map(|i| json!({ "label": format!("e{i}"), "share": 1 }))
        .collect();
    let r = t.as_("bob").call(
        "setInsights",
        json!({ "meetingId": id, "insights": { "model": "m", "people": [
        { "label": "A", "tone": "", "profile": "", "emotions": emotions, "keyPoints": [] }
    ] } }),
    );
    assert_eq!(code(r), "Invalid");
    // The owner may save them; unknown meetings are NotFound.
    call(
        &mut t,
        "owner",
        "setInsights",
        json!({ "meetingId": id, "insights": { "model": "m", "people": [person(0)] } }),
    );
    let r = t.as_("bob").call(
        "setInsights",
        json!({ "meetingId": "ffff", "insights": { "model": "m", "people": [] } }),
    );
    assert_eq!(code(r), "NotFound");
    assert_eq!(
        code(
            t.as_("bob")
                .view("insights", json!({ "meetingId": "ffff" }))
        ),
        "NotFound"
    );
}

#[test]
fn a_redone_transcript_drops_the_old_insights() {
    let mut t = app();
    let id = start(&mut t, "bob", "Redo");
    append(&mut t, "bob", &id, vec![seg(0, "you", "first take")]);
    call(
        &mut t,
        "bob",
        "setInsights",
        json!({ "meetingId": id, "insights": { "model": "m", "people": [
        { "label": "you", "tone": "neutral", "profile": "", "emotions": [], "keyPoints": [] }
    ] } }),
    );
    append(&mut t, "bob", &id, vec![seg(1, "you", "second take")]);
    call(
        &mut t,
        "bob",
        "dropSegments",
        json!({ "meetingId": id, "fromSeq": 0, "beforeSeq": 1 }),
    );
    assert_eq!(
        view(&mut t, "bob", "insights", json!({ "meetingId": id })),
        Value::Null
    );
}

#[test]
fn a_recording_belongs_to_one_meeting() {
    let mut t = app();
    let a = upload_meeting(&mut t, "bob");
    let b = upload_meeting(&mut t, "cy");
    // A file is named by its bytes: the same audio sent for another meeting is the same file.
    let audio: &[u8] = &[42_u8; 64];
    attach(&mut t, "bob", &a, &[audio], "audio/mpeg", 1_000).unwrap();
    // Another meeting cannot name it, so removing it from the first removes it.
    assert_eq!(
        code(attach(&mut t, "cy", &b, &[audio], "audio/mpeg", 1_000)),
        "InAnotherMeeting"
    );
    // Its own meeting can attach it again.
    attach(&mut t, "bob", &a, &[audio], "audio/mpeg", 2_000).unwrap();
    call(&mut t, "bob", "removeAudio", json!({ "meetingId": a }));
    attach(&mut t, "cy", &b, &[audio], "audio/mpeg", 1_000).unwrap();
    // Replaced or deleted, it is free again.
    attach(&mut t, "cy", &b, &[&[43_u8; 64]], "audio/mpeg", 1_000).unwrap();
    attach(&mut t, "bob", &a, &[audio], "audio/mpeg", 1_000).unwrap();
    call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": a }));
    let c = upload_meeting(&mut t, "cy");
    attach(&mut t, "cy", &c, &[audio], "audio/mpeg", 1_000).unwrap();
}

/// `moveAudio` for the `parts` parts sent with an `attachAudio` that was refused.
fn move_audio(t: &mut TestApp, who: &str, id: &str, parts: u32) -> Result<Value, Failure> {
    t.as_(who).call(
        "moveAudio",
        json!({ "meetingId": id, "parts": parts, "mime": "audio/mpeg", "durationMs": 1_000 }),
    )
}

fn get(t: &mut TestApp, who: &str, id: &str) -> Value {
    view(t, who, "getMeeting", json!({ "meetingId": id }))
}

/// The fields of an app error.
fn refusal(result: Result<Value, Failure>) -> Value {
    match result {
        Err(Failure::App { fields, .. }) => fields,
        other => panic!("expected an app error, got {other:?}"),
    }
}

#[test]
fn a_recorder_moves_a_recording_to_another_of_their_meetings() {
    let mut t = app();
    let a = start(&mut t, "bob", "Board review");
    let b = upload_meeting(&mut t, "bob");
    let audio: &[u8] = &[42_u8; 64];
    attach(&mut t, "bob", &a, &[audio], "audio/mpeg", 1_000).unwrap();
    let left = view(&mut t, "bob", "recordingsLeft", json!({}));
    // The refusal names the meeting holding it, so the page can offer to move it.
    let fields = refusal(attach(&mut t, "bob", &b, &[audio], "audio/mpeg", 1_000));
    assert_eq!(fields["meetingId"], a.as_str());
    assert!(get(&mut t, "bob", &b)["audio"].is_null());
    let m = move_audio(&mut t, "bob", &b, 1).unwrap();
    assert_eq!(m["audio"]["mime"], "audio/mpeg");
    assert!(get(&mut t, "bob", &a)["audio"].is_null());
    assert_eq!(view(&mut t, "bob", "recordingsLeft", json!({})), left);
    // It belongs to the meeting it moved to now.
    let fields = refusal(attach(&mut t, "bob", &a, &[audio], "audio/mpeg", 1_000));
    assert_eq!(fields["meetingId"], b.as_str());
    // Moving onto a meeting that kept another recording replaces it and frees its place.
    let c = upload_meeting(&mut t, "bob");
    attach(&mut t, "bob", &c, &[&[43_u8; 64]], "audio/mpeg", 1_000).unwrap();
    let left = view(&mut t, "bob", "recordingsLeft", json!({}));
    let _ = refusal(attach(&mut t, "bob", &c, &[audio], "audio/mpeg", 1_000));
    move_audio(&mut t, "bob", &c, 1).unwrap();
    assert!(get(&mut t, "bob", &b)["audio"].is_null());
    assert_eq!(
        view(&mut t, "bob", "recordingsLeft", json!({})),
        left.as_u64().unwrap() + 1
    );
}

#[test]
fn only_the_recorder_of_both_meetings_moves_a_recording() {
    let mut t = app();
    let a = start(&mut t, "bob", "Board review");
    let b = upload_meeting(&mut t, "cy");
    let audio: &[u8] = &[42_u8; 64];
    attach(&mut t, "bob", &a, &[audio], "audio/mpeg", 1_000).unwrap();
    let fields = refusal(attach(&mut t, "cy", &b, &[audio], "audio/mpeg", 1_000));
    assert_eq!(fields["meetingId"], a.as_str());
    assert!(!fields.to_string().contains("Board review"));
    let failure = move_audio(&mut t, "cy", &b, 1);
    assert!(!format!("{failure:?}").contains("Board review"));
    assert_eq!(code(failure), "Forbidden");
    assert_eq!(get(&mut t, "cy", &a)["audio"]["mime"], "audio/mpeg");
    assert!(get(&mut t, "cy", &b)["audio"].is_null());
}

#[test]
fn a_meeting_lists_who_spoke_in_the_order_they_first_did() {
    let mut t = app();
    let id = start(&mut t, "bob", "Launch plan");
    let named = |seq: u32, speaker: &str, name: &str, text: &str| {
        json!({ "seq": seq, "startMs": seq * 3_000, "endMs": seq * 3_000 + 2_500,
                "speaker": speaker, "name": name, "text": text })
    };
    append(
        &mut t,
        "bob",
        &id,
        vec![
            named(0, "others", "Speaker 1", "Morning everyone"),
            seg(1, "you", "Hi all"),
            named(2, "others", "Speaker 2", "The listing is ready"),
            named(3, "others", "Speaker 1", "Great, the deck by Friday"),
        ],
    );
    let m = view(&mut t, "cy", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(
        m["speakers"],
        json!([
            { "speaker": "others", "name": "Speaker 1" },
            { "speaker": "you", "name": "" },
            { "speaker": "others", "name": "Speaker 2" },
        ])
    );
    // A batch resent, and a speaker heard again, add no one.
    append(
        &mut t,
        "bob",
        &id,
        vec![named(4, "others", "Speaker 2", "Yes")],
    );
    let m = view(&mut t, "cy", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["speakers"].as_array().map(Vec::len), Some(3));
    // The list comes with the meetings, for the open action items page.
    let list = view(&mut t, "cy", "listMeetings", json!({}));
    assert_eq!(list[0]["speakers"].as_array().map(Vec::len), Some(3));
}

#[test]
fn voices_told_apart_name_the_lines_and_join_who_spoke() {
    let mut t = app();
    let id = start(&mut t, "bob", "Call");
    let others = |seq: u32, text: &str| json!({ "seq": seq, "startMs": seq * 3_000, "endMs": seq * 3_000 + 2_500, "speaker": "others", "name": "", "text": text });
    append(
        &mut t,
        "bob",
        &id,
        vec![
            others(0, "Morning"),
            others(1, "Hi"),
            others(2, "Deck by Friday"),
        ],
    );
    let n = call(
        &mut t,
        "bob",
        "nameSegments",
        json!({ "meetingId": id, "names": [
            { "seq": 0, "name": "Voice 1" }, { "seq": 1, "name": "Voice 2" }, { "seq": 2, "name": "Voice 1" },
            { "seq": 9, "name": "Voice 3" }
        ] }),
    );
    // Line 9 is not there: skipped.
    assert_eq!(n, 3);
    let page = view(
        &mut t,
        "cy",
        "transcript",
        json!({ "meetingId": id, "fromSeq": 0, "limit": 10 }),
    );
    let names: Vec<&str> = page["segments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Voice 1", "Voice 2", "Voice 1"]);
    let m = view(&mut t, "cy", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(
        m["speakers"],
        json!([
            { "speaker": "others", "name": "" },
            { "speaker": "others", "name": "Voice 1" },
            { "speaker": "others", "name": "Voice 2" },
        ])
    );
    // Naming a line what it already is changes nothing.
    let again = call(
        &mut t,
        "bob",
        "nameSegments",
        json!({ "meetingId": id, "names": [{ "seq": 0, "name": "Voice 1" }] }),
    );
    assert_eq!(again, 0);
}

#[test]
fn only_the_recorder_or_the_owner_names_lines_and_at_most_500_a_call() {
    let mut t = app();
    let id = start(&mut t, "bob", "Call");
    append(&mut t, "bob", &id, vec![seg(0, "others", "Morning")]);
    let other = t.as_("cy").call(
        "nameSegments",
        json!({ "meetingId": id, "names": [{ "seq": 0, "name": "Eve" }] }),
    );
    assert_eq!(code(other), "Forbidden");
    let many: Vec<Value> = (0..501).map(|i| json!({ "seq": i, "name": "V" })).collect();
    let over = t
        .as_("bob")
        .call("nameSegments", json!({ "meetingId": id, "names": many }));
    assert_eq!(code(over), "Invalid");
}

/// The Cloud AI model the tests ask for.
const MODEL: &str = "Qwen/Qwen3.6-35B-A3B-FP8";

/// The model's answer to a request: a person when it was asked about one, else the meeting.
fn model_answer(request: &Value) -> common::Answer {
    let content = if common::instructions(request).contains("one participant") {
        json!({ "tone": "curious", "profile": "Asked about the launch date.",
                "emotions": [{ "label": "curious", "share": 700 }, { "label": "joy", "share": 300 }],
                "keyPoints": ["Launch on Friday"] })
    } else {
        json!({ "summary": "The team agreed to launch on Friday.",
                "actions": [{ "text": "Send the deck", "assignee": "Eve" }] })
    };
    Ok(content.to_string())
}

fn sent(results: Vec<Result<Value, Failure>>) {
    for result in results {
        result.expect("each request handed to Cloud AI");
    }
}

#[test]
fn a_model_analyzes_a_meeting_through_private_inference_and_its_answers_are_saved() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Launch sync");
    let mut eve = seg(0, "others", "When do we launch?");
    eve["name"] = json!("Eve Parker");
    let mut john = seg(1, "others", "Friday. Eve, can you send the deck?");
    john["name"] = json!("John");
    append(&mut t, "bob", &id, vec![eve, john]);

    // Only the recorder or the owner starts it, with a Cloud AI model.
    let refused = t
        .as_("cy")
        .call("analyzeWithAi", json!({ "meetingId": id, "model": MODEL }));
    assert_eq!(code(refused), "Forbidden");
    let unknown = t
        .as_("bob")
        .call("analyzeWithAi", json!({ "meetingId": id, "model": "m" }));
    assert_eq!(code(unknown), "Invalid");
    // One request per person and one for the meeting.
    let queued = call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    assert_eq!(queued, json!(3));
    sent(t.run_started_actions());

    // The endpoint had no model allowed: Sylence, its admin, allowed its own once.
    assert_eq!(
        ai.model_sets(),
        [vec![
            "z-ai/glm-5.3-flash",
            "Qwen/Qwen3.8-27B",
            "deepseek-ai/DeepSeek-V4.1-Flash-1017",
            "Qwen/Qwen3.6-35B-A3B-FP8",
        ]]
    );
    let requests = ai.requests();
    assert_eq!(requests.len(), 3);
    for r in &requests {
        assert_eq!(r["model"], MODEL);
        assert_eq!(r["callback"], "aiAnswered");
        assert_eq!(r["messages"][0]["role"], "system");
        assert_eq!(r["messages"][1]["role"], "user");
    }
    // A reasoning model thinks inside its budget, so each kind has room to think and answer.
    let budgets: Vec<&Value> = requests.iter().map(|r| &r["max_tokens"]).collect();
    assert_eq!(budgets, [&json!(16_384), &json!(16_384), &json!(32_768)]);
    // Nothing is saved before the answers land.
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights, Value::Null);

    sent(ai.land(&mut t, model_answer));
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    let mut labels: Vec<&str> = insights["people"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["label"].as_str().unwrap())
        .collect();
    labels.sort_unstable();
    assert_eq!(labels, ["Eve Parker", "John"]);
    let eve = &insights["people"][0];
    assert_eq!(eve["tone"], "curious");
    // An emotion outside the groups is dropped.
    assert_eq!(
        eve["emotions"],
        json!([{ "label": "curious", "share": 700 }])
    );
    assert_eq!(insights["model"], MODEL);
    assert_eq!(insights["updatedBy"], "bob");

    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "The team agreed to launch on Friday.");
    let actions = view(&mut t, "bob", "listActions", json!({ "meetingId": id }));
    assert_eq!(actions.as_array().unwrap().len(), 1);
    assert_eq!(actions[0]["text"], "Send the deck");
    assert_eq!(actions[0]["assignee"], "Eve");
    assert_eq!(actions[0]["createdBy"], "bob");
    // Each answer read is forgotten at Private Inference.
    assert_eq!(ai.forgotten().len(), 3);

    // Regenerated, the same action item is not added twice, and the models are set once.
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    sent(ai.land(&mut t, model_answer));
    let actions = view(&mut t, "bob", "listActions", json!({ "meetingId": id }));
    assert_eq!(actions.as_array().unwrap().len(), 1);
    assert_eq!(ai.model_sets().len(), 1);
    assert!(common::ai_failures(&t, "bob").is_empty());

    // No client writes an answer itself, and no other app answers for Cloud AI.
    let forged = t.as_("bob").call(
        "saveAiSummary",
        json!({ "requestId": "req-1", "summary": "forged", "actions": [] }),
    );
    assert_eq!(code(forged), "Forbidden");
    let other = t.deliver("other-app", "aiAnswered", json!({ "requestId": "req-1" }));
    assert_eq!(code(other), "Forbidden");
    let other = t.deliver(
        "other-app",
        "failAi",
        json!({ "requestId": "req-1", "reason": "x" }),
    );
    assert_eq!(code(other), "Forbidden");
}

#[test]
fn a_model_asked_for_one_section_writes_only_that_section() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Launch sync");
    let mut eve = seg(0, "others", "When do we launch?");
    eve["name"] = json!("Eve Parker");
    let mut john = seg(1, "others", "Friday. Eve, can you send the deck?");
    john["name"] = json!("John");
    append(&mut t, "bob", &id, vec![eve, john]);
    let kinds = |requests: &[Value]| -> Vec<&'static str> {
        requests
            .iter()
            .map(|r| {
                if common::instructions(r).contains("one participant") {
                    "person"
                } else {
                    "summary"
                }
            })
            .collect()
    };

    // An item nobody touched since it was added, and one someone edited.
    let untouched = call(
        &mut t,
        "bob",
        "addAction",
        json!({ "meetingId": id, "text": "Book the room", "assignee": "" }),
    );
    let edited = call(
        &mut t,
        "bob",
        "addAction",
        json!({ "meetingId": id, "text": "Draft notes", "assignee": "" }),
    );
    t.advance(1_000);
    call(
        &mut t,
        "bob",
        "editAction",
        json!({ "actionId": edited, "text": "Draft the notes", "assignee": "John" }),
    );
    let texts = |t: &mut TestApp| -> Vec<String> {
        let list = view(t, "bob", "listActions", json!({ "meetingId": id }));
        let mut texts: Vec<String> = list
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["text"].as_str().unwrap().to_owned())
            .collect();
        texts.sort_unstable();
        texts
    };
    let before = texts(&mut t);

    // The summary alone: one request, no people insights, every action item as it was.
    let queued = call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL, "only": "summary" }),
    );
    assert_eq!(queued, json!(1));
    sent(t.run_started_actions());
    assert_eq!(kinds(&ai.requests()), ["summary"]);
    sent(ai.land(&mut t, model_answer));
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "The team agreed to launch on Friday.");
    assert_eq!(texts(&mut t), before, "the summary alone added an item");
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights, Value::Null);

    // The action items alone: one request, the summary someone wrote left as it is.
    call(
        &mut t,
        "bob",
        "setSummary",
        json!({ "meetingId": id, "summary": "Written by hand." }),
    );
    let queued = call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL, "only": "actions",
                "replace": [untouched, edited] }),
    );
    assert_eq!(queued, json!(1));
    sent(t.run_started_actions());
    assert_eq!(kinds(&ai.requests()[1..]), ["summary"]);
    sent(ai.land(&mut t, model_answer));
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "Written by hand.");
    // The untouched item is replaced; the edited one stays.
    assert_eq!(texts(&mut t), ["Draft the notes", "Send the deck"]);
    assert!(common::ai_failures(&t, "bob").is_empty());
    // Read again with nothing new, it still says the items were read.
    let told = |t: &TestApp| {
        t.events_for("bob")
            .iter()
            .filter(|(n, d)| n == "ActionChanged" && d["id"] == "")
            .count()
    };
    let heard = told(&t);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL, "only": "actions" }),
    );
    sent(t.run_started_actions());
    sent(ai.land(&mut t, model_answer));
    assert_eq!(texts(&mut t), ["Draft the notes", "Send the deck"]);
    assert_eq!(told(&t), heard + 1);
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "Written by hand.");

    // The people alone: one request each, the summary and items left as they are.
    let asked = ai.requests().len();
    let queued = call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL, "only": "people" }),
    );
    assert_eq!(queued, json!(2));
    sent(t.run_started_actions());
    assert_eq!(
        kinds(&ai.requests()[asked..]),
        ["person", "person"],
        "no summary request"
    );
    sent(ai.land(&mut t, model_answer));
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights["people"].as_array().map(Vec::len), Some(2));
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "Written by hand.");
    assert_eq!(texts(&mut t), ["Draft the notes", "Send the deck"]);

    // Anything else is refused, and so is replacing items without the action items.
    let unknown = t.as_("bob").call(
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL, "only": "everything" }),
    );
    assert_eq!(code(unknown), "Invalid");
    for only in ["summary", "people"] {
        let replace = t.as_("bob").call(
            "analyzeWithAi",
            json!({ "meetingId": id, "model": MODEL, "only": only, "replace": [edited] }),
        );
        assert_eq!(code(replace), "Invalid", "{only}");
    }
    assert!(common::ai_failures(&t, "bob").is_empty());
}

#[test]
fn private_inference_refusals_reach_the_starter_and_save_nothing() {
    let mut t = app();
    let id = start(&mut t, "bob", "Launch sync");
    append(&mut t, "bob", &id, vec![seg(0, "you", "Hello")]);

    // No endpoint linked (an instance made before Sylence used Private Inference).
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    let ran = t.run_started_actions();
    assert_eq!(ran.len(), 2);
    for result in ran {
        let failure = result.expect_err("no endpoint, no request");
        assert_eq!(common::cloud_ai(&failure), ("not_linked".to_owned(), true));
    }

    let ai = common::FakeInference::install(&mut t);
    for (code, fields, ours) in [
        ("NoAccess", json!({}), "no_access"),
        (
            "OverMonthlyLimit",
            json!({ "limit": "1000", "used": "900", "reserved": "200" }),
            "over_monthly_limit",
        ),
    ] {
        ai.refuse(code, fields);
        call(
            &mut t,
            "bob",
            "analyzeWithAi",
            json!({ "meetingId": id, "model": MODEL }),
        );
        let ran = t.run_started_actions();
        assert_eq!(ran.len(), 2);
        for result in ran {
            let failure = result.expect_err("refused at Private Inference");
            assert_eq!(common::cloud_ai(&failure), (ours.to_owned(), true));
        }
    }
    ai.accept();
    assert_eq!(ai.queued(), 0);

    // Taken, then failed at the provider, or answered with what does not read:
    // whoever asked hears it (`AiFailed`), and nothing is saved.
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    sent(ai.land(&mut t, |_| {
        Err("the inference service answered 401: no key".to_owned())
    }));
    let failures = common::ai_failures(&t, "bob");
    assert_eq!(failures.len(), 2, "{failures:?}");
    let mut methods: Vec<&str> = failures
        .iter()
        .map(|f| f["method"].as_str().unwrap())
        .collect();
    methods.sort_unstable();
    assert_eq!(methods, ["aiPerson", "aiSummary"]);
    assert!(failures
        .iter()
        .all(|f| f["reason"].as_str().unwrap().contains("401") && f["meetingId"] == id.as_str()));
    // Told to whoever asked only.
    assert!(common::ai_failures(&t, "cy").is_empty());

    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    sent(ai.land(&mut t, |_| Ok("I cannot help with that.".to_owned())));
    assert_eq!(common::ai_failures(&t, "bob").len(), 4);
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights, Value::Null);
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "");

    let empty = start(&mut t, "bob", "Empty");
    let none = t.as_("bob").call(
        "analyzeWithAi",
        json!({ "meetingId": empty, "model": MODEL }),
    );
    assert_eq!(code(none), "Refused");
}

#[test]
fn an_answer_cut_off_by_its_budget_is_reported_as_cut_off() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Launch sync");
    append(&mut t, "bob", &id, vec![seg(0, "you", "Hello")]);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    ai.finish_with("length");
    sent(ai.land(&mut t, |_| Ok("{\"summary\": \"The team agr".to_owned())));
    let failures = common::ai_failures(&t, "bob");
    assert_eq!(failures.len(), 2, "{failures:?}");
    for f in &failures {
        let reason = f["reason"].as_str().unwrap();
        assert!(reason.contains("cut off at 20 tokens"), "{reason}");
    }
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "");
}

#[test]
fn an_answer_for_a_deleted_meeting_is_reported_not_saved() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Gone soon");
    append(&mut t, "bob", &id, vec![seg(0, "you", "Hello")]);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": id }));
    sent(ai.land(&mut t, model_answer));
    assert_eq!(common::ai_failures(&t, "bob").len(), 2);
}

/// What Priya commits to a minute before a long meeting ends.
const LATE_COMMITMENT: &str = "Priya will send the contract by March 3, once legal has been through the redlines one more time and finance has signed off on the numbers.";

/// `minutes` of a meeting in 3 s lines: Tom talks throughout, in lines a shortened transcript
/// would rather keep than Priya's one short commitment, a minute before the end.
fn long_meeting(t: &mut TestApp, id: &str, minutes: u32) {
    let lines = minutes * 20;
    let segments: Vec<Value> = (0..lines)
        .map(|seq| {
            let (name, text) = if seq == lines - 20 {
                ("Priya", LATE_COMMITMENT.to_owned())
            } else {
                ("Tom", format!("We will review build {seq} and the budget for next week with the whole team today, please."))
            };
            let mut s = seg(seq, "others", &text);
            s["name"] = json!(name);
            s
        })
        .collect();
    for batch in segments.chunks(100) {
        append(t, "bob", id, batch.to_vec());
    }
}

/// The user message of a chat request.
fn user_text(request: &Value) -> &str {
    request["messages"][1]["content"]
        .as_str()
        .unwrap_or_default()
}

/// A model that notes the commitments in each part of a meeting, and writes the action items
/// from the commitments it was shown.
fn notes_model(request: &Value) -> common::Answer {
    let text = user_text(request);
    let content = if common::instructions(request).contains("You take notes") {
        let noted: Vec<&str> = text.lines().filter(|l| l.contains("will send")).collect();
        return Ok(if noted.is_empty() {
            "- Nothing of substance.".to_owned()
        } else {
            noted.join("\n")
        });
    } else if common::instructions(request).contains("one participant") {
        json!({ "tone": "neutral", "profile": "Ran the review.", "emotions": [], "keyPoints": [] })
    } else if text.contains(LATE_COMMITMENT) {
        json!({ "summary": "Priya takes the contract.",
                "actions": [{ "text": "Send the contract", "assignee": "Priya", "due": "March 3" }] })
    } else {
        json!({ "summary": "A review.", "actions": [] })
    };
    Ok(content.to_string())
}

/// Hands every request on to Cloud AI and lands its answers until none is left.
fn settle(t: &mut TestApp, ai: &common::FakeInference, model: fn(&Value) -> common::Answer) {
    for _ in 0..10 {
        let ran = t.run_started_actions();
        if ran.is_empty() && ai.queued() == 0 {
            return;
        }
        sent(ran);
        sent(ai.land(t, model));
    }
    panic!("Cloud AI still has requests");
}

#[test]
fn every_line_of_a_meeting_is_read_past_one_page_of_storage() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Standup");
    // Short lines: the whole meeting fits one request, past the 1,000 rows one read returns.
    let segments: Vec<Value> = (0..1_200)
        .map(|seq| {
            let (name, text) = if seq == 1_190 {
                ("Priya", LATE_COMMITMENT.to_owned())
            } else {
                ("Tom", format!("Item {seq}."))
            };
            let mut s = seg(seq, "others", &text);
            s["name"] = json!(name);
            s
        })
        .collect();
    for batch in segments.chunks(100) {
        append(&mut t, "bob", &id, batch.to_vec());
    }
    let queued = call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    assert_eq!(queued, json!(3), "Tom, Priya and the meeting");
    settle(&mut t, &ai, notes_model);
    let actions = view(&mut t, "bob", "listActions", json!({ "meetingId": id }));
    assert_eq!(actions[0]["assignee"], "Priya", "{actions}");
}

#[test]
fn a_meeting_too_long_for_one_request_is_read_in_parts_and_nothing_is_dropped() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 120);
    // One run per person and one for the meeting, whatever its length.
    let queued = call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    assert_eq!(queued, json!(3));
    settle(&mut t, &ai, notes_model);

    assert!(common::ai_failures(&t, "bob").is_empty());
    let actions = view(&mut t, "bob", "listActions", json!({ "meetingId": id }));
    assert_eq!(actions.as_array().map(Vec::len), Some(1), "{actions}");
    assert_eq!(actions[0]["text"], "Send the contract (by March 3)");
    assert_eq!(actions[0]["assignee"], "Priya");
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "Priya takes the contract.");
    // Every request fit Private Inference's prompt limit.
    for r in ai.requests() {
        let prompt = serde_json::to_vec(&r["messages"]).unwrap().len();
        assert!(prompt <= 192 * 1024, "{prompt} bytes");
    }
}

/// Whether a request asks for notes on a chunk of the whole meeting (not of one person's lines).
fn meeting_notes(request: &Value) -> bool {
    let instructions = common::instructions(request);
    instructions.contains("You take notes") && !instructions.contains("Every line was said by")
}

/// Whether a request asks for the meeting's summary.
fn summary_request(request: &Value) -> bool {
    common::instructions(request).contains("expert meeting note-taker")
}

/// The chunk a notes request is about: its `k` in "Part k of n".
fn part_of(request: &Value) -> u32 {
    let text = user_text(request);
    text["Part ".len()..text.find(" of ").unwrap()]
        .parse()
        .unwrap()
}

#[test]
fn a_short_meeting_is_sent_whole_in_one_request() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Sync");
    append(&mut t, "bob", &id, vec![seg(0, "you", LATE_COMMITMENT)]);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    settle(&mut t, &ai, notes_model);
    let requests = ai.requests();
    assert!(!requests
        .iter()
        .any(|r| common::instructions(r).contains("You take notes")));
    let summaries: Vec<&Value> = requests.iter().filter(|r| summary_request(r)).collect();
    assert_eq!(summaries.len(), 1);
    assert!(user_text(summaries[0]).ends_with(&format!("Transcript:\nyou: {LATE_COMMITMENT}")));
}

#[test]
fn a_new_answer_replaces_only_the_items_nobody_touched_once_it_lands() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Sync");
    append(&mut t, "bob", &id, vec![seg(0, "you", LATE_COMMITMENT)]);
    let add = |t: &mut TestApp, text: &str| {
        call(
            t,
            "bob",
            "addAction",
            json!({ "meetingId": id, "text": text, "assignee": "" }),
        )
        .as_str()
        .unwrap()
        .to_owned()
    };
    let same = add(&mut t, "Send the contract");
    let stale = add(&mut t, "Book the room");
    let edited = add(&mut t, "Draft the memo");
    let ticked = add(&mut t, "Call the bank");
    t.advance(1_000);
    call(
        &mut t,
        "bob",
        "editAction",
        json!({ "actionId": edited, "text": "Draft the memo by Friday", "assignee": "" }),
    );
    call(
        &mut t,
        "bob",
        "setActionDone",
        json!({ "actionId": ticked, "done": true }),
    );
    let other = start(&mut t, "bob", "Other");
    let elsewhere = t.as_("bob").call(
        "analyzeWithAi",
        json!({ "meetingId": other, "model": MODEL, "replace": [same] }),
    );
    assert_eq!(code(elsewhere), "Invalid");
    let texts = |t: &mut TestApp| -> Vec<String> {
        let mut texts: Vec<String> = view(t, "bob", "listActions", json!({ "meetingId": id }))
            .as_array()
            .unwrap()
            .iter()
            .map(|a| a["text"].as_str().unwrap().to_owned())
            .collect();
        texts.sort();
        texts
    };
    let before = texts(&mut t);
    let replace = json!([same, stale, edited, ticked]);

    // A request that fails leaves every item as it was.
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL, "replace": replace }),
    );
    sent(t.run_started_actions());
    assert_eq!(
        texts(&mut t),
        before,
        "nothing goes before the answer lands"
    );
    sent(ai.land(&mut t, |_| {
        Err("the inference service answered 500".to_owned())
    }));
    assert_eq!(texts(&mut t), before);

    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL, "replace": replace }),
    );
    settle(&mut t, &ai, notes_model);
    assert_eq!(
        texts(&mut t),
        [
            "Call the bank",
            "Draft the memo by Friday",
            "Send the contract (by March 3)"
        ],
        "the edited and ticked items stay, the answer's item is there once"
    );
}

/// An untouched item on bob's meeting, and whether it is still there.
fn bobs_item(t: &mut TestApp) -> (String, String) {
    let id = start(t, "bob", "Sync");
    append(t, "bob", &id, vec![seg(0, "you", LATE_COMMITMENT)]);
    let item = call(
        t,
        "bob",
        "addAction",
        json!({ "meetingId": id, "text": "Book the room", "assignee": "" }),
    )
    .as_str()
    .unwrap()
    .to_owned();
    (id, item)
}

fn has_item(t: &mut TestApp, id: &str, item: &str) -> bool {
    view(t, "bob", "listActions", json!({ "meetingId": id }))
        .as_array()
        .unwrap()
        .iter()
        .any(|a| a["id"] == item)
}

#[test]
fn a_summary_request_a_client_forges_is_refused_and_replaces_nothing() {
    let mut t = app();
    let _ai = common::FakeInference::install(&mut t);
    let (id, item) = bobs_item(&mut t);
    call(
        &mut t,
        "cy",
        "aiSummary",
        json!({ "job": { "meetingId": id, "model": MODEL, "text": "forged", "replace": [item] } }),
    );
    let ran = t.run_started_actions();
    assert_eq!(ran.len(), 1);
    // `claimAi` refuses it: the action fails with that call's error as its message.
    let inner = match ran.into_iter().next().unwrap().expect_err("forged") {
        Failure::App { code, fields } if code == "ActionCall" => {
            serde_json::from_str::<Value>(fields["message"].as_str().unwrap()).unwrap()
        }
        other => panic!("expected a refused call, got {other:?}"),
    };
    assert_eq!(inner["code"], "Forbidden");
    assert!(has_item(&mut t, &id, &item));
}

#[test]
fn an_answer_replaces_at_most_a_meetings_worth_of_items() {
    let mut t = app();
    let _ai = common::FakeInference::install(&mut t);
    let (id, item) = bobs_item(&mut t);
    let mut replace: Vec<String> = (0..500).map(|n| format!("missing-{n}")).collect();
    replace.push(item.clone());
    let refused = t.as_("bob").call(
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL, "replace": replace }),
    );
    assert_eq!(code(refused), "Invalid");
    assert!(has_item(&mut t, &id, &item));
}

#[test]
fn the_request_over_the_notes_waits_for_every_chunk_in_any_order() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 240);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    sent(ai.land_where(
        &mut t,
        |r| meeting_notes(r) && part_of(r) == 1,
        |r| Ok(format!("- Notes on part 1. {}", notes_model(r).unwrap())),
    ));
    sent(t.run_started_actions());
    let chunks = ai.requests().iter().filter(|r| meeting_notes(r)).count() as u32;
    assert!(chunks >= 3, "{chunks}");

    // The other chunks land last first; the summary is asked only once every one has landed.
    for k in (2..=chunks).rev() {
        assert!(
            !ai.requests().iter().any(summary_request),
            "asked before chunk {k}"
        );
        sent(ai.land_where(
            &mut t,
            |r| meeting_notes(r) && part_of(r) == k,
            |r| {
                Ok(format!(
                    "- Notes on part {}. {}",
                    part_of(r),
                    notes_model(r).unwrap()
                ))
            },
        ));
        sent(t.run_started_actions());
    }
    let summaries: Vec<Value> = ai.requests().into_iter().filter(summary_request).collect();
    assert_eq!(summaries.len(), 1);
    // The notes in time order, whatever order they landed in.
    let text = user_text(&summaries[0]);
    let at: Vec<usize> = (1..=chunks)
        .map(|k| {
            text.find(&format!("- Notes on part {k}."))
                .expect("every chunk's notes")
        })
        .collect();
    assert!(at.windows(2).all(|w| w[0] < w[1]), "{at:?}");
    assert!(text.contains(LATE_COMMITMENT));
    settle(&mut t, &ai, notes_model);
    assert_eq!(
        view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }))["summary"],
        "Priya takes the contract."
    );
    assert!(common::ai_failures(&t, "bob").is_empty());
    assert!(
        !common::stored_has(&t, "Notes on part"),
        "no chunk's notes are left"
    );
}

#[test]
fn the_answer_over_the_notes_is_read_when_it_lands_before_its_request_is_recorded() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 120);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    sent(ai.land_where(&mut t, meeting_notes, notes_model));
    sent(t.run_started_actions());
    sent(ai.land_where(&mut t, meeting_notes, notes_model));
    // The summary's action is started, not run: its answer is told first.
    let early = ai.next_id();
    t.deliver(
        common::INFERENCE,
        "aiAnswered",
        json!({ "requestId": early }),
    )
    .expect("the callback");
    sent(t.run_started_actions());
    let answered = ai.answer_where(summary_request, notes_model);
    assert_eq!(
        answered
            .iter()
            .map(|(id, _)| id.as_str())
            .collect::<Vec<_>>(),
        [early.as_str()]
    );
    sent(t.run_started_actions());
    assert_eq!(
        view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }))["summary"],
        "Priya takes the contract."
    );
    let actions = view(&mut t, "bob", "listActions", json!({ "meetingId": id }));
    assert_eq!(actions[0]["createdBy"], "bob", "made for whoever asked");
}

/// How many requests a long meeting's first run sends: the same for the same meeting.
fn long_meeting_first_requests() -> usize {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 120);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    ai.requests().len()
}

#[test]
fn notes_that_all_land_before_they_are_recorded_still_finish_the_request() {
    let n = long_meeting_first_requests();
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 120);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    // Every chunk's answer is told before its action records it: trackAi reads each as bob.
    for k in 1..=n {
        t.deliver(
            common::INFERENCE,
            "aiAnswered",
            json!({ "requestId": format!("req-{k}") }),
        )
        .expect("the callback");
    }
    sent(t.run_started_actions());
    assert_eq!(ai.answer_where(|_| true, notes_model).len(), n);
    settle(&mut t, &ai, notes_model);

    assert!(common::ai_failures(&t, "bob").is_empty());
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "Priya takes the contract.");
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(
        insights["people"].as_array().map(Vec::len),
        Some(2),
        "{insights}"
    );
    assert!(!common::stored_has(&t, "req-"), "no answer left waiting");
}

#[test]
fn a_chunk_that_fails_ends_its_request_once_and_drops_the_notes() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 120);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    let kept = |_: &Value| Ok("- NOTE-KEPT".to_owned());
    sent(ai.land_where(&mut t, |r| meeting_notes(r) && part_of(r) == 1, kept));
    assert!(
        common::stored_has(&t, "NOTE-KEPT"),
        "the first chunk's notes are kept"
    );
    sent(t.run_started_actions());

    sent(ai.land_where(
        &mut t,
        |r| meeting_notes(r) && part_of(r) == 2,
        |_| Err("the inference service answered 500".to_owned()),
    ));
    let failures = common::ai_failures(&t, "bob");
    assert_eq!(failures.len(), 1, "{failures:?}");
    assert_eq!(failures[0]["method"], "aiSummary");
    assert!(failures[0]["reason"].as_str().unwrap().contains("500"));
    assert!(!common::stored_has(&t, "NOTE-KEPT"));

    // The other chunks' answers land and are dropped: no summary, no second failure.
    sent(ai.land_where(&mut t, meeting_notes, kept));
    settle(&mut t, &ai, notes_model);
    assert!(!ai.requests().iter().any(summary_request));
    assert_eq!(common::ai_failures(&t, "bob").len(), 1);
    assert!(!common::stored_has(&t, "NOTE-KEPT"));
    assert!(
        !common::stored_has(&t, "aiNotes"),
        "no chunk request is left"
    );
    assert_eq!(
        view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }))["summary"],
        ""
    );
}

#[test]
fn a_chunked_request_sends_its_other_chunks_only_once_the_first_lands() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 120);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    let summary_parts = |ai: &common::FakeInference| {
        ai.requests()
            .iter()
            .filter(|r| meeting_notes(r))
            .map(part_of)
            .collect::<Vec<_>>()
    };
    assert_eq!(summary_parts(&ai), [1], "one chunk goes out first");
    // The first chunk fails for a reason every chunk would: none of the others is sent.
    ai.fail_with_code("not_approved");
    sent(ai.land_where(&mut t, meeting_notes, |_| {
        Err("not approved: the organization has not approved the inference service".to_owned())
    }));
    sent(t.run_started_actions());
    assert_eq!(summary_parts(&ai), [1]);
    let failures: Vec<Value> = common::ai_failures(&t, "bob")
        .into_iter()
        .filter(|f| f["method"] == "aiSummary")
        .collect();
    assert_eq!(failures.len(), 1, "{failures:?}");
    assert_eq!(
        (&failures[0]["code"], &failures[0]["fatal"]),
        (&json!("not_approved"), &json!(true))
    );

    // Once the first chunk's notes land, the others go out, and the request over them follows.
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    let before = summary_parts(&ai).len();
    sent(ai.land_where(&mut t, meeting_notes, notes_model));
    sent(t.run_started_actions());
    // One run's text fits two 192 KiB chunks: the second goes out once the first lands.
    assert!(
        summary_parts(&ai).len() > before,
        "the other chunk went out"
    );
    settle(&mut t, &ai, notes_model);
    assert!(ai.requests().iter().any(summary_request));
}

#[test]
fn a_cloud_ai_failure_carries_private_inferences_code_and_whether_it_is_fatal() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Launch sync");
    append(&mut t, "bob", &id, vec![seg(0, "you", "Hello")]);
    for (code, fatal) in [("timed_out", false), ("egress_off", true), ("busy", true)] {
        ai.fail_with_code(code);
        call(
            &mut t,
            "bob",
            "analyzeWithAi",
            json!({ "meetingId": id, "model": MODEL }),
        );
        sent(t.run_started_actions());
        sent(ai.land(&mut t, |_| Err("words a client never reads".to_owned())));
        let failures = common::ai_failures(&t, "bob");
        let last = failures.last().expect("told");
        assert_eq!(
            (&last["code"], &last["fatal"]),
            (&json!(code), &json!(fatal))
        );
    }
}

#[test]
fn a_piece_failed_by_the_nodes_own_reason_reads_as_worth_a_retry() {
    let mut t = app();
    let _ai = common::FakeInference::install(&mut t);
    let id = upload(&mut t);
    let action = call(&mut t, "bob", "transcribePiece", piece(&id, 0, 0));
    call(
        &mut t,
        "bob",
        "onActionFailed",
        json!({ "actionId": action, "method": "aiTranscribe", "reason": "timed out 5 times" }),
    );
    let p = &pieces(&mut t, &id)[0];
    assert_eq!(
        (&p["status"], &p["code"], &p["fatal"]),
        (&json!("failed"), &json!("failed"), &json!(false))
    );
}

#[test]
fn a_chunk_refused_when_sent_ends_its_request_once() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 120);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    ai.refuse("NoAccess", json!({}));
    // Priya's request is sent whole and refused as before; each chunked one is told once.
    let refused = t
        .run_started_actions()
        .into_iter()
        .filter(Result::is_err)
        .count();
    assert_eq!(refused, 1);
    let mut methods: Vec<String> = common::ai_failures(&t, "bob")
        .iter()
        .map(|f| f["method"].as_str().unwrap().to_owned())
        .collect();
    methods.sort_unstable();
    assert_eq!(methods, ["aiPerson", "aiSummary"]);
    assert!(common::ai_failures(&t, "bob")
        .iter()
        .all(|f| f["code"] == "no_access" && f["fatal"] == true));
    assert!(
        !common::stored_has(&t, "too long for one request"),
        "no chunked request is left"
    );
}

#[test]
fn a_meeting_read_in_chunks_costs_what_a_short_one_does() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 240);
    // Spend all but the 3 requests a meeting of two people takes (MAX_CLOUD_AI_REQUESTS).
    let (first, second) = (upload(&mut t), upload(&mut t));
    ai.refuse("NoAccess", json!({}));
    for n in 0..6_000_u32 - 3 {
        let (meeting, index) = if n < 4_000 {
            (&first, n)
        } else {
            (&second, n - 4_000)
        };
        call(&mut t, "bob", "transcribePiece", piece(meeting, index, 0));
    }
    let _ = t.run_started_actions();
    ai.accept();

    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    settle(&mut t, &ai, notes_model);
    assert!(ai.requests().iter().filter(|r| meeting_notes(r)).count() >= 3);
    let actions = view(&mut t, "bob", "listActions", json!({ "meetingId": id }));
    assert_eq!(actions[0]["assignee"], "Priya", "{actions}");
    let over = t
        .as_("bob")
        .call("transcribePiece", piece(&second, 1_997, 0));
    let over = over.expect_err("over the account's requests");
    assert_eq!(
        common::cloud_ai(&over),
        ("out_of_requests".to_owned(), true)
    );
}

/// The id of the chunked request stored for the meeting's summary.
fn summary_chunked(t: &TestApp) -> String {
    let value = common::stored_values(t)
        .into_iter()
        .map(|v| String::from_utf8_lossy(&v).into_owned())
        .find(|v| v.contains("The meeting was too long for one request"))
        .expect("a chunked summary");
    let at = value.find("chunked").expect("its id");
    value[at + "chunked".len()..]
        .trim_start_matches(|c: char| !c.is_ascii_hexdigit())
        .chars()
        .take(16)
        .collect()
}

#[test]
fn only_analyze_acts_for_a_chunked_request() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Quarterly planning");
    long_meeting(&mut t, &id, 120);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    let chunked = summary_chunked(&t);
    assert_eq!(chunked.len(), 16, "{chunked}");

    // Another member starts the actions themselves, naming bob's request: refused before
    // anything is sent, so bob's request neither fails nor takes their notes.
    let sent_before = ai.requests().len();
    call(
        &mut t,
        "cy",
        "aiNotes",
        json!({ "job": { "chunked": chunked, "chunk": 0, "chunks": 3,
        "meetingId": id, "model": MODEL, "about": "", "max": 100, "text": "forged" } }),
    );
    call(
        &mut t,
        "cy",
        "aiSummary",
        json!({ "job": { "meetingId": id, "model": MODEL,
        "text": "forged", "chunked": chunked } }),
    );
    ai.refuse("NoAccess", json!({}));
    let ran = t.run_started_actions();
    assert_eq!(ran.len(), 2);
    for result in ran {
        let failure = format!("{:?}", result.expect_err("not started by analyzeWithAi"));
        assert!(failure.contains("only analyzeWithAi"), "{failure}");
    }
    ai.accept();
    assert_eq!(ai.requests().len(), sent_before);
    settle(&mut t, &ai, notes_model);
    assert!(common::ai_failures(&t, "bob").is_empty());
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "Priya takes the contract.");
}

#[test]
fn only_analyze_starts_a_meetings_cloud_ai_request() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Launch sync");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "you", "We launch on Friday")],
    );
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    settle(&mut t, &ai, model_answer);
    let sent_before = ai.requests().len();

    // A member starting the actions on bob's meeting, or bob on his own without
    // analyzeWithAi's check and charge, is refused before anything is sent.
    for who in ["cy", "bob"] {
        call(
            &mut t,
            who,
            "aiSummary",
            json!({ "job": { "meetingId": id, "model": MODEL, "text": "forged" } }),
        );
        call(
            &mut t,
            who,
            "aiPerson",
            json!({ "job": { "meetingId": id, "key": "you", "name": "you",
            "model": MODEL, "text": "forged" } }),
        );
    }
    let ran = t.run_started_actions();
    assert_eq!(ran.len(), 4);
    for result in ran {
        let failure = format!("{:?}", result.expect_err("not started by analyzeWithAi"));
        assert!(failure.contains("only analyzeWithAi"), "{failure}");
    }
    assert_eq!(ai.requests().len(), sent_before);
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "The team agreed to launch on Friday.");
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights["updatedBy"], "bob");

    // The legitimate path still works after the refusals.
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    settle(&mut t, &ai, model_answer);
    assert_eq!(ai.requests().len(), sent_before * 2);
}

#[test]
fn a_member_cannot_read_or_drop_another_members_cloud_ai_answer() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Launch sync");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "you", "We launch on Friday")],
    );
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    let landed = ai.answer_where(|_| true, model_answer);
    assert_eq!(landed.len(), 2, "the summary and one person");

    // cy names bob's answers before Private Inference tells Sylence they landed.
    for (request_id, _) in &landed {
        call(&mut t, "cy", "aiRead", json!({ "requestId": request_id }));
    }
    let ran = t.run_started_actions();
    assert_eq!(ran.len(), landed.len());
    for result in ran {
        let failure = format!("{:?}", result.expect_err("not started by aiAnswered"));
        assert!(failure.contains("only who asked"), "{failure}");
    }
    assert!(ai.forgotten().is_empty(), "nothing forgotten");
    assert!(common::ai_failures(&t, "bob").is_empty());

    // Bob's answers are still read and saved when they land.
    for (request_id, callback) in landed {
        t.deliver(
            common::INFERENCE,
            &callback,
            json!({ "requestId": request_id }),
        )
        .expect("the callback");
    }
    let read = t.run_started_actions();
    assert_eq!(read.len(), 2);
    sent(read);
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "The team agreed to launch on Friday.");
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights["updatedBy"], "bob");
    assert_eq!(ai.forgotten().len(), 2);
}

#[test]
fn a_whole_answer_that_lands_before_its_request_is_recorded_is_read() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Launch sync");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "you", "We launch on Friday")],
    );
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    let early = ai.next_id();
    t.deliver(
        common::INFERENCE,
        "aiAnswered",
        json!({ "requestId": early }),
    )
    .expect("the callback");
    sent(t.run_started_actions());
    // The person's request, sent first, is the one whose answer was told early.
    assert_eq!(ai.answer_where(|_| true, model_answer).len(), 2);
    let read = t.run_started_actions();
    assert_eq!(read.len(), 1, "trackAi starts the read");
    sent(read);
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights["updatedBy"], "bob");
    assert_eq!(ai.forgotten(), [early]);
    assert!(common::ai_failures(&t, "bob").is_empty());
}

#[test]
fn the_asker_reading_their_own_answer_saves_it_as_it_was_asked() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Launch sync");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "you", "We launch on Friday")],
    );
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    sent(t.run_started_actions());
    let landed = ai.answer_where(|r| !summary_request(r), model_answer);
    assert_eq!(landed.len(), 1, "one person");

    // Bob reads his own answer before it is told landed, naming a job he wrote: not taken.
    let forged = json!({ "meetingId": id, "key": "FORGED-LABEL", "name": "x", "model": MODEL,
        "text": "", "chunked": "" })
    .to_string();
    call(
        &mut t,
        "bob",
        "aiRead",
        json!({ "requestId": landed[0].0, "request": { "method": "aiPerson",
        "meetingId": id, "folderId": "", "model": MODEL, "by": "bob", "job": forged,
        "sentAt": "0" } }),
    );
    let _ = t.run_started_actions();
    t.deliver(
        common::INFERENCE,
        "aiAnswered",
        json!({ "requestId": landed[0].0 }),
    )
    .expect("the callback");
    sent(t.run_started_actions());
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(
        insights["people"].as_array().map(Vec::len),
        Some(1),
        "{insights}"
    );
    assert_eq!(
        insights["people"][0]["label"], "you",
        "the label it was asked for"
    );
}

#[test]
fn a_cloud_ai_action_that_fails_before_it_claims_its_request_leaves_nothing_behind() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "bob", "Launch sync");
    append(
        &mut t,
        "bob",
        &id,
        vec![seg(0, "you", "We launch on Friday")],
    );
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    let actions = common::stored_action_keys(&t);
    assert_eq!(actions.len(), 2, "the summary's and one person's");
    let failed =
        |action: &str| json!({ "actionId": action, "method": "aiSummary", "reason": "timed out" });

    // Only whoever started them hears they failed.
    let other = t.as_("cy").call("onActionFailed", failed(&actions[0]));
    assert_eq!(code(other), "Forbidden");
    assert!(common::stored_has(&t, "aiSummary"));

    // The node reports both failed before they ran.
    for action in &actions {
        call(&mut t, "bob", "onActionFailed", failed(action));
    }
    assert!(common::stored_action_keys(&t).is_empty());
    assert!(!common::stored_has(&t, "aiSummary") && !common::stored_has(&t, "aiPerson"));

    // A late run of either is refused before anything is sent.
    let late = t.run_started_actions();
    assert_eq!(late.len(), 2);
    for result in late {
        let failure = format!("{:?}", result.expect_err("its request is gone"));
        assert!(failure.contains("only analyzeWithAi"), "{failure}");
    }
    assert!(ai.requests().is_empty());
}

/// "OggS" and a little more, as base64url: a piece's bytes.
const PIECE: &str = "T2dnUwACAAAAAAAAAAA";

fn piece(id: &str, index: u32, start_ms: u32) -> Value {
    json!({ "meetingId": id, "index": index, "startMs": start_ms, "mime": "audio/ogg",
            "audio": PIECE, "language": "en" })
}

/// A transcript as Private Inference answers it, in seconds from the piece's start.
fn transcript(segments: &[(f64, f64, &str)]) -> common::Answer {
    let segments: Vec<Value> = segments
        .iter()
        .map(|(start, end, text)| json!({ "start": start, "end": end, "text": text }))
        .collect();
    Ok(json!({ "text": "", "segments": segments, "duration": 30.0 }).to_string())
}

fn pieces(t: &mut TestApp, id: &str) -> Vec<Value> {
    view(
        t,
        "bob",
        "transcribing",
        json!({ "meetingId": id, "fromIndex": 0 }),
    )
    .as_array()
    .cloned()
    .unwrap_or_default()
}

fn upload(t: &mut TestApp) -> String {
    let m = call(
        t,
        "bob",
        "startMeeting",
        json!({ "title": "Upload", "platform": "upload", "url": "", "model": "Cloud AI", "language": "en" }),
    );
    m.as_str().expect("an id").to_owned()
}

#[test]
fn only_the_recorder_sends_pieces_and_bad_ones_are_refused() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = upload(&mut t);
    let other = t.as_("cy").call("transcribePiece", piece(&id, 0, 0));
    assert_eq!(code(other), "Forbidden");
    let missing = t.as_("bob").call("transcribePiece", piece("nope", 0, 0));
    assert_eq!(code(missing), "NotFound");
    let mut bad = Vec::new();
    let mut p = piece(&id, 0, 0);
    p["mime"] = json!("audio/flac");
    bad.push(p);
    let mut p = piece(&id, 0, 0);
    p["audio"] = json!("");
    bad.push(p);
    let mut p = piece(&id, 0, 0);
    p["language"] = json!("English");
    bad.push(p);
    bad.push(piece(&id, 4_000, 0));
    bad.push(piece(&id, 0, 5 * 60 * 60 * 1_000 + 1));
    for p in bad {
        let refused = t.as_("bob").call("transcribePiece", p.clone());
        assert_eq!(code(refused), "Invalid", "{p}");
    }
    // A codec named after the type is fine, and so is no language (detected).
    let mut p = piece(&id, 0, 0);
    p["mime"] = json!("audio/ogg; codecs=opus");
    p["language"] = json!("");
    call(&mut t, "bob", "transcribePiece", p);
    assert!(t.events_for("bob").iter().all(|(n, _)| n != "PieceDone"));
    sent_all(t.run_started_actions());

    // The action itself, started by a client, sends nothing.
    let job =
        json!({ "meetingId": id, "index": 0, "startMs": 0, "mime": "audio/ogg", "language": "en" });
    call(
        &mut t,
        "bob",
        "aiTranscribe",
        json!({ "job": job, "audio": PIECE }),
    );
    let ran = t.run_started_actions();
    let failure = format!(
        "{:?}",
        ran[0].as_ref().expect_err("not sent by transcribePiece")
    );
    assert!(failure.contains("only transcribePiece"), "{failure}");
    assert_eq!(ai.requests().len(), 1);
}

#[test]
fn a_piece_goes_to_private_inference_and_its_lines_land_in_place() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = upload(&mut t);

    // Pieces 1 and 0, sent out of order.
    let second = call(&mut t, "bob", "transcribePiece", piece(&id, 1, 30_000));
    let first = call(&mut t, "bob", "transcribePiece", piece(&id, 0, 0));
    assert!(first.as_str().unwrap().starts_with("a."), "{first}");
    let sent = pieces(&mut t, &id);
    assert_eq!(sent.len(), 2);
    assert_eq!(sent[0]["index"], 0);
    assert_eq!(sent[0]["status"], "sent");
    assert_eq!(sent[0]["actionId"], first);
    assert_eq!(sent[1]["startMs"], 30_000);
    assert_eq!(sent[1]["actionId"], second);
    sent_all(t.run_started_actions());

    // Private Inference took both, with the callback, the type and the language.
    let requests = ai.requests();
    assert_eq!(requests.len(), 2);
    for r in &requests {
        assert_eq!(r["callback"], "aiAnswered");
        assert_eq!(r["mime"], "audio/ogg");
        assert_eq!(r["language"], "en");
        assert_eq!(r["audio"], PIECE);
    }
    assert_eq!(ai.queued(), 2);
    // Nothing is stored before the transcripts land.
    let none = view(
        &mut t,
        "bob",
        "transcript",
        json!({ "meetingId": id, "fromSeq": 0, "limit": 500 }),
    );
    assert_eq!(none["segments"], json!([]));

    // Piece 1 (sent first) has two stretches, one too long for one line; piece 0 one.
    let long =
        "We looked at the numbers for the quarter today. They are better than we hoped for. \
                Sales went up in every region we sell in. Next we plan the launch for the spring.";
    let answers = std::cell::RefCell::new(
        vec![
            transcript(&[(0.5, 2.0, " Second piece. "), (2.0, 28.0, long)]),
            transcript(&[(1.0, 4.0, "First piece.")]),
        ]
        .into_iter(),
    );
    sent_all(ai.land(&mut t, |_| answers.borrow_mut().next().expect("an answer")));

    let page = view(
        &mut t,
        "bob",
        "transcript",
        json!({ "meetingId": id, "fromSeq": 0, "limit": 500 }),
    );
    let lines = page["segments"].as_array().unwrap();
    let seqs: Vec<u64> = lines.iter().map(|l| l["seq"].as_u64().unwrap()).collect();
    assert_eq!(seqs, [0, 100, 101, 102, 103]);
    let starts: Vec<u64> = lines
        .iter()
        .map(|l| l["startMs"].as_u64().unwrap())
        .collect();
    assert!(starts.windows(2).all(|w| w[0] <= w[1]), "{starts:?}");
    assert_eq!(lines[0]["text"], "First piece.");
    assert_eq!(lines[0]["startMs"], 1_000);
    assert_eq!(lines[0]["endMs"], 4_000);
    assert_eq!(lines[1]["text"], "Second piece.");
    assert_eq!(lines[1]["startMs"], 30_500);
    assert_eq!(lines[4]["endMs"], 58_000);
    for l in lines {
        assert_eq!(l["speaker"], "others");
        assert_eq!(l["name"], "");
        let span = l["endMs"].as_u64().unwrap() - l["startMs"].as_u64().unwrap();
        assert!(span <= 12_000, "{l}");
    }
    let done = pieces(&mut t, &id);
    assert_eq!(done[0]["status"], "done");
    assert_eq!(done[0]["lines"], 1);
    assert_eq!(done[1]["lines"], 4);
    let told: Vec<Value> = t
        .events_for("bob")
        .into_iter()
        .filter(|(n, _)| n == "PieceDone")
        .map(|(_, d)| d)
        .collect();
    assert_eq!(told.len(), 2);
    assert!(t.events_for("cy").iter().all(|(n, _)| n != "PieceDone"));
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["segments"], 5);
    assert_eq!(ai.forgotten().len(), 2);
    assert!(common::ai_failures(&t, "bob").is_empty());

    // The voices are named after, as for any upload.
    let named = call(
        &mut t,
        "bob",
        "nameSegments",
        json!({ "meetingId": id, "names": [{ "seq": 0, "name": "Speaker 1" }] }),
    );
    assert_eq!(named, json!(1));

    // No client stores a transcript itself, and a done piece is not sent (nor paid for) again.
    let forged = t.as_("bob").call(
        "saveAiTranscript",
        json!({ "requestId": "req-1", "lines": [] }),
    );
    assert_eq!(code(forged), "Forbidden");
    let again = t.as_("bob").call("transcribePiece", piece(&id, 0, 0));
    assert_eq!(taken(again).0, "done");
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["segments"], 5);
}

#[test]
fn a_piece_from_the_microphone_lands_as_you() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = upload(&mut t);
    let mut bad = piece(&id, 0, 0);
    bad["speaker"] = json!("them");
    assert_eq!(code(t.as_("bob").call("transcribePiece", bad)), "Invalid");

    // Piece 0 from the microphone, piece 1 from the call (no speaker: others).
    let mut mine = piece(&id, 0, 0);
    mine["speaker"] = json!("you");
    call(&mut t, "bob", "transcribePiece", mine);
    let mut theirs = piece(&id, 1, 5_000);
    theirs["speaker"] = json!("others");
    call(&mut t, "bob", "transcribePiece", theirs);
    sent_all(t.run_started_actions());
    let answers = std::cell::RefCell::new(
        vec![
            transcript(&[(0.0, 2.0, "Mine.")]),
            transcript(&[(0.0, 2.0, "Theirs.")]),
        ]
        .into_iter(),
    );
    sent_all(ai.land(&mut t, |_| answers.borrow_mut().next().expect("an answer")));
    let page = view(
        &mut t,
        "bob",
        "transcript",
        json!({ "meetingId": id, "fromSeq": 0, "limit": 500 }),
    );
    let lines = page["segments"].as_array().unwrap();
    let who: Vec<(u64, &str, &str)> = lines
        .iter()
        .map(|l| {
            (
                l["seq"].as_u64().unwrap(),
                l["speaker"].as_str().unwrap(),
                l["text"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(who, [(0, "you", "Mine."), (100, "others", "Theirs.")]);
}

#[test]
fn a_piece_that_fails_says_why_and_can_be_sent_again() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = upload(&mut t);

    // Refused when it was sent: the node reports the action's failure to the app, as its starter.
    ai.refuse(
        "OverMonthlyLimit",
        json!({ "limit": "1000", "used": "990", "reserved": "20" }),
    );
    let action = call(&mut t, "bob", "transcribePiece", piece(&id, 0, 0));
    let ran = t.run_started_actions();
    let failure = common::node_reason(ran[0].as_ref().expect_err("refused"));
    let args = json!({ "actionId": action, "method": "aiTranscribe", "reason": failure });
    let other = t.as_("cy").call("onActionFailed", args.clone());
    assert_eq!(code(other), "Forbidden");
    call(&mut t, "bob", "onActionFailed", args);
    let p = &pieces(&mut t, &id)[0];
    assert_eq!(p["status"], "failed");
    assert_eq!(
        (&p["code"], &p["fatal"]),
        (&json!("over_monthly_limit"), &json!(true))
    );
    ai.accept();

    // Sent again, taken, then failed at Cloud AI: whoever sent it hears it.
    let again = call(&mut t, "bob", "transcribePiece", piece(&id, 0, 0));
    assert_ne!(again, action);
    assert_eq!(pieces(&mut t, &id)[0]["status"], "sent");
    // The old action's report no longer touches the piece.
    call(
        &mut t,
        "bob",
        "onActionFailed",
        json!({ "actionId": action, "method": "aiTranscribe", "reason": "late" }),
    );
    assert_eq!(pieces(&mut t, &id)[0]["status"], "sent");
    sent_all(t.run_started_actions());
    sent_all(ai.land(&mut t, |_| {
        Err("the inference service answered 413".to_owned())
    }));
    let failures = common::ai_failures(&t, "bob");
    assert_eq!(failures.len(), 1, "{failures:?}");
    assert_eq!(failures[0]["method"], "aiTranscribe");
    assert_eq!(failures[0]["meetingId"], id.as_str());
    // A Private Inference that names no code: a failure worth a retry.
    assert_eq!(
        (&failures[0]["code"], &failures[0]["fatal"]),
        (&json!("failed"), &json!(false))
    );
    let p = &pieces(&mut t, &id)[0];
    assert_eq!(p["status"], "failed");
    assert!(p["reason"].as_str().unwrap().contains("413"), "{p}");
    assert_eq!((&p["code"], &p["fatal"]), (&json!("failed"), &json!(false)));

    // A third time it lands.
    call(&mut t, "bob", "transcribePiece", piece(&id, 0, 0));
    sent_all(t.run_started_actions());
    sent_all(ai.land(&mut t, |_| transcript(&[(0.0, 1.5, "Hello.")])));
    let p = &pieces(&mut t, &id)[0];
    assert_eq!(
        (p["status"].as_str(), p["reason"].as_str()),
        (Some("done"), Some(""))
    );

    // A transcript for a meeting deleted meanwhile is reported, not stored.
    call(&mut t, "bob", "transcribePiece", piece(&id, 1, 30_000));
    sent_all(t.run_started_actions());
    call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": id }));
    sent_all(ai.land(&mut t, |_| transcript(&[(0.0, 1.5, "Gone.")])));
    assert_eq!(common::ai_failures(&t, "bob").len(), 2);
    let gone = t
        .as_("bob")
        .view("transcribing", json!({ "meetingId": id, "fromIndex": 0 }));
    assert_eq!(code(gone), "NotFound");
}

#[test]
fn a_piece_is_sent_again_only_after_it_failed_and_at_most_three_times() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = upload(&mut t);
    let first = call(&mut t, "bob", "transcribePiece", piece(&id, 0, 0));
    // In flight: not sent twice, and the refusal names the action to keep waiting on.
    let twice = t.as_("bob").call("transcribePiece", piece(&id, 0, 0));
    assert_eq!(taken(twice), ("sent".to_owned(), first.clone()));
    sent_all(t.run_started_actions());
    sent_all(ai.land(&mut t, |_| transcript(&[(0.0, 1.5, "Hello.")])));
    // Done: not sent again.
    let done = t.as_("bob").call("transcribePiece", piece(&id, 0, 0));
    assert_eq!(taken(done), ("done".to_owned(), first));
    // A failing piece: three tries, then no more.
    for _ in 0..3 {
        call(&mut t, "bob", "transcribePiece", piece(&id, 1, 30_000));
        sent_all(t.run_started_actions());
        sent_all(ai.land(&mut t, |_| {
            Err("the inference service answered 500".to_owned())
        }));
        assert_eq!(pieces(&mut t, &id)[1]["status"], "failed");
    }
    let fourth = t.as_("bob").call("transcribePiece", piece(&id, 1, 30_000));
    assert_eq!(taken(fourth).0, "failed");
}

#[test]
fn an_account_starts_at_most_its_cloud_ai_requests_in_30_days() {
    let mut t = app();
    let _ai = common::FakeInference::install(&mut t);
    let first = upload(&mut t);
    let second = upload(&mut t);
    let max = 6_000_u32; // MAX_CLOUD_AI_REQUESTS
    let per = 4_000_u32; // MAX_PIECES
    for n in 0..max {
        let (id, index) = if n < per {
            (&first, n)
        } else {
            (&second, n - per)
        };
        call(&mut t, "bob", "transcribePiece", piece(id, index, 0));
    }
    let over = t
        .as_("bob")
        .call("transcribePiece", piece(&second, max - per, 0));
    let over = over.expect_err("over the account's requests");
    assert_eq!(
        common::cloud_ai(&over),
        ("out_of_requests".to_owned(), true)
    );
}

#[test]
fn cloud_ai_usage_counts_the_callers_requests_in_the_window() {
    let mut t = app();
    let _ai = common::FakeInference::install(&mut t);
    let window = 30 * 24 * 60 * 60 * 1_000_u64;
    let start = common::T0 / window * window;
    let fresh = view(&mut t, "bob", "cloudAiUsage", json!({}));
    assert_eq!(
        fresh,
        json!({ "requests": 0, "max": 6_000, "windowStart": start.to_string(),
                "windowEnd": (start + window).to_string() })
    );
    let id = upload(&mut t);
    for index in 0..3 {
        call(&mut t, "bob", "transcribePiece", piece(&id, index, 0));
    }
    assert_eq!(
        view(&mut t, "bob", "cloudAiUsage", json!({}))["requests"],
        3
    );
    // Only the caller's own requests.
    assert_eq!(view(&mut t, "cy", "cloudAiUsage", json!({}))["requests"], 0);
    // A new window starts from nothing (the harness moves a view's clock with a call).
    t.set_time(start + window);
    let _ = upload(&mut t);
    let next = view(&mut t, "bob", "cloudAiUsage", json!({}));
    assert_eq!(next["requests"], 0, "{next}");
    assert_eq!(next["windowStart"], (start + window).to_string());
}

#[test]
fn storage_usage_sums_the_callers_recordings() {
    let mut t = app();
    assert_eq!(
        view(&mut t, "bob", "storageUsage", json!({})),
        json!({ "recordings": 0, "bytes": "0" })
    );
    let first = upload_meeting(&mut t, "bob");
    attach(
        &mut t,
        "bob",
        &first,
        &[&[1_u8; 4_096]],
        "audio/mpeg",
        1_000,
    )
    .unwrap();
    let second = upload_meeting(&mut t, "bob");
    attach(
        &mut t,
        "bob",
        &second,
        &[&[2_u8; 1_000], &[3_u8; 24]],
        "audio/mpeg",
        1_000,
    )
    .unwrap();
    let other = upload_meeting(&mut t, "cy");
    attach(&mut t, "cy", &other, &[&[4_u8; 512]], "audio/mpeg", 1_000).unwrap();
    assert_eq!(
        view(&mut t, "bob", "storageUsage", json!({})),
        json!({ "recordings": 2, "bytes": "5120" })
    );
    call(&mut t, "bob", "removeAudio", json!({ "meetingId": first }));
    assert_eq!(
        view(&mut t, "bob", "storageUsage", json!({})),
        json!({ "recordings": 1, "bytes": "1024" })
    );
}

#[test]
fn without_cloud_ai_a_piece_is_refused_when_sent() {
    let mut t = app();
    let id = upload(&mut t);
    call(&mut t, "bob", "transcribePiece", piece(&id, 0, 0));
    let ran = t.run_started_actions();
    let failure = ran[0].as_ref().expect_err("no endpoint");
    assert_eq!(common::cloud_ai(failure), ("not_linked".to_owned(), true));
}

/// A `PieceTaken` refusal's piece status and the action that sent it.
fn taken(r: Result<Value, Failure>) -> (String, Value) {
    match r {
        Err(Failure::App { code, fields }) if code == "PieceTaken" => (
            fields["status"].as_str().unwrap_or_default().to_owned(),
            fields["actionId"].clone(),
        ),
        other => panic!("expected PieceTaken, got {other:?}"),
    }
}

fn sent_all(results: Vec<Result<Value, Failure>>) {
    for result in results {
        result.expect("each piece handed to Cloud AI");
    }
}
