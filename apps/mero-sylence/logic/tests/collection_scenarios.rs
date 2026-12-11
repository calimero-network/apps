//! Every scenario in `testdata/collections/scenarios/` through the contract on
//! core's real engine: the collection is made, its brief set, each call saved
//! line by line and added, who's who confirmed, each call's answer-key review
//! saved, and the comparison asked for. The order and the best call the
//! contract computes must be the scenario's `expect`.
//!
//! The model is not in this test: the scenario's answer key stands in for it.
//! What it checks is that a realistic collection fits the contract's limits and
//! that the contract ranks it as a reviewer would expect.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use std::path::Path;

use calimero_sdk::testing::{Org, TestApp};
use serde_json::{json, Value};

fn app() -> TestApp {
    common::app(Org::new().members(["bob", "cy"]))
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

fn scenarios() -> Vec<(String, Value)> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../testdata/collections/scenarios");
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .map(|e| e.expect("a dir entry").path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    files
        .into_iter()
        .map(|p| {
            let text = std::fs::read_to_string(&p).expect("readable");
            let v: Value =
                serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", p.display()));
            (p.file_name().unwrap().to_string_lossy().into_owned(), v)
        })
        .collect()
}

fn s(v: &Value) -> &str {
    v.as_str().expect("a string")
}

/// A call saved as the extension saves one: the first speaker is the recorder
/// (`you`), everyone else `others` with their name. ~6 s a line.
fn save_call(t: &mut TestApp, c: &Value) -> (String, String) {
    let id = s(&call(
        t,
        "bob",
        "startMeeting",
        json!({ "title": c["title"], "platform": "meet", "url": "", "model": "m", "language": "en" }),
    ))
    .to_owned();
    let lines = c["lines"].as_array().expect("lines");
    let recorder = s(&lines[0]["who"]).to_owned();
    let segments: Vec<Value> = lines
        .iter()
        .enumerate()
        .map(|(i, l)| {
            let who = s(&l["who"]);
            let (speaker, name) = if who == recorder {
                ("you", "")
            } else {
                ("others", who)
            };
            let start = u32::try_from(i).unwrap() * 6_000;
            json!({ "seq": i, "startMs": start, "endMs": start + 5_500,
                    "speaker": speaker, "name": name, "text": l["text"] })
        })
        .collect();
    call(
        t,
        "bob",
        "appendSegments",
        json!({ "meetingId": id, "segments": segments }),
    );
    (id, recorder)
}

/// The answer key as the page saves a review (`ReviewInput`).
fn review(c: &Value, candidate: &str) -> Value {
    let k = &c["key"];
    let answers: Vec<Value> = k["answers"]
        .as_array()
        .expect("answers")
        .iter()
        .map(|a| json!({ "question": a["question"], "score": a["score"], "note": "", "confidence": 100, "quotes": [] }))
        .collect();
    let criteria: Vec<Value> = k["criteria"]
        .as_array()
        .expect("criteria")
        .iter()
        .map(|x| json!({ "name": x["name"], "score": x["score"], "note": "" }))
        .collect();
    json!({
        "key": format!("key-{}", s(&c["id"])), "candidate": candidate, "name": c["candidate"],
        "model": "answer-key", "attitude": { "score": k["attitude"], "note": "" },
        "answers": answers, "criteria": criteria, "risk": k["risk"], "summary": k["summary"],
    })
}

#[test]
fn every_scenario_is_ranked_as_its_answer_key_expects() {
    let all = scenarios();
    assert!(
        !all.is_empty(),
        "no scenarios in testdata/collections/scenarios"
    );
    for (file, sc) in all {
        let mut t = app();
        let folder = s(&call(
            &mut t,
            "bob",
            "createFolder",
            json!({ "name": sc["collection"], "kind": "interview" }),
        )["id"])
        .to_owned();
        call(
            &mut t,
            "bob",
            "setBrief",
            json!({ "folderId": folder, "brief": sc["brief"] }),
        );

        let mut by_call = Vec::new();
        for c in sc["calls"].as_array().expect("calls") {
            let (meeting, recorder) = save_call(&mut t, c);
            call(
                &mut t,
                "bob",
                "addToFolder",
                json!({ "folderId": folder, "meetingId": meeting }),
            );
            // Speaker labels: the recorder is `you`, everyone else their name.
            let label = |who: &str| {
                if who == recorder {
                    "you".to_owned()
                } else {
                    who.to_owned()
                }
            };
            let candidate = label(s(&c["candidate"]));
            let mut interviewers: Vec<String> = Vec::new();
            for l in c["lines"].as_array().unwrap() {
                let who = label(s(&l["who"]));
                if who != candidate && !interviewers.contains(&who) {
                    interviewers.push(who);
                }
            }
            call(
                &mut t,
                "cy",
                "setRoles",
                json!({ "folderId": folder, "meetingId": meeting, "candidate": candidate, "interviewers": interviewers }),
            );
            call(
                &mut t,
                "cy",
                "saveReview",
                json!({ "folderId": folder, "meetingId": meeting, "review": review(c, &candidate) }),
            );
            by_call.push((s(&c["id"]).to_owned(), meeting));
        }

        let in_folder = view(
            &mut t,
            "bob",
            "folderMeetings",
            json!({ "folderId": folder }),
        );
        assert_eq!(
            in_folder.as_array().unwrap().len(),
            by_call.len(),
            "{file}: every call is in the collection"
        );

        let report = call(
            &mut t,
            "cy",
            "saveReport",
            json!({ "folderId": folder, "report": { "key": "r", "model": "answer-key", "best": "", "reason": "", "risks": [] } }),
        );
        let meeting_of = |id: &Value| -> String {
            by_call
                .iter()
                .find(|(c, _)| c == s(id))
                .unwrap_or_else(|| panic!("{file}: expect names an unknown call {id}"))
                .1
                .clone()
        };
        let want: Vec<String> = sc["expect"]["order"]
            .as_array()
            .expect("expect.order")
            .iter()
            .map(meeting_of)
            .collect();
        let got: Vec<String> = report["order"]
            .as_array()
            .expect("an order")
            .iter()
            .map(|v| s(v).to_owned())
            .collect();
        let label = |ids: &[String]| -> Vec<String> {
            ids.iter()
                .map(|m| {
                    by_call
                        .iter()
                        .find(|(_, x)| x == m)
                        .map_or("?".into(), |(c, _)| c.clone())
                })
                .collect()
        };
        assert_eq!(label(&got), label(&want), "{file}: the contract's order");
        assert_eq!(
            s(&report["best"]),
            meeting_of(&sc["expect"]["best"]),
            "{file}: the best call"
        );
    }
}
