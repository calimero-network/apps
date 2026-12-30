//! The board on core's real wasmtime engine (`TestApp`): v1's `TestHost` tests
//! method for method, v1's merge and forged-write tests as what they become
//! under one log and method checks, and the access, wire and fuel checks v1
//! could not express.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// The owner (the board's creator, so its owner and only admin), members `bob`
/// and `cy`, an org admin `ada`, and a guest, `gus`.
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

fn names(t: &TestApp, who: &str) -> Vec<String> {
    t.events_for(who).into_iter().map(|(n, _)| n).collect()
}

fn element(id: &str, layer: u32) -> Value {
    json!({
        "id": id,
        "data": { "kind": "rect" },
        "x": 0, "y": 0, "width": 10, "height": 10, "rotation": 0,
        "fill": "#fff", "stroke": "#000", "strokeWidth": 1, "opacity": 100,
        "layerIndex": layer,
        "createdBy": "creator",
        "createdAt": 1, "updatedAt": 1,
        "shadowColor": null, "shadowOffsetX": null, "shadowOffsetY": null, "shadowBlur": null,
        "label": null
    })
}

fn add(t: &mut TestApp, who: &str, id: &str, layer: u32) {
    call(
        t,
        who,
        "addElement",
        json!({ "element": element(id, layer) }),
    );
}

fn seed(t: &mut TestApp, ids: &[&str]) {
    for (i, id) in ids.iter().enumerate() {
        add(t, "owner", id, i as u32);
    }
}

fn elements(t: &mut TestApp) -> Vec<Value> {
    view(t, "owner", "getElements", json!({}))
        .as_array()
        .expect("a list")
        .clone()
}

/// `(id, layerIndex)` in the order `getElements` answers: paint order.
fn order(t: &mut TestApp) -> Vec<(String, u64)> {
    elements(t)
        .iter()
        .map(|e| {
            (
                e["id"].as_str().expect("id").to_owned(),
                e["layerIndex"].as_u64().expect("layer"),
            )
        })
        .collect()
}

fn ids(t: &mut TestApp) -> Vec<String> {
    order(t).into_iter().map(|(id, _)| id).collect()
}

fn role(t: &mut TestApp, of: &str) -> String {
    view(t, "owner", "getRole", json!({ "member": of }))
        .as_str()
        .expect("a role")
        .to_owned()
}

// ── board and roles ──────────────────────────────────────────────────────────

#[test]
fn the_creator_is_owner_and_admin_and_can_edit() {
    let mut t = app();
    assert_eq!(view(&mut t, "owner", "myRole", json!({})), json!("admin"));
    assert_eq!(view(&mut t, "owner", "canEdit", json!({})), json!(true));
    assert_eq!(
        view(&mut t, "bob", "getBoard", json!({})),
        json!({ "name": "", "description": "", "elementCount": 0, "memberCount": 0, "owner": "owner" })
    );
}

#[test]
fn only_the_owner_renames_the_board() {
    let mut t = app();
    call(
        &mut t,
        "owner",
        "updateBoard",
        json!({ "name": "Landing page", "description": "v2" }),
    );
    assert_eq!(
        code(t.as_("ada").call(
            "updateBoard",
            json!({ "name": "Hijacked", "description": null })
        )),
        "Forbidden"
    );
    call(
        &mut t,
        "owner",
        "updateBoard",
        json!({ "name": null, "description": "kept name" }),
    );
    let board = view(&mut t, "bob", "getBoard", json!({}));
    assert_eq!(board["name"], json!("Landing page"));
    assert_eq!(board["description"], json!("kept name"));
    assert_eq!(names(&t, "bob"), ["BoardUpdated", "BoardUpdated"]);
}

#[test]
fn a_viewer_cannot_edit_and_an_editor_can() {
    let mut t = app();
    call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "bob", "avatar": null, "timestamp": "1" }),
    );
    assert_eq!(role(&mut t, "bob"), "viewer");
    assert_eq!(view(&mut t, "bob", "canEdit", json!({})), json!(false));
    assert_eq!(
        code(
            t.as_("bob")
                .call("addElement", json!({ "element": element("e1", 0) }))
        ),
        "Forbidden"
    );
    assert!(elements(&mut t).is_empty());

    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    assert_eq!(role(&mut t, "bob"), "editor");
    add(&mut t, "bob", "e1", 0);
    assert_eq!(ids(&mut t), ["e1"]);

    call(&mut t, "owner", "revokeEditor", json!({ "member": "bob" }));
    assert_eq!(
        code(t.as_("bob").call("deleteElement", json!({ "id": "e1" }))),
        "Forbidden"
    );
    assert_eq!(ids(&mut t), ["e1"]);
}

/// v1's "team Admin implies canvas edit", which its web client granted board by
/// board, is the contract's own rule now.
#[test]
fn an_org_admin_edits_without_a_grant_but_does_not_administer() {
    let mut t = app();
    assert_eq!(role(&mut t, "ada"), "editor");
    add(&mut t, "ada", "a", 0);
    assert_eq!(
        code(t.as_("ada").call("grantEditor", json!({ "member": "bob" }))),
        "Forbidden"
    );
    assert_eq!(
        code(t.as_("ada").call("clearElements", json!({}))),
        "Forbidden"
    );
    // Revoking an explicit grant leaves an org admin's editing alone.
    call(&mut t, "owner", "revokeEditor", json!({ "member": "ada" }));
    assert_eq!(role(&mut t, "ada"), "editor");
}

/// A grant names an account of the org, joined to the board or not; a guest
/// can be made an editor too.
#[test]
fn a_grant_names_an_account_of_the_org() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "cy" }));
    assert_eq!(role(&mut t, "cy"), "editor");
    call(&mut t, "owner", "grantEditor", json!({ "member": "gus" }));
    add(&mut t, "gus", "g", 0);
    assert_eq!(
        code(
            t.as_("owner")
                .call("grantEditor", json!({ "member": "mallory" }))
        ),
        "Invalid"
    );
    assert_eq!(role(&mut t, "mallory"), "viewer");
    assert_eq!(role(&mut t, "not an account"), "viewer");
}

#[test]
fn only_an_admin_grants_or_revokes() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    for method in ["grantEditor", "revokeEditor"] {
        assert_eq!(
            code(t.as_("bob").call(method, json!({ "member": "cy" }))),
            "Forbidden",
            "{method}"
        );
    }
}

#[test]
fn list_roles_carries_the_account_twice() {
    let mut t = app();
    for who in ["owner", "bob"] {
        call(
            &mut t,
            who,
            "join",
            json!({ "username": who, "avatar": null, "timestamp": "1" }),
        );
    }
    assert_eq!(
        view(&mut t, "cy", "listRoles", json!({})),
        json!([
            { "member": "bob", "role": "viewer", "account": "bob" },
            { "member": "owner", "role": "admin", "account": "owner" },
        ])
    );
}

#[test]
fn a_transfer_moves_ownership_and_admin() {
    let mut t = app();
    assert_eq!(
        code(
            t.as_("owner")
                .call("transferOwnership", json!({ "newOwner": "mallory" }))
        ),
        "Invalid"
    );
    call(
        &mut t,
        "owner",
        "transferOwnership",
        json!({ "newOwner": "bob" }),
    );
    assert_eq!(role(&mut t, "bob"), "admin");
    // No longer a board admin; still an editor, as the org's owner.
    assert_eq!(role(&mut t, "owner"), "editor");
    assert_eq!(
        view(&mut t, "cy", "getBoard", json!({}))["owner"],
        json!("bob")
    );
    // The former owner lost every admin power, the new one has them all.
    assert_eq!(
        code(
            t.as_("owner")
                .call("updateBoard", json!({ "name": "x", "description": null }))
        ),
        "Forbidden"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("grantEditor", json!({ "member": "cy" }))
        ),
        "Forbidden"
    );
    call(&mut t, "bob", "grantEditor", json!({ "member": "cy" }));
    call(
        &mut t,
        "bob",
        "updateBoard",
        json!({ "name": "Bob's", "description": null }),
    );
    assert_eq!(
        t.events_for("cy")[0],
        ("OwnerTransferred".to_owned(), json!({ "member": "bob" }))
    );
}

// ── members ──────────────────────────────────────────────────────────────────

#[test]
fn join_is_the_callers_own_and_happens_once() {
    let mut t = app();
    call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "Bob", "avatar": "https://a/b.png", "timestamp": "100" }),
    );
    call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "again", "avatar": null, "timestamp": "200" }),
    );
    assert_eq!(
        view(&mut t, "cy", "getMembers", json!({})),
        json!([{ "id": "bob", "username": "Bob", "avatar": "https://a/b.png", "joinedAt": 100, "usernameUpdatedAt": 100 }])
    );
    assert_eq!(names(&t, "cy"), ["MemberJoined"]);
    assert_eq!(
        view(&mut t, "cy", "getBoard", json!({}))["memberCount"],
        json!(1)
    );
}

/// The later rename wins (one log orders them); nobody renames anyone else,
/// and a rename before joining does nothing.
#[test]
fn a_rename_is_the_callers_own() {
    let mut t = app();
    call(
        &mut t,
        "cy",
        "updateMemberUsername",
        json!({ "username": "ghost", "timestamp": "5" }),
    );
    assert_eq!(view(&mut t, "cy", "getMembers", json!({})), json!([]));
    call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "old", "avatar": null, "timestamp": "100" }),
    );
    call(
        &mut t,
        "bob",
        "updateMemberUsername",
        json!({ "username": "new", "timestamp": "200" }),
    );
    let members = view(&mut t, "cy", "getMembers", json!({}));
    assert_eq!(members[0]["username"], json!("new"));
    assert_eq!(members[0]["joinedAt"], json!(100));
    assert_eq!(members[0]["usernameUpdatedAt"], json!(200));
    assert_eq!(names(&t, "cy"), ["MemberJoined", "MemberUsernameUpdated"]);
}

// ── elements ─────────────────────────────────────────────────────────────────

/// v1's element JSON exactly, numbers included: every kind round-trips.
#[test]
fn every_element_kind_round_trips() {
    let mut t = app();
    let (img, svg) = (upload(&mut t, b"png bytes"), upload(&mut t, b"<svg/>"));
    let kinds = [
        json!({ "kind": "rect" }),
        json!({ "kind": "circle" }),
        json!({ "kind": "line", "points": "0,0 10,10" }),
        json!({ "kind": "line" }),
        json!({ "kind": "arrow", "points": "0,0 5,5" }),
        json!({ "kind": "path", "points": "M 0 0 L 40 40 Z" }),
        json!({ "kind": "text", "content": "Hi", "fontSize": 24, "fontFamily": "sans-serif", "bold": true, "italic": false, "text_align": "center", "vertical_align": "top" }),
        json!({ "kind": "text", "content": "", "fontSize": 12, "fontFamily": "serif", "bold": false, "italic": true }),
        json!({ "kind": "image", "naturalWidth": 800, "naturalHeight": 600, "blobId": img }),
        json!({ "kind": "svg", "naturalWidth": 10, "naturalHeight": 20, "blobId": svg }),
    ];
    for (i, data) in kinds.iter().enumerate() {
        let mut el = element(&format!("e{i}"), i as u32);
        el["data"] = data.clone();
        el["x"] = json!(-40);
        el["createdAt"] = json!(1_727_000_000_000_u64);
        el["updatedAt"] = json!(1_727_000_000_000_u64);
        el["label"] = json!("topbar/logo\u{1f}b=sticky");
        el["shadowColor"] = json!("rgba(0,0,0,0.3)");
        el["shadowOffsetY"] = json!(4);
        el["shadowBlur"] = json!(12);
        el["cornerRadius"] = json!(0);
        call(&mut t, "owner", "addElement", json!({ "element": el }));
        let mut expected = el.clone();
        expected["createdBy"] = json!("owner");
        let got = view(
            &mut t,
            "bob",
            "getElement",
            json!({ "id": format!("e{i}") }),
        );
        assert_eq!(got, expected, "{data}");
    }
    assert_eq!(
        view(&mut t, "bob", "getElement", json!({ "id": "nope" })),
        Value::Null
    );
}

#[test]
fn created_by_is_the_caller_and_survives_a_replace() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    add(&mut t, "bob", "a", 0);
    add(&mut t, "owner", "a", 3);
    let a = view(&mut t, "cy", "getElement", json!({ "id": "a" }));
    assert_eq!(a["createdBy"], json!("bob"));
    assert_eq!(a["layerIndex"], json!(3));
    // A replace leaves one paint-order entry, not two.
    assert_eq!(order(&mut t), [("a".to_owned(), 3)]);
}

#[test]
fn update_element_patches_only_what_it_is_given() {
    let mut t = app();
    seed(&mut t, &["a"]);
    call(
        &mut t,
        "owner",
        "updateElement",
        json!({
            "id": "a", "x": "300", "y": null, "width": null, "height": 50, "rotation": null,
            "fill": "#22c55e", "stroke": null, "strokeWidth": null, "opacity": null,
            "cornerRadius": 8, "updatedAt": "99"
        }),
    );
    let a = view(&mut t, "owner", "getElement", json!({ "id": "a" }));
    assert_eq!(
        (&a["x"], &a["y"], &a["height"], &a["width"]),
        (&json!(300), &json!(0), &json!(50), &json!(10))
    );
    assert_eq!(a["fill"], json!("#22c55e"));
    assert_eq!(a["cornerRadius"], json!(8));
    assert_eq!(a["updatedAt"], json!(99));
    // Zero is a real corner radius, not "unset".
    call(
        &mut t,
        "owner",
        "updateElements",
        json!({ "patches": [{ "id": "a", "corner_radius": 0 }], "updatedAt": "100" }),
    );
    assert_eq!(
        view(&mut t, "owner", "getElement", json!({ "id": "a" }))["cornerRadius"],
        json!(0)
    );
    // An unknown id writes and emits nothing.
    let before = t.events_for("bob").len();
    call(
        &mut t,
        "owner",
        "updateElement",
        json!({ "id": "nope", "x": "1", "updatedAt": "1" }),
    );
    assert_eq!(t.events_for("bob").len(), before);
}

#[test]
fn text_style_shadow_and_label_updates() {
    let mut t = app();
    let mut text = element("t", 0);
    text["data"] = json!({ "kind": "text", "content": "Hello", "fontSize": 24, "fontFamily": "sans-serif", "bold": false, "italic": false });
    call(&mut t, "owner", "addElement", json!({ "element": text }));
    call(
        &mut t,
        "owner",
        "updateTextStyle",
        json!({
            "id": "t", "content": "Hello there", "fontFamily": null, "fontSize": 32, "bold": true,
            "italic": null, "textAlign": "center", "verticalAlign": null, "updatedAt": "5"
        }),
    );
    call(
        &mut t,
        "owner",
        "updateShadow",
        json!({ "id": "t", "shadowColor": "#000", "shadowOffsetX": 1, "shadowOffsetY": 2, "shadowBlur": 3, "updatedAt": "6" }),
    );
    call(
        &mut t,
        "owner",
        "updateElementLabel",
        json!({ "id": "t", "label": "screen/01 Sign in", "updatedAt": "7" }),
    );
    let got = view(&mut t, "owner", "getElement", json!({ "id": "t" }));
    assert_eq!(
        got["data"],
        json!({ "kind": "text", "content": "Hello there", "fontSize": 32, "fontFamily": "sans-serif", "bold": true, "italic": false, "text_align": "center" })
    );
    assert_eq!(
        (
            &got["shadowColor"],
            &got["shadowOffsetX"],
            &got["shadowBlur"]
        ),
        (&json!("#000"), &json!(1), &json!(3))
    );
    assert_eq!(got["label"], json!("screen/01 Sign in"));
    assert_eq!(got["updatedAt"], json!(7));
    // All four null removes the shadow; a null label clears it.
    call(
        &mut t,
        "owner",
        "updateShadow",
        json!({ "id": "t", "shadowColor": null, "shadowOffsetX": null, "shadowOffsetY": null, "shadowBlur": null, "updatedAt": "8" }),
    );
    call(
        &mut t,
        "owner",
        "updateElementLabel",
        json!({ "id": "t", "label": null, "updatedAt": "9" }),
    );
    let got = view(&mut t, "owner", "getElement", json!({ "id": "t" }));
    assert_eq!(got["shadowColor"], Value::Null);
    assert_eq!(got["label"], Value::Null);
    assert_eq!(
        names(&t, "bob"),
        [
            "ElementAdded",
            "ElementUpdated",
            "ElementUpdated",
            "ElementUpdated",
            "ElementUpdated",
            "ElementUpdated"
        ]
    );
}

// ── batches ──────────────────────────────────────────────────────────────────

fn many(n: usize) -> Vec<Value> {
    (0..n)
        .map(|i| element(&format!("id{i:04}"), i as u32))
        .collect()
}

#[test]
fn each_batch_is_one_call_and_one_event() {
    let mut t = app();
    let added = call(
        &mut t,
        "owner",
        "addElements",
        json!({ "elements": many(3) }),
    );
    assert_eq!(added, json!(["id0000", "id0001", "id0002"]));
    call(
        &mut t,
        "owner",
        "updateElements",
        json!({ "patches": [{ "id": "id0000", "fill": "#123456" }, { "id": "nope", "fill": "#000" }], "updatedAt": "5" }),
    );
    call(
        &mut t,
        "owner",
        "updateElementLabels",
        json!({ "labels": [{ "id": "id0001", "label": "batch-label" }, { "id": "nope", "label": null }], "updatedAt": "6" }),
    );
    let read = view(
        &mut t,
        "owner",
        "getElementsByIds",
        json!({ "ids": ["id0001", "nope", "id0000"] }),
    );
    assert_eq!(read[0]["label"], json!("batch-label"));
    assert_eq!(read[1]["fill"], json!("#123456"));
    assert_eq!(read.as_array().map(Vec::len), Some(2));
    call(
        &mut t,
        "owner",
        "deleteElements",
        json!({ "ids": ["id0000", "id0002", "gone"] }),
    );
    assert_eq!(ids(&mut t), ["id0001"]);
    assert_eq!(
        t.events_for("bob"),
        [
            (
                "ElementsAdded".to_owned(),
                json!({ "ids": ["id0000", "id0001", "id0002"] })
            ),
            ("ElementsUpdated".to_owned(), json!({ "ids": ["id0000"] })),
            ("ElementsUpdated".to_owned(), json!({ "ids": ["id0001"] })),
            (
                "ElementsDeleted".to_owned(),
                json!({ "ids": ["id0000", "id0002", "gone"] })
            ),
        ]
    );
}

#[test]
fn a_batch_over_the_cap_is_refused_whole_and_empty_ones_do_nothing() {
    let mut t = app();
    assert_eq!(
        code(
            t.as_("owner")
                .call("addElements", json!({ "elements": many(201) }))
        ),
        "Invalid"
    );
    assert!(elements(&mut t).is_empty());
    call(&mut t, "owner", "addElements", json!({ "elements": [] }));
    call(&mut t, "owner", "deleteElements", json!({ "ids": [] }));
    call(
        &mut t,
        "owner",
        "updateElements",
        json!({ "patches": [], "updatedAt": "1" }),
    );
    assert!(names(&t, "bob").is_empty());
    for (method, args) in [
        ("addElements", json!({ "elements": [element("a", 0)] })),
        ("updateElements", json!({ "patches": [], "updatedAt": "1" })),
        (
            "updateElementLabels",
            json!({ "labels": [], "updatedAt": "1" }),
        ),
        ("deleteElements", json!({ "ids": [] })),
    ] {
        assert_eq!(
            code(t.as_("bob").call(method, args)),
            "Forbidden",
            "{method}"
        );
    }
}

/// The largest batch fits one call, and a whole page of the canvas one read.
#[test]
fn the_largest_batch_and_a_full_page_fit_within_fuel() {
    let mut t = app();
    for chunk in 0..5 {
        let batch: Vec<Value> = (0..200)
            .map(|i| {
                element(
                    &format!("id{:04}", chunk * 200 + i),
                    (chunk * 200 + i) as u32,
                )
            })
            .collect();
        call(&mut t, "owner", "addElements", json!({ "elements": batch }));
    }
    let page = view(&mut t, "owner", "getElements", json!({}));
    assert_eq!(page.as_array().map(Vec::len), Some(1000));
    let first = view(
        &mut t,
        "owner",
        "getElementsPage",
        json!({ "cursor": null, "limit": 0 }),
    );
    assert_eq!(first["items"].as_array().map(Vec::len), Some(500));
    let second = view(
        &mut t,
        "owner",
        "getElementsPage",
        json!({ "cursor": first["nextCursor"], "limit": 500 }),
    );
    assert_eq!(second["items"][0]["id"], json!("id0500"));
    assert_eq!(second["nextCursor"], Value::Null);
    // Moving one layer on a 1,000-element board reads the order and writes two.
    call(
        &mut t,
        "owner",
        "setLayerIndex",
        json!({ "id": "id0500", "index": 501, "updatedAt": "2" }),
    );
    let ids: Vec<String> = (0..200).map(|i| format!("id{i:04}")).collect();
    call(&mut t, "owner", "deleteElements", json!({ "ids": ids }));
    assert_eq!(
        view(&mut t, "owner", "getBoard", json!({}))["elementCount"],
        json!(800)
    );
}

// ── layers ───────────────────────────────────────────────────────────────────

#[test]
fn set_layer_index_moves_one_step_without_duplicates() {
    let mut t = app();
    seed(&mut t, &["a", "b", "c"]);
    call(
        &mut t,
        "owner",
        "setLayerIndex",
        json!({ "id": "b", "index": 2, "updatedAt": "99" }),
    );
    let got = order(&mut t);
    let ids: Vec<&str> = got.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(ids, ["a", "c", "b"], "one step up");
    let mut layers: Vec<u64> = got.iter().map(|(_, l)| *l).collect();
    layers.dedup();
    assert_eq!(layers.len(), 3, "no two elements share an index");
    assert_eq!(
        view(&mut t, "owner", "getElement", json!({ "id": "b" }))["updatedAt"],
        json!(99)
    );
}

#[test]
fn set_layer_index_clamps_ignores_unknown_ids_and_no_ops() {
    let mut t = app();
    seed(&mut t, &["a", "b"]);
    call(
        &mut t,
        "owner",
        "setLayerIndex",
        json!({ "id": "a", "index": 99, "updatedAt": "1" }),
    );
    assert_eq!(ids(&mut t), ["b", "a"]);
    let before = t.events_for("bob").len();
    for (id, index) in [("nope", 0), ("b", 0)] {
        call(
            &mut t,
            "owner",
            "setLayerIndex",
            json!({ "id": id, "index": index, "updatedAt": "1" }),
        );
    }
    assert_eq!(ids(&mut t), ["b", "a"]);
    assert_eq!(t.events_for("bob").len(), before);
    assert_eq!(
        code(t.as_("bob").call(
            "setLayerIndex",
            json!({ "id": "a", "index": 0, "updatedAt": "1" })
        )),
        "Forbidden"
    );
}

#[test]
fn front_and_back_move_only_that_element_when_there_is_room() {
    let mut t = app();
    for (id, layer) in [("a", 5), ("b", 6), ("c", 7)] {
        add(&mut t, "owner", id, layer);
    }
    call(&mut t, "owner", "sendToBack", json!({ "id": "c" }));
    assert_eq!(
        order(&mut t),
        [
            ("c".to_owned(), 4),
            ("a".to_owned(), 5),
            ("b".to_owned(), 6)
        ]
    );
    call(&mut t, "owner", "bringToFront", json!({ "id": "c" }));
    assert_eq!(
        order(&mut t),
        [
            ("a".to_owned(), 5),
            ("b".to_owned(), 6),
            ("c".to_owned(), 7)
        ]
    );
}

#[test]
fn send_to_back_on_a_dense_board_keeps_order() {
    let mut t = app();
    seed(&mut t, &["a", "b", "c"]);
    call(&mut t, "owner", "sendToBack", json!({ "id": "c" }));
    assert_eq!(ids(&mut t), ["c", "a", "b"]);
}

#[test]
fn front_and_back_with_an_unknown_id_write_and_emit_nothing() {
    let mut t = app();
    seed(&mut t, &["a", "b"]);
    let before = t.events_for("bob").len();
    call(&mut t, "owner", "sendToBack", json!({ "id": "gone" }));
    call(&mut t, "owner", "bringToFront", json!({ "id": "gone" }));
    assert_eq!(order(&mut t), [("a".to_owned(), 0), ("b".to_owned(), 1)]);
    assert_eq!(t.events_for("bob").len(), before);
}

#[test]
fn deleting_and_clearing_keep_the_paint_order_in_step() {
    let mut t = app();
    seed(&mut t, &["a", "b", "c"]);
    call(&mut t, "owner", "deleteElement", json!({ "id": "b" }));
    call(&mut t, "owner", "deleteElement", json!({ "id": "gone" }));
    assert_eq!(ids(&mut t), ["a", "c"]);
    assert_eq!(
        code(t.as_("ada").call("clearElements", json!({}))),
        "Forbidden"
    );
    call(&mut t, "owner", "clearElements", json!({}));
    assert!(elements(&mut t).is_empty());
    add(&mut t, "owner", "z", 0);
    assert_eq!(ids(&mut t), ["z"]);
    assert_eq!(
        names(&t, "bob"),
        [
            "ElementAdded",
            "ElementAdded",
            "ElementAdded",
            "ElementDeleted",
            "ElementDeleted",
            "LayerReordered",
            "ElementAdded"
        ]
    );
}

// ── comments ─────────────────────────────────────────────────────────────────

fn comment(t: &mut TestApp, who: &str, id: &str) {
    call(
        t,
        who,
        "addComment",
        json!({ "id": id, "x": "120", "y": "-90", "content": "Bigger logo?", "createdAt": "40" }),
    );
}

fn reply(t: &mut TestApp, who: &str, comment_id: &str, id: &str, at: u64) {
    call(
        t,
        who,
        "addReply",
        json!({ "commentId": comment_id, "replyId": id, "content": id, "createdAt": at.to_string() }),
    );
}

#[test]
fn a_reply_past_the_first_thousand_can_be_deleted() {
    let mut t = app();
    comment(&mut t, "owner", "c1");
    for i in 0..1000u64 {
        reply(&mut t, "owner", "c1", &format!("r{i:04}"), i + 1);
    }
    reply(&mut t, "owner", "c1", "late", 5000);
    let before = t.events_for("cy").len();
    call(
        &mut t,
        "owner",
        "deleteReply",
        json!({ "commentId": "c1", "replyId": "late" }),
    );
    assert_eq!(t.events_for("cy").len(), before + 1, "no CommentUpdated");
    // With one early reply gone the thread fits a page: "late" must not be in it.
    call(
        &mut t,
        "owner",
        "deleteReply",
        json!({ "commentId": "c1", "replyId": "r0000" }),
    );
    let replies = view(&mut t, "cy", "getComments", json!({}))[0]["replies"].clone();
    let ids: Vec<&str> = replies
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), 999);
    assert_eq!(ids.last(), Some(&"r0999"));
}

#[test]
fn a_comment_and_its_thread() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    comment(&mut t, "bob", "c1");
    // Both replies posted "at once" survive, in time order.
    reply(&mut t, "owner", "c1", "r2", 60);
    reply(&mut t, "bob", "c1", "r1", 50);
    let missing =
        json!({ "commentId": "missing", "replyId": "r3", "content": "x", "createdAt": "70" });
    assert_eq!(code(t.as_("bob").call("addReply", missing)), "Invalid");
    assert_eq!(
        view(&mut t, "cy", "getComments", json!({})),
        json!([{
            "id": "c1", "x": 120, "y": -90, "content": "Bigger logo?", "author": "bob", "createdAt": 40,
            "replies": [
                { "id": "r1", "content": "r1", "author": "bob", "createdAt": 50 },
                { "id": "r2", "content": "r2", "author": "owner", "createdAt": 60 },
            ]
        }])
    );
    call(
        &mut t,
        "owner",
        "deleteReply",
        json!({ "commentId": "c1", "replyId": "r1" }),
    );
    let before = t.events_for("cy").len();
    call(
        &mut t,
        "owner",
        "deleteReply",
        json!({ "commentId": "c1", "replyId": "r1" }),
    );
    assert_eq!(t.events_for("cy").len(), before);
    assert_eq!(
        view(&mut t, "cy", "getComments", json!({}))[0]["replies"],
        json!([{ "id": "r2", "content": "r2", "author": "owner", "createdAt": 60 }])
    );
    // Replacing a comment keeps its thread; deleting it takes the thread too.
    comment(&mut t, "owner", "c1");
    assert_eq!(
        view(&mut t, "cy", "getComments", json!({}))[0]["replies"]
            .as_array()
            .map(Vec::len),
        Some(1)
    );
    call(&mut t, "owner", "deleteComment", json!({ "id": "c1" }));
    comment(&mut t, "owner", "c1");
    assert_eq!(
        view(&mut t, "cy", "getComments", json!({}))[0]["replies"],
        json!([])
    );
    assert_eq!(
        names(&t, "cy"),
        [
            "RoleUpdated",
            "CommentAdded",
            "CommentUpdated",
            "CommentUpdated",
            "CommentUpdated",
            "CommentAdded",
            "CommentDeleted",
            "CommentAdded"
        ]
    );
}

#[test]
fn viewers_cannot_comment_and_only_an_admin_clears() {
    let mut t = app();
    comment(&mut t, "owner", "c1");
    reply(&mut t, "owner", "c1", "r1", 1);
    for (method, args) in [
        (
            "addComment",
            json!({ "id": "c2", "x": "0", "y": "0", "content": "x", "createdAt": "1" }),
        ),
        (
            "addReply",
            json!({ "commentId": "c1", "replyId": "r", "content": "x", "createdAt": "1" }),
        ),
        ("deleteReply", json!({ "commentId": "c1", "replyId": "r1" })),
        ("deleteComment", json!({ "id": "c1" })),
        ("clearComments", json!({})),
    ] {
        assert_eq!(
            code(t.as_("bob").call(method, args)),
            "Forbidden",
            "{method}"
        );
    }
    call(&mut t, "owner", "clearComments", json!({}));
    assert_eq!(view(&mut t, "bob", "getComments", json!({})), json!([]));
}

// ── pointers ─────────────────────────────────────────────────────────────────

/// One pointer per account (v1: per device); anyone who reaches the board,
/// viewers and guests included, moves their own.
#[test]
fn a_pointer_belongs_to_whoever_moved_it() {
    let mut t = app();
    call(
        &mut t,
        "gus",
        "updateCursor",
        json!({ "x": "1", "y": "2", "updatedAt": "10" }),
    );
    call(
        &mut t,
        "gus",
        "updateCursor",
        json!({ "x": "-5", "y": "6", "updatedAt": "11" }),
    );
    call(
        &mut t,
        "bob",
        "updateCursor",
        json!({ "x": "0", "y": "0", "updatedAt": "12" }),
    );
    assert_eq!(
        view(&mut t, "cy", "getCursors", json!({})),
        json!([
            { "identity": "bob", "account": "bob", "x": 0, "y": 0, "updatedAt": 12 },
            { "identity": "gus", "account": "gus", "x": -5, "y": 6, "updatedAt": 11 },
        ])
    );
    assert_eq!(
        t.events_for("cy")[0],
        ("CursorMoved".to_owned(), json!({ "identity": "gus" }))
    );
}

// ── access and the wire ──────────────────────────────────────────────────────

/// The org decides who reaches the board; anonymous callers and outsiders are
/// refused before the app runs.
#[test]
fn who_reaches_the_board() {
    let mut t = app();
    seed(&mut t, &["a"]);
    assert_eq!(elements(&mut t).len(), 1);
    assert_eq!(
        view(&mut t, "gus", "getElements", json!({}))
            .as_array()
            .map(Vec::len),
        Some(1)
    );
    for (method, args) in [("getElements", json!({})), ("getBoard", json!({}))] {
        assert_eq!(
            t.anonymous().view(method, args.clone()),
            Err(Failure::Refused {
                status: 401,
                code: "UNAUTHENTICATED".to_owned()
            })
        );
        assert_eq!(
            t.as_("mallory").view(method, args),
            Err(Failure::Refused {
                status: 404,
                code: "NOT_FOUND".to_owned()
            })
        );
    }
    t.remove_member("bob");
    assert_eq!(
        t.as_("bob").call(
            "join",
            json!({ "username": "b", "avatar": null, "timestamp": "1" })
        ),
        Err(Failure::Refused {
            status: 404,
            code: "NOT_FOUND".to_owned()
        })
    );
}

#[test]
fn malformed_arguments_are_refused_before_anything_is_written() {
    let mut t = app();
    for args in [
        json!({ "element": { "id": "a" } }),
        json!({ "element": element("a", 0), "extra": 1 }),
        json!({ "element": { "id": "a", "data": { "kind": "hexagon" } } }),
    ] {
        assert_eq!(
            code(t.as_("owner").call("addElement", args.clone())),
            "BadArgs",
            "{args}"
        );
    }
    // A 64-bit argument is a decimal string, as v1's number is not.
    assert_eq!(
        code(t.as_("owner").call(
            "join",
            json!({ "username": "o", "avatar": null, "timestamp": 1 })
        )),
        "BadArgs"
    );
    assert!(elements(&mut t).is_empty());
    assert!(names(&t, "bob").is_empty());
}

/// v1's snake_case names are not methods any more; a write is not a view.
#[test]
fn methods_are_reached_by_their_camel_case_names() {
    let mut t = app();
    assert_eq!(
        code(t.as_("owner").view("get_elements", json!({}))),
        "UnknownMethod"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .view("addElement", json!({ "element": element("a", 0) }))
        ),
        "NotAView"
    );
    t.as_("owner")
        .call("getBoard", json!({}))
        .expect("a view as a call");
}

// ── blobs ────────────────────────────────────────────────────────────────────

/// An image goes up as a call's byte body; the board keeps it and any member
/// reads it back as a stream. Only editors upload.
#[test]
fn an_image_is_uploaded_as_a_body_and_streamed_back() {
    let mut t = app();
    let png = vec![0x89_u8, b'P', b'N', b'G', 1, 2, 3];
    let id = t
        .as_("owner")
        .call_with_body("uploadBlob", json!({}), &png)
        .expect("kept");
    let id = id.as_str().expect("an id").to_owned();
    assert_eq!(id.len(), 64);
    assert_eq!(t.blob_refs(&id), 1);

    // An org admin edits; a plain member and a guest view only.
    t.as_("ada")
        .call_with_body("uploadBlob", json!({}), &[7, 7])
        .expect("an org admin uploads");
    assert_eq!(
        code(t.as_("bob").call_with_body("uploadBlob", json!({}), &[1])),
        "Forbidden"
    );
    assert_eq!(
        code(t.as_("gus").call_with_body("uploadBlob", json!({}), &[1])),
        "Forbidden"
    );
    // The bytes come only as a body.
    assert!(t.as_("owner").call("uploadBlob", json!({})).is_err());

    t.as_("bob")
        .view("blob", json!({ "id": id }))
        .expect("streamed");
    assert_eq!(t.last_stream_bytes(), Some(png));
    assert_eq!(
        code(t.as_("bob").view("blob", json!({ "id": "ef".repeat(32) }))),
        "Invalid"
    );
}

fn upload(t: &mut TestApp, bytes: &[u8]) -> String {
    let id = t
        .as_("owner")
        .call_with_body("uploadBlob", json!({}), bytes)
        .expect("kept");
    id.as_str().expect("an id").to_owned()
}

fn image(id: &str, layer: u32, blob: &str) -> Value {
    let mut el = element(id, layer);
    el["data"] = json!({ "kind": "image", "naturalWidth": 1, "naturalHeight": 1, "blobId": blob });
    el
}

fn put(t: &mut TestApp, el: Value) {
    call(t, "owner", "addElement", json!({ "element": el }));
}

/// The grace an unused file keeps, matching `RELEASE_GRACE_MS`.
const GRACE: u64 = 24 * 60 * 60 * 1000;

/// Runs a sweep by uploading some bytes no test looks at.
fn sweep(t: &mut TestApp) {
    upload(t, b"sweep trigger");
}

fn age_and_sweep(t: &mut TestApp) {
    t.advance(GRACE);
    sweep(t);
}

#[test]
fn deleting_the_only_element_using_a_file_releases_it_after_the_grace() {
    let mut t = app();
    let f = upload(&mut t, &[1, 1]);
    put(&mut t, image("a", 0, &f));
    call(&mut t, "owner", "deleteElement", json!({ "id": "a" }));
    assert_eq!(t.blob_refs(&f), 1);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn the_grace_boundary_is_exact() {
    let mut t = app();
    let f = upload(&mut t, &[1, 2]);
    put(&mut t, image("a", 0, &f));
    call(&mut t, "owner", "deleteElement", json!({ "id": "a" }));
    t.advance(GRACE - 1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
    t.advance(1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn a_file_shared_by_elements_is_released_with_the_last_of_them() {
    let mut t = app();
    let f = upload(&mut t, &[2, 2]);
    for (i, id) in ["a", "b", "c"].iter().enumerate() {
        put(&mut t, image(id, i as u32, &f));
    }
    call(&mut t, "owner", "deleteElement", json!({ "id": "a" }));
    call(&mut t, "owner", "deleteElements", json!({ "ids": ["b"] }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
    call(
        &mut t,
        "owner",
        "deleteElements",
        json!({ "ids": ["c", "gone"] }),
    );
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn clearing_the_board_releases_every_file_but_not_an_unattached_upload() {
    let mut t = app();
    let (f, g, spare) = (
        upload(&mut t, &[4, 1]),
        upload(&mut t, &[4, 2]),
        upload(&mut t, &[4, 3]),
    );
    put(&mut t, image("a", 0, &f));
    put(&mut t, image("b", 1, &f));
    put(&mut t, image("c", 2, &g));
    call(&mut t, "owner", "clearElements", json!({}));
    age_and_sweep(&mut t);
    assert_eq!((t.blob_refs(&f), t.blob_refs(&g)), (0, 0));
    assert_eq!(t.blob_refs(&spare), 1);
}

#[test]
fn replacing_an_element_releases_its_old_file_only_when_unused() {
    let mut t = app();
    let (f, g) = (upload(&mut t, &[5, 1]), upload(&mut t, &[5, 2]));
    put(&mut t, image("a", 0, &f));
    put(&mut t, image("b", 1, &f));
    put(&mut t, image("a", 0, &g));
    age_and_sweep(&mut t);
    assert_eq!((t.blob_refs(&f), t.blob_refs(&g)), (1, 1));
    // A replace that is not an image drops the file it held.
    put(&mut t, element("b", 1));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn a_deleted_element_undone_within_the_grace_keeps_its_file() {
    let mut t = app();
    let f = upload(&mut t, &[6, 1]);
    put(&mut t, image("a", 0, &f));
    call(&mut t, "owner", "deleteElement", json!({ "id": "a" }));
    t.advance(GRACE / 2);
    put(&mut t, image("a", 0, &f));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
    view(&mut t, "bob", "blob", json!({ "id": f }));
}

#[test]
fn a_candidate_that_regained_a_use_is_not_dropped() {
    let mut t = app();
    let f = upload(&mut t, &[6, 2]);
    put(&mut t, image("a", 0, &f));
    call(&mut t, "owner", "deleteElement", json!({ "id": "a" }));
    put(&mut t, image("b", 1, &f));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
}

#[test]
fn an_element_naming_an_unknown_file_is_stored_with_the_rest() {
    let mut t = app();
    let nope = "0".repeat(64);
    call(
        &mut t,
        "owner",
        "addElements",
        json!({ "elements": [element("r1", 0), image("a", 1, &nope), element("r2", 2)] }),
    );
    assert_eq!(elements(&mut t).len(), 3);
}

#[test]
fn an_upload_racing_the_last_removal_never_leaves_a_dangling_id() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    let f = upload(&mut t, &[8, 1]);
    put(&mut t, image("a", 0, &f));
    let again = t
        .as_("bob")
        .call_with_body("uploadBlob", json!({}), &[8, 1])
        .expect("kept");
    assert_eq!(again.as_str(), Some(f.as_str()));
    call(&mut t, "owner", "deleteElement", json!({ "id": "a" }));
    call(
        &mut t,
        "bob",
        "addElement",
        json!({ "element": image("b", 0, &f) }),
    );
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
    view(&mut t, "cy", "blob", json!({ "id": f }));
}

#[test]
fn a_sweep_examines_a_bounded_batch_per_call() {
    let mut t = app();
    let ids: Vec<String> = (0..250u32)
        .map(|n| upload(&mut t, &[&[9u8; 40][..], &n.to_be_bytes()].concat()))
        .collect();
    for (n, id) in ids.iter().enumerate() {
        put(&mut t, image(&format!("e{n}"), 0, id));
    }
    call(&mut t, "owner", "clearElements", json!({}));
    t.advance(GRACE);
    let held = |t: &TestApp| ids.iter().filter(|i| t.blob_refs(i) > 0).count();
    assert_eq!(held(&t), 250);
    sweep(&mut t);
    assert_eq!(held(&t), 150);
    sweep(&mut t);
    sweep(&mut t);
    assert_eq!(held(&t), 0);
}

// ── snapshot shares ──────────────────────────────────────────────────────────

const MAC_KEY: [u8; 32] = [7; 32]; // the harness's app key
const APP_ID: &str = "test-app"; // the harness's app id
const NOW: u64 = common::T0 / 1000;
const WEEK: u64 = 7 * 24 * 60 * 60; // seconds; `SHARE_TTL_SECS` in the logic
const MAX_SHARES: usize = 100; // `MAX_SHARES` in the logic

/// HMAC-SHA256 under the harness's app key: what `env::sign` answers there.
fn mac(data: &[u8]) -> Vec<u8> {
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for (i, k) in MAC_KEY.iter().enumerate() {
        ipad[i] ^= k;
        opad[i] ^= k;
    }
    let inner = Sha256::new()
        .chain_update(ipad)
        .chain_update(data)
        .finalize();
    Sha256::new()
        .chain_update(opad)
        .chain_update(inner)
        .finalize()
        .to_vec()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A correctly tagged token for `payload`, as `shareSnapshot` would mint it.
fn forged(payload: &Value) -> String {
    let bytes = serde_json::to_vec(payload).unwrap();
    format!("{}.{}", hex(&bytes), hex(&mac(&bytes)))
}

fn payload(purpose: &str, share: &str, app: &str, expiry: u64) -> Value {
    json!({ "purpose": purpose, "shareId": share, "by": "owner", "expiry": expiry, "epoch": 0, "appId": app })
}

fn share(t: &mut TestApp, who: &str, file: &str) -> Result<Value, Failure> {
    t.as_(who).call("shareSnapshot", json!({ "file": file }))
}

fn shared(t: &mut TestApp, who: &str, file: &str) -> Value {
    share(t, who, file).unwrap_or_else(|e| panic!("{who} shareSnapshot: {e:?}"))
}

fn token_of(link: &Value) -> String {
    link["token"].as_str().expect("a token").to_owned()
}

fn id_of(link: &Value) -> String {
    link["shareId"].as_str().expect("a share id").to_owned()
}

/// What the anonymous caller gets for `token`, with bytes egress on.
fn get_shared(t: &mut TestApp, token: &str) -> Result<Value, Failure> {
    t.set_bytes_egress(true);
    t.anonymous().view("getShared", json!({ "token": token }))
}

fn message(result: Result<Value, Failure>) -> String {
    match result {
        Err(Failure::App { fields, .. }) => {
            fields["message"].as_str().unwrap_or_default().to_owned()
        }
        other => panic!("expected an app error, got {other:?}"),
    }
}

/// Keeps `bytes` as a file of the board and answers its id.
fn upload_bytes(t: &mut TestApp, bytes: &[u8]) -> String {
    let id = t
        .as_("owner")
        .call_with_body("uploadBlob", json!({}), bytes)
        .expect("kept");
    id.as_str().expect("an id").to_owned()
}

#[test]
fn a_snapshot_link_streams_the_file_to_anyone() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"snapshot png");
    let link = shared(&mut t, "owner", &f);
    assert_eq!(link["expiresAt"], json!((NOW + WEEK).to_string()));
    get_shared(&mut t, &token_of(&link)).unwrap();
    assert_eq!(t.last_stream_bytes(), Some(b"snapshot png".to_vec()));
    // With the deployer's egress off the route is a 404, whatever the token.
    t.set_bytes_egress(false);
    let off = t
        .anonymous()
        .view("getShared", json!({ "token": token_of(&link) }));
    assert!(matches!(off, Err(Failure::Refused { status: 404, .. })));
}

#[test]
fn only_an_editor_makes_a_link_and_only_for_a_file_the_board_holds() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    assert_eq!(code(share(&mut t, "bob", &f)), "Forbidden");
    assert_eq!(code(share(&mut t, "gus", &f)), "Forbidden");
    assert!(t
        .anonymous()
        .call("shareSnapshot", json!({ "file": f }))
        .is_err());
    assert_eq!(code(share(&mut t, "owner", &"0f".repeat(32))), "Invalid");
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    shared(&mut t, "bob", &f);
}

#[test]
fn an_expired_link_is_refused() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    let token = token_of(&shared(&mut t, "owner", &f));
    t.advance((WEEK - 1) * 1000);
    sweep(&mut t); // a view reads the newest log entry's time
    get_shared(&mut t, &token).unwrap();
    t.advance(2_000);
    sweep(&mut t);
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
    assert_eq!(message(get_shared(&mut t, &token)), "This link has expired");
}

fn split(token: &str) -> (String, String) {
    let (body, tag) = token.split_once('.').expect("body.tag");
    (body.to_owned(), tag.to_owned())
}

#[test]
fn a_forged_or_foreign_token_is_refused() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    let link = shared(&mut t, "owner", &f);
    let (body, tag) = split(&token_of(&link));
    let id = id_of(&link);
    let good = forged(&payload("share", &id, APP_ID, NOW + 60));
    get_shared(&mut t, &good).unwrap();
    let other_app = forged(&payload("share", &id, "another-app", NOW + 60));
    let other_purpose = forged(&payload("avatar", &id, APP_ID, NOW + 60));
    let (longer, _) = split(&forged(&payload("share", &id, APP_ID, NOW + 99 * WEEK)));
    for bad in [
        other_app,
        other_purpose,
        format!("{longer}.{tag}"),
        format!("{body}.{}", "00".repeat(32)),
        body,
        String::new(),
    ] {
        assert_eq!(
            message(get_shared(&mut t, &bad)),
            "This link is not valid",
            "{bad}"
        );
    }
}

#[test]
fn revoking_a_share_kills_only_that_link() {
    let mut t = app();
    let (f, g) = (upload_bytes(&mut t, b"one"), upload_bytes(&mut t, b"two"));
    let (a, b) = (shared(&mut t, "owner", &f), shared(&mut t, "owner", &g));
    call(
        &mut t,
        "owner",
        "revokeShares",
        json!({ "shareId": id_of(&a) }),
    );
    assert_eq!(code(get_shared(&mut t, &token_of(&a))), "Forbidden");
    assert_eq!(
        message(get_shared(&mut t, &token_of(&a))),
        "This link has been revoked"
    );
    get_shared(&mut t, &token_of(&b)).unwrap();
}

#[test]
fn revoking_all_withdraws_only_the_callers_links() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    let f = upload_bytes(&mut t, b"png");
    let (mine, mine2) = (shared(&mut t, "owner", &f), shared(&mut t, "owner", &f));
    let theirs = shared(&mut t, "bob", &f);
    call(&mut t, "owner", "revokeShares", json!({}));
    for link in [&mine, &mine2] {
        assert_eq!(code(get_shared(&mut t, &token_of(link))), "Forbidden");
    }
    get_shared(&mut t, &token_of(&theirs)).unwrap();
    // Nobody revokes another's link by id, and an unknown id is no share.
    for who in ["owner", "ada"] {
        let r = t
            .as_(who)
            .call("revokeShares", json!({ "shareId": id_of(&theirs) }));
        assert_eq!(code(r), "Invalid", "{who}");
    }
    let r = t
        .as_("owner")
        .call("revokeShares", json!({ "shareId": "nope" }));
    assert_eq!(code(r), "Invalid");
    get_shared(&mut t, &token_of(&theirs)).unwrap();
}

#[test]
fn a_link_dies_with_its_minters_editor_role() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    let f = upload_bytes(&mut t, b"png");
    let token = token_of(&shared(&mut t, "bob", &f));
    get_shared(&mut t, &token).unwrap();
    call(&mut t, "owner", "revokeEditor", json!({ "member": "bob" }));
    assert_eq!(
        message(get_shared(&mut t, &token)),
        "This link has been revoked"
    );
}

#[test]
fn a_link_whose_file_is_gone_is_refused() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    let link = shared(&mut t, "owner", &f);
    call(&mut t, "owner", "revokeShares", json!({}));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
    assert_eq!(code(get_shared(&mut t, &token_of(&link))), "Forbidden");
}

#[test]
fn a_file_a_share_names_is_not_released() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    shared(&mut t, "owner", &f);
    // An element comes and goes; the share still names the file.
    put(&mut t, image("a", 0, &f));
    call(&mut t, "owner", "deleteElement", json!({ "id": "a" }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
}

#[test]
fn revoking_the_last_share_releases_the_file_after_the_grace() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    shared(&mut t, "owner", &f);
    shared(&mut t, "bob", &f);
    call(&mut t, "owner", "revokeShares", json!({}));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1, "bob's share still names it");
    call(&mut t, "bob", "revokeShares", json!({}));
    t.advance(GRACE - 1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1, "one tick short of the grace");
    t.advance(1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn a_file_an_element_names_survives_the_last_revoke() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    put(&mut t, image("a", 0, &f));
    shared(&mut t, "owner", &f);
    call(&mut t, "owner", "revokeShares", json!({}));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
}

#[test]
fn an_expired_share_no_longer_holds_its_file() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    shared(&mut t, "owner", &f);
    t.advance(WEEK * 1000);
    // A new share drops the expired one and starts its file's grace.
    let g = upload_bytes(&mut t, b"other png");
    shared(&mut t, "owner", &g);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
    assert_eq!(t.blob_refs(&g), 1);
}

#[test]
fn board_keeps_a_bounded_number_of_live_links() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    for _ in 0..MAX_SHARES {
        shared(&mut t, "owner", &f);
    }
    assert_eq!(code(share(&mut t, "owner", &f)), "Invalid");
    call(&mut t, "owner", "revokeShares", json!({}));
    shared(&mut t, "owner", &f);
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

/// The notes sent since the last look, as `(feed, title)`.
fn notes(t: &mut TestApp) -> Vec<(String, String)> {
    sent(t)
        .into_iter()
        .map(|(feed, _, note)| (feed, note["title"].as_str().expect("a title").to_owned()))
        .collect()
}

fn told(who: &str, title: &str) -> (String, String) {
    (format!("feed-{who}"), title.to_owned())
}

fn connect(t: &mut TestApp, who: &str, name: &str) {
    let feed = format!("feed-{who}");
    let args = json!({ "feed": feed, "code": "c", "name": name, "team": null });
    call(t, who, "connectFeed", args);
    let hello = sent(t);
    assert_eq!(
        (hello[0].0.as_str(), hello[0].1.as_str()),
        (feed.as_str(), "connectApp")
    );
}

/// The board of `app()`, with `bob` and `cy` as editors and a feed for each of the three.
fn connected_board() -> TestApp {
    let mut t = app();
    for who in ["bob", "cy"] {
        call(&mut t, "owner", "grantEditor", json!({ "member": who }));
    }
    for who in ["owner", "bob", "cy"] {
        connect(&mut t, who, "Landing page");
    }
    t
}

#[test]
fn a_comment_reaches_the_owner_and_a_reply_whoever_is_in_the_thread() {
    let mut t = connected_board();
    comment(&mut t, "bob", "c1");
    let got = sent(&mut t);
    assert_eq!(got.len(), 1, "only the owner's feed: {got:?}");
    assert_eq!(got[0].0, "feed-owner");
    let note = &got[0].2;
    assert_eq!(note["title"], "Commented on Landing page");
    assert_eq!(note["body"], "Bigger logo?");
    assert_eq!(
        (&note["event"], &note["item_type"], &note["needs_you"]),
        (&json!("CommentAdded"), &json!("message"), &json!(true))
    );
    let fields: Value = serde_json::from_str(note["fields"].as_str().unwrap()).unwrap();
    assert_eq!(
        fields,
        json!({
            "from_id": "bob", "text": "Bigger logo?", "where": "Landing page", "is_dm": false,
            "comment_id": "c1",
        })
    );

    comment(&mut t, "owner", "c2");
    assert!(notes(&mut t).is_empty(), "nobody hears their own comment");

    reply(&mut t, "cy", "c1", "r1", 50);
    assert_eq!(notes(&mut t), [told("bob", "Replied to your comment")]);
    reply(&mut t, "bob", "c1", "r2", 60);
    reply(&mut t, "bob", "c1", "r3", 70);
    let also = told("cy", "Replied to a comment you replied to");
    assert_eq!(notes(&mut t), [also.clone(), also.clone()]);
    // Once each, however often they wrote.
    reply(&mut t, "owner", "c1", "r4", 80);
    assert_eq!(
        notes(&mut t),
        [told("bob", "Replied to your comment"), also]
    );

    t.remove_member("cy");
    reply(&mut t, "owner", "c1", "r5", 90);
    assert_eq!(notes(&mut t), [told("bob", "Replied to your comment")]);
}

#[test]
fn an_answer_from_the_feed_is_a_reply_on_the_comment() {
    let mut t = connected_board();
    comment(&mut t, "bob", "c1");
    let note = sent(&mut t).remove(0).2;
    let answer: Value = serde_json::from_str(note["reply_call"].as_str().unwrap()).unwrap();
    assert_eq!(
        answer,
        json!({ "method": "add_reply", "args": { "comment_id": "c1", "content": "=answer" } })
    );

    // As the feed fills it in, twice: two replies, in the order they came.
    for text in ["Yes", "Tomorrow"] {
        t.advance(1);
        let args = json!({ "commentId": answer["args"]["comment_id"], "content": text });
        t.deliver_for("feed-owner", "owner", "addReply", args)
            .unwrap();
    }
    let thread = view(&mut t, "cy", "getComments", json!({}))[0]["replies"].clone();
    let said: Vec<_> = thread
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r["author"].as_str().unwrap(),
                r["content"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(said, [("owner", "Yes"), ("owner", "Tomorrow")]);
    assert_eq!(thread[0]["createdAt"], json!(common::T0 + 1));

    // A comment that is gone says so, rather than losing the answer.
    call(&mut t, "owner", "deleteComment", json!({ "id": "c1" }));
    let late = json!({ "commentId": "c1", "content": "Too late" });
    assert_eq!(
        message(t.as_("owner").call("addReply", late)),
        "this comment was deleted"
    );
}

#[test]
fn someone_who_may_no_longer_edit_is_told_and_offered_no_answer() {
    let mut t = connected_board();
    comment(&mut t, "bob", "c1");
    call(&mut t, "owner", "revokeEditor", json!({ "member": "bob" }));
    let _ = sent(&mut t);
    reply(&mut t, "cy", "c1", "r1", 50);
    let got = sent(&mut t);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].2["reply_call"], "");
}

#[test]
fn a_disconnected_or_closed_feed_is_sent_nothing_more() {
    let mut t = connected_board();
    t.deliver("feed-owner", "feedClosed", json!({})).unwrap();
    assert_eq!(view(&mut t, "owner", "myFeed", json!({})), Value::Null);
    comment(&mut t, "bob", "c1");
    assert!(notes(&mut t).is_empty());

    assert_eq!(view(&mut t, "bob", "myFeed", json!({}))["feed"], "feed-bob");
    call(&mut t, "bob", "disconnectFeed", json!({}));
    let bye = sent(&mut t);
    assert_eq!(
        (bye[0].0.as_str(), bye[0].1.as_str()),
        ("feed-bob", "leaveFeed")
    );
    assert_eq!(bye[0].2, json!({ "off": true }));
    reply(&mut t, "cy", "c1", "r1", 50);
    assert!(notes(&mut t).is_empty());
}

#[test]
fn a_key_of_the_owners_cannot_redirect_the_owners_feed() {
    let mut t = connected_board();
    let elsewhere = json!({ "feed": "theirs", "code": "c", "name": "x", "team": null });
    for (method, args) in [
        ("connectFeed", elsewhere),
        ("disconnectFeed", json!({})),
        ("feedClosed", json!({})),
    ] {
        assert!(
            t.api_key("k", "owner").call(method, args).is_err(),
            "{method}"
        );
    }
    assert_eq!(
        view(&mut t, "owner", "myFeed", json!({}))["feed"],
        "feed-owner"
    );
}

// ── the documents that show the board ────────────────────────────────────────

fn send_embed(
    t: &mut TestApp,
    who: &str,
    docs: &str,
    embed: &str,
    png: &str,
) -> Result<Value, Failure> {
    let args = json!({ "docs": docs, "embed": embed, "document": "Launch", "picture": png });
    t.as_(who).call("sendEmbed", args)
}

#[test]
fn an_editor_shows_the_board_in_a_document_until_they_stop_or_it_is_gone_there() {
    let mut t = app();
    call(
        &mut t,
        "owner",
        "updateBoard",
        json!({ "name": "Plan", "description": null }),
    );
    assert_eq!(
        code(send_embed(&mut t, "bob", "docs", "embed-1", "cG5n")),
        "Forbidden"
    );
    for bad in [String::new(), "A".repeat(350_000)] {
        assert_eq!(
            code(send_embed(&mut t, "owner", "docs", "embed-1", &bad)),
            "Invalid"
        );
    }
    send_embed(&mut t, "owner", "docs", "embed-1", "cG5n").expect("sent");
    // Another editor's page sends the next picture.
    send_embed(&mut t, "ada", "docs", "embed-1", "bmV3").expect("sent");
    let view_of = |picture: &str| {
        let args = json!({
            "id": "embed-1", "kind": "design", "name": "Plan", "item": "", "rows": [], "picture": picture,
        });
        ("docs".to_owned(), "receiveEmbed".to_owned(), args)
    };
    assert_eq!(sent(&mut t), [view_of("cG5n"), view_of("bmV3")]);
    assert_eq!(
        view(&mut t, "bob", "listEmbeds", json!({})),
        json!([{ "id": "embed-1", "docs": "docs", "document": "Launch", "by": "owner", "link": null }])
    );
    assert_eq!(
        code(send_embed(&mut t, "owner", "other", "embed-1", "cG5n")),
        "Invalid"
    );

    assert_eq!(
        code(
            t.as_("bob")
                .call("stopEmbed", json!({ "embed": "embed-1" }))
        ),
        "Forbidden"
    );
    call(&mut t, "ada", "stopEmbed", json!({ "embed": "embed-1" }));
    assert_eq!(
        sent(&mut t),
        [(
            "docs".to_owned(),
            "embedStopped".to_owned(),
            json!({ "id": "embed-1" })
        )]
    );

    // Only the document's own instance says it is gone.
    send_embed(&mut t, "owner", "docs", "embed-2", "cG5n").expect("sent");
    let _ = t
        .deliver("other", "embedGone", json!({ "embed": "embed-2" }))
        .unwrap();
    assert_eq!(
        view(&mut t, "bob", "listEmbeds", json!({}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let _ = t
        .deliver("docs", "embedGone", json!({ "embed": "embed-2" }))
        .unwrap();
    assert_eq!(view(&mut t, "bob", "listEmbeds", json!({})), json!([]));
}

/// Asks for the board as a Docs instance with a link does; answers what came back.
fn ask(t: &mut TestApp, docs: &str, ticket: &str, embed: &str) -> (String, Value) {
    let args = json!({ "ticket": ticket, "embed": embed, "document": "Launch" });
    let _ = t.deliver(docs, "embedFromLink", args).expect("delivered");
    let mut answers = sent(t);
    assert_eq!(answers.len(), 1, "{answers:?}");
    let (to, method, args) = answers.remove(0);
    assert_eq!(to, docs);
    (method, args)
}

#[test]
fn a_copied_link_shows_the_board_with_no_page_open_until_it_is_revoked() {
    let mut t = app();
    call(
        &mut t,
        "owner",
        "updateBoard",
        json!({ "name": "Plan", "description": null }),
    );
    let refused = t
        .as_("bob")
        .call("makeEmbedLink", json!({ "picture": "cG5n" }));
    assert_eq!(code(refused), "Forbidden");
    let make = |t: &mut TestApp, who: &str, png: &str| {
        let ticket = call(t, who, "makeEmbedLink", json!({ "picture": png }));
        ticket.as_str().expect("a ticket").to_owned()
    };
    let adas = make(&mut t, "ada", "cG5n");
    assert_eq!(adas.len(), 48);
    assert_eq!(make(&mut t, "ada", "bmV3"), adas);
    let owners = make(&mut t, "owner", "bmV3");
    assert_ne!(owners, adas);
    call(
        &mut t,
        "ada",
        "updateLinkPicture",
        json!({ "picture": "bmV4dA==" }),
    );

    let (method, args) = ask(&mut t, "docs", &adas, "embed-1");
    assert_eq!(method, "receiveEmbed");
    assert_eq!(
        json!([args["id"], args["name"], args["picture"]]),
        json!(["embed-1", "Plan", "bmV4dA=="])
    );
    let _ = ask(&mut t, "docs", &owners, "embed-2");

    // A list names a link and never gives away what opens it.
    let links = view(&mut t, "bob", "listEmbedLinks", json!({}));
    assert_eq!(links.as_array().unwrap().len(), 2);
    assert!(!links.to_string().contains(&adas));
    let id = adas[..16].to_owned();
    for guess in ["", "00", &id, &format!("{id}{}", "0".repeat(32))] {
        assert_eq!(
            ask(&mut t, "docs", guess, "embed-3"),
            ("embedRefused".to_owned(), json!({ "id": "embed-3" }))
        );
    }
    assert!(t
        .as_("bob")
        .call(
            "embedFromLink",
            json!({ "ticket": adas, "embed": "embed-3", "document": "" })
        )
        .is_err());

    for who in ["bob", "cy"] {
        let refused = t.as_(who).call("revokeEmbedLink", json!({ "id": id }));
        assert_eq!(code(refused), "Forbidden");
    }
    call(&mut t, "owner", "revokeEmbedLink", json!({ "id": id }));
    assert_eq!(
        sent(&mut t),
        [(
            "docs".to_owned(),
            "embedStopped".to_owned(),
            json!({ "id": "embed-1" })
        )]
    );
    assert_eq!(ask(&mut t, "docs", &adas, "embed-3").0, "embedRefused");
    let shown = view(&mut t, "bob", "listEmbeds", json!({}));
    assert_eq!(json!([shown[0]["id"], shown[1]]), json!(["embed-2", null]));
}

#[test]
fn a_link_stops_working_once_whoever_copied_it_may_no_longer_edit() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    let ticket = call(&mut t, "bob", "makeEmbedLink", json!({ "picture": "cG5n" }));
    call(&mut t, "owner", "revokeEditor", json!({ "member": "bob" }));
    let (method, _) = ask(&mut t, "docs", ticket.as_str().unwrap(), "embed-1");
    assert_eq!(method, "embedRefused");
}
