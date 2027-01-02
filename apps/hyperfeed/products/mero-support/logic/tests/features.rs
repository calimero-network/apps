//! Business hours, the knowledge base and suggested answers, attachments, typing.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, TestApp};
use common::*;
use serde_json::{json, Value};

fn code<T: std::fmt::Debug>(r: Result<T, Failure>) -> String {
    match r {
        Err(Failure::App { code, .. }) => code,
        Err(Failure::Refused { status, code }) => format!("{status} {code}"),
        other => format!("{other:?}"),
    }
}

fn chat(t: &mut TestApp, who: &str, body: &str) -> String {
    t.visitor(LINK, who)
        .call("start", json!({ "kind": "chat", "subject": "", "body": body, "name": "Alice", "email": "", "attachments": [] }))
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

fn hours(enabled: bool, offset: i32) -> Value {
    let windows: Vec<Value> = (0..5)
        .map(|d| json!({ "day": d, "open": 540, "close": 1020 }))
        .collect();
    json!({ "hours": { "enabled": enabled, "utcOffsetMinutes": offset, "windows": windows } })
}

// T0 is Friday 2027-01-15, 08:00 UTC.
const HOUR: u64 = 3_600_000;

#[test]
fn business_hours_decide_whether_the_widget_is_online_and_when_the_desk_opens() {
    let mut t = desk();
    t.as_("bob")
        .call("setAvailable", json!({ "available": true }))
        .unwrap();
    // The widget sends its own clock: a view runs at the time of the last entry.
    let mut clock = T0;
    let info = |t: &mut TestApp, at: u64| {
        t.visitor(LINK, ALICE)
            .view("widgetInfo", json!({ "at": at.to_string() }))
            .unwrap()
    };
    assert_eq!(
        (
            info(&mut t, clock)["online"].clone(),
            info(&mut t, clock)["inHours"].clone()
        ),
        (json!(true), json!(true)),
        "hours are off by default"
    );

    assert!(
        code(t.as_("bob").call("setHours", hours(true, 0))).contains("Forbidden"),
        "only an admin sets hours"
    );
    assert_eq!(code(t.as_("ada").call("setHours", json!({ "hours": { "enabled": true, "utcOffsetMinutes": 0, "windows": [{ "day": 7, "open": 540, "close": 1020 }] } }))), "Invalid");
    t.as_("ada").call("setHours", hours(true, 0)).unwrap();
    let i = info(&mut t, clock);
    assert_eq!(
        (i["online"].clone(), i["inHours"].clone()),
        (json!(false), json!(false)),
        "08:00 UTC: closed, though bob is available"
    );
    assert_eq!(
        i["nextOpen"],
        json!((T0 + HOUR).to_string()),
        "opens at 09:00 the same day"
    );

    // The same moment is 09:00 in a desk an hour east of UTC.
    t.as_("ada").call("setHours", hours(true, 60)).unwrap();
    assert_eq!(info(&mut t, clock)["online"], json!(true));
    assert_eq!(info(&mut t, clock)["nextOpen"], json!("0"));

    // Saturday noon: next open is Monday 09:00 local (08:00 UTC).
    clock = T0 + 28 * HOUR;
    // The view alone would still judge at the last entry's time (T0), when the desk was open.
    assert_eq!(
        t.visitor(LINK, ALICE)
            .view("widgetInfo", json!({ "at": null }))
            .unwrap()["inHours"],
        json!(true)
    );
    t.set_time(clock);
    let i = info(&mut t, clock);
    assert_eq!(i["inHours"], json!(false));
    assert_eq!(i["nextOpen"], json!((T0 + 72 * HOUR).to_string()));
    // Customers can still write outside hours.
    chat(&mut t, ALICE, "Weekend question");
    assert_eq!(
        t.as_("ada").view("settings", json!({})).unwrap()["hours"]["utcOffsetMinutes"],
        json!(60)
    );
}

fn article(t: &mut TestApp, title: &str, body: &str, category: &str, published: bool) -> String {
    t.as_("bob")
        .call("saveArticle", json!({ "id": null, "title": title, "body": body, "category": category, "published": published }))
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn the_knowledge_base_serves_customers_published_articles_and_suggests_answers_to_agents() {
    let mut t = desk();
    let refund = article(&mut t, "How refunds work", "Refunds go back to the original card within 5 business days. Duplicate charges are refunded automatically.", "Billing", true);
    let reset = article(
        &mut t,
        "Reset your password",
        "Use the forgot password link on the sign in page. The reset email expires after one hour.",
        "Account",
        true,
    );
    let draft = article(
        &mut t,
        "Restore a backup",
        "Internal draft: restoring snapshots from cold storage.",
        "Backups",
        false,
    );
    assert_eq!(
        t.visitor(LINK, ALICE)
            .view("widgetInfo", json!({}))
            .unwrap()["helpCenter"],
        json!(true)
    );

    // Visitors: the list, an article, search as you type; never a draft, never a write.
    let list = t.visitor(LINK, ALICE).view("kbList", json!({})).unwrap();
    let titles: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["title"].as_str().unwrap())
        .collect();
    assert_eq!(
        titles,
        ["Reset your password", "How refunds work"],
        "by category: Account, Billing"
    );
    assert_eq!(
        code(
            t.visitor(LINK, ALICE)
                .view("kbArticle", json!({ "id": draft }))
        ),
        "NoSuchArticle"
    );
    assert_eq!(
        t.visitor(LINK, ALICE)
            .view("kbArticle", json!({ "id": reset }))
            .unwrap()["category"],
        json!("Account")
    );
    let hits = t
        .visitor(LINK, ALICE)
        .view("kbSearch", json!({ "text": "passw" }))
        .unwrap();
    assert_eq!(hits[0]["id"], json!(reset), "prefix search");
    assert!(t
        .visitor(LINK, ALICE)
        .view("kbSearch", json!({ "text": "snapshots" }))
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());
    assert!(code(t.visitor(LINK, ALICE).call(
        "saveArticle",
        json!({ "id": null, "title": "x", "body": "y", "category": "", "published": true })
    ))
    .starts_with("403"));
    assert_eq!(
        code(t.as_("gus").call(
            "saveArticle",
            json!({ "id": null, "title": "x", "body": "y", "category": "", "published": true })
        )),
        "AgentsOnly"
    );

    // Deflection: what the customer is typing finds the article, before any conversation.
    let s = t
        .visitor(LINK, ALICE)
        .view(
            "kbSuggest",
            json!({ "text": "I was charged twice, can I get a refund?" }),
        )
        .unwrap();
    assert_eq!(s[0]["id"], json!(refund));
    t.visitor(LINK, ALICE)
        .call("kbFeedback", json!({ "id": refund, "helpful": true }))
        .unwrap();
    assert_eq!(
        t.as_("bob")
            .view("articleById", json!({ "id": refund }))
            .unwrap()["helpful"],
        json!("1")
    );

    // Suggested answers for the agent, from the customer's latest message.
    let id = chat(&mut t, ALICE, "hello");
    assert!(
        t.as_("cy")
            .view("suggest", json!({ "id": id }))
            .unwrap()
            .as_array()
            .unwrap()
            .is_empty(),
        "nothing in 'hello'"
    );
    t.visitor(LINK, ALICE)
        .call(
            "send",
            json!({ "id": id, "body": "My password reset email never came", "attachments": [] }),
        )
        .unwrap();
    let s = t.as_("cy").view("suggest", json!({ "id": id })).unwrap();
    assert_eq!(s[0]["article"]["id"], json!(reset));
    assert!(s[0]["matched"]
        .as_array()
        .unwrap()
        .contains(&json!("password")));
    // An attachment alone says nothing: the suggestion stays.
    t.visitor(LINK, ALICE).call("send", json!({ "id": id, "body": "", "attachments": [{ "name": "a.txt", "mime": "text/plain", "data": "aGk=" }] })).unwrap();
    assert_eq!(
        t.as_("cy").view("suggest", json!({ "id": id })).unwrap()[0]["article"]["id"],
        json!(reset)
    );
    // Agents get drafts suggested too; customers never.
    let id2 = chat(&mut t, EVE, "How do I restore snapshots from my backup?");
    assert_eq!(
        t.as_("cy").view("suggest", json!({ "id": id2 })).unwrap()[0]["article"]["id"],
        json!(draft)
    );
    assert!(t
        .visitor(LINK, EVE)
        .view(
            "kbSuggest",
            json!({ "text": "How do I restore snapshots from my backup?" })
        )
        .unwrap()
        .as_array()
        .unwrap()
        .is_empty());

    // Editing and deleting.
    t.as_("bob").call("saveArticle", json!({ "id": draft, "title": "Restore a backup", "body": "Pick a snapshot and press Restore.", "category": "Backups", "published": true })).unwrap();
    assert_eq!(
        t.visitor(LINK, ALICE)
            .view("kbList", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        3
    );
    t.as_("bob")
        .call("deleteArticle", json!({ "id": draft }))
        .unwrap();
    assert_eq!(
        t.as_("bob")
            .view("articles", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n not really a picture";

fn b64(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16)
            | (u32::from(*c.get(1).unwrap_or(&0)) << 8)
            | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= c.len() {
                let _ = out.write_char(A[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[test]
fn attachments_inline_from_visitors_uploads_from_agents_streamed_and_never_from_a_note() {
    let mut t = desk();
    let id = chat(&mut t, ALICE, "The app shows an error");
    // A visitor attaches a screenshot inline, with no text; the desk writes it as a file.
    let file = json!({ "name": "C:\\Users\\a\\shot.png", "mime": "image/png", "data": b64(PNG) });
    t.visitor(LINK, ALICE)
        .call(
            "send",
            json!({ "id": id, "body": "", "attachments": [file] }),
        )
        .unwrap();
    let th = t
        .as_("bob")
        .view("conversation", json!({ "id": id }))
        .unwrap();
    let m = th["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(
        m["attachments"][0]["name"],
        json!("shot.png"),
        "no directories"
    );
    assert_eq!(m["attachments"][0]["image"], json!(true));
    assert_eq!(th["conversation"]["preview"], json!("📎 Attachment"));
    let seq = m["seq"].clone();
    // An agent (a member) always gets the bytes, streamed.
    t.as_("bob")
        .view("attachment", json!({ "id": id, "seq": seq, "n": "1" }))
        .unwrap();
    assert_eq!(t.last_stream_bytes().unwrap(), PNG);
    assert_eq!(
        code(
            t.visitor(LINK, EVE)
                .view("myAttachment", json!({ "id": id, "seq": seq, "n": "1" }))
        ),
        "NoSuchConversation"
    );

    // Over the inline limit, too many files, not base64, nothing at all.
    let big = json!({ "name": "big.bin", "mime": "application/octet-stream", "data": b64(&vec![7_u8; 300 * 1024]) });
    assert_eq!(
        code(t.visitor(LINK, ALICE).call(
            "send",
            json!({ "id": id, "body": "", "attachments": [big] })
        )),
        "TooLarge"
    );
    let six: Vec<Value> = (0..6)
        .map(|i| json!({ "name": format!("{i}.txt"), "mime": "text/plain", "data": "aGk=" }))
        .collect();
    assert_eq!(
        code(
            t.visitor(LINK, ALICE)
                .call("send", json!({ "id": id, "body": "x", "attachments": six }))
        ),
        "TooLarge"
    );
    assert_eq!(code(t.visitor(LINK, ALICE).call("send", json!({ "id": id, "body": "x", "attachments": [{ "name": "a", "mime": "text/plain", "data": "%%%" }] }))), "Invalid");
    assert_eq!(
        code(
            t.visitor(LINK, ALICE)
                .call("send", json!({ "id": id, "body": " ", "attachments": [] }))
        ),
        "Invalid",
        "nothing to send"
    );

    // An agent uploads a file (a byte body) and replies with it.
    let pdf: &[u8] = b"%PDF-1.7 invoice";
    assert!(
        code(t.visitor(LINK, ALICE).call_with_body(
            "uploadFile",
            json!({ "name": "x.pdf", "mime": "application/pdf" }),
            pdf
        ))
        .starts_with("403"),
        "the node takes no byte body from a visitor"
    );
    let up = t
        .as_("bob")
        .call_with_body(
            "uploadFile",
            json!({ "name": "invoice.pdf", "mime": "application/pdf" }),
            pdf,
        )
        .unwrap();
    let blob = up["blob"].as_str().unwrap().to_owned();
    assert_eq!(code(t.as_("cy").call("reply", json!({ "id": id, "body": "Invoice", "note": false, "status": null, "attachments": [{ "blob": blob, "name": "" }] }))), "UnknownBlob", "only the uploader attaches it");
    let seq = t.as_("bob").call("reply", json!({ "id": id, "body": "Here is the invoice", "note": false, "status": null, "attachments": [{ "blob": blob, "name": "" }] })).unwrap();
    assert!(
        t.blob_refs(&blob) >= 1,
        "state holds the file, so the node keeps it"
    );
    let th = t
        .visitor(LINK, ALICE)
        .view("myConversation", json!({ "id": id, "after": "0" }))
        .unwrap();
    let m = th["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(
        (
            m["attachments"][0]["name"].clone(),
            m["attachments"][0]["mime"].clone(),
            m["attachments"][0]["image"].clone()
        ),
        (json!("invoice.pdf"), json!("application/pdf"), json!(false))
    );

    // A visitor gets file bytes only once the desk has bytes egress on.
    assert!(
        code(
            t.visitor(LINK, ALICE)
                .view("myAttachment", json!({ "id": id, "seq": seq, "n": "1" }))
        )
        .starts_with("404"),
        "egress off: no stream to a visitor"
    );
    t.set_bytes_egress(true);
    t.visitor(LINK, ALICE)
        .view("myAttachment", json!({ "id": id, "seq": seq, "n": "1" }))
        .unwrap();
    assert_eq!(t.last_stream_bytes().unwrap(), pdf);

    // A note's attachment stays with the agents.
    let up = t
        .as_("bob")
        .call_with_body(
            "uploadFile",
            json!({ "name": "internal.pdf", "mime": "application/pdf" }),
            b"internal",
        )
        .unwrap();
    let note = t.as_("bob").call("reply", json!({ "id": id, "body": "internal", "note": true, "status": null, "attachments": [{ "blob": up["blob"], "name": "" }] })).unwrap();
    assert_eq!(
        code(
            t.visitor(LINK, ALICE)
                .view("myAttachment", json!({ "id": id, "seq": note, "n": "1" }))
        ),
        "NoSuchFile"
    );
    t.as_("cy")
        .view("attachment", json!({ "id": id, "seq": note, "n": "1" }))
        .unwrap();
    assert_eq!(t.last_stream_bytes().unwrap(), b"internal");
}

#[test]
fn typing_shows_on_the_other_side_for_six_seconds_and_ends_with_the_message() {
    let mut t = desk();
    let id = chat(&mut t, ALICE, "Hi there");
    // What a client shows: entries whose `until` its own clock has not passed.
    let mut clock = T0;
    let live = |now: u64, v: &Value| v["until"].as_str().unwrap().parse::<u64>().unwrap() > now;
    let agent_view = |t: &mut TestApp, now: u64, who: &str| {
        let v = t
            .as_(who)
            .view("conversation", json!({ "id": id }))
            .unwrap()["typing"]
            .clone();
        json!(v
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| live(now, e))
            .map(|e| e["name"].clone())
            .collect::<Vec<_>>())
    };
    let customer_view = |t: &mut TestApp, now: u64| {
        let v = t
            .visitor(LINK, ALICE)
            .view("myConversation", json!({ "id": id, "after": "0" }))
            .unwrap()["agentTyping"]
            .clone();
        if v.is_null() || !live(now, &v) {
            Value::Null
        } else {
            v["name"].clone()
        }
    };

    t.visitor(LINK, ALICE)
        .call("typing", json!({ "id": id }))
        .unwrap();
    assert_eq!(agent_view(&mut t, clock, "bob"), json!(["Alice"]));
    assert_eq!(t.events_for("bob").last().unwrap().0, "Typing");
    assert_eq!(
        code(t.visitor(LINK, EVE).call("typing", json!({ "id": id }))),
        "NoSuchConversation"
    );
    clock += 7_000;
    t.set_time(clock);
    assert_eq!(
        agent_view(&mut t, clock, "bob"),
        json!([]),
        "gone after six seconds"
    );

    t.as_("bob").call("typing", json!({ "id": id })).unwrap();
    assert_eq!(
        customer_view(&mut t, clock),
        json!("bob"),
        "no name set: a readable account's first word"
    );
    assert_eq!(agent_view(&mut t, clock, "bob"), json!([]), "not your own");
    assert_eq!(agent_view(&mut t, clock, "cy"), json!(["bob"]));
    assert_eq!(
        code(t.as_("gus").call("typing", json!({ "id": id }))),
        "AgentsOnly"
    );
    // An agent's display name is what customers see, here and on their messages.
    t.as_("bob")
        .call("setMyName", json!({ "name": "Bob Stone" }))
        .unwrap();
    t.as_("bob").call("typing", json!({ "id": id })).unwrap();
    assert_eq!(customer_view(&mut t, clock), json!("Bob Stone"));
    assert_eq!(
        t.as_("ada").view("settings", json!({})).unwrap()["names"]["bob"],
        json!("Bob Stone")
    );
    t.as_("bob")
        .call(
            "reply",
            json!({ "id": id, "body": "Hello!", "note": false, "status": null, "attachments": [] }),
        )
        .unwrap();
    assert_eq!(
        customer_view(&mut t, clock),
        Value::Null,
        "the reply ends it"
    );

    t.visitor(LINK, ALICE)
        .call("typing", json!({ "id": id }))
        .unwrap();
    t.visitor(LINK, ALICE)
        .call(
            "send",
            json!({ "id": id, "body": "Thanks", "attachments": [] }),
        )
        .unwrap();
    assert_eq!(agent_view(&mut t, clock, "bob"), json!([]));
}

#[test]
fn a_visitor_sends_a_large_file_in_pieces_and_it_streams_back_whole() {
    let mut t = desk();
    let id = chat(&mut t, ALICE, "Here is the log");
    // 600 KiB: three pieces of 256 KiB, 256 KiB and 88 KiB.
    let file: Vec<u8> = (0..600 * 1024).map(|i| (i % 251) as u8).collect();
    let started = t.visitor(LINK, ALICE).call("beginUpload", json!({ "id": id, "name": "app.log", "mime": "text/plain", "size": file.len().to_string() })).unwrap();
    let up = started["upload"].as_str().unwrap().to_owned();
    assert_eq!(
        (started["partBytes"].clone(), started["parts"].clone()),
        (json!("262144"), json!("3"))
    );
    let piece = |k: usize| b64(&file[k * 262_144..((k + 1) * 262_144).min(file.len())]);

    // Only its visitor sends pieces; each is exactly its size; a piece again is harmless.
    assert_eq!(
        code(t.visitor(LINK, EVE).call(
            "uploadPart",
            json!({ "upload": up, "k": "0", "data": piece(0) })
        )),
        "NoSuchFile"
    );
    assert_eq!(
        code(t.visitor(LINK, ALICE).call(
            "uploadPart",
            json!({ "upload": up, "k": "0", "data": b64(&file[..1000]) })
        )),
        "Invalid"
    );
    assert_eq!(
        code(t.visitor(LINK, ALICE).call(
            "uploadPart",
            json!({ "upload": up, "k": "3", "data": piece(0) })
        )),
        "Invalid"
    );
    for k in [0, 2, 0] {
        t.visitor(LINK, ALICE)
            .call(
                "uploadPart",
                json!({ "upload": up, "k": k.to_string(), "data": piece(k) }),
            )
            .unwrap();
    }
    assert_eq!(
        code(t.visitor(LINK, ALICE).call(
            "uploadPart",
            json!({ "upload": up, "k": "0", "data": piece(1) })
        )),
        "Invalid",
        "other bytes for a piece sent"
    );
    // Not finished: refused; another visitor cannot attach it.
    assert_eq!(
        code(t.visitor(LINK, ALICE).call(
            "send",
            json!({ "id": id, "body": "", "attachments": [], "uploads": [up] })
        )),
        "Invalid"
    );
    t.visitor(LINK, ALICE)
        .call(
            "uploadPart",
            json!({ "upload": up, "k": "1", "data": piece(1) }),
        )
        .unwrap();
    let eve = chat(&mut t, EVE, "mine");
    assert_eq!(
        code(t.visitor(LINK, EVE).call(
            "send",
            json!({ "id": eve, "body": "", "attachments": [], "uploads": [up] })
        )),
        "NoSuchFile"
    );

    let seq = t
        .visitor(LINK, ALICE)
        .call(
            "send",
            json!({ "id": id, "body": "the log", "attachments": [], "uploads": [up] }),
        )
        .unwrap();
    let m = t
        .as_("bob")
        .view("conversation", json!({ "id": id }))
        .unwrap()["messages"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .clone();
    assert_eq!(
        (
            m["attachments"][0]["name"].clone(),
            m["attachments"][0]["size"].clone()
        ),
        (json!("app.log"), json!((600 * 1024).to_string()))
    );
    t.as_("bob")
        .view("attachment", json!({ "id": id, "seq": seq, "n": "1" }))
        .unwrap();
    assert_eq!(
        t.last_stream_bytes().unwrap(),
        file,
        "the pieces stream back as one file"
    );
    assert_eq!(
        code(t.visitor(LINK, ALICE).call(
            "send",
            json!({ "id": id, "body": "", "attachments": [], "uploads": [up] })
        )),
        "NoSuchFile",
        "an upload is attached once"
    );

    // Limits: size, and three unfinished uploads per visitor.
    assert_eq!(
        code(t.visitor(LINK, ALICE).call(
            "beginUpload",
            json!({ "id": id, "name": "big", "mime": "", "size": (11 * 1024 * 1024).to_string() })
        )),
        "TooLarge"
    );
    for _ in 0..3 {
        t.visitor(LINK, ALICE)
            .call(
                "beginUpload",
                json!({ "id": id, "name": "x", "mime": "", "size": "10" }),
            )
            .unwrap();
    }
    assert_eq!(
        code(t.visitor(LINK, ALICE).call(
            "beginUpload",
            json!({ "id": id, "name": "x", "mime": "", "size": "10" })
        )),
        "Busy"
    );
    // An hour later they are gone, and a new one starts.
    t.set_time(T0 + 2 * 3_600_000);
    t.visitor(LINK, ALICE)
        .call(
            "beginUpload",
            json!({ "id": id, "name": "x", "mime": "", "size": "10" }),
        )
        .unwrap();
}

/// The `Customer` events a visitor hears on its own stream (`events_for_visitor`), oldest first.
fn heard(t: &TestApp, key: &str) -> Vec<String> {
    t.events_for_visitor(key)
        .into_iter()
        .filter(|(name, _)| name == "Customer")
        .map(|(_, d)| d["what"].as_str().unwrap().to_owned())
        .collect()
}

/// The customer hears what changes in their conversation on their own event stream (cluster version 1.0.3,
/// `Audience::Visitors`): a reply, a status, an agent typing. Never a note, never another
/// visitor's conversation, and no agent hears the customer's events; an agent-made ticket, which
/// has no visitor, tells no one and still works.
#[test]
fn the_customer_hears_replies_status_and_typing_addressed_to_their_key() {
    let mut t = desk();
    t.as_("bob")
        .call("setAvailable", json!({ "available": true }))
        .unwrap();
    let id = chat(&mut t, ALICE, "My backup failed");
    let _eve = chat(&mut t, EVE, "Hello?");
    // Their own messages reach the visitor's other tabs (the same key) too.
    assert_eq!(heard(&t, ALICE), vec!["message"]);

    t.as_("bob").call("typing", json!({ "id": id })).unwrap();
    t.as_("bob")
        .call("reply", json!({ "id": id, "body": "Internal: check logs", "note": true, "status": null, "attachments": [] }))
        .unwrap();
    t.as_("bob")
        .call("reply", json!({ "id": id, "body": "Try again now", "note": false, "status": null, "attachments": [] }))
        .unwrap();
    t.as_("bob")
        .call(
            "update",
            json!({ "id": id, "status": "solved", "priority": null, "assignee": null }),
        )
        .unwrap();
    assert_eq!(
        heard(&t, ALICE),
        vec!["message", "typing", "message", "status"],
        "no event for the note"
    );
    assert_eq!(
        heard(&t, EVE),
        vec!["message"],
        "only their own conversation"
    );
    let customer_events = t
        .events_for("bob")
        .into_iter()
        .filter(|(name, _)| name == "Customer")
        .count();
    assert_eq!(
        customer_events, 0,
        "agents never hear the customer's events"
    );
    // The event names the conversation, nothing about the agent.
    let (_, data) = t.events_for_visitor(ALICE).last().unwrap().clone();
    assert_eq!(data, json!({ "id": id, "what": "status" }));

    let ticket = t
        .as_("bob")
        .call("createTicket", json!({ "subject": "Phone call", "body": "Called in", "name": "Pat", "email": "pat@x.io" }))
        .unwrap();
    t.as_("bob")
        .call("reply", json!({ "id": ticket, "body": "Noted", "note": false, "status": null, "attachments": [] }))
        .unwrap();
    assert_eq!(heard(&t, ALICE).len(), 4);
}

/// A visitor sends a file as the call's byte body in one request (`uploadBody`, cluster version 1.0.3's
/// `accepts_body(visitors, max = "10MiB")`), and `send` attaches it as it does an upload sent
/// in pieces; it streams back whole. Only the conversation's customer may, up to 10 MiB, and
/// the pieces path still works beside it.
#[test]
fn a_visitor_sends_a_file_as_one_byte_body_and_send_attaches_it() {
    let mut t = desk();
    let id = chat(&mut t, ALICE, "Screenshot coming");
    let file: Vec<u8> = (0..700 * 1024).map(|i| (i % 253) as u8).collect();
    let args = json!({ "id": id, "name": "screen.png", "mime": "image/png" });

    // Another visitor, an agent, and a body past the method's 10 MiB are refused.
    assert_eq!(
        code(
            t.visitor(LINK, EVE)
                .call_with_body("uploadBody", args.clone(), &file)
        ),
        "NoSuchConversation"
    );
    assert_eq!(
        code(
            t.as_("bob")
                .call_with_body("uploadBody", args.clone(), &file)
        ),
        "Forbidden"
    );
    let big = vec![0u8; 10 * 1024 * 1024 + 1];
    assert_eq!(
        code(
            t.visitor(LINK, ALICE)
                .call_with_body("uploadBody", args.clone(), &big)
        ),
        "413 TOO_LARGE"
    );
    // A visitor's body reaches no other method.
    assert_eq!(
        code(t.visitor(LINK, ALICE).call_with_body(
            "uploadFile",
            json!({ "name": "a", "mime": "" }),
            &file
        )),
        "403 FORBIDDEN"
    );

    let started = t
        .visitor(LINK, ALICE)
        .call_with_body("uploadBody", args, &file)
        .unwrap();
    let up = started["upload"].as_str().unwrap().to_owned();
    assert_eq!(
        (started["partBytes"].clone(), started["parts"].clone()),
        (json!((700 * 1024).to_string()), json!("1"))
    );
    let seq = t
        .visitor(LINK, ALICE)
        .call(
            "send",
            json!({ "id": id, "body": "here", "attachments": [], "uploads": [up] }),
        )
        .unwrap();
    let m = t
        .as_("bob")
        .view("conversation", json!({ "id": id }))
        .unwrap()["messages"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()
        .clone();
    assert_eq!(
        (
            m["attachments"][0]["name"].clone(),
            m["attachments"][0]["mime"].clone(),
            m["attachments"][0]["size"].clone()
        ),
        (
            json!("screen.png"),
            json!("image/png"),
            json!((700 * 1024).to_string())
        )
    );
    t.as_("bob")
        .view("attachment", json!({ "id": id, "seq": seq, "n": "1" }))
        .unwrap();
    assert_eq!(t.last_stream_bytes().unwrap(), file);
    t.set_bytes_egress(true);
    t.visitor(LINK, ALICE)
        .view("myAttachment", json!({ "id": id, "seq": seq, "n": "1" }))
        .unwrap();
    assert_eq!(t.last_stream_bytes().unwrap(), file, "and to the customer");

    // A body upload counts toward the visitor's three open uploads, as one in pieces does.
    for _ in 0..3 {
        t.visitor(LINK, ALICE)
            .call_with_body(
                "uploadBody",
                json!({ "id": id, "name": "x", "mime": "" }),
                b"hello",
            )
            .unwrap();
    }
    assert_eq!(
        code(t.visitor(LINK, ALICE).call(
            "beginUpload",
            json!({ "id": id, "name": "x", "mime": "", "size": "10" })
        )),
        "Busy"
    );
}
