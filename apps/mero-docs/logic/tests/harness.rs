//! Hyperfeed Docs on core's real wasmtime engine (`TestApp`): v1's `TestHost` tests
//! for the docs and registry services method for method, v1's merge and
//! forged-write tests as what they become under one log and method checks, and
//! the access and wire checks v1 could not express.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};

/// The owner (the folder's moderator, the registry's owner), members `bob`
/// and `cy`, and a guest, `gus`.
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

fn s(v: &Value) -> String {
    v.as_str().expect("a string").to_owned()
}

fn doc(t: &mut TestApp, who: &str, title: &str) -> String {
    s(&call(t, who, "createDoc", json!({ "title": title })))
}

fn title(t: &mut TestApp, doc: &str) -> String {
    s(&view(t, "owner", "getTitle", json!({ "doc": doc })))
}

fn digest(t: &mut TestApp, doc: &str) -> String {
    s(&view(t, "owner", "getStateDigest", json!({ "doc": doc })))
}

fn block(t: &mut TestApp, doc: &str, after: Option<&str>, kind: &str) -> String {
    s(&call(
        t,
        "owner",
        "insertBlock",
        json!({ "doc": doc, "after": after, "kind": kind, "depth": 0 }),
    ))
}

fn type_text(t: &mut TestApp, doc: &str, block: &str, at: u32, text: &str) -> String {
    let ops = if at == 0 {
        json!([{ "insert": text }])
    } else {
        json!([{ "retain": at }, { "insert": text }])
    };
    s(&call(
        t,
        "owner",
        "applyDelta",
        json!({ "doc": doc, "block": block, "ops": ops }),
    ))
}

fn text(t: &mut TestApp, doc: &str, block: &str) -> String {
    s(&view(
        t,
        "owner",
        "getText",
        json!({ "doc": doc, "block": block }),
    ))
}

fn spans(t: &mut TestApp, doc: &str, block: &str) -> Value {
    view(
        t,
        "owner",
        "getBlockDelta",
        json!({ "doc": doc, "block": block }),
    )
}

/// Each character's id as `replica:counter`, as the web app keys them.
fn char_ids(runs: &Value) -> Vec<String> {
    runs.as_array()
        .expect("runs")
        .iter()
        .flat_map(|r| {
            let (rep, c, n) = (
                r["replica"].as_str().unwrap().to_owned(),
                r["counter"].as_u64().unwrap(),
                r["len"].as_u64().unwrap(),
            );
            (0..n).map(move |i| format!("{rep}:{}", c + i))
        })
        .collect()
}

fn names(t: &TestApp, who: &str) -> Vec<String> {
    t.events_for(who).into_iter().map(|(n, _)| n).collect()
}

// ── title ────────────────────────────────────────────────────────────────────

#[test]
fn create_doc_seeds_the_title() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Plan");
    assert_eq!(title(&mut t, &d), "Plan");
    let got = view(&mut t, "bob", "getDoc", json!({ "id": d }));
    assert_eq!(got["title"], json!("Plan"));
    assert_eq!(got["createdBy"], json!("owner"));
    assert_eq!(got["updatedBy"], json!("owner"));
    assert_eq!(got["createdAt"], json!(common::T0.to_string()));
    assert_eq!(got["archived"], json!(false));
    assert_eq!(got["tags"], json!([]));
    assert_eq!(
        t.events_for("bob"),
        [("DocCreated".to_owned(), json!({ "id": d }))]
    );
}

#[test]
fn a_title_delta_indexes_unicode_scalar_values() {
    let mut t = app();
    let d = doc(&mut t, "owner", "h\u{e9}llo");
    call(
        &mut t,
        "owner",
        "titleApplyDelta",
        json!({ "doc": d, "ops": [{ "retain": 2 }, { "insert": "-" }] }),
    );
    assert_eq!(title(&mut t, &d), "h\u{e9}-llo");
}

#[test]
fn a_zwj_sequence_is_five_addressable_scalars() {
    const FAMILY: &str = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";
    let mut t = app();
    let d = doc(&mut t, "owner", FAMILY);
    let state = view(&mut t, "owner", "getTitleState", json!({ "doc": d }));
    assert_eq!(char_ids(&state["ids"]).len(), 5);
    call(
        &mut t,
        "owner",
        "titleApplyDelta",
        json!({ "doc": d, "ops": [{ "retain": 5 }, { "insert": "!" }] }),
    );
    assert_eq!(title(&mut t, &d), format!("{FAMILY}!"));
}

#[test]
fn title_undo_restores_the_previous_text_and_redo_reapplies_it() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Draft");
    let undo = call(
        &mut t,
        "owner",
        "titleApplyDelta",
        json!({ "doc": d, "ops": [{ "delete": 2 }, { "insert": "Cr" }] }),
    );
    assert_eq!(title(&mut t, &d), "Craft");
    let redo = call(
        &mut t,
        "owner",
        "titleUndo",
        json!({ "doc": d, "token": undo }),
    );
    assert_eq!(title(&mut t, &d), "Draft");
    call(
        &mut t,
        "owner",
        "titleUndo",
        json!({ "doc": d, "token": redo }),
    );
    assert_eq!(title(&mut t, &d), "Craft");
}

#[test]
fn a_title_op_carrying_attributes_is_rejected() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Plain");
    let r = t.as_("owner").call(
        "titleApplyDelta",
        json!({ "doc": d, "ops": [{ "insert": "x", "attributes": { "bold": "true" } }] }),
    );
    assert_eq!(code(r), "Invalid");
    assert_eq!(title(&mut t, &d), "Plain");
}

#[test]
fn edit_doc_replaces_the_whole_title() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Old title");
    call(&mut t, "bob", "editDoc", json!({ "id": d, "title": "New" }));
    assert_eq!(title(&mut t, &d), "New");
    let got = view(&mut t, "owner", "getDoc", json!({ "id": d }));
    assert_eq!(got["updatedBy"], json!("bob"));
    assert_eq!(names(&t, "cy"), ["DocCreated", "TitleChanged", "DocEdited"]);
}

#[test]
fn a_title_longer_than_the_cap_is_refused() {
    let mut t = app();
    let long = "x".repeat(1025);
    assert_eq!(
        code(t.as_("owner").call("createDoc", json!({ "title": long }))),
        "Invalid"
    );
    let d = doc(&mut t, "owner", &"x".repeat(1024));
    let r = t.as_("owner").call(
        "titleApplyDelta",
        json!({ "doc": d, "ops": [{ "insert": "y" }] }),
    );
    assert_eq!(code(r), "Invalid");
}

#[test]
fn title_apply_delta_on_applies_onto_the_title_it_was_diffed_against() {
    let mut t = app();
    let d = doc(&mut t, "owner", "ab");
    let got = call(
        &mut t,
        "owner",
        "titleApplyDeltaOn",
        json!({ "doc": d, "base": "ab", "ops": [{ "retain": 2 }, { "insert": "c" }], "anchor": null }),
    );
    assert_eq!(got["applied"], json!(true));
    assert_eq!(got["text"], json!("abc"));
    assert_eq!(got["anchorPos"], json!(3));
    assert!(got["token"].is_string());
    // The anchor it hands back takes the next keystroke right there.
    let next = call(
        &mut t,
        "owner",
        "titleApplyDeltaOn",
        json!({ "doc": d, "base": "abc", "ops": [{ "retain": 3 }, { "insert": "d" }], "anchor": got["anchor"] }),
    );
    assert_eq!(next["applied"], json!(true));
    assert_eq!(title(&mut t, &d), "abcd");
}

#[test]
fn title_apply_delta_on_refuses_a_stale_base_and_hands_back_the_title() {
    let mut t = app();
    let d = doc(&mut t, "owner", "ab");
    call(&mut t, "bob", "editDoc", json!({ "id": d, "title": "xy" }));
    let got = call(
        &mut t,
        "owner",
        "titleApplyDeltaOn",
        json!({ "doc": d, "base": "ab", "ops": [{ "insert": "z" }], "anchor": null }),
    );
    assert_eq!(got["applied"], json!(false));
    assert_eq!(got["token"], Value::Null);
    assert_eq!(got["text"], json!("xy"));
    assert_eq!(char_ids(&got["ids"]).len(), 2);
    assert_eq!(title(&mut t, &d), "xy");
}

#[test]
fn an_anchored_write_away_from_its_anchor_is_refused_even_on_the_current_text() {
    let mut t = app();
    let d = doc(&mut t, "owner", "abcd");
    let anchor = view(
        &mut t,
        "owner",
        "titleAnchorAt",
        json!({ "doc": d, "position": 2, "before": false }),
    );
    let got = call(
        &mut t,
        "owner",
        "titleApplyDeltaOn",
        json!({ "doc": d, "base": "abcd", "ops": [{ "retain": 3 }, { "insert": "x" }], "anchor": anchor }),
    );
    assert_eq!(got["applied"], json!(false));
    assert_eq!(got["anchorPos"], json!(2));
    let not_insert = call(
        &mut t,
        "owner",
        "titleApplyDeltaOn",
        json!({ "doc": d, "base": "abcd", "ops": [{ "retain": 2 }, { "delete": 1 }], "anchor": anchor }),
    );
    assert_eq!(not_insert["applied"], json!(false));
}

#[test]
fn a_title_anchor_follows_its_letter_through_a_peers_edit() {
    let mut t = app();
    let d = doc(&mut t, "owner", "world");
    let anchors = json!([
        view(
            &mut t,
            "owner",
            "titleAnchorAt",
            json!({ "doc": d, "position": 1, "before": false })
        ),
        view(
            &mut t,
            "owner",
            "titleAnchorAt",
            json!({ "doc": d, "position": 5, "before": true })
        ),
        view(
            &mut t,
            "owner",
            "titleAnchorAt",
            json!({ "doc": d, "position": 0, "before": false })
        ),
    ]);
    call(
        &mut t,
        "bob",
        "titleApplyDelta",
        json!({ "doc": d, "ops": [{ "insert": "hello " }] }),
    );
    let at = view(
        &mut t,
        "owner",
        "titleResolve",
        json!({ "doc": d, "anchors": anchors }),
    );
    assert_eq!(at, json!([7, 11, 0]));
    let unknown = view(
        &mut t,
        "owner",
        "titleResolve",
        json!({ "doc": d, "anchors": ["a999999", "nonsense"] }),
    );
    assert_eq!(unknown, json!([null, null]));
}

#[test]
fn a_title_read_names_every_character_by_an_id_a_peer_insert_leaves_alone() {
    let mut t = app();
    let d = doc(&mut t, "owner", "ac");
    let before = char_ids(&view(&mut t, "owner", "getTitleState", json!({ "doc": d }))["ids"]);
    call(
        &mut t,
        "bob",
        "titleApplyDelta",
        json!({ "doc": d, "ops": [{ "retain": 1 }, { "insert": "b" }] }),
    );
    let after = char_ids(&view(&mut t, "owner", "getTitleState", json!({ "doc": d }))["ids"]);
    assert_eq!(after.len(), 3);
    assert_eq!(after[0], before[0]);
    assert_eq!(after[2], before[1]);
}

// ── body ─────────────────────────────────────────────────────────────────────

#[test]
fn apply_delta_renders_into_the_digest() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "Hello");
    assert_eq!(digest(&mut t, &d), "paragraph/0{:Hello};");
}

#[test]
fn block_text_over_the_cap_is_refused() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    let r = t.as_("owner").call(
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "insert": "x".repeat(100_001) }] }),
    );
    assert_eq!(code(r), "Invalid");
    assert_eq!(text(&mut t, &d, &b), "");
}

#[test]
fn insert_attributes_are_the_inserted_texts_whole_formatting() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    call(
        &mut t,
        "owner",
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [
            { "insert": "bold", "attributes": { "bold": "true" } },
            { "insert": " plain", "attributes": {} }
        ] }),
    );
    assert_eq!(
        spans(&mut t, &d, &b),
        json!([
            { "text": "bold", "attributes": { "bold": "true" } },
            { "text": " plain", "attributes": {} }
        ])
    );
    // Typed at the end of the bold run with an empty set: not bold.
    call(
        &mut t,
        "owner",
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "retain": 4 }, { "insert": "!", "attributes": {} }] }),
    );
    assert_eq!(text(&mut t, &d, &b), "bold! plain");
    assert_eq!(
        spans(&mut t, &d, &b)[1],
        json!({ "text": "! plain", "attributes": {} })
    );
}

#[test]
fn a_retain_with_attributes_formats_and_undo_takes_it_back() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "Hello world");
    let before = digest(&mut t, &d);
    let undo = call(
        &mut t,
        "owner",
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "retain": 6 }, { "retain": 5, "attributes": { "link": "https://x.y" } }] }),
    );
    assert_eq!(
        spans(&mut t, &d, &b),
        json!([
            { "text": "Hello ", "attributes": {} },
            { "text": "world", "attributes": { "link": "https://x.y" } }
        ])
    );
    let redo = call(
        &mut t,
        "owner",
        "undo",
        json!({ "doc": d, "block": b, "token": undo }),
    );
    assert_eq!(digest(&mut t, &d), before);
    call(
        &mut t,
        "owner",
        "undo",
        json!({ "doc": d, "block": b, "token": redo }),
    );
    assert_eq!(
        spans(&mut t, &d, &b)[1]["attributes"],
        json!({ "link": "https://x.y" })
    );
}

#[test]
fn undo_puts_deleted_formatted_text_back_where_it_was() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    call(
        &mut t,
        "owner",
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [
            { "insert": "one ", "attributes": {} },
            { "insert": "two", "attributes": { "italic": "true" } },
            { "insert": " three", "attributes": {} }
        ] }),
    );
    let before = digest(&mut t, &d);
    let undo = call(
        &mut t,
        "owner",
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "retain": 2 }, { "delete": 6 }] }),
    );
    assert_eq!(text(&mut t, &d, &b), "onthree");
    // A peer types meanwhile; the undo still lands where the text was.
    type_text(&mut t, &d, &b, 7, "!");
    let redo = call(
        &mut t,
        "owner",
        "undo",
        json!({ "doc": d, "block": b, "token": undo }),
    );
    assert_eq!(text(&mut t, &d, &b), "one two three!");
    call(
        &mut t,
        "owner",
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "retain": 13 }, { "delete": 1 }] }),
    );
    assert_eq!(digest(&mut t, &d), before);
    call(
        &mut t,
        "owner",
        "undo",
        json!({ "doc": d, "block": b, "token": redo }),
    );
    assert_eq!(text(&mut t, &d, &b), "onthree");
}

#[test]
fn an_undeclared_mark_key_is_refused() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    let r = t.as_("owner").call(
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "insert": "x", "attributes": { "font": "serif" } }] }),
    );
    assert_eq!(code(r), "Invalid");
    let r = t.as_("owner").call(
        "mark",
        json!({ "doc": d, "block": b, "start": 0, "end": 0, "key": "font", "value": "x" }),
    );
    assert_eq!(code(r), "Invalid");
}

#[test]
fn a_retain_past_the_end_is_refused() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "abc");
    let r = t.as_("owner").call(
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "retain": 4 }, { "insert": "x" }] }),
    );
    assert_eq!(code(r), "Invalid");
    assert_eq!(text(&mut t, &d, &b), "abc");
}

#[test]
fn apply_delta_on_applies_onto_the_text_it_was_diffed_against() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "ab");
    let got = call(
        &mut t,
        "owner",
        "applyDeltaOn",
        json!({ "doc": d, "block": b, "base": "ab", "ops": [{ "retain": 1 }, { "insert": "x", "attributes": {} }], "anchor": null }),
    );
    assert_eq!(got["applied"], json!(true));
    assert_eq!(got["spans"], json!([{ "text": "axb", "attributes": {} }]));
    assert_eq!(got["anchorPos"], json!(2));
    assert_eq!(char_ids(&got["ids"]).len(), 3);
}

#[test]
fn apply_delta_on_refuses_a_stale_base_and_hands_back_the_current_text() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "ab");
    let got = call(
        &mut t,
        "owner",
        "applyDeltaOn",
        json!({ "doc": d, "block": b, "base": "a", "ops": [{ "insert": "x" }], "anchor": null }),
    );
    assert_eq!(got["applied"], json!(false));
    assert_eq!(got["spans"], json!([{ "text": "ab", "attributes": {} }]));
    assert_eq!(text(&mut t, &d, &b), "ab");
}

#[test]
fn a_block_read_names_every_character_by_an_id_a_peer_insert_leaves_alone() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "ac");
    let get = |t: &mut TestApp| {
        let doc = view(t, "owner", "getDocument", json!({ "doc": d }));
        char_ids(&doc[0]["ids"])
    };
    let before = get(&mut t);
    call(
        &mut t,
        "bob",
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "retain": 1 }, { "insert": "b" }] }),
    );
    let after = get(&mut t);
    assert_eq!(after.len(), 3);
    assert_eq!(
        (after[0].clone(), after[2].clone()),
        (before[0].clone(), before[1].clone())
    );
}

#[test]
fn an_anchor_survives_an_edit_before_it() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "world");
    let a = view(
        &mut t,
        "owner",
        "anchorAt",
        json!({ "doc": d, "block": b, "position": 3, "before": true }),
    );
    type_text(&mut t, &d, &b, 0, "hello ");
    let at = view(
        &mut t,
        "owner",
        "resolveIds",
        json!({ "doc": d, "block": b, "anchors": [a] }),
    );
    assert_eq!(at, json!([9]));
}

#[test]
fn mark_renders_as_two_spans_over_the_marked_range() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "Hello world");
    let id = call(
        &mut t,
        "owner",
        "mark",
        json!({ "doc": d, "block": b, "start": 0, "end": 5, "key": "bold", "value": "true" }),
    );
    assert!(id.is_string());
    assert_eq!(
        spans(&mut t, &d, &b),
        json!([
            { "text": "Hello", "attributes": { "bold": "true" } },
            { "text": " world", "attributes": {} }
        ])
    );
    let empty = call(
        &mut t,
        "owner",
        "mark",
        json!({ "doc": d, "block": b, "start": 2, "end": 2, "key": "bold", "value": "true" }),
    );
    assert_eq!(empty, Value::Null);
}

#[test]
fn split_block_then_merge_blocks_round_trips_the_digest() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "heading");
    call(
        &mut t,
        "owner",
        "setAttr",
        json!({ "doc": d, "block": b, "key": "level", "value": "2" }),
    );
    call(
        &mut t,
        "owner",
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "insert": "Head" , "attributes": {} }, { "insert": "tail", "attributes": { "bold": "true" } }] }),
    );
    let before = digest(&mut t, &d);
    let new = s(&call(
        &mut t,
        "owner",
        "splitBlock",
        json!({ "doc": d, "block": b, "at": 4 }),
    ));
    // The head keeps the id; the tail moves with its formatting and the block's attributes.
    assert_eq!(text(&mut t, &d, &b), "Head");
    let blocks = view(&mut t, "owner", "listBlocks", json!({ "doc": d }));
    assert_eq!(blocks, json!([b, new]));
    assert_eq!(
        digest(&mut t, &d),
        "heading/0[level=2]{:Head};heading/0[level=2]{bold=true:tail};"
    );
    call(
        &mut t,
        "owner",
        "mergeBlocks",
        json!({ "doc": d, "first": b, "second": new }),
    );
    assert_eq!(digest(&mut t, &d), before);
    assert_eq!(
        view(
            &mut t,
            "owner",
            "getBlock",
            json!({ "doc": d, "block": new })
        ),
        Value::Null
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("mergeBlocks", json!({ "doc": d, "first": b, "second": b }))
        ),
        "Invalid"
    );
}

#[test]
fn structure_writes_land_in_the_digest() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    call(
        &mut t,
        "owner",
        "setKind",
        json!({ "doc": d, "block": b, "kind": "bulletListItem" }),
    );
    call(
        &mut t,
        "owner",
        "setDepth",
        json!({ "doc": d, "block": b, "depth": 2 }),
    );
    call(
        &mut t,
        "owner",
        "setAttr",
        json!({ "doc": d, "block": b, "key": "a", "value": "1" }),
    );
    assert_eq!(digest(&mut t, &d), "bulletListItem/2[a=1];");
    call(
        &mut t,
        "owner",
        "setAttr",
        json!({ "doc": d, "block": b, "key": "a", "value": null }),
    );
    assert_eq!(digest(&mut t, &d), "bulletListItem/2;");
    call(
        &mut t,
        "owner",
        "deleteBlock",
        json!({ "doc": d, "block": b }),
    );
    assert_eq!(digest(&mut t, &d), "");
}

#[test]
fn move_block_reorders_the_document() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let a = block(&mut t, &d, None, "paragraph");
    let b = block(&mut t, &d, Some(&a), "paragraph");
    let c = block(&mut t, &d, Some(&b), "paragraph");
    assert_eq!(
        view(&mut t, "owner", "listBlocks", json!({ "doc": d })),
        json!([a, b, c])
    );
    call(
        &mut t,
        "owner",
        "moveBlock",
        json!({ "doc": d, "block": c, "after": null }),
    );
    assert_eq!(
        view(&mut t, "owner", "listBlocks", json!({ "doc": d })),
        json!([c, a, b])
    );
    call(
        &mut t,
        "owner",
        "moveBlock",
        json!({ "doc": d, "block": c, "after": b }),
    );
    assert_eq!(
        view(&mut t, "owner", "listBlocks", json!({ "doc": d })),
        json!([a, b, c])
    );
    // A block inserted after a moved-away block's old place still lands after it.
    let e = block(&mut t, &d, Some(&a), "paragraph");
    assert_eq!(
        view(&mut t, "owner", "listBlocks", json!({ "doc": d })),
        json!([a, e, b, c])
    );
}

/// What the block order costs. Each document's order is a `List` of block
/// ids: an insert or a move is a few reads and three writes wherever the
/// block is, and reading the document is one cursor over the list plus a read
/// per block.
#[test]
fn the_block_order_costs_a_few_writes_wherever_the_block_is() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let first = block(&mut t, &d, None, "paragraph");
    let mut last = first.clone();
    for _ in 0..99 {
        last = block(&mut t, &d, Some(&last), "paragraph");
    }
    let middle = view(&mut t, "owner", "listBlocks", json!({ "doc": d }))[50]
        .as_str()
        .unwrap()
        .to_owned();
    let inserted = block(&mut t, &d, Some(&middle), "paragraph");
    let insert = t.last_usage();
    call(
        &mut t,
        "owner",
        "moveBlock",
        json!({ "doc": d, "block": last, "after": null }),
    );
    let moved = t.last_usage();
    call(
        &mut t,
        "owner",
        "deleteBlock",
        json!({ "doc": d, "block": inserted }),
    );
    let deleted = t.last_usage();
    let blocks = view(&mut t, "owner", "listBlocks", json!({ "doc": d }));
    let read = t.last_usage();
    eprintln!("insertBlock: {insert:?}\nmoveBlock: {moved:?}\ndeleteBlock: {deleted:?}\nlistBlocks of 100: {read:?}");
    assert_eq!(blocks.as_array().unwrap().len(), 100);
    assert_eq!(blocks[0], json!(last));
    assert_eq!(blocks[1], json!(first));
    // The block row and the map's length, two order rows and the order's
    // length, and the document's header.
    assert!(insert.writes <= 6, "{insert:?}");
    // The order row moves (a delete and a put), its id row re-points, and the
    // document's header.
    assert!(moved.writes <= 4, "{moved:?}");
    // The block row, its order row's tombstone, the document's header.
    assert!(deleted.writes <= 3, "{deleted:?}");

    call(&mut t, "owner", "deleteDoc", json!({ "id": d }));
    eprintln!("deleteDoc of 101 empty blocks: {:?}", t.last_usage());
}

#[test]
fn every_body_event_names_the_document_and_the_block() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "x");
    call(
        &mut t,
        "owner",
        "setKind",
        json!({ "doc": d, "block": b, "kind": "heading" }),
    );
    call(
        &mut t,
        "owner",
        "mark",
        json!({ "doc": d, "block": b, "start": 0, "end": 1, "key": "bold", "value": "true" }),
    );
    call(
        &mut t,
        "owner",
        "moveBlock",
        json!({ "doc": d, "block": b, "after": null }),
    );
    call(
        &mut t,
        "owner",
        "deleteBlock",
        json!({ "doc": d, "block": b }),
    );
    for (name, data) in t.events_for("bob").into_iter().skip(1) {
        assert_eq!(data["doc"], json!(d), "{name}");
        assert_eq!(data["block"], json!(b), "{name}");
    }
    assert_eq!(
        names(&t, "bob"),
        [
            "DocCreated",
            "BlockInserted",
            "TextChanged",
            "BlockChanged",
            "MarkApplied",
            "BlockMoved",
            "BlockDeleted"
        ]
    );
}

#[test]
fn a_body_write_on_an_unknown_doc_or_block_is_not_found() {
    let mut t = app();
    let r = t.as_("owner").call(
        "insertBlock",
        json!({ "doc": "doc-missing", "after": null, "kind": "paragraph", "depth": 0 }),
    );
    assert_eq!(code(r), "NotFound");
    let d = doc(&mut t, "owner", "Doc");
    let r = t.as_("owner").call(
        "applyDelta",
        json!({ "doc": d, "block": "blk-missing", "ops": [{ "insert": "x" }] }),
    );
    assert_eq!(code(r), "NotFound");
    let r = t.as_("owner").call(
        "undo",
        json!({ "doc": d, "block": "b", "token": "not json" }),
    );
    assert_eq!(code(r), "Invalid");
}

#[test]
fn passage_count_counts_occurrences() {
    let mut t = app();
    let d = doc(&mut t, "owner", "Doc");
    let b = block(&mut t, &d, None, "paragraph");
    type_text(&mut t, &d, &b, 0, "la la land");
    assert_eq!(
        view(
            &mut t,
            "owner",
            "passageCount",
            json!({ "doc": d, "block": b, "needle": "la" })
        ),
        json!(3)
    );
}

// ── documents ────────────────────────────────────────────────────────────────

#[test]
fn create_doc_assigns_a_fresh_id_each_time_and_list_docs_returns_them() {
    let mut t = app();
    let a = doc(&mut t, "owner", "A");
    let b = doc(&mut t, "bob", "A");
    assert_ne!(a, b);
    let list = view(
        &mut t,
        "cy",
        "listDocs",
        json!({ "includeArchived": false }),
    );
    let mut ids: Vec<String> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|d| s(&d["id"]))
        .collect();
    ids.sort();
    let mut want = vec![a, b];
    want.sort();
    assert_eq!(ids, want);
}

#[test]
fn get_doc_missing_is_not_found() {
    let mut t = app();
    let r = t.as_("owner").view("getDoc", json!({ "id": "doc-nope" }));
    assert_eq!(code(r), "NotFound");
}

#[test]
fn archive_hides_from_the_default_list_and_unarchive_restores() {
    let mut t = app();
    let d = doc(&mut t, "owner", "A");
    t.advance(5);
    call(&mut t, "bob", "archiveDoc", json!({ "id": d }));
    let got = view(&mut t, "owner", "getDoc", json!({ "id": d }));
    assert_eq!(got["archived"], json!(true));
    assert_eq!(got["updatedBy"], json!("bob"));
    assert_eq!(got["updatedAt"], json!((common::T0 + 5).to_string()));
    assert_eq!(
        view(
            &mut t,
            "owner",
            "listDocs",
            json!({ "includeArchived": false })
        ),
        json!([])
    );
    assert_eq!(
        view(
            &mut t,
            "owner",
            "listDocs",
            json!({ "includeArchived": true })
        )
        .as_array()
        .unwrap()
        .len(),
        1
    );
    call(&mut t, "owner", "unarchiveDoc", json!({ "id": d }));
    assert_eq!(
        view(
            &mut t,
            "owner",
            "listDocs",
            json!({ "includeArchived": false })
        )
        .as_array()
        .unwrap()
        .len(),
        1
    );
    assert_eq!(
        code(t.as_("owner").call("archiveDoc", json!({ "id": "doc-x" }))),
        "NotFound"
    );
}

#[test]
fn a_body_write_advances_updated_at_and_records_the_editor() {
    let mut t = app();
    let d = doc(&mut t, "owner", "A");
    t.advance(7);
    call(
        &mut t,
        "cy",
        "insertBlock",
        json!({ "doc": d, "after": null, "kind": "paragraph", "depth": 0 }),
    );
    let got = view(&mut t, "owner", "getDoc", json!({ "id": d }));
    assert_eq!(got["updatedAt"], json!((common::T0 + 7).to_string()));
    assert_eq!(got["updatedBy"], json!("cy"));
    assert_eq!(got["createdBy"], json!("owner"));
}

#[test]
fn tags_are_a_set_sorted_and_leave_the_last_editor() {
    let mut t = app();
    let d = doc(&mut t, "owner", "A");
    for tag in ["zeta", "alpha", "zeta"] {
        call(&mut t, "bob", "addTag", json!({ "id": d, "tag": tag }));
    }
    let got = view(&mut t, "owner", "getDoc", json!({ "id": d }));
    assert_eq!(got["tags"], json!(["alpha", "zeta"]));
    assert_eq!(got["updatedBy"], json!("owner"));
    call(
        &mut t,
        "bob",
        "removeTag",
        json!({ "id": d, "tag": "alpha" }),
    );
    call(
        &mut t,
        "bob",
        "removeTag",
        json!({ "id": d, "tag": "never-added" }),
    );
    let got = view(&mut t, "owner", "getDoc", json!({ "id": d }));
    assert_eq!(got["tags"], json!(["zeta"]));
    for bad in ["", "Launch", "a b", "a_b"] {
        assert_eq!(
            code(
                t.as_("owner")
                    .call("addTag", json!({ "id": d, "tag": bad }))
            ),
            "Invalid",
            "{bad:?}"
        );
    }
    assert_eq!(
        code(
            t.as_("owner")
                .call("addTag", json!({ "id": "doc-x", "tag": "a" }))
        ),
        "NotFound"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("removeTag", json!({ "id": "doc-x", "tag": "a" }))
        ),
        "NotFound"
    );
}

#[test]
fn only_the_creator_or_the_moderator_deletes_a_doc() {
    let mut t = app();
    let d = doc(&mut t, "bob", "Bob's");
    let can = |t: &mut TestApp, who: &str| {
        view(t, who, "getDoc", json!({ "id": d }))["canDelete"].clone()
    };
    assert_eq!(can(&mut t, "bob"), json!(true));
    assert_eq!(can(&mut t, "owner"), json!(true));
    assert_eq!(can(&mut t, "cy"), json!(false));
    let r = t.as_("cy").call("deleteDoc", json!({ "id": d }));
    assert_eq!(code(r), "Forbidden");
    call(&mut t, "owner", "deleteDoc", json!({ "id": d }));
    assert_eq!(
        code(t.as_("bob").view("getDoc", json!({ "id": d }))),
        "NotFound"
    );
    assert_eq!(
        code(t.as_("bob").call("deleteDoc", json!({ "id": d }))),
        "NotFound"
    );
}

#[test]
fn delete_doc_removes_its_body_tags_and_comments() {
    let mut t = app();
    let d = doc(&mut t, "bob", "Doomed");
    let b = s(&call(
        &mut t,
        "bob",
        "insertBlock",
        json!({ "doc": d, "after": null, "kind": "paragraph", "depth": 0 }),
    ));
    call(
        &mut t,
        "bob",
        "applyDelta",
        json!({ "doc": d, "block": b, "ops": [{ "insert": "text" }] }),
    );
    call(&mut t, "bob", "addTag", json!({ "id": d, "tag": "x" }));
    let c = s(&call(
        &mut t,
        "cy",
        "addComment",
        json!({ "docId": d, "body": "hi" }),
    ));
    assert_eq!(view(&mut t, "owner", "commentCount", json!({})), json!("1"));
    call(&mut t, "bob", "deleteDoc", json!({ "id": d }));
    assert_eq!(view(&mut t, "owner", "commentCount", json!({})), json!("0"));
    assert_eq!(
        code(t.as_("owner").view("getComment", json!({ "id": c }))),
        "NotFound"
    );
    assert_eq!(
        view(&mut t, "owner", "listComments", json!({ "docId": d })),
        json!([])
    );
    assert_eq!(
        code(
            t.as_("owner")
                .view("getText", json!({ "doc": d, "block": b }))
        ),
        "NotFound"
    );
}

#[test]
fn search_finds_titles_and_bodies_by_word_prefix() {
    let mut t = app();
    let a = doc(&mut t, "owner", "Launch plan");
    let b = doc(&mut t, "owner", "Notes");
    let blk = block(&mut t, &b, None, "paragraph");
    type_text(&mut t, &b, &blk, 0, "We launch on Monday");
    let archived = doc(&mut t, "owner", "Launch retro");
    call(&mut t, "owner", "archiveDoc", json!({ "id": archived }));
    let page = view(
        &mut t,
        "bob",
        "searchDocs",
        json!({ "query": "LAUN", "includeArchived": false, "cursor": null, "limit": null }),
    );
    let hits: Vec<String> = page["hits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|h| s(&h["id"]))
        .collect();
    // A title match scores double, so it comes first.
    assert_eq!(hits, [a, b.clone()]);
    assert_eq!(page["total"], json!("2"));
    assert_eq!(page["nextCursor"], Value::Null);
    assert_eq!(
        page["hits"][1]["snippet"],
        json!("We <b>launch</b> on Monday")
    );
    let first = view(
        &mut t,
        "bob",
        "searchDocs",
        json!({ "query": "launch", "includeArchived": true, "cursor": null, "limit": 1 }),
    );
    assert_eq!(first["total"], json!("3"));
    assert_eq!(first["nextCursor"], json!(1));
    let none = view(
        &mut t,
        "bob",
        "searchDocs",
        json!({ "query": "launch tuesday", "includeArchived": true, "cursor": null, "limit": null }),
    );
    assert_eq!(none["hits"], json!([]));
}

#[test]
fn search_docs_checks_its_input_before_reading() {
    let mut t = app();
    let blank = view(
        &mut t,
        "owner",
        "searchDocs",
        json!({ "query": "   ", "includeArchived": false, "cursor": null, "limit": null }),
    );
    assert_eq!(blank["hits"], json!([]));
    let r = t.as_("owner").view(
        "searchDocs",
        json!({ "query": "x".repeat(257), "includeArchived": false, "cursor": null, "limit": null }),
    );
    assert_eq!(code(r), "Invalid");
}

// ── comments ─────────────────────────────────────────────────────────────────

#[test]
fn a_comment_is_its_authors_and_the_moderator_removes_any() {
    let mut t = app();
    let d = doc(&mut t, "owner", "A");
    let c = s(&call(
        &mut t,
        "bob",
        "addComment",
        json!({ "docId": d, "body": "first" }),
    ));
    let got = view(&mut t, "cy", "getComment", json!({ "id": c }));
    assert_eq!(got["author"], json!("bob"));
    assert_eq!(got["docId"], json!(d));
    assert_eq!(got["body"], json!("first"));
    assert_eq!(
        view(&mut t, "cy", "commentSchemaVersion", json!({ "id": c })),
        json!(1)
    );
    assert_eq!(
        view(
            &mut t,
            "cy",
            "commentSchemaVersion",
            json!({ "id": "cmt-x" })
        ),
        Value::Null
    );
    assert_eq!(
        code(
            t.as_("cy")
                .call("editComment", json!({ "id": c, "body": "mine now" }))
        ),
        "Forbidden"
    );
    call(
        &mut t,
        "bob",
        "editComment",
        json!({ "id": c, "body": "edited" }),
    );
    assert_eq!(
        view(&mut t, "cy", "listComments", json!({ "docId": d }))[0]["body"],
        json!("edited")
    );
    assert_eq!(
        code(t.as_("cy").call("deleteComment", json!({ "id": c }))),
        "Forbidden"
    );
    call(&mut t, "owner", "deleteComment", json!({ "id": c }));
    assert_eq!(
        view(&mut t, "cy", "listComments", json!({ "docId": d })),
        json!([])
    );
    let own = s(&call(
        &mut t,
        "cy",
        "addComment",
        json!({ "docId": d, "body": "x" }),
    ));
    call(&mut t, "cy", "deleteComment", json!({ "id": own }));
    assert_eq!(
        names(&t, "bob")[1..],
        [
            "CommentAdded",
            "CommentEdited",
            "CommentDeleted",
            "CommentAdded",
            "CommentDeleted"
        ]
    );
}

#[test]
fn a_comment_over_the_cap_or_on_a_missing_doc_is_refused() {
    let mut t = app();
    let d = doc(&mut t, "owner", "A");
    let r = t.as_("bob").call(
        "addComment",
        json!({ "docId": d, "body": "x".repeat(10_001) }),
    );
    assert_eq!(code(r), "Invalid");
    let r = t
        .as_("bob")
        .call("addComment", json!({ "docId": "doc-x", "body": "hi" }));
    assert_eq!(code(r), "NotFound");
}

// ── registry ─────────────────────────────────────────────────────────────────

#[test]
fn the_owner_alone_names_managers() {
    let mut t = app();
    assert_eq!(view(&mut t, "bob", "getOwner", json!({})), json!("owner"));
    assert_eq!(
        code(t.as_("bob").call("addManager", json!({ "member": "cy" }))),
        "Forbidden"
    );
    call(&mut t, "owner", "addManager", json!({ "member": "cy" }));
    call(&mut t, "owner", "addManager", json!({ "member": "bob" }));
    assert_eq!(
        view(&mut t, "gus", "listManagers", json!({})),
        json!(["bob", "cy"])
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("addManager", json!({ "member": "owner" }))
        ),
        "Invalid"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("addManager", json!({ "member": "mallory" }))
        ),
        "Invalid"
    );
    assert_eq!(
        code(
            t.as_("cy")
                .call("removeManager", json!({ "member": "bob" }))
        ),
        "Forbidden"
    );
    call(&mut t, "owner", "removeManager", json!({ "member": "bob" }));
    assert_eq!(
        code(
            t.as_("owner")
                .call("removeManager", json!({ "member": "bob" }))
        ),
        "NotFound"
    );
    assert_eq!(
        view(&mut t, "owner", "listManagers", json!({})),
        json!(["cy"])
    );
    assert_eq!(
        t.events_for("gus").last().cloned(),
        Some(("ManagerRemoved".to_owned(), json!({ "member": "bob" })))
    );
}

#[test]
fn tags_validate_and_a_deleted_tag_stays_deleted() {
    let mut t = app();
    call(
        &mut t,
        "bob",
        "setTag",
        json!({ "key": "launch", "name": "  Launch  ", "color": "#aabbcc" }),
    );
    assert_eq!(
        view(&mut t, "cy", "listTags", json!({})),
        json!([{ "key": "launch", "name": "Launch", "color": "#aabbcc", "deleted": false }])
    );
    for (key, name, color) in [
        ("Bad", "x", "#aabbcc"),
        ("ok", "", "#aabbcc"),
        ("ok", "x", "red"),
        ("ok", &"n".repeat(33), "#000000"),
    ] {
        assert_eq!(
            code(t.as_("bob").call(
                "setTag",
                json!({ "key": key, "name": name, "color": color })
            )),
            "Invalid"
        );
    }
    call(&mut t, "cy", "deleteTag", json!({ "key": "launch" }));
    assert_eq!(
        view(&mut t, "cy", "listTags", json!({}))[0]["deleted"],
        json!(true)
    );
    assert_eq!(
        code(t.as_("bob").call(
            "setTag",
            json!({ "key": "launch", "name": "Again", "color": "#000000" })
        )),
        "Invalid"
    );
    assert_eq!(
        code(t.as_("bob").call("deleteTag", json!({ "key": "never" }))),
        "NotFound"
    );
}

#[test]
fn a_view_keeps_its_first_saver() {
    let mut t = app();
    call(
        &mut t,
        "bob",
        "saveView",
        json!({ "id": "v-1", "name": "Mine", "query": "tag:x" }),
    );
    call(
        &mut t,
        "cy",
        "saveView",
        json!({ "id": "v-1", "name": "Renamed", "query": "tag:y" }),
    );
    assert_eq!(
        view(&mut t, "owner", "listViews", json!({})),
        json!([{ "id": "v-1", "name": "Renamed", "query": "tag:y", "createdBy": "bob" }])
    );
    for (id, name, query) in [
        ("bad id", "x", ""),
        ("ok", " ", ""),
        ("ok", "x", &"q".repeat(1001)),
    ] {
        assert_eq!(
            code(t.as_("bob").call(
                "saveView",
                json!({ "id": id, "name": name, "query": query })
            )),
            "Invalid"
        );
    }
    call(&mut t, "cy", "deleteView", json!({ "id": "v-1" }));
    assert_eq!(view(&mut t, "owner", "listViews", json!({})), json!([]));
    assert_eq!(
        code(t.as_("cy").call("deleteView", json!({ "id": "v-1" }))),
        "NotFound"
    );
}

// ── access and wire ──────────────────────────────────────────────────────────

#[test]
fn anonymous_callers_and_outsiders_are_refused_by_the_node() {
    let mut t = app();
    let d = doc(&mut t, "owner", "A");
    match t.anonymous().view("getDoc", json!({ "id": d })) {
        Err(Failure::Refused { status, code }) => {
            assert_eq!((status, code.as_str()), (401, "UNAUTHENTICATED"))
        }
        other => panic!("{other:?}"),
    }
    match t.as_("mallory").view("getDoc", json!({ "id": d })) {
        Err(Failure::Refused { status, code }) => {
            assert_eq!((status, code.as_str()), (404, "NOT_FOUND"))
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_guest_reads_and_writes_like_any_member_the_instance_reaches() {
    let mut t = app();
    let d = doc(&mut t, "gus", "Guest's");
    assert_eq!(
        view(&mut t, "bob", "getDoc", json!({ "id": d }))["createdBy"],
        json!("gus")
    );
}

#[test]
fn a_removed_member_is_refused() {
    let mut t = app();
    let d = doc(&mut t, "bob", "A");
    t.remove_member("bob");
    match t.as_("bob").view("getDoc", json!({ "id": d })) {
        Err(Failure::Refused { status, .. }) => assert_eq!(status, 404),
        other => panic!("{other:?}"),
    }
}

#[test]
fn bad_args_unknown_methods_and_views_are_refused() {
    let mut t = app();
    assert_eq!(code(t.as_("owner").call("createDoc", json!({}))), "BadArgs");
    assert_eq!(
        code(
            t.as_("owner")
                .call("createDoc", json!({ "title": "x", "extra": 1 }))
        ),
        "BadArgs"
    );
    assert_eq!(
        code(t.as_("owner").call("create_doc", json!({ "title": "x" }))),
        "UnknownMethod"
    );
    assert_eq!(
        code(t.as_("owner").view("createDoc", json!({ "title": "x" }))),
        "NotAView"
    );
}

#[test]
fn a_file_is_sent_as_a_call_body_and_streams_back() {
    let mut t = app();
    let png = [b"\x89PNG\r\n\x1a\n".as_slice(), &[7_u8; 500]].concat();
    let id = s(&t
        .as_("bob")
        .call_with_body("addFile", json!({}), &png)
        .expect("stored"));
    assert_eq!(id.len(), 64);
    assert_eq!(t.blob_refs(&id), 1);

    // Anyone the folder reaches reads it.
    t.as_("cy")
        .view("file", json!({ "id": id }))
        .expect("streamed");
    assert_eq!(t.last_stream_bytes(), Some(png.clone()));

    // The same bytes again are the same file.
    let again = t
        .as_("cy")
        .call_with_body("addFile", json!({}), &png)
        .expect("stored");
    assert_eq!(s(&again), id);

    // Only as a byte body, never empty, and only a file this folder holds.
    assert!(t.as_("bob").call("addFile", json!({})).is_err());
    assert_eq!(
        code(t.as_("bob").call_with_body("addFile", json!({}), &[])),
        "Invalid"
    );
    assert_eq!(
        code(t.as_("bob").view("file", json!({ "id": "0".repeat(64) }))),
        "NotFound"
    );
}

fn add_image(t: &mut TestApp, bytes: &[u8]) -> String {
    let png = [b"\x89PNG\r\n\x1a\n".as_slice(), bytes].concat();
    s(&t.as_("owner")
        .call_with_body("addFile", json!({}), &png)
        .expect("stored"))
}

fn image_block(t: &mut TestApp, doc: &str, image: &str) -> String {
    let b = block(t, doc, None, "image");
    set_url(t, doc, &b, Some(format!("blob:{image}")));
    b
}

fn set_url(t: &mut TestApp, doc: &str, block: &str, url: Option<String>) {
    call(
        t,
        "owner",
        "setAttr",
        json!({ "doc": doc, "block": block, "key": "url", "value": url }),
    );
}

/// The grace an unused image keeps, matching `RELEASE_GRACE_MS`.
const GRACE: u64 = 24 * 60 * 60 * 1000;

/// Runs a sweep by uploading some bytes no test looks at.
fn sweep(t: &mut TestApp) {
    add_image(t, b"sweep trigger");
}

fn age_and_sweep(t: &mut TestApp) {
    t.advance(GRACE);
    sweep(t);
}

#[test]
fn deleting_the_only_document_using_an_image_releases_it_after_the_grace() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let img = add_image(&mut t, &[1; 50]);
    image_block(&mut t, &d, &img);
    call(&mut t, "owner", "deleteDoc", json!({ "id": d }));
    assert_eq!(t.blob_refs(&img), 1);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&img), 0);
}

#[test]
fn the_grace_boundary_is_exact() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let img = add_image(&mut t, &[1; 50]);
    image_block(&mut t, &d, &img);
    call(&mut t, "owner", "deleteDoc", json!({ "id": d }));
    t.advance(GRACE - 1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&img), 1);
    t.advance(1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&img), 0);
}

#[test]
fn an_image_two_documents_use_survives_until_the_last_is_deleted() {
    let mut t = app();
    let (d1, d2) = (doc(&mut t, "owner", "a"), doc(&mut t, "owner", "b"));
    let img = add_image(&mut t, &[2; 50]);
    image_block(&mut t, &d1, &img);
    image_block(&mut t, &d2, &img);
    call(&mut t, "owner", "deleteDoc", json!({ "id": d1 }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&img), 1);
    call(&mut t, "owner", "deleteDoc", json!({ "id": d2 }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&img), 0);
}

#[test]
fn deleted_and_archived_blocks_keep_their_image_for_undo() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let img = add_image(&mut t, &[3; 50]);
    let b = image_block(&mut t, &d, &img);
    call(&mut t, "owner", "archiveDoc", json!({ "id": d }));
    call(
        &mut t,
        "owner",
        "deleteBlock",
        json!({ "doc": d, "block": b }),
    );
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&img), 1);
    call(
        &mut t,
        "owner",
        "moveBlock",
        json!({ "doc": d, "block": b, "after": null }),
    );
    view(&mut t, "bob", "file", json!({ "id": img }));
}

#[test]
fn replacing_an_image_url_then_undoing_keeps_the_image() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let (old, new) = (add_image(&mut t, &[4; 50]), add_image(&mut t, &[5; 50]));
    let b = image_block(&mut t, &d, &old);
    set_url(&mut t, &d, &b, Some(format!("blob:{new}")));
    t.advance(GRACE / 2);
    set_url(&mut t, &d, &b, Some(format!("blob:{old}")));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&old), 1);
    view(&mut t, "bob", "file", json!({ "id": old }));
}

#[test]
fn a_candidate_that_regained_a_use_is_not_dropped() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let (old, new) = (add_image(&mut t, &[4; 50]), add_image(&mut t, &[5; 50]));
    let b1 = image_block(&mut t, &d, &old);
    let b2 = image_block(&mut t, &d, &old);
    set_url(&mut t, &d, &b1, Some(format!("blob:{new}")));
    set_url(&mut t, &d, &b2, None);
    set_url(&mut t, &d, &b1, Some(format!("blob:{old}")));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&old), 1);
    assert_eq!(t.blob_refs(&new), 0);
}

#[test]
fn text_starting_with_blob_is_plain_text_never_refused_or_counted() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let b = block(&mut t, &d, None, "image");
    for (key, value) in [
        ("caption", "blob: sunset"),
        ("name", "blob:notes.txt"),
        ("caption", "blob:"),
    ] {
        call(
            &mut t,
            "owner",
            "setAttr",
            json!({ "doc": d, "block": b, "key": key, "value": value }),
        );
    }
    let img = add_image(&mut t, &[3; 50]);
    let used = image_block(&mut t, &d, &img);
    call(
        &mut t,
        "owner",
        "setAttr",
        json!({ "doc": d, "block": b, "key": "caption", "value": format!("blob:{img}") }),
    );
    set_url(&mut t, &d, &used, None);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&img), 0);
}

#[test]
fn a_url_naming_an_unheld_file_is_stored_as_a_reference() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let b = block(&mut t, &d, None, "image");
    set_url(&mut t, &d, &b, Some(format!("blob:{}", "a".repeat(64))));
    set_url(&mut t, &d, &b, Some(format!("blob:{}", "A".repeat(64))));
}

/// A PDF is kept for a `file` block as a picture is for an `image` block, up to what one call
/// carries, which is more than the 10 MB pictures were once held to.
#[test]
fn a_document_holds_files_of_any_type_up_to_16_mib() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let mut pdf = b"%PDF-1.7\n".to_vec();
    pdf.resize(16 * 1024 * 1024, 7);
    let id = s(&t
        .as_("owner")
        .call_with_body("addFile", json!({}), &pdf)
        .expect("stored"));
    let b = block(&mut t, &d, None, "file");
    set_url(&mut t, &d, &b, Some(format!("blob:{id}")));
    view(&mut t, "bob", "file", json!({ "id": id }));
    assert_eq!(t.last_stream_bytes().map(|b| b.len()), Some(pdf.len()));
    call(&mut t, "owner", "deleteDoc", json!({ "id": d }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 0);
}

#[test]
fn an_upload_racing_the_last_removal_never_leaves_a_dangling_id() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let img = add_image(&mut t, &[6; 50]);
    image_block(&mut t, &d, &img);
    // Bob uploads the same bytes (same id), then the last user goes, then bob attaches.
    assert_eq!(
        s(&{
            let png = [b"\x89PNG\r\n\x1a\n".as_slice(), &[6; 50]].concat();
            t.as_("bob")
                .call_with_body("addFile", json!({}), &png)
                .unwrap()
        }),
        img
    );
    call(&mut t, "owner", "deleteDoc", json!({ "id": d }));
    let d2 = doc(&mut t, "bob", "b");
    let b = block(&mut t, &d2, None, "image");
    set_url(&mut t, &d2, &b, Some(format!("blob:{img}")));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&img), 1);
    view(&mut t, "cy", "file", json!({ "id": img }));
}

#[test]
fn a_sweep_examines_a_bounded_batch_per_call() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let ids: Vec<String> = (0..250u32)
        .map(|n| add_image(&mut t, &[&[7u8; 40][..], &n.to_be_bytes()].concat()))
        .collect();
    for id in &ids {
        image_block(&mut t, &d, id);
    }
    call(&mut t, "owner", "deleteDoc", json!({ "id": d }));
    t.advance(GRACE);
    let held = |t: &TestApp| ids.iter().filter(|i| t.blob_refs(i) > 0).count();
    assert_eq!(held(&t), 250);
    sweep(&mut t);
    assert_eq!(held(&t), 150);
    sweep(&mut t);
    sweep(&mut t);
    assert_eq!(held(&t), 0);
}

// ── files of the folder itself ───────────────────────────────────────────────

fn add_folder_file(t: &mut TestApp, who: &str, name: &str, bytes: &[u8]) -> String {
    s(&t.as_(who)
        .call_with_body("addFolderFile", json!({ "name": name }), bytes)
        .expect("added"))
}

fn folder_files(t: &mut TestApp, who: &str) -> Vec<Value> {
    view(t, who, "listFolderFiles", json!({}))
        .as_array()
        .expect("a list")
        .clone()
}

#[test]
fn a_folder_lists_its_own_files_newest_first_and_anyone_reads_them() {
    let mut t = app();
    let _older = add_folder_file(&mut t, "bob", " plan.pdf ", b"%PDF-1.7 plan");
    t.advance(1000);
    let newer = add_folder_file(&mut t, "cy", "budget.xlsx", b"PK budget");
    let listed = folder_files(&mut t, "bob");
    let names: Vec<_> = listed.iter().map(|f| s(&f["name"])).collect();
    assert_eq!(names, ["budget.xlsx", "plan.pdf"]);
    assert_eq!(listed[1]["size"], "13");
    assert_eq!(listed[1]["addedBy"], "bob");
    let can: Vec<_> = listed.iter().map(|f| f["canDelete"].clone()).collect();
    assert_eq!(can, [json!(false), json!(true)]);
    view(&mut t, "cy", "file", json!({ "id": listed[1]["file"] }));
    assert_eq!(
        t.last_stream_bytes().as_deref(),
        Some(&b"%PDF-1.7 plan"[..])
    );

    call(
        &mut t,
        "bob",
        "renameFolderFile",
        json!({ "id": newer, "name": "Budget 2027.xlsx" }),
    );
    assert_eq!(folder_files(&mut t, "bob")[0]["name"], "Budget 2027.xlsx");
}

fn add_link(t: &mut TestApp, who: &str, args: Value) -> String {
    let id = t.as_(who).call("addFolderLink", args).expect("added");
    id.as_str().unwrap().to_owned()
}

#[test]
fn a_folder_lists_links_with_its_files_and_the_same_people_change_them() {
    let mut t = app();
    let _ = add_folder_file(&mut t, "bob", "plan.pdf", b"%PDF-1.7 plan");
    t.advance(1);
    let url = "https://www.example.com:8443/a?b=c#d";
    let id = add_link(&mut t, "bob", json!({ "url": url, "name": " " }));
    let listed = folder_files(&mut t, "cy");
    let shown = &listed[0];
    assert_eq!(
        json!([
            listed.len(),
            shown["name"],
            shown["url"],
            shown["embed"],
            shown["file"],
            shown["canDelete"]
        ]),
        json!([2, "example.com:8443", url, null, "", false])
    );
    assert_eq!(listed[1]["url"], Value::Null);

    let _ = t
        .as_("cy")
        .call("renameFolderFile", json!({ "id": id, "name": "Venue" }))
        .unwrap();
    assert_eq!(folder_files(&mut t, "bob")[0]["name"], "Venue");
    let gone = json!({ "id": id });
    assert_eq!(
        code(t.as_("cy").call("deleteFolderFile", gone.clone())),
        "Forbidden"
    );
    let _ = t.as_("bob").call("deleteFolderFile", gone).unwrap();
    assert_eq!(folder_files(&mut t, "bob").len(), 1);
}

#[test]
fn a_folder_link_is_a_web_address_and_nothing_else() {
    let mut t = app();
    let long = format!("https://example.com/{}", "a".repeat(2048));
    let secret = format!("https://example.com/#show-ticket={}", "0f".repeat(24));
    for url in [
        "",
        "example.com",
        "javascript:alert(1)",
        "JavaScript:alert(1)//https://example.com",
        " https://example.com",
        "data:text/html,x",
        "file:///etc/passwd",
        "https://",
        "https:///path",
        "https://?q",
        "https://:80",
        "https://bank.example@evil.example/",
        "https://evil.example\\@bank.example",
        "https://example.com/a b",
        "https://example.com/\n",
        "https://exämple.com",
        &long,
        &secret,
    ] {
        let added = t
            .as_("bob")
            .call("addFolderLink", json!({ "url": url, "name": "" }));
        assert_eq!(code(added), "Invalid", "{url}");
    }
    let half = json!({ "url": "https://example.com", "name": "", "source": "sheets-1" });
    assert_eq!(code(t.as_("bob").call("addFolderLink", half)), "Invalid");
    assert!(folder_files(&mut t, "bob").is_empty());
}

#[test]
fn a_folder_link_shows_a_sheet_for_as_long_as_it_is_there() {
    let mut t = app();
    let url = "https://sheets.example/?open=sheets-1";
    let args = json!({ "url": url, "name": "", "source": "sheets-1", "ticket": "secret", "place": "Plans" });
    let link = add_link(&mut t, "bob", args);
    let entry = folder_files(&mut t, "cy").remove(0);
    let id = entry["embed"].as_str().unwrap().to_owned();
    assert_eq!(
        sent(&mut t),
        [(
            "sheets-1".to_owned(),
            "embedFromLink".to_owned(),
            json!({ "ticket": "secret", "embed": id, "document": "Plans" })
        )]
    );
    assert_eq!(
        json!([entry["name"], entry["shows"]]),
        json!(["sheets.example", ""])
    );
    assert!(!entry.to_string().contains("secret"));
    let _ = t
        .deliver("sheets-1", "receiveEmbed", sheet(&id, json!([["1"]])))
        .unwrap();
    let entry = folder_files(&mut t, "cy").remove(0);
    assert_eq!(entry["shows"], "sheet");
    assert_eq!(entry["name"], embed(&mut t, &id)["name"]);

    // No block shows it, and it stays: the sweep a new embed starts leaves it.
    t.advance(3 * GRACE);
    let _ = new_embed(&mut t);
    assert_eq!(embed(&mut t, &id)["state"], "live");
    assert!(sent(&mut t).is_empty());

    let _ = t
        .as_("bob")
        .call("deleteFolderFile", json!({ "id": link }))
        .unwrap();
    assert_eq!(
        sent(&mut t),
        [(
            "sheets-1".to_owned(),
            "embedGone".to_owned(),
            json!({ "embed": id })
        )]
    );
    assert_eq!(
        code(t.as_("bob").view("embed", json!({ "id": id }))),
        "NotFound"
    );
}

#[test]
fn a_folder_file_needs_a_name_and_bytes() {
    let mut t = app();
    for (name, bytes) in [
        ("  ", &b"x"[..]),
        (&"n".repeat(256), b"x"),
        ("empty.txt", b""),
    ] {
        let refused = t
            .as_("bob")
            .call_with_body("addFolderFile", json!({ "name": name }), bytes);
        assert_eq!(code(refused), "Invalid", "{name:?}");
    }
    assert!(folder_files(&mut t, "bob").is_empty());
}

#[test]
fn only_who_added_a_folder_file_or_the_moderator_deletes_it() {
    let mut t = app();
    let bobs = add_folder_file(&mut t, "bob", "a.txt", b"a");
    let bobs_other = add_folder_file(&mut t, "bob", "b.txt", b"b");
    let refused = t.as_("cy").call("deleteFolderFile", json!({ "id": bobs }));
    assert_eq!(code(refused), "Forbidden");
    call(&mut t, "bob", "deleteFolderFile", json!({ "id": bobs }));
    call(
        &mut t,
        "owner",
        "deleteFolderFile",
        json!({ "id": bobs_other }),
    );
    assert!(folder_files(&mut t, "bob").is_empty());
    let gone = t.as_("bob").call("deleteFolderFile", json!({ "id": bobs }));
    assert_eq!(code(gone), "NotFound");
}

/// The folder and a document hold the same bytes: whichever goes first, the other keeps them.
#[test]
fn bytes_a_folder_file_shares_with_a_document_stay_until_both_are_gone() {
    let mut t = app();
    let png = [b"\x89PNG\r\n\x1a\n".as_slice(), &[6; 50]].concat();
    let kept = add_folder_file(&mut t, "bob", "logo.png", &png);
    let d = doc(&mut t, "owner", "a");
    let img = add_image(&mut t, &[6; 50]);
    image_block(&mut t, &d, &img);
    assert_eq!(folder_files(&mut t, "bob")[0]["file"], json!(img));

    call(&mut t, "owner", "deleteDoc", json!({ "id": d }));
    age_and_sweep(&mut t);
    view(&mut t, "cy", "file", json!({ "id": img }));

    call(&mut t, "bob", "deleteFolderFile", json!({ "id": kept }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&img), 0);
}

// ── the person's Hyperfeed feed ──────────────────────────────────────────────

/// What was sent since the last look, as `(feed, method, input or args)`.
fn sent(t: &mut TestApp) -> Vec<(String, String, Value)> {
    t.take_xcalls()
        .into_iter()
        .map(|x| {
            let args = x.args.get("input").cloned().unwrap_or(x.args);
            (x.app, x.method, args)
        })
        .collect()
}

/// Which feeds got what, by title.
fn told(t: &mut TestApp) -> Vec<(String, String)> {
    sent(t)
        .into_iter()
        .map(|(feed, _, note)| (feed, s(&note["title"])))
        .collect()
}

fn connect(t: &mut TestApp, who: &str, team: Option<&str>) {
    let feed = format!("feed-{who}");
    let link = json!({ "feed": feed, "code": "c", "name": "Plans", "team": team });
    let _ = call(t, who, "connectFeed", link);
    let got = sent(t);
    assert_eq!(
        (got[0].0.as_str(), got[0].1.as_str()),
        (feed.as_str(), "connectApp")
    );
}

/// Answers a note as the feed does: its call, with `text` where the answer goes.
fn answer(t: &mut TestApp, who: &str, note: &Value, text: &str) -> Value {
    fn camel(name: &str) -> String {
        let mut words = name.split('_');
        let first = words.next().unwrap_or_default().to_owned();
        words.fold(first, |out, w| out + &w[..1].to_uppercase() + &w[1..])
    }
    let reply: Value = serde_json::from_str(note["reply_call"].as_str().unwrap()).unwrap();
    let args = reply["args"]
        .as_object()
        .expect("arguments")
        .iter()
        .map(|(k, v)| {
            let v = if v == "=answer" {
                json!(text)
            } else {
                v.clone()
            };
            (camel(k), v)
        })
        .collect();
    call(
        t,
        who,
        &camel(reply["method"].as_str().unwrap()),
        Value::Object(args),
    )
}

#[test]
fn a_feed_is_disconnected_here_or_by_its_owner_and_never_by_a_key() {
    let mut t = app();
    for who in ["owner", "bob"] {
        connect(&mut t, who, None);
    }
    let elsewhere = json!({ "feed": "theirs", "code": "c", "name": "x", "team": null });
    let mut key = t.api_key("key", "bob");
    assert!(key.call("connectFeed", elsewhere.clone()).is_err());
    assert!(key.call("disconnectFeed", json!({})).is_err());
    assert!(key.view("myFeed", json!({})).is_err());
    let mut other_team = elsewhere;
    other_team["team"] = json!("not-mine");
    assert_eq!(
        code(t.as_("bob").call("connectFeed", other_team)),
        "Invalid"
    );
    assert_eq!(view(&mut t, "bob", "myFeed", json!({}))["feed"], "feed-bob");

    assert_eq!(code(t.as_("bob").call("feedClosed", json!({}))), "Invalid");
    t.deliver("feed-bob", "feedClosed", json!({})).unwrap();
    assert_eq!(view(&mut t, "bob", "myFeed", json!({})), Value::Null);
    assert_eq!(
        view(&mut t, "owner", "myFeed", json!({}))["feed"],
        "feed-owner"
    );

    let _ = call(&mut t, "owner", "disconnectFeed", json!({}));
    let left = sent(&mut t);
    assert_eq!(
        (left[0].0.as_str(), left[0].1.as_str()),
        ("feed-owner", "leaveFeed")
    );
    assert_eq!(left[0].2, json!({ "off": true }));
    assert_eq!(view(&mut t, "owner", "myFeed", json!({})), Value::Null);
}

#[test]
fn a_comment_reaches_the_feeds_of_the_documents_creator_and_earlier_commenters() {
    let mut t = common::app(Org::new().members(["bob", "cy", "dee"]).teams([(
        "plans".to_owned(),
        ["owner", "bob", "cy", "dee"].map(str::to_owned).to_vec(),
    )]));
    for who in ["owner", "bob", "cy", "dee"] {
        connect(&mut t, who, Some("plans"));
    }
    let d = doc(&mut t, "bob", "Launch plan");
    let other = doc(&mut t, "dee", " ");
    let say = |t: &mut TestApp, who: &str, doc: &str, body: &str| {
        let _ = call(t, who, "addComment", json!({ "docId": doc, "body": body }));
        sent(t)
    };

    // Dee has nothing to do with this document, and nobody hears of their own.
    assert!(say(&mut t, "bob", &d, "Mine").is_empty());
    let got = say(&mut t, "cy", &d, "When?");
    assert_eq!(got.len(), 1, "{got:?}");
    let (feed, method, note) = &got[0];
    assert_eq!(
        (feed.as_str(), method.as_str()),
        ("feed-bob", "postFromApp")
    );
    assert_eq!(note["event"], "CommentAdded");
    assert_eq!(note["item_type"], "message");
    assert_eq!(note["title"], "Commented on Launch plan");
    assert_eq!(note["body"], "When?");
    assert_eq!(note["source_label"], "Plans");
    let fields: Value = serde_json::from_str(note["fields"].as_str().unwrap()).unwrap();
    assert_eq!(
        fields,
        json!({
            "from_id": "cy", "text": "When?", "where": "Plans: Launch plan", "is_dm": false, "item": d,
        })
    );

    // Bob answers from his feed: Cy, who commented before, hears it once.
    let _ = answer(&mut t, "bob", note, "Friday");
    let all = view(&mut t, "bob", "listComments", json!({ "docId": d }));
    assert!(
        all.as_array()
            .unwrap()
            .iter()
            .any(|c| c["body"] == "Friday" && c["author"] == "bob"),
        "{all}"
    );
    assert_eq!(
        told(&mut t),
        [("feed-cy".to_owned(), "Commented on Launch plan".to_owned())]
    );
    let _ = say(&mut t, "cy", &d, "Thanks");
    let mut feeds: Vec<String> = say(&mut t, "owner", &d, "Moved to Monday")
        .into_iter()
        .map(|(feed, _, _)| feed)
        .collect();
    feeds.sort();
    assert_eq!(feeds, ["feed-bob", "feed-cy"]);
    assert_eq!(
        say(&mut t, "cy", &other, "?")[0].2["title"],
        "Commented on Untitled"
    );

    // Out of the organization, or disconnected: nothing more.
    let _ = call(&mut t, "bob", "disconnectFeed", json!({}));
    t.remove_member("cy");
    let _ = sent(&mut t);
    assert!(say(&mut t, "owner", &d, "Anyone?").is_empty());
}

// ── embeds ───────────────────────────────────────────────────────────────────

/// A PNG's signature and nothing else a decoder would read, in base64.
const PNG: &str = "iVBORw0KGgoAAAA=";

fn new_embed(t: &mut TestApp) -> String {
    s(&call(t, "bob", "newEmbed", json!({})))
}

fn embed(t: &mut TestApp, id: &str) -> Value {
    view(t, "cy", "embed", json!({ "id": id }))
}

fn embed_block(t: &mut TestApp, doc: &str, id: &str) -> String {
    let b = block(t, doc, None, "embed");
    let args = json!({ "doc": doc, "block": b, "key": "embed", "value": id });
    let _ = call(t, "owner", "setAttr", args);
    b
}

fn sheet(id: &str, rows: Value) -> Value {
    json!({ "id": id, "kind": "sheet", "name": "Budget", "item": "s1", "rows": rows, "picture": null })
}

fn design(id: &str, picture: &str) -> Value {
    json!({ "id": id, "kind": "design", "name": "Plan", "item": "", "rows": [], "picture": picture })
}

/// The embeds each source was told are gone.
fn gone(t: &mut TestApp) -> Vec<(String, String)> {
    t.take_xcalls()
        .into_iter()
        .filter(|x| x.method == "embedGone")
        .map(|x| (x.app.clone(), s(&x.args["embed"])))
        .collect()
}

#[test]
fn the_first_app_to_use_an_embed_fills_it_and_everyone_in_the_folder_sees_it() {
    let mut t = app();
    let id = new_embed(&mut t);
    assert!(id.len() >= "embed-".len() + 32, "{id}");
    assert_eq!(embed(&mut t, &id)["state"], "waiting");

    let rows = json!([["Rent", "$1,200"], ["Food", "$300"]]);
    let _ = t
        .deliver("sheets-1", "receiveEmbed", sheet(&id, rows.clone()))
        .unwrap();
    let got = embed(&mut t, &id);
    assert_eq!(
        json!([
            got["state"],
            got["kind"],
            got["source"],
            got["name"],
            got["item"],
            got["rows"]
        ]),
        json!(["live", "sheet", "sheets-1", "Budget", "s1", rows])
    );

    // Another app that learned the id changes nothing and hears it is not its own.
    let _ = t
        .deliver("other", "receiveEmbed", sheet(&id, json!([["x"]])))
        .unwrap();
    let _ = t
        .deliver("other", "embedStopped", json!({ "id": id }))
        .unwrap();
    assert_eq!(embed(&mut t, &id), got);
    let _ = t
        .deliver(
            "other",
            "receiveEmbed",
            sheet("embed-unknown", json!([["x"]])),
        )
        .unwrap();
    assert_eq!(
        gone(&mut t),
        [
            ("other".to_owned(), id.clone()),
            ("other".to_owned(), "embed-unknown".to_owned())
        ]
    );
    // A person cannot stand in for the app.
    assert!(t
        .as_("bob")
        .call("receiveEmbed", sheet(&id, json!([["x"]])))
        .is_err());

    let _ = t
        .deliver("sheets-1", "embedStopped", json!({ "id": id }))
        .unwrap();
    let stopped = embed(&mut t, &id);
    assert_eq!(
        json!([stopped["state"], stopped["rows"], stopped["name"]]),
        json!(["stopped", [], "Budget"])
    );
}

fn embed_link(t: &mut TestApp, source: &str) -> String {
    let args = json!({ "source": source, "ticket": "t1", "place": "Launch plan" });
    s(&call(t, "bob", "embedLink", args))
}

#[test]
fn a_link_asks_the_app_it_names_and_only_that_app_answers() {
    let mut t = app();
    let id = embed_link(&mut t, "sheets-1");
    let asked: Vec<_> = t
        .take_xcalls()
        .into_iter()
        .map(|x| (x.app, x.method, x.args))
        .collect();
    let args = json!({ "ticket": "t1", "embed": id, "document": "Launch plan" });
    assert_eq!(
        asked,
        [("sheets-1".to_owned(), "embedFromLink".to_owned(), args)]
    );
    assert_eq!(embed(&mut t, &id)["state"], "waiting");

    // Another app that learned the id neither fills nor refuses it.
    let rows = json!([["Rent", "1200"]]);
    for (method, args) in [
        ("receiveEmbed", sheet(&id, rows.clone())),
        ("embedRefused", json!({ "id": id })),
        ("embedStopped", json!({ "id": id })),
    ] {
        let _ = t.deliver("other", method, args).unwrap();
        assert_eq!(embed(&mut t, &id)["state"], "waiting", "{method}");
    }
    let _ = t
        .deliver("sheets-1", "receiveEmbed", sheet(&id, rows))
        .unwrap();
    assert_eq!(embed(&mut t, &id)["state"], "live");
    // A late refusal does not take a view away.
    let _ = t
        .deliver("sheets-1", "embedRefused", json!({ "id": id }))
        .unwrap();
    assert_eq!(embed(&mut t, &id)["state"], "live");
}

#[test]
fn a_link_that_no_longer_works_says_so() {
    let mut t = app();
    let id = embed_link(&mut t, "sheets-1");
    let _ = t
        .deliver("sheets-1", "embedRefused", json!({ "id": id }))
        .unwrap();
    assert_eq!(embed(&mut t, &id)["state"], "refused");
    assert!(t
        .as_("bob")
        .call("embedRefused", json!({ "id": id }))
        .is_err());
    for (source, ticket) in [("", "t"), ("sheets-1", ""), ("sheets-1", &"t".repeat(129))] {
        let args = json!({ "source": source, "ticket": ticket, "place": "" });
        assert_eq!(code(t.as_("bob").call("embedLink", args)), "Invalid");
    }
}

#[test]
fn a_link_to_an_app_no_message_reaches_says_so_and_a_late_view_still_shows() {
    let mut t = app();
    let (away, asked, shown) = (
        embed_link(&mut t, "away"),
        embed_link(&mut t, "sheets-1"),
        embed_link(&mut t, "away"),
    );
    let _ = t
        .deliver("away", "receiveEmbed", sheet(&shown, json!([["1"]])))
        .unwrap();
    let failed = |method: &str| json!({ "app": "away", "method": method, "reason": "outside the organization" });
    let refused = t.as_("bob").call("onXcallFailed", failed("embedFromLink"));
    assert!(refused.is_err());
    let _ = t
        .system()
        .call("onXcallFailed", failed("embedGone"))
        .unwrap();
    assert_eq!(embed(&mut t, &away)["state"], "waiting");
    let _ = t
        .system()
        .call("onXcallFailed", failed("embedFromLink"))
        .unwrap();
    let state = |t: &mut TestApp, id: &str| embed(t, id)["state"].as_str().unwrap().to_owned();
    assert_eq!(state(&mut t, &away), "unreachable");
    assert_eq!(state(&mut t, &asked), "waiting");
    assert_eq!(state(&mut t, &shown), "live");
    let _ = t
        .deliver("away", "receiveEmbed", sheet(&away, json!([["1"]])))
        .unwrap();
    assert_eq!(state(&mut t, &away), "live");
}

#[test]
fn an_embed_refuses_what_is_not_a_small_table_or_a_png() {
    let mut t = app();
    let id = new_embed(&mut t);
    let wide = vec!["x"; 101];
    let tall = vec![vec!["x"; 50]; 41];
    let large = format!("iVBORw0KGgoA{}", "AAAA".repeat(90_000));
    for bad in [
        sheet(&id, json!([])),
        sheet(&id, json!([["a", "b"], ["c"]])),
        sheet(&id, json!([wide])),
        sheet(&id, json!(tall)),
        sheet(&id, json!([["x".repeat(257)]])),
        json!({ "id": id, "kind": "page", "name": "", "item": "", "rows": [["x"]], "picture": null }),
        design(&id, "R0lGODlhAQABAA=="),
        design(&id, "not base64"),
        design(&id, &large),
    ] {
        assert_eq!(
            code(t.deliver("app-1", "receiveEmbed", bad.clone())),
            "Invalid",
            "{bad}"
        );
    }
    assert_eq!(embed(&mut t, &id)["state"], "waiting");
}

#[test]
fn a_boards_picture_is_replaced_by_the_next_one_and_dropped_when_it_stops() {
    let mut t = app();
    let id = new_embed(&mut t);
    let _ = t
        .deliver("board", "receiveEmbed", design(&id, PNG))
        .unwrap();
    let first = s(&embed(&mut t, &id)["picture"]);
    let _ = view(&mut t, "cy", "embedPicture", json!({ "id": id }));
    assert!(t.last_stream_bytes().unwrap().starts_with(b"\x89PNG"));

    let _ = t
        .deliver("board", "receiveEmbed", design(&id, "iVBORw0KGgoBAQE="))
        .unwrap();
    let second = s(&embed(&mut t, &id)["picture"]);
    assert_eq!([t.blob_refs(&first), t.blob_refs(&second)], [0, 1]);

    let _ = t
        .deliver("board", "embedStopped", json!({ "id": id }))
        .unwrap();
    assert_eq!(t.blob_refs(&second), 0);
    assert_eq!(
        code(t.as_("cy").view("embedPicture", json!({ "id": id }))),
        "NotFound"
    );
}

#[test]
fn an_embed_goes_a_day_after_the_last_block_that_shows_it() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let other = doc(&mut t, "owner", "b");
    let (kept, dropped, never) = (new_embed(&mut t), new_embed(&mut t), new_embed(&mut t));
    for id in [&kept, &dropped] {
        let _ = t.deliver("board", "receiveEmbed", design(id, PNG)).unwrap();
    }
    let picture = s(&embed(&mut t, &dropped)["picture"]);
    let b = embed_block(&mut t, &d, &kept);
    let _copy = embed_block(&mut t, &other, &kept);
    let gone_block = embed_block(&mut t, &d, &dropped);
    let _ = call(
        &mut t,
        "owner",
        "deleteBlock",
        json!({ "doc": d, "block": b }),
    );
    let _ = call(
        &mut t,
        "owner",
        "deleteBlock",
        json!({ "doc": d, "block": gone_block }),
    );

    t.advance(GRACE - 1);
    let _ = new_embed(&mut t);
    assert_eq!(embed(&mut t, &dropped)["state"], "live");
    t.advance(1);
    let _ = new_embed(&mut t);
    assert_eq!(embed(&mut t, &kept)["state"], "live");
    for id in [&dropped, &never] {
        assert_eq!(
            code(t.as_("cy").view("embed", json!({ "id": id }))),
            "NotFound"
        );
    }
    // The same bytes under `kept`.
    assert_eq!(t.blob_refs(&picture), 1);
    assert_eq!(gone(&mut t), [("board".to_owned(), dropped)]);

    let _ = call(&mut t, "owner", "deleteDoc", json!({ "id": other }));
    t.advance(GRACE);
    let _ = new_embed(&mut t);
    assert_eq!(t.blob_refs(&picture), 0);
    assert_eq!(gone(&mut t), [("board".to_owned(), kept)]);
}

#[test]
fn undoing_a_deletion_within_a_day_keeps_the_embed() {
    let mut t = app();
    let d = doc(&mut t, "owner", "a");
    let id = new_embed(&mut t);
    let b = embed_block(&mut t, &d, &id);
    let _ = call(
        &mut t,
        "owner",
        "deleteBlock",
        json!({ "doc": d, "block": b }),
    );
    let _ = call(
        &mut t,
        "owner",
        "moveBlock",
        json!({ "doc": d, "block": b, "after": null }),
    );
    t.advance(GRACE);
    let _ = new_embed(&mut t);
    assert_eq!(embed(&mut t, &id)["state"], "waiting");
}
