//! Sylence with Cloud AI through Private Inference: what the release declares
//! (Private Inference, created with each workspace; no outbound host, no key),
//! and Sylence next to the real Private Inference component, both on core's
//! engine, with only the provider's endpoint answered by the harness.
//!
//! The real component is built from its crate, or read as a built component,
//! at `SYLENCE_PRIVATE_INFERENCE` (a directory or a `.wasm`); without it those
//! tests say so and pass, and the stand-in in `common` (which keeps Private
//! Inference's contract) covers the same flows in `harness.rs` and `folders.rs`.

#![cfg(not(target_arch = "wasm32"))]

mod common;

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use calimero_app_build::build_component;
use calimero_sdk::testing::{Failure, HttpResponse, Org, OtherAppCall, TestApp};
use serde_json::{json, Value};

/// Sylence's app id in the harness, which Private Inference sees as its caller and admin.
const SYLENCE: &str = "test-app";
/// The host Private Inference sends to (its manifest's only outbound host).
const PROVIDER_HOST: &str = "cloud-api.near.ai";
const MODEL: &str = "Qwen/Qwen3.6-35B-A3B-FP8";
const LENS_MODEL: &str = "z-ai/glm-5.3-flash";

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

#[test]
fn the_release_uses_private_inference_and_declares_no_provider() {
    let declared = calimero_app_build::uses::declared(&dir()).expect("uses");
    let inference = &declared["inference"];
    assert_eq!(inference.package, "com.calimero.private-inference");
    assert_eq!(
        inference.mode, "create",
        "one endpoint per workspace, Sylence its admin"
    );
    assert!(
        inference.methods.is_empty(),
        "Sylence calls as itself, so the callback and admin calls reach it"
    );
    // The lock and the vendored ABI agree with the declaration.
    let refs = calimero_app_build::uses::check(&dir()).expect("calimero.lock and calimero/abi");
    let abi = &refs
        .iter()
        .find(|r| r.name == "inference")
        .expect("inference is pinned")
        .abi;
    for m in [
        "complete",
        "transcribe",
        "result",
        "forget",
        "setModelsFromUnit",
    ] {
        assert!(abi.methods.contains_key(m), "the vendored ABI has {m}");
    }

    let manifest = std::fs::read_to_string(dir().join("Cargo.toml")).expect("Cargo.toml");
    let settings: Vec<&str> = manifest
        .lines()
        .map(str::trim)
        .filter(|l| !l.starts_with('#'))
        .collect();
    for line in &settings {
        assert!(!line.starts_with("outbound"), "no outbound host: {line}");
        assert!(
            !line.contains(".secrets"),
            "no provider key binding: {line}"
        );
        assert!(!line.contains(PROVIDER_HOST), "no provider host: {line}");
    }
    let source = std::fs::read_to_string(dir().join("src/ai.rs")).expect("ai.rs")
        + &std::fs::read_to_string(dir().join("src/lib.rs")).expect("lib.rs");
    assert!(
        !source.contains("ctx.fetch"),
        "Sylence sends no HTTP itself"
    );
    assert!(!source.contains(PROVIDER_HOST));
}

/// The real Private Inference component, when `SYLENCE_PRIVATE_INFERENCE` names it.
fn inference_component() -> Option<&'static [u8]> {
    static BUILT: OnceLock<Option<Vec<u8>>> = OnceLock::new();
    BUILT
        .get_or_init(|| {
            let path = PathBuf::from(std::env::var_os("SYLENCE_PRIVATE_INFERENCE")?);
            if path.extension().is_some_and(|e| e == "wasm") {
                return Some(std::fs::read(&path).expect("the Private Inference component"));
            }
            let target = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("component-guests");
            Some(
                build_component(&path, &target)
                    .unwrap_or_else(|e| panic!("build {}: {e}", path.display()))
                    .component,
            )
        })
        .as_deref()
}

/// Sylence with the real Private Inference created in its unit, and the
/// provider answering from what the test says.
struct Cluster {
    sylence: TestApp,
    inference: Arc<Mutex<TestApp>>,
    /// What the provider answers next: a model's text, or an HTTP status.
    answers: Arc<Mutex<VecDeque<Result<String, u16>>>>,
    /// The bodies the provider received.
    sent: Arc<Mutex<Vec<Value>>>,
    /// The requests Private Inference's `complete` took from Sylence.
    asked: Arc<Mutex<Vec<Value>>>,
}

impl Cluster {
    fn new() -> Option<Self> {
        let Some(component) = inference_component() else {
            eprintln!(
                "SYLENCE_PRIVATE_INFERENCE is not set: the real Private Inference is not run"
            );
            return None;
        };
        // Private Inference as a member of Sylence's unit, made with no models allowed.
        let mut inference = TestApp::new(component, Org::new().unit_of(SYLENCE), common::T0);
        let answers = Arc::new(Mutex::new(VecDeque::<Result<String, u16>>::new()));
        let sent = Arc::new(Mutex::new(Vec::new()));
        let (queue, log) = (Arc::clone(&answers), Arc::clone(&sent));
        inference.mock_http(PROVIDER_HOST, move |req| {
            let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
            log.lock().expect("log").push(body);
            match queue
                .lock()
                .expect("queue")
                .pop_front()
                .expect("the provider got a request the test did not script")
            {
                Ok(text) => HttpResponse {
                    status: 200,
                    headers: Vec::new(),
                    body: as_events(&text),
                },
                Err(status) => HttpResponse {
                    status,
                    headers: Vec::new(),
                    body: json!({ "error": { "message": "no key" } })
                        .to_string()
                        .into_bytes(),
                },
            }
        });
        let inference = Arc::new(Mutex::new(inference));

        let mut sylence = common::app(Org::new().members(["bob", "cy"]));
        sylence.link("inference", Some(common::INFERENCE));
        let target = Arc::clone(&inference);
        let asked = Arc::new(Mutex::new(Vec::new()));
        let complete = Arc::clone(&asked);
        // Sylence's synchronous xcalls run on Private Inference as Sylence.
        sylence.mock_app(common::INFERENCE, move |c: &OtherAppCall| {
            let mut inference = target.lock().expect("inference");
            match inference.deliver(SYLENCE, &c.method, c.args.clone()) {
                Ok(v) => {
                    if c.method == "complete" {
                        complete
                            .lock()
                            .expect("asked")
                            .push(c.args["request"].clone());
                    }
                    Ok(v)
                }
                Err(Failure::App { code, fields }) => {
                    Err(json!({ "code": code, "fields": fields }))
                }
                Err(other) => {
                    Err(json!({ "code": "Refused", "fields": { "message": format!("{other:?}") } }))
                }
            }
        });
        Some(Self {
            sylence,
            inference,
            answers,
            sent,
            asked,
        })
    }

    fn script(&self, answer: Result<&str, u16>) {
        self.answers
            .lock()
            .expect("queue")
            .push_back(answer.map(str::to_owned));
    }

    /// Sylence's actions hand their requests to Private Inference.
    fn send(&mut self) {
        for r in self.sylence.run_started_actions() {
            r.expect("handed to Private Inference");
        }
    }

    /// Private Inference sends what it holds (its dispatch timer, then its
    /// actions), its callbacks reach Sylence, and Sylence reads the answers.
    fn land(&mut self) {
        let callbacks = {
            let mut inference = self.inference.lock().expect("inference");
            inference.tick("dispatch").expect("dispatch");
            let ran = inference.run_started_actions();
            assert!(ran.iter().all(Result::is_ok), "{ran:?}");
            inference.take_xcalls()
        };
        assert!(!callbacks.is_empty(), "Private Inference tells Sylence");
        for x in callbacks {
            assert_eq!((x.app.as_str(), x.method.as_str()), (SYLENCE, "aiAnswered"));
            self.sylence
                .deliver(common::INFERENCE, &x.method, x.args)
                .expect("the callback");
        }
        for r in self.sylence.run_started_actions() {
            r.expect("the answer read");
        }
    }

    fn sent(&self) -> Vec<Value> {
        self.sent.lock().expect("log").clone()
    }

    /// Each budget Sylence asked for, with the one the provider got: at most it, as
    /// Private Inference clamps a budget to its own cap.
    fn budgets(&self) -> Vec<u64> {
        let asked = self.asked.lock().expect("asked").clone();
        let sent = self.sent();
        assert_eq!(asked.len(), sent.len());
        asked
            .iter()
            .zip(&sent)
            .map(|(a, s)| {
                let (asked, got) = (a["max_tokens"].as_u64(), s["max_tokens"].as_u64());
                assert!(
                    got.is_some_and(|g| g > 0 && Some(g) <= asked),
                    "{got:?} of {asked:?}"
                );
                asked.expect("a budget")
            })
            .collect()
    }

    fn call(&mut self, who: &str, method: &str, args: Value) -> Value {
        self.sylence
            .as_(who)
            .call(method, args)
            .unwrap_or_else(|e| panic!("{who} {method}: {e:?}"))
    }

    fn view(&mut self, who: &str, method: &str, args: Value) -> Value {
        self.sylence
            .as_(who)
            .view(method, args)
            .unwrap_or_else(|e| panic!("{who} {method}: {e:?}"))
    }
}

/// A completion as the node hands a streamed one to Private Inference's action:
/// one chunk, the usage, then `[DONE]`.
fn as_events(text: &str) -> Vec<u8> {
    let events = [
        json!({ "choices": [{ "index": 0, "delta": { "role": "assistant", "content": text }, "finish_reason": "stop" }] }),
        json!({ "choices": [], "usage": { "prompt_tokens": 12, "completion_tokens": 30, "total_tokens": 42 } }),
    ];
    let mut stream: String = events.iter().map(|e| format!("data: {e}\n\n")).collect();
    stream.push_str("data: [DONE]\n\n");
    stream.into_bytes()
}

fn meeting(c: &mut Cluster) -> String {
    let id = c.call(
        "bob",
        "startMeeting",
        json!({ "title": "Launch sync", "platform": "meet", "url": "", "model": "m", "language": "en" }),
    );
    let id = id.as_str().expect("an id").to_owned();
    let line = |seq: u32, speaker: &str, name: &str, text: &str| {
        json!({ "seq": seq, "startMs": seq * 3_000, "endMs": seq * 3_000 + 2_500,
                "speaker": speaker, "name": name, "text": text })
    };
    c.call(
        "bob",
        "appendSegments",
        json!({ "meetingId": id, "segments": [
            line(0, "you", "", "How would you design leader election?"),
            line(1, "others", "Eve", "I would use Raft with randomized timeouts. I'll send the deck."),
        ] }),
    );
    id
}

const PERSON: &str = r#"{"tone":"curious","profile":"Proposed Raft.","emotions":[{"label":"curious","share":800}],"keyPoints":["Use Raft"]}"#;
const SUMMARY: &str =
    r#"{"summary":"Eve proposed Raft.","actions":[{"text":"Send the deck","assignee":"Eve"}]}"#;

#[test]
fn analyze_goes_through_the_real_private_inference() {
    let Some(mut c) = Cluster::new() else {
        return;
    };
    let id = meeting(&mut c);
    let queued = c.call(
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    assert_eq!(queued, json!(3));
    // The endpoint allowed no model: Sylence, its admin, allows its own and asks again.
    c.send();
    let allowed = c
        .inference
        .lock()
        .expect("inference")
        .deliver(SYLENCE, "models", json!({}))
        .expect("models");
    assert_eq!(allowed.as_array().map(Vec::len), Some(4), "{allowed}");

    // Two people (you, Eve), then the meeting, in the order Sylence sent them.
    c.script(Ok(PERSON));
    c.script(Ok(PERSON));
    c.script(Ok(SUMMARY));
    c.land();

    let sent = c.sent();
    assert_eq!(sent.len(), 3);
    for body in &sent {
        assert_eq!(body["model"], MODEL);
        assert!(body.get("callback").is_none(), "{body}");
    }
    assert_eq!(c.budgets(), [16_384, 16_384, 32_768]);
    let insights = c.view("bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights["people"].as_array().map(Vec::len), Some(2));
    assert_eq!(insights["people"][0]["tone"], "curious");
    let m = c.view("bob", "getMeeting", json!({ "meetingId": id }));
    assert_eq!(m["summary"], "Eve proposed Raft.");
    let actions = c.view("bob", "listActions", json!({ "meetingId": id }));
    assert_eq!(actions[0]["text"], "Send the deck");

    // Sylence forgot each answer it read.
    let usage = c.inference.lock().expect("inference").deliver(
        SYLENCE,
        "result",
        json!({ "requestId": "x" }),
    );
    assert!(matches!(usage, Err(Failure::App { ref code, .. }) if code == "NoSuchRequest"));
    assert!(common::ai_failures(&c.sylence, "bob").is_empty());
}

#[test]
fn reviews_and_comparisons_go_through_the_real_private_inference() {
    let Some(mut c) = Cluster::new() else {
        return;
    };
    let f = c.call(
        "bob",
        "createFolder",
        json!({ "name": "Hiring", "kind": "interview" }),
    )["id"]
        .as_str()
        .expect("an id")
        .to_owned();
    c.call(
        "bob",
        "setBrief",
        json!({ "folderId": f, "brief": { "role": "Backend engineer", "needs": "Distributed systems",
            "lookFor": "Clear reasoning", "questions": ["Leader election"],
            "criteria": [{ "name": "Systems", "weight": 3 }] } }),
    );
    let m = meeting(&mut c);
    c.call(
        "bob",
        "addToFolder",
        json!({ "folderId": f, "meetingId": m }),
    );
    c.call(
        "cy",
        "reviewWithAi",
        json!({ "folderId": f, "meetingId": m, "candidate": "Eve", "name": "Eve", "attitude": null, "model": LENS_MODEL, "key": "k1" }),
    );
    c.send();
    c.script(Ok(
        r#"{"answers":[{"question":"Leader election","score":4,"note":"Correct","quotes":[{"line":1,"text":"Raft with randomized timeouts"}]}],"criteria":[{"name":"Systems","score":4,"note":""}],"risk":"","summary":"Strong."}"#,
    ));
    c.land();
    let reviews = c.view("bob", "lensReviews", json!({ "folderId": f }));
    assert_eq!(reviews[0]["updatedBy"], "cy");
    assert_eq!(reviews[0]["model"], LENS_MODEL);

    c.call(
        "cy",
        "rankWithAi",
        json!({ "folderId": f, "model": LENS_MODEL, "key": "r1" }),
    );
    c.send();
    c.script(Ok(
        r#"{"best":"C1","reason":"The only one read.","risks":{}}"#,
    ));
    c.land();
    let report = c.view("bob", "lensReport", json!({ "folderId": f }));
    assert_eq!(report["best"], m.as_str());
    assert_eq!(report["reason"], "The only one read.");
    assert_eq!(c.budgets(), [32_768, 32_768]);
}

#[test]
fn a_provider_failure_reaches_whoever_asked() {
    let Some(mut c) = Cluster::new() else {
        return;
    };
    let id = meeting(&mut c);
    c.call(
        "bob",
        "analyzeWithAi",
        json!({ "meetingId": id, "model": MODEL }),
    );
    c.send();
    for _ in 0..3 {
        c.script(Err(401));
    }
    c.land();
    let failures = common::ai_failures(&c.sylence, "bob");
    assert_eq!(failures.len(), 3, "{failures:?}");
    for f in &failures {
        let reason = f["reason"].as_str().unwrap_or_default();
        assert!(reason.contains("401"), "{reason}");
        assert!(!reason.contains(PROVIDER_HOST), "{reason}");
    }
    let insights = c.view("bob", "insights", json!({ "meetingId": id }));
    assert_eq!(insights, Value::Null);
}
