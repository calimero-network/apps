//! The folder on core's real wasmtime engine (`TestApp`): v1's `TestHost` tests
//! method for method, v1's storage-level write rules (`Authored`) as the same
//! calls made by another account, v1's tests/converge.rs as what each case
//! becomes under one log, and the access and wire checks v1 could not express.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};

/// The owner and one member, `bob`, who hears every event.
fn app() -> TestApp {
    common::app(Org::new().members(["bob"]))
}

fn call_as(t: &mut TestApp, who: &str, method: &str, args: Value) -> Value {
    t.as_(who)
        .call(method, args)
        .unwrap_or_else(|e| panic!("{method} as {who}: {e:?}"))
}

fn call(t: &mut TestApp, method: &str, args: Value) -> Value {
    call_as(t, "owner", method, args)
}

fn view(t: &mut TestApp, method: &str, args: Value) -> Value {
    t.as_("owner")
        .view(method, args)
        .unwrap_or_else(|e| panic!("{method}: {e:?}"))
}

fn id(v: Value) -> String {
    v.as_str().expect("an id").to_owned()
}

fn ids(v: &Value) -> Vec<String> {
    v.as_array()
        .expect("a list")
        .iter()
        .map(|x| x["id"].as_str().expect("an id").to_owned())
        .collect()
}

fn names(t: &TestApp) -> Vec<String> {
    t.events_for("bob").into_iter().map(|(n, _)| n).collect()
}

fn app_error(code: &str) -> impl Fn(&Result<Value, Failure>) -> bool + '_ {
    move |r| matches!(r, Err(Failure::App { code: c, .. }) if c == code)
}

fn invalid(message: &str) -> Result<Value, Failure> {
    Err(Failure::App {
        code: "Invalid".to_owned(),
        fields: json!({ "message": message }),
    })
}

fn not_found(id: &str) -> Result<Value, Failure> {
    Err(Failure::App {
        code: "NotFound".to_owned(),
        fields: json!({ "id": id }),
    })
}

fn forbidden(message: &str) -> Result<Value, Failure> {
    Err(Failure::App {
        code: "Forbidden".to_owned(),
        fields: json!({ "message": message }),
    })
}

fn new_board(t: &mut TestApp, name: &str) -> String {
    id(call(
        t,
        "createBoard",
        json!({ "name": name, "rank": null }),
    ))
}

fn new_list(t: &mut TestApp, board: &str, name: &str) -> String {
    id(call(
        t,
        "createList",
        json!({ "boardId": board, "name": name, "rank": null }),
    ))
}

/// v1's `board_with_list`: a board `B` with a list `Todo`.
fn board_with_list(t: &mut TestApp) -> (String, String) {
    let b = new_board(t, "B");
    let l = new_list(t, &b, "Todo");
    (b, l)
}

fn card_args(board: &str, list: &str, title: &str) -> Value {
    json!({
        "boardId": board, "listId": list, "title": title,
        "description": null, "assignee": null, "dueAt": null,
        "labels": ["bug"], "rank": null,
    })
}

/// v1's `new_card`: labelled `bug`, filed by `who`.
fn new_card_as(t: &mut TestApp, who: &str, board: &str, list: &str, title: &str) -> String {
    id(call_as(t, who, "createCard", card_args(board, list, title)))
}

fn new_card(t: &mut TestApp, board: &str, list: &str, title: &str) -> String {
    new_card_as(t, "owner", board, list, title)
}

fn boards(t: &mut TestApp, include_archived: bool) -> Value {
    view(
        t,
        "listBoards",
        json!({ "includeArchived": include_archived }),
    )
}

fn board(t: &mut TestApp, board: &str) -> Value {
    view(t, "getBoard", json!({ "boardId": board }))
}

fn card(t: &mut TestApp, card: &str) -> Value {
    view(t, "getCard", json!({ "cardId": card }))
}

fn cards(
    t: &mut TestApp,
    board: Value,
    list: Value,
    assignee: Value,
    label: Value,
    include_archived: bool,
) -> Vec<String> {
    ids(&view(
        t,
        "listCards",
        json!({
            "boardId": board, "listId": list, "assignee": assignee,
            "label": label, "includeArchived": include_archived,
        }),
    ))
}

// ── v1's TestHost tests ──────────────────────────────────────────────────────

#[test]
fn create_board_lists_in_rank_order_with_creator() {
    let mut t = app();
    let a = new_board(&mut t, "A");
    let b = new_board(&mut t, "B");
    assert!(a.starts_with(&format!("board-{}-", common::T0)), "{a}");
    assert_eq!(a.len(), "board-".len() + 13 + 1 + 8);

    let all = boards(&mut t, false);
    assert_eq!(ids(&all), [a.clone(), b.clone()]);
    // The whole record, as the wire carries it: camelCase, createdAt a string.
    assert_eq!(
        all[0],
        json!({
            "id": a,
            "name": "A",
            "archived": false,
            "rank": "i",
            "createdBy": "owner",
            "createdAt": common::T0.to_string(),
        })
    );
    assert!(all[0]["rank"].as_str() < all[1]["rank"].as_str());
    assert_eq!(
        t.events_for("bob")[0],
        (
            "BoardCreated".to_owned(),
            json!({ "id": a, "createdBy": "owner" })
        )
    );
}

#[test]
fn create_board_rejects_bad_name_and_rank() {
    let mut t = app();
    for (args, message) in [
        (json!({ "name": "  " }), "name must not be empty"),
        (
            json!({ "name": "x".repeat(65) }),
            "name must be at most 64 characters",
        ),
        (
            json!({ "name": "ok", "rank": "A" }),
            "rank must use only 0-9a-z",
        ),
        (
            json!({ "name": "ok", "rank": "a0" }),
            "rank must not end in 0",
        ),
        (
            json!({ "name": "ok", "rank": "" }),
            "rank must not be empty",
        ),
    ] {
        assert_eq!(
            t.as_("owner").call("createBoard", args.clone()),
            invalid(message),
            "{args}"
        );
    }
    // 64 characters is the limit, not past it.
    new_board(&mut t, &"é".repeat(64));
    assert_eq!(names(&t), ["BoardCreated"], "refused creates emit nothing");
}

#[test]
fn rename_archive_and_move_board() {
    let mut t = app();
    let a = new_board(&mut t, "A");
    let b = new_board(&mut t, "B");
    call(&mut t, "renameBoard", json!({ "boardId": a, "name": "A2" }));
    call(&mut t, "moveBoard", json!({ "boardId": a, "rank": "z" }));
    let all = boards(&mut t, false);
    assert_eq!(all[0]["id"], json!(b));
    assert_eq!(all[1]["name"], json!("A2"));
    call(
        &mut t,
        "setBoardArchived",
        json!({ "boardId": a, "archived": true }),
    );
    assert_eq!(ids(&boards(&mut t, false)), std::slice::from_ref(&b));
    assert_eq!(ids(&boards(&mut t, true)).len(), 2);
    assert_eq!(
        t.as_("owner").call(
            "renameBoard",
            json!({ "boardId": "board-nope", "name": "x" })
        ),
        not_found("board-nope")
    );
    assert_eq!(
        names(&t),
        [
            "BoardCreated",
            "BoardCreated",
            "BoardChanged",
            "BoardChanged",
            "BoardChanged"
        ]
    );
}

/// v1: a board outlived a peer removing its shared row. Here a board is one
/// record: every edit keeps its creator and creation time, and only its own
/// field changes.
#[test]
fn a_board_keeps_its_creator_through_every_edit() {
    let mut t = app();
    let a = new_board(&mut t, "A");
    t.advance(5);
    call_as(
        &mut t,
        "bob",
        "renameBoard",
        json!({ "boardId": a, "name": "Back" }),
    );
    call_as(
        &mut t,
        "bob",
        "moveBoard",
        json!({ "boardId": a, "rank": "r" }),
    );
    let got = board(&mut t, &a)["board"].clone();
    assert_eq!(
        got,
        json!({
            "id": a, "name": "Back", "archived": false, "rank": "r",
            "createdBy": "owner", "createdAt": common::T0.to_string(),
        })
    );
}

#[test]
fn lists_are_created_in_rank_order_per_board() {
    let mut t = app();
    let (b, todo) = board_with_list(&mut t);
    let doing = new_list(&mut t, &b, "Doing");
    let other = new_board(&mut t, "Other");
    new_list(&mut t, &other, "Elsewhere");
    let lists = board(&mut t, &b)["lists"].clone();
    assert_eq!(ids(&lists), [todo.clone(), doing]);
    assert!(lists[0]["rank"].as_str() < lists[1]["rank"].as_str());
    assert_eq!(
        lists[0],
        json!({ "id": todo, "boardId": b, "name": "Todo", "rank": "i" })
    );
    assert_eq!(
        t.as_("owner").call(
            "createList",
            json!({ "boardId": "board-nope", "name": "x" })
        ),
        not_found("board-nope")
    );
    assert_eq!(
        t.as_("owner")
            .call("createList", json!({ "boardId": b, "name": "" })),
        invalid("name must not be empty")
    );
}

#[test]
fn rename_move_and_delete_list() {
    let mut t = app();
    let (b, todo) = board_with_list(&mut t);
    let doing = new_list(&mut t, &b, "Doing");
    call(
        &mut t,
        "renameList",
        json!({ "listId": todo, "name": "Backlog" }),
    );
    call(&mut t, "moveList", json!({ "listId": todo, "rank": "z" }));
    let lists = board(&mut t, &b)["lists"].clone();
    assert_eq!(lists[0]["id"], json!(doing));
    assert_eq!(lists[1]["name"], json!("Backlog"));
    call(&mut t, "deleteList", json!({ "listId": doing }));
    assert_eq!(
        ids(&board(&mut t, &b)["lists"]),
        std::slice::from_ref(&todo)
    );
    assert_eq!(
        t.as_("owner")
            .call("deleteList", json!({ "listId": doing })),
        not_found(&doing)
    );
    assert_eq!(
        t.as_("owner")
            .call("moveList", json!({ "listId": todo, "rank": "" })),
        invalid("rank must not be empty")
    );
    assert_eq!(
        t.events_for("bob")[3..],
        [
            (
                "ListChanged".to_owned(),
                json!({ "id": todo, "boardId": b })
            ),
            (
                "ListChanged".to_owned(),
                json!({ "id": todo, "boardId": b })
            ),
            (
                "ListDeleted".to_owned(),
                json!({ "id": doing, "boardId": b })
            ),
        ]
    );
}

#[test]
fn create_card_fills_defaults_and_appends() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let (_, other_list) = board_with_list(&mut t);
    assert_eq!(
        t.as_("owner")
            .call("createCard", card_args(&b, &other_list, "x")),
        invalid("list is not on this board")
    );
    // A missing board is reported before the list check.
    assert_eq!(
        t.as_("owner")
            .call("createCard", card_args("board-nope", &l, "x")),
        not_found("board-nope")
    );
    let c1 = new_card(&mut t, &b, &l, "One");
    let c2 = new_card(&mut t, &b, &l, "Two");
    let all = board(&mut t, &b)["cards"].clone();
    assert_eq!(ids(&all), [c1.clone(), c2]);
    assert_eq!(
        all[0],
        json!({
            "id": c1, "boardId": b, "listId": l, "title": "One", "description": "",
            "assignee": null, "dueAt": null, "archived": false, "rank": "i",
            "labels": ["bug"], "checklistDone": "0", "checklistTotal": "0",
            "createdBy": "owner", "createdAt": common::T0.to_string(),
        })
    );
    assert_eq!(
        t.as_("owner")
            .call("createCard", card_args(&b, "list-nope", "x")),
        not_found("list-nope")
    );
    assert_eq!(
        t.as_("owner").call("createCard", card_args(&b, &l, "")),
        invalid("title must not be empty")
    );
    let mut bad_label = card_args(&b, &l, "x");
    bad_label["labels"] = json!(["ok", " "]);
    assert_eq!(
        t.as_("owner").call("createCard", bad_label),
        invalid("label must not be empty")
    );
    // Every optional field, given.
    let full = id(call(
        &mut t,
        "createCard",
        json!({
            "boardId": b, "listId": l, "title": "Full", "description": "d",
            "assignee": "bob", "dueAt": "1767225600000", "labels": [], "rank": "a",
        }),
    ));
    let got = card(&mut t, &full)["card"].clone();
    assert_eq!(
        (
            &got["description"],
            &got["assignee"],
            &got["dueAt"],
            &got["rank"]
        ),
        (
            &json!("d"),
            &json!("bob"),
            &json!("1767225600000"),
            &json!("a")
        )
    );
    assert_eq!(
        t.events_for("bob")[4],
        (
            "CardCreated".to_owned(),
            json!({ "id": c1, "boardId": b, "createdBy": "owner" })
        )
    );
}

#[test]
fn move_card_changes_list_and_rank() {
    let mut t = app();
    let (b, todo) = board_with_list(&mut t);
    let doing = new_list(&mut t, &b, "Doing");
    let c = new_card(&mut t, &b, &todo, "One");
    call(
        &mut t,
        "moveCard",
        json!({ "cardId": c, "listId": doing, "rank": "r" }),
    );
    let v = card(&mut t, &c)["card"].clone();
    assert_eq!((&v["listId"], &v["rank"]), (&json!(doing), &json!("r")));
    assert_eq!(
        t.as_("owner").call(
            "moveCard",
            json!({ "cardId": c, "listId": doing, "rank": "A" })
        ),
        invalid("rank must use only 0-9a-z")
    );
    assert_eq!(
        t.as_("owner").call(
            "moveCard",
            json!({ "cardId": "card-nope", "listId": doing, "rank": "r" })
        ),
        not_found("card-nope")
    );
    assert_eq!(
        t.events_for("bob").last().cloned(),
        Some((
            "CardMoved".to_owned(),
            json!({ "id": c, "boardId": b, "listId": doing })
        ))
    );
}

#[test]
fn move_card_rejects_list_on_another_board() {
    let mut t = app();
    let (b, todo) = board_with_list(&mut t);
    let (_, other_list) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &todo, "One");
    assert_eq!(
        t.as_("owner").call(
            "moveCard",
            json!({ "cardId": c, "listId": other_list, "rank": "r" })
        ),
        invalid("list is not on the card's board")
    );
    assert_eq!(card(&mut t, &c)["card"]["listId"], json!(todo));
}

#[test]
fn card_setters_and_labels() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &l, "One");
    for (method, args) in [
        ("setCardTitle", json!({ "cardId": c, "title": "Uno" })),
        (
            "setCardDescription",
            json!({ "cardId": c, "description": "details" }),
        ),
        (
            "setCardAssignee",
            json!({ "cardId": c, "assignee": "alice" }),
        ),
        (
            "setCardDue",
            json!({ "cardId": c, "dueAt": "1700000000000" }),
        ),
        ("addLabel", json!({ "cardId": c, "label": "ui" })),
        ("addLabel", json!({ "cardId": c, "label": "ui" })),
        ("removeLabel", json!({ "cardId": c, "label": "bug" })),
        ("removeLabel", json!({ "cardId": c, "label": "missing" })),
    ] {
        call(&mut t, method, args);
    }
    let v = card(&mut t, &c)["card"].clone();
    assert_eq!(
        (&v["title"], &v["description"], &v["assignee"], &v["dueAt"]),
        (
            &json!("Uno"),
            &json!("details"),
            &json!("alice"),
            &json!("1700000000000")
        )
    );
    assert_eq!(v["labels"], json!(["ui"]));
    call(
        &mut t,
        "setCardAssignee",
        json!({ "cardId": c, "assignee": null }),
    );
    call(&mut t, "setCardDue", json!({ "cardId": c, "dueAt": null }));
    let v = card(&mut t, &c)["card"].clone();
    assert_eq!((&v["assignee"], &v["dueAt"]), (&json!(null), &json!(null)));
    assert_eq!(
        t.as_("owner")
            .call("setCardTitle", json!({ "cardId": c, "title": "" })),
        invalid("title must not be empty")
    );
    assert_eq!(
        t.as_("owner")
            .call("addLabel", json!({ "cardId": c, "label": "x".repeat(33) })),
        invalid("label must be at most 32 characters")
    );
    assert_eq!(
        t.as_("owner").call(
            "setCardTitle",
            json!({ "cardId": "card-nope", "title": "x" })
        ),
        not_found("card-nope")
    );
    // Every successful setter is one CardChanged naming the card and board.
    let changed: Vec<_> = t
        .events_for("bob")
        .into_iter()
        .filter(|(n, _)| n == "CardChanged")
        .collect();
    assert_eq!(changed.len(), 10);
    assert_eq!(changed[0].1, json!({ "id": c, "boardId": b }));
}

#[test]
fn archived_cards_hide_from_board_and_unblock_list_delete() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &l, "One");
    assert_eq!(
        t.as_("owner").call("deleteList", json!({ "listId": l })),
        invalid("list still holds cards; move or archive them first")
    );
    call(
        &mut t,
        "setCardArchived",
        json!({ "cardId": c, "archived": true }),
    );
    assert!(cards(
        &mut t,
        json!(b),
        json!(null),
        json!(null),
        json!(null),
        false
    )
    .is_empty());
    assert_eq!(
        cards(
            &mut t,
            json!(b),
            json!(null),
            json!(null),
            json!(null),
            true
        ),
        std::slice::from_ref(&c)
    );
    call(&mut t, "deleteList", json!({ "listId": l }));
    // The archived card stays on the board, in a list that is gone.
    let d = board(&mut t, &b);
    assert_eq!(ids(&d["cards"]), [c]);
    assert_eq!(d["lists"], json!([]));
}

/// v1: a card outlived a peer removing its shared row, and a shared row with no
/// header was not a card. Here a card is one record: an id the contract never
/// minted is `NotFound` for every card method, and an edit by any member keeps
/// the card's board, creator and creation time.
#[test]
fn a_card_is_one_record() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    for (method, args) in [
        ("getCard", json!({ "cardId": "card-forged" })),
        (
            "setCardTitle",
            json!({ "cardId": "card-forged", "title": "x" }),
        ),
        (
            "moveCard",
            json!({ "cardId": "card-forged", "listId": l, "rank": "i" }),
        ),
        ("addLabel", json!({ "cardId": "card-forged", "label": "x" })),
        (
            "addChecklistItem",
            json!({ "cardId": "card-forged", "text": "x" }),
        ),
        (
            "addComment",
            json!({ "cardId": "card-forged", "body": "x" }),
        ),
        ("deleteCard", json!({ "cardId": "card-forged" })),
    ] {
        assert_eq!(
            t.as_("owner").call(method, args),
            not_found("card-forged"),
            "{method}"
        );
    }
    let c = new_card(&mut t, &b, &l, "One");
    t.advance(5);
    call_as(
        &mut t,
        "bob",
        "setCardTitle",
        json!({ "cardId": c, "title": "Back" }),
    );
    let v = card(&mut t, &c)["card"].clone();
    assert_eq!(
        (&v["title"], &v["boardId"], &v["createdBy"], &v["createdAt"]),
        (
            &json!("Back"),
            &json!(b),
            &json!("owner"),
            &json!(common::T0.to_string())
        )
    );
}

/// v1 keyed a label `"{card}\u{1}{label}"` and refused the separator in labels;
/// a row at a forged key was not a label. Here the key is the pair, so the
/// separator is an ordinary character and a label belongs to its card only.
#[test]
fn a_label_belongs_to_its_card_only() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c1 = new_card(&mut t, &b, &l, "One");
    let c2 = new_card(&mut t, &b, &l, "Two");
    call(
        &mut t,
        "addLabel",
        json!({ "cardId": c1, "label": "a\u{1}b" }),
    );
    assert_eq!(
        card(&mut t, &c1)["card"]["labels"],
        json!(["a\u{1}b", "bug"])
    );
    assert_eq!(card(&mut t, &c2)["card"]["labels"], json!(["bug"]));
    assert_eq!(
        cards(
            &mut t,
            json!(null),
            json!(null),
            json!(null),
            json!("a\u{1}b"),
            true
        ),
        [c1]
    );
    assert!(cards(
        &mut t,
        json!(null),
        json!(null),
        json!(null),
        json!("x"),
        true
    )
    .is_empty());
}

#[test]
fn checklist_roundtrip_counts_and_order() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &l, "One");
    let i1 = id(call(
        &mut t,
        "addChecklistItem",
        json!({ "cardId": c, "text": "first", "rank": null }),
    ));
    let i2 = id(call(
        &mut t,
        "addChecklistItem",
        json!({ "cardId": c, "text": "second" }),
    ));
    assert!(i1.starts_with("item-"), "{i1}");
    call(
        &mut t,
        "setChecklistItemDone",
        json!({ "itemId": i1, "done": true }),
    );
    call(
        &mut t,
        "setChecklistItemText",
        json!({ "itemId": i2, "text": "2nd" }),
    );
    call(
        &mut t,
        "moveChecklistItem",
        json!({ "itemId": i2, "rank": "a" }),
    );
    let d = card(&mut t, &c);
    assert_eq!(
        (&d["card"]["checklistDone"], &d["card"]["checklistTotal"]),
        (&json!("1"), &json!("2"))
    );
    assert_eq!(
        d["checklist"],
        json!([
            { "id": i2, "cardId": c, "text": "2nd", "done": false, "rank": "a" },
            { "id": i1, "cardId": c, "text": "first", "done": true, "rank": "i" },
        ])
    );
    // The counts follow ticks and removals, and the board's cards carry them.
    call(
        &mut t,
        "setChecklistItemDone",
        json!({ "itemId": i1, "done": false }),
    );
    assert_eq!(board(&mut t, &b)["cards"][0]["checklistDone"], json!("0"));
    call(&mut t, "removeChecklistItem", json!({ "itemId": i1 }));
    let d = card(&mut t, &c);
    assert_eq!(ids(&d["checklist"]), [i2]);
    assert_eq!(d["card"]["checklistTotal"], json!("1"));
    assert_eq!(
        t.as_("owner")
            .call("removeChecklistItem", json!({ "itemId": i1 })),
        not_found(&i1)
    );
    assert_eq!(
        t.as_("owner")
            .call("addChecklistItem", json!({ "cardId": c, "text": " " })),
        invalid("text must not be empty")
    );
    assert_eq!(
        t.events_for("bob").last().cloned(),
        Some(("ChecklistChanged".to_owned(), json!({ "cardId": c })))
    );
}

#[test]
fn comments_thread_and_author_gate() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &l, "One");
    let m1 = id(call(
        &mut t,
        "addComment",
        json!({ "cardId": c, "body": "first" }),
    ));
    t.advance(1);
    let m2 = id(call(
        &mut t,
        "addComment",
        json!({ "cardId": c, "body": "second" }),
    ));
    let d = card(&mut t, &c);
    assert_eq!(ids(&d["comments"]), [m1.clone(), m2.clone()]);
    assert_eq!(
        d["comments"][0],
        json!({
            "id": m1, "cardId": c, "author": "owner", "body": "first",
            "createdAt": common::T0.to_string(), "editedAt": null,
        })
    );
    t.advance(1);
    call(
        &mut t,
        "editComment",
        json!({ "commentId": m1, "body": "first!" }),
    );
    assert_eq!(
        card(&mut t, &c)["comments"][0]["editedAt"],
        json!((common::T0 + 2).to_string())
    );
    // v1's forged writes: another member editing or deleting the comment.
    assert_eq!(
        t.as_("bob")
            .call("editComment", json!({ "commentId": m1, "body": "hax" })),
        forbidden("only the author may edit this comment")
    );
    assert_eq!(
        t.as_("bob")
            .call("deleteComment", json!({ "commentId": m1 })),
        forbidden("only the author may delete this comment")
    );
    call(&mut t, "deleteComment", json!({ "commentId": m2 }));
    let d = card(&mut t, &c);
    assert_eq!(ids(&d["comments"]), [m1]);
    assert_eq!(d["comments"][0]["body"], json!("first!"));
    assert_eq!(
        t.as_("owner")
            .call("addComment", json!({ "cardId": c, "body": "" })),
        invalid("body must not be empty")
    );
    assert_eq!(
        t.as_("owner").call(
            "editComment",
            json!({ "commentId": "comment-nope", "body": "x" })
        ),
        not_found("comment-nope")
    );
}

/// v1: the author's other device (another key of the same account) may edit
/// their comment. Here: an API key acting for the author.
#[test]
fn the_authors_api_key_can_edit_their_comment() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &l, "One");
    let m = id(call_as(
        &mut t,
        "bob",
        "addComment",
        json!({ "cardId": c, "body": "mine" }),
    ));
    t.api_key("key-1", "bob")
        .call(
            "editComment",
            json!({ "commentId": m, "body": "mine, edited" }),
        )
        .expect("bob's key edits bob's comment");
    assert_eq!(
        card(&mut t, &c)["comments"][0]["body"],
        json!("mine, edited")
    );
}

/// The whole thread goes with the card, other people's comments included (v1
/// removed only the deleter's own and left the rest unreachable in storage).
#[test]
fn creator_deletes_card_and_cascades() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &l, "One");
    let keep = new_card(&mut t, &b, &l, "Two");
    call(
        &mut t,
        "addChecklistItem",
        json!({ "cardId": c, "text": "x" }),
    );
    call(&mut t, "addComment", json!({ "cardId": c, "body": "mine" }));
    call_as(
        &mut t,
        "bob",
        "addComment",
        json!({ "cardId": c, "body": "theirs" }),
    );
    call(
        &mut t,
        "addComment",
        json!({ "cardId": keep, "body": "stays" }),
    );
    assert_eq!(
        t.as_("bob").call("deleteCard", json!({ "cardId": c })),
        forbidden("only the creator may delete this card")
    );
    call(&mut t, "deleteCard", json!({ "cardId": c }));
    assert_eq!(
        t.as_("owner").view("getCard", json!({ "cardId": c })),
        not_found(&c)
    );
    assert_eq!(
        ids(&board(&mut t, &b)["cards"]),
        std::slice::from_ref(&keep)
    );
    assert!(
        cards(
            &mut t,
            json!(null),
            json!(null),
            json!(null),
            json!("bug"),
            true
        ) == std::slice::from_ref(&keep)
    );
    // The rows are gone, not orphaned: only the other card's comment is left.
    // (The card's id stays in its zeroed checklist counts: bookkeeping.)
    let state = t.export_state();
    let has = |needle: &[u8]| state.windows(needle.len()).any(|w| w == needle);
    assert!(!has(b"One"), "the deleted card's record is left");
    assert!(
        !has(b"mine") && !has(b"theirs"),
        "a comment of the deleted card is left"
    );
    assert!(has(b"stays"));
    assert_eq!(card(&mut t, &keep)["comments"][0]["body"], json!("stays"));
    assert_eq!(
        t.as_("owner").call("deleteCard", json!({ "cardId": c })),
        not_found(&c)
    );
    assert_eq!(
        t.events_for("bob").last().cloned(),
        Some(("CardDeleted".to_owned(), json!({ "id": c, "boardId": b })))
    );
}

/// Every card on the board goes with it, other people's included (v1 left
/// their cards and comments unreachable in storage).
#[test]
fn creator_deletes_board_and_cascades() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let other = new_board(&mut t, "Other");
    let other_list = new_list(&mut t, &other, "Todo");
    let survivor = new_card(&mut t, &other, &other_list, "Survivor");
    let c = new_card(&mut t, &b, &l, "One");
    let bobs = new_card_as(&mut t, "bob", &b, &l, "Bob's");
    call(&mut t, "addComment", json!({ "cardId": c, "body": "mine" }));
    assert_eq!(
        t.as_("bob").call("deleteBoard", json!({ "boardId": b })),
        forbidden("only the creator may delete this board")
    );
    call(&mut t, "deleteBoard", json!({ "boardId": b }));
    assert_eq!(ids(&boards(&mut t, true)), [other]);
    for gone in [&c, &bobs] {
        assert_eq!(
            t.as_("owner").view("getCard", json!({ "cardId": gone })),
            not_found(gone)
        );
    }
    assert_eq!(
        t.as_("owner").view("getBoard", json!({ "boardId": b })),
        not_found(&b)
    );
    assert_eq!(
        t.as_("owner")
            .call("renameList", json!({ "listId": l, "name": "x" })),
        not_found(&l)
    );
    assert_eq!(
        cards(
            &mut t,
            json!(null),
            json!(null),
            json!(null),
            json!(null),
            true
        ),
        [survivor]
    );
    let state = t.export_state();
    let has = |needle: &[u8]| state.windows(needle.len()).any(|w| w == needle);
    // No record of the board's cards or comments is left. (Ids stay in the
    // zeroed counts: bookkeeping.)
    for gone in [&b"One"[..], b"Bob's", b"mine"] {
        assert!(
            !has(gone),
            "{} is still stored",
            String::from_utf8_lossy(gone)
        );
    }
    assert_eq!(
        t.events_for("bob").last().cloned(),
        Some(("BoardDeleted".to_owned(), json!({ "id": b })))
    );
}

#[test]
fn get_board_returns_lists_and_every_card_by_rank() {
    let mut t = app();
    let (b, todo) = board_with_list(&mut t);
    let doing = new_list(&mut t, &b, "Doing");
    let c1 = new_card(&mut t, &b, &todo, "One");
    let c2 = new_card(&mut t, &b, &todo, "Two");
    let c3 = new_card(&mut t, &b, &doing, "Three");
    call(
        &mut t,
        "moveCard",
        json!({ "cardId": c2, "listId": todo, "rank": "a" }),
    );
    call(
        &mut t,
        "moveCard",
        json!({ "cardId": c3, "listId": doing, "rank": "b" }),
    );
    call(
        &mut t,
        "setCardArchived",
        json!({ "cardId": c3, "archived": true }),
    );
    let d = board(&mut t, &b);
    assert_eq!(d["board"]["id"], json!(b));
    assert_eq!(ids(&d["lists"]), [todo, doing]);
    // The archived card is included, flagged, and sorted by rank.
    let got: Vec<(String, bool)> = d["cards"]
        .as_array()
        .expect("cards")
        .iter()
        .map(|c| {
            (
                c["id"].as_str().expect("id").to_owned(),
                c["archived"].as_bool().expect("archived"),
            )
        })
        .collect();
    assert_eq!(got, [(c2, false), (c3, true), (c1, false)]);
    assert_eq!(
        t.as_("owner")
            .view("getBoard", json!({ "boardId": "board-nope" })),
        not_found("board-nope")
    );
}

#[test]
fn list_cards_filters() {
    let mut t = app();
    let (b, todo) = board_with_list(&mut t);
    let doing = new_list(&mut t, &b, "Doing");
    // A later board id: ids start with the creation time.
    t.advance(1);
    let (b2, l2) = board_with_list(&mut t);
    let c1 = new_card(&mut t, &b, &todo, "One");
    let c2 = new_card(&mut t, &b, &doing, "Two");
    let c3 = new_card(&mut t, &b2, &l2, "Three");
    call(
        &mut t,
        "setCardAssignee",
        json!({ "cardId": c2, "assignee": "alice" }),
    );
    call(&mut t, "addLabel", json!({ "cardId": c3, "label": "ops" }));
    call(
        &mut t,
        "setCardArchived",
        json!({ "cardId": c1, "archived": true }),
    );
    let n = json!(null);
    // Sorted by board id, then rank: b was created before b2.
    assert_eq!(
        cards(&mut t, n.clone(), n.clone(), n.clone(), n.clone(), false),
        [c2.clone(), c3.clone()]
    );
    assert_eq!(
        cards(&mut t, n.clone(), n.clone(), n.clone(), n.clone(), true).len(),
        3
    );
    // Both first in their lists, so the same rank: then by id.
    let mut on_b = vec![c1.clone(), c2.clone()];
    on_b.sort();
    assert_eq!(
        cards(&mut t, json!(b), n.clone(), n.clone(), n.clone(), true),
        on_b
    );
    assert_eq!(
        cards(&mut t, n.clone(), json!(doing), n.clone(), n.clone(), false),
        std::slice::from_ref(&c2)
    );
    assert_eq!(
        cards(
            &mut t,
            n.clone(),
            n.clone(),
            json!("alice"),
            n.clone(),
            false
        ),
        std::slice::from_ref(&c2)
    );
    assert_eq!(
        cards(&mut t, n.clone(), n.clone(), n.clone(), json!("ops"), false),
        std::slice::from_ref(&c3)
    );
    assert_eq!(
        cards(&mut t, json!(b2), n.clone(), n.clone(), json!("bug"), false),
        std::slice::from_ref(&c3)
    );
    // Every filter at once, through the list index.
    assert_eq!(
        cards(
            &mut t,
            json!(b),
            json!(doing),
            json!("alice"),
            json!("bug"),
            false
        ),
        [c2]
    );
    // An archived card answers only with `includeArchived`, whatever the index.
    assert!(cards(
        &mut t,
        n.clone(),
        json!(todo),
        n.clone(),
        json!("bug"),
        false
    )
    .is_empty());
    assert_eq!(
        cards(&mut t, n.clone(), n, json!(null), json!("bug"), true).len(),
        3
    );
}

// ── v1's tests/converge.rs, under one log ────────────────────────────────────

/// v1 merged three replicas' concurrent `move_card` by the registers' clocks.
/// Here the leader orders the moves: the card is in exactly one list, the one
/// the later move named.
#[test]
fn concurrent_moves_of_one_card_hold_the_later_move() {
    let mut t = common::app(Org::new().members(["bob", "cy"]));
    let (b, todo) = board_with_list(&mut t);
    let doing = new_list(&mut t, &b, "Doing");
    let c = new_card(&mut t, &b, &todo, "card");
    for (who, list, rank) in [
        ("owner", &doing, "r"),
        ("bob", &todo, "n"),
        ("cy", &doing, "r"),
    ] {
        call_as(
            &mut t,
            who,
            "moveCard",
            json!({ "cardId": c, "listId": list, "rank": rank }),
        );
    }
    let d = board(&mut t, &b);
    assert_eq!(ids(&d["cards"]), std::slice::from_ref(&c));
    assert_eq!(
        (&d["cards"][0]["listId"], &d["cards"][0]["rank"]),
        (&json!(doing), &json!("r"))
    );
    assert_eq!(
        cards(
            &mut t,
            json!(null),
            json!(todo),
            json!(null),
            json!(null),
            true
        ),
        Vec::<String>::new()
    );
}

/// v1 checked that a delete stays a delete under a concurrent edit, in every
/// delivery order. Under one log the edit comes before the delete (and is
/// gone with the card) or after it (and is `NotFound`).
#[test]
fn a_deleted_card_stays_deleted_under_a_later_edit() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &l, "card");
    call_as(
        &mut t,
        "bob",
        "setCardDescription",
        json!({ "cardId": c, "description": "before" }),
    );
    call(&mut t, "deleteCard", json!({ "cardId": c }));
    assert_eq!(
        t.as_("bob").call(
            "setCardDescription",
            json!({ "cardId": c, "description": "concurrent body" })
        ),
        not_found(&c)
    );
    assert!(cards(
        &mut t,
        json!(null),
        json!(null),
        json!(null),
        json!(null),
        true
    )
    .is_empty());
}

/// Every member's new list survives side by side.
#[test]
fn every_members_lists_survive() {
    let mut t = common::app(Org::new().members(["bob", "cy"]));
    let (b, todo) = board_with_list(&mut t);
    let mut want = vec![todo];
    for who in ["owner", "bob", "cy"] {
        want.push(id(call_as(
            &mut t,
            who,
            "createList",
            json!({ "boardId": b, "name": "Review" }),
        )));
    }
    assert_eq!(ids(&board(&mut t, &b)["lists"]), want);
}

/// Edits of different fields by different members all hold.
#[test]
fn edits_of_different_fields_all_hold() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &l, "card");
    call(
        &mut t,
        "setCardTitle",
        json!({ "cardId": c, "title": "renamed" }),
    );
    call_as(
        &mut t,
        "bob",
        "setCardAssignee",
        json!({ "cardId": c, "assignee": "alice" }),
    );
    let v = card(&mut t, &c)["card"].clone();
    assert_eq!(
        (&v["title"], &v["assignee"]),
        (&json!("renamed"), &json!("alice"))
    );
}

// ── what v1 could not check ──────────────────────────────────────────────────

/// The org decides who reaches the folder: owner, admins, members and guests.
/// Nobody else, and nobody anonymous.
#[test]
fn who_reaches_the_folder() {
    let mut t = common::app(Org::new().members(["bob"]).guests(["gus"]));
    let b = id(call_as(
        &mut t,
        "gus",
        "createBoard",
        json!({ "name": "Guest's" }),
    ));
    assert_eq!(board(&mut t, &b)["board"]["createdBy"], json!("gus"));

    let unauthenticated = Err(Failure::Refused {
        status: 401,
        code: "UNAUTHENTICATED".to_owned(),
    });
    let refused = Err(Failure::Refused {
        status: 404,
        code: "NOT_FOUND".to_owned(),
    });
    assert_eq!(
        t.anonymous()
            .view("listBoards", json!({ "includeArchived": true })),
        unauthenticated
    );
    assert_eq!(
        t.anonymous().call("createBoard", json!({ "name": "x" })),
        unauthenticated
    );
    assert_eq!(
        t.as_("mallory").view("getBoard", json!({ "boardId": b })),
        refused
    );
    assert_eq!(
        t.as_("mallory")
            .call("deleteBoard", json!({ "boardId": b })),
        refused
    );
    // The system caller (timers) is no account: it cannot create anything.
    assert!(matches!(
        t.system().call("createBoard", json!({ "name": "x" })),
        Err(Failure::App { .. })
    ));
    assert_eq!(ids(&boards(&mut t, true)), [b]);
}

/// An API key acting for an account creates and deletes as that account.
#[test]
fn an_api_key_acts_as_its_account() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = t
        .api_key("key-1", "bob")
        .call("createCard", card_args(&b, &l, "From the agent"))
        .expect("create");
    assert_eq!(
        card(&mut t, c.as_str().expect("an id"))["card"]["createdBy"],
        json!("bob")
    );
    t.api_key("key-1", "bob")
        .call("deleteCard", json!({ "cardId": c }))
        .expect("bob's key deletes bob's card");
}

/// Arguments are a JSON object of exactly the method's camelCase parameters; a
/// 64-bit integer is a decimal string. An `Option` parameter may be left out.
#[test]
fn malformed_arguments_are_refused_before_anything_is_written() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    let c = new_card(&mut t, &b, &l, "One");
    for (method, args) in [
        ("moveCard", json!({ "cardId": c, "listId": l })),
        (
            "moveCard",
            json!({ "card_id": c, "listId": l, "rank": "r" }),
        ),
        (
            "moveCard",
            json!({ "cardId": c, "listId": l, "rank": "r", "extra": 1 }),
        ),
        (
            "setCardDue",
            json!({ "cardId": c, "dueAt": 1767225600000u64 }),
        ),
        ("setCardArchived", json!({ "cardId": c, "archived": "yes" })),
        ("createCard", json!({ "boardId": b, "title": "t" })),
        ("listBoards", json!({})),
    ] {
        let got = if method == "listBoards" {
            t.as_("owner").view(method, args.clone())
        } else {
            t.as_("owner").call(method, args.clone())
        };
        assert!(app_error("BadArgs")(&got), "{method} {args}: {got:?}");
    }
    let v = card(&mut t, &c)["card"].clone();
    assert_eq!((&v["rank"], &v["dueAt"]), (&json!("i"), &json!(null)));
    assert_eq!(names(&t), ["BoardCreated", "ListCreated", "CardCreated"]);
    // Left-out optional parameters are null: no filter.
    assert_eq!(
        view(&mut t, "listCards", json!({ "includeArchived": false }))
            .as_array()
            .map(Vec::len),
        Some(1)
    );
}

/// v1's snake_case names are not methods any more, and a write is not a view.
#[test]
fn methods_are_reached_by_their_camel_case_names() {
    let mut t = app();
    assert!(app_error("UnknownMethod")(
        &t.as_("owner")
            .view("list_boards", json!({ "include_archived": true }))
    ));
    assert!(app_error("NotAView")(
        &t.as_("owner").view("createBoard", json!({ "name": "x" }))
    ));
    // A view may run as a call.
    assert!(t
        .as_("owner")
        .call("listBoards", json!({ "includeArchived": true }))
        .is_ok());
}

/// A list of cards is at most one page: the first 1,000 by rank.
#[test]
fn list_cards_is_at_most_a_thousand() {
    let mut t = app();
    let (b, l) = board_with_list(&mut t);
    for i in 0..1001 {
        call(
            &mut t,
            "createCard",
            json!({ "boardId": b, "listId": l, "title": format!("c{i}"), "labels": ["bulk"] }),
        );
    }
    for args in [
        json!({ "includeArchived": false }),
        json!({ "boardId": b, "includeArchived": false }),
        json!({ "label": "bulk", "includeArchived": false }),
    ] {
        let all = view(&mut t, "listCards", args.clone());
        let all = all.as_array().expect("a list");
        assert_eq!(all.len(), 1000, "{args}");
        assert_eq!(all[0]["title"], json!("c0"), "{args}");
        assert_eq!(all[999]["title"], json!("c999"), "{args}");
    }
    assert_eq!(
        board(&mut t, &b)["cards"].as_array().map(Vec::len),
        Some(1000)
    );
    // The list still counts the 1,001st card: it cannot be deleted.
    assert_eq!(
        t.as_("owner").call("deleteList", json!({ "listId": l })),
        invalid("list still holds cards; move or archive them first")
    );
}
