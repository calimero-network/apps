//! The room on core's real wasmtime engine (`TestApp`): the 0.x `TestHost`
//! tests of the core 1.0 semantics method for method, and the access and wire
//! checks the iOS client relies on.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};

/// The owner (the room's creator, so its owner and only admin), members `bob`
/// and `cy`, an org admin `ada`, the org's owner is `owner`, and a guest `gus`.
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

/// A cube as the iOS client sends it: every field present, the
/// contract-stamped ones forged.
fn cube(id: &str) -> Value {
    json!({
        "id": id,
        "data": { "kind": "cube" },
        "transform": {
            "position": { "x": 0.0, "y": 0.0, "z": -1.0 },
            "rotation": { "x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0 },
            "scale": { "x": 1.0, "y": 1.0, "z": 1.0 }
        },
        "color": "3A86FF",
        "lockedBy": "someone",
        "createdBy": "forged",
        "createdAt": 1,
        "updatedAt": 1,
        "version": 0
    })
}

fn object(t: &mut TestApp, id: &str) -> Value {
    view(t, "owner", "getObject", json!({ "id": id }))
}

// ── The 0.x core 1.0 tests ───────────────────────────────────────────────────

#[test]
fn the_creator_is_admin_and_attribution_comes_from_the_caller() {
    let mut t = app();
    assert_eq!(view(&mut t, "owner", "whoami", json!({})), json!("owner"));
    assert_eq!(view(&mut t, "owner", "myRole", json!({})), json!("admin"));

    assert_eq!(
        call(
            &mut t,
            "owner",
            "addObject",
            json!({ "object": cube("o1") })
        ),
        json!("o1")
    );
    let placed = object(&mut t, "o1");
    assert_eq!(
        placed["createdBy"],
        json!("owner"),
        "a client cannot attribute an object"
    );
    assert_eq!(
        placed["lockedBy"],
        json!(null),
        "a client cannot pre-lock an object"
    );
    assert_eq!(
        placed["createdAt"],
        json!(common::T0),
        "the leader stamps the record, as a JSON number"
    );
    assert_eq!(placed["version"], json!(1));
}

#[test]
fn a_viewer_cannot_edit_but_an_org_admin_can() {
    let mut t = app();
    assert_eq!(view(&mut t, "bob", "myRole", json!({})), json!("viewer"));
    assert_eq!(view(&mut t, "bob", "canEdit", json!({})), json!(false));
    assert_eq!(
        code(
            t.as_("bob")
                .call("addObject", json!({ "object": cube("o1") }))
        ),
        "Forbidden"
    );

    assert_eq!(view(&mut t, "ada", "myRole", json!({})), json!("admin"));
    assert_eq!(view(&mut t, "ada", "canEdit", json!({})), json!(true));
    call(&mut t, "ada", "addObject", json!({ "object": cube("o1") }));
    call(&mut t, "ada", "clearObjects", json!({}));
    assert_eq!(view(&mut t, "ada", "getObjects", json!({})), json!([]));
    // An org admin is not a room admin: the roster shows the room's own roles.
    assert_eq!(
        view(&mut t, "owner", "getRole", json!({ "member": "ada" })),
        json!("viewer")
    );
}

#[test]
fn an_org_admin_breaks_a_lock_a_member_cannot() {
    let mut t = app();
    call(
        &mut t,
        "owner",
        "addObject",
        json!({ "object": cube("o1") }),
    );
    call(&mut t, "owner", "lockObject", json!({ "id": "o1" }));
    assert_eq!(object(&mut t, "o1")["lockedBy"], json!("owner"));

    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    call(&mut t, "bob", "unlockObject", json!({ "id": "o1" }));
    assert_eq!(object(&mut t, "o1")["lockedBy"], json!("owner"));
    // Nor may bob move, recolour or delete what the owner holds.
    call(
        &mut t,
        "bob",
        "updateColor",
        json!({ "id": "o1", "color": "FF006E" }),
    );
    call(&mut t, "bob", "deleteObject", json!({ "id": "o1" }));
    assert_eq!(object(&mut t, "o1")["color"], json!("3A86FF"));

    call(&mut t, "ada", "unlockObject", json!({ "id": "o1" }));
    assert_eq!(object(&mut t, "o1")["lockedBy"], json!(null));
}

#[test]
fn presence_is_one_camera_per_member() {
    let mut t = app();
    let at = |x: f64| {
        json!({
            "cameraPosition": { "x": x, "y": 0.0, "z": 0.0 },
            "cameraRotation": { "x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0 }
        })
    };
    call(&mut t, "bob", "updatePresence", at(1.0));
    call(&mut t, "bob", "updatePresence", at(2.0));
    let poses = view(&mut t, "owner", "getPresence", json!({}));
    let poses = poses.as_array().expect("a list");
    assert_eq!(poses.len(), 1);
    assert_eq!(poses[0]["member"], json!("bob"));
    assert_eq!(poses[0]["identity"], json!("bob"));
    assert_eq!(poses[0]["cameraPosition"]["x"], json!(2.0));
}

#[test]
fn edits_advance_the_leader_clock() {
    let mut t = app();
    call(
        &mut t,
        "owner",
        "addObject",
        json!({ "object": cube("o1") }),
    );
    let before = object(&mut t, "o1");
    t.advance(5);
    call(
        &mut t,
        "owner",
        "updateColor",
        json!({ "id": "o1", "color": "FF006E" }),
    );
    let after = object(&mut t, "o1");
    assert_eq!(after["color"], json!("FF006E"));
    assert!(after["updatedAt"].as_u64() > before["updatedAt"].as_u64());
    assert!(after["version"].as_u64() > before["version"].as_u64());

    // Without the clock moving, a record clock still never stands still.
    call(
        &mut t,
        "owner",
        "updateColor",
        json!({ "id": "o1", "color": "000000" }),
    );
    let again = object(&mut t, "o1");
    assert_eq!(
        again["updatedAt"].as_u64(),
        after["updatedAt"].as_u64().map(|v| v + 1)
    );
}

#[test]
fn events_carry_a_named_id() {
    let mut t = app();
    call(
        &mut t,
        "owner",
        "addObject",
        json!({ "object": cube("o1") }),
    );
    assert_eq!(
        t.events_for("bob"),
        [("ObjectAdded".to_owned(), json!({ "id": "o1" }))]
    );
}

// ── Roles and ownership ──────────────────────────────────────────────────────

#[test]
fn roles_are_granted_by_room_admins_to_accounts_of_the_org() {
    let mut t = app();
    // An org admin passes the edit gates but grants nothing.
    assert_eq!(
        code(t.as_("ada").call("grantEditor", json!({ "member": "bob" }))),
        "Forbidden"
    );
    // Someone outside the org cannot be named.
    assert_eq!(
        code(
            t.as_("owner")
                .call("grantEditor", json!({ "member": "mallory" }))
        ),
        "Invalid"
    );

    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    assert_eq!(view(&mut t, "bob", "myRole", json!({})), json!("editor"));
    call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "Bob", "avatar": null }),
    );
    call(
        &mut t,
        "cy",
        "join",
        json!({ "username": "Cy", "avatar": null }),
    );
    assert_eq!(
        view(&mut t, "owner", "listRoles", json!({})),
        json!([
            { "member": "bob", "role": "editor" },
            { "member": "cy", "role": "viewer" }
        ])
    );

    call(&mut t, "owner", "revokeEditor", json!({ "member": "bob" }));
    assert_eq!(view(&mut t, "bob", "myRole", json!({})), json!("viewer"));
    assert_eq!(
        names(&t, "cy"),
        ["RoleUpdated", "MemberJoined", "MemberJoined", "RoleUpdated"]
    );
}

#[test]
fn ownership_moves_the_name_and_the_admin_tier() {
    let mut t = app();
    assert_eq!(
        code(t.as_("bob").call("renameRoom", json!({ "name": "Mine" }))),
        "Forbidden"
    );
    call(&mut t, "owner", "renameRoom", json!({ "name": "Studio" }));
    assert_eq!(
        view(&mut t, "bob", "getRoom", json!({}))["name"],
        json!("Studio")
    );

    call(
        &mut t,
        "owner",
        "transferOwnership",
        json!({ "newOwner": "bob" }),
    );
    let room = view(&mut t, "bob", "getRoom", json!({}));
    assert_eq!(room["owner"], json!("bob"));
    assert_eq!(view(&mut t, "bob", "myRole", json!({})), json!("admin"));
    // The former owner is no longer a room admin (the harness's `owner` also
    // owns the org, so `myRole` still reads admin through the org).
    assert_eq!(
        view(&mut t, "bob", "getRole", json!({ "member": "owner" })),
        json!("viewer")
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("grantEditor", json!({ "member": "cy" }))
        ),
        "Forbidden"
    );
    assert_eq!(
        code(t.as_("owner").call("renameRoom", json!({ "name": "Back" }))),
        "Forbidden"
    );
    call(&mut t, "bob", "renameRoom", json!({ "name": "Bob's" }));
    assert_eq!(
        names(&t, "cy"),
        ["RoomUpdated", "OwnerTransferred", "RoomUpdated"]
    );
}

// ── Members, comments, world map ─────────────────────────────────────────────

#[test]
fn a_member_joins_once_and_renames_only_themselves() {
    let mut t = app();
    call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "Bob", "avatar": null }),
    );
    call(
        &mut t,
        "bob",
        "join",
        json!({ "username": "Robert", "avatar": null }),
    );
    let members = view(&mut t, "owner", "getMembers", json!({}));
    assert_eq!(
        members[0]["username"],
        json!("Bob"),
        "a second join changes nothing"
    );
    assert_eq!(members[0]["joinedAt"], json!(common::T0));

    call(
        &mut t,
        "bob",
        "updateMemberUsername",
        json!({ "username": "Robert" }),
    );
    call(
        &mut t,
        "cy",
        "updateMemberUsername",
        json!({ "username": "Not joined" }),
    );
    let members = view(&mut t, "owner", "getMembers", json!({}));
    assert_eq!(members.as_array().map(Vec::len), Some(1));
    assert_eq!(members[0]["username"], json!("Robert"));
    assert_eq!(
        view(&mut t, "owner", "getRoom", json!({}))["memberCount"],
        json!(1)
    );
}

#[test]
fn comments_are_deleted_by_their_author_or_an_admin() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    call(&mut t, "owner", "grantEditor", json!({ "member": "cy" }));
    let note = |id: &str| json!({ "id": id, "text": "here", "position": { "x": 1.0, "y": 0.5, "z": 0.0 } });
    call(&mut t, "bob", "addComment", note("c1"));
    call(&mut t, "bob", "addComment", note("c2"));
    assert_eq!(
        view(&mut t, "owner", "getComments", json!({}))[0]["author"],
        json!("bob")
    );

    assert_eq!(
        code(t.as_("cy").call("deleteComment", json!({ "id": "c1" }))),
        "Forbidden"
    );
    assert_eq!(
        code(t.as_("gus").call("addComment", note("c3"))),
        "Forbidden"
    );
    call(&mut t, "bob", "deleteComment", json!({ "id": "c1" }));
    call(&mut t, "ada", "deleteComment", json!({ "id": "c2" }));
    assert_eq!(view(&mut t, "owner", "getComments", json!({})), json!([]));
}

#[test]
fn the_world_map_is_published_by_editors() {
    let mut t = app();
    let map = call_body(&mut t, "owner", b"map");
    assert_eq!(
        code(t.as_("bob").call("setWorldMap", json!({ "blobId": map }))),
        "Forbidden"
    );
    call(&mut t, "owner", "setWorldMap", json!({ "blobId": map }));
    assert_eq!(
        view(&mut t, "bob", "getRoom", json!({}))["worldMapBlob"],
        json!(map)
    );
    assert_eq!(names(&t, "bob"), ["AnchorsUpdated"]);
}

#[test]
fn files_are_sent_as_a_byte_body_and_stream_back_to_members() {
    let mut t = app();
    let map = b"an ARWorldMap".to_vec();
    assert_eq!(
        code(t.as_("bob").call_with_body("uploadBlob", json!({}), &map)),
        "Forbidden",
        "a viewer sends no files"
    );
    let id = call_body(&mut t, "owner", &map);
    assert_eq!(id.len(), 64, "the file's id");
    call(&mut t, "owner", "setWorldMap", json!({ "blobId": id }));
    assert_eq!(
        view(&mut t, "bob", "getRoom", json!({}))["worldMapBlob"],
        json!(id)
    );
    t.as_("bob")
        .view("blob", json!({ "id": id }))
        .expect("any member reads it");
    assert_eq!(t.last_stream_bytes(), Some(map));
    assert_eq!(
        code(t.as_("owner").call_with_body("uploadBlob", json!({}), b"")),
        "Invalid"
    );
    assert_eq!(
        code(t.as_("bob").view("blob", json!({ "id": "ab".repeat(32) }))),
        "Invalid"
    );

    // A new world map or scan lets go of the one it replaces.
    let next = call_body(&mut t, "owner", b"another map");
    call(&mut t, "owner", "setWorldMap", json!({ "blobId": next }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 0);
    let first = call_body(&mut t, "owner", b"{\"walls\":[]}");
    call(&mut t, "owner", "setRoomScan", scan(&first));
    assert_eq!(t.blob_refs(&first), 1);
    let second = call_body(&mut t, "owner", b"{\"walls\":[1]}");
    call(&mut t, "owner", "setRoomScan", scan(&second));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&first), 0);
    call(&mut t, "owner", "clearRoomScan", json!({}));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&second), 0);
    assert_eq!(t.blob_refs(&next), 1, "the world map stays");
}

fn call_body(t: &mut TestApp, who: &str, body: &[u8]) -> String {
    t.as_(who)
        .call_with_body("uploadBlob", json!({}), body)
        .expect("uploadBlob")
        .as_str()
        .expect("an id")
        .to_owned()
}

// ── Room scan ────────────────────────────────────────────────────────────────

fn scan(json_blob: &str) -> Value {
    json!({
        "jsonBlob": json_blob,
        // A u64 parameter is a decimal string on the wire.
        "jsonSize": "4096",
        "usdzBlob": null,
        "usdzSize": null,
        "width": 5.2, "length": 4.1, "height": 2.6,
        "objectCount": 6,
        "sample": false
    })
}

#[test]
fn a_scan_is_published_replaced_and_cleared() {
    let mut t = app();
    assert_eq!(view(&mut t, "bob", "getRoomScan", json!({})), json!(null));
    assert_eq!(
        code(t.as_("bob").call("setRoomScan", scan("a"))),
        "Forbidden"
    );
    let (a, b) = (
        call_body(&mut t, "owner", b"a"),
        call_body(&mut t, "owner", b"b"),
    );
    assert_eq!(call(&mut t, "owner", "setRoomScan", scan(&a)), json!("1"));
    assert_eq!(call(&mut t, "owner", "setRoomScan", scan(&b)), json!("2"));
    let current = view(&mut t, "bob", "getRoomScan", json!({}));
    assert_eq!(current["jsonBlob"], json!(b));
    assert_eq!(
        current["jsonSize"],
        json!(4096),
        "a record keeps JSON numbers"
    );
    assert_eq!(current["version"], json!(2));
    assert_eq!(current["scannedBy"], json!("owner"));
    assert_eq!(
        current["scannedAt"],
        json!(common::T0 + 1),
        "never behind the scan it replaces"
    );

    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    assert_eq!(
        code(t.as_("bob").call("clearRoomScan", json!({}))),
        "Forbidden"
    );
    call(&mut t, "ada", "clearRoomScan", json!({}));
    assert_eq!(view(&mut t, "bob", "getRoomScan", json!({})), json!(null));
    assert_eq!(
        t.events_for("cy")
            .into_iter()
            .filter(|(n, _)| n == "RoomScanUpdated")
            .map(|(_, d)| d)
            .collect::<Vec<_>>(),
        [
            json!({ "id": "1" }),
            json!({ "id": "2" }),
            json!({ "id": "0" })
        ]
    );
}

#[test]
fn a_scan_must_name_its_model_and_be_room_sized() {
    let mut t = app();
    assert_eq!(
        code(t.as_("owner").call("setRoomScan", scan(" "))),
        "Invalid"
    );
    let mut huge = scan("a");
    huge["width"] = json!(61.0);
    assert_eq!(code(t.as_("owner").call("setRoomScan", huge)), "Invalid");
    let mut flat = scan("a");
    flat["height"] = json!(0.0);
    assert_eq!(code(t.as_("owner").call("setRoomScan", flat)), "Invalid");
    assert_eq!(view(&mut t, "owner", "getRoomScan", json!({})), json!(null));
}

// ── Objects ──────────────────────────────────────────────────────────────────

#[test]
fn furniture_must_name_a_catalogue_item() {
    let mut t = app();
    let mut sofa = cube("f1");
    sofa["data"] = json!({ "kind": "furniture", "item": "sofa" });
    call(&mut t, "owner", "addObject", json!({ "object": sofa }));
    assert_eq!(
        object(&mut t, "f1")["data"],
        json!({ "kind": "furniture", "item": "sofa" })
    );
    let mut nameless = cube("f2");
    nameless["data"] = json!({ "kind": "furniture", "item": "" });
    assert_eq!(
        code(
            t.as_("owner")
                .call("addObject", json!({ "object": nameless }))
        ),
        "Invalid"
    );
}

#[test]
fn a_transform_moves_an_object_and_the_room_counts_it() {
    let mut t = app();
    call(
        &mut t,
        "owner",
        "addObject",
        json!({ "object": cube("o1") }),
    );
    let moved = json!({
        "position": { "x": 1.5, "y": 0.0, "z": -2.0 },
        "rotation": { "x": 0.0, "y": 0.6, "z": 0.0, "w": 0.8 },
        "scale": { "x": 2.0, "y": 2.0, "z": 2.0 }
    });
    call(
        &mut t,
        "owner",
        "updateTransform",
        json!({ "id": "o1", "transform": moved.clone() }),
    );
    assert_eq!(object(&mut t, "o1")["transform"], moved);
    let room = view(&mut t, "owner", "getRoom", json!({}));
    assert_eq!(room["objectCount"], json!(1));
    assert_eq!(room["version"], json!(2));

    call(&mut t, "owner", "deleteObject", json!({ "id": "o1" }));
    assert_eq!(object(&mut t, "o1"), json!(null));
    assert_eq!(
        names(&t, "bob"),
        ["ObjectAdded", "ObjectUpdated", "ObjectDeleted"]
    );
}

// ── Access and wire ──────────────────────────────────────────────────────────

#[test]
fn who_reaches_the_room() {
    let mut t = app();
    // A guest reaches the room as a viewer.
    assert_eq!(view(&mut t, "gus", "myRole", json!({})), json!("viewer"));
    call(
        &mut t,
        "gus",
        "join",
        json!({ "username": "Gus", "avatar": null }),
    );
    assert_eq!(
        t.anonymous().view("getRoom", json!({})),
        Err(Failure::Refused {
            status: 401,
            code: "UNAUTHENTICATED".to_owned()
        })
    );
    assert_eq!(
        t.as_("mallory").view("getRoom", json!({})),
        Err(Failure::Refused {
            status: 404,
            code: "NOT_FOUND".to_owned()
        })
    );
}

#[test]
fn methods_and_arguments_are_camel_case() {
    let mut t = app();
    assert_eq!(
        code(t.as_("owner").view("get_room", json!({}))),
        "UnknownMethod"
    );
    assert_eq!(
        code(
            t.as_("owner")
                .call("setWorldMap", json!({ "blob_id": "map" }))
        ),
        "BadArgs"
    );
    // A u64 parameter sent as a JSON number is refused.
    let mut numeric = scan("a");
    numeric["jsonSize"] = json!(4096);
    assert_eq!(code(t.as_("owner").call("setRoomScan", numeric)), "BadArgs");
    // Reads are views; a write is not.
    assert_eq!(
        code(
            t.as_("owner")
                .view("join", json!({ "username": "x", "avatar": null }))
        ),
        "NotAView"
    );
}

// ── Photos ───────────────────────────────────────────────────────────────────

/// The grace an unused file keeps, matching `RELEASE_GRACE_MS`.
const GRACE: u64 = 24 * 60 * 60 * 1000;

/// Runs a sweep by uploading some bytes no test looks at.
fn sweep(t: &mut TestApp) {
    call_body(t, "owner", b"sweep trigger");
}

fn age_and_sweep(t: &mut TestApp) {
    t.advance(GRACE);
    sweep(t);
}

fn photo(id: &str, blob: &str) -> Value {
    let mut o = cube(id);
    o["data"] = json!({ "kind": "image", "blobId": blob, "naturalWidth": 4, "naturalHeight": 3 });
    o
}

fn put(t: &mut TestApp, o: Value) {
    call(t, "owner", "addObject", json!({ "object": o }));
}

#[test]
fn deleting_the_only_photo_object_releases_its_file_after_the_grace() {
    let mut t = app();
    let f = call_body(&mut t, "owner", b"photo one");
    put(&mut t, photo("a", &f));
    call(&mut t, "owner", "deleteObject", json!({ "id": "a" }));
    assert_eq!(t.blob_refs(&f), 1);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn the_grace_boundary_is_exact() {
    let mut t = app();
    let f = call_body(&mut t, "owner", b"photo edge");
    put(&mut t, photo("a", &f));
    call(&mut t, "owner", "deleteObject", json!({ "id": "a" }));
    t.advance(GRACE - 1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
    t.advance(1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn a_photo_two_objects_share_is_released_with_the_last() {
    let mut t = app();
    let f = call_body(&mut t, "owner", b"photo two");
    put(&mut t, photo("a", &f));
    put(&mut t, photo("b", &f));
    call(&mut t, "owner", "deleteObject", json!({ "id": "a" }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
    call(&mut t, "owner", "deleteObject", json!({ "id": "b" }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn a_locked_photo_object_keeps_its_file_when_the_delete_is_refused() {
    let mut t = app();
    let f = call_body(&mut t, "owner", b"photo locked");
    put(&mut t, photo("a", &f));
    call(&mut t, "owner", "lockObject", json!({ "id": "a" }));
    call(&mut t, "ada", "deleteObject", json!({ "id": "a" }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
}

#[test]
fn clearing_the_scene_releases_every_photo_but_not_the_world_map_or_an_unused_upload() {
    let mut t = app();
    let (f, g, map, spare) = (
        call_body(&mut t, "owner", b"p1"),
        call_body(&mut t, "owner", b"p2"),
        call_body(&mut t, "owner", b"map"),
        call_body(&mut t, "owner", b"spare"),
    );
    call(&mut t, "owner", "setWorldMap", json!({ "blobId": map }));
    put(&mut t, photo("a", &f));
    put(&mut t, photo("b", &f));
    put(&mut t, photo("c", &g));
    call(&mut t, "owner", "clearObjects", json!({}));
    age_and_sweep(&mut t);
    assert_eq!((t.blob_refs(&f), t.blob_refs(&g)), (0, 0));
    assert_eq!((t.blob_refs(&map), t.blob_refs(&spare)), (1, 1));
}

#[test]
fn replacing_a_photo_object_releases_the_old_file_only_when_unused() {
    let mut t = app();
    let (f, g) = (
        call_body(&mut t, "owner", b"old"),
        call_body(&mut t, "owner", b"new"),
    );
    put(&mut t, photo("a", &f));
    put(&mut t, photo("b", &f));
    put(&mut t, photo("a", &g));
    age_and_sweep(&mut t);
    assert_eq!((t.blob_refs(&f), t.blob_refs(&g)), (1, 1));
    put(&mut t, cube("b"));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 0);
}

#[test]
fn a_photo_replaced_then_restored_within_the_grace_keeps_its_file() {
    let mut t = app();
    let (f, g) = (
        call_body(&mut t, "owner", b"first"),
        call_body(&mut t, "owner", b"second"),
    );
    put(&mut t, photo("a", &f));
    put(&mut t, photo("a", &g));
    t.advance(GRACE / 2);
    put(&mut t, photo("a", &f));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
}

#[test]
fn a_candidate_that_regained_a_use_is_not_dropped() {
    let mut t = app();
    let f = call_body(&mut t, "owner", b"regained");
    put(&mut t, photo("a", &f));
    call(&mut t, "owner", "deleteObject", json!({ "id": "a" }));
    call(&mut t, "owner", "setRoomScan", scan(&f));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
}

#[test]
fn attaching_a_file_the_room_does_not_hold_is_refused() {
    let mut t = app();
    let nope = "0".repeat(64);
    let r = t
        .as_("owner")
        .call("addObject", json!({ "object": photo("a", &nope) }));
    assert_eq!(code(r), "Invalid");
    assert_eq!(
        code(
            t.as_("owner")
                .call("setWorldMap", json!({ "blobId": nope }))
        ),
        "Invalid"
    );
    assert_eq!(
        code(t.as_("owner").call("setRoomScan", scan(&nope))),
        "Invalid"
    );
    let f = call_body(&mut t, "owner", b"held");
    let mut with_usdz = scan(&f);
    with_usdz["usdzBlob"] = json!(nope);
    assert_eq!(
        code(t.as_("owner").call("setRoomScan", with_usdz)),
        "Invalid"
    );
    assert!(view(&mut t, "bob", "getObjects", json!({}))
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn attaching_a_released_file_is_refused() {
    let mut t = app();
    let f = call_body(&mut t, "owner", b"gone");
    put(&mut t, photo("a", &f));
    call(&mut t, "owner", "deleteObject", json!({ "id": "a" }));
    age_and_sweep(&mut t);
    let r = t
        .as_("owner")
        .call("addObject", json!({ "object": photo("a", &f) }));
    assert_eq!(code(r), "Invalid");
}

#[test]
fn an_upload_racing_the_last_removal_never_leaves_a_dangling_id() {
    let mut t = app();
    call(&mut t, "owner", "grantEditor", json!({ "member": "bob" }));
    let f = call_body(&mut t, "owner", b"raced");
    put(&mut t, photo("a", &f));
    assert_eq!(call_body(&mut t, "bob", b"raced"), f);
    call(&mut t, "owner", "deleteObject", json!({ "id": "a" }));
    call(&mut t, "bob", "setWorldMap", json!({ "blobId": f }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
    t.as_("cy")
        .view("blob", json!({ "id": f }))
        .expect("still held");
}

#[test]
fn a_sweep_examines_a_bounded_batch_per_call() {
    let mut t = app();
    let ids: Vec<String> = (0..250u32)
        .map(|n| {
            call_body(
                &mut t,
                "owner",
                &[&[9u8; 40][..], &n.to_be_bytes()].concat(),
            )
        })
        .collect();
    for (n, id) in ids.iter().enumerate() {
        put(&mut t, photo(&format!("o{n}"), id));
    }
    call(&mut t, "owner", "clearObjects", json!({}));
    t.advance(GRACE);
    let held = |t: &TestApp| ids.iter().filter(|i| t.blob_refs(i) > 0).count();
    assert_eq!(held(&t), 250);
    sweep(&mut t);
    assert_eq!(held(&t), 150);
    sweep(&mut t);
    sweep(&mut t);
    assert_eq!(held(&t), 0);
}

#[test]
fn a_file_the_scan_names_survives_a_photo_delete() {
    let mut t = app();
    let f = call_body(&mut t, "owner", b"shared bytes");
    call(&mut t, "owner", "setRoomScan", scan(&f));
    put(&mut t, photo("a", &f));
    call(&mut t, "owner", "deleteObject", json!({ "id": "a" }));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&f), 1);
}
