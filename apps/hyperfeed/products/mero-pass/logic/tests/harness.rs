//! The vault on core's real wasmtime engine (`TestApp`): v1's `TestHost` tests
//! method for method, v1's storage-level write rules (capability masks, owner
//! stamps) as the method checks they became, and the access and wire checks v1
//! could not express.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use base64::prelude::{Engine as _, BASE64_STANDARD};
use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// The owner (the vault's creator, its first Admin), members `bob`, `carol` and
/// `dave`, and a guest, `gus`.
fn vault() -> TestApp {
    common::app(Org::new().members(["bob", "carol", "dave"]).guests(["gus"]))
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

/// The code of a refused call.
fn refused(t: &mut TestApp, who: &str, method: &str, args: Value) -> String {
    match t.as_(who).call(method, args) {
        Err(Failure::App { code, .. }) => code,
        other => panic!("{who} {method}: expected an app error, got {other:?}"),
    }
}

/// Device `n`'s raw public key: the shape of an uncompressed point.
fn raw(n: u8) -> Vec<u8> {
    let mut key = vec![4u8];
    key.extend([n; 64]);
    key
}

fn pk(n: u8) -> String {
    BASE64_STANDARD.encode(raw(n))
}

fn fp(n: u8) -> String {
    Sha256::digest(raw(n))
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn sid(n: u8) -> String {
    format!("secret_{}", format!("{n:02x}").repeat(16))
}

fn names(t: &TestApp, who: &str) -> Vec<String> {
    t.events_for(who).into_iter().map(|(n, _)| n).collect()
}

fn add_login(t: &mut TestApp, who: &str, n: u8) -> String {
    call(
        t,
        who,
        "addSecret",
        json!({
            "id": sid(n),
            "kind": "login",
            "name": "enc:name",
            "tags": "enc:tags",
            "fields": { "username": "enc:user", "password": "enc:pw1" },
        }),
    )
    .as_str()
    .expect("an id")
    .to_owned()
}

fn set_role(t: &mut TestApp, account: &str, role: &str) {
    call(
        t,
        "owner",
        "setRole",
        json!({ "account": account, "role": role }),
    );
}

fn device(n: u8, kind: &str) -> Value {
    json!({ "fingerprint": fp(n), "publicKey": pk(n), "label": "Laptop", "kind": kind })
}

fn register(t: &mut TestApp, who: &str, n: u8, kind: &str) {
    call(t, who, "registerDevice", device(n, kind));
}

/// A wrap of `key_id` to device `n` of `account`.
fn wrap(key_id: &str, n: u8, account: &str) -> Value {
    json!({
        "keyId": key_id,
        "recipient": fp(n),
        "account": account,
        "envelope": "env",
        "approval": "ab".repeat(32),
    })
}

/// Store `wraps` as `who`; how many were kept.
fn give(t: &mut TestApp, who: &str, wraps: Vec<Value>) -> Value {
    call(t, who, "addKeyWraps", json!({ "wraps": wraps }))
}

fn revoke(t: &mut TestApp, who: &str, n: u8, account: &str) {
    call(
        t,
        who,
        "revokeDevice",
        json!({ "fingerprint": fp(n), "account": account }),
    );
}

fn rotate(t: &mut TestApp, key_id: &str) {
    let info = view(t, "owner", "vaultInfo", json!({}));
    call(
        t,
        "owner",
        "rotateKey",
        json!({ "keyId": key_id, "from": info["currentKey"] }),
    );
}

fn rotation_due(t: &mut TestApp) -> bool {
    view(t, "owner", "vaultInfo", json!({}))["rotationDue"] == true
}

/// The key ids device `n` of `who` is answered.
fn keys_of(t: &mut TestApp, who: &str, n: u8) -> Vec<String> {
    view(t, who, "keyWrapsFor", json!({ "recipient": fp(n) }))
        .as_array()
        .expect("a list")
        .iter()
        .map(|w| w["keyId"].as_str().unwrap_or_default().to_owned())
        .collect()
}

/// Who is listed as given the current key.
fn holders(t: &mut TestApp) -> Vec<(String, String)> {
    view(t, "owner", "keyApprovals", json!({}))
        .as_array()
        .expect("a list")
        .iter()
        .map(|a| {
            let text = |k: &str| a[k].as_str().unwrap_or_default().to_owned();
            (text("recipient"), text("account"))
        })
        .collect()
}

/// A vault whose owner's browser (1) and bob's (2), an Editor's, have key `k1`.
fn opened() -> TestApp {
    let mut t = vault();
    register(&mut t, "owner", 1, "browser");
    register(&mut t, "bob", 2, "browser");
    set_role(&mut t, "bob", "editor");
    give(
        &mut t,
        "owner",
        vec![wrap("k1", 1, "owner"), wrap("k1", 2, "bob")],
    );
    rotate(&mut t, "k1");
    t
}

fn role_of(t: &mut TestApp, who: &str) -> Value {
    view(t, who, "vaultInfo", json!({}))["myRole"].clone()
}

fn member(t: &mut TestApp, account: &str) -> Value {
    view(t, "owner", "listMembers", json!({}))
        .as_array()
        .expect("a list")
        .iter()
        .find(|m| m["account"] == account)
        .cloned()
        .unwrap_or(Value::Null)
}

// ── the vault ────────────────────────────────────────────────────────────────

#[test]
fn the_creator_is_the_first_admin_and_names_the_vault() {
    let mut t = vault();
    assert_eq!(
        view(&mut t, "owner", "vaultInfo", json!({})),
        json!({
            "name": "",
            "currentKey": "",
            "defaultRole": "editor",
            "myAccount": "owner",
            "myRole": "admin",
            "rotationDue": false,
        })
    );
    call(&mut t, "owner", "renameVault", json!({ "name": "Ops" }));
    assert_eq!(view(&mut t, "bob", "vaultName", json!({})), json!("Ops"));
    assert_eq!(view(&mut t, "bob", "vaultInfo", json!({}))["name"], "Ops");
    assert_eq!(names(&t, "bob"), ["VaultRenamed"]);
}

#[test]
fn only_an_editor_renames_the_vault() {
    let mut t = vault();
    assert_eq!(
        refused(&mut t, "bob", "renameVault", json!({ "name": "x" })),
        "Forbidden"
    );
    set_role(&mut t, "bob", "viewer");
    assert_eq!(
        refused(&mut t, "bob", "renameVault", json!({ "name": "x" })),
        "Forbidden"
    );
    set_role(&mut t, "bob", "editor");
    call(&mut t, "bob", "renameVault", json!({ "name": "Renamed" }));
    assert_eq!(view(&mut t, "owner", "vaultName", json!({})), "Renamed");
}

// ── secrets are stored as the client sent them ───────────────────────────────

#[test]
fn a_secret_round_trips_as_ciphertext_with_a_cleartext_kind() {
    let mut t = vault();
    let id = add_login(&mut t, "owner", 1);
    assert_eq!(id, sid(1));
    let got = view(&mut t, "bob", "getSecret", json!({ "id": id }));
    assert_eq!(
        got,
        json!({
            "id": sid(1),
            "kind": "login",
            "name": "enc:name",
            "tags": "enc:tags",
            "fields": { "password": "enc:pw1", "username": "enc:user" },
            "createdAt": common::T0.to_string(),
            "createdBy": "owner",
            "updatedAt": common::T0.to_string(),
            "updatedBy": "owner",
            "trashed": false,
            "trashedAt": "0",
        })
    );
    assert_eq!(view(&mut t, "bob", "listSecrets", json!({})), json!([got]));
    assert_eq!(
        view(&mut t, "bob", "getSecret", json!({ "id": sid(9) })),
        json!(null)
    );
    assert_eq!(names(&t, "bob"), ["SecretChanged"]);
    assert_eq!(t.events_for("bob")[0].1, json!({ "secretId": sid(1) }));
}

#[test]
fn every_kind_is_accepted_and_an_unknown_kind_is_refused() {
    let mut t = vault();
    for (n, kind) in [
        "login",
        "secure_note",
        "totp",
        "ssh_key",
        "payment_card",
        "identity",
        "api_key",
        "oauth2",
    ]
    .into_iter()
    .enumerate()
    {
        call(
            &mut t,
            "owner",
            "addSecret",
            json!({ "id": sid(n as u8), "kind": kind, "name": "n", "tags": "t", "fields": {} }),
        );
    }
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "addSecret",
            json!({ "id": sid(50), "kind": "bitcoin", "name": "n", "tags": "t", "fields": {} }),
        ),
        "Invalid"
    );
    assert_eq!(
        view(&mut t, "owner", "listSecrets", json!({}))
            .as_array()
            .map(Vec::len),
        Some(8)
    );
}

#[test]
fn a_client_id_must_be_well_formed_and_unused() {
    let mut t = vault();
    for bad in ["secret_xyz", "nope_00000000000000000000000000000000", ""] {
        assert_eq!(
            refused(
                &mut t,
                "owner",
                "addSecret",
                json!({ "id": bad, "kind": "login", "name": "n", "tags": "t", "fields": {} }),
            ),
            "Invalid",
            "{bad}"
        );
    }
    add_login(&mut t, "owner", 1);
    match t.as_("owner").call(
        "addSecret",
        json!({ "id": sid(1), "kind": "login", "name": "n2", "tags": "t", "fields": {} }),
    ) {
        Err(Failure::App { code, fields }) => {
            assert_eq!(code, "Conflict");
            assert_eq!(
                fields,
                json!({ "message": "a secret with this id already exists" })
            );
        }
        other => panic!("{other:?}"),
    }
    // The first stays as it was: an add is never an upsert.
    assert_eq!(
        view(&mut t, "owner", "getSecret", json!({ "id": sid(1) }))["name"],
        "enc:name"
    );
}

#[test]
fn limits_on_fields_and_envelopes() {
    let mut t = vault();
    let many: serde_json::Map<String, Value> =
        (0..65).map(|i| (format!("f{i}"), json!("v"))).collect();
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "addSecret",
            json!({ "id": sid(1), "kind": "login", "name": "n", "tags": "t", "fields": many }),
        ),
        "Invalid"
    );
    let big = "x".repeat(128 * 1024 + 1);
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "addSecret",
            json!({ "id": sid(1), "kind": "login", "name": big, "tags": "t", "fields": {} }),
        ),
        "Invalid"
    );
    // 64 fields fit; one more by update is refused and changes nothing.
    let sixty_four: serde_json::Map<String, Value> =
        (0..64).map(|i| (format!("f{i}"), json!("v"))).collect();
    call(
        &mut t,
        "owner",
        "addSecret",
        json!({ "id": sid(2), "kind": "login", "name": "n", "tags": "t", "fields": sixty_four }),
    );
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "updateSecret",
            json!({ "id": sid(2), "name": null, "tags": null, "fields": { "f64": "v" }, "rekey": false }),
        ),
        "Invalid"
    );
    let fields = view(&mut t, "owner", "getSecret", json!({ "id": sid(2) }))["fields"].clone();
    assert_eq!(fields.as_object().map(|f| f.len()), Some(64));
}

// ── field-level edits ────────────────────────────────────────────────────────

#[test]
fn editing_one_field_leaves_the_others_alone_and_keeps_history() {
    let mut t = vault();
    let id = add_login(&mut t, "owner", 1);
    set_role(&mut t, "bob", "editor");
    t.advance(1_000);
    call(
        &mut t,
        "bob",
        "updateSecret",
        json!({ "id": id, "name": null, "tags": null, "fields": { "password": "enc:pw2" }, "rekey": false }),
    );
    t.advance(1_000);
    call(
        &mut t,
        "owner",
        "updateSecret",
        json!({ "id": id, "name": "enc:name2", "tags": null, "fields": { "url": "enc:url" }, "rekey": false }),
    );
    let got = view(&mut t, "owner", "getSecret", json!({ "id": id }));
    assert_eq!(
        got["fields"],
        json!({ "password": "enc:pw2", "url": "enc:url", "username": "enc:user" })
    );
    assert_eq!(got["name"], "enc:name2");
    assert_eq!(got["tags"], "enc:tags");
    assert_eq!(got["createdBy"], "owner");
    assert_eq!(got["updatedBy"], "owner");
    assert_eq!(got["updatedAt"], (common::T0 + 2_000).to_string());

    // Newest first; a field that had no value (url) leaves no revision.
    assert_eq!(
        view(&mut t, "owner", "secretHistory", json!({ "id": id })),
        json!([
            { "field": "name", "previous": "enc:name", "replacedAt": (common::T0 + 2_000).to_string(), "replacedBy": "owner" },
            { "field": "password", "previous": "enc:pw1", "replacedAt": (common::T0 + 1_000).to_string(), "replacedBy": "bob" },
        ])
    );
    assert_eq!(
        view(&mut t, "owner", "secretHistory", json!({ "id": sid(9) })),
        json!([])
    );
}

#[test]
fn an_unchanged_value_does_not_write_history() {
    let mut t = vault();
    let id = add_login(&mut t, "owner", 1);
    call(
        &mut t,
        "owner",
        "updateSecret",
        json!({ "id": id, "name": null, "tags": null, "fields": { "password": "enc:pw1" }, "rekey": false }),
    );
    assert_eq!(
        view(&mut t, "owner", "secretHistory", json!({ "id": id })),
        json!([])
    );
}

#[test]
fn a_rekey_is_an_admins_and_rewrites_ciphertext_without_history() {
    let mut t = vault();
    let id = add_login(&mut t, "owner", 1);
    set_role(&mut t, "bob", "editor");
    let before = view(&mut t, "owner", "getSecret", json!({ "id": id }));
    assert_eq!(
        refused(
            &mut t,
            "bob",
            "updateSecret",
            json!({ "id": id, "name": "x", "tags": null, "fields": { "password": "x" }, "rekey": true }),
        ),
        "Forbidden"
    );
    assert_eq!(
        view(&mut t, "owner", "getSecret", json!({ "id": id })),
        before
    );
    call(
        &mut t,
        "owner",
        "updateSecret",
        json!({ "id": id, "name": "k2:name", "tags": "k2:tags", "fields": { "password": "k2:pw", "username": "k2:user" }, "rekey": true }),
    );
    let got = view(&mut t, "owner", "getSecret", json!({ "id": id }));
    assert_eq!(
        got["fields"],
        json!({ "password": "k2:pw", "username": "k2:user" })
    );
    assert_eq!(
        view(&mut t, "owner", "secretHistory", json!({ "id": id })),
        json!([])
    );
    let actions: Vec<Value> = view(&mut t, "owner", "getAuditLogs", json!({}))
        .as_array()
        .expect("a list")
        .iter()
        .map(|l| l["action"].clone())
        .collect();
    assert_eq!(actions[0], "secret_rekeyed");
}

#[test]
fn an_empty_value_clears_a_field() {
    let mut t = vault();
    let id = add_login(&mut t, "owner", 1);
    call(
        &mut t,
        "owner",
        "updateSecret",
        json!({ "id": id, "name": null, "tags": null, "fields": { "username": "" }, "rekey": false }),
    );
    assert_eq!(
        view(&mut t, "owner", "getSecret", json!({ "id": id }))["fields"],
        json!({ "password": "enc:pw1" })
    );
    // The cleared value is kept in the history.
    assert_eq!(
        view(&mut t, "owner", "secretHistory", json!({ "id": id }))[0]["previous"],
        "enc:user"
    );
}

#[test]
fn updating_a_missing_secret_is_not_found() {
    let mut t = vault();
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "updateSecret",
            json!({ "id": sid(1), "name": null, "tags": null, "fields": {}, "rekey": false }),
        ),
        "NotFound"
    );
}

// ── roles ────────────────────────────────────────────────────────────────────

#[test]
fn an_account_without_a_role_is_pending_and_cannot_write() {
    let mut t = vault();
    let id = add_login(&mut t, "owner", 1);
    assert_eq!(role_of(&mut t, "bob"), "pending");
    // Reads are open to everyone the org lets in: they are ciphertext.
    assert_eq!(
        view(&mut t, "bob", "getSecret", json!({ "id": id }))["kind"],
        "login"
    );
    for (method, args) in [
        (
            "addSecret",
            json!({ "id": sid(2), "kind": "login", "name": "n", "tags": "t", "fields": {} }),
        ),
        (
            "updateSecret",
            json!({ "id": id, "name": "x", "tags": null, "fields": {}, "rekey": false }),
        ),
        ("trashSecret", json!({ "id": id })),
        ("restoreSecret", json!({ "id": id })),
        ("renameVault", json!({ "name": "x" })),
    ] {
        assert_eq!(
            refused(&mut t, "bob", method, args),
            "Forbidden",
            "{method}"
        );
    }
}

#[test]
fn an_editor_can_write_but_not_administer() {
    let mut t = vault();
    set_role(&mut t, "bob", "editor");
    assert_eq!(role_of(&mut t, "bob"), "editor");
    let id = add_login(&mut t, "bob", 1);
    call(&mut t, "bob", "trashSecret", json!({ "id": id }));
    call(&mut t, "bob", "restoreSecret", json!({ "id": id }));
    call(&mut t, "bob", "trashSecret", json!({ "id": id }));
    register(&mut t, "owner", 1, "browser");
    give(&mut t, "owner", vec![wrap("k1", 1, "owner")]);
    for (method, args) in [
        ("purgeSecret", json!({ "id": id })),
        ("setRole", json!({ "account": "carol", "role": "editor" })),
        ("removeMember", json!({ "account": "carol" })),
        ("setDefaultRole", json!({ "role": "viewer" })),
        ("rotateKey", json!({ "keyId": "k1", "from": "" })),
    ] {
        assert_eq!(
            refused(&mut t, "bob", method, args),
            "Forbidden",
            "{method}"
        );
    }
}

#[test]
fn a_viewer_reads_but_does_not_write() {
    let mut t = vault();
    let id = add_login(&mut t, "owner", 1);
    set_role(&mut t, "bob", "viewer");
    assert_eq!(role_of(&mut t, "bob"), "viewer");
    assert_eq!(
        view(&mut t, "bob", "listSecrets", json!({}))
            .as_array()
            .map(Vec::len),
        Some(1)
    );
    assert_eq!(
        refused(&mut t, "bob", "trashSecret", json!({ "id": id })),
        "Forbidden"
    );
}

#[test]
fn demoting_an_editor_takes_write_away() {
    let mut t = vault();
    set_role(&mut t, "bob", "editor");
    add_login(&mut t, "bob", 1);
    set_role(&mut t, "bob", "viewer");
    assert_eq!(
        refused(
            &mut t,
            "bob",
            "addSecret",
            json!({ "id": sid(2), "kind": "login", "name": "n", "tags": "t", "fields": {} }),
        ),
        "Forbidden"
    );
}

#[test]
fn a_second_admin_can_purge_and_the_last_admin_cannot_step_down() {
    let mut t = vault();
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "setRole",
            json!({ "account": "owner", "role": "editor" }),
        ),
        "Conflict"
    );
    set_role(&mut t, "bob", "admin");
    let id = add_login(&mut t, "owner", 1);
    call(&mut t, "owner", "trashSecret", json!({ "id": id }));
    call(&mut t, "bob", "purgeSecret", json!({ "id": id }));
    // With a second admin, the first may step down; then bob is the last.
    set_role(&mut t, "owner", "editor");
    assert_eq!(role_of(&mut t, "owner"), "editor");
    assert_eq!(
        refused(
            &mut t,
            "bob",
            "setRole",
            json!({ "account": "bob", "role": "viewer" }),
        ),
        "Conflict"
    );
}

#[test]
fn an_unknown_role_or_a_stranger_is_refused() {
    let mut t = vault();
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "setRole",
            json!({ "account": "bob", "role": "owner" }),
        ),
        "Invalid"
    );
    // An account the organization does not hold cannot be given a role.
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "setRole",
            json!({ "account": "mallory", "role": "editor" }),
        ),
        "NotFound"
    );
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "setDefaultRole",
            json!({ "role": "admin" }),
        ),
        "Invalid"
    );
}

#[test]
fn the_default_role_is_editor_until_an_admin_sets_it() {
    let mut t = vault();
    call(
        &mut t,
        "owner",
        "setDefaultRole",
        json!({ "role": "viewer" }),
    );
    assert_eq!(
        view(&mut t, "bob", "vaultInfo", json!({}))["defaultRole"],
        "viewer"
    );
}

#[test]
fn roles_are_explicit_and_pending_is_not_viewer() {
    let mut t = vault();
    register(&mut t, "bob", 2, "browser");
    set_role(&mut t, "carol", "viewer");
    assert_eq!(
        member(&mut t, "bob"),
        json!({ "account": "bob", "role": "pending", "devices": 1, "hadKey": false })
    );
    assert_eq!(
        member(&mut t, "carol"),
        json!({ "account": "carol", "role": "viewer", "devices": 0, "hadKey": false })
    );
    assert_eq!(
        view(&mut t, "owner", "listMembers", json!({})),
        json!([
            { "account": "bob", "role": "pending", "devices": 1, "hadKey": false },
            { "account": "carol", "role": "viewer", "devices": 0, "hadKey": false },
            { "account": "owner", "role": "admin", "devices": 0, "hadKey": false },
        ])
    );
    assert_eq!(names(&t, "dave"), ["KeysChanged", "MembersChanged"]);
}

#[test]
fn a_removed_member_registers_nothing_until_re_admitted() {
    let mut t = opened();
    call(&mut t, "owner", "removeMember", json!({ "account": "bob" }));
    assert_eq!(role_of(&mut t, "bob"), "pending");
    assert_eq!(member(&mut t, "bob"), Value::Null);
    for n in [2, 3] {
        assert_eq!(
            refused(&mut t, "bob", "registerDevice", device(n, "browser")),
            "Forbidden"
        );
    }
    // Re-admitted, the same browser may ask again. It had the key once, so it
    // is not let in as a first browser would be.
    set_role(&mut t, "bob", "viewer");
    register(&mut t, "bob", 2, "browser");
    assert_eq!(
        member(&mut t, "bob"),
        json!({ "account": "bob", "role": "viewer", "devices": 1, "hadKey": true })
    );
    assert!(keys_of(&mut t, "bob", 2).is_empty());
}

#[test]
fn removing_a_member_drops_their_role_and_revokes_their_devices() {
    let mut t = vault();
    set_role(&mut t, "bob", "editor");
    register(&mut t, "bob", 2, "browser");
    register(&mut t, "bob", 3, "recovery");
    register(&mut t, "carol", 4, "browser");
    call(&mut t, "owner", "removeMember", json!({ "account": "bob" }));
    let devices = view(&mut t, "owner", "listDevices", json!({}));
    for d in devices.as_array().expect("a list") {
        assert_eq!(d["revoked"], d["account"] == "bob", "{d}");
    }
    // Nobody had a key yet, so there is none to change.
    assert!(!rotation_due(&mut t));
    assert_eq!(
        refused(
            &mut t,
            "bob",
            "addSecret",
            json!({ "id": sid(1), "kind": "login", "name": "n", "tags": "t", "fields": {} }),
        ),
        "Forbidden"
    );
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "removeMember",
            json!({ "account": "owner" }),
        ),
        "Invalid"
    );
}

// ── trash ────────────────────────────────────────────────────────────────────

#[test]
fn trash_is_recoverable_and_purge_needs_the_trash_first() {
    let mut t = vault();
    let id = add_login(&mut t, "owner", 1);
    set_role(&mut t, "bob", "editor");
    call(
        &mut t,
        "owner",
        "updateSecret",
        json!({ "id": id, "name": "n2", "tags": null, "fields": {}, "rekey": false }),
    );
    assert_eq!(
        refused(&mut t, "owner", "purgeSecret", json!({ "id": id })),
        "Invalid"
    );
    t.advance(500);
    call(&mut t, "bob", "trashSecret", json!({ "id": id }));
    let got = view(&mut t, "owner", "getSecret", json!({ "id": id }));
    assert_eq!(got["trashed"], true);
    assert_eq!(got["trashedAt"], (common::T0 + 500).to_string());
    call(&mut t, "bob", "restoreSecret", json!({ "id": id }));
    let got = view(&mut t, "owner", "getSecret", json!({ "id": id }));
    assert_eq!(
        (got["trashed"].clone(), got["trashedAt"].clone()),
        (json!(false), json!("0"))
    );

    call(&mut t, "bob", "trashSecret", json!({ "id": id }));
    call(&mut t, "owner", "purgeSecret", json!({ "id": id }));
    assert_eq!(
        view(&mut t, "owner", "getSecret", json!({ "id": id })),
        json!(null)
    );
    assert_eq!(
        view(&mut t, "owner", "secretHistory", json!({ "id": id })),
        json!([])
    );
    // The id is free again, with no old fields left under it.
    call(
        &mut t,
        "owner",
        "addSecret",
        json!({ "id": id, "kind": "secure_note", "name": "n", "tags": "t", "fields": {} }),
    );
    assert_eq!(
        view(&mut t, "owner", "getSecret", json!({ "id": id }))["fields"],
        json!({})
    );
    for method in ["trashSecret", "restoreSecret", "purgeSecret"] {
        assert_eq!(
            refused(&mut t, "owner", method, json!({ "id": sid(9) })),
            "NotFound",
            "{method}"
        );
    }
}

// ── devices and key wraps ────────────────────────────────────────────────────

#[test]
fn a_device_is_registered_under_the_callers_account() {
    let mut t = vault();
    register(&mut t, "bob", 2, "browser");
    // A repeat of one's own registration is a no-op.
    register(&mut t, "bob", 2, "browser");
    assert_eq!(
        view(&mut t, "owner", "listDevices", json!({})),
        json!([{
            "fingerprint": fp(2),
            "publicKey": pk(2),
            "label": "Laptop",
            "kind": "browser",
            "account": "bob",
            "addedAt": common::T0.to_string(),
            "revoked": false,
        }])
    );
    assert_eq!(names(&t, "carol"), ["KeysChanged"]);
}

#[test]
fn one_fingerprint_two_accounts_are_two_devices() {
    let mut t = vault();
    register(&mut t, "bob", 2, "browser");
    register(&mut t, "carol", 2, "browser");
    let accounts: Vec<Value> = view(&mut t, "owner", "listDevices", json!({}))
        .as_array()
        .expect("a list")
        .iter()
        .map(|d| d["account"].clone())
        .collect();
    assert_eq!(accounts, [json!("bob"), json!("carol")]);
}

#[test]
fn a_device_that_is_not_a_key_and_its_hash_is_refused() {
    let mut t = vault();
    let with = |field: &str, value: Value| {
        let mut d = device(1, "browser");
        d[field] = value;
        d
    };
    let mut compressed = raw(1);
    compressed[0] = 2;
    for bad in [
        with("fingerprint", json!("abc")),
        with("fingerprint", json!("zz".repeat(32))),
        with("fingerprint", json!(fp(2))),
        with("fingerprint", json!(fp(1).to_uppercase())),
        with("publicKey", json!("%%%")),
        with("publicKey", json!("")),
        with("publicKey", json!(BASE64_STANDARD.encode(compressed))),
        with("publicKey", json!("A".repeat(100_000))),
        with("label", json!("x".repeat(129))),
        with("kind", json!("phone")),
    ] {
        assert_eq!(
            refused(&mut t, "bob", "registerDevice", bad.clone()),
            "Invalid",
            "{bad}"
        );
    }
    for kind in ["browser", "recovery", "agent"] {
        let n = match kind {
            "browser" => 1,
            "recovery" => 2,
            _ => 3,
        };
        register(&mut t, "bob", n, kind);
    }
    let mut kinds: Vec<String> = view(&mut t, "owner", "listDevices", json!({}))
        .as_array()
        .expect("a list")
        .iter()
        .map(|d| d["kind"].as_str().unwrap_or_default().to_owned())
        .collect();
    kinds.sort();
    assert_eq!(kinds, ["agent", "browser", "recovery"]);
}

#[test]
fn an_account_registers_a_bounded_number_of_devices() {
    let mut t = opened();
    for n in 100..131 {
        register(&mut t, "bob", n, "browser");
    }
    assert_eq!(
        refused(&mut t, "bob", "registerDevice", device(131, "browser")),
        "Conflict"
    );
    // Somebody else's are not in the way, and a revoked one an Admin forgets
    // makes room again.
    register(&mut t, "carol", 131, "browser");
    revoke(&mut t, "owner", 130, "bob");
    assert_eq!(
        refused(&mut t, "bob", "registerDevice", device(132, "browser")),
        "Conflict"
    );
    call(
        &mut t,
        "owner",
        "forgetDevice",
        json!({ "fingerprint": fp(130), "account": "bob" }),
    );
    register(&mut t, "bob", 132, "browser");
}

/// An agent works with a key of the account it belongs to. That key registers
/// the agent's own device and nothing a person would be taken for, and it lets
/// nobody in or out.
#[test]
fn an_api_key_registers_an_agent_only() {
    let mut t = opened();
    let code = |r: Result<Value, Failure>| match r {
        Err(Failure::App { code, .. }) => code,
        other => panic!("{other:?}"),
    };
    for kind in ["browser", "recovery"] {
        let got = t
            .api_key("k", "bob")
            .call("registerDevice", device(7, kind));
        assert_eq!(code(got), "Forbidden", "{kind}");
    }
    t.api_key("k", "bob")
        .call("registerDevice", device(7, "agent"))
        .expect("an agent");
    let own = json!({ "fingerprint": fp(1), "account": "owner" });
    for (method, args) in [
        ("addKeyWraps", json!({ "wraps": [wrap("k1", 7, "bob")] })),
        ("revokeDevice", own.clone()),
        ("retireDevice", json!({ "fingerprint": fp(1) })),
        ("forgetDevice", own),
        ("rotateKey", json!({ "keyId": "k1", "from": "" })),
    ] {
        let got = t.api_key("k", "owner").call(method, args);
        assert_eq!(code(got), "Forbidden", "{method}");
    }
}

#[test]
fn wraps_only_land_on_registered_unrevoked_devices_of_role_holders() {
    let mut t = opened();
    register(&mut t, "carol", 3, "browser");
    register(&mut t, "dave", 4, "browser");
    set_role(&mut t, "carol", "viewer");
    revoke(&mut t, "owner", 3, "carol");
    register(&mut t, "bob", 5, "browser");
    let before = names(&t, "dave").len();
    let skipped = vec![
        wrap("k1", 3, "carol"), // revoked
        wrap("k1", 4, "dave"),  // no role yet
        wrap("k1", 9, "bob"),   // never registered
        wrap("k1", 5, "carol"), // registered, by somebody else
        wrap("k:1", 5, "bob"),  // a colon in the key id
        wrap("k1", 2, "bob"),   // a repeat
    ];
    assert_eq!(give(&mut t, "owner", skipped), json!(0));
    // Nothing stored, no event.
    assert_eq!(names(&t, "dave").len(), before);

    assert_eq!(
        give(
            &mut t,
            "owner",
            vec![wrap("k1", 5, "bob"), wrap("k1", 5, "bob")]
        ),
        json!(1)
    );
    assert_eq!(
        view(&mut t, "bob", "keyWrapsFor", json!({ "recipient": fp(5) })),
        json!([{
            "keyId": "k1",
            "recipient": fp(5),
            "envelope": "env",
            "wrappedBy": "owner",
        }])
    );
    // A device's wraps are answered to its own account only.
    assert!(keys_of(&mut t, "owner", 5).is_empty());
    assert!(keys_of(&mut t, "carol", 3).is_empty());

    let mut big = wrap("k1", 5, "bob");
    big["envelope"] = json!("x".repeat(1025));
    let mut loose = wrap("k1", 5, "bob");
    loose["approval"] = json!("yes");
    for bad in [big, loose] {
        assert_eq!(
            refused(&mut t, "owner", "addKeyWraps", json!({ "wraps": [bad] })),
            "Invalid"
        );
    }
}

#[test]
fn a_non_admin_hands_on_the_current_key_and_their_own_earlier_ones() {
    let mut t = opened();
    register(&mut t, "carol", 3, "browser");
    register(&mut t, "bob", 4, "browser");
    set_role(&mut t, "carol", "viewer");
    assert_eq!(
        give(
            &mut t,
            "bob",
            vec![
                wrap("k0", 3, "carol"), // an earlier key, somebody else's device
                wrap("k1", 3, "carol"),
                wrap("k0", 4, "bob"),
                wrap("k1", 4, "bob"),
            ]
        ),
        json!(3)
    );
    assert_eq!(keys_of(&mut t, "carol", 3), ["k1"]);
    assert_eq!(keys_of(&mut t, "bob", 4), ["k0", "k1"]);
    // Up to 200 a device, whatever the key ids say.
    let many = |from: u32| (from..from + 150).map(|i| wrap(&format!("x{i}"), 4, "bob"));
    assert_eq!(give(&mut t, "bob", many(0).collect()), json!(150));
    assert_eq!(give(&mut t, "bob", many(150).collect()), json!(48));
    assert_eq!(
        give(&mut t, "owner", vec![wrap("k0", 3, "carol")]),
        json!(1)
    );
}

#[test]
fn only_a_role_holder_hands_on_a_key() {
    let mut t = opened();
    register(&mut t, "carol", 3, "browser");
    assert_eq!(
        refused(
            &mut t,
            "carol",
            "addKeyWraps",
            json!({ "wraps": [wrap("k1", 3, "carol")] }),
        ),
        "Forbidden"
    );
    assert_eq!(
        holders(&mut t).len(),
        2,
        "the owner's browser and bob's, no more"
    );
}

#[test]
fn a_browser_that_was_given_a_key_marks_its_account_for_good() {
    let mut t = opened();
    register(&mut t, "carol", 3, "browser");
    register(&mut t, "carol", 4, "recovery");
    register(&mut t, "carol", 5, "agent");
    set_role(&mut t, "carol", "viewer");
    assert_eq!(member(&mut t, "carol")["hadKey"], false);
    give(
        &mut t,
        "owner",
        vec![wrap("k1", 4, "carol"), wrap("k1", 5, "carol")],
    );
    assert_eq!(member(&mut t, "carol")["hadKey"], false);
    give(&mut t, "owner", vec![wrap("k1", 3, "carol")]);
    assert_eq!(member(&mut t, "carol")["hadKey"], true);
    revoke(&mut t, "carol", 3, "carol");
    assert_eq!(member(&mut t, "carol")["hadKey"], true);
}

#[test]
fn approvals_are_listed_as_written_for_the_current_key() {
    let mut t = opened();
    let mut w = wrap("k2", 1, "owner");
    w["approval"] = json!("cd".repeat(32));
    give(&mut t, "owner", vec![w]);
    let mut expected = vec![(fp(1), "owner".to_owned()), (fp(2), "bob".to_owned())];
    expected.sort();
    assert_eq!(holders(&mut t), expected);
    rotate(&mut t, "k2");
    assert_eq!(
        view(&mut t, "bob", "keyApprovals", json!({})),
        json!([{ "recipient": fp(1), "account": "owner", "approval": "cd".repeat(32) }])
    );
}

#[test]
fn switching_keys_needs_a_wrap_and_an_admin() {
    let mut t = vault();
    register(&mut t, "owner", 1, "browser");
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "rotateKey",
            json!({ "keyId": "k1", "from": "" })
        ),
        "Invalid"
    );
    give(&mut t, "owner", vec![wrap("k1", 1, "owner")]);
    rotate(&mut t, "k1");
    assert_eq!(
        view(&mut t, "bob", "vaultInfo", json!({}))["currentKey"],
        "k1"
    );
    give(&mut t, "owner", vec![wrap("k2", 1, "owner")]);
    set_role(&mut t, "bob", "editor");
    assert_eq!(
        refused(
            &mut t,
            "bob",
            "rotateKey",
            json!({ "keyId": "k2", "from": "k1" })
        ),
        "Forbidden"
    );
    // Two admins at once: the second change is refused rather than undoing the
    // first.
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "rotateKey",
            json!({ "keyId": "k2", "from": "k0" })
        ),
        "Conflict"
    );
    rotate(&mut t, "k2");
    let actions: Vec<Value> = view(&mut t, "owner", "getAuditLogs", json!({}))
        .as_array()
        .expect("a list")
        .iter()
        .filter(|l| l["action"].as_str().is_some_and(|a| a.starts_with("key_")))
        .map(|l| json!([l["action"], l["target"]]))
        .collect();
    assert_eq!(
        actions,
        [json!(["key_rotated", "k2"]), json!(["key_created", "k1"])]
    );
}

#[test]
fn a_revoked_device_loses_its_keys_and_does_not_come_back_by_itself() {
    let mut t = opened();
    register(&mut t, "carol", 3, "browser");
    for (n, account, code) in [
        (3, "carol", "Forbidden"), // somebody else's
        (9, "bob", "NotFound"),
    ] {
        assert_eq!(
            refused(
                &mut t,
                "bob",
                "revokeDevice",
                json!({ "fingerprint": fp(n), "account": account }),
            ),
            code
        );
    }
    assert_eq!(keys_of(&mut t, "bob", 2), ["k1"]);
    revoke(&mut t, "bob", 2, "bob");
    assert!(keys_of(&mut t, "bob", 2).is_empty());
    assert!(rotation_due(&mut t));
    assert_eq!(
        refused(&mut t, "bob", "registerDevice", device(2, "browser")),
        "Forbidden"
    );
    assert_eq!(give(&mut t, "owner", vec![wrap("k2", 2, "bob")]), json!(0));

    // An Admin may let it ask again, with nothing of what it had.
    let it = json!({ "fingerprint": fp(2), "account": "bob" });
    assert_eq!(
        refused(&mut t, "bob", "forgetDevice", it.clone()),
        "Forbidden"
    );
    call(&mut t, "owner", "forgetDevice", it.clone());
    register(&mut t, "bob", 2, "browser");
    assert!(keys_of(&mut t, "bob", 2).is_empty());
    assert_eq!(refused(&mut t, "owner", "forgetDevice", it), "Invalid");
}

#[test]
fn a_request_that_was_never_given_a_key_is_withdrawn_by_its_owner() {
    let mut t = opened();
    register(&mut t, "bob", 3, "browser");
    revoke(&mut t, "bob", 3, "bob");
    assert!(!rotation_due(&mut t));
    // It may ask again. Turned down by an Admin, it may not.
    register(&mut t, "bob", 3, "browser");
    revoke(&mut t, "owner", 3, "bob");
    assert!(!rotation_due(&mut t));
    assert_eq!(
        refused(&mut t, "bob", "registerDevice", device(3, "browser")),
        "Forbidden"
    );
}

/// A device row belongs to the account that registered it: what happens to one
/// account's rows leaves another's at the same fingerprint as they were.
#[test]
fn removing_a_member_leaves_everyone_elses_devices_alone() {
    let mut t = opened();
    register(&mut t, "carol", 1, "browser");
    register(&mut t, "carol", 2, "agent");
    call(
        &mut t,
        "owner",
        "removeMember",
        json!({ "account": "carol" }),
    );
    assert_eq!(keys_of(&mut t, "owner", 1), ["k1"]);
    assert_eq!(keys_of(&mut t, "bob", 2), ["k1"]);
    assert_eq!(
        give(
            &mut t,
            "owner",
            vec![wrap("k2", 1, "owner"), wrap("k2", 2, "bob")]
        ),
        json!(2)
    );
    rotate(&mut t, "k2");
    assert_eq!(keys_of(&mut t, "bob", 2), ["k1", "k2"]);
}

#[test]
fn while_a_new_key_is_due_only_an_admin_hands_keys_on() {
    let mut t = opened();
    register(&mut t, "bob", 3, "browser");
    give(&mut t, "bob", vec![wrap("k1", 3, "bob")]);
    revoke(&mut t, "bob", 2, "bob");
    register(&mut t, "bob", 4, "browser");
    assert_eq!(
        refused(
            &mut t,
            "bob",
            "addKeyWraps",
            json!({ "wraps": [wrap("k1", 4, "bob")] }),
        ),
        "Conflict"
    );
    give(
        &mut t,
        "owner",
        vec![wrap("k2", 1, "owner"), wrap("k2", 3, "bob")],
    );
    rotate(&mut t, "k2");
    assert!(!rotation_due(&mut t));
    assert_eq!(give(&mut t, "bob", vec![wrap("k2", 4, "bob")]), json!(1));

    // Removing someone who had the key asks for a new one too.
    call(&mut t, "owner", "removeMember", json!({ "account": "bob" }));
    assert!(rotation_due(&mut t));
}

#[test]
fn a_key_given_to_a_device_revoked_since_is_not_switched_to() {
    let mut t = opened();
    give(
        &mut t,
        "owner",
        vec![wrap("k2", 1, "owner"), wrap("k2", 2, "bob")],
    );
    revoke(&mut t, "bob", 2, "bob");
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "rotateKey",
            json!({ "keyId": "k2", "from": "k1" })
        ),
        "Conflict"
    );
    assert!(rotation_due(&mut t));
    give(&mut t, "owner", vec![wrap("k3", 1, "owner")]);
    rotate(&mut t, "k3");
    assert!(!rotation_due(&mut t));
}

#[test]
fn the_only_device_with_the_key_stays() {
    let mut t = vault();
    register(&mut t, "owner", 1, "browser");
    register(&mut t, "owner", 5, "agent");
    give(
        &mut t,
        "owner",
        vec![wrap("k1", 1, "owner"), wrap("k1", 5, "owner")],
    );
    rotate(&mut t, "k1");
    let it = json!({ "fingerprint": fp(1), "account": "owner" });
    assert_eq!(
        refused(&mut t, "owner", "revokeDevice", it.clone()),
        "Conflict"
    );
    assert_eq!(
        refused(
            &mut t,
            "owner",
            "retireDevice",
            json!({ "fingerprint": fp(1) }),
        ),
        "Conflict"
    );
    // Once another one has it, it may go: moving on needs no new key, a
    // revocation does.
    register(&mut t, "owner", 2, "browser");
    give(&mut t, "owner", vec![wrap("k1", 2, "owner")]);
    call(
        &mut t,
        "owner",
        "retireDevice",
        json!({ "fingerprint": fp(1) }),
    );
    assert!(!rotation_due(&mut t));
    assert!(keys_of(&mut t, "owner", 1).is_empty());
    register(&mut t, "owner", 3, "recovery");
    give(&mut t, "owner", vec![wrap("k1", 3, "owner")]);
    revoke(&mut t, "owner", 2, "owner");
    assert!(rotation_due(&mut t));
}

#[test]
fn only_an_admin_admits_an_agent() {
    let mut t = opened();
    register(&mut t, "carol", 5, "agent");
    set_role(&mut t, "carol", "viewer");
    assert_eq!(give(&mut t, "bob", vec![wrap("k1", 5, "carol")]), json!(0));
    assert_eq!(
        give(&mut t, "owner", vec![wrap("k1", 5, "carol")]),
        json!(1)
    );
    assert_eq!(keys_of(&mut t, "carol", 5), ["k1"]);
}

/// Two authors' wraps of one key to one device are two rows, so nobody can
/// occupy the place of a genuine one; an author's own repeat is skipped.
#[test]
fn two_authors_wraps_of_one_key_are_both_kept() {
    let mut t = opened();
    register(&mut t, "bob", 3, "browser");
    assert_eq!(give(&mut t, "bob", vec![wrap("k1", 3, "bob")]), json!(1));
    assert_eq!(give(&mut t, "owner", vec![wrap("k1", 3, "bob")]), json!(1));
    let authors: Vec<String> = view(&mut t, "bob", "keyWrapsFor", json!({ "recipient": fp(3) }))
        .as_array()
        .expect("a list")
        .iter()
        .map(|w| w["wrappedBy"].as_str().unwrap_or_default().to_owned())
        .collect();
    assert_eq!(authors, ["bob", "owner"]);
}

// ── audit ────────────────────────────────────────────────────────────────────

#[test]
fn every_change_is_audited_by_account_and_without_names() {
    let mut t = vault();
    register(&mut t, "owner", 1, "browser");
    give(&mut t, "owner", vec![wrap("k1", 1, "owner")]);
    call(
        &mut t,
        "owner",
        "rotateKey",
        json!({ "keyId": "k1", "from": "" }),
    );
    let id = add_login(&mut t, "owner", 1);
    set_role(&mut t, "bob", "editor");
    call(
        &mut t,
        "bob",
        "updateSecret",
        json!({ "id": id, "name": "n2", "tags": null, "fields": {}, "rekey": false }),
    );
    call(&mut t, "bob", "trashSecret", json!({ "id": id }));
    call(&mut t, "bob", "restoreSecret", json!({ "id": id }));
    call(&mut t, "bob", "trashSecret", json!({ "id": id }));
    call(&mut t, "owner", "purgeSecret", json!({ "id": id }));
    call(
        &mut t,
        "owner",
        "setDefaultRole",
        json!({ "role": "viewer" }),
    );
    call(&mut t, "bob", "renameVault", json!({ "name": "V" }));
    register(&mut t, "carol", 3, "browser");
    revoke(&mut t, "carol", 3, "carol");
    call(
        &mut t,
        "owner",
        "removeMember",
        json!({ "account": "carol" }),
    );

    let logs = view(&mut t, "dave", "getAuditLogs", json!({}));
    let lines: Vec<(String, String, String)> = logs
        .as_array()
        .expect("a list")
        .iter()
        .map(|l| {
            assert_eq!(l["device"], "");
            assert_eq!(l["redacted"], false);
            assert_eq!(l["timestamp"], common::T0.to_string());
            (
                l["action"].as_str().unwrap_or_default().to_owned(),
                l["target"].as_str().unwrap_or_default().to_owned(),
                l["account"].as_str().unwrap_or_default().to_owned(),
            )
        })
        .collect();
    let line = |a: &str, tg: &str, who: &str| (a.to_owned(), tg.to_owned(), who.to_owned());
    assert_eq!(
        lines,
        [
            line("member_removed", "carol", "owner"),
            line("device_revoked", &fp(3), "carol"),
            line("device_registered", &fp(3), "carol"),
            line("vault_renamed", "vault", "bob"),
            line("default_role:viewer", "vault", "owner"),
            line("secret_purged", &id, "owner"),
            line("secret_trashed", &id, "bob"),
            line("secret_restored", &id, "bob"),
            line("secret_trashed", &id, "bob"),
            line("secret_updated", &id, "bob"),
            line("role_set:editor", "bob", "owner"),
            line("secret_added", &id, "owner"),
            line("key_created", "k1", "owner"),
            line("device_registered", &fp(1), "owner"),
        ]
    );
    // Nothing in the trail is a name or a value.
    let text = logs.to_string();
    assert!(!text.contains("enc:") && !text.contains("n2"));
}

#[test]
fn events_carry_ids_only_and_reach_everyone_the_app_reaches() {
    let mut t = vault();
    register(&mut t, "owner", 1, "browser");
    give(&mut t, "owner", vec![wrap("k1", 1, "owner")]);
    call(
        &mut t,
        "owner",
        "rotateKey",
        json!({ "keyId": "k1", "from": "" }),
    );
    add_login(&mut t, "owner", 1);
    set_role(&mut t, "bob", "editor");
    call(&mut t, "owner", "renameVault", json!({ "name": "V" }));
    let expected = [
        ("KeysChanged".to_owned(), json!({})),
        ("KeysChanged".to_owned(), json!({})),
        ("KeysChanged".to_owned(), json!({})),
        ("SecretChanged".to_owned(), json!({ "secretId": sid(1) })),
        ("MembersChanged".to_owned(), json!({})),
        ("VaultRenamed".to_owned(), json!({})),
    ];
    let normalise = |events: Vec<(String, Value)>| -> Vec<(String, Value)> {
        events
            .into_iter()
            .map(|(n, d)| (n, if d.is_null() { json!({}) } else { d }))
            .collect()
    };
    assert_eq!(normalise(t.events_for("dave")), expected);
    // A guest of the org hears them too (ids only, nothing to decrypt).
    assert_eq!(normalise(t.events_for("gus")), expected);
}

// ── what v1 could not check ──────────────────────────────────────────────────

/// The org decides who reaches the vault; inside it, a guest is like any other
/// account without a vault role: `pending` until an admin gives it one.
#[test]
fn who_reaches_the_vault() {
    let mut t = vault();
    register(&mut t, "gus", 7, "browser");
    assert_eq!(role_of(&mut t, "gus"), "pending");
    assert_eq!(
        refused(
            &mut t,
            "gus",
            "addSecret",
            json!({ "id": sid(1), "kind": "login", "name": "n", "tags": "t", "fields": {} }),
        ),
        "Forbidden"
    );
    set_role(&mut t, "gus", "editor");
    add_login(&mut t, "gus", 1);

    assert_eq!(
        t.anonymous().view("vaultInfo", json!({})),
        Err(Failure::Refused {
            status: 401,
            code: "UNAUTHENTICATED".to_owned()
        })
    );
    assert_eq!(
        t.as_("mallory")
            .call("registerDevice", device(8, "browser"),),
        Err(Failure::Refused {
            status: 404,
            code: "NOT_FOUND".to_owned()
        })
    );
    assert_eq!(
        t.as_("mallory").view("listSecrets", json!({})),
        Err(Failure::Refused {
            status: 404,
            code: "NOT_FOUND".to_owned()
        })
    );
}

/// An account the org removes stops reaching the vault at once, whatever its
/// vault role (v1 needed a key rotation and a removal on every node).
#[test]
fn leaving_the_org_ends_access_at_once() {
    let mut t = vault();
    set_role(&mut t, "bob", "admin");
    t.remove_member("bob");
    assert_eq!(
        t.as_("bob").view("listSecrets", json!({})),
        Err(Failure::Refused {
            status: 404,
            code: "NOT_FOUND".to_owned()
        })
    );
    // The vault still lists their role until an admin removes it, which the
    // client does when it next opens the vault (`allowed` in VaultSession).
    assert_eq!(member(&mut t, "bob")["role"], "admin");
    call(&mut t, "owner", "removeMember", json!({ "account": "bob" }));
    assert_eq!(member(&mut t, "bob"), Value::Null);
}

/// Arguments are a JSON object of exactly the method's parameters.
#[test]
fn malformed_arguments_are_refused_before_anything_is_written() {
    let mut t = vault();
    for args in [
        json!({ "id": sid(1), "kind": "login", "name": "n", "tags": "t" }),
        json!({ "id": sid(1), "kind": "login", "name": "n", "tags": "t", "fields": {}, "extra": 1 }),
        json!({ "id": sid(1), "kind": "login", "name": "n", "tags": "t", "fields": [] }),
    ] {
        assert!(
            matches!(
                t.as_("owner").call("addSecret", args.clone()),
                Err(Failure::App { ref code, .. }) if code == "BadArgs"
            ),
            "{args}"
        );
    }
    assert!(matches!(
        t.as_("owner").call("addKeyWraps", json!({ "wraps": [{ "key_id": "k" }] })),
        Err(Failure::App { ref code, .. }) if code == "BadArgs"
    ));
    assert_eq!(view(&mut t, "owner", "listSecrets", json!({})), json!([]));
}

/// v1's snake_case names are not methods any more: the ABI's are camelCase.
#[test]
fn methods_are_reached_by_their_camel_case_names() {
    let mut t = vault();
    assert!(matches!(
        t.as_("owner").view("vault_info", json!({})),
        Err(Failure::App { ref code, .. }) if code == "UnknownMethod"
    ));
    assert!(matches!(
        t.as_("owner").view("renameVault", json!({ "name": "x" })),
        Err(Failure::App { ref code, .. }) if code == "NotAView"
    ));
}

/// Lists are not capped at one page: a vault of 1,001 secrets lists all of them.
#[test]
fn list_secrets_reads_every_page() {
    let mut t = vault();
    for i in 0..1001u32 {
        call(
            &mut t,
            "owner",
            "addSecret",
            json!({ "id": format!("secret_{i:032x}"), "kind": "login", "name": "n", "tags": "t", "fields": {} }),
        );
    }
    assert_eq!(
        view(&mut t, "owner", "listSecrets", json!({}))
            .as_array()
            .map(Vec::len),
        Some(1001)
    );
    // The trail answers its newest 1,000 lines.
    assert_eq!(
        view(&mut t, "owner", "getAuditLogs", json!({}))
            .as_array()
            .map(Vec::len),
        Some(1000)
    );
}

// ── the person's Hyperfeed feed ──────────────────────────────────────────────

/// What each feed was told since the last look.
fn told(t: &mut TestApp) -> Vec<(String, String)> {
    t.take_xcalls()
        .into_iter()
        .filter(|x| x.method == "postFromApp")
        .map(|x| {
            let title = x.args["input"]["title"]
                .as_str()
                .expect("a title")
                .to_owned();
            (x.app, title)
        })
        .collect()
}

#[test]
fn whoever_can_let_a_device_in_hears_of_it() {
    let mut t = vault();
    for who in ["owner", "bob", "carol"] {
        let link =
            json!({ "feed": format!("feed-{who}"), "code": "c", "name": "Launch", "team": null });
        call(&mut t, who, "connectFeed", link);
    }
    // The vault's own set-up, before it has a key, asks nobody.
    register(&mut t, "owner", 1, "browser");
    give(&mut t, "owner", vec![wrap("k1", 1, "owner")]);
    call(
        &mut t,
        "owner",
        "rotateKey",
        json!({ "keyId": "k1", "from": "" }),
    );
    assert!(told(&mut t).is_empty());
    let waits = "Someone is waiting to get in".to_owned();
    register(&mut t, "bob", 2, "browser");
    assert_eq!(told(&mut t), [("feed-owner".to_owned(), waits)]);

    set_role(&mut t, "bob", "editor");
    assert_eq!(
        told(&mut t),
        [(
            "feed-bob".to_owned(),
            "You are now an Editor: Launch".to_owned()
        )]
    );
    // His first browser is let in by itself; his second asks him and the admin.
    register(&mut t, "bob", 3, "browser");
    assert!(told(&mut t).is_empty());
    give(&mut t, "owner", vec![wrap("k1", 2, "bob")]);
    register(&mut t, "bob", 4, "browser");
    let asks = "A new browser asks for this vault".to_owned();
    assert_eq!(
        told(&mut t),
        [
            ("feed-bob".to_owned(), asks.clone()),
            ("feed-owner".to_owned(), asks)
        ]
    );
    register(&mut t, "bob", 5, "recovery");
    assert!(told(&mut t).is_empty());
    register(&mut t, "bob", 6, "agent");
    assert_eq!(
        told(&mut t),
        [(
            "feed-owner".to_owned(),
            "An agent asks for this vault".to_owned()
        )]
    );
}

#[test]
fn a_feed_hears_nothing_about_a_secret_and_nothing_once_removed() {
    let mut t = vault();
    let link = json!({ "feed": "feed-bob", "code": "c", "name": "Launch", "team": null });
    assert!(t
        .api_key("k", "bob")
        .call("connectFeed", link.clone())
        .is_err());
    call(&mut t, "bob", "connectFeed", link.clone());
    set_role(&mut t, "bob", "editor");
    let _ = told(&mut t);
    let id = add_login(&mut t, "owner", 1);
    call(&mut t, "owner", "trashSecret", json!({ "id": id }));
    assert!(t.take_xcalls().is_empty());

    call(&mut t, "owner", "removeMember", json!({ "account": "bob" }));
    let sent = t.take_xcalls();
    let methods: Vec<_> = sent.iter().map(|x| x.method.as_str()).collect();
    assert_eq!(methods, ["postFromApp", "leaveFeed"]);
    assert_eq!(
        sent[0].args["input"]["title"],
        "You were removed from this vault: Launch"
    );
    assert_eq!(refused(&mut t, "bob", "connectFeed", link), "Forbidden");
}
