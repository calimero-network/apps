//! The document on core's real wasmtime engine (`TestApp`): v1's `TestHost`
//! tests method for method, v1's storage-level write rules as the method checks
//! they became (a forged write is now a call the method refuses), and the access
//! and wire checks v1 could not express.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// The owner, an org admin, two members and a guest.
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

fn blob(c: char) -> String {
    c.to_string().repeat(64)
}

fn layer(id: &str) -> Value {
    json!({
        "id": id,
        "name": "Layer",
        "kind": "raster",
        "layerIndex": 0,
        "visible": true,
        "locked": false,
        "opacity": 100,
        "blendMode": "normal",
        "x": 0,
        "y": 0,
        "width": 100,
        "height": 100,
        "rotation": 0,
        "scaleX": 100,
        "scaleY": 100,
        "adjustments": {
            "brightness": 0, "contrast": 0, "saturation": 0, "hue": 0,
            "exposure": 0, "blur": 0, "invert": false
        },
        "createdBy": "someone-else",
        "createdAt": 1,
        "updatedAt": 1,
    })
}

fn with(mut v: Value, key: &str, value: Value) -> Value {
    v[key] = value;
    v
}

fn get_layer(t: &mut TestApp, id: &str) -> Value {
    view(t, "owner", "getLayer", json!({ "id": id }))
}

fn layer_ids(t: &mut TestApp) -> Vec<String> {
    view(t, "owner", "getLayers", json!({}))
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["id"].as_str().unwrap().to_owned())
        .collect()
}

fn add(t: &mut TestApp, l: Value) {
    let _ = call(t, "owner", "addLayer", json!({ "layer": l }));
}

// ── document ─────────────────────────────────────────────────────────────────

#[test]
fn creator_owns_the_document_and_can_edit() {
    let mut t = app();
    assert_eq!(view(&mut t, "owner", "myRole", json!({})), json!("admin"));
    assert_eq!(view(&mut t, "owner", "canEdit", json!({})), json!(true));
    let doc = view(&mut t, "bob", "getDocument", json!({}));
    assert_eq!(doc["owner"], json!("owner"));
}

#[test]
fn init_without_arguments_is_an_untitled_hd_canvas() {
    let mut t = app();
    let doc = view(&mut t, "owner", "getDocument", json!({}));
    assert_eq!(
        doc,
        json!({
            "name": "Untitled",
            "description": "",
            "width": 1280,
            "height": 720,
            "background": "#00000000",
            "layerCount": 0,
            "memberCount": 0,
            "owner": "owner",
        })
    );
}

#[test]
fn only_the_owner_renames_and_resizes() {
    let mut t = app();
    let _ = call(
        &mut t,
        "owner",
        "updateDocument",
        json!({ "name": "Poster", "width": 1024, "height": 768 }),
    );
    let doc = view(&mut t, "bob", "getDocument", json!({}));
    assert_eq!(
        (&doc["name"], &doc["width"], &doc["height"]),
        (&json!("Poster"), &json!(1024), &json!(768))
    );
    // An org admin edits layers but does not own the document.
    for who in ["ada", "bob", "gus"] {
        assert_eq!(
            code(t.as_(who).call("updateDocument", json!({ "name": "mine" }))),
            "OwnerOnly",
            "{who}"
        );
    }
    let _ = call(
        &mut t,
        "owner",
        "updateDocument",
        json!({ "background": "#ffffffff" }),
    );
    let doc = view(&mut t, "owner", "getDocument", json!({}));
    assert_eq!(doc["name"], json!("Poster"));
    assert_eq!(doc["background"], json!("#ffffffff"));
    assert!(t
        .events_for("bob")
        .iter()
        .any(|(n, _)| n == "DocumentUpdated"));
}

#[test]
fn ownership_transfer_moves_control() {
    let mut t = app();
    let _ = call(
        &mut t,
        "owner",
        "transferOwnership",
        json!({ "newOwner": "bob" }),
    );
    assert_eq!(view(&mut t, "bob", "myRole", json!({})), json!("admin"));
    // The previous owner keeps editing.
    assert_eq!(view(&mut t, "owner", "myRole", json!({})), json!("editor"));
    assert_eq!(
        code(
            t.as_("owner")
                .call("updateDocument", json!({ "name": "x" }))
        ),
        "OwnerOnly"
    );
    let _ = call(&mut t, "bob", "updateDocument", json!({ "name": "Bob's" }));
    assert_eq!(
        view(&mut t, "cy", "getDocument", json!({}))["owner"],
        json!("bob")
    );
    // Someone the team does not hold cannot be handed the document.
    assert_eq!(
        code(
            t.as_("bob")
                .call("transferOwnership", json!({ "newOwner": "mallory" }))
        ),
        "Invalid"
    );
}

// ── roles ────────────────────────────────────────────────────────────────────

#[test]
fn viewer_cannot_edit_editor_can() {
    let mut t = app();
    let _ = call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "bob", "avatar": null, "timestamp": "1" }),
    );
    assert_eq!(view(&mut t, "bob", "myRole", json!({})), json!("viewer"));
    assert_eq!(
        code(
            t.as_("bob")
                .call("addLayer", json!({ "layer": layer("l1") }))
        ),
        "ViewOnly"
    );
    assert!(layer_ids(&mut t).is_empty());

    let _ = call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    assert_eq!(
        view(&mut t, "owner", "getRole", json!({ "member": "bob" })),
        json!("editor")
    );
    let _ = call(&mut t, "bob", "addLayer", json!({ "layer": layer("l1") }));
    assert_eq!(layer_ids(&mut t), ["l1"]);

    let _ = call(&mut t, "owner", "revokeEditor", json!({ "member": "bob" }));
    assert_eq!(
        code(t.as_("bob").call("deleteLayer", json!({ "id": "l1" }))),
        "ViewOnly"
    );
}

#[test]
fn org_owner_and_admins_edit_without_a_grant() {
    let mut t = app();
    assert_eq!(view(&mut t, "ada", "myRole", json!({})), json!("editor"));
    let _ = call(&mut t, "ada", "addLayer", json!({ "layer": layer("a1") }));
    // Revoking does not take it away: the org role decides.
    let _ = call(&mut t, "owner", "revokeEditor", json!({ "member": "ada" }));
    assert_eq!(view(&mut t, "ada", "canEdit", json!({})), json!(true));
}

#[test]
fn a_member_can_be_granted_before_they_ever_open_the_document() {
    let mut t = app();
    let _ = call(&mut t, "owner", "grantEditor", json!({ "member": "cy" }));
    assert_eq!(
        view(&mut t, "owner", "getRole", json!({ "member": "cy" })),
        json!("editor")
    );
    // A guest of the team may be made an editor too.
    let _ = call(&mut t, "owner", "grantEditor", json!({ "member": "gus" }));
    let _ = call(&mut t, "gus", "addLayer", json!({ "layer": layer("g1") }));
}

#[test]
fn a_grant_names_someone_the_team_holds() {
    let mut t = app();
    for member in ["", "mallory", &"x".repeat(300)] {
        assert_eq!(
            code(
                t.as_("owner")
                    .call("grantEditor", json!({ "member": member }))
            ),
            "Invalid",
            "{member:?}"
        );
    }
    assert_eq!(
        view(
            &mut t,
            "owner",
            "getRole",
            json!({ "member": "not-an-account" })
        ),
        json!("viewer")
    );
}

#[test]
fn only_the_owner_grants_roles() {
    let mut t = app();
    for who in ["ada", "bob", "gus"] {
        assert_eq!(
            code(t.as_(who).call("grantEditor", json!({ "member": "cy" }))),
            "OwnerOnly",
            "{who}"
        );
        assert_eq!(
            code(t.as_(who).call("revokeEditor", json!({ "member": "cy" }))),
            "OwnerOnly",
            "{who}"
        );
    }
}

#[test]
fn list_roles_names_every_member_on_the_roster() {
    let mut t = app();
    for who in ["owner", "bob", "cy"] {
        let _ = call(
            &mut t,
            who,
            "join",
            json!({ "username": who, "avatar": null, "timestamp": "1" }),
        );
    }
    let _ = call(&mut t, "owner", "grantEditor", json!({ "member": "cy" }));
    let roles = view(&mut t, "bob", "listRoles", json!({}));
    let mut pairs: Vec<(String, String)> = roles
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            (
                r["member"].as_str().unwrap().to_owned(),
                r["role"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    pairs.sort();
    assert_eq!(
        pairs,
        [
            ("bob".to_owned(), "viewer".to_owned()),
            ("cy".to_owned(), "editor".to_owned()),
            ("owner".to_owned(), "admin".to_owned()),
        ]
    );
}

// ── members ──────────────────────────────────────────────────────────────────

#[test]
fn join_uses_the_caller_and_is_idempotent() {
    let mut t = app();
    let _ = call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "alice", "avatar": null, "timestamp": "5" }),
    );
    let _ = call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "again", "avatar": null, "timestamp": "6" }),
    );
    let members = view(&mut t, "owner", "getMembers", json!({}));
    assert_eq!(
        members,
        json!([{
            "id": "bob",
            "username": "alice",
            "avatar": null,
            "joinedAt": 5,
            "usernameUpdatedAt": 5,
        }])
    );
    assert_eq!(
        view(&mut t, "owner", "getDocument", json!({}))["memberCount"],
        json!(1)
    );
    let events: Vec<String> = t.events_for("cy").into_iter().map(|(n, _)| n).collect();
    assert_eq!(events, ["MemberJoined"]);
}

#[test]
fn nobody_renames_another_member() {
    let mut t = app();
    for who in ["bob", "cy"] {
        let _ = call(
            &mut t,
            who,
            "join",
            json!({ "username": who, "avatar": null, "timestamp": "1" }),
        );
    }
    let _ = call(
        &mut t,
        "bob",
        "updateMemberUsername",
        json!({ "username": "Bobby", "timestamp": "2" }),
    );
    // Someone not on the roster renames nobody.
    let _ = call(
        &mut t,
        "gus",
        "updateMemberUsername",
        json!({ "username": "x", "timestamp": "3" }),
    );
    let members = view(&mut t, "owner", "getMembers", json!({}));
    let names: Vec<(&str, &str)> = members
        .as_array()
        .unwrap()
        .iter()
        .map(|m| (m["id"].as_str().unwrap(), m["username"].as_str().unwrap()))
        .collect();
    assert_eq!(names, [("bob", "Bobby"), ("cy", "cy")]);
    assert_eq!(
        code(t.as_("bob").call(
            "updateMemberUsername",
            json!({ "username": "  ", "timestamp": "4" })
        )),
        "Invalid"
    );
}

// ── layers ───────────────────────────────────────────────────────────────────

#[test]
fn add_layer_stamps_the_caller_as_author() {
    let mut t = app();
    let _ = call(&mut t, "ada", "addLayer", json!({ "layer": layer("l1") }));
    assert_eq!(get_layer(&mut t, "l1")["createdBy"], json!("ada"));
    assert_eq!(get_layer(&mut t, "missing"), Value::Null);
}

#[test]
fn layer_content_and_adjustments_update() {
    let mut t = app();
    add(&mut t, layer("l1"));
    let (a, b) = (upload(&mut t, 1), upload(&mut t, 2));
    let _ = call(
        &mut t,
        "owner",
        "updateAdjustments",
        json!({
            "id": "l1", "brightness": 20, "contrast": -10, "saturation": 5,
            "hue": null, "exposure": null, "blur": null, "invert": true,
            "curves": null, "updatedAt": "2"
        }),
    );
    let l = get_layer(&mut t, "l1");
    assert_eq!(l["adjustments"]["brightness"], json!(20));
    assert_eq!(l["adjustments"]["contrast"], json!(-10));
    assert_eq!(l["adjustments"]["invert"], json!(true));
    assert_eq!(l["updatedAt"], json!(2));

    let _ = call(
        &mut t,
        "owner",
        "updateLayerContent",
        json!({ "id": "l1", "blobId": a, "width": 256, "height": 256, "updatedAt": "3" }),
    );
    let l = get_layer(&mut t, "l1");
    assert_eq!(
        (&l["width"], &l["height"], &l["blobId"]),
        (&json!(256), &json!(256), &json!(a))
    );

    let _ = call(
        &mut t,
        "owner",
        "updateLayerMask",
        json!({ "id": "l1", "maskBlobId": b, "updatedAt": "4" }),
    );
    assert_eq!(get_layer(&mut t, "l1")["maskBlobId"], json!(b));
    let _ = call(
        &mut t,
        "owner",
        "updateLayerMask",
        json!({ "id": "l1", "maskBlobId": null, "updatedAt": "5" }),
    );
    assert!(get_layer(&mut t, "l1").get("maskBlobId").is_none());
}

/// A PNG goes up as a call's byte body; the document keeps it and any member
/// reads it back as a stream. Only editors upload.
#[test]
fn a_png_is_uploaded_as_a_body_and_streamed_back() {
    let mut t = app();
    let png = vec![0x89_u8, b'P', b'N', b'G', 9, 8, 7];
    let id = t
        .as_("owner")
        .call_with_body("uploadBlob", json!({}), &png)
        .expect("kept");
    let id = id.as_str().expect("an id").to_owned();
    assert_eq!(id.len(), 64);
    assert_eq!(t.blob_refs(&id), 1);
    add(&mut t, with(layer("l1"), "blobId", json!(id)));

    t.as_("ada")
        .call_with_body("uploadBlob", json!({}), &[7, 7])
        .expect("an org admin uploads");
    assert_eq!(
        code(t.as_("bob").call_with_body("uploadBlob", json!({}), &[1])),
        "ViewOnly"
    );
    assert_eq!(
        code(t.as_("gus").call_with_body("uploadBlob", json!({}), &[1])),
        "ViewOnly"
    );
    // The bytes come only as a body.
    assert!(t.as_("owner").call("uploadBlob", json!({})).is_err());

    t.as_("bob")
        .view("blob", json!({ "id": id }))
        .expect("streamed");
    assert_eq!(t.last_stream_bytes(), Some(png));
    assert_eq!(
        code(t.as_("bob").view("blob", json!({ "id": blob('e') }))),
        "Invalid"
    );
}

#[test]
fn a_blob_id_is_the_hex_id_the_upload_answered() {
    let mut t = app();
    // The base58 form the upload also answers, or anything else.
    for bad in [
        "8CKoWrFGQGkzmBq3wXc3P6jhjgCo2xu9ue1QaUxfYcPV",
        "ZZ",
        &blob('A'),
    ] {
        assert_eq!(
            code(t.as_("owner").call(
                "addLayer",
                json!({ "layer": with(layer("l1"), "blobId", json!(bad)) })
            )),
            "Invalid",
            "{bad}"
        );
    }
    add(&mut t, layer("l1"));
    assert_eq!(
        code(t.as_("owner").call(
            "updateLayerContent",
            json!({ "id": "l1", "blobId": "nope", "width": 1, "height": 1, "updatedAt": "2" })
        )),
        "Invalid"
    );
    assert_eq!(
        code(t.as_("owner").call(
            "updateLayerMask",
            json!({ "id": "l1", "maskBlobId": "nope", "updatedAt": "2" })
        )),
        "Invalid"
    );
}

#[test]
fn update_layer_patches_only_what_it_is_given() {
    let mut t = app();
    add(&mut t, layer("l1"));
    let _ = call(
        &mut t,
        "owner",
        "updateLayer",
        json!({
            "id": "l1", "name": "Sky", "opacity": 40, "x": "-12", "y": "7",
            "blendMode": "multiply", "updatedAt": "9"
        }),
    );
    let l = get_layer(&mut t, "l1");
    assert_eq!(l["name"], json!("Sky"));
    assert_eq!(l["opacity"], json!(40));
    assert_eq!((&l["x"], &l["y"]), (&json!(-12), &json!(7)));
    assert_eq!(l["blendMode"], json!("multiply"));
    assert_eq!(l["visible"], json!(true));
    assert_eq!(l["width"], json!(100));
    // An unknown layer changes nothing and is not an error (v1).
    let _ = call(
        &mut t,
        "owner",
        "updateLayer",
        json!({ "id": "nope", "name": "x", "updatedAt": "10" }),
    );
}

#[test]
fn update_text_creates_the_props_on_first_edit() {
    let mut t = app();
    add(&mut t, with(layer("t1"), "kind", json!("text")));
    let _ = call(
        &mut t,
        "owner",
        "updateText",
        json!({ "id": "t1", "content": "Hello", "bold": true, "align": "center", "updatedAt": "2" }),
    );
    let text = &get_layer(&mut t, "t1")["text"];
    assert_eq!(text["content"], json!("Hello"));
    assert_eq!(text["fontFamily"], json!("Inter"));
    assert_eq!(text["fontSize"], json!(48));
    assert_eq!(text["bold"], json!(true));
    assert_eq!(text["align"], json!("center"));
}

#[test]
fn update_transform_patches_clamps_and_clears() {
    let mut t = app();
    add(&mut t, layer("l1"));
    let _ = call(
        &mut t,
        "owner",
        "updateTransform",
        json!({
            "id": "l1", "rotation": 30, "skewX": 200, "skewY": -200, "flipH": true,
            "warp": "{\"tl\":[1,2]}", "updatedAt": "2"
        }),
    );
    let l = get_layer(&mut t, "l1");
    assert_eq!(l["rotation"], json!(30));
    assert_eq!((&l["skewX"], &l["skewY"]), (&json!(80), &json!(-80)));
    assert_eq!(l["flipH"], json!(true));
    assert_eq!(l["flipV"], json!(false));
    assert_eq!(l["scaleX"], json!(100));
    assert_eq!(l["warp"], json!("{\"tl\":[1,2]}"));
    let _ = call(
        &mut t,
        "owner",
        "updateTransform",
        json!({ "id": "l1", "warp": "", "updatedAt": "3" }),
    );
    let l = get_layer(&mut t, "l1");
    assert!(l.get("warp").is_none());
    assert_eq!(l["rotation"], json!(30));
}

#[test]
fn every_layer_write_refuses_a_viewer() {
    let mut t = app();
    add(&mut t, layer("l1"));
    let writes = [
        ("addLayer", json!({ "layer": layer("l2") })),
        (
            "updateLayer",
            json!({ "id": "l1", "name": "x", "updatedAt": "2" }),
        ),
        (
            "updateTransform",
            json!({ "id": "l1", "rotation": 5, "updatedAt": "2" }),
        ),
        (
            "moveLayers",
            json!({ "moves": [["l1", null]], "updatedAt": "2" }),
        ),
        (
            "updateLayerContent",
            json!({ "id": "l1", "blobId": "", "width": 1, "height": 1, "updatedAt": "2" }),
        ),
        (
            "updateLayerMask",
            json!({ "id": "l1", "maskBlobId": null, "updatedAt": "2" }),
        ),
        (
            "updateAdjustments",
            json!({ "id": "l1", "hue": 4, "updatedAt": "2" }),
        ),
        (
            "updateText",
            json!({ "id": "l1", "content": "x", "updatedAt": "2" }),
        ),
        ("deleteLayer", json!({ "id": "l1" })),
        (
            "moveLayer",
            json!({ "id": "l1", "parentId": null, "layerIndex": 3, "updatedAt": "2" }),
        ),
        (
            "reorderLayers",
            json!({ "order": [["l1", 4]], "updatedAt": "2" }),
        ),
        ("bringToFront", json!({ "id": "l1", "updatedAt": "2" })),
        ("sendToBack", json!({ "id": "l1", "updatedAt": "2" })),
    ];
    for who in ["bob", "gus"] {
        for (method, args) in &writes {
            assert_eq!(
                code(t.as_(who).call(method, args.clone())),
                "ViewOnly",
                "{who} {method}"
            );
        }
        assert_eq!(code(t.as_(who).call("clearLayers", json!({}))), "OwnerOnly");
    }
    assert_eq!(get_layer(&mut t, "l1")["name"], json!("Layer"));
}

#[test]
fn deleting_a_group_reparents_only_its_own_children() {
    let mut t = app();
    add(&mut t, with(layer("outer"), "kind", json!("group")));
    add(
        &mut t,
        with(
            with(layer("inner"), "kind", json!("group")),
            "parentId",
            json!("outer"),
        ),
    );
    add(&mut t, with(layer("c1"), "parentId", json!("inner")));
    add(&mut t, with(layer("c2"), "parentId", json!("outer")));
    let _ = call(&mut t, "owner", "deleteLayer", json!({ "id": "inner" }));
    assert!(get_layer(&mut t, "c1").get("parentId").is_none());
    assert_eq!(get_layer(&mut t, "c2")["parentId"], json!("outer"));
    assert_eq!(get_layer(&mut t, "inner"), Value::Null);
}

#[test]
fn move_layers_reparents_a_selection_and_refuses_a_cycle() {
    let mut t = app();
    add(&mut t, with(layer("g1"), "kind", json!("group")));
    add(
        &mut t,
        with(
            with(layer("g2"), "kind", json!("group")),
            "parentId",
            json!("g1"),
        ),
    );
    add(&mut t, layer("a"));
    add(&mut t, layer("b"));
    let _ = call(
        &mut t,
        "owner",
        "moveLayers",
        json!({
            "moves": [["a", "g2"], ["b", "g2"], ["g1", "g2"], ["g2", "g2"], ["ghost", "g1"]],
            "updatedAt": "5"
        }),
    );
    assert_eq!(get_layer(&mut t, "a")["parentId"], json!("g2"));
    assert_eq!(get_layer(&mut t, "b")["parentId"], json!("g2"));
    // g1 under its own child, and g2 under itself: both skipped.
    assert!(get_layer(&mut t, "g1").get("parentId").is_none());
    assert_eq!(get_layer(&mut t, "g2")["parentId"], json!("g1"));
    assert_eq!(get_layer(&mut t, "ghost"), Value::Null);
    let _ = call(
        &mut t,
        "owner",
        "moveLayers",
        json!({ "moves": [["a", null]], "updatedAt": "6" }),
    );
    assert!(get_layer(&mut t, "a").get("parentId").is_none());
}

#[test]
fn layers_read_bottom_to_top() {
    let mut t = app();
    add(&mut t, with(layer("c"), "layerIndex", json!(0)));
    add(&mut t, with(layer("a"), "layerIndex", json!(2)));
    add(&mut t, with(layer("b"), "layerIndex", json!(1)));
    assert_eq!(layer_ids(&mut t), ["c", "b", "a"]);
    let _ = call(
        &mut t,
        "owner",
        "reorderLayers",
        json!({ "order": [["a", 0], ["c", 5]], "updatedAt": "2" }),
    );
    assert_eq!(layer_ids(&mut t), ["a", "b", "c"]);
    let _ = call(
        &mut t,
        "owner",
        "moveLayer",
        json!({ "id": "a", "parentId": "b", "layerIndex": 9, "updatedAt": "3" }),
    );
    let a = get_layer(&mut t, "a");
    assert_eq!((&a["parentId"], &a["layerIndex"]), (&json!("b"), &json!(9)));
}

#[test]
fn bring_to_front_and_send_to_back() {
    let mut t = app();
    add(&mut t, with(layer("a"), "layerIndex", json!(3)));
    add(&mut t, with(layer("b"), "layerIndex", json!(4)));
    add(&mut t, with(layer("c"), "layerIndex", json!(5)));
    let _ = call(
        &mut t,
        "owner",
        "bringToFront",
        json!({ "id": "a", "updatedAt": "2" }),
    );
    assert_eq!(layer_ids(&mut t), ["b", "c", "a"]);
    assert_eq!(get_layer(&mut t, "a")["layerIndex"], json!(6));
    // Room below the bottom: only this layer moves.
    let _ = call(
        &mut t,
        "owner",
        "sendToBack",
        json!({ "id": "c", "updatedAt": "3" }),
    );
    assert_eq!(get_layer(&mut t, "c")["layerIndex"], json!(3));
    assert_eq!(get_layer(&mut t, "b")["layerIndex"], json!(4));
}

#[test]
fn send_to_back_at_zero_shifts_the_rest() {
    let mut t = app();
    add(&mut t, with(layer("a"), "layerIndex", json!(0)));
    add(&mut t, with(layer("b"), "layerIndex", json!(1)));
    let _ = call(
        &mut t,
        "owner",
        "sendToBack",
        json!({ "id": "b", "updatedAt": "3" }),
    );
    assert_eq!(layer_ids(&mut t), ["b", "a"]);
    assert_eq!(get_layer(&mut t, "b")["layerIndex"], json!(0));
    assert_eq!(get_layer(&mut t, "a")["layerIndex"], json!(1));
}

#[test]
fn clear_layers_is_the_owners() {
    let mut t = app();
    add(&mut t, layer("a"));
    add(&mut t, layer("b"));
    assert_eq!(
        code(t.as_("ada").call("clearLayers", json!({}))),
        "OwnerOnly"
    );
    let _ = call(&mut t, "owner", "clearLayers", json!({}));
    assert!(layer_ids(&mut t).is_empty());
    assert_eq!(
        view(&mut t, "owner", "getDocument", json!({}))["layerCount"],
        json!(0)
    );
}

/// v1 merged two writes to one layer by `updatedAt`. One log orders them now:
/// the later call wins whatever clock it carries, and both members' layers
/// survive.
#[test]
fn every_editors_write_lands_and_the_later_one_wins() {
    let mut t = app();
    let _ = call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    add(&mut t, layer("shared"));
    let _ = call(&mut t, "bob", "addLayer", json!({ "layer": layer("bobs") }));
    let _ = call(
        &mut t,
        "bob",
        "updateLayer",
        json!({ "id": "shared", "name": "bob", "updatedAt": "100" }),
    );
    let _ = call(
        &mut t,
        "owner",
        "updateLayer",
        json!({ "id": "shared", "name": "owner", "updatedAt": "50" }),
    );
    assert_eq!(get_layer(&mut t, "shared")["name"], json!("owner"));
    assert_eq!(layer_ids(&mut t).len(), 2);
}

// ── cursors ──────────────────────────────────────────────────────────────────

#[test]
fn a_cursor_belongs_to_whoever_moved_it() {
    let mut t = app();
    let _ = call(
        &mut t,
        "gus",
        "updateCursor",
        json!({ "x": "10", "y": "-4", "updatedAt": "3" }),
    );
    let _ = call(
        &mut t,
        "gus",
        "updateCursor",
        json!({ "x": "80", "y": "80", "updatedAt": "4" }),
    );
    let _ = call(
        &mut t,
        "bob",
        "updateCursor",
        json!({ "x": "1", "y": "2", "updatedAt": "5" }),
    );
    let cursors = view(&mut t, "owner", "getCursors", json!({}));
    assert_eq!(
        cursors,
        json!([
            { "identity": "bob", "account": "bob", "x": 1, "y": 2, "updatedAt": 5 },
            { "identity": "gus", "account": "gus", "x": 80, "y": 80, "updatedAt": 4 },
        ])
    );
    assert!(t
        .events_for("cy")
        .iter()
        .any(|(n, d)| n == "CursorMoved" && d == &json!({ "identity": "gus" })));
}

// ── access and the wire ──────────────────────────────────────────────────────

#[test]
fn outsiders_and_anonymous_callers_are_refused_by_the_node() {
    let mut t = app();
    assert!(matches!(
        t.anonymous().view("getDocument", json!({})),
        Err(Failure::Refused { status: 401, .. })
    ));
    assert!(matches!(
        t.as_("mallory").view("getLayers", json!({})),
        Err(Failure::Refused { status: 404, .. })
    ));
    assert!(matches!(
        t.as_("mallory").call(
            "join",
            json!({ "username": "m", "avatar": null, "timestamp": "1" })
        ),
        Err(Failure::Refused { status: 404, .. })
    ));
}

#[test]
fn wire_checks() {
    let mut t = app();
    assert_eq!(
        code(
            t.as_("owner")
                .call("add_layer", json!({ "layer": layer("x") }))
        ),
        "UnknownMethod"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .view("addLayer", json!({ "layer": layer("x") }))
        ),
        "NotAView"
    );
    // u64 arguments are decimal strings; v1's snake_case names are unknown keys.
    assert_eq!(
        code(t.as_("owner").call(
            "updateCursor",
            json!({ "x": "1", "y": "1", "updatedAt": 3 })
        )),
        "BadArgs"
    );
    assert_eq!(
        code(t.as_("owner").call(
            "updateCursor",
            json!({ "x": "1", "y": "1", "updated_at": "3" })
        )),
        "BadArgs"
    );
}

// ── file retention ───────────────────────────────────────────────────────────

const RELEASE_GRACE_MS: u64 = 86_400_000; // mirrors the app's grace

/// A write that sweeps: replace a throwaway layer's file twice.
fn sweep(t: &mut TestApp) {
    for n in [200, 201] {
        let id = upload(t, n);
        add(t, with(layer("sweeper"), "blobId", json!(id)));
    }
}

/// Let the grace pass, then sweep.
fn lapse(t: &mut TestApp) {
    t.advance(RELEASE_GRACE_MS + 1);
    sweep(t);
}

/// Keep a distinct file of the document and answer its id.
fn upload(t: &mut TestApp, n: u8) -> String {
    let id = t
        .as_("owner")
        .call_with_body("uploadBlob", json!({}), &[1, n])
        .expect("kept");
    id.as_str().expect("an id").to_owned()
}

fn commit(t: &mut TestApp, layer: &str, blob: &str) {
    let args = json!({ "id": layer, "blobId": blob, "width": 1, "height": 1, "updatedAt": "2" });
    let _ = call(t, "owner", "updateLayerContent", args);
}

fn commit_mask(t: &mut TestApp, layer: &str, mask: Value) {
    let args = json!({ "id": layer, "maskBlobId": mask, "updatedAt": "2" });
    let _ = call(t, "owner", "updateLayerMask", args);
}

/// A layer on file `n`, then `commits` further states: ids oldest first.
fn layer_with_states(t: &mut TestApp, commits: u8) -> Vec<String> {
    let first = upload(t, 0);
    add(t, with(layer("l1"), "blobId", json!(first)));
    let mut ids = vec![first];
    for n in 1..=commits {
        let id = upload(t, n);
        commit(t, "l1", &id);
        ids.push(id);
    }
    ids
}

#[test]
fn the_twenty_first_commit_releases_the_first_state_after_the_grace() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 20);
    // The first state and 19 more are retained, the current one is the 21st.
    assert_eq!(t.blob_refs(&ids[0]), 1, "20 earlier states are kept");
    let id = upload(&mut t, 21);
    commit(&mut t, "l1", &id);
    assert_eq!(
        t.blob_refs(&ids[0]),
        1,
        "a candidate, held through the grace"
    );
    t.advance(RELEASE_GRACE_MS - 1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&ids[0]), 1, "one tick short of the grace");
    t.advance(1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&ids[0]), 0, "the oldest state is released");
    assert_eq!(t.blob_refs(&ids[1]), 1);
    assert_eq!(t.blob_refs(&id), 1);
}

#[test]
fn a_file_another_layer_or_a_retained_state_uses_is_not_released() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 0);
    // A second layer on the same bytes, and the same bytes again in the history.
    add(&mut t, with(layer("l2"), "blobId", json!(ids[0])));
    for n in 1..=21 {
        let id = upload(&mut t, n);
        commit(&mut t, "l1", &id);
    }
    assert_eq!(t.blob_refs(&ids[0]), 1, "l2 still shows it");
    commit(&mut t, "l2", &ids[0]);
    // l1's history lost it; l2 now shows the same file as before.
    let other = upload(&mut t, 50);
    commit(&mut t, "l2", &other);
    assert_eq!(t.blob_refs(&ids[0]), 1, "l2 keeps it as a retained state");
}

#[test]
fn bytes_that_recur_in_the_history_are_released_with_the_last_use() {
    let mut t = app();
    let a = upload(&mut t, 1);
    let b = upload(&mut t, 2);
    add(&mut t, with(layer("l1"), "blobId", json!(a)));
    commit(&mut t, "l1", &b);
    commit(&mut t, "l1", &a);
    commit(&mut t, "l1", &b);
    for n in 3..=21 {
        let id = upload(&mut t, n);
        commit(&mut t, "l1", &id);
    }
    // history: a, b, a, b, 3..=21 (23 entries, 20 kept): the first a and b age out,
    // the second ones stay.
    assert_eq!(t.blob_refs(&a), 1);
    assert_eq!(t.blob_refs(&b), 1);
    for n in 22..=25 {
        let id = upload(&mut t, n);
        commit(&mut t, "l1", &id);
    }
    lapse(&mut t);
    assert_eq!(t.blob_refs(&a), 0);
    assert_eq!(t.blob_refs(&b), 0);
}

#[test]
fn a_mask_is_retained_and_released_like_content() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 0);
    let m = upload(&mut t, 90);
    commit_mask(&mut t, "l1", json!(m));
    commit_mask(&mut t, "l1", Value::Null);
    assert_eq!(t.blob_refs(&m), 1, "removing a mask keeps it for undo");
    for n in 1..=20 {
        let id = upload(&mut t, n);
        commit(&mut t, "l1", &id);
    }
    lapse(&mut t);
    assert_eq!(t.blob_refs(&m), 0, "the oldest state, a mask, aged out");
    assert_eq!(t.blob_refs(&ids[0]), 1);
}

#[test]
fn replacing_a_layer_by_its_id_keeps_its_old_file_as_a_state() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 0);
    let id = upload(&mut t, 7);
    add(&mut t, with(layer("l1"), "blobId", json!(id)));
    assert_eq!(t.blob_refs(&ids[0]), 1, "kept as a state");
    assert_eq!(t.blob_refs(&id), 1);
}

#[test]
fn delete_layer_releases_its_files_but_not_a_shared_one() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 3);
    let m = upload(&mut t, 90);
    commit_mask(&mut t, "l1", json!(m));
    add(&mut t, with(layer("l2"), "blobId", json!(ids[1])));
    let _ = call(&mut t, "owner", "deleteLayer", json!({ "id": "l1" }));
    lapse(&mut t);
    for (i, id) in ids.iter().enumerate() {
        assert_eq!(t.blob_refs(id), usize::from(i == 1), "state {i}");
    }
    assert_eq!(t.blob_refs(&m), 0);
}

#[test]
fn clear_releases_every_file() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 3);
    let loose = upload(&mut t, 99);
    let _ = call(&mut t, "owner", "clearLayers", json!({}));
    lapse(&mut t);
    for id in ids.iter().chain([&loose]) {
        assert_eq!(t.blob_refs(id), 0);
    }
}

fn history(t: &mut TestApp, layer: &str) -> Vec<String> {
    let v = view(t, "bob", "getHistory", json!({ "id": layer }));
    serde_json::from_value(v).expect("a list of ids")
}

#[test]
fn history_lists_a_layers_earlier_states_oldest_first() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 3);
    assert_eq!(
        history(&mut t, "l1"),
        ids[..3].to_vec(),
        "the current one is not history"
    );
    assert!(history(&mut t, "missing").is_empty());
}

#[test]
fn history_is_kept_per_layer() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 2);
    let other = upload(&mut t, 80);
    add(&mut t, with(layer("l2"), "blobId", json!(other)));
    let next = upload(&mut t, 81);
    commit(&mut t, "l2", &next);
    assert_eq!(history(&mut t, "l1"), ids[..2].to_vec());
    assert_eq!(history(&mut t, "l2"), vec![other]);
}

#[test]
fn history_stops_at_the_retention_limit() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 25);
    assert_eq!(
        history(&mut t, "l1"),
        ids[5..25].to_vec(),
        "the 20 newest earlier states"
    );
}

#[test]
fn history_leaves_out_mask_states() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 1);
    let m = upload(&mut t, 90);
    commit_mask(&mut t, "l1", json!(m));
    commit_mask(&mut t, "l1", Value::Null);
    let id = upload(&mut t, 2);
    commit(&mut t, "l1", &id);
    assert_eq!(history(&mut t, "l1"), vec![ids[0].clone(), ids[1].clone()]);
}

#[test]
fn history_is_gone_with_a_deleted_layer_and_after_clear() {
    let mut t = app();
    layer_with_states(&mut t, 2);
    let _ = call(&mut t, "owner", "deleteLayer", json!({ "id": "l1" }));
    assert!(history(&mut t, "l1").is_empty());
    let first = upload(&mut t, 70);
    add(&mut t, with(layer("l3"), "blobId", json!(first)));
    let next = upload(&mut t, 71);
    commit(&mut t, "l3", &next);
    assert_eq!(history(&mut t, "l3").len(), 1);
    let _ = call(&mut t, "owner", "clearLayers", json!({}));
    assert!(history(&mut t, "l3").is_empty());
}

#[test]
fn a_write_sweeps_unreferenced_files_after_the_grace_and_spares_new_ones() {
    let mut t = app();
    let old = upload(&mut t, 1);
    let ids = layer_with_states(&mut t, 0);
    let next = upload(&mut t, 3);
    commit(&mut t, "l1", &next);
    assert_eq!(t.blob_refs(&old), 1, "first seen unnamed: a candidate");
    t.advance(RELEASE_GRACE_MS);
    let fresh = upload(&mut t, 2);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&old), 0, "unnamed for the whole grace");
    assert_eq!(t.blob_refs(&fresh), 1, "uploaded a moment ago");
    assert_eq!(t.blob_refs(&ids[0]), 1);
    assert_eq!(t.blob_refs(&next), 1);
}

/// Fill a layer's states so `ids[0]` ages out into the candidates: answers it.
fn age_out_first_state(t: &mut TestApp) -> String {
    let ids = layer_with_states(t, 20);
    let id = upload(t, 21);
    commit(t, "l1", &id);
    ids[0].clone()
}

#[test]
fn a_candidate_named_again_is_kept() {
    let mut t = app();
    let f = age_out_first_state(&mut t);
    t.advance(RELEASE_GRACE_MS - 1);
    add(&mut t, with(layer("l2"), "blobId", json!(f)));
    lapse(&mut t);
    assert_eq!(t.blob_refs(&f), 1, "l2 names it");
    assert_eq!(get_layer(&mut t, "l2")["blobId"], json!(f));
}

#[test]
fn a_reupload_ends_the_candidacy() {
    let mut t = app();
    let f = age_out_first_state(&mut t);
    t.advance(RELEASE_GRACE_MS - 1);
    assert_eq!(upload(&mut t, 0), f, "identical bytes, the same id");
    t.advance(2);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1, "the grace restarted");
}

#[test]
fn a_file_released_between_upload_and_attach_is_never_left_dangling() {
    let mut t = app();
    let f = age_out_first_state(&mut t);
    // Bob re-uploads the same bytes, then F's grace runs out before he attaches.
    assert_eq!(upload(&mut t, 0), f);
    t.advance(RELEASE_GRACE_MS + 1);
    sweep(&mut t);
    let attach = t.as_("owner").call(
        "addLayer",
        json!({ "layer": with(layer("l2"), "blobId", json!(f)) }),
    );
    match attach {
        Ok(_) => assert!(t.blob_refs(&f) > 0, "attached, so held"),
        Err(e) => assert_eq!(code(Err(e)), "Invalid"),
    }
}

#[test]
fn naming_a_file_the_document_does_not_hold_is_refused() {
    let mut t = app();
    let ids = layer_with_states(&mut t, 0);
    let unknown = blob('c');
    let add_it = json!({ "layer": with(layer("l2"), "blobId", json!(unknown)) });
    let set = json!({ "id": "l1", "blobId": unknown, "width": 1, "height": 1, "updatedAt": "2" });
    let mask = json!({ "id": "l1", "maskBlobId": unknown, "updatedAt": "2" });
    for (method, args) in [
        ("addLayer", add_it),
        ("updateLayerContent", set),
        ("updateLayerMask", mask),
    ] {
        assert_eq!(
            code(t.as_("owner").call(method, args)),
            "Invalid",
            "{method}"
        );
    }
    assert_eq!(get_layer(&mut t, "l1")["blobId"], json!(ids[0]));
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

/// Keeps `bytes` as a file of the document and answers its id.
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
fn only_an_editor_makes_a_link_and_only_for_a_file_the_document_holds() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    assert_eq!(code(share(&mut t, "bob", &f)), "ViewOnly");
    assert_eq!(code(share(&mut t, "gus", &f)), "ViewOnly");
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
    lapse(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
    assert_eq!(code(get_shared(&mut t, &token_of(&link))), "Forbidden");
}

#[test]
fn a_file_a_share_names_is_not_released() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    shared(&mut t, "owner", &f);
    // A layer comes and goes; the share still names the file.
    add(&mut t, with(layer("a"), "blobId", json!(f)));
    call(&mut t, "owner", "deleteLayer", json!({ "id": "a" }));
    lapse(&mut t);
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
    lapse(&mut t);
    assert_eq!(t.blob_refs(&f), 1, "bob's share still names it");
    call(&mut t, "bob", "revokeShares", json!({}));
    t.advance(RELEASE_GRACE_MS - 1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1, "one tick short of the grace");
    t.advance(1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn a_file_a_layer_names_survives_the_last_revoke() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    add(&mut t, with(layer("a"), "blobId", json!(f)));
    shared(&mut t, "owner", &f);
    call(&mut t, "owner", "revokeShares", json!({}));
    lapse(&mut t);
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
    lapse(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
    assert_eq!(t.blob_refs(&g), 1);
}

#[test]
fn document_keeps_a_bounded_number_of_live_links() {
    let mut t = app();
    let f = upload_bytes(&mut t, b"png");
    for _ in 0..MAX_SHARES {
        shared(&mut t, "owner", &f);
    }
    assert_eq!(code(share(&mut t, "owner", &f)), "Invalid");
    call(&mut t, "owner", "revokeShares", json!({}));
    shared(&mut t, "owner", &f);
}
