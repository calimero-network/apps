//! Meetings as long as Sylence keeps (10,000 lines) on core's real engine: Cloud AI analysis,
//! a collection's review and search each stay inside one run's fuel.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};

const MODEL: &str = "z-ai/glm-5.3-flash";
const LINES: u32 = 10_000;
const MEETINGS_WITHOUT_LINES: u32 = 6_000;
/// What Priya commits to near the end of a long meeting.
const LATE_COMMITMENT: &str =
    "Priya will send the contract by March 3, once legal has been through the redlines.";

fn app() -> TestApp {
    common::app(Org::new().members(["bob"]))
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

fn start(t: &mut TestApp, title: &str) -> String {
    call(
        t,
        "bob",
        "startMeeting",
        json!({ "title": title, "platform": "meet", "url": "", "model": "m", "language": "en" }),
    )
    .as_str()
    .expect("an id")
    .to_owned()
}

/// `n` lines of about 90 characters, Tom and Eve taking turns, `last` as the line 20 from the end.
fn fill(t: &mut TestApp, id: &str, n: u32, last: (&str, &str)) {
    for from in (0..n).step_by(100) {
        let batch: Vec<Value> = (from..(from + 100).min(n))
            .map(|seq| {
                let (name, text) = if seq == n - 20 {
                    (last.0.to_owned(), last.1.to_owned())
                } else {
                    let name = if seq % 2 == 0 { "Tom" } else { "Eve" };
                    (name.to_owned(), format!("We will review build {seq} and the budget for next week with the whole team, please."))
                };
                json!({ "seq": seq, "startMs": seq * 3_000, "endMs": seq * 3_000 + 2_500,
                        "speaker": "others", "name": name, "text": text })
            })
            .collect();
        call(
            t,
            "bob",
            "appendSegments",
            json!({ "meetingId": id, "segments": batch }),
        );
    }
}

fn sent(results: Vec<Result<Value, Failure>>) {
    for result in results {
        result.expect("handed to Cloud AI and saved");
    }
}

fn user_text(request: &Value) -> &str {
    request["messages"][1]["content"]
        .as_str()
        .unwrap_or_default()
}

/// Notes the commitments of each part, and writes the summary from the notes it was shown.
fn notes_model(request: &Value) -> common::Answer {
    let text = user_text(request);
    let instructions = common::instructions(request);
    if instructions.contains("You take notes") {
        let noted: Vec<&str> = text.lines().filter(|l| l.contains("will send")).collect();
        return Ok(if noted.is_empty() {
            "- Nothing of substance.".to_owned()
        } else {
            noted.join("\n")
        });
    }
    let content = if instructions.contains("one participant") {
        json!({ "tone": "neutral", "profile": "Ran the review.", "emotions": [], "keyPoints": [] })
    } else if text.contains(LATE_COMMITMENT) {
        json!({ "summary": "Priya takes the contract.",
                "actions": [{ "text": "Send the contract", "assignee": "Priya", "due": "March 3" }] })
    } else {
        json!({ "summary": "A review.", "actions": [] })
    };
    Ok(content.to_string())
}

#[test]
fn a_ten_thousand_line_meeting_is_analyzed_in_parts_and_nothing_is_dropped() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "All day offsite");
    fill(&mut t, &id, LINES, ("Priya", LATE_COMMITMENT));

    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    for _ in 0..20 {
        sent(t.run_started_actions());
        if ai.queued() == 0 {
            break;
        }
        sent(ai.land(&mut t, notes_model));
    }
    assert_eq!(ai.queued(), 0, "Cloud AI still has requests");

    assert!(common::ai_failures(&t, "bob").is_empty());
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "Priya takes the contract.");
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    let people: Vec<&str> = insights["people"]
        .as_array()
        .expect("people")
        .iter()
        .filter_map(|p| p["label"].as_str())
        .collect();
    assert_eq!(people.len(), 3, "{people:?}");
    for r in ai.requests() {
        let prompt = serde_json::to_vec(&r["messages"]).unwrap().len();
        assert!(prompt <= 192 * 1024, "{prompt} bytes");
    }
}

#[test]
fn a_meeting_analyzed_in_parts_replaces_the_items_it_names() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "All day offsite");
    fill(&mut t, &id, LINES, ("Priya", LATE_COMMITMENT));
    let stale = call(
        &mut t,
        "bob",
        "addAction",
        json!({ "meetingId": id, "text": "Book the room", "assignee": "" }),
    );

    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL, "replace": [stale] }),
    );
    for _ in 0..20 {
        sent(t.run_started_actions());
        if ai.queued() == 0 {
            break;
        }
        sent(ai.land(&mut t, notes_model));
    }

    let actions = view(&mut t, "bob", "listActions", json!({ "meetingId": id }));
    let texts: Vec<&str> = actions
        .as_array()
        .expect("actions")
        .iter()
        .filter_map(|a| a["text"].as_str())
        .collect();
    assert_eq!(texts, ["Send the contract (by March 3)"]);
}

/// Runs a long meeting's analysis to the end; every request Cloud AI was sent.
fn analyze_to_end(t: &mut TestApp, ai: &common::FakeInference, args: Value) -> Vec<Value> {
    call(t, "bob", "analyzeWithAi", args);
    for _ in 0..20 {
        sent(t.run_started_actions());
        if ai.queued() == 0 {
            break;
        }
        sent(ai.land(t, notes_model));
    }
    assert_eq!(ai.queued(), 0, "Cloud AI still has requests");
    assert!(common::ai_failures(t, "bob").is_empty());
    ai.requests()
}

#[test]
fn a_long_meeting_asked_for_one_section_writes_only_that_section() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "All day offsite");
    fill(&mut t, &id, LINES, ("Priya", LATE_COMMITMENT));
    let person = |r: &Value| common::instructions(r).contains("one participant");
    let texts = |t: &mut TestApp| -> Vec<String> {
        let list = view(t, "bob", "listActions", json!({ "meetingId": id }));
        list.as_array()
            .expect("actions")
            .iter()
            .filter_map(|a| a["text"].as_str().map(str::to_owned))
            .collect()
    };
    let notes = |r: &Value| common::instructions(r).contains("You take notes");

    let asked = analyze_to_end(
        &mut t,
        &ai,
        json!({ "meetingId": id, "model": MODEL, "only": "people" }),
    );
    assert!(
        asked.iter().filter(|r| !notes(r)).all(person),
        "a summary request was sent"
    );
    let insights = view(&mut t, "bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights["people"].as_array().map(Vec::len), Some(3));
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "");

    let before = asked.len();
    let asked = analyze_to_end(
        &mut t,
        &ai,
        json!({ "meetingId": id, "model": MODEL, "only": "summary" }),
    );
    let mine: Vec<&Value> = asked[before..].iter().filter(|r| !notes(r)).collect();
    assert_eq!(mine.len(), 1, "one summary request");
    assert!(!person(mine[0]), "a person request was sent");
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "Priya takes the contract.");
    // The summary alone adds no action item, though the model found one.
    assert_eq!(texts(&mut t), [] as [&str; 0]);

    // The action items alone: the summary someone wrote stays.
    call(
        &mut t,
        "bob",
        "setSummary",
        json!({ "meetingId": id, "summary": "Written by hand." }),
    );
    let before = asked.len();
    let asked = analyze_to_end(
        &mut t,
        &ai,
        json!({ "meetingId": id, "model": MODEL, "only": "actions" }),
    );
    let mine: Vec<&Value> = asked[before..].iter().filter(|r| !notes(r)).collect();
    assert_eq!(mine.len(), 1, "one request for the items");
    assert!(!person(mine[0]), "a person request was sent");
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "Written by hand.");
    assert_eq!(texts(&mut t), ["Send the contract (by March 3)"]);
}

#[test]
fn a_ten_thousand_line_call_is_reviewed_from_across_the_whole_call() {
    let mut t = app();
    let f = call(
        &mut t,
        "bob",
        "createFolder",
        json!({ "name": "Hiring", "kind": "interview" }),
    )["id"]
        .as_str()
        .expect("an id")
        .to_owned();
    let id = start(&mut t, "Marathon interview");
    fill(&mut t, &id, LINES, ("Eve", LATE_COMMITMENT));
    call(
        &mut t,
        "bob",
        "addToFolder",
        json!({ "folderId": f, "meetingId": id }),
    );
    let ai = common::FakeInference::install(&mut t);

    call(
        &mut t,
        "bob",
        "reviewWithAi",
        json!({ "folderId": f, "meetingId": id, "candidate": "Eve", "name": "", "attitude": null, "model": MODEL, "key": "k" }),
    );
    sent(t.run_started_actions());
    let asked = ai.requests();
    assert_eq!(asked.len(), 1);
    let text = user_text(&asked[0]);
    // Lines from the start, the middle and the end of the call.
    let seqs: Vec<u32> = text
        .lines()
        .filter_map(|l| l.strip_prefix('[')?.split_once(']')?.0.parse().ok())
        .collect();
    assert!(seqs.iter().any(|&s| s < 1_000), "{seqs:?}");
    assert!(
        seqs.iter().any(|&s| (4_000..6_000).contains(&s)),
        "{seqs:?}"
    );
    assert!(seqs.iter().any(|&s| s >= 9_000), "{seqs:?}");
}

#[test]
fn search_across_long_meetings_stops_within_a_run_and_carries_on_from_there() {
    let mut t = app();
    // Oldest first: the only match is in the oldest meeting, near its end.
    let oldest = start(&mut t, "Monday");
    fill(&mut t, &oldest, 5_000, ("Priya", LATE_COMMITMENT));
    for title in ["Tuesday", "Wednesday"] {
        t.advance(60_000);
        let id = start(&mut t, title);
        fill(&mut t, &id, 5_000, ("Tom", "Nothing new here."));
    }

    let mut from = Value::Null;
    let mut scanned = 0;
    let mut hits = Vec::new();
    for _ in 0..20 {
        let r = view(
            &mut t,
            "bob",
            "search",
            json!({ "query": "CONTRACT redlines", "limit": 10, "from": from }),
        );
        scanned += r["scanned"].as_u64().expect("scanned");
        hits.extend(r["hits"].as_array().expect("hits").iter().cloned());
        assert_eq!(r["more"], false);
        from = r["next"].clone();
        if from.is_null() {
            break;
        }
    }
    assert!(from.is_null(), "the search never finished");
    assert_eq!(scanned, 15_000, "every line read once");
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0]["meetingId"], oldest.as_str());
    assert_eq!(hits[0]["seq"], 4_980);
}

#[test]
fn a_search_that_runs_out_of_room_says_where_it_stopped() {
    let mut t = app();
    let a = start(&mut t, "Monday");
    fill(&mut t, &a, 10_000, ("Tom", "Nothing new here."));
    t.advance(60_000);
    let b = start(&mut t, "Tuesday");
    fill(&mut t, &b, 2_000, ("Tom", "Nothing new here."));

    let r = view(
        &mut t,
        "bob",
        "search",
        json!({ "query": "zebra", "limit": 10 }),
    );
    assert_eq!(r["hits"], json!([]));
    let next = &r["next"];
    assert!(!next.is_null(), "{r}");
    // Newest meeting first: it stopped in the older one, after reading all of the newer.
    assert_eq!(next["meetingId"], a.as_str());
    let seq = next["seq"].as_u64().expect("seq");
    assert_eq!(r["scanned"].as_u64(), Some(2_000 + seq));
}

/// `n` lines of about 1,000 characters, Tom and Eve taking turns: a meeting read in parts.
fn fill_long_lines(t: &mut TestApp, id: &str, n: u32) {
    for from in (0..n).step_by(50) {
        let batch: Vec<Value> = (from..(from + 50).min(n))
            .map(|seq| {
                let name = if seq % 2 == 0 { "Tom" } else { "Eve" };
                json!({ "seq": seq, "startMs": seq * 3_000, "endMs": seq * 3_000 + 2_500,
                        "speaker": "others", "name": name, "text": format!("Point {seq}. ").repeat(90) })
            })
            .collect();
        call(
            t,
            "bob",
            "appendSegments",
            json!({ "meetingId": id, "segments": batch }),
        );
    }
}

#[test]
fn requests_whose_first_part_fails_end_once_and_later_parts_skip_them() {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "Offsite");
    fill_long_lines(&mut t, &id, 800);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    // Private Inference refuses the first part's notes; the rest of the meeting is read after.
    ai.refuse("NoAccess", json!({}));
    sent(t.run_started_actions());
    ai.accept();
    for _ in 0..20 {
        sent(t.run_started_actions());
        if ai.queued() == 0 {
            break;
        }
        sent(ai.land(&mut t, notes_model));
    }
    let mut methods: Vec<String> = common::ai_failures(&t, "bob")
        .iter()
        .map(|f| f["method"].as_str().unwrap_or_default().to_owned())
        .collect();
    methods.sort();
    assert_eq!(methods, ["aiPerson", "aiPerson", "aiSummary"]);
    assert_eq!(ai.requests(), Vec::<Value>::new(), "nothing more is asked");
}

#[test]
fn only_the_analysis_a_member_began_goes_on() {
    let mut t = common::app(Org::new().members(["bob", "cy"]));
    let _ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "Offsite");
    fill_long_lines(&mut t, &id, 800);
    let started = t
        .as_("bob")
        .action("aiAnalyzeRest", json!({ "analysis": "made-up" }));
    let failure = format!("{:?}", started.expect_err("not analyzeWithAi's run"));
    assert!(failure.contains("only the run analyzeWithAi"), "{failure}");
}

/// The analysis a long meeting's chunked requests belong to, read from the stored jobs.
fn live_analysis(t: &TestApp) -> String {
    common::stored_values(t)
        .iter()
        .find_map(|v| {
            let s = String::from_utf8_lossy(v);
            let (_, rest) = s.split_once("\"chunked\":\"")?;
            let (id, _) = rest.split_once('"')?;
            id.strip_suffix('/').map(str::to_owned)
        })
        .expect("an analysis under way")
}

/// Analyzes an 800-line meeting, `forge` run once the first part is read and once the
/// analysis is done; the requests sent.
fn analyze_long(forge: impl Fn(&mut TestApp, &str)) -> usize {
    let mut t = app();
    let ai = common::FakeInference::install(&mut t);
    let id = start(&mut t, "Offsite");
    fill_long_lines(&mut t, &id, 800);
    call(
        &mut t,
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    let analysis = live_analysis(&t);
    forge(&mut t, &analysis);
    for _ in 0..20 {
        sent(t.run_started_actions());
        if ai.queued() == 0 {
            break;
        }
        sent(ai.land(&mut t, notes_model));
    }
    assert!(common::ai_failures(&t, "bob").is_empty());
    let meeting = view(&mut t, "bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(meeting["summary"], "A review.");
    forge(&mut t, &analysis);
    ai.requests().len()
}

#[test]
fn only_the_run_analyze_with_ai_started_reads_the_rest_of_a_meeting() {
    let clean = analyze_long(|_, _| {});
    // The recorder starting the rest himself is refused and nothing is sent, while the
    // analysis is under way and once it is done.
    let forged = analyze_long(|t, analysis| {
        let started = t
            .as_("bob")
            .action("aiAnalyzeRest", json!({ "analysis": analysis }));
        let failure = format!("{:?}", started.expect_err("not analyzeWithAi's run"));
        assert!(failure.contains("only the run analyzeWithAi"), "{failure}");
    });
    assert_eq!(forged, clean);
}

#[test]
fn a_search_over_thousands_of_meetings_without_lines_pages_through_them_all() {
    let mut t = app();
    let base = "Weekly sync on the budget ".repeat(7);
    let ids: Vec<String> = (0..MEETINGS_WITHOUT_LINES)
        .map(|i| {
            // Only the oldest meeting's title matches.
            let word = if i == 0 { "zebra" } else { "" };
            let id = start(&mut t, &format!("{base}m{i}x {word}"));
            t.advance(1);
            id
        })
        .collect();

    let search = |t: &mut TestApp, query: &str, from: &Value| {
        view(
            t,
            "bob",
            "search",
            json!({ "query": query, "limit": 10, "from": from }),
        )
    };
    let mut from = Value::Null;
    let mut stops = Vec::new();
    let mut hits = Vec::new();
    for _ in 0..20 {
        let r = search(&mut t, "zebra", &from);
        hits.extend(r["hits"].as_array().expect("hits").iter().cloned());
        from = r["next"].clone();
        if from.is_null() {
            break;
        }
        stops.push(from.clone());
    }
    assert!(from.is_null(), "the search never finished");
    assert!(!stops.is_empty(), "read in one run");
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0]["meetingId"], ids[0].as_str());

    // A search that stopped at a meeting reads that meeting's title when it goes on.
    let stop = &stops[0];
    assert_eq!(stop["seq"], Value::Null);
    let i = ids
        .iter()
        .position(|id| stop["meetingId"] == id.as_str())
        .expect("a meeting");
    let r = search(&mut t, &format!("m{i}x"), stop);
    assert_eq!(r["hits"][0]["meetingId"], ids[i].as_str(), "{r}");
}
