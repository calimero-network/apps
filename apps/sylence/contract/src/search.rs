//! Search through the workspace's Confidential Docs store (`uses.docs`): each meeting's
//! title and lines are copied to its `lines` collection, whose text index answers `search`.
//!
//! Every copy is a message sent after the run commits (`env::xcall`): in order, at least
//! once, and only when the run succeeded, so a write is an upsert or a delete by key that
//! may safely arrive twice. A workspace made before Sylence used the store has none until it
//! updates; then nothing is copied and `search` reads the meetings itself.

use calimero_sdk::prelude::*;
use serde_json::{json, Value};

use crate::uses::docs;

const COLLECTION: &str = "lines"; // one document a title (no `seq`) or a line
const INDEX: &str = "lines_text"; // the collection's one text index, on `text`
const MAX_OPS: usize = 1_000; // the most operations one `bulkWrite` takes
const PIECE_CHARS: usize = 3; // the shortest word matched anywhere inside a word (the index keeps trigrams)
const TYPO_CHARS: usize = 5; // the shortest word matched with one typo

/// A title or line the store found: `seq` is `None` for a title; `matched` the words of it
/// that matched, typos and pieces included.
pub struct Found {
    pub meeting_id: String,
    pub seq: Option<u32>,
    pub matched: Vec<String>,
}

/// One page of the store's best finds, and whether it has more past them.
pub struct Ranked {
    pub found: Vec<Found>,
    pub more: bool,
}

fn store() -> Option<docs::Client> {
    docs::Client::linked()
}

/// An upsert of `doc`'s fields: the store takes a whole replacement only from its owner.
fn replace(id: String, doc: Value) -> String {
    json!({ "updateOne": { "filter": { "_id": id }, "update": { "$set": doc }, "upsert": true } })
        .to_string()
}

fn bulk(operations: Vec<String>) -> app::Result<()> {
    let Some(store) = store() else { return Ok(()) };
    for chunk in operations.chunks(MAX_OPS) {
        store
            .send()
            .bulk_write(COLLECTION, chunk, Some(false), None)?;
    }
    Ok(())
}

fn delete(filter: Value) -> app::Result<()> {
    match store() {
        Some(store) => store
            .send()
            .delete(COLLECTION, &filter.to_string(), Some(true), None),
        None => Ok(()),
    }
}

/// A new meeting: makes sure the text index exists (the same index again changes
/// nothing), then copies its title.
pub fn start(meeting: &str, title: &str) -> app::Result<()> {
    if let Some(store) = store() {
        let keys = json!({ "text": "text" }).to_string();
        store.send().create_index(
            COLLECTION,
            INDEX,
            None,
            None,
            Some(&keys),
            None,
            None,
            None,
            Some(true),
        )?;
    }
    put_title(meeting, title)
}

pub fn put_title(meeting: &str, title: &str) -> app::Result<()> {
    bulk(vec![replace(
        meeting.to_owned(),
        json!({ "meetingId": meeting, "text": title }),
    )])
}

pub fn put_lines<'a>(
    meeting: &str,
    lines: impl IntoIterator<Item = (u32, &'a str)>,
) -> app::Result<()> {
    let ops: Vec<String> = lines
        .into_iter()
        .map(|(seq, text)| {
            replace(
                format!("{meeting}:{seq}"),
                json!({ "meetingId": meeting, "seq": seq, "text": text }),
            )
        })
        .collect();
    if ops.is_empty() {
        return Ok(());
    }
    bulk(ops)
}

/// Lines `from` up to (not including) `before`.
pub fn drop_lines(meeting: &str, from: u32, before: u32) -> app::Result<()> {
    delete(json!({ "meetingId": meeting, "seq": { "$gte": from, "$lt": before } }))
}

pub fn drop_meeting(meeting: &str) -> app::Result<()> {
    delete(json!({ "meetingId": meeting }))
}

/// The store's best titles and lines for `query`, `skip` of them already given, at most
/// `limit`; `None` when there is no store, no word, or the store refused, and the caller
/// reads the meetings itself.
pub fn find(query: &str, skip: u32, limit: u32) -> Option<Ranked> {
    let store = store()?;
    let mut search = operator(query)?;
    search.insert("index".into(), json!(INDEX));
    search.insert("highlight".into(), json!({ "path": "text" }));
    let pipeline = json!([
        { "$search": search },
        { "$skip": skip },
        { "$limit": limit + 1 },
        { "$project": { "_id": 0, "meetingId": 1, "seq": 1, "h": { "$meta": "searchHighlights" } } },
    ]);
    let page = match app::block_on(store.aggregate(COLLECTION, &pipeline.to_string(), None, None)) {
        Ok(page) => page,
        // Each page re-reads the hits before it: past what one view may read, they end here.
        Err(docs::Error::TooLargeForInteractive { .. }) if skip > 0 => {
            return Some(Ranked {
                found: Vec::new(),
                more: false,
            })
        }
        Err(_) => return None,
    };
    let mut found: Vec<Found> = page
        .documents
        .iter()
        .map(|d| found(d))
        .collect::<Option<_>>()?;
    let more = found.len() > limit as usize;
    found.truncate(limit as usize);
    Some(Ranked { found, more })
}

/// `query` as a `$search` operator: each quoted phrase in a row, and each other word whole,
/// inside a longer word, or one typo off, the closer matches scoring higher.
fn operator(query: &str) -> Option<serde_json::Map<String, Value>> {
    let mut must = Vec::new();
    for (i, part) in query.split('"').enumerate() {
        let words: Vec<String> = part
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .map(str::to_lowercase)
            .collect();
        match i % 2 {
            1 if !words.is_empty() => {
                must.push(json!({ "phrase": { "query": words.join(" "), "path": "text" } }))
            }
            _ => must.extend(words.iter().map(|w| word(w))),
        }
    }
    let op = match must.len() {
        0 => return None,
        1 => must.remove(0),
        _ => json!({ "compound": { "must": must } }),
    };
    op.as_object().cloned()
}

fn word(w: &str) -> Value {
    let chars = w.chars().count();
    let mut either = vec![json!({ "text": { "query": w, "path": "text" } })];
    if chars >= PIECE_CHARS {
        either.push(json!({ "wildcard": { "query": format!("*{w}*"), "path": "text" } }));
    } else if chars > 1 {
        either.push(json!({ "wildcard": { "query": format!("{w}*"), "path": "text" } }));
    }
    if chars >= TYPO_CHARS {
        either.push(json!({ "text": { "query": w, "path": "text", "fuzzy": { "maxEdits": 1, "prefixLength": 1 } } }));
    }
    json!({ "compound": { "should": either } })
}

/// A found document, as the store answers it: canonical Extended JSON, so `seq` is
/// `{"$numberInt": ".."}`, and its highlights' runs of `type` "hit" are the words that matched.
fn found(doc: &str) -> Option<Found> {
    let doc: Value = serde_json::from_str(doc).ok()?;
    let seq = match doc.get("seq") {
        None => None,
        Some(seq) => Some(seq.get("$numberInt")?.as_str()?.parse().ok()?),
    };
    let mut matched: Vec<String> = (doc.get("h")?.as_array()?.iter())
        .flat_map(|p| p["texts"].as_array().into_iter().flatten())
        .filter(|t| t["type"] == "hit")
        .filter_map(|t| Some(t["value"].as_str()?.to_lowercase()))
        .collect();
    matched.sort();
    matched.dedup();
    Some(Found {
        meeting_id: doc.get("meetingId")?.as_str()?.to_owned(),
        seq,
        matched,
    })
}
