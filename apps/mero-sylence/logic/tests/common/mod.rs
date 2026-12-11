//! The component this crate builds, and the org a scenario names in its `.org.json`.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use calimero_app_build::build_component;
use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::Value;

/// The harness's clock at `init`.
pub const T0: u64 = 1_700_000_000_000;

/// This crate as a `calimero:app` component, built once per test process.
pub fn component() -> &'static [u8] {
    static BUILT: OnceLock<Vec<u8>> = OnceLock::new();
    BUILT.get_or_init(|| {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        // One nested target dir for every standalone app's guest build.
        let target = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("component-guests");
        build_component(dir, &target)
            .unwrap_or_else(|e| panic!("build {}: {e}", dir.display()))
            .component
    })
}

/// The app in an org with these accounts besides the owner.
pub fn app(org: Org) -> TestApp {
    TestApp::new(component(), org, T0)
}

/// The scenario files under `scenarios/` (not the `.org.json` beside them), sorted.
pub fn scenarios() -> Vec<PathBuf> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("scenarios");
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .map(|e| e.expect("dir entry").path())
        .filter(|p| {
            p.extension().is_some_and(|x| x == "json")
                && !p.to_string_lossy().ends_with(".org.json")
        })
        .collect();
    files.sort();
    files
}

/// The org of `<name>.json`: `<name>.org.json` beside it, else the owner alone.
///
/// `{ "admins": [..], "members": [..], "guests": [..], "teams": { "<team>": [..] } }`.
pub fn org_of(scenario: &Path) -> Org {
    let path = scenario.with_extension("org.json");
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Org::new();
    };
    let spec: Value =
        serde_json::from_str(&text).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let names = |key: &str| -> Vec<String> {
        spec.get(key)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    };
    let teams: Vec<(String, Vec<String>)> = spec
        .get("teams")
        .and_then(Value::as_object)
        .map(|t| {
            t.iter()
                .map(|(team, accounts)| {
                    let accounts = accounts
                        .as_array()
                        .map(|a| {
                            a.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_owned)
                                .collect()
                        })
                        .unwrap_or_default();
                    (team.clone(), accounts)
                })
                .collect()
        })
        .unwrap_or_default();
    Org::new()
        .admins(names("admins"))
        .members(names("members"))
        .guests(names("guests"))
        .teams(teams)
}

/// The app id the harness gives the workspace's Private Inference.
pub const INFERENCE: &str = "inference-app";

/// The fields Private Inference's `complete` takes (`ChatRequest`, which refuses others).
const CHAT_FIELDS: [&str; 8] = [
    "model",
    "messages",
    "max_tokens",
    "temperature",
    "tools",
    "tool_choice",
    "stream",
    "callback",
];

/// The fields Private Inference's `transcribe` takes (`TranscribeRequest`).
const TRANSCRIBE_FIELDS: [&str; 4] = ["audio", "mime", "language", "callback"];
/// The content types `transcribe` takes.
const TRANSCRIBE_TYPES: [&str; 5] = [
    "audio/webm",
    "audio/ogg",
    "audio/wav",
    "audio/mpeg",
    "audio/mp4",
];
/// The model Private Inference names on a transcript.
pub const SPEECH_MODEL: &str = "openai/whisper-large-v3";

/// What the model answers a request with: its text, or why the request failed.
/// A transcript is its JSON (`{ text, segments, duration }`).
pub type Answer = Result<String, String>;

#[derive(Default)]
struct Endpoint {
    /// The models the endpoint allows (`setModelsFromUnit`).
    models: Vec<String>,
    /// What `complete` refuses with next, as `{ code, fields }`.
    refuse: Option<Value>,
    /// The `finish_reason` answers land with; `stop` when unset.
    finish: Option<String>,
    next: u32,
    /// Requests taken and not yet answered, oldest first.
    queued: Vec<(String, Value)>,
    /// Requests answered: done with text, or failed.
    answers: std::collections::BTreeMap<String, (String, Answer)>,
    /// Every request `complete` took, as Sylence wrote it.
    requests: Vec<Value>,
    /// Who set the models, and which.
    model_sets: Vec<Vec<String>>,
    forgotten: Vec<String>,
    /// The `code` a failed answer names; none, as from a release before codes.
    fail_code: Option<String>,
}

/// A stand-in for the workspace's Private Inference that keeps its contract:
/// `complete` checks the request as `ChatRequest` does (no unknown field, a
/// callback only from an app), refuses a model it does not allow with
/// `ModelNotAllowed`, and answers a request id; `result` answers the
/// requester's `Completion`; `setModelsFromUnit` and `forget` as documented.
/// [`FakeInference::land`] answers what it holds and calls the callback, as
/// Private Inference does when an answer lands.
#[derive(Clone, Default)]
pub struct FakeInference {
    inner: std::sync::Arc<std::sync::Mutex<Endpoint>>,
}

impl FakeInference {
    /// Links `t`'s `inference` to the stand-in and answers its calls there.
    pub fn install(t: &mut TestApp) -> Self {
        let me = Self::default();
        t.link("inference", Some(INFERENCE));
        let handler = me.clone();
        t.mock_app(INFERENCE, move |c: &calimero_sdk::testing::OtherAppCall| {
            handler.answer(&c.method, &c.args)
        });
        me
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Endpoint> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// `complete` refuses with `code` and `fields` until [`FakeInference::accept`].
    pub fn refuse(&self, code: &str, fields: Value) {
        self.lock().refuse = Some(serde_json::json!({ "code": code, "fields": fields }));
    }

    pub fn accept(&self) {
        self.lock().refuse = None;
    }

    /// Failed answers name `code`, as Private Inference's `result` does.
    pub fn fail_with_code(&self, code: &str) {
        self.lock().fail_code = Some(code.to_owned());
    }

    /// Answers land with `finish_reason` `reason`, as `length` when the budget ran out.
    pub fn finish_with(&self, reason: &str) {
        self.lock().finish = Some(reason.to_owned());
    }

    pub fn requests(&self) -> Vec<Value> {
        self.lock().requests.clone()
    }

    pub fn model_sets(&self) -> Vec<Vec<String>> {
        self.lock().model_sets.clone()
    }

    pub fn forgotten(&self) -> Vec<String> {
        self.lock().forgotten.clone()
    }

    pub fn queued(&self) -> usize {
        self.lock().queued.len()
    }

    fn answer(&self, method: &str, args: &Value) -> Result<Value, Value> {
        use serde_json::json;
        let mut e = self.lock();
        let id = || args["requestId"].as_str().unwrap_or_default().to_owned();
        let failed_code = |answer: &Answer| match answer {
            Ok(_) => Value::Null,
            Err(_) => json!(e.fail_code),
        };
        match method {
            "complete" => {
                if let Some(refusal) = e.refuse.clone() {
                    return Err(refusal);
                }
                let request = args["request"].clone();
                let object = request.as_object().ok_or_else(|| bad("not an object"))?;
                if let Some(k) = object.keys().find(|k| !CHAT_FIELDS.contains(&k.as_str())) {
                    return Err(bad(&format!("unknown field `{k}`")));
                }
                if request["stream"] == json!(true) {
                    return Err(bad("stream is not supported"));
                }
                let model = request["model"].as_str().unwrap_or_default().to_owned();
                if !e.models.contains(&model) {
                    return Err(json!({ "code": "ModelNotAllowed", "fields": { "model": model } }));
                }
                e.next += 1;
                let id = format!("req-{}", e.next);
                e.requests.push(request.clone());
                e.queued.push((id.clone(), request));
                Ok(json!(id))
            }
            "transcribe" => {
                if let Some(refusal) = e.refuse.clone() {
                    return Err(refusal);
                }
                let request = args["request"].clone();
                let object = request.as_object().ok_or_else(|| bad("not an object"))?;
                if let Some(k) = object
                    .keys()
                    .find(|k| !TRANSCRIBE_FIELDS.contains(&k.as_str()))
                {
                    return Err(bad(&format!("unknown field `{k}`")));
                }
                let audio = request["audio"].as_str().unwrap_or_default();
                let base64url = audio
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
                if audio.is_empty() || !base64url || audio.len() > 327_680 {
                    return Err(bad("audio must be 1 to 240 KiB of base64url"));
                }
                if !TRANSCRIBE_TYPES.contains(&request["mime"].as_str().unwrap_or_default()) {
                    return Err(bad("mime is not one transcribe takes"));
                }
                e.next += 1;
                let id = format!("req-{}", e.next);
                e.requests.push(request.clone());
                let mut queued = request;
                queued["model"] = json!(SPEECH_MODEL);
                e.queued.push((id.clone(), queued));
                Ok(json!(id))
            }
            "result" => {
                let id = id();
                if let Some((model, answer)) = e.answers.get(&id) {
                    if model == SPEECH_MODEL {
                        let (status, transcript, error) = match answer {
                            Ok(text) => (
                                "done",
                                serde_json::from_str::<Value>(text)
                                    .map_err(|err| bad(&err.to_string()))?,
                                Value::Null,
                            ),
                            Err(why) => ("failed", Value::Null, json!(why)),
                        };
                        return Ok(json!({ "requestId": id, "model": model, "status": status,
                                          "answer": null, "transcript": transcript, "error": error,
                                          "code": failed_code(answer), "createdAt": "0", "action": null }));
                    }
                    let finish = e.finish.as_deref().unwrap_or("stop");
                    let code = failed_code(answer);
                    let (status, answer, error) = match answer {
                        Ok(text) => (
                            "done",
                            json!({ "message": { "role": "assistant", "content": text },
                                    "finish_reason": finish,
                                    "usage": { "prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30 } }),
                            Value::Null,
                        ),
                        Err(why) => ("failed", Value::Null, json!(why)),
                    };
                    return Ok(json!({ "requestId": id, "model": model, "status": status,
                                      "answer": answer, "error": error, "code": code,
                                      "createdAt": "0", "action": null }));
                }
                if let Some((_, r)) = e.queued.iter().find(|(q, _)| *q == id) {
                    return Ok(
                        json!({ "requestId": id, "model": r["model"], "status": "pending",
                                      "answer": null, "error": null, "createdAt": "0", "action": null }),
                    );
                }
                Err(json!({ "code": "NoSuchRequest", "fields": { "requestId": id } }))
            }
            "forget" => {
                let id = id();
                e.answers.remove(&id);
                e.forgotten.push(id);
                Ok(Value::Null)
            }
            "setModelsFromUnit" => {
                let models: Vec<String> = serde_json::from_value(args["models"].clone())
                    .map_err(|err| bad(&err.to_string()))?;
                e.model_sets.push(models.clone());
                e.models = models;
                Ok(Value::Null)
            }
            other => Err(json!({ "code": "UnknownMethod", "fields": { "method": other } })),
        }
    }

    /// Answers every queued request with `model(request)` and tells Sylence,
    /// as Private Inference does when an answer lands: the callback, then the
    /// actions it starts. Their results.
    pub fn land(
        &self,
        t: &mut TestApp,
        model: impl Fn(&Value) -> Answer,
    ) -> Vec<Result<Value, calimero_sdk::testing::Failure>> {
        self.land_where(t, |_| true, model)
    }

    /// [`FakeInference::land`], for the queued requests `pick` takes only.
    pub fn land_where(
        &self,
        t: &mut TestApp,
        pick: impl Fn(&Value) -> bool,
        model: impl Fn(&Value) -> Answer,
    ) -> Vec<Result<Value, calimero_sdk::testing::Failure>> {
        for (id, callback) in self.answer_where(pick, model) {
            assert_eq!(callback, "aiAnswered", "Sylence names its callback");
            t.deliver(INFERENCE, &callback, serde_json::json!({ "requestId": id }))
                .unwrap_or_else(|e| panic!("callback {id}: {e:?}"));
        }
        t.run_started_actions()
    }

    /// Answers the queued requests `pick` takes without telling Sylence: their ids and callbacks.
    pub fn answer_where(
        &self,
        pick: impl Fn(&Value) -> bool,
        model: impl Fn(&Value) -> Answer,
    ) -> Vec<(String, String)> {
        let mut e = self.lock();
        let (picked, kept) = std::mem::take(&mut e.queued)
            .into_iter()
            .partition::<Vec<_>, _>(|(_, request)| pick(request));
        e.queued = kept;
        picked
            .into_iter()
            .map(|(id, request)| {
                let callback = request["callback"].as_str().unwrap_or_default().to_owned();
                let name = request["model"].as_str().unwrap_or_default().to_owned();
                e.answers.insert(id.clone(), (name, model(&request)));
                (id, callback)
            })
            .collect()
    }

    /// The id the next request taken is given.
    pub fn next_id(&self) -> String {
        format!("req-{}", self.lock().next + 1)
    }
}

/// A `CloudAi` refusal's code and whether it is fatal.
pub fn cloud_ai(failure: &Failure) -> (String, bool) {
    match failure {
        Failure::App { code, fields } if code == "CloudAi" => (
            fields["code"].as_str().unwrap_or_default().to_owned(),
            fields["fatal"].as_bool().unwrap_or_default(),
        ),
        other => panic!("expected a CloudAi refusal, got {other:?}"),
    }
}

/// An app error as the node reports an action's failure (`ActionFailed.reason`): `{ code, fields }`.
pub fn node_reason(failure: &Failure) -> String {
    match failure {
        Failure::App { code, fields } => {
            serde_json::json!({ "code": code, "fields": fields }).to_string()
        }
        other => panic!("expected an app error, got {other:?}"),
    }
}

fn bad(reason: &str) -> Value {
    serde_json::json!({ "code": "BadMessage", "fields": { "reason": reason } })
}

/// The instructions of a chat request (its system message).
pub fn instructions(request: &Value) -> &str {
    request["messages"][0]["content"]
        .as_str()
        .unwrap_or_default()
}

/// The `AiFailed` events `account` was told.
pub fn ai_failures(t: &TestApp, account: &str) -> Vec<Value> {
    t.events_for(account)
        .into_iter()
        .filter(|(name, _)| name == "AiFailed")
        .map(|(_, data)| data)
        .collect()
}

/// Whether any stored value holds `needle`.
pub fn stored_has(t: &TestApp, needle: &str) -> bool {
    stored_values(t)
        .iter()
        .any(|v| v.windows(needle.len()).any(|w| w == needle.as_bytes()))
}

/// The action keys (`a.` and 32 hex characters) stored in any key or value.
pub fn stored_action_keys(t: &TestApp) -> Vec<String> {
    let state = t.export_state();
    let mut keys: Vec<String> = state
        .windows(34)
        .filter(|w| w.starts_with(b"a.") && w[2..].iter().all(u8::is_ascii_hexdigit))
        .map(|w| String::from_utf8_lossy(w).into_owned())
        .collect();
    keys.sort();
    keys.dedup();
    keys
}

/// The stored values, from `export_state`'s CBOR map of byte strings.
pub fn stored_values(t: &TestApp) -> Vec<Vec<u8>> {
    fn head(b: &[u8], i: &mut usize) -> (u8, usize) {
        let first = b[*i];
        *i += 1;
        let width = match first & 0x1f {
            n @ 0..=23 => return (first >> 5, usize::from(n)),
            24 => 1,
            25 => 2,
            26 => 4,
            27 => 8,
            other => panic!("indefinite CBOR length {other}"),
        };
        let n = b[*i..*i + width]
            .iter()
            .fold(0usize, |acc, x| (acc << 8) | usize::from(*x));
        *i += width;
        (first >> 5, n)
    }
    fn bytes<'a>(b: &'a [u8], i: &mut usize) -> &'a [u8] {
        let (major, n) = head(b, i);
        assert_eq!(major, 2, "a byte string");
        *i += n;
        &b[*i - n..*i]
    }
    let state = t.export_state();
    let mut i = 0;
    let (major, n) = head(&state, &mut i);
    assert_eq!(major, 5, "a map");
    (0..n)
        .map(|_| {
            let _key = bytes(&state, &mut i);
            bytes(&state, &mut i).to_vec()
        })
        .collect()
}

/// The app id the harness gives the workspace's Billing member.
pub const BILLING: &str = "billing-app";

/// A price the stand-in's catalog offers: 10 calls, once.
pub const PACK_PRICE: &str = "price_calls_10";

#[derive(Default)]
struct Ledger {
    /// The developer's catalog: billing is set up (`configured`) while it is not empty.
    catalog: Vec<Value>,
    balances: std::collections::BTreeMap<String, i64>,
    /// Held units by key: `(balance, units)`.
    holds: std::collections::BTreeMap<String, (String, i64)>,
    charged: std::collections::BTreeSet<String>,
    grants: std::collections::BTreeSet<String>,
    entitlements: Vec<Value>,
    customer: bool,
    /// Checkout sessions started and not credited, by id, with their price.
    open: std::collections::BTreeMap<String, String>,
    credited: std::collections::BTreeSet<String>,
    /// What the next member call (`checkout`, `confirm`, `portal`, `refresh`) refuses with.
    refuse: Option<Value>,
    /// Every call and view, as `(method, args)`.
    log: Vec<(String, Value)>,
    next: u32,
}

/// A stand-in for the workspace's Billing member that keeps its contract
/// (`com.calimero.billing` 0.1.0, the ABI vendored in `calimero/abi/billing.json`):
/// `hold` takes nothing for a key held (`already`, still held) or charged before
/// (`already`), lets everything through while the catalog is empty (`configured: false`),
/// and refuses `NoCredits` when the balance is short; `spend` and `release` settle a hold
/// once; `grant` grants a reason once; `require` refuses `NotEntitled`; the views answer
/// the account and catalog as Billing does.
#[derive(Clone, Default)]
pub struct FakeBilling {
    inner: std::sync::Arc<std::sync::Mutex<Ledger>>,
}

impl FakeBilling {
    /// Links `t`'s `billing` to the stand-in, with billing not set up yet.
    pub fn install(t: &mut TestApp) -> Self {
        let me = Self::default();
        t.link("billing", Some(BILLING));
        let handler = me.clone();
        t.mock_app(BILLING, move |c: &calimero_sdk::testing::OtherAppCall| {
            handler.answer(&c.method, &c.args)
        });
        me
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Ledger> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The developer connected Stripe and offers a pack: billing is set up.
    pub fn configure(&self) {
        self.lock().catalog = vec![serde_json::json!({
            "priceId": PACK_PRICE, "productName": "10 Cloud AI calls", "description": null,
            "unitAmount": "1400", "currency": "usd", "interval": null, "balance": "calls",
            "units": 10, "entitlement": null, "period": null })];
    }

    pub fn set_balance(&self, balance: &str, units: i64) {
        self.lock().balances.insert(balance.to_owned(), units);
    }

    pub fn balance(&self, balance: &str) -> i64 {
        self.lock().balances.get(balance).copied().unwrap_or(0)
    }

    pub fn entitle(&self, name: &str, status: &str) {
        self.lock()
            .entitlements
            .push(serde_json::json!({ "name": name, "status": status, "until": "1700100000000" }));
    }

    /// The next member call refuses with `code` and `fields`.
    pub fn refuse_next(&self, code: &str, fields: Value) {
        self.lock().refuse = Some(serde_json::json!({ "code": code, "fields": fields }));
    }

    pub fn held(&self, key: &str) -> bool {
        self.lock().holds.contains_key(key)
    }

    pub fn charged(&self, key: &str) -> bool {
        self.lock().charged.contains(key)
    }

    /// The calls of `method` so far, by their arguments.
    pub fn calls(&self, method: &str) -> Vec<Value> {
        self.lock()
            .log
            .iter()
            .filter(|(m, _)| m == method)
            .map(|(_, a)| a.clone())
            .collect()
    }

    fn account(e: &Ledger) -> Value {
        serde_json::json!({
            "balances": e.balances, "entitlements": e.entitlements, "hasCustomer": e.customer,
            "openSessions": e.open.len(), "configured": !e.catalog.is_empty() })
    }

    fn answer(&self, method: &str, args: &Value) -> Result<Value, Value> {
        use serde_json::json;
        let mut e = self.lock();
        e.log.push((method.to_owned(), args.clone()));
        let s = |k: &str| args[k].as_str().unwrap_or_default().to_owned();
        let configured = !e.catalog.is_empty();
        if matches!(
            method,
            "checkout" | "confirm" | "portal" | "refresh" | "refreshCatalog"
        ) {
            if let Some(refusal) = e.refuse.take() {
                return Err(refusal);
            }
        }
        match method {
            "account" => Ok(Self::account(&e)),
            "catalog" | "refreshCatalog" => Ok(json!(e.catalog)),
            "balance" => Ok(json!(e.balances.get(&s("name")).copied().unwrap_or(0))),
            "entitled" => Ok(json!(e
                .entitlements
                .iter()
                .any(|x| x["name"] == args["name"]))),
            "hold" => {
                let (balance, key) = (s("balance"), s("key"));
                let units = args["units"].as_i64().unwrap_or(0);
                // Billing takes a hold of a minute to a day, or its default when none.
                let ttl_ok = args["ttlSecs"]
                    .as_u64()
                    .is_none_or(|t| (60..=86_400).contains(&t));
                if key.is_empty() || key.len() > 128 || units == 0 || !ttl_ok {
                    return Err(json!({ "code": "Invalid", "fields": { "reason": "bad hold" } }));
                }
                if e.holds.contains_key(&key) {
                    return Ok(json!({ "held": true, "already": true }));
                }
                if e.charged.contains(&key) {
                    return Ok(json!({ "held": false, "already": true }));
                }
                if !configured {
                    return Ok(json!({ "held": false, "already": false }));
                }
                let available = e.balances.get(&balance).copied().unwrap_or(0);
                if available < units {
                    return Err(json!({ "code": "NoCredits", "fields": {
                        "balance": balance, "available": available.to_string(), "needed": units.to_string() } }));
                }
                e.balances.insert(balance.clone(), available - units);
                e.holds.insert(key, (balance, units));
                Ok(json!({ "held": true, "already": false }))
            }
            "spend" => {
                let key = s("key");
                Ok(json!(match e.holds.remove(&key) {
                    Some(_) => {
                        e.charged.insert(key);
                        true
                    }
                    None => false,
                }))
            }
            "release" => {
                let key = s("key");
                Ok(json!(match e.holds.remove(&key) {
                    Some((balance, units)) => {
                        *e.balances.entry(balance).or_default() += units;
                        true
                    }
                    None => false,
                }))
            }
            "grant" => {
                let (balance, reason) = (s("balance"), s("reason"));
                let units = args["units"].as_i64().unwrap_or(0);
                if !e.grants.insert(reason) {
                    let now = e.balances.get(&balance).copied().unwrap_or(0);
                    return Ok(json!({ "granted": false, "balance": now.to_string() }));
                }
                let now = e.balances.entry(balance).or_default();
                *now += units;
                Ok(json!({ "granted": true, "balance": now.to_string() }))
            }
            "require" => {
                let name = s("entitlement");
                if !configured || e.entitlements.iter().any(|x| x["name"] == json!(name)) {
                    Ok(Value::Null)
                } else {
                    Err(json!({ "code": "NotEntitled", "fields": { "entitlement": name } }))
                }
            }
            "checkout" => {
                let price = s("priceId");
                if !configured {
                    return Err(
                        json!({ "code": "NotConfigured", "fields": { "reason": "the developer offers no product yet" } }),
                    );
                }
                if !e.catalog.iter().any(|p| p["priceId"] == json!(price)) {
                    return Err(json!({ "code": "UnknownPrice", "fields": { "priceId": price } }));
                }
                e.next += 1;
                let id = format!("cs_test_{}", e.next);
                e.open.insert(id.clone(), price);
                Ok(
                    json!({ "url": format!("https://checkout.stripe.com/c/pay/{id}"), "sessionId": id }),
                )
            }
            "confirm" => {
                let id = s("sessionId");
                let applied = match e.open.remove(&id) {
                    Some(_) if e.credited.insert(id) => {
                        *e.balances.entry("calls".to_owned()).or_default() += 10;
                        e.customer = true;
                        true
                    }
                    _ => false,
                };
                Ok(json!({ "applied": applied, "account": Self::account(&e) }))
            }
            "portal" => {
                if !e.customer {
                    return Err(json!({ "code": "NoCustomer", "fields": {} }));
                }
                Ok(json!({ "url": "https://billing.stripe.com/p/session/test" }))
            }
            "refresh" => Ok(json!({ "checked": "none", "applied": false, "error": null })),
            other => Err(json!({ "code": "UnknownMethod", "fields": { "method": other } })),
        }
    }
}
