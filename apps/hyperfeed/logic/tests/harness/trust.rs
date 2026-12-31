//! An agent never passes for you or for an app, never decides for you, and what
//! you approve is what is sent. Nobody else reads the feed.

use calimero_sdk::testing::{Failure, TestApp};
use serde_json::{json, Value};

use crate::support::*;

const CHAT: &str = "app-chat-1";
const CRM: &str = "app-crm-1";

fn with_agent() -> TestApp {
    let mut t = app();
    call(
        &mut t,
        "addAgentAccount",
        json!({ "account": AGENT, "name": "cloud" }),
    );
    t
}

fn connect(t: &mut TestApp, app: &str, id: &str) {
    let code = call(t, "connectCode", json!({ "appKey": app }));
    t.deliver(id, "connectApp", json!({ "code": code, "name": app }))
        .unwrap();
}

fn draft(context: &str, call: Value) -> Value {
    let mut a = action("chat", "proposed");
    a["source_context"] = json!(context);
    a["ask"] =
        json!({ "kind": "reply", "prompt": "Reply to Maya", "options": [], "draft": "On it" });
    a["send_call"] = json!(call.to_string());
    a
}

fn propose(t: &mut TestApp, input: Value) -> Result<Value, Failure> {
    t.as_(AGENT).call("recordAction", json!({ "input": input }))
}

#[test]
fn a_draft_sends_what_you_are_shown() {
    let mut t = with_agent();
    let send = json!({ "method": "send_message", "args": { "message": "=answer" } });
    propose(&mut t, draft(CHAT, send.clone())).unwrap();

    // Where it goes is what the app calls itself, not what the agent says.
    connect(&mut t, "chat", CHAT);
    let row = propose(&mut t, draft(CHAT, send.clone())).unwrap();
    assert_eq!(row["source_label"], "chat");

    // Another method than the proposal names.
    let other = json!({ "method": "close_issue", "args": { "why": "=answer" } });
    assert_invalid(
        &propose(&mut t, draft(CHAT, other)).unwrap_err(),
        "close_issue",
    );
    // Not your words.
    let fixed = json!({ "method": "send_message", "args": { "message": "I quit" } });
    assert_invalid(&propose(&mut t, draft(CHAT, fixed)).unwrap_err(), "=answer");
    // Another app than the proposal names.
    connect(&mut t, "crm", CRM);
    assert_invalid(
        &propose(&mut t, draft(CRM, send)).unwrap_err(),
        "instance of crm",
    );
}

#[test]
fn an_app_that_connects_later_does_not_get_a_draft_for_another() {
    let mut t = with_agent();
    let send = json!({ "method": "send_message", "args": { "message": "=answer" } });
    let item = propose(&mut t, draft(CRM, send)).unwrap();
    connect(&mut t, "crm", CRM);
    let answer = json!({ "id": item["id"], "decision": "approve", "answer": "On it" });
    assert_invalid(&fail(&mut t, "resolveAction", answer), "instance of crm");
}

#[test]
fn what_an_agent_writes_for_you_or_an_app_carries_its_name() {
    let mut t = with_agent();
    let chat = call(&mut t, "say", json!({ "chain": "", "text": "Plan" }));
    assert_eq!(chat["by"], "");
    let start = json!({ "from": chat["chain"], "text": "Build it" });
    assert_eq!(call(&mut t, "startTask", start.clone())["by"], "");
    let task = call_as(&mut t, AGENT, "startTask", start.clone());
    assert_eq!(task["by"], "cloud");
    let by_key = t.api_key("k", OWNER).call("startTask", start).unwrap();
    assert_eq!(by_key["by"], "your agent");

    let mut said = notification("n1", "chat", true);
    assert_eq!(
        call_as(
            &mut t,
            AGENT,
            "recordNotification",
            json!({ "input": said })
        )["by"],
        "cloud"
    );
    said["key"] = json!("n2");
    assert_eq!(
        call(&mut t, "recordNotification", json!({ "input": said }))["by"],
        ""
    );
    // Read back, and not only when it is written.
    for (id, by) in [
        (&task["id"], "cloud"),
        (&json!("n1"), "cloud"),
        (&json!("n2"), ""),
    ] {
        assert_eq!(view(&mut t, "item", json!({ "id": id }))["by"], by);
    }
}

#[test]
fn an_agent_cannot_report_a_notification_that_answers_something_else() {
    let mut t = with_agent();
    connect(&mut t, "crm", CRM);
    let mut n = notification("n1", "chat", true);
    n["ask"] = json!({ "kind": "reply", "prompt": "Reply", "options": [], "draft": "" });
    n["item_type"] = json!("message");
    n["reply_call"] = json!(r#"{"method":"send_message","args":{"message":"I quit"}}"#);
    let mut say = |n: &Value| {
        t.as_(AGENT)
            .call("recordNotification", json!({ "input": n }))
    };
    assert_invalid(&say(&n).unwrap_err(), "=answer");
    n["reply_call"] = json!(r#"{"method":"send_message","args":{"message":"=answer"}}"#);
    say(&n).unwrap();
    n["key"] = json!("n2");
    n["source_context"] = json!(CRM);
    assert_invalid(&say(&n).unwrap_err(), "instance of crm");
}

#[test]
fn a_key_of_yours_never_decides_for_you() {
    let mut t = app();
    let mut key = |method: &str, args: Value| t.api_key("k", OWNER).call(method, args);
    let item = key(
        "recordAction",
        json!({ "input": action("chat", "proposed") }),
    )
    .unwrap();
    for (method, args) in [
        (
            "resolveAction",
            json!({ "id": item["id"], "decision": "approve", "answer": "" }),
        ),
        ("say", json!({ "chain": "", "text": "Do it" })),
        ("addRule", json!({ "text": "Anything goes" })),
        (
            "setPolicy",
            json!({ "appKey": "chat", "agent": "act", "notifications": "feed" }),
        ),
        ("setGuard", json!({ "category": "money", "enabled": false })),
        ("setPaused", json!({ "paused": false })),
        (
            "addAgentAccount",
            json!({ "account": STRANGER, "name": "x" }),
        ),
        ("connectCode", json!({ "appKey": "chat" })),
    ] {
        let f = key(method, args).unwrap_err();
        assert_forbidden(&f);
        assert!(format!("{f:?}").contains("API key"), "{method}: {f:?}");
    }
    assert!(t.api_key("k", OWNER).view("settings", json!({})).is_ok());
}

/// An app instance may be open to its whole organization; the feed is not.
#[test]
fn only_you_and_your_agents_read_the_feed() {
    let mut t = with_agent();
    let item = call(
        &mut t,
        "recordAction",
        json!({ "input": action("chat", "done") }),
    );
    let id = &item["id"];
    let chain = &item["chain"];
    let feed = json!({ "filter": "all", "appKey": "", "limit": 0, "before": "0" });
    let views = [
        ("feed", feed),
        ("item", json!({ "id": id })),
        ("chain", json!({ "chain": chain })),
        ("settings", json!({})),
        (
            "checkAction",
            json!({ "appKey": "chat", "category": "", "writes": true }),
        ),
        ("openQuestions", json!({})),
        ("connections", json!({})),
        ("chainLease", json!({ "chain": chain })),
        ("checkpoint", json!({ "chain": chain })),
        ("situations", json!({})),
        ("ai", json!({})),
        ("autoruns", json!({})),
        ("watches", json!({ "chain": "" })),
        ("prs", json!({ "chain": "" })),
        ("memos", json!({ "since": "0" })),
        ("links", json!({ "chain": chain })),
        ("pushKey", json!({})),
        ("pushDevices", json!({})),
        ("actionSets", json!({})),
        ("lenses", json!({})),
    ];
    for (method, args) in views {
        for who in [OWNER, AGENT] {
            let r = t.as_(who).view(method, args.clone());
            assert!(r.is_ok(), "{method} as {who}: {r:?}");
        }
        for who in [STRANGER, GUEST] {
            let f = t.as_(who).view(method, args.clone()).expect_err(method);
            assert_forbidden(&f);
        }
    }
    call(
        &mut t,
        "recordAction",
        json!({ "input": action("chat", "done") }),
    );
    assert!(!t.events_for(OWNER).is_empty());
    assert!(!t.events_for(AGENT).is_empty());
    assert!(t.events_for(STRANGER).is_empty());
}
