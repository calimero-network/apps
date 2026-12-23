//! The support desk on the real engine: customers as public-link visitors, agents as members.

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

fn start_chat(t: &mut TestApp, who: &str, body: &str) -> String {
    t.visitor(LINK, who)
        .call("start", json!({ "kind": "chat", "subject": "", "body": body, "name": "Alice", "email": "", "attachments": [] }))
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

fn thread(t: &mut TestApp, who: &str, id: &str) -> Value {
    t.visitor(LINK, who)
        .view("myConversation", json!({ "id": id, "after": "0" }))
        .unwrap()
}

#[test]
fn a_visitors_chat_reaches_the_agents_and_their_reply_comes_back_without_notes() {
    let mut t = desk();
    let id = start_chat(&mut t, ALICE, "My order hasn't arrived");
    // The agents see it, open, with the customer's message first.
    let inbox = t
        .as_("bob")
        .view("inbox", json!({ "filter": "open", "cursor": null }))
        .unwrap();
    assert_eq!(inbox["conversations"][0]["id"], json!(id));
    assert_eq!(inbox["conversations"][0]["requesterName"], json!("Alice"));
    assert_eq!(inbox["counts"]["open"], json!(1));
    assert_eq!(t.events_for("bob").first().unwrap().0, "Started");

    t.as_("bob").call("reply", json!({ "id": id, "body": "Looking into it now", "note": false, "status": null, "attachments": [] })).unwrap();
    t.as_("bob").call("reply", json!({ "id": id, "body": "Carrier says lost; refund?", "note": true, "status": null, "attachments": [] })).unwrap();

    let th = thread(&mut t, ALICE, &id);
    let kinds: Vec<&str> = th["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["kind"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        ["system", "customer", "agent"],
        "the greeting, the question, the reply; never the note"
    );
    assert_eq!(
        th["status"],
        json!("pending"),
        "a reply waits for the customer"
    );
    assert_eq!(th["agent"], json!("bob"));
    let full = t
        .as_("bob")
        .view("conversation", json!({ "id": id }))
        .unwrap();
    assert_eq!(
        full["messages"].as_array().unwrap().len(),
        4,
        "agents see the note"
    );
    assert!(full["conversation"]["firstResponseAt"].as_str().unwrap() != "0");

    // The customer answers: open again, and the unread count follows what they saw.
    let mine = t
        .visitor(LINK, ALICE)
        .view("myConversations", json!({}))
        .unwrap();
    assert_eq!(mine[0]["unread"], json!("1"));
    t.visitor(LINK, ALICE)
        .call(
            "send",
            json!({ "id": id, "body": "Yes please", "attachments": [] }),
        )
        .unwrap();
    assert_eq!(
        t.as_("cy")
            .view("conversation", json!({ "id": id }))
            .unwrap()["conversation"]["status"],
        json!("open")
    );
    assert_eq!(
        t.visitor(LINK, ALICE)
            .view("myConversations", json!({}))
            .unwrap()[0]["unread"],
        json!("0")
    );
}

#[test]
fn a_visitor_sees_only_their_own_conversations_and_no_agent_methods() {
    let mut t = desk();
    let id = start_chat(&mut t, ALICE, "Private matter");
    assert_eq!(
        code(
            t.visitor(LINK, EVE)
                .view("myConversation", json!({ "id": id, "after": "0" }))
        ),
        "NoSuchConversation"
    );
    assert_eq!(
        code(
            t.visitor(LINK, EVE)
                .call("send", json!({ "id": id, "body": "hi", "attachments": [] }))
        ),
        "NoSuchConversation"
    );
    assert_eq!(
        t.visitor(LINK, EVE)
            .view("myConversations", json!({}))
            .unwrap(),
        json!([])
    );
    // The node keeps visitors to public methods.
    assert!(code(
        t.visitor(LINK, EVE)
            .view("inbox", json!({ "filter": "all", "cursor": null }))
    )
    .starts_with("403"));
    assert!(code(t.visitor(LINK, EVE).call(
        "reply",
        json!({ "id": id, "body": "x", "note": false, "status": null, "attachments": [] })
    ))
    .starts_with("403"));
    // A guest of the org is no agent.
    assert_eq!(
        code(
            t.as_("gus")
                .view("inbox", json!({ "filter": "all", "cursor": null }))
        ),
        "AgentsOnly"
    );
    // And an agent is not a visitor.
    assert_eq!(code(t.as_("bob").call("start", json!({ "kind": "chat", "subject": "", "body": "x", "name": "", "email": "", "attachments": [] }))), "Forbidden");
}

#[test]
fn a_ticket_needs_a_subject_and_an_email_and_is_rated_once_solved() {
    let mut t = desk();
    let v = |t: &mut TestApp, args: Value| t.visitor(LINK, ALICE).call("start", args);
    assert_eq!(
        code(v(
            &mut t,
            json!({ "kind": "ticket", "subject": "", "body": "b", "name": "A", "email": "a@x.io", "attachments": [] })
        )),
        "Invalid"
    );
    assert_eq!(
        code(v(
            &mut t,
            json!({ "kind": "ticket", "subject": "Billing", "body": "b", "name": "A", "email": "nope", "attachments": [] })
        )),
        "Invalid"
    );
    let id = v(&mut t, json!({ "kind": "ticket", "subject": "Billing", "body": "Charged twice", "name": "A", "email": "a@x.io", "attachments": [] })).unwrap();
    let id = id.as_str().unwrap();
    assert_eq!(
        code(
            t.visitor(LINK, ALICE)
                .call("rate", json!({ "id": id, "rating": "good", "comment": "" }))
        ),
        "NotSolved"
    );
    t.as_("bob").call("reply", json!({ "id": id, "body": "Refunded the duplicate.", "note": false, "status": "solved", "attachments": [] })).unwrap();
    t.visitor(LINK, ALICE)
        .call(
            "rate",
            json!({ "id": id, "rating": "good", "comment": "Quick!" }),
        )
        .unwrap();
    let c = t
        .as_("bob")
        .view("conversation", json!({ "id": id }))
        .unwrap()["conversation"]
        .clone();
    assert_eq!(
        (
            c["status"].clone(),
            c["rating"].clone(),
            c["ratingComment"].clone()
        ),
        (json!("solved"), json!("2"), json!("Quick!"))
    );
    assert_eq!(c["requesterEmail"], json!("a@x.io"));
}

#[test]
fn identity_verification_trusts_only_the_websites_signature_and_never_shows_the_secret() {
    let mut t = desk();
    let ident = |t: &mut TestApp, hash: &str| {
        t.visitor(LINK, ALICE).call("identify", json!({ "userId": "user-42", "name": "Alice Doe", "email": "alice@x.io", "hash": hash }))
    };
    assert_eq!(
        code(ident(&mut t, "00")),
        "BadIdentity",
        "no secret set: nothing verifies"
    );
    assert_eq!(
        code(t.as_("bob").call(
            "setIdentitySecret",
            json!({ "secret": "0123456789abcdef-secret" })
        )),
        "Forbidden"
    );
    t.as_("ada")
        .call(
            "setIdentitySecret",
            json!({ "secret": "0123456789abcdef-secret" }),
        )
        .unwrap();
    let good = mero_support::sign_identity("0123456789abcdef-secret", "user-42");
    assert_eq!(
        code(ident(
            &mut t,
            &mero_support::sign_identity("other-secret-0000000", "user-42")
        )),
        "BadIdentity"
    );
    let me = ident(&mut t, &good).unwrap();
    assert_eq!(
        (
            me["verified"].clone(),
            me["userId"].clone(),
            me["email"].clone()
        ),
        (json!(true), json!("user-42"), json!("alice@x.io"))
    );
    // A verified customer's email is the website's, not whatever the visitor types later.
    t.visitor(LINK, ALICE)
        .call(
            "setContact",
            json!({ "name": "", "email": "mallory@evil.io" }),
        )
        .unwrap();
    let id = start_chat(&mut t, ALICE, "hello");
    let c = t
        .as_("bob")
        .view("conversation", json!({ "id": id }))
        .unwrap()["conversation"]
        .clone();
    assert_eq!(
        (c["verified"].clone(), c["requesterEmail"].clone()),
        (json!(true), json!("alice@x.io"))
    );
    let s = t.as_("bob").view("settings", json!({})).unwrap();
    assert_eq!(s["identityVerification"], json!(true));
    assert!(
        !s.to_string().contains("0123456789abcdef"),
        "the secret is never read back"
    );
}

#[test]
fn chats_go_round_robin_to_available_agents() {
    let mut t = desk();
    let first = start_chat(&mut t, ALICE, "nobody online");
    t.as_("bob")
        .call("setAvailable", json!({ "available": true }))
        .unwrap();
    t.as_("cy")
        .call("setAvailable", json!({ "available": true }))
        .unwrap();
    assert_eq!(
        t.visitor(LINK, EVE).view("widgetInfo", json!({})).unwrap()["online"],
        json!(true)
    );
    let a = start_chat(&mut t, EVE, "one");
    let b = start_chat(&mut t, EVE, "two");
    let who = |t: &mut TestApp, id: &str| {
        t.as_("bob")
            .view("conversation", json!({ "id": id }))
            .unwrap()["conversation"]["assignee"]
            .clone()
    };
    assert_eq!(who(&mut t, &first), Value::Null);
    let (x, y) = (who(&mut t, &a), who(&mut t, &b));
    assert_ne!(x, y);
    assert!([x, y]
        .iter()
        .all(|v| *v == json!("bob") || *v == json!("cy")));
    let mine = t
        .as_("bob")
        .view("inbox", json!({ "filter": "mine", "cursor": null }))
        .unwrap();
    assert_eq!(mine["conversations"].as_array().unwrap().len(), 1);
    let unassigned = t
        .as_("bob")
        .view("inbox", json!({ "filter": "unassigned", "cursor": null }))
        .unwrap();
    assert_eq!(unassigned["conversations"][0]["id"], json!(first));
}

#[test]
fn search_tags_and_stats() {
    let mut t = desk();
    let a = start_chat(&mut t, ALICE, "The invoice PDF is blank");
    let b = start_chat(&mut t, EVE, "Password reset email never arrives");
    t.advance(30 * 60_000);
    t.as_("bob").call("reply", json!({ "id": a, "body": "Regenerating the invoice", "note": false, "status": "solved", "attachments": [] })).unwrap();
    t.visitor(LINK, ALICE)
        .call("rate", json!({ "id": a, "rating": "good", "comment": "" }))
        .unwrap();
    t.as_("bob")
        .call(
            "setTags",
            json!({ "id": b, "tags": ["Login", "email", "login"] }),
        )
        .unwrap();
    t.as_("bob")
        .call(
            "update",
            json!({ "id": b, "status": null, "priority": "urgent", "assignee": "cy" }),
        )
        .unwrap();

    let hits = t
        .as_("bob")
        .view("search", json!({ "text": "invoice" }))
        .unwrap();
    assert_eq!(hits[0]["conversation"]["id"], json!(a));
    let hits = t
        .as_("bob")
        .view("search", json!({ "text": "password" }))
        .unwrap();
    assert_eq!(hits[0]["conversation"]["id"], json!(b));
    let tagged = t
        .as_("bob")
        .view("tagged", json!({ "tag": "login" }))
        .unwrap();
    assert_eq!(tagged[0]["tags"], json!(["email", "login"]));

    let s = t.as_("cy").view("stats", json!({ "days": 7 })).unwrap();
    assert_eq!(
        (s["counts"]["open"].clone(), s["counts"]["solved"].clone()),
        (json!(1), json!(1))
    );
    assert_eq!(s["medianFirstResponseMinutes"], json!(30));
    assert_eq!(
        (s["rated"].clone(), s["ratedGood"].clone()),
        (json!(1), json!(1))
    );
    // The urgent one (15-minute target) was not answered within its first 30 minutes.
    assert_eq!(s["slaBreaches"], json!(1));
    assert_eq!(s["byAgent"]["cy"], json!(1));
    let sum: u64 = s["createdPerDay"]
        .as_object()
        .unwrap()
        .values()
        .map(|v| v.as_u64().unwrap())
        .sum();
    assert_eq!(sum, 2);
}

#[test]
fn new_conversations_are_capped_per_minute_for_the_whole_desk_whatever_the_keys() {
    let mut t = desk();
    for i in 0..30 {
        start_chat(&mut t, &format!("{i:064x}"), "flood");
    }
    let r = t.visitor(LINK, ALICE).call("start", json!({ "kind": "chat", "subject": "", "body": "x", "name": "", "email": "", "attachments": [] }));
    assert_eq!(code(r), "Busy", "a fresh key does not get around it");
    t.advance(60_000);
    start_chat(&mut t, ALICE, "a minute later");
}

#[test]
fn a_visitor_cannot_flood_the_desk_with_open_conversations() {
    let mut t = desk();
    for i in 0..20 {
        if i % 10 == 9 {
            t.advance(60_000); // stay under the desk's per-minute cap
        }
        start_chat(&mut t, EVE, &format!("spam {i}"));
    }
    assert_eq!(code(t.visitor(LINK, EVE).call("start", json!({ "kind": "chat", "subject": "", "body": "21", "name": "", "email": "", "attachments": [] }))), "TooManyOpen");
    // Others are unaffected.
    start_chat(&mut t, ALICE, "a real question");
}

#[test]
fn admins_configure_the_widget_and_agents_share_saved_replies() {
    let mut t = desk();
    let cfg = json!({ "title": "Acme help", "greeting": "Hey there", "color": "#ff6600", "offlineMessage": "Back at 9", "requireEmail": true });
    assert_eq!(
        code(t.as_("bob").call("setWidget", json!({ "config": cfg }))),
        "Forbidden"
    );
    t.as_("ada")
        .call("setWidget", json!({ "config": cfg }))
        .unwrap();
    let w = t
        .visitor(LINK, ALICE)
        .view("widgetInfo", json!({}))
        .unwrap();
    assert_eq!(
        (w["config"]["title"].clone(), w["online"].clone()),
        (json!("Acme help"), json!(false))
    );
    assert_eq!(code(t.visitor(LINK, ALICE).call("start", json!({ "kind": "chat", "subject": "", "body": "x", "name": "", "email": "", "attachments": [] }))), "Invalid");
    t.as_("cy")
        .call(
            "setMacro",
            json!({ "name": "Refund", "text": "Your refund is on its way." }),
        )
        .unwrap();
    let s = t.as_("bob").view("settings", json!({})).unwrap();
    assert_eq!(s["macros"]["Refund"], json!("Your refund is on its way."));
    assert_eq!(s["admin"], json!(false));
}
