//! Calimero apps connected to the feed.

use calimero_sdk::testing::{Failure, TestApp};
use serde_json::{json, Value};

use crate::support::*;

const CHAT: &str = "chat-general";

fn note(key: &str) -> Value {
    json!({ "input": {
        "key": key, "event": "MessageSent", "item_type": "message",
        "title": "Mentioned you", "body": "Can you look?", "from": "Ana", "source_label": "#general",
        "needs_you": true,
        "ask": { "kind": "reply", "prompt": "Reply in #general", "options": [], "draft": "" },
        "fields": "{\"from\":\"Ana\",\"text\":\"Can you look?\",\"where\":\"#general\"}",
        "reply_call": "{\"method\":\"send_message\",\"args\":{\"message\":\"=answer\"}}",
    } })
}

fn code(t: &mut TestApp, app: &str) -> String {
    call(t, "connectCode", json!({ "appKey": app }))
        .as_str()
        .unwrap()
        .to_owned()
}

fn connected() -> (TestApp, String) {
    let mut t = app();
    let code = code(&mut t, "chat");
    t.deliver(
        CHAT,
        "connectApp",
        json!({ "code": code, "name": "#general" }),
    )
    .unwrap();
    (t, code)
}

fn rows(t: &mut TestApp) -> Vec<Value> {
    let page = view(
        t,
        "feed",
        json!({ "filter": "all", "appKey": "", "limit": 0, "before": "0" }),
    );
    page["items"].as_array().unwrap().clone()
}

#[test]
fn a_connected_app_puts_what_needs_you_in_the_feed_once() {
    let (mut t, _) = connected();
    t.deliver(CHAT, "postFromApp", note("m1")).unwrap();
    t.deliver(CHAT, "postFromApp", note("m1")).unwrap();
    let rows = rows(&mut t);
    assert_eq!(rows.len(), 1, "{rows:?}");
    // Which app it is comes from the platform and your code, never from the app's own words.
    assert_eq!(rows[0]["app"], "chat");
    assert_eq!(rows[0]["source_context"], CHAT);
    assert_eq!(rows[0]["needs_you"], true);
}

#[test]
fn an_app_you_did_not_connect_reaches_nothing() {
    let (mut t, code) = connected();
    // It is told to stop, and nothing it sent is kept.
    t.deliver("other-app", "postFromApp", note("m1")).unwrap();
    let guess = json!({ "code": "guess", "name": "#general" });
    t.deliver("other-app", "connectApp", guess).unwrap();
    let told: Vec<_> = t
        .take_xcalls()
        .into_iter()
        .map(|x| (x.app, x.method))
        .collect();
    let stop = ("other-app".to_owned(), "feedClosed".to_owned());
    assert_eq!(told, [stop.clone(), stop]);
    let all = view(&mut t, "connections", json!({}));
    assert_eq!(all.as_array().unwrap().len(), 1);
    // A person is not an app, not even you; and only you may read a code or disconnect.
    assert!(t.as_(OWNER).call("postFromApp", note("m1")).is_err());
    for (method, args) in [
        ("connectCode", json!({ "appKey": "chat" })),
        ("autoConnectCode", json!({ "appKey": "chat" })),
        ("disconnectApp", json!({ "appKey": "chat" })),
        (
            "callApp",
            json!({ "app": CHAT, "method": "sendMessage", "args": "{}" }),
        ),
    ] {
        assert_eq!(
            err(&fail_as(&mut t, STRANGER, method, args)).0,
            "Forbidden",
            "{method}"
        );
    }
    assert!(rows(&mut t).is_empty());
    assert_eq!(
        self::code(&mut t, "chat"),
        code,
        "the code stays until you disconnect"
    );
}

#[test]
fn disconnecting_stops_every_instance_and_its_code() {
    let (mut t, code) = connected();
    t.deliver(
        "chat-launch",
        "connectApp",
        json!({ "code": code, "name": "#launch" }),
    )
    .unwrap();
    let _ = t.take_xcalls();
    assert_eq!(
        call(&mut t, "disconnectApp", json!({ "appKey": "chat" })),
        0
    );
    let told: Vec<_> = t
        .take_xcalls()
        .into_iter()
        .map(|x| (x.app, x.method))
        .collect();
    assert_eq!(
        told,
        [
            (CHAT.into(), "feedClosed".into()),
            ("chat-launch".into(), "feedClosed".into())
        ]
    );
    t.deliver(CHAT, "postFromApp", note("m2")).unwrap();
    t.deliver(
        CHAT,
        "connectApp",
        json!({ "code": code, "name": "#general" }),
    )
    .unwrap();
    assert_eq!(view(&mut t, "connections", json!({})), json!([]));
    assert!(rows(&mut t).is_empty());
    assert_ne!(self::code(&mut t, "chat"), code);
}

#[test]
fn an_answer_is_given_in_the_app_and_its_refusal_comes_back() {
    let (mut t, _) = connected();
    t.mock_app(CHAT, |x| {
        if x.method == "sendMessage" {
            Ok(json!({ "id": "m9", "said": x.args["message"] }))
        } else {
            Err(json!({ "error": "DELEGATION_REQUIRED", "message": "not granted" }))
        }
    });
    let args = |method: &str, app: &str| json!({ "app": app, "method": method, "args": "{\"message\":\"On it\"}" });
    let said = call(&mut t, "callApp", args("sendMessage", CHAT));
    let said: Value = serde_json::from_str(said.as_str().unwrap()).unwrap();
    assert_eq!(said["said"], "On it");
    match fail(&mut t, "callApp", args("deleteMessage", CHAT)) {
        Failure::App { code, fields } => {
            assert_eq!(code, "XcallFailed");
            assert_eq!(fields["error"], "DELEGATION_REQUIRED");
        }
        other => panic!("{other:?}"),
    }
    assert_invalid(
        &fail(&mut t, "callApp", args("sendMessage", "other-app")),
        "not connected",
    );
}

/// A key of yours is your agent: the feed holds it to your rules, whatever the key could do.
#[test]
fn an_agent_with_your_key_is_held_to_your_rules() {
    let (mut t, _) = connected();
    t.mock_app(CHAT, |_| Ok(json!(null)));
    let write = json!({ "app": CHAT, "method": "sendMessage", "args": "{}" });
    let read = json!({ "app": CHAT, "method": "getMessages", "args": "{}" });
    let set = |t: &mut TestApp, mode: &str| {
        call(
            t,
            "setPolicy",
            json!({ "appKey": "chat", "agent": mode, "notifications": "feed" }),
        );
    };
    set(&mut t, "ask");
    assert!(t
        .api_key("agent-key", OWNER)
        .call("callApp", write.clone())
        .is_err());
    assert!(t
        .api_key("agent-key", OWNER)
        .view("readApp", read.clone())
        .is_ok());
    set(&mut t, "act");
    // Until you approve what the method does, nothing says which guard covers it.
    let f = t
        .api_key("agent-key", OWNER)
        .call("callApp", write.clone())
        .unwrap_err();
    assert_forbidden(&f);
    call(
        &mut t,
        "proposeActions",
        json!({ "appKey": "chat", "applicationId": "app-1", "summary": "Chat", "actions": [
            { "id": "send", "label": "Send", "description": "", "category": "", "writes": true, "methods": ["sendMessage"] },
            { "id": "read", "label": "Read", "description": "", "category": "", "writes": false, "methods": ["getMessages"] },
        ] }),
    );
    let at = seen(&mut t, "actionSets", "app-1");
    call(
        &mut t,
        "decideActions",
        json!({ "appKey": "chat", "applicationId": "app-1", "decision": "approve", "seenAt": at }),
    );
    assert!(t
        .api_key("agent-key", OWNER)
        .call("callApp", write.clone())
        .is_ok());
    set(&mut t, "off");
    assert!(t.api_key("agent-key", OWNER).view("readApp", read).is_err());
    assert!(
        t.as_(OWNER).call("callApp", write).is_ok(),
        "you are never held to your agent's rules"
    );
}

/// An app connects by itself, but never one you turned off: in Hyperfeed or in the app, and
/// whatever another of your devices still remembers. Connecting it yourself undoes that.
#[test]
fn an_app_you_turned_off_does_not_connect_by_itself() {
    let auto = |t: &mut TestApp| call(t, "autoConnectCode", json!({ "appKey": "chat" }));
    let off = |t: &mut TestApp| view(t, "appsTurnedOff", json!({}));
    for in_the_app in [false, true] {
        let (mut t, first) = connected();
        assert_eq!(auto(&mut t), json!(first), "the code it has");
        // One channel that leaves, as when you lose access to it, turns nothing off.
        let launch = json!({ "code": first, "name": "#launch" });
        t.deliver("chat-launch", "connectApp", launch).unwrap();
        t.deliver("chat-launch", "leaveFeed", json!({})).unwrap();
        assert_eq!(off(&mut t), json!([]));
        assert_eq!(auto(&mut t), json!(first));

        if in_the_app {
            t.deliver(CHAT, "leaveFeed", json!({ "off": true }))
                .unwrap();
        } else {
            let _ = call(&mut t, "disconnectApp", json!({ "appKey": "chat" }));
        }
        assert_eq!(off(&mut t), json!(["chat"]));
        assert_eq!(auto(&mut t), Value::Null);
        let again = json!({ "code": first, "name": "#general" });
        t.deliver(CHAT, "connectApp", again).unwrap();
        assert_eq!(view(&mut t, "connections", json!({})), json!([]));

        let new = code(&mut t, "chat");
        assert_ne!(new, first);
        assert_eq!(off(&mut t), json!([]));
        assert_eq!(auto(&mut t), json!(new));
    }
}

/// Before the feed kept which apps are off, disconnecting one only withdrew its code: a kind of
/// app that sent here and has no code left stays disconnected too.
#[test]
fn an_app_disconnected_before_the_feed_kept_which_are_off_stays_so() {
    let mut t = app();
    // The row such an app left behind, under the key its messages had.
    let mut left = note("m1");
    left["input"]["key"] = json!(format!("{CHAT}:m1"));
    left["input"]["app"] = json!("chat");
    left["input"]["source_context"] = json!(CHAT);
    left["input"]["chain"] = json!("");
    let _ = call(&mut t, "recordNotification", left);
    let auto = |t: &mut TestApp, app: &str| call(t, "autoConnectCode", json!({ "appKey": app }));
    assert_eq!(auto(&mut t, "chat"), Value::Null);
    assert_eq!(view(&mut t, "appsTurnedOff", json!({})), json!(["chat"]));
    assert!(
        auto(&mut t, "docs").is_string(),
        "one that never sent connects"
    );
    let new = code(&mut t, "chat");
    assert_eq!(auto(&mut t, "chat"), json!(new));
}

#[test]
fn turning_an_app_off_in_one_instance_stops_them_all() {
    let (mut t, code) = connected();
    // One more than the feed tells at once.
    for i in 0..101 {
        t.deliver(
            &format!("chat-{i}"),
            "connectApp",
            json!({ "code": code, "name": "" }),
        )
        .unwrap();
    }
    let _ = t.take_xcalls();
    t.deliver(CHAT, "leaveFeed", json!({ "off": true }))
        .unwrap();
    assert_eq!(t.take_xcalls().len(), 100);
    let left = view(&mut t, "connections", json!({}));
    let last = left[0]["app_id"].as_str().unwrap().to_owned();
    // The one not told yet is stopped when it posts.
    t.deliver(&last, "postFromApp", note("m1")).unwrap();
    assert!(rows(&mut t).is_empty());
    assert_eq!(t.take_xcalls().len(), 1);
    assert_eq!(view(&mut t, "connections", json!({})), json!([]));
}

#[test]
fn a_chain_named_by_the_longest_key_can_still_be_archived() {
    let mut t = app();
    let n = notification(&"k".repeat(200), "chat", true);
    call(&mut t, "recordNotification", json!({ "input": n }));
    t.advance(60_000);
    let again = call(&mut t, "recordNotification", json!({ "input": n }));
    let chain = again["chain"].as_str().unwrap();
    assert!(chain.len() > 200, "{chain}");
    call(
        &mut t,
        "archive",
        json!({ "chains": [chain], "until": "0" }),
    );
}
