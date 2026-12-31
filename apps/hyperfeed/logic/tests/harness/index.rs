//! A feed that has been used for a long time: it still opens, it stays within
//! its size, and what waits for you is never what goes.

use serde_json::json;

use crate::support::*;

const MAX_ROWS: usize = 5_000;
/// What one call or view may use on a node (`calimero_app_host::DEFAULT_FUEL`).
const FUEL: u64 = 200_000_000;

fn page(t: &mut calimero_sdk::testing::TestApp, filter: &str) -> serde_json::Value {
    view(
        t,
        "feed",
        json!({ "filter": filter, "appKey": "", "limit": 50, "before": "0" }),
    )
}

/// Before the index `feed` ran out of fuel at about 1,400 rows, for good: no
/// page size, filter or call brought it back.
#[test]
fn a_feed_at_its_limit_opens_and_makes_room_for_what_is_new() {
    let mut t = app();
    let waiting = call(
        &mut t,
        "recordAction",
        json!({ "input": action("chat", "proposed") }),
    );
    let talk = call(&mut t, "say", json!({ "chain": "", "text": "Hello" }));
    let body = "x".repeat(300);
    let mut most = 0;
    for n in 0..MAX_ROWS + 50 {
        t.advance(1);
        let mut note = notification(&format!("n-{n:05}"), "chat", false);
        note["body"] = json!(body);
        call(&mut t, "recordNotification", json!({ "input": note }));
        most = most.max(t.last_usage().fuel);
    }
    let all = page(&mut t, "all");
    let fuel = t.last_usage().fuel;
    println!("feed: {fuel} fuel; dearest write: {most}");
    assert!(fuel < FUEL / 2, "opening a full feed took {fuel}");
    assert!(most < FUEL * 3 / 4, "a write to a full feed took {most}");

    assert_eq!(all["items"].as_array().unwrap().len(), 50);
    assert_eq!(all["items"][0]["id"], format!("n-{:05}", MAX_ROWS + 49));
    let kept = all["counts"]["all"].as_u64().unwrap() as usize;
    assert!(kept <= MAX_ROWS && kept > MAX_ROWS - 300, "{kept} kept");
    assert_eq!(
        view(&mut t, "item", json!({ "id": "n-00000" })),
        json!(null)
    );

    // Older than everything, and still there: it waits for you, or for your agent.
    assert_eq!(page(&mut t, "needs_you")["items"][0]["id"], waiting["id"]);
    assert_eq!(
        view(&mut t, "item", json!({ "id": talk["id"] }))["id"],
        talk["id"]
    );

    let seen = call(&mut t, "markAllSeen", json!({}));
    assert_eq!(seen, 200);
    assert!(
        t.last_usage().fuel < FUEL * 3 / 4,
        "{}",
        t.last_usage().fuel
    );
    call(
        &mut t,
        "archive",
        json!({ "chains": all["items"].as_array().unwrap().iter().map(|i| i["chain"].clone()).collect::<Vec<_>>(), "until": "0" }),
    );
    assert_eq!(page(&mut t, "archived")["counts"]["archived"], 50);
}

/// A chain of its own size: a conversation that never ends.
#[test]
fn a_long_chain_answers_its_newest_rows() {
    let mut t = app();
    for n in 0..450 {
        t.advance(1);
        let mut note = notification(&format!("n-{n:03}"), "chat", false);
        note["chain"] = json!("launch");
        call(&mut t, "recordNotification", json!({ "input": note }));
    }
    let rows = view(&mut t, "chain", json!({ "chain": "launch" }));
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 400);
    assert_eq!(rows[399]["id"], "n-449");
    assert_eq!(rows[0]["chain_len"], 450);
    assert!(
        t.last_usage().fuel < FUEL * 3 / 4,
        "{}",
        t.last_usage().fuel
    );
}

/// One conversation may be the whole feed: it goes on, and its oldest rows go.
#[test]
fn a_feed_of_one_chain_still_takes_new_rows() {
    let mut t = app();
    let mut most = 0;
    for n in 0..MAX_ROWS + 5 {
        t.advance(1);
        let mut note = notification(&format!("n-{n:05}"), "chat", n == 0);
        note["chain"] = json!("launch");
        call(&mut t, "recordNotification", json!({ "input": note }));
        most = most.max(t.last_usage().fuel);
    }
    println!("feed: one chain, dearest write: {most}");
    assert!(most < FUEL * 3 / 4, "a write took {most}");
    assert_eq!(
        view(&mut t, "item", json!({ "id": "n-00001" })),
        json!(null)
    );
    assert_eq!(
        view(&mut t, "item", json!({ "id": "n-00000" }))["needs_you"],
        true
    );
    let rows = view(&mut t, "chain", json!({ "chain": "launch" }));
    assert_eq!(
        rows.as_array().unwrap().last().unwrap()["id"],
        format!("n-{:05}", MAX_ROWS + 4)
    );
}
