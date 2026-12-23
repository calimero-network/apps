//! Chat on core's real wasmtime engine (`TestApp`): v1's `TestHost` tests
//! method for method, v1's storage-enforced rules (owner stamps, writer sets,
//! forged writes from a patched node) as the method checks they became, and the
//! access and wire checks v1 could not express.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// The harness's clock at `init`, in seconds (what message timestamps are).
const NOW: u64 = common::T0 / 1000;
const MAX_MESSAGE_LEN: usize = 20_000;
const MAX_SEARCH_BYTES: usize = 1 << 20;
const MAC_KEY: [u8; 32] = [7; 32]; // the harness's app key
/// The commit before upload counting.
const LEGACY_REV: &str = "f8b41bc4c";
const APP_ID: &str = "test-app"; // the harness's app id
const MAX_TOKEN_LEN: usize = 2_048; // `MAX_SHARE_TOKEN_LEN` in the logic
const MAX_DELETE_WRITES: u32 = 200; // a 20-file staff delete measures 182
const MAX_DELETE_FUEL: u64 = 3_000_000; // and about 1.9M fuel
const DAY: u64 = 24 * 60 * 60; // seconds

/// The owner (creator, so the only admin), members `bob`, `cy` and `dee`, and
/// a guest, `gus`.
fn app() -> TestApp {
    common::app(Org::new().members(["bob", "cy", "dee"]).guests(["gus"]))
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

fn error(result: Result<Value, Failure>) -> (String, String) {
    match result {
        Err(Failure::App { code, fields }) => (
            code,
            fields["message"].as_str().unwrap_or_default().to_owned(),
        ),
        other => panic!("expected an app error, got {other:?}"),
    }
}

fn send_args(text: &str, parent: Option<&str>, ts: u64) -> Value {
    json!({
        "message": text,
        "mentions": [],
        "mentionsUsernames": [],
        "parentMessage": parent,
        "timestamp": ts.to_string(),
        "files": null,
        "images": null,
    })
}

/// A top-level message from `who` at `ts`; its id.
fn send(t: &mut TestApp, who: &str, text: &str, ts: u64) -> String {
    call(t, who, "sendMessage", send_args(text, None, ts))["id"]
        .as_str()
        .expect("an id")
        .to_owned()
}

fn reply(t: &mut TestApp, who: &str, parent: &str, text: &str, ts: u64) -> String {
    call(t, who, "sendMessage", send_args(text, Some(parent), ts))["id"]
        .as_str()
        .expect("an id")
        .to_owned()
}

fn page(t: &mut TestApp, limit: Option<u32>, offset: Option<u32>) -> Value {
    view(
        t,
        "owner",
        "getMessages",
        json!({ "parentMessage": null, "limit": limit, "offset": offset, "searchTerm": null }),
    )
}

fn thread(t: &mut TestApp, parent: &str) -> Value {
    view(
        t,
        "owner",
        "getMessages",
        json!({ "parentMessage": parent, "limit": null, "offset": null, "searchTerm": null }),
    )
}

fn texts(page: &Value) -> Vec<String> {
    page["messages"]
        .as_array()
        .expect("messages")
        .iter()
        .map(|m| m["text"].as_str().expect("text").to_owned())
        .collect()
}

fn role(t: &mut TestApp, who: &str) -> String {
    view(t, "owner", "getMemberRole", json!({ "identity": who }))
        .as_str()
        .expect("a role")
        .to_owned()
}

fn set_role(t: &mut TestApp, actor: &str, target: &str, role: &str) -> Result<Value, Failure> {
    t.as_(actor)
        .call("setMemberRole", json!({ "target": target, "role": role }))
}

fn message_at(t: &mut TestApp, index: u64) -> Value {
    view(
        t,
        "owner",
        "getMessagesFrom",
        json!({ "start": index.to_string(), "limit": 1 }),
    )["messages"][0]
        .clone()
}

fn search(t: &mut TestApp, query: &str, cursor: Value, limit: Option<u32>) -> Value {
    view(
        t,
        "owner",
        "searchMessagesScan",
        json!({ "query": query, "cursor": cursor, "limit": limit }),
    )
}

/// Every hit, page by page; and how many pages it took.
fn search_all(t: &mut TestApp, query: &str, limit: u32) -> (Vec<Value>, usize) {
    let mut hits = Vec::new();
    let mut cursor = Value::Null;
    let mut pages = 0;
    loop {
        let p = search(t, query, cursor, Some(limit));
        pages += 1;
        hits.extend(p["hits"].as_array().expect("hits").iter().cloned());
        if p["nextCursor"].is_null() {
            return (hits, pages);
        }
        cursor = p["nextCursor"].clone();
    }
}

fn ids(hits: &[Value]) -> Vec<String> {
    hits.iter()
        .map(|h| h["id"].as_str().expect("id").to_owned())
        .collect()
}

fn names(t: &TestApp, who: &str) -> Vec<String> {
    t.events_for(who).into_iter().map(|(n, _)| n).collect()
}

// ── init and info ────────────────────────────────────────────────────────────

/// The harness creates the app with no arguments: an unnamed channel, its
/// owner the creator and only admin.
#[test]
fn init_founds_a_channel_owned_by_its_creator() {
    let mut t = app();
    let info = view(&mut t, "bob", "getInfo", json!({}));
    assert_eq!(info["name"], json!(""));
    assert_eq!(info["contextType"], json!("Channel"));
    assert_eq!(info["creator"], json!("owner"));
    assert_eq!(info["createdAt"], json!(NOW.to_string()));
    assert_eq!(
        view(&mut t, "bob", "getChannelInfo", json!({ "channel": "x" })),
        info
    );
    assert_eq!(names(&t, "bob"), ["Initialized"]);
}

#[test]
fn only_admins_change_the_channels_info() {
    let mut t = app();
    assert_eq!(
        error(t.as_("bob").call(
            "updateInfo",
            json!({ "name": "hijacked", "description": null })
        )),
        (
            "Forbidden".to_owned(),
            "Only an admin can change the channel's info".to_owned()
        )
    );
    assert_eq!(
        call(
            &mut t,
            "owner",
            "updateInfo",
            json!({ "name": "General (updated)", "description": "Main" })
        ),
        json!("Info updated")
    );
    let info = view(&mut t, "bob", "getInfo", json!({}));
    assert_eq!(info["name"], json!("General (updated)"));
    assert_eq!(info["description"], json!("Main"));
    assert_eq!(
        names(&t, "bob").last().map(String::as_str),
        Some("InfoUpdated")
    );

    // A promoted admin may; the limits hold for everyone.
    set_role(&mut t, "owner", "bob", "Admin").unwrap();
    call(
        &mut t,
        "bob",
        "updateInfo",
        json!({ "name": "B", "description": null }),
    );
    assert_eq!(
        view(&mut t, "cy", "getInfo", json!({}))["description"],
        json!("Main")
    );
    assert_eq!(
        code(t.as_("owner").call(
            "updateInfo",
            json!({ "name": "x".repeat(101), "description": null })
        )),
        "Invalid"
    );
    assert_eq!(
        code(t.as_("owner").call(
            "updateInfo",
            json!({ "name": null, "description": "x".repeat(1001) })
        )),
        "Invalid"
    );
}

// ── roles ────────────────────────────────────────────────────────────────────

#[test]
fn creator_is_the_sole_admin() {
    let mut t = app();
    assert_eq!(role(&mut t, "owner"), "Admin");
    assert_eq!(role(&mut t, "bob"), "User");
    assert_eq!(
        view(&mut t, "bob", "listRoles", json!({})),
        json!([["owner", "Admin"]])
    );
}

#[test]
fn non_admin_cannot_grant_admin() {
    let mut t = app();
    for (target, r) in [
        ("cy", "Admin"),
        ("bob", "Admin"),
        ("cy", "Mod"),
        ("cy", "Banned"),
    ] {
        assert_eq!(
            error(set_role(&mut t, "bob", target, r)),
            (
                "Forbidden".to_owned(),
                "You don't have permission to change this member's role".to_owned()
            )
        );
    }
    assert_eq!(role(&mut t, "bob"), "User");
    assert_eq!(role(&mut t, "cy"), "User");
}

#[test]
fn setting_a_role_a_member_already_has_announces_nothing() {
    let mut t = app();
    assert_eq!(
        set_role(&mut t, "owner", "owner", "Admin").unwrap(),
        json!("Role unchanged")
    );
    assert_eq!(names(&t, "bob"), ["Initialized"]);
    assert_eq!(
        set_role(&mut t, "owner", "bob", "Mod").unwrap(),
        json!("Role updated")
    );
    assert_eq!(
        t.events_for("cy").last().cloned(),
        Some(("RoleUpdated".to_owned(), json!({ "account": "bob" })))
    );
}

#[test]
fn an_admin_cannot_demote_themselves() {
    let mut t = app();
    for r in ["User", "Mod", "Banned"] {
        assert_eq!(
            error(set_role(&mut t, "owner", "owner", r)),
            (
                "Forbidden".to_owned(),
                "An admin cannot demote themselves below Admin".to_owned()
            )
        );
    }
    assert_eq!(role(&mut t, "owner"), "Admin");
}

#[test]
fn admin_promotes_mod_then_mod_moderates_within_limits() {
    let mut t = app();
    set_role(&mut t, "owner", "bob", "Mod").unwrap();
    assert_eq!(role(&mut t, "bob"), "Mod");
    // A moderator flips a plain member to Banned and back...
    set_role(&mut t, "bob", "cy", "Banned").unwrap();
    assert_eq!(role(&mut t, "cy"), "Banned");
    set_role(&mut t, "bob", "cy", "User").unwrap();
    assert_eq!(role(&mut t, "cy"), "User");
    // ...and nothing else.
    for (target, r) in [
        ("cy", "Mod"),
        ("cy", "Admin"),
        ("owner", "Banned"),
        ("dee", "Mod"),
    ] {
        assert_eq!(code(set_role(&mut t, "bob", target, r)), "Forbidden");
    }
    set_role(&mut t, "owner", "dee", "Mod").unwrap();
    assert_eq!(code(set_role(&mut t, "bob", "dee", "Banned")), "Forbidden");
}

#[test]
fn admin_demotes_mod_to_user() {
    let mut t = app();
    set_role(&mut t, "owner", "bob", "Mod").unwrap();
    set_role(&mut t, "owner", "bob", "User").unwrap();
    assert_eq!(role(&mut t, "bob"), "User");
    // No grant is left behind: bob cannot ban any more.
    assert_eq!(code(set_role(&mut t, "bob", "cy", "Banned")), "Forbidden");
}

#[test]
fn banning_then_clearing_does_not_leave_stale_grants() {
    let mut t = app();
    set_role(&mut t, "owner", "bob", "Admin").unwrap();
    set_role(&mut t, "owner", "bob", "Banned").unwrap();
    assert_eq!(role(&mut t, "bob"), "Banned");
    set_role(&mut t, "owner", "bob", "User").unwrap();
    assert_eq!(role(&mut t, "bob"), "User");
    assert_eq!(
        view(&mut t, "owner", "listRoles", json!({})),
        json!([["owner", "Admin"]])
    );
    assert_eq!(code(set_role(&mut t, "bob", "cy", "Banned")), "Forbidden");
}

/// v1: a ban flag on an admin (only a patched moderator could write one) must
/// not lock the admins out. Here the only way to ban an admin is an admin doing
/// it, which revokes the admin grant first; and the admin check comes first.
#[test]
fn banning_an_admin_revokes_the_admin_grant() {
    let mut t = app();
    set_role(&mut t, "owner", "bob", "Admin").unwrap();
    set_role(&mut t, "bob", "owner", "Banned").unwrap();
    assert_eq!(role(&mut t, "owner"), "Banned");
    assert_eq!(
        code(
            t.as_("owner")
                .call("sendMessage", send_args("hi", None, NOW))
        ),
        "Banned"
    );
    set_role(&mut t, "bob", "owner", "Admin").unwrap();
    assert_eq!(role(&mut t, "owner"), "Admin");
}

#[test]
fn a_member_who_is_not_staff_cannot_ban() {
    let mut t = app();
    assert_eq!(code(set_role(&mut t, "cy", "bob", "Banned")), "Forbidden");
    assert_eq!(code(set_role(&mut t, "gus", "bob", "Banned")), "Forbidden");
    assert_eq!(role(&mut t, "bob"), "User");
}

#[test]
fn a_banned_member_cannot_unban_themselves() {
    let mut t = app();
    set_role(&mut t, "owner", "bob", "Banned").unwrap();
    assert_eq!(code(set_role(&mut t, "bob", "bob", "User")), "Forbidden");
    assert_eq!(role(&mut t, "bob"), "Banned");
}

#[test]
fn banned_member_is_blocked_from_mutations() {
    let mut t = app();
    let id = send(&mut t, "bob", "before", NOW);
    set_role(&mut t, "owner", "bob", "Banned").unwrap();
    for (method, args) in [
        ("sendMessage", send_args("after", None, NOW)),
        (
            "updateReaction",
            json!({ "messageId": id, "emoji": "👍", "add": true }),
        ),
        (
            "editMessage",
            json!({ "messageId": id, "newMessage": "x", "timestamp": NOW.to_string(), "parentId": null }),
        ),
        (
            "deleteMessage",
            json!({ "messageId": id, "parentId": null }),
        ),
        ("setProfile", json!({ "username": "Bob", "avatar": null })),
        ("saveDraft", json!({ "channel": "general", "text": "x" })),
        ("deleteDraft", json!({ "channel": "general" })),
    ] {
        assert_eq!(
            error(t.as_("bob").call(method, args)),
            (
                "Banned".to_owned(),
                "You are banned from this context".to_owned()
            ),
            "{method}"
        );
    }
    // Reads stay open.
    assert_eq!(texts(&page(&mut t, None, None)), ["before"]);
    view(
        &mut t,
        "bob",
        "getMessages",
        json!({ "parentMessage": null, "limit": null, "offset": null, "searchTerm": null }),
    );
}

// ── profiles ─────────────────────────────────────────────────────────────────

#[test]
fn a_profile_is_its_owners_alone_and_its_name_is_kept() {
    let mut t = app();
    let avatar = "ab".repeat(32);
    call(
        &mut t,
        "bob",
        "setProfile",
        json!({ "username": "Bob", "avatar": null }),
    );
    call(
        &mut t,
        "cy",
        "setProfile",
        json!({ "username": "Bob", "avatar": null }),
    );
    // A second call keeps the name; only the avatar changes.
    call(
        &mut t,
        "bob",
        "setProfile",
        json!({ "username": "Robert", "avatar": avatar }),
    );
    call(
        &mut t,
        "bob",
        "setProfile",
        json!({ "username": "Bobby", "avatar": null }),
    );
    assert_eq!(
        view(&mut t, "owner", "getProfiles", json!({})),
        json!([
            { "identity": "bob", "username": "Bob", "avatar": avatar },
            { "identity": "cy", "username": "Bob", "avatar": null },
        ])
    );
    assert_eq!(
        t.events_for("dee").last().cloned(),
        Some(("ProfileUpdated".to_owned(), json!({ "account": "bob" })))
    );
    for (args, message) in [
        (
            json!({ "username": "  ", "avatar": null }),
            "Username cannot be empty",
        ),
        (
            json!({ "username": "x".repeat(51), "avatar": null }),
            "Username cannot be longer than 50 characters",
        ),
    ] {
        assert_eq!(
            error(t.as_("dee").call("setProfile", args)),
            ("Invalid".to_owned(), message.to_owned())
        );
    }
    assert_eq!(
        code(t.as_("dee").call(
            "setProfile",
            json!({ "username": "Dee", "avatar": "not-a-blob" })
        )),
        "Invalid"
    );
}

// ── drafts ───────────────────────────────────────────────────────────────────

#[test]
fn a_draft_round_trips_for_its_author_only() {
    let mut t = app();
    call(
        &mut t,
        "bob",
        "saveDraft",
        json!({ "channel": "general", "text": "half a" }),
    );
    assert_eq!(
        view(&mut t, "bob", "getDraft", json!({ "channel": "general" })),
        json!("half a")
    );
    assert_eq!(
        view(&mut t, "cy", "getDraft", json!({ "channel": "general" })),
        json!("")
    );
    assert_eq!(
        view(&mut t, "bob", "getDraft", json!({ "channel": "random" })),
        json!("")
    );
    // Drafts announce nothing.
    assert_eq!(names(&t, "cy"), ["Initialized"]);
}

#[test]
fn a_deleted_draft_is_gone() {
    let mut t = app();
    for clear in [
        ("deleteDraft", json!({ "channel": "general" })),
        ("saveDraft", json!({ "channel": "general", "text": "" })),
    ] {
        call(
            &mut t,
            "bob",
            "saveDraft",
            json!({ "channel": "general", "text": "x" }),
        );
        call(&mut t, "bob", clear.0, clear.1);
        assert_eq!(
            view(&mut t, "bob", "getDraft", json!({ "channel": "general" })),
            json!("")
        );
    }
}

// ── messages ─────────────────────────────────────────────────────────────────

#[test]
fn a_message_round_trips_with_its_sender_from_the_caller() {
    let mut t = app();
    let sent = call(
        &mut t,
        "bob",
        "sendMessage",
        json!({
            "message": "hi @cy",
            "mentions": ["cy", "cy"],
            "mentionsUsernames": ["cy"],
            "parentMessage": null,
            "timestamp": NOW.to_string(),
            "files": [{ "name": "a.pdf", "mimeType": "application/pdf", "size": 3, "blobIdStr": "0f".repeat(32) }],
            "images": null,
        }),
    );
    assert_eq!(sent["sender"], json!("bob"));
    assert_eq!(sent["index"], json!("0"));
    assert_eq!(sent["timestamp"], json!(NOW.to_string()));
    assert_eq!(sent["mentions"], json!(["cy"]));
    assert_eq!(
        sent["files"],
        json!([{ "name": "a.pdf", "mimeType": "application/pdf", "size": "3", "blobId": "0f".repeat(32), "uploadedAt": common::T0.to_string() }])
    );
    assert_eq!(sent["images"], json!([]));
    assert_eq!(sent["deleted"], Value::Null);
    assert_eq!(sent["editedOn"], Value::Null);
    assert_eq!(sent["threadCount"], json!(0));
    assert_eq!(message_at(&mut t, 0), sent);
    assert_eq!(
        t.events_for("cy").last().cloned(),
        Some(("MessageSent".to_owned(), json!({ "messageId": sent["id"] })))
    );
}

// ── files ────────────────────────────────────────────────────────────────────

fn upload(t: &mut TestApp, who: &str, bytes: &[u8]) -> String {
    let res = t
        .as_(who)
        .call_with_body("uploadFile", json!({}), bytes)
        .unwrap_or_else(|e| panic!("{who} uploadFile: {e:?}"));
    assert_eq!(res["size"], json!(bytes.len().to_string()));
    res["blobId"].as_str().expect("a blob id").to_owned()
}

#[test]
fn an_attachment_is_uploaded_as_a_byte_body_and_read_back_as_a_stream() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    assert_eq!(id.len(), 64);
    assert_eq!(t.blob_refs(&id), 1);
    let sent = call(
        &mut t,
        "bob",
        "sendMessage",
        json!({
            "message": "the file",
            "mentions": [],
            "mentionsUsernames": [],
            "parentMessage": null,
            "timestamp": NOW.to_string(),
            "files": [{ "name": "a.pdf", "mimeType": "application/pdf", "size": 4, "blobIdStr": id }],
            "images": null,
        }),
    );
    assert_eq!(sent["files"][0]["blobId"], json!(id));
    // Every member reads it, a banned one too.
    set_role(&mut t, "owner", "dee", "Banned").unwrap();
    for who in ["cy", "dee"] {
        t.as_(who)
            .view("downloadFile", json!({ "blobId": id }))
            .unwrap_or_else(|e| panic!("{who} downloadFile: {e:?}"));
        assert_eq!(t.last_stream_bytes(), Some(b"%PDF".to_vec()));
    }
    // Sent, it stays: not even its uploader discards it.
    assert_eq!(
        call(&mut t, "bob", "discardUpload", json!({ "blobId": id })),
        json!(false)
    );
    assert_eq!(t.blob_refs(&id), 1);
    // An id this conversation holds no file for.
    assert_eq!(
        code(
            t.as_("cy")
                .view("downloadFile", json!({ "blobId": "0f".repeat(32) }))
        ),
        "NotFound"
    );
    assert_eq!(
        code(
            t.as_("cy")
                .view("downloadFile", json!({ "blobId": "nope" }))
        ),
        "Invalid"
    );
}

/// A message from `who` carrying the upload `blob`; its id.
fn attach(t: &mut TestApp, who: &str, blob: &str, size: usize) -> String {
    let files = json!([{ "name": "a.bin", "mimeType": "application/octet-stream", "size": size, "blobIdStr": blob }]);
    let mut args = send_args("the file", None, NOW);
    args["files"] = files;
    call(t, who, "sendMessage", args)["id"]
        .as_str()
        .expect("an id")
        .to_owned()
}

/// `who` uploads `bytes` and sends them in a message, so a link may be made for them.
fn shared_file(t: &mut TestApp, who: &str, bytes: &[u8]) -> String {
    let id = upload(t, who, bytes);
    attach(t, who, &id, bytes.len());
    id
}

/// A share link `who` asks for `blob`, with `ttl` seconds (or none).
fn share(t: &mut TestApp, who: &str, blob: &str, ttl: Option<u64>) -> Result<Value, Failure> {
    t.as_(who).call(
        "shareLink",
        json!({ "blobId": blob, "ttlSecs": ttl.map(|t| t.to_string()) }),
    )
}

#[test]
fn a_share_link_lasts_a_day_by_default_and_a_week_at_most() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let day = share(&mut t, "bob", &id, None).unwrap();
    assert_eq!(day["expiresAt"], json!((NOW + DAY).to_string()));
    assert!(!day["token"].as_str().unwrap().is_empty());
    let hour = share(&mut t, "bob", &id, Some(3600)).unwrap();
    assert_eq!(hour["expiresAt"], json!((NOW + 3600).to_string()));
    let capped = share(&mut t, "bob", &id, Some(365 * DAY)).unwrap();
    assert_eq!(capped["expiresAt"], json!((NOW + 7 * DAY).to_string()));
    assert_eq!(code(share(&mut t, "bob", &id, Some(0))), "Invalid");
}

#[test]
fn only_a_member_who_can_see_the_upload_gets_a_share_link() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    // Not in the conversation at all.
    assert!(matches!(
        share(&mut t, "mallory", &id, None),
        Err(Failure::Refused { status: 404, .. })
    ));
    set_role(&mut t, "owner", "dee", "Banned").unwrap();
    assert_eq!(code(share(&mut t, "dee", &id, None)), "Banned");
    // A file this conversation holds nothing for, and a malformed id.
    assert_eq!(
        code(share(&mut t, "cy", &"0f".repeat(32), None)),
        "NotFound"
    );
    assert_eq!(code(share(&mut t, "cy", "nope", None)), "Invalid");
}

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

/// A correctly tagged token for `payload`, as `shareLink` would mint it.
fn forged(payload: &Value) -> String {
    let bytes = serde_json::to_vec(payload).unwrap();
    format!("{}.{}", hex(&bytes), hex(&mac(&bytes)))
}

fn payload(purpose: &str, blob: &str, expiry: u64, epoch: u64) -> Value {
    json!({ "purpose": purpose, "blobId": blob, "by": "bob", "expiry": expiry, "epoch": epoch, "appId": APP_ID })
}

/// What the anonymous caller gets for `token`, with bytes egress on.
fn get_shared(t: &mut TestApp, token: &str) -> Result<Value, Failure> {
    t.set_bytes_egress(true);
    t.anonymous().view("getShared", json!({ "token": token }))
}

fn token_of(link: Value) -> String {
    link["token"].as_str().expect("a token").to_owned()
}

#[test]
fn a_share_link_streams_the_file_to_anyone_while_public_links_are_allowed() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    get_shared(&mut t, &token).unwrap();
    assert_eq!(t.last_stream_bytes(), Some(b"%PDF".to_vec()));
    // With the deployer's egress off the route is a 404, whatever the token.
    t.set_bytes_egress(false);
    let off = t.anonymous().view("getShared", json!({ "token": token }));
    assert!(matches!(off, Err(Failure::Refused { status: 404, .. })));
    // An empty token is no token.
    assert_eq!(code(get_shared(&mut t, "")), "Invalid");
}

#[test]
fn an_expired_share_link_is_refused() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let token = token_of(share(&mut t, "bob", &id, Some(60)).unwrap());
    // A view sees the newest log entry's time, so a write moves the clock it reads.
    t.advance(59_000);
    send(&mut t, "bob", "tick", NOW + 59);
    get_shared(&mut t, &token).unwrap();
    t.advance(2_000);
    send(&mut t, "bob", "tock", NOW + 61);
    assert_eq!(error(get_shared(&mut t, &token)).1, "This link has expired");
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
}

#[test]
fn a_token_signed_for_another_purpose_is_refused() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let good = forged(&payload("share", &id, NOW + 60, 0));
    get_shared(&mut t, &good).unwrap();
    let other = forged(&payload("avatar", &id, NOW + 60, 0));
    assert_eq!(
        error(get_shared(&mut t, &other)).1,
        "This link is not valid"
    );
}

#[test]
fn a_tampered_or_malformed_token_is_refused() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let other = shared_file(&mut t, "bob", b"%PNG");
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    let (body, tag) = token.split_once('.').unwrap();
    // Another file's id under the first one's tag, a longer expiry under it,
    // and a tag from the payload of another token.
    let swapped = forged(&payload("share", &other, NOW + 60, 0));
    let (swapped_body, _) = swapped.split_once('.').unwrap();
    let longer = forged(&payload("share", &id, NOW + 60 * DAY, 0));
    let (longer_body, _) = longer.split_once('.').unwrap();
    for bad in [
        format!("{swapped_body}.{tag}"),
        format!("{longer_body}.{tag}"),
        format!("{body}.{}", "00".repeat(32)),
        format!("{body}."),
        body.to_owned(),
        format!("zz.{tag}"),
        format!(".{tag}"),
        String::new(),
    ] {
        assert_eq!(
            error(get_shared(&mut t, &bad)),
            ("Invalid".to_owned(), "This link is not valid".to_owned()),
            "{bad}"
        );
    }
}

#[test]
fn only_an_upload_a_visible_message_carries_gets_a_link() {
    let mut t = app();
    // An unsent draft, and an avatar nobody sent.
    let draft = upload(&mut t, "bob", b"draft image");
    assert_eq!(code(share(&mut t, "bob", &draft, None)), "NotFound");
    let avatar = upload(&mut t, "bob", b"png");
    call(
        &mut t,
        "bob",
        "setProfile",
        json!({ "username": "Bob", "avatar": avatar }),
    );
    assert_eq!(code(share(&mut t, "bob", &avatar, None)), "NotFound");
    // A token minted before the file lost its message, or for a draft, is refused too.
    let forged_draft = forged(&payload("share", &draft, NOW + 60, 0));
    assert_eq!(code(get_shared(&mut t, &forged_draft)), "NotFound");
}

#[test]
fn deleting_the_message_that_carries_a_file_kills_its_links() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    let msg = attach(&mut t, "bob", &id, 4);
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    get_shared(&mut t, &token).unwrap();
    call(
        &mut t,
        "bob",
        "deleteMessage",
        json!({ "messageId": msg, "parentId": null }),
    );
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
    assert_eq!(code(share(&mut t, "bob", &id, None)), "NotFound");
    // Sending the file again does not bring the old link back.
    attach(&mut t, "bob", &id, 4);
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
    let fresh = token_of(share(&mut t, "bob", &id, None).unwrap());
    get_shared(&mut t, &fresh).unwrap();
}

#[test]
fn a_staff_hide_or_removed_reply_kills_the_links_of_its_files() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    let msg = attach(&mut t, "bob", &id, 4);
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    call(
        &mut t,
        "owner",
        "deleteMessage",
        json!({ "messageId": msg, "parentId": null }),
    );
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
    // The sender blanking an already hidden message changes nothing more.
    call(
        &mut t,
        "bob",
        "deleteMessage",
        json!({ "messageId": msg, "parentId": null }),
    );
    let other = upload(&mut t, "bob", b"%PNG");
    let parent = send(&mut t, "cy", "parent", NOW);
    let mut args = send_args("r", Some(&parent), NOW);
    args["files"] = json!([{ "name": "a", "mimeType": "x", "size": 4, "blobIdStr": other }]);
    let r = call(&mut t, "bob", "sendMessage", args)["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let token = token_of(share(&mut t, "bob", &other, None).unwrap());
    call(
        &mut t,
        "owner",
        "deleteMessage",
        json!({ "messageId": r, "parentId": parent }),
    );
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
}

#[test]
fn a_file_in_two_messages_keeps_its_link_until_both_are_gone() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    assert_eq!(upload(&mut t, "cy", b"%PDF"), id);
    let (one, two) = (attach(&mut t, "bob", &id, 4), attach(&mut t, "cy", &id, 4));
    let token = token_of(share(&mut t, "cy", &id, None).unwrap());
    call(
        &mut t,
        "bob",
        "deleteMessage",
        json!({ "messageId": one, "parentId": null }),
    );
    get_shared(&mut t, &token).unwrap();
    call(
        &mut t,
        "cy",
        "deleteMessage",
        json!({ "messageId": two, "parentId": null }),
    );
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
}

#[test]
fn a_link_dies_with_its_minter() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    for who in ["cy", "owner"] {
        assert_eq!(upload(&mut t, who, b"%PDF"), id);
        attach(&mut t, who, &id, 4);
    }
    let (bobs, cys) = (
        token_of(share(&mut t, "bob", &id, None).unwrap()),
        token_of(share(&mut t, "cy", &id, None).unwrap()),
    );
    get_shared(&mut t, &bobs).unwrap();
    set_role(&mut t, "owner", "bob", "Banned").unwrap();
    assert_eq!(code(get_shared(&mut t, &bobs)), "Forbidden");
    get_shared(&mut t, &cys).unwrap();
    // Leaving the org ends the links of the one who left, not the others'.
    t.remove_member("cy");
    assert_eq!(code(get_shared(&mut t, &cys)), "Forbidden");
    let owners = token_of(share(&mut t, "owner", &id, None).unwrap());
    get_shared(&mut t, &owners).unwrap();
}

#[test]
fn an_idle_conversation_still_lets_a_link_expire() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let token = token_of(share(&mut t, "bob", &id, Some(3600)).unwrap());
    t.advance(30 * 60 * 1000);
    t.tick("advanceClock").unwrap();
    get_shared(&mut t, &token).unwrap();
    t.advance(31 * 60 * 1000);
    t.tick("advanceClock").unwrap();
    assert_eq!(error(get_shared(&mut t, &token)).1, "This link has expired");
}

const NAME_CAP: usize = 255; // `MAX_ATTACHMENT_NAME_LEN` in the logic
const MIME_CAP: usize = 127; // `MAX_MIME_LEN` in the logic
const MENTION_CAP: usize = 128; // `MAX_MENTION_LEN` in the logic
const MAX_USERNAME_LEN: usize = 50; // `MAX_USERNAME_LEN` in the logic

/// A store written before upload counting, with `bob`, `cy` and `dee`.
fn legacy_app() -> TestApp {
    TestApp::new(
        &common::component_at(LEGACY_REV),
        Org::new().members(["bob", "cy", "dee"]),
        common::T0,
    )
}

/// A reply to `parent` from `who` carrying the upload `blob`; its id.
fn reply_with(t: &mut TestApp, who: &str, parent: &str, blob: &str) -> String {
    let mut args = send_args("r", Some(parent), NOW);
    args["files"] = json!([{ "name": "a", "mimeType": "x", "size": 3, "blobIdStr": blob }]);
    call(t, who, "sendMessage", args)["id"]
        .as_str()
        .expect("an id")
        .to_owned()
}

fn delete(t: &mut TestApp, who: &str, id: &str, parent: Option<&str>) {
    call(
        t,
        who,
        "deleteMessage",
        json!({ "messageId": id, "parentId": parent }),
    );
}

#[test]
fn a_file_from_before_counting_is_shareable_only_once_sent_again() {
    let mut t = legacy_app();
    let id = upload(&mut t, "bob", b"old");
    let old = attach(&mut t, "bob", &id, 3);
    t.upgrade(common::component()).unwrap();
    t.tick("advanceClock").unwrap();
    for who in ["cy", "dee"] {
        assert_eq!(upload(&mut t, who, b"old"), id);
    }
    assert_eq!(code(share(&mut t, "cy", &id, None)), "NotFound");
    let again = attach(&mut t, "cy", &id, 3);
    let token = token_of(share(&mut t, "cy", &id, None).unwrap());
    get_shared(&mut t, &token).unwrap();
    // The legacy message counted nothing, so deleting it touches no one's links.
    delete(&mut t, "bob", &old, None);
    get_shared(&mut t, &token).unwrap();
    delete(&mut t, "cy", &again, None);
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
    assert_eq!(code(share(&mut t, "cy", &id, None)), "NotFound");
}

#[test]
fn a_hidden_legacy_message_bars_its_files() {
    let mut t = legacy_app();
    let id = upload(&mut t, "bob", b"doc");
    let hidden = attach(&mut t, "cy", &id, 3);
    attach(&mut t, "bob", &id, 3);
    t.upgrade(common::component()).unwrap();
    delete(&mut t, "owner", &hidden, None);
    assert_eq!(code(try_attach(&mut t, "cy", &id)), "Forbidden");
    try_attach(&mut t, "dee", &id).unwrap();
}

#[test]
fn large_messages_cannot_stall_sharing_or_a_tick() {
    let mut t = legacy_app();
    let probe = upload(&mut t, "bob", b"probe");
    attach(&mut t, "bob", &probe, 5);
    for i in 0..30 {
        call(&mut t, "bob", "sendMessage", fat_args(None, i * 20, 10_000));
    }
    t.upgrade(common::component()).unwrap();
    for i in 0..30 {
        call(
            &mut t,
            "cy",
            "sendMessage",
            fat_args(None, 1_000 + i * 20, NAME_CAP),
        );
    }
    for _ in 0..3 {
        t.tick("advanceClock").unwrap();
        assert_eq!(t.last_usage().writes, 0);
    }
    attach(&mut t, "bob", &probe, 5);
    share(&mut t, "bob", &probe, None).unwrap();
}

/// A message of full text and ten files and ten images, each named `name_len` long.
fn fat_args(parent: Option<&str>, first_blob: usize, name_len: usize) -> Value {
    let named = |first: usize| -> Value {
        Value::Array(
            (first..first + 10)
                .map(|i| json!({ "name": "n".repeat(name_len), "mimeType": "x", "size": 6, "blobIdStr": format!("{i:064x}") }))
                .collect(),
        )
    };
    let mut args = send_args(&"x".repeat(MAX_MESSAGE_LEN), parent, NOW);
    args["files"] = named(first_blob);
    args["images"] = named(first_blob + 10);
    args
}

#[test]
fn an_idle_tick_writes_nothing() {
    let mut t = app();
    t.tick("advanceClock").unwrap();
    assert_eq!(t.last_usage().writes, 0);
    shared_file(&mut t, "bob", b"%PDF");
    t.tick("advanceClock").unwrap();
    assert_eq!(t.last_usage().writes, 0);
}

#[test]
fn only_an_uploaded_file_counts_for_a_message() {
    let mut t = app();
    let bytes = b"victim draft";
    let guess = upload(&mut app(), "bob", bytes);
    // A message names the id before anyone uploads it: nothing is counted.
    let early = attach(&mut t, "cy", &guess, 12);
    let id = upload(&mut t, "bob", bytes);
    assert_eq!(id, guess);
    assert_eq!(code(share(&mut t, "bob", &id, None)), "NotFound");
    // Once sent for real, deleting the early message takes nothing off the real count.
    attach(&mut t, "bob", &id, 12);
    delete(&mut t, "cy", &early, None);
    share(&mut t, "bob", &id, None).unwrap();
}

#[test]
fn deleting_a_message_that_named_an_unuploaded_id_leaves_other_links_alone() {
    let mut t = app();
    let bytes = b"victim draft";
    let guess = upload(&mut app(), "bob", bytes);
    let early = attach(&mut t, "cy", &guess, 12);
    let id = upload(&mut t, "bob", bytes);
    attach(&mut t, "bob", &id, 12);
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    delete(&mut t, "cy", &early, None);
    get_shared(&mut t, &token).unwrap();
}

#[test]
fn attachment_and_mention_text_is_capped_on_write() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    let with = |name: usize, mime: usize| {
        let mut a = send_args("m", None, NOW);
        a["files"] = json!([{ "name": "n".repeat(name), "mimeType": "m".repeat(mime), "size": 4, "blobIdStr": id }]);
        a
    };
    let send_it = |t: &mut TestApp, a: Value| t.as_("bob").call("sendMessage", a);
    send_it(&mut t, with(NAME_CAP, MIME_CAP)).unwrap();
    assert_eq!(code(send_it(&mut t, with(NAME_CAP + 1, 1))), "Invalid");
    assert_eq!(code(send_it(&mut t, with(1, MIME_CAP + 1))), "Invalid");
    let mut a = send_args("m", None, NOW);
    a["mentions"] = json!(["a".repeat(MENTION_CAP)]);
    a["mentionsUsernames"] = json!(["u".repeat(MAX_USERNAME_LEN)]);
    send_it(&mut t, a.clone()).unwrap();
    a["mentions"] = json!(["a".repeat(MENTION_CAP + 1)]);
    assert_eq!(code(send_it(&mut t, a.clone())), "Invalid");
    a["mentions"] = json!([]);
    a["mentionsUsernames"] = json!(["u".repeat(MAX_USERNAME_LEN + 1)]);
    assert_eq!(code(send_it(&mut t, a)), "Invalid");
}

/// A message from `who` naming the upload `blob`, as the call that may be refused.
fn try_attach(t: &mut TestApp, who: &str, blob: &str) -> Result<Value, Failure> {
    let mut args = send_args("again", None, NOW);
    args["files"] = json!([{ "name": "a", "mimeType": "x", "size": 4, "blobIdStr": blob }]);
    t.as_(who).call("sendMessage", args)
}

#[test]
fn a_second_uploader_of_the_same_bytes_keeps_either_from_discarding_them() {
    let mut t = app();
    let id = upload(&mut t, "cy", b"%PDF");
    assert_eq!(upload(&mut t, "bob", b"%PDF"), id);
    for who in ["cy", "bob"] {
        assert_eq!(
            call(&mut t, who, "discardUpload", json!({ "blobId": id })),
            json!(false)
        );
    }
    t.as_("cy")
        .view("downloadFile", json!({ "blobId": id }))
        .unwrap();
}

#[test]
fn a_staff_hidden_file_is_neither_re_attached_nor_linked() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    let msg = attach(&mut t, "bob", &id, 4);
    delete(&mut t, "owner", &msg, None);
    assert_eq!(code(try_attach(&mut t, "bob", &id)), "Forbidden");
    assert_eq!(code(share(&mut t, "bob", &id, None)), "Forbidden");
    // A reply a moderator removes is the same.
    let other = upload(&mut t, "bob", b"%PNG");
    let parent = send(&mut t, "cy", "parent", NOW);
    let r = reply_with(&mut t, "bob", &parent, &other);
    delete(&mut t, "owner", &r, Some(&parent));
    assert_eq!(code(try_attach(&mut t, "bob", &other)), "Forbidden");
    assert_eq!(code(share(&mut t, "bob", &other, None)), "Forbidden");
}

#[test]
fn a_bait_post_bars_only_its_sender() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    assert_eq!(upload(&mut t, "cy", b"%PDF"), id);
    let bait = attach(&mut t, "cy", &id, 4);
    let cys = token_of(share(&mut t, "cy", &id, None).unwrap());
    delete(&mut t, "owner", &bait, None);
    // cy is barred: no link, no new message, no avatar, and their old link is dead.
    assert_eq!(code(share(&mut t, "cy", &id, None)), "Forbidden");
    assert_eq!(code(try_attach(&mut t, "cy", &id)), "Forbidden");
    assert_eq!(
        code(
            t.as_("cy")
                .call("setProfile", json!({ "username": "cy", "avatar": id }))
        ),
        "Forbidden"
    );
    assert_eq!(code(get_shared(&mut t, &cys)), "Forbidden");
    // bob's message, link and re-share are untouched, and anyone may still download it.
    get_shared(&mut t, &token).unwrap();
    share(&mut t, "bob", &id, None).unwrap();
    attach(&mut t, "bob", &id, 4);
    t.as_("dee")
        .view("downloadFile", json!({ "blobId": id }))
        .unwrap();
}

#[test]
fn blanking_a_message_twice_releases_its_file_once() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    let (one, _two) = (attach(&mut t, "bob", &id, 4), attach(&mut t, "bob", &id, 4));
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    delete(&mut t, "bob", &one, None);
    delete(&mut t, "bob", &one, None);
    get_shared(&mut t, &token).unwrap();
    share(&mut t, "bob", &id, None).unwrap();
}

#[test]
fn a_first_uploader_cannot_squat_the_links_of_a_file_others_send() {
    let mut t = app();
    let id = upload(&mut t, "cy", b"public logo");
    assert_eq!(upload(&mut t, "bob", b"public logo"), id);
    attach(&mut t, "bob", &id, 11);
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    revoke(&mut t, "cy", Some(&id)).unwrap();
    get_shared(&mut t, &token).unwrap();
}

#[test]
fn an_avatar_does_not_bar_or_kill_a_link() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    set_avatar(&mut t, "cy", &id);
    get_shared(&mut t, &token).unwrap();
    share(&mut t, "bob", &id, None).unwrap();
}

fn set_avatar(t: &mut TestApp, who: &str, blob: &str) {
    call(
        t,
        who,
        "setProfile",
        json!({ "username": who, "avatar": blob }),
    );
}

#[test]
fn a_deleted_or_hidden_message_shows_no_files() {
    let mut t = app();
    let (mine, hidden) = (
        upload(&mut t, "bob", b"%PDF"),
        upload(&mut t, "cy", b"%PNG"),
    );
    let own_msg = attach(&mut t, "bob", &mine, 4);
    let staff_msg = attach(&mut t, "cy", &hidden, 4);
    let mut args = send_args("img", None, NOW);
    args["images"] =
        json!([{ "name": "i", "mimeType": "image/png", "size": 4, "blobIdStr": hidden }]);
    let image_msg = call(&mut t, "cy", "sendMessage", args)["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(message_at(&mut t, 2)["images"][0]["blobId"], json!(hidden));
    delete(&mut t, "bob", &own_msg, None);
    delete(&mut t, "owner", &staff_msg, None);
    delete(&mut t, "owner", &image_msg, None);
    for index in 0..3 {
        let m = message_at(&mut t, index);
        assert_eq!(m["deleted"], json!(true), "{m}");
        assert_eq!((&m["files"], &m["images"]), (&json!([]), &json!([])), "{m}");
    }
}

#[test]
fn an_org_guest_mints_a_link_that_dies_when_they_leave() {
    let mut t = app();
    let id = shared_file(&mut t, "gus", b"%PDF");
    let token = token_of(share(&mut t, "gus", &id, None).unwrap());
    get_shared(&mut t, &token).unwrap();
    t.remove_member("gus");
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
}

#[test]
fn an_anonymous_caller_reaches_get_shared_and_nothing_else_about_files() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    t.set_bytes_egress(true);
    let download = t.anonymous().view("downloadFile", json!({ "blobId": id }));
    assert!(
        matches!(download, Err(Failure::Refused { status: 401, .. })),
        "{download:?}"
    );
    let link = t
        .anonymous()
        .call("shareLink", json!({ "blobId": id, "ttlSecs": null }));
    assert!(
        matches!(link, Err(Failure::Refused { status: 401, .. })),
        "{link:?}"
    );
}

#[test]
fn a_link_is_refused_at_the_second_it_expires() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    // The view's clock reads NOW.
    get_shared(&mut t, &forged(&payload("share", &id, NOW + 1, 0))).unwrap();
    assert_eq!(
        code(get_shared(&mut t, &forged(&payload("share", &id, NOW, 0)))),
        "Forbidden"
    );
}

fn revoke(t: &mut TestApp, who: &str, blob: Option<&str>) -> Result<Value, Failure> {
    t.as_(who).call("revokeShares", json!({ "blobId": blob }))
}

#[test]
fn a_member_revokes_the_links_of_one_file_only() {
    let mut t = app();
    let (a, b) = (
        shared_file(&mut t, "bob", b"%PDF"),
        shared_file(&mut t, "bob", b"%PNG"),
    );
    let (link_a, link_b) = (
        token_of(share(&mut t, "bob", &a, None).unwrap()),
        token_of(share(&mut t, "bob", &b, None).unwrap()),
    );
    revoke(&mut t, "bob", Some(&a)).unwrap();
    assert_eq!(
        error(get_shared(&mut t, &link_a)),
        (
            "Forbidden".to_owned(),
            "This link has been revoked".to_owned()
        )
    );
    get_shared(&mut t, &link_b).unwrap();
    // A link minted after the revoke works, and a second revoke ends it too.
    let again = token_of(share(&mut t, "bob", &a, None).unwrap());
    get_shared(&mut t, &again).unwrap();
    revoke(&mut t, "bob", Some(&a)).unwrap();
    assert_eq!(code(get_shared(&mut t, &again)), "Forbidden");
}

#[test]
fn an_admin_revokes_every_link_or_one_file_of_anyone() {
    let mut t = app();
    let (a, b) = (
        shared_file(&mut t, "bob", b"%PDF"),
        shared_file(&mut t, "cy", b"%PNG"),
    );
    let (link_a, link_b) = (
        token_of(share(&mut t, "bob", &a, None).unwrap()),
        token_of(share(&mut t, "cy", &b, None).unwrap()),
    );
    revoke(&mut t, "owner", Some(&b)).unwrap();
    get_shared(&mut t, &link_a).unwrap();
    assert_eq!(code(get_shared(&mut t, &link_b)), "Forbidden");
    revoke(&mut t, "owner", None).unwrap();
    assert_eq!(code(get_shared(&mut t, &link_a)), "Forbidden");
    // Links made after the sweep are good, and both bumps still count.
    let fresh = token_of(share(&mut t, "cy", &b, None).unwrap());
    get_shared(&mut t, &fresh).unwrap();
}

#[test]
fn a_member_withdraws_only_the_links_they_made() {
    let mut t = app();
    let id = upload(&mut t, "cy", b"%PDF");
    for who in ["bob", "dee"] {
        assert_eq!(upload(&mut t, who, b"%PDF"), id);
    }
    attach(&mut t, "bob", &id, 4);
    attach(&mut t, "dee", &id, 4);
    let (bobs, dees) = (
        token_of(share(&mut t, "bob", &id, None).unwrap()),
        token_of(share(&mut t, "dee", &id, None).unwrap()),
    );
    // Bob sent the file but did not upload it first: he ends his own link, not dee's.
    revoke(&mut t, "bob", Some(&id)).unwrap();
    assert_eq!(code(get_shared(&mut t, &bobs)), "Forbidden");
    get_shared(&mut t, &dees).unwrap();
    // Each member ends just the link they made themselves.
    let again = token_of(share(&mut t, "bob", &id, None).unwrap());
    revoke(&mut t, "dee", Some(&id)).unwrap();
    assert_eq!(code(get_shared(&mut t, &dees)), "Forbidden");
    get_shared(&mut t, &again).unwrap();
    // The first uploader has no file-wide right: only their own links end.
    revoke(&mut t, "cy", Some(&id)).unwrap();
    get_shared(&mut t, &again).unwrap();
    // An admin ends every link of the file.
    revoke(&mut t, "owner", Some(&id)).unwrap();
    assert_eq!(code(get_shared(&mut t, &again)), "Forbidden");
}

#[test]
fn only_an_admin_revokes_beyond_their_own_links() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    revoke(&mut t, "cy", Some(&id)).unwrap();
    // Revoking everything is the admins'.
    assert_eq!(code(revoke(&mut t, "bob", None)), "Forbidden");
    assert_eq!(
        code(revoke(&mut t, "owner", Some(&"0f".repeat(32)))),
        "NotFound"
    );
    assert_eq!(code(revoke(&mut t, "owner", Some("nope"))), "Invalid");
    get_shared(&mut t, &token).unwrap();
    set_role(&mut t, "owner", "bob", "Banned").unwrap();
    assert_eq!(code(revoke(&mut t, "bob", Some(&id))), "Banned");
}

#[test]
fn an_unsent_upload_is_discarded_by_its_uploader_only() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"draft image");
    assert_eq!(
        call(&mut t, "cy", "discardUpload", json!({ "blobId": id })),
        json!(false)
    );
    assert_eq!(
        call(&mut t, "bob", "discardUpload", json!({ "blobId": id })),
        json!(true)
    );
    assert_eq!(t.blob_refs(&id), 0);
    assert_eq!(
        code(t.as_("cy").view("downloadFile", json!({ "blobId": id }))),
        "NotFound"
    );
}

#[test]
fn an_avatar_named_by_a_profile_is_kept() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"png");
    call(
        &mut t,
        "bob",
        "setProfile",
        json!({ "username": "Bob", "avatar": id }),
    );
    assert_eq!(
        call(&mut t, "bob", "discardUpload", json!({ "blobId": id })),
        json!(false)
    );
    assert_eq!(t.blob_refs(&id), 1);
}

#[test]
fn an_upload_needs_a_body_and_an_unbanned_member() {
    let mut t = app();
    assert!(t.as_("bob").call("uploadFile", json!({})).is_err());
    assert_eq!(
        code(t.as_("bob").call_with_body("uploadFile", json!({}), b"")),
        "Invalid"
    );
    set_role(&mut t, "owner", "cy", "Banned").unwrap();
    assert_eq!(
        code(t.as_("cy").call_with_body("uploadFile", json!({}), b"x")),
        "Banned"
    );
}

/// v1 hex-encoded the plaintext into the id; ids are random now, with the
/// timestamp suffix kept.
#[test]
fn a_message_id_does_not_contain_the_message() {
    let mut t = app();
    let a = send(&mut t, "bob", "secret plans", NOW);
    let b = send(&mut t, "bob", "secret plans", NOW);
    assert_ne!(a, b, "identical messages still get distinct ids");
    let long = send(&mut t, "bob", &"y".repeat(5_000), NOW);
    for id in [&a, &b, &long] {
        let (head, ts) = id.split_once('_').expect("<hex>_<ts>");
        assert_eq!(head.len(), 32, "{id}");
        assert!(head.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(ts, NOW.to_string());
    }
}

#[test]
fn what_one_write_may_add_is_bounded() {
    let mut t = app();
    let blob = |i: usize| json!({ "name": "f", "mimeType": "x", "size": 1, "blobIdStr": format!("{i:064x}") });
    let eleven: Vec<Value> = (0..11).map(blob).collect();
    let many: Vec<String> = (0..101).map(|i| format!("m{i}")).collect();
    for (args, message) in [
        (
            send_args(&"x".repeat(MAX_MESSAGE_LEN + 1), None, NOW),
            "Message cannot be longer than 20000 bytes".to_owned(),
        ),
        (
            json!({ "message": "m", "mentions": many, "mentionsUsernames": [], "parentMessage": null, "timestamp": NOW.to_string(), "files": null, "images": null }),
            "A message can mention at most 100 members".to_owned(),
        ),
        (
            json!({ "message": "m", "mentions": [], "mentionsUsernames": [], "parentMessage": null, "timestamp": NOW.to_string(), "files": eleven, "images": null }),
            "A message can carry at most 10 files and 10 images".to_owned(),
        ),
        (
            json!({ "message": "m", "mentions": [], "mentionsUsernames": [], "parentMessage": null, "timestamp": NOW.to_string(), "files": null, "images": [{ "name": "f", "mimeType": "x", "size": 1, "blobIdStr": "3vQB7B6MrGQZaxCuFg4oh" }] }),
            "Invalid blob ID: 3vQB7B6MrGQZaxCuFg4oh".to_owned(),
        ),
        (
            send_args("future", None, NOW + 301),
            format!("Timestamp {} is too far in the future", NOW + 301),
        ),
    ] {
        assert_eq!(
            error(t.as_("bob").call("sendMessage", args)),
            ("Invalid".to_owned(), message)
        );
    }
    assert_eq!(
        error(
            t.as_("bob")
                .call("sendMessage", send_args("r", Some("nope_1"), NOW))
        ),
        ("NotFound".to_owned(), "Parent message not found".to_owned())
    );
    assert_eq!(
        view(&mut t, "bob", "getMessageCount", json!({})),
        json!("0")
    );
    // The past is not bounded: clocks run behind as well as ahead.
    send(&mut t, "bob", "old", 1);
    send(&mut t, "bob", "skewed", NOW + 300);
}

#[test]
fn an_index_keeps_naming_the_same_message_as_the_channel_grows() {
    let mut t = app();
    let first = send(&mut t, "bob", "first", NOW);
    for i in 0..5 {
        send(&mut t, "cy", &format!("later {i}"), NOW);
    }
    call(
        &mut t,
        "bob",
        "deleteMessage",
        json!({ "messageId": first, "parentId": null }),
    );
    let m = message_at(&mut t, 0);
    assert_eq!(m["id"], json!(first));
    assert_eq!(m["deleted"], json!(true));
    assert_eq!(m["text"], json!(""));
    assert_eq!(message_at(&mut t, 3)["text"], json!("later 2"));
}

#[test]
fn catching_up_from_the_last_index_returns_exactly_what_was_missed() {
    let mut t = app();
    for i in 0..3 {
        send(&mut t, "bob", &format!("seen {i}"), NOW);
    }
    for i in 0..4 {
        send(&mut t, "cy", &format!("missed {i}"), NOW);
    }
    let caught = view(
        &mut t,
        "bob",
        "getMessagesFrom",
        json!({ "start": "3", "limit": null }),
    );
    assert_eq!(caught["totalCount"], json!(7));
    assert_eq!(caught["startPosition"], json!(3));
    assert_eq!(
        texts(&caught),
        ["missed 0", "missed 1", "missed 2", "missed 3"]
    );
    let two = view(
        &mut t,
        "bob",
        "getMessagesFrom",
        json!({ "start": "3", "limit": 2 }),
    );
    assert_eq!(texts(&two), ["missed 0", "missed 1"]);
    assert_eq!(
        view(&mut t, "bob", "getMessageCount", json!({})),
        json!("7")
    );
}

#[test]
fn a_cursor_past_the_end_returns_nothing_and_the_current_length() {
    let mut t = app();
    send(&mut t, "bob", "only", NOW);
    let past = view(
        &mut t,
        "bob",
        "getMessagesFrom",
        json!({ "start": "9", "limit": 5 }),
    );
    assert_eq!(
        past,
        json!({ "totalCount": 1, "messages": [], "startPosition": 9 })
    );
}

#[test]
fn a_page_counts_back_from_the_newest_message() {
    let mut t = app();
    for i in 0..5 {
        send(&mut t, "bob", &format!("m{i}"), NOW);
    }
    let newest = page(&mut t, Some(2), None);
    assert_eq!(texts(&newest), ["m3", "m4"]);
    assert_eq!(newest["totalCount"], json!(5));
    assert_eq!(newest["startPosition"], json!(0));
    let older = page(&mut t, Some(2), Some(2));
    assert_eq!(texts(&older), ["m1", "m2"]);
    assert_eq!(older["startPosition"], json!(2));
    assert_eq!(older["messages"][0]["index"], json!("1"));
    assert_eq!(texts(&page(&mut t, Some(2), Some(4))), ["m0"]);
    assert_eq!(texts(&page(&mut t, Some(2), Some(5))), Vec::<String>::new());
    assert_eq!(texts(&page(&mut t, None, None)).len(), 5);
}

#[test]
fn an_empty_channel_pages_from_position_zero() {
    let mut t = app();
    assert_eq!(
        page(&mut t, Some(10), Some(3)),
        json!({ "totalCount": 0, "messages": [], "startPosition": 0 })
    );
}

#[test]
fn a_thread_counts_its_replies_and_pages_them() {
    let mut t = app();
    let parent = send(&mut t, "bob", "parent", NOW);
    let r1 = reply(&mut t, "cy", &parent, "r1", NOW + 1);
    reply(&mut t, "bob", &parent, "r2", NOW + 2);
    let top = message_at(&mut t, 0);
    assert_eq!(top["threadCount"], json!(2));
    assert_eq!(top["threadLastTimestamp"], json!((NOW + 2).to_string()));
    let replies = thread(&mut t, &parent);
    assert_eq!(texts(&replies), ["r1", "r2"]);
    assert_eq!(replies["messages"][0]["parentMessageId"], json!(parent));
    assert_eq!(replies["messages"][0]["sender"], json!("cy"));
    assert_eq!(replies["messages"][1]["index"], json!("1"));
    // A reply is not in the channel, and not a parent.
    assert_eq!(
        view(&mut t, "bob", "getMessageCount", json!({})),
        json!("1")
    );
    assert_eq!(
        code(
            t.as_("bob")
                .call("sendMessage", send_args("nested", Some(&r1), NOW))
        ),
        "NotFound"
    );
    assert_eq!(
        t.events_for("dee").last().map(|e| e.0.clone()),
        Some("MessageSentThread".to_owned())
    );
}

#[test]
fn only_the_sender_edits_a_message() {
    let mut t = app();
    let id = send(&mut t, "bob", "original", NOW);
    let parent = send(&mut t, "bob", "parent", NOW);
    let r = reply(&mut t, "cy", &parent, "reply", NOW);
    for (who, msg, p) in [
        ("cy", &id, None),
        ("owner", &id, None),
        ("bob", &r, Some(&parent)),
    ] {
        assert_eq!(
            error(t.as_(who).call(
                "editMessage",
                json!({ "messageId": msg, "newMessage": "x", "timestamp": NOW.to_string(), "parentId": p })
            )),
            (
                "Forbidden".to_owned(),
                "You can only edit your own messages".to_owned()
            )
        );
    }
    let edited = call(
        &mut t,
        "bob",
        "editMessage",
        json!({ "messageId": id, "newMessage": "fixed", "timestamp": (NOW + 1).to_string(), "parentId": null }),
    );
    assert_eq!(edited["text"], json!("fixed"));
    assert_eq!(edited["editedOn"], json!((NOW + 1).to_string()));
    assert_eq!(
        t.events_for("dee").last().cloned(),
        Some(("MessageEdited".to_owned(), json!({ "messageId": id })))
    );
    let er = call(
        &mut t,
        "cy",
        "editMessage",
        json!({ "messageId": r, "newMessage": "reply!", "timestamp": NOW.to_string(), "parentId": parent }),
    );
    assert_eq!(er["parentMessageId"], json!(parent));
    assert_eq!(texts(&thread(&mut t, &parent)), ["reply!"]);
    // The wrong slot is not found: a reply without its parent, a message with one.
    for (msg, p) in [
        (&r, None),
        (&id, Some(&parent)),
        (&"nope_1".to_owned(), None),
    ] {
        assert_eq!(
            code(t.as_("bob").call(
                "editMessage",
                json!({ "messageId": msg, "newMessage": "x", "timestamp": NOW.to_string(), "parentId": p })
            )),
            "NotFound"
        );
    }
}

#[test]
fn only_the_sender_or_staff_delete_a_message_and_nobody_else_undeletes_it() {
    let mut t = app();
    let mine = send(&mut t, "bob", "mine", NOW);
    let spam = send(&mut t, "cy", "spam", NOW);
    assert_eq!(
        error(t.as_("dee").call(
            "deleteMessage",
            json!({ "messageId": spam, "parentId": null })
        )),
        (
            "Forbidden".to_owned(),
            "You don't have permission to delete this message".to_owned()
        )
    );
    call(
        &mut t,
        "bob",
        "deleteMessage",
        json!({ "messageId": mine, "parentId": null }),
    );
    call(
        &mut t,
        "owner",
        "deleteMessage",
        json!({ "messageId": spam, "parentId": null }),
    );
    for i in 0..2 {
        let m = message_at(&mut t, i);
        assert_eq!(m["deleted"], json!(true));
        assert_eq!(m["text"], json!(""));
        assert_eq!(m["reactions"], Value::Null);
    }
    // The sender's edit does not bring back a message the staff removed.
    call(
        &mut t,
        "cy",
        "editMessage",
        json!({ "messageId": spam, "newMessage": "back", "timestamp": NOW.to_string(), "parentId": null }),
    );
    assert_eq!(message_at(&mut t, 1)["text"], json!(""));
    assert_eq!(
        t.events_for("dee").last().cloned(),
        Some(("MessageEdited".to_owned(), json!({ "messageId": spam })))
    );
}

#[test]
fn a_moderator_removes_a_thread_reply_and_a_member_cannot() {
    let mut t = app();
    set_role(&mut t, "owner", "dee", "Mod").unwrap();
    let parent = send(&mut t, "bob", "parent", NOW);
    let a = reply(&mut t, "cy", &parent, "a", NOW + 1);
    let b = reply(&mut t, "cy", &parent, "b", NOW + 2);
    let own = reply(&mut t, "bob", &parent, "own", NOW + 3);
    assert_eq!(
        code(t.as_("bob").call(
            "deleteMessage",
            json!({ "messageId": a, "parentId": parent })
        )),
        "Forbidden"
    );
    call(
        &mut t,
        "dee",
        "deleteMessage",
        json!({ "messageId": b, "parentId": parent }),
    );
    call(
        &mut t,
        "bob",
        "deleteMessage",
        json!({ "messageId": own, "parentId": parent }),
    );
    let replies = thread(&mut t, &parent);
    assert_eq!(texts(&replies), ["a", ""], "removed outright vs blanked");
    assert_eq!(replies["messages"][1]["deleted"], json!(true));
    let top = message_at(&mut t, 0);
    assert_eq!(top["threadCount"], json!(2));
    assert_eq!(top["threadLastTimestamp"], json!((NOW + 3).to_string()));
    // A removed reply is gone: not found again, and cannot be reacted to.
    assert_eq!(
        code(t.as_("dee").call(
            "deleteMessage",
            json!({ "messageId": b, "parentId": parent })
        )),
        "NotFound"
    );
    assert_eq!(
        code(t.as_("cy").call(
            "updateReaction",
            json!({ "messageId": b, "emoji": "👍", "add": true })
        )),
        "NotFound"
    );
    assert_eq!(
        t.events_for("cy").last().cloned(),
        Some(("MessageSentThread".to_owned(), json!({ "messageId": own })))
    );
}

// ── reactions ────────────────────────────────────────────────────────────────

#[test]
fn a_reaction_records_the_caller_account() {
    let mut t = app();
    let id = send(&mut t, "owner", "hi", NOW);
    assert_eq!(
        call(
            &mut t,
            "bob",
            "updateReaction",
            json!({ "messageId": id, "emoji": "👍", "add": true })
        ),
        json!("Reaction added successfully")
    );
    // Twice is still once.
    call(
        &mut t,
        "bob",
        "updateReaction",
        json!({ "messageId": id, "emoji": "👍", "add": true }),
    );
    call(
        &mut t,
        "cy",
        "updateReaction",
        json!({ "messageId": id, "emoji": "👍", "add": true }),
    );
    assert_eq!(
        message_at(&mut t, 0)["reactions"],
        json!({ "👍": ["bob", "cy"] })
    );
    assert_eq!(
        t.events_for("dee").last().cloned(),
        Some(("ReactionUpdated".to_owned(), json!({ "messageId": id })))
    );
}

/// v1 keyed reactions by display name, so two members called "Bob" shared one;
/// they are keyed by account.
#[test]
fn same_named_members_do_not_share_a_reaction() {
    let mut t = app();
    call(
        &mut t,
        "bob",
        "setProfile",
        json!({ "username": "Bob", "avatar": null }),
    );
    call(
        &mut t,
        "cy",
        "setProfile",
        json!({ "username": "Bob", "avatar": null }),
    );
    let id = send(&mut t, "owner", "hi", NOW);
    call(
        &mut t,
        "bob",
        "updateReaction",
        json!({ "messageId": id, "emoji": "🎉", "add": true }),
    );
    call(
        &mut t,
        "cy",
        "updateReaction",
        json!({ "messageId": id, "emoji": "🎉", "add": true }),
    );
    call(
        &mut t,
        "bob",
        "updateReaction",
        json!({ "messageId": id, "emoji": "🎉", "add": false }),
    );
    assert_eq!(message_at(&mut t, 0)["reactions"], json!({ "🎉": ["cy"] }));
}

/// v1: a forged removal of someone else's reaction. A removal only ever names
/// the caller's own.
#[test]
fn a_reaction_is_its_reactors_alone() {
    let mut t = app();
    let id = send(&mut t, "owner", "hi", NOW);
    call(
        &mut t,
        "bob",
        "updateReaction",
        json!({ "messageId": id, "emoji": "👍", "add": true }),
    );
    assert_eq!(
        call(
            &mut t,
            "cy",
            "updateReaction",
            json!({ "messageId": id, "emoji": "👍", "add": false })
        ),
        json!("Reaction removed successfully")
    );
    assert_eq!(message_at(&mut t, 0)["reactions"], json!({ "👍": ["bob"] }));
}

#[test]
fn removing_the_last_reaction_of_a_kind_removes_the_kind() {
    let mut t = app();
    let id = send(&mut t, "owner", "hi", NOW);
    call(
        &mut t,
        "bob",
        "updateReaction",
        json!({ "messageId": id, "emoji": "👍", "add": true }),
    );
    call(
        &mut t,
        "bob",
        "updateReaction",
        json!({ "messageId": id, "emoji": "❤️", "add": true }),
    );
    call(
        &mut t,
        "bob",
        "updateReaction",
        json!({ "messageId": id, "emoji": "👍", "add": false }),
    );
    assert_eq!(message_at(&mut t, 0)["reactions"], json!({ "❤️": ["bob"] }));
    call(
        &mut t,
        "bob",
        "updateReaction",
        json!({ "messageId": id, "emoji": "❤️", "add": false }),
    );
    assert_eq!(message_at(&mut t, 0)["reactions"], Value::Null);
}

#[test]
fn a_bad_emoji_or_unknown_message_is_refused() {
    let mut t = app();
    let id = send(&mut t, "owner", "hi", NOW);
    for emoji in [String::new(), "x".repeat(65), "a\u{1f}b".to_owned()] {
        assert_eq!(
            error(t.as_("bob").call(
                "updateReaction",
                json!({ "messageId": id, "emoji": emoji, "add": true })
            )),
            ("Invalid".to_owned(), "Invalid emoji".to_owned())
        );
    }
    assert_eq!(
        error(t.as_("bob").call(
            "updateReaction",
            json!({ "messageId": "nope_1", "emoji": "👍", "add": true })
        )),
        ("NotFound".to_owned(), "Message not found".to_owned())
    );
}

// ── read state ───────────────────────────────────────────────────────────────

#[test]
fn a_read_receipt_is_per_account() {
    let mut t = app();
    send(&mut t, "owner", "one", NOW - 10);
    send(&mut t, "owner", "hey @everyone", NOW - 5);
    call(
        &mut t,
        "owner",
        "sendMessage",
        json!({ "message": "hi bob", "mentions": ["bob"], "mentionsUsernames": [], "parentMessage": null, "timestamp": (NOW - 4).to_string(), "files": null, "images": null }),
    );
    call(
        &mut t,
        "owner",
        "sendMessage",
        json!({ "message": "hey all", "mentions": [], "mentionsUsernames": ["everyone"], "parentMessage": null, "timestamp": (NOW - 3).to_string(), "files": null, "images": null }),
    );
    send(&mut t, "bob", "my own", NOW - 2);
    assert_eq!(view(&mut t, "bob", "getUnreadCount", json!({})), json!(4));
    assert_eq!(
        view(&mut t, "bob", "getUnreadMentions", json!({})),
        json!(2)
    );
    assert_eq!(
        call(
            &mut t,
            "bob",
            "markAsRead",
            json!({ "timestamp": (NOW - 4).to_string() })
        ),
        json!("ok")
    );
    assert_eq!(view(&mut t, "bob", "getUnreadCount", json!({})), json!(1));
    assert_eq!(
        view(&mut t, "bob", "getUnreadMentions", json!({})),
        json!(1)
    );
    // Cy's are untouched; the owner's own messages never count for them.
    assert_eq!(view(&mut t, "cy", "getUnreadCount", json!({})), json!(5));
    assert_eq!(view(&mut t, "owner", "getUnreadCount", json!({})), json!(1));
    // Marking read announces nothing; the legacy no-op answers "ok".
    assert_eq!(
        names(&t, "cy").last().map(String::as_str),
        Some("MessageSent")
    );
    assert_eq!(
        view(
            &mut t,
            "bob",
            "markMessagesAsRead",
            json!({ "channel": null, "timestamp": null })
        ),
        json!("ok")
    );
}

#[test]
fn a_deleted_message_is_not_unread() {
    let mut t = app();
    let id = send(&mut t, "owner", "oops", NOW);
    assert_eq!(view(&mut t, "bob", "getUnreadCount", json!({})), json!(1));
    call(
        &mut t,
        "owner",
        "deleteMessage",
        json!({ "messageId": id, "parentId": null }),
    );
    assert_eq!(view(&mut t, "bob", "getUnreadCount", json!({})), json!(0));
}

// ── search ───────────────────────────────────────────────────────────────────

#[test]
fn an_oversized_search_term_is_refused() {
    let mut t = app();
    let long = "x".repeat(257);
    for method in ["searchMessages", "searchMessagesScan"] {
        assert_eq!(
            error(t.as_("bob").view(
                method,
                json!({ "query": long, "cursor": null, "limit": null })
            )),
            (
                "Invalid".to_owned(),
                "Search term too long: 257 characters, limit is 256".to_owned()
            )
        );
    }
    assert_eq!(
        code(t.as_("bob").view(
            "getMessages",
            json!({ "parentMessage": null, "limit": null, "offset": null, "searchTerm": long })
        )),
        "Invalid"
    );
}

#[test]
fn a_normal_search_term_still_works() {
    let mut t = app();
    send(&mut t, "bob", "hello world", NOW);
    send(&mut t, "bob", "other", NOW);
    let found = view(
        &mut t,
        "bob",
        "getMessages",
        json!({ "parentMessage": null, "limit": 10, "offset": 0, "searchTerm": "WORLD" }),
    );
    assert_eq!(found["totalCount"], json!(1));
    assert_eq!(texts(&found), ["hello world"]);
    assert_eq!(found["messages"][0]["index"], json!("0"));
    let x = "x".repeat(256);
    view(
        &mut t,
        "bob",
        "searchMessages",
        json!({ "query": x, "cursor": null, "limit": null }),
    );
}

#[test]
fn a_hit_is_opened_at_the_position_message_position_names() {
    let mut t = app();
    send(&mut t, "bob", "first", NOW);
    let id = send(&mut t, "bob", "the needle", NOW);
    let parent = send(&mut t, "bob", "parent", NOW);
    let r = reply(&mut t, "cy", &parent, "reply", NOW);
    let hit = &view(
        &mut t,
        "cy",
        "searchMessages",
        json!({ "query": "needle", "cursor": null, "limit": null }),
    )["hits"][0];
    assert_eq!(hit["id"], json!(id));
    assert_eq!(hit["index"], json!("1"));
    assert_eq!(
        view(&mut t, "cy", "messagePosition", json!({ "messageId": id })),
        json!("1")
    );
    for none in [r, "nope_1".to_owned()] {
        assert_eq!(
            view(
                &mut t,
                "cy",
                "messagePosition",
                json!({ "messageId": none })
            ),
            Value::Null
        );
    }
}

#[test]
fn search_is_newest_first_and_lists_a_reply_with_its_thread() {
    let mut t = app();
    let first = send(&mut t, "bob", "needle one", 1);
    let quiet = send(&mut t, "bob", "nothing here", 2);
    let last = send(&mut t, "cy", "needle three", 3);
    let late = reply(&mut t, "cy", &quiet, "a needle in the thread", 4);
    let own = reply(&mut t, "bob", &last, "needle again", 5);

    let p = search(&mut t, "NEEDLE", Value::Null, None);
    let hits = p["hits"].as_array().unwrap().clone();
    assert_eq!(ids(&hits), [last.clone(), own, late, first]);
    assert!(p["nextCursor"].is_null(), "the whole channel fits one page");
    assert_eq!(p["frontierTimestamp"], json!("1"));
    let r = &hits[2];
    assert_eq!(r["parentMessageId"], json!(quiet));
    assert_eq!(
        r["index"],
        json!("1"),
        "a reply carries its parent's position"
    );
    assert_eq!(
        (&r["timestamp"], &r["anchorTimestamp"]),
        (&json!("4"), &json!("2"))
    );
    assert_eq!(r["sender"], json!("cy"));
    assert_eq!(hits[0]["sender"], json!("cy"));
    assert_eq!(hits[3]["sender"], json!("bob"));
    assert_eq!(hits[3]["parentMessageId"], Value::Null);
    // `searchMessages` answers the same walk.
    assert_eq!(
        view(
            &mut t,
            "owner",
            "searchMessages",
            json!({ "query": "NEEDLE", "cursor": null, "limit": null })
        ),
        p
    );
}

#[test]
fn search_pages_by_cursor_without_gaps_or_repeats() {
    let mut t = app();
    for i in 0..12u64 {
        let id = send(&mut t, "bob", &format!("needle {i}"), 10 + i);
        if i % 4 == 0 {
            for r in 0..5u64 {
                reply(
                    &mut t,
                    "cy",
                    &id,
                    &format!("needle reply {i}.{r}"),
                    100 + i * 10 + r,
                );
            }
        }
    }
    let whole = search(&mut t, "needle", Value::Null, Some(50));
    let whole_ids = ids(whole["hits"].as_array().unwrap());
    assert_eq!(whole_ids.len(), 12 + 3 * 5);
    assert!(whole["nextCursor"].is_null());
    for limit in [1, 2, 3, 7] {
        let (paged, pages) = search_all(&mut t, "needle", limit);
        assert_eq!(ids(&paged), whole_ids, "paging by {limit}");
        assert!(pages >= whole_ids.len().div_ceil(limit as usize));
    }
    let first = search(&mut t, "needle", Value::Null, Some(3));
    send(&mut t, "bob", "needle late", 999);
    let next = search(&mut t, "needle", first["nextCursor"].clone(), Some(3));
    assert_eq!(next["hits"][0]["id"], json!(whole_ids[3]));
}

#[test]
fn deleted_and_removed_messages_are_not_found() {
    let mut t = app();
    set_role(&mut t, "owner", "dee", "Mod").unwrap();
    let own = send(&mut t, "bob", "needle mine", 1);
    let spam = send(&mut t, "cy", "needle spam", 2);
    let parent = send(&mut t, "bob", "parent", 3);
    let removed = reply(&mut t, "cy", &parent, "needle removed reply", 4);
    let withdrawn = reply(&mut t, "bob", &parent, "needle withdrawn reply", 5);
    let kept = send(&mut t, "bob", "needle kept", 6);
    call(
        &mut t,
        "bob",
        "deleteMessage",
        json!({ "messageId": own, "parentId": null }),
    );
    call(
        &mut t,
        "owner",
        "deleteMessage",
        json!({ "messageId": spam, "parentId": null }),
    );
    call(
        &mut t,
        "dee",
        "deleteMessage",
        json!({ "messageId": removed, "parentId": parent }),
    );
    call(
        &mut t,
        "bob",
        "deleteMessage",
        json!({ "messageId": withdrawn, "parentId": parent }),
    );
    let (hits, _) = search_all(&mut t, "needle", 50);
    assert_eq!(ids(&hits), [kept]);
    let p = view(
        &mut t,
        "bob",
        "getMessages",
        json!({ "parentMessage": null, "limit": null, "offset": null, "searchTerm": "spam" }),
    );
    assert_eq!(p["totalCount"], json!(0));
}

#[test]
fn search_reads_text_as_it_is_shown() {
    let mut t = app();
    send(
        &mut t,
        "bob",
        "<p>Meet at the <strong>Caf\u{e9}</strong> &amp; bring the \u{fb01}les</p>",
        1,
    );
    let found = search(&mut t, "cafe", Value::Null, None);
    let hit = &found["hits"][0];
    let snippet = hit["snippet"].as_str().unwrap();
    assert_eq!(snippet, "Meet at the Caf\u{e9} & bring the \u{fb01}les");
    let units: Vec<u16> = snippet.encode_utf16().collect();
    let (s, e) = (
        hit["matchStart"].as_u64().unwrap() as usize,
        hit["matchEnd"].as_u64().unwrap() as usize,
    );
    assert_eq!(String::from_utf16(&units[s..e]).unwrap(), "Caf\u{e9}");
    for query in ["files", "  CAFÉ  ", "the caf"] {
        assert_eq!(
            search(&mut t, query, Value::Null, None)["hits"]
                .as_array()
                .unwrap()
                .len(),
            1,
            "{query:?}"
        );
    }
    for query in ["strong", "<p>", "amp"] {
        assert!(
            search(&mut t, query, Value::Null, None)["hits"]
                .as_array()
                .unwrap()
                .is_empty(),
            "{query:?}"
        );
    }
}

#[test]
fn an_empty_query_finds_nothing_and_a_bad_cursor_is_refused() {
    let mut t = app();
    send(&mut t, "bob", "hello", 1);
    let empty = search(&mut t, "   ", Value::Null, None);
    assert_eq!(empty["hits"], json!([]));
    assert!(empty["nextCursor"].is_null());
    for cursor in ["nope", "5", "-1", "0:bad"] {
        let result = t.as_("owner").view(
            "searchMessagesScan",
            json!({ "query": "hello", "cursor": cursor, "limit": null }),
        );
        assert_eq!(
            error(result),
            ("Invalid".to_owned(), "Invalid search cursor".to_owned()),
            "{cursor:?}"
        );
    }
    assert_eq!(
        search(&mut t, "hello", Value::Null, Some(0))["hits"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

/// However long the channel, one call reads at most `MAX_SEARCH_BYTES` of text,
/// then hands back a cursor.
#[test]
fn one_call_reads_a_bounded_slice_of_a_big_channel() {
    let mut t = app();
    send(&mut t, "bob", "the needle is in the oldest message", 1);
    let filler = "x".repeat(MAX_MESSAGE_LEN);
    let n = 3 * MAX_SEARCH_BYTES / MAX_MESSAGE_LEN;
    for i in 0..n {
        send(&mut t, "bob", &filler, 2 + i as u64);
    }
    let per_call = MAX_SEARCH_BYTES.div_ceil(MAX_MESSAGE_LEN);
    let first = search(&mut t, "needle", Value::Null, None);
    assert_eq!(first["hits"], json!([]));
    let cursor: usize = first["nextCursor"].as_str().unwrap().parse().unwrap();
    let read = n - cursor;
    assert!(
        read <= per_call + 1,
        "one call read {read}, the cap allows {per_call}"
    );
    let (hits, pages) = search_all(&mut t, "needle", 20);
    assert_eq!(hits.len(), 1);
    assert!(pages >= 3, "the walk took {pages} pages");
}

// ── access and wire ──────────────────────────────────────────────────────────

/// Every read is a view.
#[test]
fn every_read_is_callable_as_a_view() {
    let mut t = app();
    let id = send(&mut t, "bob", "hello", NOW);
    for (method, args) in [
        ("getInfo", json!({})),
        ("getChannelInfo", json!({ "channel": null })),
        (
            "markMessagesAsRead",
            json!({ "channel": null, "timestamp": null }),
        ),
        ("getUnreadCount", json!({})),
        ("getUnreadMentions", json!({})),
        ("getProfiles", json!({})),
        ("getDraft", json!({ "channel": "general" })),
        ("getMemberRole", json!({ "identity": "bob" })),
        ("listRoles", json!({})),
        (
            "getMessages",
            json!({ "parentMessage": id, "limit": null, "offset": null, "searchTerm": null }),
        ),
        ("getMessagesFrom", json!({ "start": "0", "limit": null })),
        ("getMessageCount", json!({})),
        (
            "searchMessages",
            json!({ "query": "hello", "cursor": null, "limit": null }),
        ),
        (
            "searchMessagesScan",
            json!({ "query": "hello", "cursor": null, "limit": null }),
        ),
        ("messagePosition", json!({ "messageId": id })),
    ] {
        view(&mut t, "gus", method, args);
    }
}

/// A guest reaches the conversation like any member; an outsider and an
/// anonymous caller are refused by the platform before the app runs.
#[test]
fn guests_take_part_and_outsiders_are_refused() {
    let mut t = app();
    let id = send(&mut t, "gus", "from a guest", NOW);
    call(
        &mut t,
        "gus",
        "updateReaction",
        json!({ "messageId": id, "emoji": "👍", "add": true }),
    );
    assert_eq!(message_at(&mut t, 0)["sender"], json!("gus"));
    for (method, args) in [
        ("getInfo", json!({})),
        ("getMessagesFrom", json!({ "start": "0", "limit": null })),
    ] {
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
    assert_eq!(
        t.as_("mallory")
            .call("sendMessage", send_args("x", None, NOW)),
        Err(Failure::Refused {
            status: 404,
            code: "NOT_FOUND".to_owned()
        })
    );
    assert_eq!(
        t.anonymous().call("sendMessage", send_args("x", None, NOW)),
        Err(Failure::Refused {
            status: 401,
            code: "UNAUTHENTICATED".to_owned()
        })
    );
    assert_eq!(
        view(&mut t, "owner", "getMessageCount", json!({})),
        json!("1")
    );
}

#[test]
fn a_removed_member_is_refused() {
    let mut t = app();
    let id = send(&mut t, "bob", "before", NOW);
    t.remove_member("bob");
    for result in [
        t.as_("bob")
            .call("sendMessage", send_args("after", None, NOW)),
        t.as_("bob").call(
            "deleteMessage",
            json!({ "messageId": id, "parentId": null }),
        ),
        t.as_("bob").view("getInfo", json!({})),
    ] {
        assert_eq!(
            result,
            Err(Failure::Refused {
                status: 404,
                code: "NOT_FOUND".to_owned()
            })
        );
    }
    assert_eq!(message_at(&mut t, 0)["sender"], json!("bob"));
}

#[test]
fn malformed_arguments_are_refused_before_anything_is_written() {
    let mut t = app();
    for args in [
        json!({ "message": "m" }),
        json!({ "message": "m", "mentions": [], "mentionsUsernames": [], "parentMessage": null, "timestamp": NOW.to_string(), "files": null, "images": null, "extra": 1 }),
        // u64 travels as a decimal string.
        json!({ "message": "m", "mentions": [], "mentionsUsernames": [], "parentMessage": null, "timestamp": NOW, "files": null, "images": null }),
        // v1's snake_case argument names.
        json!({ "message": "m", "mentions": [], "mentions_usernames": [], "parent_message": null, "timestamp": NOW.to_string() }),
    ] {
        assert_eq!(
            code(t.as_("bob").call("sendMessage", args.clone())),
            "BadArgs",
            "{args}"
        );
    }
    assert_eq!(
        code(
            t.as_("owner")
                .call("setMemberRole", json!({ "target": "bob", "role": "Owner" }))
        ),
        "BadArgs"
    );
    assert_eq!(
        view(&mut t, "owner", "getMessageCount", json!({})),
        json!("0")
    );
    assert_eq!(names(&t, "bob"), ["Initialized"]);
}

#[test]
fn methods_are_reached_by_their_camel_case_names() {
    let mut t = app();
    assert_eq!(
        code(t.as_("bob").call("send_message", send_args("m", None, NOW))),
        "UnknownMethod"
    );
    assert_eq!(
        code(t.as_("bob").view("sendMessage", send_args("m", None, NOW))),
        "NotAView"
    );
    assert_eq!(
        code(t.as_("bob").view("markAsRead", json!({ "timestamp": "1" }))),
        "NotAView"
    );
    t.as_("bob")
        .call("getInfo", json!({}))
        .expect("a view as a call");
}

/// A staff-removed file, as `bob` uploaded and sent it.
fn barred_file(t: &mut TestApp, bytes: &[u8]) -> String {
    let id = upload(t, "bob", bytes);
    let msg = attach(t, "bob", &id, bytes.len());
    delete(t, "owner", &msg, None);
    id
}

#[test]
fn a_member_cannot_publish_a_file_they_did_not_upload() {
    let mut t = app();
    let avatar = upload(&mut t, "bob", b"private selfie");
    set_avatar(&mut t, "bob", &avatar);
    // Avatar-only: not linkable, even by its uploader.
    assert_eq!(code(share(&mut t, "bob", &avatar, None)), "NotFound");
    // cy names it in a message, which displays it but counts nothing.
    attach(&mut t, "cy", &avatar, 14);
    assert_eq!(code(share(&mut t, "cy", &avatar, None)), "Forbidden");
    assert_eq!(code(share(&mut t, "bob", &avatar, None)), "NotFound");
    // The uploader sending it is what makes it linkable, by the uploader alone.
    attach(&mut t, "bob", &avatar, 14);
    assert_eq!(code(share(&mut t, "cy", &avatar, None)), "Forbidden");
    share(&mut t, "bob", &avatar, None).unwrap();
}

#[test]
fn a_planted_message_bars_nothing_of_anothers_file() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let token = token_of(share(&mut t, "bob", &id, None).unwrap());
    let planted = attach(&mut t, "cy", &id, 4);
    delete(&mut t, "owner", &planted, None);
    get_shared(&mut t, &token).unwrap();
    share(&mut t, "bob", &id, None).unwrap();
}

fn unbar(t: &mut TestApp, who: &str, blob: &str, account: &str) -> Result<Value, Failure> {
    t.as_(who)
        .call("unbarFile", json!({ "blobId": blob, "account": account }))
}

#[test]
fn an_admin_lifts_a_bar_and_old_links_stay_dead() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    assert_eq!(upload(&mut t, "cy", b"%PDF"), id);
    let one = attach(&mut t, "bob", &id, 4);
    attach(&mut t, "cy", &id, 4);
    let tok = token_of(share(&mut t, "bob", &id, None).unwrap());
    delete(&mut t, "owner", &one, None);
    assert_eq!(code(share(&mut t, "bob", &id, None)), "Forbidden");
    assert_eq!(code(unbar(&mut t, "bob", &id, "bob")), "Forbidden");
    set_role(&mut t, "owner", "dee", "Mod").unwrap();
    assert_eq!(code(unbar(&mut t, "dee", &id, "bob")), "Forbidden");
    // The pair is named exactly: cy was never barred.
    assert_eq!(code(unbar(&mut t, "owner", &id, "cy")), "NotFound");
    unbar(&mut t, "owner", &id, "bob").unwrap();
    assert_eq!(code(unbar(&mut t, "owner", &id, "bob")), "NotFound");
    // Free again once bob sends it; the link from before the bar stays dead.
    assert_eq!(code(share(&mut t, "bob", &id, None)), "NotFound");
    attach(&mut t, "bob", &id, 4);
    share(&mut t, "bob", &id, None).unwrap();
    assert_eq!(code(get_shared(&mut t, &tok)), "Forbidden");
}

#[test]
fn an_unbar_alone_keeps_the_old_token_dead() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    assert_eq!(upload(&mut t, "cy", b"%PDF"), id);
    attach(&mut t, "bob", &id, 4);
    let cys_msg = attach(&mut t, "cy", &id, 4);
    let tok = token_of(share(&mut t, "cy", &id, None).unwrap());
    delete(&mut t, "owner", &cys_msg, None);
    unbar(&mut t, "owner", &id, "cy").unwrap();
    // cy carries it again, which alone must not revive the token.
    attach(&mut t, "cy", &id, 4);
    assert_eq!(code(get_shared(&mut t, &tok)), "Forbidden");
}

#[test]
fn a_self_delete_does_not_dodge_the_staff_bar() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    let msg = attach(&mut t, "bob", &id, 4);
    delete(&mut t, "bob", &msg, None);
    delete(&mut t, "owner", &msg, None);
    assert_eq!(code(try_attach(&mut t, "bob", &id)), "Forbidden");
    assert_eq!(code(share(&mut t, "bob", &id, None)), "Forbidden");
    // A reply, and a message another one still carries.
    let other = upload(&mut t, "bob", b"%PNG");
    let parent = send(&mut t, "cy", "p", NOW);
    let r = reply_with(&mut t, "bob", &parent, &other);
    attach(&mut t, "bob", &other, 3);
    delete(&mut t, "bob", &r, Some(&parent));
    delete(&mut t, "owner", &r, Some(&parent));
    assert_eq!(code(share(&mut t, "bob", &other, None)), "Forbidden");
}

#[test]
fn a_barred_sender_gets_no_avatar_but_every_member_still_downloads() {
    let mut t = app();
    let id = barred_file(&mut t, b"%PDF");
    let avatar = t
        .as_("bob")
        .call("setProfile", json!({ "username": "bob", "avatar": id }));
    assert_eq!(code(avatar), "Forbidden");
    for who in ["cy", "bob", "owner"] {
        t.as_(who)
            .view("downloadFile", json!({ "blobId": id }))
            .unwrap_or_else(|e| panic!("{who} downloadFile: {e:?}"));
    }
}

#[test]
fn a_token_longer_than_a_real_one_is_refused_unread() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let real = token_of(share(&mut t, "bob", &id, None).unwrap());
    assert!(real.len() < MAX_TOKEN_LEN / 2, "{}", real.len());
    let long = |n: usize| format!("{}.{}", "ab".repeat(n / 2), "cd".repeat(32));
    for n in [MAX_TOKEN_LEN + 2, 8_000_000] {
        assert_eq!(
            error(get_shared(&mut t, &long(n))),
            ("Invalid".to_owned(), "This link is not valid".to_owned())
        );
    }
}

#[test]
fn a_token_minted_in_another_conversation_is_refused() {
    // The harness runs one conversation (`APP_ID`), so a second is a token that names another.
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let mut elsewhere = payload("share", &id, NOW + 60, 0);
    elsewhere["appId"] = json!("another-app");
    assert_eq!(
        error(get_shared(&mut t, &forged(&elsewhere))),
        ("Invalid".to_owned(), "This link is not valid".to_owned())
    );
    get_shared(&mut t, &forged(&payload("share", &id, NOW + 60, 0))).unwrap();
}

#[test]
fn a_sender_deleting_their_own_reply_kills_its_links() {
    let mut t = app();
    let file = upload(&mut t, "bob", b"%PDF");
    let parent = send(&mut t, "cy", "p", NOW);
    let r = reply_with(&mut t, "bob", &parent, &file);
    let token = token_of(share(&mut t, "bob", &file, None).unwrap());
    delete(&mut t, "bob", &r, Some(&parent));
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
    assert_eq!(code(share(&mut t, "bob", &file, None)), "NotFound");
}

#[test]
fn deleting_a_message_of_twenty_files_stays_within_one_write_budget() {
    let mut t = app();
    let ids: Vec<String> = (0..20)
        .map(|i| upload(&mut t, "bob", format!("blob{i}").as_bytes()))
        .collect();
    let item = |b: &String| json!({ "name": "n".repeat(NAME_CAP), "mimeType": "x", "size": 5, "blobIdStr": b });
    let mut args = send_args(&"x".repeat(MAX_MESSAGE_LEN), None, NOW);
    args["files"] = Value::Array(ids[..10].iter().map(item).collect());
    args["images"] = Value::Array(ids[10..].iter().map(item).collect());
    let id = call(&mut t, "bob", "sendMessage", args.clone())["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let second = call(&mut t, "bob", "sendMessage", args)["id"]
        .as_str()
        .unwrap()
        .to_owned();
    for (who, msg) in [("bob", &id), ("owner", &second)] {
        delete(&mut t, who, msg, None);
        let usage = t.last_usage();
        println!("{who} delete usage: {usage:?}");
        assert!(usage.writes <= MAX_DELETE_WRITES, "{usage:?}");
        assert!(usage.fuel <= MAX_DELETE_FUEL, "{usage:?}");
    }
}

#[test]
fn the_first_uploader_of_a_file_from_before_the_uploader_set_still_counts() {
    let mut t = legacy_app();
    let id = upload(&mut t, "bob", b"old");
    t.upgrade(common::component()).unwrap();
    attach(&mut t, "bob", &id, 3);
    share(&mut t, "bob", &id, None).unwrap();
    attach(&mut t, "cy", &id, 3);
    assert_eq!(code(share(&mut t, "cy", &id, None)), "Forbidden");
}

#[test]
fn an_uploader_who_sent_nothing_cannot_link_another_senders_file() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    assert_eq!(upload(&mut t, "dee", b"%PDF"), id);
    assert_eq!(code(share(&mut t, "dee", &id, None)), "NotFound");
    share(&mut t, "bob", &id, None).unwrap();
}

#[test]
fn deleting_ones_own_message_kills_only_ones_own_links() {
    let mut t = app();
    let id = upload(&mut t, "bob", b"%PDF");
    assert_eq!(upload(&mut t, "cy", b"%PDF"), id);
    let (a, _b) = (attach(&mut t, "bob", &id, 4), attach(&mut t, "cy", &id, 4));
    let (bobs, cys) = (
        token_of(share(&mut t, "bob", &id, None).unwrap()),
        token_of(share(&mut t, "cy", &id, None).unwrap()),
    );
    delete(&mut t, "bob", &a, None);
    assert_eq!(code(get_shared(&mut t, &bobs)), "Forbidden");
    get_shared(&mut t, &cys).unwrap();
}

#[test]
fn a_ban_then_unban_does_not_revive_the_old_links() {
    let mut t = app();
    let id = shared_file(&mut t, "bob", b"%PDF");
    let old = token_of(share(&mut t, "bob", &id, None).unwrap());
    set_role(&mut t, "owner", "bob", "Banned").unwrap();
    set_role(&mut t, "owner", "bob", "User").unwrap();
    assert_eq!(code(get_shared(&mut t, &old)), "Forbidden");
    let fresh = token_of(share(&mut t, "bob", &id, None).unwrap());
    get_shared(&mut t, &fresh).unwrap();
}

// ── release of files no message names ────────────────────────────────────────

const GRACE: u64 = 24 * 60 * 60 * 1000; // `RELEASE_GRACE_MS` in the logic, in ms

/// Runs a sweep by re-uploading a file that is always in use, so it adds no candidate.
fn sweep(t: &mut TestApp) {
    upload(t, "bob", b"sweep trigger");
}

/// Sends the file `sweep` uploads, so it is in use from then on.
fn keep_sweep_trigger(t: &mut TestApp) {
    shared_file(t, "bob", b"sweep trigger");
}

fn age_and_sweep(t: &mut TestApp) {
    t.advance(GRACE);
    sweep(t);
}

fn downloads(t: &mut TestApp, id: &str) -> bool {
    t.as_("cy")
        .view("downloadFile", json!({ "blobId": id }))
        .is_ok()
}

#[test]
fn deleting_the_only_message_naming_a_file_releases_it_after_the_grace() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"report");
    let m = attach(&mut t, "bob", &id, 6);
    delete(&mut t, "bob", &m, None);
    assert_eq!(t.blob_refs(&id), 1);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 0);
    assert!(!downloads(&mut t, &id));
}

#[test]
fn the_grace_boundary_is_exact() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"report");
    let m = attach(&mut t, "bob", &id, 6);
    delete(&mut t, "bob", &m, None);
    t.advance(GRACE - 1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1);
    t.advance(1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 0);
}

#[test]
fn a_file_two_messages_name_survives_until_the_last_goes() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"shared bytes");
    assert_eq!(upload(&mut t, "cy", b"shared bytes"), id);
    let parent = send(&mut t, "dee", "p", NOW);
    let (a, b) = (
        attach(&mut t, "bob", &id, 12),
        attach(&mut t, "cy", &id, 12),
    );
    let r = reply_with(&mut t, "bob", &parent, &id);
    delete(&mut t, "bob", &a, None);
    delete(&mut t, "cy", &b, None);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1, "a reply still names it");
    delete(&mut t, "bob", &r, Some(&parent));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 0);
}

#[test]
fn a_file_a_non_uploader_sent_is_not_released_under_them() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"bytes");
    let (by_bob, by_dee) = (attach(&mut t, "bob", &id, 5), attach(&mut t, "dee", &id, 5));
    delete(&mut t, "bob", &by_bob, None);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1);
    assert!(downloads(&mut t, &id));
    delete(&mut t, "dee", &by_dee, None);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 0);
}

#[test]
fn editing_a_message_keeps_its_file() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"report");
    let m = attach(&mut t, "bob", &id, 6);
    call(
        &mut t,
        "bob",
        "editMessage",
        json!({ "messageId": m, "newMessage": "v2", "timestamp": NOW.to_string(), "parentId": null }),
    );
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1);
    delete(&mut t, "bob", &m, None);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 0);
}

#[test]
fn a_staff_removal_releases_the_file_and_keeps_the_bar() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let top = upload(&mut t, "bob", b"top");
    let nested = upload(&mut t, "bob", b"nested");
    let m = attach(&mut t, "bob", &top, 3);
    let parent = send(&mut t, "cy", "p", NOW);
    let r = reply_with(&mut t, "bob", &parent, &nested);
    delete(&mut t, "owner", &m, None);
    delete(&mut t, "owner", &r, Some(&parent));
    age_and_sweep(&mut t);
    assert_eq!((t.blob_refs(&top), t.blob_refs(&nested)), (0, 0));
    // The bar outlives the upload: the same bytes cannot come back through the same sender.
    assert_eq!(upload(&mut t, "bob", b"top"), top);
    let mut args = send_args("again", None, NOW);
    args["files"] = json!([{ "name": "a", "mimeType": "x", "size": 3, "blobIdStr": top }]);
    assert_eq!(code(t.as_("bob").call("sendMessage", args)), "Forbidden");
}

#[test]
fn attaching_a_candidate_again_within_the_grace_keeps_it() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"report");
    let m = attach(&mut t, "bob", &id, 6);
    delete(&mut t, "bob", &m, None);
    t.advance(GRACE / 2);
    assert_eq!(upload(&mut t, "cy", b"report"), id);
    attach(&mut t, "cy", &id, 6);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1);
    assert!(downloads(&mut t, &id));
}

#[test]
fn an_upload_racing_the_last_removal_never_leaves_a_dangling_id() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"report");
    let m = attach(&mut t, "bob", &id, 6);
    delete(&mut t, "bob", &m, None);
    // Cy uploads the same bytes just before the grace ends, then sends them a little later.
    t.advance(GRACE - 1);
    assert_eq!(upload(&mut t, "cy", b"report"), id);
    t.advance(1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1);
    attach(&mut t, "cy", &id, 6);
    age_and_sweep(&mut t);
    assert!(downloads(&mut t, &id));
}

#[test]
fn an_upload_not_yet_sent_is_released_only_after_the_grace() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"unsent");
    t.advance(GRACE - 1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1);
    t.advance(1);
    sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 0);
}

#[test]
fn a_discarded_upload_sent_by_someone_else_within_the_grace_is_kept() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"report");
    call(&mut t, "bob", "discardUpload", json!({ "blobId": id }));
    assert_eq!(upload(&mut t, "cy", b"report"), id);
    attach(&mut t, "cy", &id, 6);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1);
}

#[test]
fn an_avatar_is_kept_while_a_profile_names_it_and_released_once_replaced() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let old = upload(&mut t, "bob", b"old png");
    let set = |t: &mut TestApp, avatar: &str| {
        call(
            t,
            "bob",
            "setProfile",
            json!({ "username": "Bob", "avatar": avatar }),
        );
    };
    set(&mut t, &old);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&old), 1);
    let new = upload(&mut t, "bob", b"new png");
    set(&mut t, &new);
    age_and_sweep(&mut t);
    assert_eq!((t.blob_refs(&old), t.blob_refs(&new)), (0, 1));
}

#[test]
fn a_profile_update_without_an_avatar_keeps_the_avatar() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"avatar png");
    let profile = |avatar: Value| json!({ "username": "Bob", "avatar": avatar });
    call(&mut t, "bob", "setProfile", profile(json!(id)));
    call(&mut t, "bob", "setProfile", profile(Value::Null));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1);
}

#[test]
fn a_replaced_avatar_a_message_still_names_is_kept() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let old = upload(&mut t, "bob", b"old avatar");
    let profile = |avatar: &str| json!({ "username": "Bob", "avatar": avatar });
    call(&mut t, "bob", "setProfile", profile(&old));
    let sent = attach(&mut t, "bob", &old, 12);
    let new = upload(&mut t, "bob", b"new avatar");
    call(&mut t, "bob", "setProfile", profile(&new));
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&old), 1, "the message still names it");
    delete(&mut t, "bob", &sent, None);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&old), 0);
}

#[test]
fn a_file_from_before_counting_is_never_released() {
    let mut t = legacy_app();
    let id = upload(&mut t, "bob", b"old");
    let m = attach(&mut t, "bob", &id, 3);
    t.upgrade(common::component()).unwrap();
    t.tick("advanceClock").unwrap();
    delete(&mut t, "bob", &m, None);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 1);
}

#[test]
fn a_link_to_a_released_file_is_refused_and_stays_dead_when_the_bytes_return() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let id = upload(&mut t, "bob", b"report");
    let m = attach(&mut t, "bob", &id, 6);
    let token = token_of(share(&mut t, "bob", &id, Some(3 * DAY)).unwrap());
    delete(&mut t, "bob", &m, None);
    age_and_sweep(&mut t);
    assert_eq!(t.blob_refs(&id), 0);
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
    assert_eq!(code(share(&mut t, "bob", &id, None)), "NotFound");
    assert_eq!(upload(&mut t, "bob", b"report"), id);
    attach(&mut t, "bob", &id, 6);
    assert_eq!(code(get_shared(&mut t, &token)), "Forbidden");
}

#[test]
fn a_sweep_examines_a_bounded_batch_per_call() {
    let mut t = app();
    keep_sweep_trigger(&mut t);
    let sent: Vec<(String, String)> = (0..250u32)
        .map(|n| {
            let bytes = [&[7u8; 40][..], &n.to_be_bytes()].concat();
            let id = upload(&mut t, "bob", &bytes);
            let m = attach(&mut t, "bob", &id, bytes.len());
            (id, m)
        })
        .collect();
    let ids: Vec<String> = sent.iter().map(|(id, _)| id.clone()).collect();
    for (_, m) in &sent {
        delete(&mut t, "bob", m, None);
    }
    t.advance(GRACE);
    let held = |t: &TestApp| ids.iter().filter(|i| t.blob_refs(i) > 0).count();
    assert_eq!(held(&t), 250);
    sweep(&mut t);
    assert_eq!(held(&t), 150);
    sweep(&mut t);
    sweep(&mut t);
    assert_eq!(held(&t), 0);
}

// ── the person's Hyperfeed feed ──────────────────────────────────────────────

/// What was sent to each feed, as `(feed, method, input or args)`.
fn sent(t: &mut TestApp) -> Vec<(String, String, Value)> {
    t.take_xcalls()
        .into_iter()
        .map(|x| {
            let args = x.args.get("input").cloned().unwrap_or(x.args);
            (x.app, x.method, args)
        })
        .collect()
}

fn connect(t: &mut TestApp, who: &str, team: Option<&str>) {
    let args = json!({ "feed": format!("feed-{who}"), "code": "c", "team": team });
    call(t, who, "connectFeed", args);
}

fn mention(text: &str, who: &[&str], names: &[&str]) -> Value {
    let mut args = send_args(text, None, NOW);
    args["mentions"] = json!(who);
    args["mentionsUsernames"] = json!(names);
    args
}

#[test]
fn a_mention_reaches_the_feed_of_the_person_mentioned_and_no_other() {
    let mut t = app();
    connect(&mut t, "bob", None);
    connect(&mut t, "cy", None);
    let hello = sent(&mut t);
    assert_eq!(hello[0].0, "feed-bob");
    assert_eq!(hello[0].1, "connectApp");
    call(
        &mut t,
        "dee",
        "sendMessage",
        send_args("nothing for anyone", None, NOW),
    );
    assert!(sent(&mut t).is_empty());
    let id = call(
        &mut t,
        "dee",
        "sendMessage",
        mention("<p><b>@bob</b> look</p>", &["bob"], &["bob"]),
    );
    let got = sent(&mut t);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(
        (got[0].0.as_str(), got[0].1.as_str()),
        ("feed-bob", "postFromApp")
    );
    assert_eq!(got[0].2["title"], "Mentioned you");
    assert_eq!(got[0].2["body"], "@bob look");
    assert_eq!(got[0].2["key"], id["id"]);
    // Everyone but the sender; a sender is never told of their own words.
    call(
        &mut t,
        "bob",
        "sendMessage",
        mention("@everyone hi", &[], &["everyone"]),
    );
    let got = sent(&mut t);
    assert_eq!(
        got.iter().map(|g| g.0.as_str()).collect::<Vec<_>>(),
        ["feed-cy"]
    );
}

/// Answering a mention in a thread from the feed lands in that thread.
#[test]
fn a_mention_in_a_thread_is_answered_in_the_thread() {
    let mut t = app();
    connect(&mut t, "bob", None);
    let id = send(&mut t, "owner", "hey", NOW);
    let _ = sent(&mut t);
    let mut args = mention("@bob and this", &["bob"], &["bob"]);
    args["parentMessage"] = json!(id);
    call(&mut t, "owner", "sendMessage", args);
    let got = sent(&mut t);
    let answer: Value = serde_json::from_str(got[0].2["reply_call"].as_str().unwrap()).unwrap();
    assert_eq!(answer["method"], "send_message");
    assert_eq!(answer["args"]["parent_message"], json!(id));

    // Filled in as the feed fills it, it is a message this channel takes.
    assert_eq!(answer["args"]["timestamp"], "=str(now_s())");
    let reply = json!({
        "message": "on it", "mentions": answer["args"]["mentions"],
        "mentionsUsernames": answer["args"]["mentions_usernames"],
        "parentMessage": answer["args"]["parent_message"], "timestamp": (NOW + 1).to_string(),
        "files": answer["args"]["files"], "images": answer["args"]["images"],
    });
    call(&mut t, "bob", "sendMessage", reply);
}

#[test]
fn nobody_who_lost_the_channel_keeps_getting_its_messages() {
    let org = Org::new()
        .members(["bob", "cy", "dee"])
        .teams([("private", ["bob"])]);
    let mut t = common::app(org);
    let args = json!({ "feed": "f", "code": "c", "team": "private" });
    let refused = t.as_("cy").call("connectFeed", args);
    assert_eq!(code(refused), "Forbidden");
    connect(&mut t, "bob", Some("private"));
    connect(&mut t, "cy", None);
    connect(&mut t, "dee", None);
    let _ = sent(&mut t);
    let all = mention("@everyone", &[], &["everyone"]);
    call(&mut t, "owner", "sendMessage", all.clone());
    assert_eq!(sent(&mut t).len(), 3);
    t.remove_member("cy");
    let ban = json!({ "target": "dee", "role": "Banned" });
    call(&mut t, "owner", "setMemberRole", ban);
    call(&mut t, "owner", "sendMessage", all);
    let left: Vec<_> = sent(&mut t).into_iter().map(|s| s.0).collect();
    assert_eq!(left, ["feed-bob"]);
}

#[test]
fn a_feed_nobody_uses_the_channel_for_lapses_and_a_closed_one_stops() {
    let mut t = app();
    connect(&mut t, "bob", None);
    connect(&mut t, "cy", None);
    let _ = sent(&mut t);
    t.deliver("feed-cy", "feedClosed", json!({})).unwrap();
    assert_eq!(view(&mut t, "cy", "myFeed", json!({})), Value::Null);
    assert_eq!(view(&mut t, "bob", "myFeed", json!({}))["feed"], "feed-bob");
    // Reading the channel renews it; a month without does not.
    t.advance(20 * DAY * 1000);
    call(
        &mut t,
        "bob",
        "markAsRead",
        json!({ "timestamp": NOW.to_string() }),
    );
    t.advance(20 * DAY * 1000);
    assert_eq!(view(&mut t, "bob", "myFeed", json!({}))["feed"], "feed-bob");
    t.advance(11 * DAY * 1000);
    let late = NOW + 51 * DAY;
    let mut args = mention("@bob", &["bob"], &["bob"]);
    args["timestamp"] = json!(late.to_string());
    call(&mut t, "dee", "sendMessage", args);
    assert!(sent(&mut t).is_empty());
    assert_eq!(view(&mut t, "bob", "myFeed", json!({})), Value::Null);
}
