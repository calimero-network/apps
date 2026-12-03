//! Shared excerpts on core's real wasmtime engine (`TestApp`): the workspace's
//! share link, snapshots of picked lines, who may stop a share, the limits,
//! and what a link's anonymous visitor (`TestApp::visitor`) may read.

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

fn err(result: Result<Value, Failure>) -> (String, String) {
    match result {
        Err(Failure::App { code, fields }) => {
            let message = fields["message"].as_str().unwrap_or_default().to_owned();
            (code, message)
        }
        other => panic!("expected an app error, got {other:?}"),
    }
}

/// Link `n`'s key: 32 bytes of hex, as core's `publicLinkKey(token)`.
fn link_id(n: u8) -> String {
    format!("{n:02x}").repeat(32)
}

fn token(n: u8) -> String {
    format!("pl_token{n:02}_abcdefghijklmnopqrstuvwxyz")
}

/// A visitor's own Ed25519 key (hex), as mero-js `useVisitor` proves it.
fn visitor_key(n: u8) -> String {
    format!("{:02x}", 0x90 + n).repeat(32)
}

fn turn_on(t: &mut TestApp, n: u8) -> Value {
    call(
        t,
        "owner",
        "setShareLink",
        json!({ "link": link_id(n), "token": token(n), "expiresAt": "0" }),
    )
}

/// A meeting by `who` with four lines: two by the recorder, one by Eve, one by
/// an unnamed other.
fn meeting(t: &mut TestApp, who: &str) -> String {
    let id = call(
        t,
        who,
        "startMeeting",
        json!({ "title": "Roadmap review", "platform": "zoom", "url": "",
                "model": "whisper-large-v3-turbo", "language": "en" }),
    )
    .as_str()
    .expect("an id")
    .to_owned();
    let line = |seq: u32, speaker: &str, name: &str, text: &str| {
        json!({ "seq": seq, "startMs": seq * 30_000, "endMs": seq * 30_000 + 2_000,
                "speaker": speaker, "name": name, "text": text })
    };
    call(
        t,
        who,
        "appendSegments",
        json!({ "meetingId": id, "segments": [
            line(0, "you", "", "Shall we start?"),
            line(1, "others", "Eve ParkerEve Parker", "Yes, the roadmap first."),
            line(2, "others", "", "Can everyone hear me?"),
            line(3, "you", "", "Loud and clear."),
        ] }),
    );
    id
}

fn share(t: &mut TestApp, who: &str, meeting: &str, seqs: &[u32]) -> Result<Value, Failure> {
    t.as_(who).call(
        "shareLines",
        json!({ "meetingId": meeting, "seqs": seqs, "includeNames": true, "includeTimes": true,
                "youName": "Alex", "sharedBy": "Cy", "expiresInDays": 0 }),
    )
}

/// Moves the clock and logs a write: a view sees the newest entry's time.
fn later(t: &mut TestApp, ms: u64) {
    t.advance(ms);
    call(
        t,
        "owner",
        "startMeeting",
        json!({ "title": "Tick", "platform": "meet", "url": "", "model": "m", "language": "en" }),
    );
}

fn read(t: &mut TestApp, link: u8, share_id: &str) -> Result<Value, Failure> {
    t.visitor(&link_id(link), &visitor_key(1))
        .view("sharedExcerpt", json!({ "shareId": share_id }))
}

fn page(
    t: &mut TestApp,
    link: u8,
    share_id: &str,
    offset: u32,
    limit: u32,
) -> Result<Value, Failure> {
    t.visitor(&link_id(link), &visitor_key(1)).view(
        "sharedLines",
        json!({ "shareId": share_id, "offset": offset, "limit": limit }),
    )
}

#[test]
fn only_the_owner_turns_sharing_on_and_off() {
    let mut t = app();
    assert_eq!(
        view(&mut t, "bob", "shareLinkStatus", json!({})),
        json!({ "enabled": false, "token": null })
    );
    let (code, _) = err(t.as_("bob").call(
        "setShareLink",
        json!({ "link": link_id(1), "token": token(1), "expiresAt": "0" }),
    ));
    assert_eq!(code, "Forbidden");
    let on = turn_on(&mut t, 1);
    assert_eq!(on, json!({ "enabled": true, "token": token(1) }));
    // Members read the token: it is what every share address carries.
    assert_eq!(
        view(&mut t, "cy", "shareLinkStatus", json!({})),
        json!({ "enabled": true, "token": token(1) })
    );
    let (code, _) = err(t.as_("bob").call("clearShareLink", json!({})));
    assert_eq!(code, "Forbidden");
    assert_eq!(
        call(&mut t, "owner", "clearShareLink", json!({})),
        json!(link_id(1))
    );
    assert_eq!(
        call(&mut t, "owner", "clearShareLink", json!({})),
        Value::Null
    );
    assert_eq!(
        view(&mut t, "bob", "shareLinkStatus", json!({}))["enabled"],
        json!(false)
    );
}

#[test]
fn a_share_link_is_checked() {
    let mut t = app();
    for (link, tok, expires) in [
        ("abc".to_owned(), token(1), "0".to_owned()),
        ("zz".repeat(32), token(1), "0".to_owned()),
        (link_id(1), "short".to_owned(), "0".to_owned()),
        (
            link_id(1),
            "has.a.dot.in.the.token.xx".to_owned(),
            "0".to_owned(),
        ),
        (link_id(1), token(1), "1".to_owned()),
    ] {
        let (code, _) = err(t.as_("owner").call(
            "setShareLink",
            json!({ "link": link, "token": tok, "expiresAt": expires }),
        ));
        assert_eq!(code, "Invalid", "{link} {tok} {expires}");
    }
    // A link past its expiry is as good as none.
    call(
        &mut t,
        "owner",
        "setShareLink",
        json!({ "link": link_id(1), "token": token(1), "expiresAt": (common::T0 + 60_000).to_string() }),
    );
    assert_eq!(
        view(&mut t, "bob", "shareLinkStatus", json!({}))["enabled"],
        json!(true)
    );
    later(&mut t, 60_000);
    assert_eq!(
        view(&mut t, "bob", "shareLinkStatus", json!({})),
        json!({ "enabled": false, "token": null })
    );
}

#[test]
fn sharing_needs_the_share_link() {
    let mut t = app();
    let m = meeting(&mut t, "bob");
    let (code, message) = err(share(&mut t, "bob", &m, &[0]));
    assert_eq!(code, "Refused");
    assert!(message.contains("public sharing is off"), "{message}");
}

#[test]
fn a_visitor_reads_the_snapshot_of_the_picked_lines() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    call(
        &mut t,
        "bob",
        "setSpeakerName",
        json!({ "meetingId": m, "label": "others", "name": "Sam" }),
    );
    // Any member shares, in any order; the share is in call order.
    let id = share(&mut t, "cy", &m, &[2, 0, 1, 1])
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(id.len(), 32);
    assert!(id.bytes().all(|b| b.is_ascii_hexdigit()));

    let seen = read(&mut t, 1, &id).unwrap();
    assert_eq!(seen["title"], json!("Roadmap review"));
    assert_eq!(seen["platform"], json!("zoom"));
    assert_eq!(seen["startedAt"], json!(common::T0.to_string()));
    assert_eq!(seen["expiresAt"], json!("0"));
    assert_eq!(seen["sharedBy"], json!("Cy"));
    assert_eq!(seen["lines"], json!(3));
    assert_eq!(seen["speakers"], json!(["Alex", "Eve Parker", "Sam"]));
    assert_eq!(
        page(&mut t, 1, &id, 0, 200).unwrap(),
        json!([
            { "voice": 0, "startMs": 0, "text": "Shall we start?" },
            { "voice": 1, "startMs": 30_000, "text": "Yes, the roadmap first." },
            { "voice": 2, "startMs": 60_000, "text": "Can everyone hear me?" },
        ])
    );
    // Nothing that names the meeting, the workspace or its people's accounts.
    let all = seen.to_string();
    assert!(!all.contains(&m) && !all.contains("cy") && !all.contains("bob"));

    // A snapshot: editing the line afterwards leaves the share as it was.
    call(
        &mut t,
        "bob",
        "editSegment",
        json!({ "meetingId": m, "seq": 0, "text": "Changed later" }),
    );
    assert_eq!(
        page(&mut t, 1, &id, 0, 1).unwrap()[0]["text"],
        json!("Shall we start?")
    );
}

#[test]
fn names_and_times_can_be_left_out() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    let id = call(
        &mut t,
        "bob",
        "shareLines",
        json!({ "meetingId": m, "seqs": [0, 1, 3], "includeNames": false, "includeTimes": false,
                "youName": "Alex", "sharedBy": "", "expiresInDays": 7 }),
    );
    let id = id.as_str().unwrap();
    let seen = read(&mut t, 1, id).unwrap();
    assert_eq!(seen["speakers"], json!(["Speaker 1", "Speaker 2"]));
    assert_eq!(seen["sharedBy"], json!(""));
    assert_eq!(
        page(&mut t, 1, id, 0, 10).unwrap(),
        json!([
            { "voice": 0, "startMs": null, "text": "Shall we start?" },
            { "voice": 1, "startMs": null, "text": "Yes, the roadmap first." },
            { "voice": 0, "startMs": null, "text": "Loud and clear." },
        ])
    );
    assert_eq!(
        seen["expiresAt"],
        json!((common::T0 + 7 * 86_400_000).to_string())
    );
}

#[test]
fn a_share_is_refused_alike_however_it_cannot_be_read() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    let id = share(&mut t, "bob", &m, &[0]).unwrap();
    let id = id.as_str().unwrap().to_owned();
    let gone = ("Refused".to_owned(), "this link no longer works".to_owned());

    // Unknown and malformed ids.
    assert_eq!(err(read(&mut t, 1, &"ab".repeat(16))), gone);
    assert_eq!(err(read(&mut t, 1, "nope")), gone);
    // Another public link of the instance (one the forms of a sibling feature might use).
    assert_eq!(err(read(&mut t, 2, &id)), gone);
    // Accounts and members read their meetings, not this.
    for who in ["owner", "bob"] {
        let (code, _) = err(t.as_(who).view("sharedExcerpt", json!({ "shareId": id })));
        assert_eq!(code, "Forbidden");
    }

    assert_eq!(err(page(&mut t, 2, &id, 0, 10)), gone);
    assert_eq!(err(page(&mut t, 1, &"ab".repeat(16), 0, 10)), gone);

    // Stopped.
    assert!(read(&mut t, 1, &id).is_ok());
    call(&mut t, "bob", "stopSharing", json!({ "shareId": id }));
    assert_eq!(err(read(&mut t, 1, &id)), gone);
    assert_eq!(err(page(&mut t, 1, &id, 0, 10)), gone);

    // Expired.
    let id = call(
        &mut t,
        "bob",
        "shareLines",
        json!({ "meetingId": m, "seqs": [1], "includeNames": true, "includeTimes": true,
                "youName": "", "sharedBy": "", "expiresInDays": 1 }),
    );
    let id = id.as_str().unwrap().to_owned();
    assert!(read(&mut t, 1, &id).is_ok());
    later(&mut t, 86_400_000);
    assert_eq!(err(read(&mut t, 1, &id)), gone);

    // Sharing turned off, then on with a new link: the old address is dead.
    let id = share(&mut t, "bob", &m, &[2]).unwrap();
    let id = id.as_str().unwrap().to_owned();
    call(&mut t, "owner", "clearShareLink", json!({}));
    assert_eq!(err(read(&mut t, 1, &id)), gone);
    turn_on(&mut t, 3);
    assert_eq!(err(read(&mut t, 1, &id)), gone);
    assert!(read(&mut t, 3, &id).is_ok());
}

/// The ABI marks exactly `sharedExcerpt` and `sharedLines` public: the node lets a link's
/// visitor call nothing else (`403` before the app runs).
#[test]
fn a_visitor_calls_only_the_two_public_reads() {
    let abi: Value = serde_json::from_str(include_str!("../res/abi.json")).expect("abi.json");
    let methods = abi["methods"].as_object().expect("methods");
    let public: Vec<&str> = methods
        .iter()
        .filter(|(_, m)| m["public"] == json!(true))
        .map(|(name, _)| name.as_str())
        .collect();
    assert_eq!(public, vec!["sharedExcerpt", "sharedLines"]);

    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    for (name, method) in methods {
        if public.contains(&name.as_str()) || method["kind"] == json!("init") {
            continue;
        }
        let args = json!({ "meetingId": m });
        let mut as_visitor = t.visitor(&link_id(1), &visitor_key(1));
        let result = if method["kind"] == json!("view") {
            as_visitor.view(name, args)
        } else {
            as_visitor.call(name, args)
        };
        assert!(
            // `#[app::allow(action)]` methods run, and refuse any caller but the action.
            matches!(result, Err(Failure::Refused { status: 403, .. }))
                || matches!(&result, Err(Failure::App { code, .. }) if code == "Forbidden"),
            "{name}: {result:?}"
        );
    }
}

#[test]
fn who_stops_a_share() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    let mut made = Vec::new();
    for _ in 0..3 {
        made.push(
            share(&mut t, "cy", &m, &[0])
                .unwrap()
                .as_str()
                .unwrap()
                .to_owned(),
        );
    }
    // Another member may not.
    let (code, _) = err(t
        .as_("gus")
        .call("stopSharing", json!({ "shareId": made[0] })));
    assert_eq!(code, "Forbidden");
    // Its author, the meeting's recorder and the owner may.
    call(&mut t, "cy", "stopSharing", json!({ "shareId": made[0] }));
    call(&mut t, "bob", "stopSharing", json!({ "shareId": made[1] }));
    call(
        &mut t,
        "owner",
        "stopSharing",
        json!({ "shareId": made[2] }),
    );
    let (code, _) = err(t
        .as_("cy")
        .call("stopSharing", json!({ "shareId": made[0] })));
    assert_eq!(code, "NotFound");
    assert_eq!(
        view(&mut t, "bob", "listShares", json!({ "meetingId": m })),
        json!([])
    );
}

#[test]
fn a_meeting_lists_its_live_shares_newest_first() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    let other = meeting(&mut t, "cy");
    let a = share(&mut t, "bob", &m, &[0, 1]).unwrap();
    t.advance(1_000);
    let b = share(&mut t, "cy", &m, &[2]).unwrap();
    share(&mut t, "cy", &other, &[3]).unwrap();
    let listed = view(&mut t, "gus", "listShares", json!({ "meetingId": m }));
    assert_eq!(
        listed,
        json!([
            { "id": b, "meetingId": m, "createdBy": "cy", "createdAt": (common::T0 + 1_000).to_string(),
              "expiresAt": "0", "lines": 1 },
            { "id": a, "meetingId": m, "createdBy": "bob", "createdAt": common::T0.to_string(),
              "expiresAt": "0", "lines": 2 },
        ])
    );
    // The list never carries the lines.
    assert!(!listed.to_string().contains("roadmap"));
}

#[test]
fn deleting_a_meeting_removes_its_shares() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    let id = share(&mut t, "cy", &m, &[0]).unwrap();
    let id = id.as_str().unwrap().to_owned();
    call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": m }));
    assert_eq!(
        err(read(&mut t, 1, &id)),
        ("Refused".to_owned(), "this link no longer works".to_owned())
    );
    let (code, _) = err(t.as_("cy").call("stopSharing", json!({ "shareId": id })));
    assert_eq!(code, "NotFound");
}

#[test]
fn a_share_checks_its_lines() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    let (code, _) = err(share(&mut t, "bob", &m, &[]));
    assert_eq!(code, "Invalid");
    let (code, _) = err(share(&mut t, "bob", &m, &[9]));
    assert_eq!(code, "NotFound");
    let (code, _) = err(share(&mut t, "bob", &"00".repeat(8), &[0]));
    assert_eq!(code, "NotFound");
    let too_many: Vec<u32> = (0..501).collect();
    let (code, message) = err(share(&mut t, "bob", &m, &too_many));
    assert_eq!(code, "Invalid");
    assert!(message.contains("500 lines"), "{message}");
    let (code, _) = err(t.as_("bob").call(
        "shareLines",
        json!({ "meetingId": m, "seqs": [0], "includeNames": true, "includeTimes": true,
                "youName": "", "sharedBy": "", "expiresInDays": 366 }),
    ));
    assert_eq!(code, "Invalid");
    let (code, _) = err(t.as_("bob").call(
        "shareLines",
        json!({ "meetingId": m, "seqs": [0], "includeNames": true, "includeTimes": true,
                "youName": "x".repeat(81), "sharedBy": "", "expiresInDays": 0 }),
    ));
    assert_eq!(code, "Invalid");
}

#[test]
fn an_account_shares_at_most_30_times_an_hour() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    for _ in 0..30 {
        share(&mut t, "cy", &m, &[0]).unwrap();
    }
    let (code, message) = err(share(&mut t, "cy", &m, &[0]));
    assert_eq!(code, "Refused");
    assert!(message.contains("this hour"), "{message}");
    // Per account: another member still shares.
    share(&mut t, "bob", &m, &[0]).unwrap();
    // The next clock hour starts over.
    t.advance(3_600_000);
    share(&mut t, "cy", &m, &[0]).unwrap();
}

#[test]
fn an_account_keeps_at_most_500_shares() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    let mut first = None;
    for i in 0..500 {
        if i % 30 == 0 && i > 0 {
            t.advance(3_600_000);
        }
        let id = share(&mut t, "cy", &m, &[0]).unwrap();
        first.get_or_insert(id);
    }
    t.advance(3_600_000);
    let (code, message) = err(share(&mut t, "cy", &m, &[0]));
    assert_eq!(code, "Refused");
    assert!(message.contains("500 shares"), "{message}");
    // Stopping one makes room.
    call(
        &mut t,
        "cy",
        "stopSharing",
        json!({ "shareId": first.unwrap() }),
    );
    share(&mut t, "cy", &m, &[0]).unwrap();
}

#[test]
fn expired_shares_make_room() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    for i in 0..500 {
        if i % 30 == 0 && i > 0 {
            t.advance(3_600_000);
        }
        t.as_("cy")
            .call(
                "shareLines",
                json!({ "meetingId": m, "seqs": [0], "includeNames": true, "includeTimes": true,
                        "youName": "", "sharedBy": "", "expiresInDays": 30 }),
            )
            .unwrap();
    }
    t.advance(30 * 86_400_000);
    share(&mut t, "cy", &m, &[0]).unwrap();
    assert_eq!(
        view(&mut t, "bob", "listShares", json!({ "meetingId": m }))
            .as_array()
            .map(Vec::len),
        Some(1)
    );
}

#[test]
fn share_events_carry_ids_not_text() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = meeting(&mut t, "bob");
    share(&mut t, "cy", &m, &[0]).unwrap();
    let events = t.events_for("bob");
    let changed = events
        .iter()
        .find(|(name, _)| name == "SharesChanged")
        .expect("a SharesChanged event");
    assert_eq!(changed.1["meetingId"], json!(m));
    let all = serde_json::to_string(&events).unwrap();
    assert!(!all.contains(&token(1)));
}

/// A meeting by `who` with `n` lines, appended in batches of 100.
fn long_meeting(t: &mut TestApp, who: &str, n: u32) -> String {
    let id = call(
        t,
        who,
        "startMeeting",
        json!({ "title": "All hands", "platform": "meet", "url": "", "model": "m", "language": "en" }),
    )
    .as_str()
    .unwrap()
    .to_owned();
    for from in (0..n).step_by(100) {
        let batch: Vec<Value> = (from..(from + 100).min(n))
            .map(|seq| {
                json!({ "seq": seq, "startMs": seq * 1_000, "endMs": seq * 1_000 + 900,
                        "speaker": if seq % 2 == 0 { "you" } else { "others" }, "text": format!("line {seq}") })
            })
            .collect();
        call(
            t,
            who,
            "appendSegments",
            json!({ "meetingId": id, "segments": batch }),
        );
    }
    id
}

#[test]
fn a_500_line_share_reads_in_pages_of_at_most_200() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = long_meeting(&mut t, "bob", 520);
    let seqs: Vec<u32> = (10..510).collect();
    let id = share(&mut t, "bob", &m, &seqs).unwrap();
    let id = id.as_str().unwrap().to_owned();
    let head = read(&mut t, 1, &id).unwrap();
    assert_eq!(head["lines"], json!(500));
    assert_eq!(head["speakers"], json!(["Alex", "Others"]));

    let mut all = Vec::new();
    let mut offset = 0;
    loop {
        // A larger limit is held to 200.
        let got = page(&mut t, 1, &id, offset, 1_000).unwrap();
        let got = got.as_array().unwrap().clone();
        if got.is_empty() {
            break;
        }
        assert!(got.len() <= 200);
        offset += got.len() as u32;
        all.extend(got);
    }
    assert_eq!(all.len(), 500);
    assert_eq!(all[0]["text"], json!("line 10"));
    assert_eq!(all[499]["text"], json!("line 509"));
    assert_eq!(
        page(&mut t, 1, &id, 250, 2).unwrap(),
        json!([
            { "voice": 0, "startMs": 260_000, "text": "line 260" },
            { "voice": 1, "startMs": 261_000, "text": "line 261" },
        ])
    );
    assert_eq!(page(&mut t, 1, &id, 500, 10).unwrap(), json!([]));
}

#[test]
fn deleting_a_meeting_removes_its_shares_lines_in_batches() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = long_meeting(&mut t, "bob", 600);
    let mut ids = Vec::new();
    for _ in 0..3 {
        let seqs: Vec<u32> = (0..500).collect();
        ids.push(
            share(&mut t, "cy", &m, &seqs)
                .unwrap()
                .as_str()
                .unwrap()
                .to_owned(),
        );
    }
    // 600 segments and 1,500 shared lines: three batches of 1,000.
    let mut rounds = 0;
    loop {
        rounds += 1;
        let r = call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": m }));
        if r["remaining"] == json!(0) {
            break;
        }
        assert!(rounds < 10, "{r}");
    }
    assert_eq!(rounds, 3);
    for id in &ids {
        assert!(read(&mut t, 1, id).is_err());
    }
    let (code, _) = err(t
        .as_("bob")
        .call("deleteMeeting", json!({ "meetingId": m })));
    assert_eq!(code, "NotFound");
}

#[test]
fn stopping_a_share_removes_its_lines() {
    let mut t = app();
    turn_on(&mut t, 1);
    let m = long_meeting(&mut t, "bob", 500);
    let seqs: Vec<u32> = (0..500).collect();
    let id = share(&mut t, "bob", &m, &seqs).unwrap();
    let id = id.as_str().unwrap().to_owned();
    call(&mut t, "bob", "stopSharing", json!({ "shareId": id }));
    // Nothing is left to remove: the meeting deletes in one batch.
    let r = call(&mut t, "bob", "deleteMeeting", json!({ "meetingId": m }));
    assert_eq!(r["remaining"], json!(0));
}
