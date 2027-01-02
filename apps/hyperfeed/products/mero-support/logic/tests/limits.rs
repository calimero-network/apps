//! What visitors may store on a desk, when unsent uploads go, and deleting a conversation.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use base64::Engine as _;
use calimero_sdk::testing::{Failure, TestApp};
use common::{desk, ALICE, EVE, LINK, T0};
use mero_support::{MAX_OPEN_UPLOADS, PER_CONVERSATION, PER_DAY, UPLOAD_PART};
use serde_json::{json, Value};

const HOUR: u64 = 3_600_000;

fn code<T: std::fmt::Debug>(r: Result<T, Failure>) -> String {
    match r {
        Err(Failure::App { code, .. }) => code,
        Err(Failure::Refused { status, code }) => format!("{status} {code}"),
        other => format!("{other:?}"),
    }
}

/// What a `LimitReached` says.
fn limit<T: std::fmt::Debug>(r: Result<T, Failure>) -> String {
    match r {
        Err(Failure::App { code, fields }) if code == "LimitReached" => format!("{fields:?}"),
        other => panic!("not a limit: {other:?}"),
    }
}

/// A visitor key of its own per `n`.
fn key(n: u64) -> String {
    format!("{n:064x}")
}

fn chat(t: &mut TestApp, who: &str, body: &str) -> String {
    t.visitor(LINK, who)
        .call("start", json!({ "kind": "chat", "subject": "", "body": body, "name": "", "email": "", "attachments": [] }))
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

fn upload(t: &mut TestApp, who: &str, id: &str, bytes: &[u8]) -> Result<Value, Failure> {
    t.visitor(LINK, who).call_with_body(
        "uploadBody",
        json!({ "id": id, "name": "f.bin", "mime": "application/pdf" }),
        bytes,
    )
}

fn send(t: &mut TestApp, who: &str, id: &str, uploads: Value) -> Result<Value, Failure> {
    t.visitor(LINK, who).call(
        "send",
        json!({ "id": id, "body": "", "attachments": [], "uploads": uploads }),
    )
}

/// The files and bytes the desk counts as visitors', as its settings say.
fn held(t: &mut TestApp) -> (u64, u64) {
    let s = t.as_("bob").view("settings", json!({})).unwrap()["storage"].clone();
    let n = |k: &str| s[k].as_str().unwrap().parse().unwrap();
    (n("files"), n("bytes"))
}

#[test]
fn a_conversation_takes_so_many_files_and_says_so() {
    let mut t = desk();
    let id = chat(&mut t, ALICE, "Files coming");
    let (mut sent, mib) = (0, vec![7u8; 1024]);
    while sent < PER_CONVERSATION.files {
        let up = upload(&mut t, ALICE, &id, &mib).unwrap()["upload"].clone();
        send(&mut t, ALICE, &id, json!([up])).unwrap();
        sent += 1;
    }
    assert_eq!(held(&mut t), (sent, sent * 1024));
    let said = limit(upload(&mut t, ALICE, &id, &mib));
    assert!(said.contains("start a new conversation"), "{said}");
    // However the file comes.
    let begun = t.visitor(LINK, ALICE).call(
        "beginUpload",
        json!({ "id": id, "name": "x", "mime": "", "size": "10" }),
    );
    limit(begun);
    let inline = json!([{ "name": "a.txt", "mime": "text/plain", "data": "aGk=" }]);
    limit(t.visitor(LINK, ALICE).call(
        "send",
        json!({ "id": id, "body": "", "attachments": inline, "uploads": null }),
    ));
    // Words still go, and another conversation has room of its own.
    t.visitor(LINK, ALICE)
        .call(
            "send",
            json!({ "id": id, "body": "No file then", "attachments": [], "uploads": null }),
        )
        .unwrap();
    let next = chat(&mut t, ALICE, "Another");
    upload(&mut t, ALICE, &next, &mib).unwrap();
}

#[test]
fn a_conversation_takes_so_much_text_and_an_agent_still_answers_in_it() {
    let mut t = desk();
    let id = chat(&mut t, ALICE, "hello");
    // 10,000 characters of 4 bytes each.
    let long = json!({ "id": id, "body": "𝄞".repeat(10_000), "attachments": [], "uploads": null });
    for _ in 0..PER_CONVERSATION.text_bytes / 40_000 {
        t.visitor(LINK, ALICE).call("send", long.clone()).unwrap();
    }
    let said = limit(t.visitor(LINK, ALICE).call("send", long));
    assert!(said.contains("This conversation is full"), "{said}");
    t.as_("bob")
        .call("reply", json!({ "id": id, "body": "Let's start a new one", "note": false, "status": null, "attachments": [] }))
        .unwrap();
}

#[test]
fn a_desk_takes_so_many_bytes_of_files_a_day_whatever_the_visitors() {
    let mut t = desk();
    let file = vec![1u8; 10 << 20];
    let fits = PER_DAY.file_bytes / file.len() as u64;
    let mut sent = 0;
    let mut visitor = 0;
    let (mut who, mut id) = (String::new(), String::new());
    while sent < fits {
        // Nine 10 MiB files fit a conversation with room left, so the day's limit is the one met.
        if sent % 9 == 0 {
            visitor += 1;
            who = key(visitor);
            id = chat(&mut t, &who, "Files");
        }
        let up = upload(&mut t, &who, &id, &file).unwrap()["upload"].clone();
        send(&mut t, &who, &id, json!([up])).unwrap();
        sent += 1;
    }
    let id = chat(&mut t, EVE, "One more");
    let said = limit(upload(&mut t, EVE, &id, &file));
    assert!(said.contains("try again tomorrow"), "{said}");
    t.set_time(T0 + 24 * HOUR);
    upload(&mut t, EVE, &id, &file).unwrap();
}

#[test]
fn an_upload_nobody_sent_makes_room_an_hour_later_whoever_began_it() {
    let mut t = desk();
    let mut begun = 0;
    let mut visitor = 0;
    while begun < MAX_OPEN_UPLOADS {
        // The desk takes 30 new conversations a minute.
        if visitor > 0 && visitor % 30 == 0 {
            t.advance(1_000 * 60);
        }
        visitor += 1;
        let who = key(visitor);
        let id = chat(&mut t, &who, "A file");
        for _ in 0..3.min(MAX_OPEN_UPLOADS - begun) {
            upload(&mut t, &who, &id, b"bytes").unwrap();
            begun += 1;
        }
    }
    t.advance(60_000);
    let id = chat(&mut t, ALICE, "Mine now");
    assert_eq!(code(upload(&mut t, ALICE, &id, b"bytes")), "Busy");
    assert_eq!(held(&mut t), (begun, begun * 5));
    t.advance(HOUR);
    upload(&mut t, ALICE, &id, b"bytes").unwrap();
    // Their room is back: the twenty oldest went, one came.
    assert_eq!(held(&mut t), (begun - 19, (begun - 19) * 5));
}

#[test]
fn a_file_in_pieces_counts_as_its_pieces_arrive() {
    let mut t = desk();
    let id = chat(&mut t, ALICE, "A log");
    let size = UPLOAD_PART + 100;
    let up = t
        .visitor(LINK, ALICE)
        .call(
            "beginUpload",
            json!({ "id": id, "name": "a.log", "mime": "", "size": size.to_string() }),
        )
        .unwrap()["upload"]
        .clone();
    assert_eq!(held(&mut t), (0, 0), "nothing came yet");
    let part = |t: &mut TestApp, k: u64, n: u64| {
        let data = base64::engine::general_purpose::STANDARD.encode(vec![3u8; n as usize]);
        t.visitor(LINK, ALICE)
            .call(
                "uploadPart",
                json!({ "upload": up, "k": k.to_string(), "data": data }),
            )
            .unwrap();
    };
    part(&mut t, 1, 100);
    assert_eq!(held(&mut t), (1, 100));
    part(&mut t, 0, UPLOAD_PART);
    part(&mut t, 0, UPLOAD_PART);
    assert_eq!(held(&mut t), (1, size), "a piece again counts once");
    send(&mut t, ALICE, &id, json!([up])).unwrap();
    assert_eq!(held(&mut t), (1, size), "sent, it is still one file");
}

#[test]
fn an_agent_deletes_a_conversation_with_its_files_and_makes_room() {
    let mut t = desk();
    let keep = chat(&mut t, EVE, "Keep this zebra");
    let id = chat(&mut t, ALICE, "A giraffe picture");
    let up = upload(&mut t, ALICE, &id, b"picture").unwrap()["upload"].clone();
    send(&mut t, ALICE, &id, json!([up])).unwrap();
    upload(&mut t, ALICE, &id, b"not sent").unwrap();
    let blob = t
        .as_("bob")
        .call_with_body(
            "uploadFile",
            json!({ "name": "a.pdf", "mime": "" }),
            b"answer",
        )
        .unwrap()["blob"]
        .as_str()
        .unwrap()
        .to_owned();
    t.as_("bob")
        .call("reply", json!({ "id": id, "body": "See the file", "note": false, "status": null, "attachments": [{ "blob": blob, "name": "" }] }))
        .unwrap();
    t.as_("bob")
        .call("setTags", json!({ "id": id, "tags": ["animals"] }))
        .unwrap();
    assert_eq!(held(&mut t), (2, 15));
    assert_eq!(t.blob_refs(&blob), 1);

    // Agents only; not the customer, not a guest.
    let args = json!({ "id": id });
    assert_eq!(
        code(
            t.visitor(LINK, ALICE)
                .call("deleteConversation", args.clone())
        ),
        "403 FORBIDDEN"
    );
    assert_eq!(
        code(t.as_("gus").call("deleteConversation", args.clone())),
        "AgentsOnly"
    );
    let r = t
        .as_("bob")
        .call("deleteConversation", args.clone())
        .unwrap();
    assert_eq!(r, json!({ "done": true }));

    assert_eq!(held(&mut t), (0, 0));
    assert_eq!(t.blob_refs(&blob), 0, "no row keeps the file");
    assert_eq!(
        code(t.as_("bob").view("conversation", args)),
        "NoSuchConversation"
    );
    let bob = |t: &mut TestApp, m: &str, a: Value| t.as_("bob").view(m, a).unwrap();
    assert_eq!(
        bob(&mut t, "search", json!({ "text": "giraffe" })),
        json!([])
    );
    assert_eq!(
        bob(&mut t, "tagged", json!({ "tag": "animals" })),
        json!([])
    );
    assert_eq!(
        bob(&mut t, "customer", json!({ "key": ALICE })),
        json!(null)
    );
    let mine = t.visitor(LINK, ALICE).view("myConversations", json!({}));
    assert_eq!(mine.unwrap(), json!([]));
    // The customer's widget and the agents hear of it; the other conversation is untouched.
    let heard = t.events_for_visitor(ALICE).pop().unwrap();
    assert_eq!(
        heard,
        ("Customer".into(), json!({ "id": id, "what": "deleted" }))
    );
    assert!(t
        .events_for("cy")
        .iter()
        .any(|(n, d)| n == "Deleted" && d["id"] == json!(id)));
    assert_eq!(
        bob(&mut t, "search", json!({ "text": "zebra" }))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        bob(&mut t, "customer", json!({ "key": EVE }))[1][0]["id"],
        json!(keep)
    );
    // A new conversation never takes the old number.
    assert_eq!(chat(&mut t, ALICE, "Again"), "3");
}

#[test]
fn a_long_conversation_goes_in_steps() {
    let mut t = desk();
    let id = chat(&mut t, ALICE, "hello");
    // 400 words each, the most a message puts in the index.
    for m in 0..10 {
        let body: Vec<String> = (0..450).map(|w| format!("w{m}x{w}")).collect();
        t.visitor(LINK, ALICE)
            .call(
                "send",
                json!({ "id": id, "body": body.join(" "), "attachments": [], "uploads": null }),
            )
            .unwrap();
    }
    let mut steps = 1;
    while t
        .as_("ada")
        .call("deleteConversation", json!({ "id": id }))
        .unwrap()["done"]
        == json!(false)
    {
        steps += 1;
        assert!(steps < 10, "it ends");
    }
    assert!(steps > 1, "more than one run's writes");
    assert_eq!(
        code(t.as_("bob").view("conversation", json!({ "id": id }))),
        "NoSuchConversation"
    );
    let left = t.as_("bob").view("search", json!({ "text": "w1x1" }));
    assert_eq!(left.unwrap(), json!([]));
}
