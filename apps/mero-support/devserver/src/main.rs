//! A one-process stand-in for a Calimero cluster, for developing the support desk: its app,
//! its agent console and its website widget, without a cluster.
//!
//! It runs the real Mero Support component on the SDK's test harness (`calimero_sdk::testing`,
//! the same wasmtime engine a node uses) and serves the node's routes the desk needs, with the
//! node's request and answer shapes:
//!
//! * `POST /apps/{app}/intents` `{method, args}` and `POST /apps/{app}/views`;
//! * `POST /apps/{app}/methods/{method}` with a byte body (`x-calimero-args`: the args as
//!   base64url JSON), for a method marked `#[app::accepts_body]`;
//! * a view that answers with `app::stream` comes back as its bytes (a node frames them; the
//!   devserver sends them raw), to a visitor only while bytes egress is on (`--no-bytes-egress`);
//! * `GET /apps/{app}/events`, a server-sent event stream of the app's events: a member's, or
//!   for a visitor the events addressed to its key and its own runs' `caller` events, as core
//!   1.0.3 sends them ([Events addressed to visitors](https://calimero-network.github.io/core/protocol/reads/#events-addressed-to-visitors));
//! * presence: `POST /apps/{app}/presence {seq, state, to?}`, `GET /apps/{app}/presence` and
//!   `GET /apps/{app}/presence/stream`, kept in memory with the node's 7 s expiry, never in the
//!   app's log; a visitor publishes `(visitor:<key>, link:<link>)`, which members see, and sees
//!   only the members' entries addressed `to` its key
//!   ([Visitors in presence](https://calimero-network.github.io/core/protocol/presence/#visitors));
//! * `POST /apps/{app}/public-links` (owner or admins) with `maxBodyBytes`, `GET` their list and
//!   `POST /apps/{app}/public-links/{link} {maxBodyBytes}` to change it, and visitors through
//!   them: `Authorization: Bearer vis1.<token>.<key>.<at>.<signature>`, checked as a node checks
//!   it; a visitor's byte body only through a link whose `maxBodyBytes` admits it
//!   ([Bodies from visitors](https://calimero-network.github.io/core/protocol/blobs/#bodies-from-visitors)).
//!
//! It models a cluster on version 1.0.3 for visitors (the release opts in, as `logic/Cargo.toml`
//! does); `--no-visitor-features` models one below it, refusing all of that `409
//! FEATURE_NOT_ACTIVE`, so the widget's fallbacks can be tried too.
//!
//! It also serves `web/` (the agent console at `/console/`, the widget at `/widget/`) and, on a
//! second port, a demo company website that embeds the widget from this origin, with a stand-in
//! for the company's backend that signs its signed-in user for identity verification.
//!
//! What it is not: no attestation, no sealed channel, no replication, no passkeys. An agent names
//! their account in `Authorization: Bearer <account>`. Never expose it beyond loopback.
//!
//! State survives restarts: every call is appended to `<data>/<desk>/journal.jsonl` and replayed.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use calimero_sdk::testing::{Failure, Org, TestApp};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// A call's byte body, as a node takes it.
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;

/// The most a public link's `maxBodyBytes` may be (`system::MAX_PUBLIC_LINK_BODY_BYTES`).
const MAX_PUBLIC_LINK_BODY_BYTES: u64 = 16 * 1024 * 1024;

/// The most visitor keys a member's presence entry is addressed to (`presence::MAX_ADDRESSED`).
const MAX_ADDRESSED: usize = 16;

/// Whether this stands in for a cluster whose version brings 1.0.3's visitor features
/// (`visitorEvents`, `visitorPresence`, `visitorBodies`); off with `--no-visitor-features`.
static VISITOR_FEATURES: AtomicBool = AtomicBool::new(true);

fn visitor_features() -> bool {
    VISITOR_FEATURES.load(Ordering::Relaxed)
}

/// `409 FEATURE_NOT_ACTIVE`, as a node below the cluster version that brings `feature`.
fn not_active(feature: &str) -> (u16, Value) {
    (409, json!({ "status": 409, "error": "FEATURE_NOT_ACTIVE",
                  "message": format!("the cluster version does not bring {feature} yet") }))
}

struct Config {
    listen: String,
    data: PathBuf,
    web: PathBuf,
    repos: Vec<String>,
    admins: Vec<String>,
    members: Vec<String>,
    guests: Vec<String>,
    component: Option<PathBuf>,
    site_listen: String,
    site_dir: PathBuf,
    site_secret: String,
    bytes_egress: bool,
    visitor_features: bool,
}

fn usage() -> ! {
    eprintln!(
        "usage: devserver [--listen 127.0.0.1:7878] [--data .devserver] [--web ../app/dist-devserver] [--desk NAME]...\n\
         \x20                [--admins a,b] [--members c,d] [--guests e] [--component mero_support.wasm]\n\
         \x20                [--site-listen 127.0.0.1:8080] [--site-dir ../demo-site] [--site-secret S]\n\
         \x20                [--no-bytes-egress] [--no-visitor-features]\n\
         \n\
         Accounts: `owner` always; --admins and --members add agents. Agents name theirs in\n\
         `Authorization: Bearer <account>`; website visitors come through public links.\n\
         The demo website on --site-listen embeds the widget and signs its user with --site-secret\n\
         (set the same secret as the desk's identity secret to see verified customers).\n\
         --no-visitor-features stands in for a cluster below version 1.0.3: visitors' events,\n\
         presence and byte bodies, presence `to` and links' `maxBodyBytes` are refused 409."
    );
    std::process::exit(2)
}

fn parse_args() -> Config {
    let here = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut c = Config {
        listen: "127.0.0.1:7878".into(),
        data: PathBuf::from(".devserver"),
        web: here.join("../app/dist-devserver"),
        repos: Vec::new(),
        admins: vec!["ada".into()],
        members: vec!["bob".into(), "cy".into()],
        guests: vec!["gus".into()],
        component: None,
        site_listen: "127.0.0.1:8080".into(),
        site_dir: here.join("../demo-site"),
        site_secret: "demo-identity-secret-0123456789".into(),
        bytes_egress: true,
        visitor_features: true,
    };
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut val = || args.next().unwrap_or_else(|| usage());
        let list = |s: String| s.split(',').filter(|x| !x.is_empty()).map(str::to_owned).collect();
        match a.as_str() {
            "--listen" => c.listen = val(),
            "--data" => c.data = PathBuf::from(val()),
            "--web" => c.web = PathBuf::from(val()),
            "--desk" | "--repo" => c.repos.push(val()),
            "--site-listen" => c.site_listen = val(),
            "--site-dir" => c.site_dir = PathBuf::from(val()),
            "--site-secret" => c.site_secret = val(),
            "--admins" => c.admins = list(val()),
            "--members" => c.members = list(val()),
            "--guests" => c.guests = list(val()),
            "--component" => c.component = Some(PathBuf::from(val())),
            "--no-bytes-egress" => c.bytes_egress = false,
            "--no-visitor-features" => c.visitor_features = false,
            _ => usage(),
        }
    }
    if c.repos.is_empty() {
        c.repos.push("acme".into());
    }
    c
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// ------------------------------------------------------------------------------- the apps

enum Op {
    /// A call or a view; `body` is a call's byte body. The answer: the index, the result, and
    /// the bytes when the view answered with a stream.
    Run { repo: String, account: String, method: String, args: Value, view: bool, body: Option<Vec<u8>>, reply: Sender<RunAnswer> },
    Events { repo: String, account: String, from: usize, reply: Sender<Vec<(String, Value)>> },
    Repos { reply: Sender<Vec<String>> },
    /// A new public link with `terms` (`{label, ratePerMinute, maxBodyBytes}`): its key and token.
    CreateLink { repo: String, account: String, terms: Value, reply: Sender<Result<(String, String), (u16, Value)>> },
    /// The links as `GET /apps/{app}/public-links` lists them (`items`).
    Links { repo: String, account: String, reply: Sender<Result<Vec<Value>, (u16, Value)>> },
    /// `POST /apps/{app}/public-links/{link} {maxBodyBytes}`.
    SetLinkBodies { repo: String, account: String, link: String, max_body_bytes: u64, reply: Sender<Result<(), (u16, Value)>> },
    CreateRepo { name: String, reply: Sender<Result<(), String>> },
    Accounts { reply: Sender<Vec<(String, String)>> },
}

type RunAnswer = Result<(u64, Value, Option<Vec<u8>>), (u16, Value)>;

struct Repo {
    app: TestApp,
    dir: PathBuf,
    index: u64,
    /// The public links by key (the node logs only the key, never a token).
    links: HashMap<String, Link>,
}

/// A public link's terms, as a node keeps them (`LinkGrant`).
#[derive(Clone, Debug, PartialEq)]
struct Link {
    label: Option<String>,
    rate_per_minute: u32,
    /// The largest byte body one visitor's call may send through it; 0: none.
    max_body_bytes: u64,
    created_by: String,
    /// Unix seconds.
    created_at: u64,
}

impl Link {
    /// A link from its journal entry. An entry written before links had terms here has none:
    /// it takes no bodies, as a link made before cluster version 1.0.3 does on a node.
    fn of_entry(e: &Value) -> Self {
        Self {
            label: e["label"].as_str().map(str::to_owned),
            rate_per_minute: e["ratePerMinute"].as_u64().map_or(60, |r| r as u32),
            max_body_bytes: e["maxBodyBytes"].as_u64().unwrap_or(0),
            created_by: e["by"].as_str().unwrap_or("owner").to_owned(),
            created_at: e["now"].as_u64().unwrap_or(0) / 1000,
        }
    }

    /// As `GET /apps/{app}/public-links` shows it (`LinkView`): its key and terms, never a token.
    fn view(&self, key: &str) -> Value {
        json!({
            "link": key, "label": self.label, "expiresAt": null, "expired": false,
            "ratePerMinute": self.rate_per_minute, "maxBodyBytes": self.max_body_bytes,
            "createdBy": self.created_by, "createdAt": self.created_at,
        })
    }
}

/// A link's `maxBodyBytes` as the routes take it: at most 16 MiB, and more than 0 only on a
/// cluster that brings `visitorBodies`.
fn link_body_terms(max_body_bytes: u64, features: bool) -> Result<u64, (u16, Value)> {
    if max_body_bytes > MAX_PUBLIC_LINK_BODY_BYTES {
        return Err((400, json!({ "status": 400, "error": "BAD_REQUEST", "message": "maxBodyBytes is at most 16777216 (16 MiB)" })));
    }
    if max_body_bytes > 0 && !features {
        return Err(not_active("visitorBodies"));
    }
    Ok(max_body_bytes)
}

/// Whether a visitor's byte body of `len` bytes may come through `link`: `403 FORBIDDEN` for a
/// link that takes none, `413` past its `maxBodyBytes`, as a node's `visitor_body_gate` answers.
fn visitor_body_gate(link: Option<&Link>, len: usize, features: bool) -> Result<(), (u16, Value)> {
    if !features {
        return Err(not_active("visitorBodies"));
    }
    let max = link.map_or(0, |l| l.max_body_bytes);
    if max == 0 {
        return Err((403, json!({ "status": 403, "error": "FORBIDDEN", "message": "this public link takes no byte bodies (maxBodyBytes 0)" })));
    }
    if len as u64 > max {
        return Err((413, json!({ "status": 413, "error": "TOO_LARGE", "message": format!("this public link takes byte bodies of at most {max} bytes") })));
    }
    Ok(())
}

impl Repo {
    fn journal(&self, entry: &Value) {
        let mut f = OpenOptions::new().create(true).append(true).open(self.dir.join("journal.jsonl")).expect("journal");
        writeln!(f, "{entry}").expect("journal write");
    }
}

/// Where the demo website's embed settings live.
static EMBED: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// The journal's name for the platform as caller.
const SYSTEM: &str = "__system__";

fn failure(f: Failure) -> (u16, Value) {
    match f {
        Failure::App { code, fields } => (
            422,
            json!({ "status": 422, "error": "APP_ERROR", "message": format!("{code}: {fields}"),
                    "details": { "code": code, "fields": fields } }),
        ),
        Failure::Refused { status, code } => (status, json!({ "status": status, "error": code, "message": code })),
        Failure::Trap(kind) => (422, json!({ "status": 422, "error": "TRAP", "message": format!("{kind:?}") })),
        Failure::ConfirmRequired => (412, json!({ "status": 412, "error": "CONFIRM_REQUIRED", "message": "confirm" })),
        Failure::BadOutput(m) => (500, json!({ "status": 500, "error": "BAD_OUTPUT", "message": m })),
    }
}

fn apps_thread(cfg_data: PathBuf, repos: Vec<String>, org: Org, accounts: Vec<(String, String)>, component: Vec<u8>, egress: bool, rx: Receiver<Op>) {
    let open = |name: &str| -> Repo {
        let name = name.to_owned();
        let dir = cfg_data.join(&name);
        fs::create_dir_all(dir.join("blobs")).expect("data dir");
        let mut repo = Repo { app: TestApp::new(&component, org.clone(), now_ms()), dir, index: 0, links: HashMap::new() };
        // The release declares bytes egress and the owner turned it on (or not: --no-bytes-egress).
        repo.app.set_bytes_egress(egress);
        let journal = repo.dir.join("journal.jsonl");
        if let Ok(f) = fs::File::open(&journal) {
            let mut replayed = 0;
            for line in BufReader::new(f).lines().map_while(Result::ok) {
                let Ok(e) = serde_json::from_str::<Value>(&line) else { continue };
                repo.app.set_time(e["now"].as_u64().unwrap_or(0));
                match e["t"].as_str() {
                    Some("link") => {
                        let _ = repo.links.insert(e["link"].as_str().unwrap_or_default().to_owned(), Link::of_entry(&e));
                    }
                    Some("link-bodies") => {
                        if let Some(l) = repo.links.get_mut(e["link"].as_str().unwrap_or_default()) {
                            l.max_body_bytes = e["maxBodyBytes"].as_u64().unwrap_or(0);
                        }
                    }
                    Some("call") => {
                        let (method, args) = (e["method"].as_str().unwrap_or(""), e["args"].clone());
                        let who = e["as"].as_str().unwrap_or("owner");
                        // A call with a byte body names the body's file on disk by its hash.
                        let body = e["body"].as_str().and_then(|id| fs::read(repo.dir.join("blobs").join(id)).ok());
                        let _ = match (who, visitor_parts(who), body) {
                            (_, Some((link, key)), Some(b)) => repo.app.visitor(link, key).call_with_body(method, args, &b),
                            (_, None, Some(b)) => repo.app.as_(who).call_with_body(method, args, &b),
                            (SYSTEM, _, None) => repo.app.system().call(method, args),
                            (_, Some((link, key)), None) => repo.app.visitor(link, key).call(method, args),
                            (who, None, None) => repo.app.as_(who).call(method, args),
                        };
                    }
                    _ => {}
                }
                repo.index += 1;
                replayed += 1;
            }
            eprintln!("desk {name}: replayed {replayed} journal entries");
        }
        repo
    };
    let mut apps: HashMap<String, Repo> = HashMap::new();
    // The repos named on the command line, and every repo created at runtime before.
    let mut names = repos;
    if let Ok(dirs) = fs::read_dir(&cfg_data) {
        for d in dirs.flatten() {
            if d.path().join("journal.jsonl").is_file() {
                names.push(d.file_name().to_string_lossy().into_owned());
            }
        }
    }
    names.sort();
    names.dedup();
    for name in names {
        let repo = open(&name);
        let _ = apps.insert(name, repo);
    }
    let missing = || (404, json!({ "status": 404, "error": "NOT_FOUND", "message": "no such app" }));

    for op in rx {
        match op {
            Op::Run { repo, account, method, args, view, body, reply } => {
                let Some(r) = apps.get_mut(&repo) else { let _ = reply.send(Err(missing())); continue };
                let now = now_ms();
                r.app.set_time(now);
                let visitor = visitor_parts(&account).map(|(l, k)| (l.to_owned(), k.to_owned()));
                if let Some((link, _)) = &visitor {
                    if !r.links.contains_key(link) {
                        let _ = reply.send(Err((401, json!({ "status": 401, "error": "UNAUTHENTICATED", "message": "no such public link" }))));
                        continue;
                    }
                    // A visitor's byte body: only through a link whose owner allowed it.
                    if let Some(b) = &body {
                        if let Err(refused) = visitor_body_gate(r.links.get(link), b.len(), visitor_features()) {
                            let _ = reply.send(Err(refused));
                            continue;
                        }
                    }
                }
                let out = if view {
                    match &visitor {
                        Some((l, k)) => r.app.visitor(l, k).view(&method, args),
                        None => r.app.as_(&account).view(&method, args),
                    }
                    // A view that answered with `app::stream`: its bytes.
                    .map(|v| (r.index, v, r.app.last_stream_bytes()))
                    .map_err(failure)
                } else {
                    let ran = match (&visitor, &body) {
                        (Some((l, k)), Some(b)) => r.app.visitor(l, k).call_with_body(&method, args.clone(), b),
                        (Some((l, k)), None) => r.app.visitor(l, k).call(&method, args.clone()),
                        (None, Some(b)) => r.app.as_(&account).call_with_body(&method, args.clone(), b),
                        (None, None) => r.app.as_(&account).call(&method, args.clone()),
                    };
                    match ran {
                        Ok(v) => {
                            r.index += 1;
                            let mut entry = json!({ "t": "call", "as": account, "method": method, "args": args, "now": now });
                            if let Some(b) = &body {
                                let id = hex(&Sha256::digest(b));
                                let path = r.dir.join("blobs").join(&id);
                                if !path.exists() {
                                    fs::write(&path, b).expect("body write");
                                }
                                entry["body"] = json!(id);
                            }
                            r.journal(&entry);
                            Ok((r.index, v, None))
                        }
                        Err(f) => Err(failure(f)),
                    }
                };
                let _ = reply.send(out);
            }
            Op::CreateLink { repo, account, terms, reply } => {
                let Some(r) = apps.get_mut(&repo) else { let _ = reply.send(Err(missing())); continue };
                // As on a node: whoever may change the instance's access (here: the owner and admins).
                if !manages(&accounts, &account) {
                    let _ = reply.send(Err((403, json!({ "status": 403, "error": "FORBIDDEN", "message": "only the owner or an admin makes public links" }))));
                    continue;
                }
                let max_body_bytes = match link_body_terms(terms["maxBodyBytes"].as_u64().unwrap_or(0), visitor_features()) {
                    Ok(n) => n,
                    Err(refused) => { let _ = reply.send(Err(refused)); continue }
                };
                let rate = terms["ratePerMinute"].as_u64().unwrap_or(60);
                if !(1..=600).contains(&rate) {
                    let _ = reply.send(Err((400, json!({ "status": 400, "error": "BAD_REQUEST", "message": "ratePerMinute is 1 to 600" }))));
                    continue;
                }
                let token = new_token();
                let link = public_link_key(&token);
                let entry = json!({ "t": "link", "link": link, "label": terms["label"].as_str(), "ratePerMinute": rate,
                                    "maxBodyBytes": max_body_bytes, "by": account, "now": now_ms() });
                let _ = r.links.insert(link.clone(), Link::of_entry(&entry));
                r.index += 1;
                r.journal(&entry);
                let _ = reply.send(Ok((link, token)));
            }
            Op::Links { repo, account, reply } => {
                let Some(r) = apps.get(&repo) else { let _ = reply.send(Err(missing())); continue };
                // A node lists them to whoever may change the instance's access; to anyone else
                // the instance is not there.
                if !manages(&accounts, &account) {
                    let _ = reply.send(Err(missing()));
                    continue;
                }
                let mut keys: Vec<&String> = r.links.keys().collect();
                keys.sort();
                let _ = reply.send(Ok(keys.into_iter().map(|k| r.links[k].view(k)).collect()));
            }
            Op::SetLinkBodies { repo, account, link, max_body_bytes, reply } => {
                let Some(r) = apps.get_mut(&repo) else { let _ = reply.send(Err(missing())); continue };
                let gone = (404, json!({ "status": 404, "error": "NOT_FOUND", "message": "this public link was revoked or never existed" }));
                let out = if !r.links.contains_key(&link) {
                    Err(gone)
                } else if !manages(&accounts, &account) {
                    Err((403, json!({ "status": 403, "error": "FORBIDDEN",
                                      "message": "only whoever may change the instance's access sets what its public links take" })))
                } else if max_body_bytes > MAX_PUBLIC_LINK_BODY_BYTES {
                    link_body_terms(max_body_bytes, true).map(|_| ())
                } else if !visitor_features() {
                    // A node refuses the route below the version, whatever the amount.
                    Err(not_active("visitorBodies"))
                } else {
                    if let Some(l) = r.links.get_mut(&link) {
                        l.max_body_bytes = max_body_bytes;
                    }
                    r.index += 1;
                    r.journal(&json!({ "t": "link-bodies", "link": link, "maxBodyBytes": max_body_bytes, "by": account, "now": now_ms() }));
                    Ok(())
                };
                let _ = reply.send(out);
            }
            Op::Events { repo, account, from, reply } => {
                let events = apps
                    .get(&repo)
                    .map(|r| match visitor_parts(&account) {
                        // A visitor hears what is addressed to its key and its own runs' `caller` events.
                        Some((_, key)) => r.app.events_for_visitor(key),
                        None => r.app.events_for(&account),
                    })
                    .unwrap_or_default();
                let _ = reply.send(events.into_iter().skip(from).collect());
            }
            Op::Repos { reply } => {
                let mut names: Vec<_> = apps.keys().cloned().collect();
                names.sort();
                let _ = reply.send(names);
            }
            Op::CreateRepo { name, reply } => {
                let ok = !name.is_empty()
                    && name.len() <= 64
                    && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_' || b == b'.')
                    && !name.starts_with('.');
                let out = if !ok {
                    Err("a desk name is 1 to 64 of a-z, 0-9, '-', '_' and '.'".to_owned())
                } else if let std::collections::hash_map::Entry::Vacant(slot) = apps.entry(name.clone()) {
                    let repo = open(&name);
                    // A repo with no journal entry yet would not be found again after a restart.
                    if !repo.dir.join("journal.jsonl").exists() {
                        repo.journal(&json!({ "t": "created", "now": now_ms() }));
                    }
                    let _ = slot.insert(repo);
                    Ok(())
                } else {
                    Err(format!("{name} exists"))
                };
                let _ = reply.send(out);
            }
            Op::Accounts { reply } => {
                let _ = reply.send(accounts.clone());
            }
        }
    }
}

/// Whether `account` may change an instance's access: here, the owner and the admins.
fn manages(accounts: &[(String, String)], account: &str) -> bool {
    accounts.iter().any(|(a, role)| a == account && (role == "owner" || role == "admin"))
}

// ------------------------------------------------------------------------------- HTTP
//
// A minimal HTTP/1.1 server on the standard library: one thread per connection, one request
// per connection (`Connection: close`). Enough for a local dev server, and it lets the event
// stream flush each event as it happens.

struct HttpRequest {
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

struct HttpResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpResponse {
    fn new(status: u16, content_type: &str, body: Vec<u8>) -> Self {
        Self { status, headers: vec![("Content-Type".into(), content_type.into())], body }
    }

    fn with_header(mut self, k: &str, v: &str) -> Self {
        self.headers.push((k.into(), v.into()));
        self
    }
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        412 => "Precondition Failed",
        413 => "Payload Too Large",
        422 => "Unprocessable Entity",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "",
    }
}

fn write_head(out: &mut TcpStream, status: u16, headers: &[(String, String)], length: Option<usize>) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {status} {}\r\nConnection: close\r\n", reason(status));
    for (k, v) in headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    if let Some(n) = length {
        head.push_str(&format!("Content-Length: {n}\r\n"));
    }
    head.push_str("\r\n");
    out.write_all(head.as_bytes())
}

fn send(out: &mut TcpStream, r: HttpResponse) {
    let _ = write_head(out, r.status, &r.headers, Some(r.body.len())).and_then(|()| out.write_all(&r.body));
    let _ = out.flush();
}

/// Reads one request; `Err` with a response when it is refused before its body is read.
fn read_request(stream: &mut TcpStream) -> Result<HttpRequest, Option<HttpResponse>> {
    let mut reader = BufReader::new(stream.try_clone().map_err(|_| None)?);
    let mut line = String::new();
    if reader.read_line(&mut line).map_err(|_| None)? == 0 {
        return Err(None);
    }
    let mut parts = line.split_whitespace();
    let (Some(method), Some(url)) = (parts.next(), parts.next()) else {
        return Err(Some(error(400, "BAD_REQUEST", "bad request line")));
    };
    let (method, url) = (method.to_owned(), url.to_owned());
    let mut headers = Vec::new();
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h).map_err(|_| None)? == 0 {
            break;
        }
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            headers.push((k.trim().to_owned(), v.trim().to_owned()));
        }
        if headers.len() > 100 {
            return Err(Some(error(400, "BAD_REQUEST", "too many headers")));
        }
    }
    let req = HttpRequest { method, url, headers, body: Vec::new() };
    let length: usize = req.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if length > MAX_BODY_BYTES {
        return Err(Some(error(413, "TOO_LARGE", "a call's byte body is at most 16 MiB")));
    }
    if req.header("Expect").is_some_and(|v| v.eq_ignore_ascii_case("100-continue")) {
        let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).map_err(|_| None)?;
    Ok(HttpRequest { body, ..req })
}

fn json_response(status: u16, body: &Value) -> HttpResponse {
    HttpResponse::new(status, "application/json", body.to_string().into_bytes())
}

fn error(status: u16, code: &str, message: &str) -> HttpResponse {
    json_response(status, &json!({ "status": status, "error": code, "message": message }))
}

fn account_of(req: &HttpRequest) -> Option<String> {
    let header = req
        .header("Authorization")
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    // EventSource cannot send headers: the event stream also takes `?as=<account>`.
    header.or_else(|| {
        let (path, query) = req.url.split_once('?')?;
        if !path.ends_with("/events") && !path.ends_with("/presence/stream") {
            return None;
        }
        query.split('&').find_map(|kv| kv.strip_prefix("as=")).map(str::to_owned).filter(|s| !s.is_empty())
    })
}

/// A server-sent event stream: the app's events for the account (for a visitor, those addressed
/// to its key), polled every 300 ms, each as a node frames it: `event: <name>`, `data: <JSON>`.
fn stream_events(out: &mut TcpStream, tx: &Sender<Op>, repo: String, account: String) {
    let headers = vec![
        ("Content-Type".to_owned(), "text/event-stream".to_owned()),
        ("Cache-Control".to_owned(), "no-cache".to_owned()),
    ];
    if write_head(out, 200, &headers, None).and_then(|()| out.write_all(b": stream open\n\n")).and_then(|()| out.flush()).is_err() {
        return;
    }
    // Start after what already happened: a client that opens the stream wants what comes next.
    let mut sent = {
        let (reply, rx) = mpsc::channel();
        let _ = tx.send(Op::Events { repo: repo.clone(), account: account.clone(), from: 0, reply });
        rx.recv().map(|e| e.len()).unwrap_or(0)
    };
    let mut idle = 0u32;
    loop {
        let (reply, rx) = mpsc::channel();
        if tx.send(Op::Events { repo: repo.clone(), account: account.clone(), from: sent, reply }).is_err() {
            return;
        }
        let Ok(events) = rx.recv() else { return };
        let mut buf = String::new();
        for (name, data) in events {
            sent += 1;
            buf.push_str(&format!("event: {name}\nid: {sent}\ndata: {data}\n\n"));
        }
        idle = if buf.is_empty() { idle + 1 } else { 0 };
        if idle > 0 && idle.is_multiple_of(50) {
            buf.push_str(": keep-alive\n\n");
        }
        if !buf.is_empty() && out.write_all(buf.as_bytes()).and_then(|()| out.flush()).is_err() {
            return;
        }
        thread::sleep(Duration::from_millis(300));
    }
}

/// One author's presence entry, as a node keeps it (`presence::Slot`).
#[derive(Clone, Debug)]
struct Slot {
    seq: u64,
    /// Hex; `None`: retracted.
    state: Option<String>,
    /// Last heard, ms.
    at: u64,
    /// The visitor keys a member's entry is addressed to.
    to: Vec<String>,
    /// Its author is a public link's visitor.
    visitor: bool,
}

/// Presence: (desk, account, device) -> its entry.
type PresenceTable = HashMap<(String, String, String), Slot>;
static PRESENCE: std::sync::LazyLock<std::sync::Mutex<PresenceTable>> = std::sync::LazyLock::new(Default::default);
const PRESENCE_TTL_MS: u64 = 7_000;

/// Whether a reader sees an entry: a member (`None`) every one, a visitor (its key) only the
/// members' entries addressed to it (`presence::Slot::seen_by`).
fn sees(viewer: Option<&str>, author_is_visitor: bool, to: &[String]) -> bool {
    match viewer {
        None => true,
        Some(key) => !author_is_visitor && to.iter().any(|k| k == key),
    }
}

/// The visitor keys an update addresses, checked as a node checks them: none from a visitor
/// (`400`), at most [`MAX_ADDRESSED`] distinct keys of 64 lowercase hex (`400`), and only on a
/// cluster that brings `visitorPresence` (`409`).
fn addressed(visitor: bool, mut to: Vec<String>, features: bool) -> Result<Vec<String>, (u16, Value)> {
    if to.is_empty() {
        return Ok(to);
    }
    let bad = |m: String| (400, json!({ "status": 400, "error": "BAD_REQUEST", "message": m }));
    if visitor {
        return Err(bad("a visitor's presence is addressed to no one: members see it".into()));
    }
    to.sort_unstable();
    to.dedup();
    if to.len() > MAX_ADDRESSED || !to.iter().all(|k| k.len() == 64 && k.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))) {
        return Err(bad(format!("to is at most {MAX_ADDRESSED} visitor keys, each 64 lowercase hex")));
    }
    if !features {
        return Err(not_active("visitorPresence"));
    }
    Ok(to)
}

/// The present entries of `repo` that `viewer` sees, expired ones dropped: (account, device) -> state.
fn present(repo: &str, viewer: Option<&str>) -> HashMap<(String, String), String> {
    let mut table = PRESENCE.lock().expect("presence");
    let now = now_ms();
    table.retain(|_, slot| now.saturating_sub(slot.at) <= PRESENCE_TTL_MS);
    table
        .iter()
        .filter(|((r, _, _), slot)| r == repo && sees(viewer, slot.visitor, &slot.to))
        .filter_map(|((_, a, d), slot)| slot.state.clone().map(|s| ((a.clone(), d.clone()), s)))
        .collect()
}

/// A presence entry on the wire (`PresenceDiff`): `{account, device, state}`, `state: null` once gone.
fn presence_entry(author: &(String, String), state: Option<&String>) -> Value {
    json!({ "account": author.0, "device": author.1, "state": state })
}

/// `GET /apps/{app}/presence/stream`: a `snapshot`, then a `presence` event per change, as a
/// node sends them, each as `viewer` may see it: an entry that stops being addressed to a
/// visitor reaches it as its author leaving.
fn stream_presence(out: &mut TcpStream, repo: String, viewer: Option<String>) {
    let headers = vec![("Content-Type".to_owned(), "text/event-stream".to_owned()), ("Cache-Control".to_owned(), "no-cache".to_owned())];
    if write_head(out, 200, &headers, None).is_err() {
        return;
    }
    let viewer = viewer.as_deref();
    let mut seen = present(&repo, viewer);
    let snapshot: Vec<Value> = seen.iter().map(|(a, s)| presence_entry(a, Some(s))).collect();
    if out.write_all(format!("event: snapshot\ndata: {}\n\n", json!(snapshot)).as_bytes()).and_then(|()| out.flush()).is_err() {
        return;
    }
    let mut idle = 0u32;
    loop {
        thread::sleep(Duration::from_millis(250));
        let now = present(&repo, viewer);
        let mut buf = String::new();
        for (a, s) in &now {
            if seen.get(a) != Some(s) {
                buf.push_str(&format!("event: presence\ndata: {}\n\n", presence_entry(a, Some(s))));
            }
        }
        for a in seen.keys().filter(|a| !now.contains_key(*a)) {
            buf.push_str(&format!("event: presence\ndata: {}\n\n", presence_entry(a, None)));
        }
        seen = now;
        idle = if buf.is_empty() { idle + 1 } else { 0 };
        if idle > 0 && idle.is_multiple_of(60) {
            buf.push_str(": keep-alive\n\n");
        }
        if !buf.is_empty() && out.write_all(buf.as_bytes()).and_then(|()| out.flush()).is_err() {
            return;
        }
    }
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("json") => "application/json",
        Some("webmanifest") => "application/manifest+json",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn handle(mut stream: TcpStream, tx: Sender<Op>, web: PathBuf) {
    let req = match read_request(&mut stream) {
        Ok(r) => r,
        Err(Some(resp)) => return send(&mut stream, resp),
        Err(None) => return,
    };
    let path = req.url.split('?').next().unwrap_or("").to_owned();
    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();

    // The web UI.
    if req.method == "GET" && (parts.is_empty() || (parts[0] != "apps" && parts[0] != "dev")) {
        return send(&mut stream, static_file(&web, &parts));
    }

    if parts.first() == Some(&"dev") {
        let body = match parts.get(1) {
            Some(&"embed") if req.method == "POST" => {
                // What the demo website embeds: `{ desk, link }` (scripts/seed-demo.sh sets it).
                let Ok(mut v) = serde_json::from_slice::<Value>(&req.body) else {
                    return send(&mut stream, error(400, "BAD_REQUEST", "body is not JSON"));
                };
                v["server"] = json!(format!("http://{}", req.header("Host").unwrap_or("127.0.0.1:7878")));
                if let Some(path) = EMBED.get() {
                    let _ = fs::write(path, v.to_string());
                }
                return send(&mut stream, json_response(200, &v));
            }
            Some(&"repos" | &"desks") if req.method == "POST" => {
                let name = serde_json::from_slice::<Value>(&req.body).ok().and_then(|v| v["name"].as_str().map(str::to_owned)).unwrap_or_default();
                let (reply, rx) = mpsc::channel();
                let _ = tx.send(Op::CreateRepo { name: name.clone(), reply });
                return send(&mut stream, match rx.recv() {
                    Ok(Ok(())) => json_response(200, &json!({ "name": name })),
                    Ok(Err(m)) => error(400, "BAD_REQUEST", &m),
                    Err(_) => error(503, "UNAVAILABLE", "server stopping"),
                });
            }
            Some(&"repos" | &"desks") => {
                let (reply, rx) = mpsc::channel();
                let _ = tx.send(Op::Repos { reply });
                let desks = rx.recv().unwrap_or_default();
                json!({ "desks": desks, "repos": desks })
            }
            Some(&"accounts") => {
                let (reply, rx) = mpsc::channel();
                let _ = tx.send(Op::Accounts { reply });
                let list: Vec<Value> =
                    rx.recv().unwrap_or_default().into_iter().map(|(a, role)| json!({ "account": a, "role": role })).collect();
                json!({ "accounts": list })
            }
            _ => return send(&mut stream, error(404, "NOT_FOUND", "unknown route")),
        };
        return send(&mut stream, json_response(200, &body));
    }

    let Some(account) = account_of(&req) else {
        return send(&mut stream, error(401, "UNAUTHENTICATED", "send Authorization: Bearer <account>"));
    };
    // A visitor through a public link: `Bearer vis1.<token>.<key>.<at>.<signature>`, checked as
    // a node checks it; it may only call and view (the app admits it to its public methods).
    let account = if let Some(cred) = account.strip_prefix("vis1.") {
        match check_visitor(cred) {
            Ok((link, key)) => {
                let call = parts.len() == 3 && (parts[2] == "intents" || parts[2] == "views");
                let body_call = parts.len() == 4 && parts[2] == "methods";
                // Core 1.0.3's: the events addressed to it, and presence.
                let live = (parts.len() == 3 && (parts[2] == "events" || parts[2] == "presence"))
                    || (parts.len() == 4 && parts[2] == "presence" && parts[3] == "stream");
                if !(parts.first() == Some(&"apps") && (call || body_call || live)) {
                    return send(&mut stream, error(403, "VISITOR_ONLY", "a visitor may only call an app's public methods"));
                }
                if live && !visitor_features() {
                    let feature = if parts[2] == "events" { "visitorEvents" } else { "visitorPresence" };
                    let (status, body) = not_active(feature);
                    return send(&mut stream, json_response(status, &body));
                }
                format!("vis:{link}:{key}")
            }
            Err(m) => return send(&mut stream, error(401, "UNAUTHENTICATED", m)),
        }
    } else {
        account
    };
    if parts.len() >= 3 && parts[0] == "apps" && parts[2] == "public-links" {
        let terms = if req.body.is_empty() { Ok(json!({})) } else { serde_json::from_slice::<Value>(&req.body) };
        let Ok(terms) = terms else {
            return send(&mut stream, error(400, "BAD_REQUEST", "body is not JSON"));
        };
        let answer = |r: Result<Value, (u16, Value)>| match r {
            Ok(v) => json_response(200, &v),
            Err((status, body)) => json_response(status, &body),
        };
        let stopping = || (503, json!({ "status": 503, "error": "UNAVAILABLE", "message": "server stopping" }));
        let repo = parts[1].to_owned();
        return send(&mut stream, match (req.method.as_str(), parts.get(3)) {
            ("POST", None) => {
                let (reply, rx) = mpsc::channel();
                let _ = tx.send(Op::CreateLink { repo, account, terms, reply });
                answer(rx.recv().unwrap_or_else(|_| Err(stopping())).map(|(link, token)| json!({ "link": link, "token": token })))
            }
            ("GET", None) => {
                let (reply, rx) = mpsc::channel();
                let _ = tx.send(Op::Links { repo, account, reply });
                answer(rx.recv().unwrap_or_else(|_| Err(stopping())).map(|items| json!({ "items": items, "next": null })))
            }
            // A link's allowance of visitors' byte bodies (`SetPublicLinkBodies`); a node asks
            // for the manager's passkey first (`412`), the devserver has none to ask for.
            ("POST", Some(link)) => {
                let Some(max_body_bytes) = terms["maxBodyBytes"].as_u64() else {
                    return send(&mut stream, error(400, "BAD_REQUEST", "maxBodyBytes is a number of bytes"));
                };
                let (reply, rx) = mpsc::channel();
                let _ = tx.send(Op::SetLinkBodies { repo, account, link: (*link).to_owned(), max_body_bytes, reply });
                answer(rx.recv().unwrap_or_else(|_| Err(stopping())).map(|()| json!({})))
            }
            _ => error(404, "NOT_FOUND", "unknown route"),
        });
    }
    if parts.len() < 3 || parts[0] != "apps" {
        return send(&mut stream, error(404, "NOT_FOUND", "unknown route"));
    }
    let repo = parts[1].to_owned();

    let run = |method: String, args: Value, view: bool, body: Option<Vec<u8>>| -> HttpResponse {
        let (reply, rx) = mpsc::channel();
        let _ = tx.send(Op::Run { repo: repo.clone(), account: account.clone(), method, args, view, body, reply });
        match rx.recv() {
            // A streamed view's bytes go out as they are (a node frames them for its clients).
            Ok(Ok((_, _, Some(bytes)))) => HttpResponse::new(200, "application/octet-stream", bytes),
            Ok(Ok((index, result, None))) => {
                let mut out = json!({ "index": index, "result": result, "receipt": null });
                if !view {
                    out["events"] = json!([]);
                }
                json_response(200, &out)
            }
            Ok(Err((status, body))) => json_response(status, &body),
            Err(_) => error(503, "UNAVAILABLE", "server stopping"),
        }
    };
    let resp = match (req.method.as_str(), parts[2], parts.get(3)) {
        ("POST", "intents" | "views", None) => {
            let Ok(v) = serde_json::from_slice::<Value>(&req.body) else {
                return send(&mut stream, error(400, "BAD_REQUEST", "body is not JSON"));
            };
            let Some(m) = v["method"].as_str() else {
                return send(&mut stream, error(400, "BAD_REQUEST", "missing method"));
            };
            let args = if v["args"].is_null() { json!({}) } else { v["args"].clone() };
            run(m.to_owned(), args, parts[2] == "views", None)
        }
        // A call with a byte body, as a node takes one: the args as base64url JSON in a header.
        ("POST", "methods", Some(method)) => {
            let args = match req.header("x-calimero-args") {
                None => json!({}),
                Some(h) => match unb64url(h).and_then(|j| serde_json::from_slice::<Value>(&j).ok()) {
                    Some(v) => v,
                    None => return send(&mut stream, error(400, "BAD_ARGS_HEADER", "the args header is not base64url JSON")),
                },
            };
            run((*method).to_owned(), args, false, Some(req.body.clone()))
        }
        ("GET", "events", None) => return stream_events(&mut stream, &tx, repo, account),
        // Presence, as a node keeps it: in memory, per (account, device), newest `seq` wins, gone
        // 7 s after its last heartbeat. A development account has one device; a visitor is
        // `(visitor:<key>, link:<link>)`.
        ("POST", "presence", None) => {
            let Ok(v) = serde_json::from_slice::<Value>(&req.body) else {
                return send(&mut stream, error(400, "BAD_REQUEST", "body is not JSON"));
            };
            let seq = v["seq"].as_u64().unwrap_or(0);
            let state = v["state"].as_str().map(str::to_owned);
            if state.as_ref().is_some_and(|s| s.len() > 8192 || s.len() % 2 == 1 || !s.bytes().all(|b| b.is_ascii_hexdigit())) {
                return send(&mut stream, error(400, "BAD_STATE", "state is hex, at most 4 KiB of bytes"));
            }
            let to: Vec<String> = match &v["to"] {
                Value::Null => Vec::new(),
                Value::Array(keys) if keys.iter().all(Value::is_string) => keys.iter().filter_map(|k| k.as_str().map(str::to_owned)).collect(),
                _ => return send(&mut stream, error(400, "BAD_REQUEST", "to is a list of visitor keys")),
            };
            let (author, device, visitor) = match visitor_parts(&account) {
                Some((link, key)) => (format!("visitor:{key}"), format!("link:{link}"), true),
                None => (account.clone(), account.clone(), false),
            };
            let to = match addressed(visitor, to, visitor_features()) {
                Ok(to) => to,
                Err((status, body)) => return send(&mut stream, json_response(status, &body)),
            };
            let mut table = PRESENCE.lock().expect("presence");
            let slot = table.entry((repo, author, device)).or_insert(Slot { seq: 0, state: None, at: now_ms(), to: Vec::new(), visitor });
            if seq >= slot.seq {
                *slot = Slot { seq, state, at: now_ms(), to, visitor };
            }
            json_response(200, &json!({}))
        }
        ("GET", "presence", None) => {
            let viewer = visitor_parts(&account).map(|(_, key)| key);
            let list: Vec<Value> = present(&repo, viewer).iter().map(|(a, s)| presence_entry(a, Some(s))).collect();
            json_response(200, &json!({ "present": list }))
        }
        ("GET", "presence", Some(&"stream")) => {
            let viewer = visitor_parts(&account).map(|(_, key)| key.to_owned());
            return stream_presence(&mut stream, repo, viewer);
        }
        _ => error(404, "NOT_FOUND", "unknown route"),
    };
    send(&mut stream, resp);
}

fn main() {
    let cfg = parse_args();
    let component = match &cfg.component {
        Some(p) => fs::read(p).unwrap_or_else(|e| panic!("{}: {e}", p.display())),
        None => {
            let app = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../logic");
            let target = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/guest");
            eprintln!("building the Mero Support component from {} ...", app.display());
            calimero_app_build::build_component(&app, &target)
                .unwrap_or_else(|e| panic!("build {}: {e}", app.display()))
                .component
        }
    };
    VISITOR_FEATURES.store(cfg.visitor_features, Ordering::Relaxed);
    let org = Org::new().admins(cfg.admins.clone()).members(cfg.members.clone()).guests(cfg.guests.clone());
    let mut accounts = vec![("owner".to_owned(), "owner".to_owned())];
    accounts.extend(cfg.admins.iter().map(|a| (a.clone(), "admin".to_owned())));
    accounts.extend(cfg.members.iter().map(|a| (a.clone(), "member".to_owned())));
    accounts.extend(cfg.guests.iter().map(|a| (a.clone(), "guest".to_owned())));

    let (tx, rx) = mpsc::channel();
    let (data, repos) = (cfg.data.clone(), cfg.repos.clone());
    let egress = cfg.bytes_egress;
    let _apps = thread::spawn(move || apps_thread(data, repos, org, accounts, component, egress, rx));
    let (site, site_dir, secret, desk_origin) = (cfg.site_listen.clone(), cfg.site_dir.clone(), cfg.site_secret.clone(), format!("http://{}", cfg.listen));
    let embed = cfg.data.join("site-embed.json");
    let _ = EMBED.set(embed.clone());
    let _site = thread::spawn(move || serve_site(&site, site_dir, secret, desk_origin, embed));

    let listener = TcpListener::bind(&cfg.listen).unwrap_or_else(|e| panic!("listen on {}: {e}", cfg.listen));
    eprintln!("devserver on http://{}  desks: {}  console: http://{}/app  demo website: http://{}/  (not attested, not sealed: loopback only)", cfg.listen, cfg.repos.join(", "), cfg.listen, cfg.site_listen);
    if !cfg.visitor_features {
        eprintln!("visitors as below cluster version 1.0.3: no events, presence or byte bodies (--no-visitor-features)");
    }
    for stream in listener.incoming().flatten() {
        let (tx, web) = (tx.clone(), cfg.web.clone());
        let _ = thread::spawn(move || handle(stream, tx, web));
    }
}

// ------------------------------------------------------------------------------- visitors

/// What a public link token's key is derived under, as on a node (`proof::PUBLIC_LINK_DOMAIN`).
const PUBLIC_LINK_DOMAIN: &[u8] = b"calimero.public-link.v1\0";
const VISITOR_DOMAIN: &[u8] = b"calimero.visitor.v1\0";

/// A public link token's public key, hex: Ed25519 with seed SHA-256(domain || token).
fn public_link_key(token: &str) -> String {
    let seed: [u8; 32] = Sha256::digest([PUBLIC_LINK_DOMAIN, token.as_bytes()].concat()).into();
    hex(&ed25519_dalek::SigningKey::from_bytes(&seed).verifying_key().to_bytes())
}

fn new_token() -> String {
    let mut buf = [0u8; 24];
    if fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut buf)).is_err() {
        buf.copy_from_slice(&Sha256::digest(now_ms().to_le_bytes())[..24]);
    }
    hex(&buf)
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

/// Checks `<token>.<key>.<at>.<signature>`: the visitor's key signed
/// `"calimero.visitor.v1\0" || link || 0 || key || 0 || at` within five minutes of now.
/// Answers the link's key and the visitor's key.
fn check_visitor(cred: &str) -> Result<(String, String), &'static str> {
    use ed25519_dalek::Verifier as _;
    let mut it = cred.split('.');
    let (Some(token), Some(key), Some(at), Some(sig), None) = (it.next(), it.next(), it.next(), it.next(), it.next()) else {
        return Err("a visitor credential is vis1.<token>.<key>.<at>.<signature>");
    };
    let at: u64 = at.parse().map_err(|_| "a visitor's proof time is Unix seconds")?;
    if at.abs_diff(now_ms() / 1000) > 300 {
        return Err("the visitor's proof is too old or from the future: sign it again");
    }
    let public: [u8; 32] = unhex(key).and_then(|k| k.try_into().ok()).ok_or("a visitor key is 64 lowercase hex")?;
    let vk = ed25519_dalek::VerifyingKey::from_bytes(&public).map_err(|_| "a visitor key is not an Ed25519 key")?;
    let sig = unhex(sig).and_then(|s| ed25519_dalek::Signature::from_slice(&s).ok()).ok_or("a visitor's signature is hex")?;
    let link = public_link_key(token);
    let mut msg = VISITOR_DOMAIN.to_vec();
    msg.extend_from_slice(link.as_bytes());
    msg.push(0);
    msg.extend_from_slice(key.as_bytes());
    msg.push(0);
    msg.extend_from_slice(at.to_string().as_bytes());
    vk.verify(&msg, &sig).map_err(|_| "the visitor's proof is not signed with its key")?;
    Ok((link, key.to_owned()))
}

/// The link and key of a journal/run account `vis:<link>:<key>`.
fn visitor_parts(account: &str) -> Option<(&str, &str)> {
    account.strip_prefix("vis:")?.split_once(':')
}

// ------------------------------------------------------------------------------- static files and the demo website

fn static_file(root: &Path, parts: &[&str]) -> HttpResponse {
    if parts.iter().any(|p| *p == ".." || p.starts_with('.')) {
        return error(404, "NOT_FOUND", "no such file");
    }
    let mut file = root.join(parts.join("/"));
    if file.is_dir() {
        file = file.join("index.html");
    }
    // As a node serves a frontend: a built asset asked for below a deep route
    // (`/app/inbox/assets/x.js`, from the relative base) is the one under `/assets/`, and any
    // other path without a file extension is a client-side route of the entry page.
    if !file.is_file() {
        if let Some(i) = parts.iter().position(|p| *p == "assets").filter(|i| *i > 0) {
            file = root.join(parts[i..].join("/"));
        } else if let Some(last) = parts.last().filter(|p| p.contains('.')) {
            // `./favicon.svg` and `./theme-init.js` of the entry page, asked for below a route.
            file = root.join(last);
        } else {
            file = root.join("index.html");
        }
    }
    match fs::read(&file) {
        Ok(bytes) => HttpResponse::new(200, content_type(&file), bytes).with_header("Cache-Control", "no-cache"),
        Err(_) => error(404, "NOT_FOUND", "no such file"),
    }
}

/// A demo company website on its own origin: its pages embed the widget from the desk's
/// origin. `/api/identity?user=ID&name=N&email=E` stands in for the company's backend, which
/// signs its signed-in user with the desk's identity secret: `HMAC-SHA256(secret, userId)`.
/// `/embed.json` is what `scripts/seed-demo.sh` wrote: the desk and its public link.
fn serve_site(listen: &str, dir: PathBuf, secret: String, desk_origin: String, embed: PathBuf) {
    let Ok(listener) = TcpListener::bind(listen) else {
        eprintln!("demo website: cannot listen on {listen}");
        return;
    };
    for mut stream in listener.incoming().flatten() {
        let (dir, secret, desk_origin, embed) = (dir.clone(), secret.clone(), desk_origin.clone(), embed.clone());
        let _ = thread::spawn(move || {
            let Ok(req) = read_request(&mut stream) else { return };
            let (path, query) = req.url.split_once('?').unwrap_or((req.url.as_str(), ""));
            let param = |k: &str| {
                query
                    .split('&')
                    .find_map(|kv| kv.strip_prefix(&format!("{k}=")))
                    .map(|v| percent_decode(&v.replace('+', " ")))
                    .unwrap_or_default()
            };
            let resp = match path {
                "/api/identity" => {
                    let user = param("user");
                    json_response(200, &json!({
                        "userId": user, "name": param("name"), "email": param("email"),
                        "hash": mero_support::sign_identity(&secret, &user),
                    }))
                }
                "/embed.json" => match fs::read(&embed) {
                    Ok(b) => HttpResponse::new(200, "application/json", b),
                    Err(_) => json_response(200, &json!({ "server": desk_origin, "desk": null, "link": null })),
                },
                _ => {
                    let parts: Vec<&str> = path.split('/').filter(|p| !p.is_empty()).collect();
                    static_file(&dir, &parts)
                }
            };
            send(&mut stream, resp);
        });
    }
}

/// Base64url without padding, decoded.
fn unb64url(s: &str) -> Option<Vec<u8>> {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0_u32, 0);
    for c in s.trim_end_matches('=').bytes() {
        let v = A.iter().position(|&a| a == c)? as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "aa00000000000000000000000000000000000000000000000000000000000001";
    const OTHER: &str = "bb00000000000000000000000000000000000000000000000000000000000002";

    #[test]
    fn a_visitor_sees_only_members_entries_addressed_to_it() {
        let to = vec![KEY.to_owned()];
        assert!(sees(None, false, &[]), "a member sees an entry addressed to no one");
        assert!(sees(None, true, &[]), "and a visitor's entry");
        assert!(sees(Some(KEY), false, &to), "a visitor sees a member's entry addressed to it");
        assert!(!sees(Some(OTHER), false, &to), "never one addressed to another visitor");
        assert!(!sees(Some(KEY), false, &[]), "nor one addressed to no one");
        assert!(!sees(Some(KEY), true, &to), "nor any visitor's entry");
    }

    #[test]
    fn presence_to_is_checked_as_a_node_checks_it() {
        assert_eq!(addressed(false, vec![], false).unwrap(), Vec::<String>::new(), "no `to` is the update an earlier node takes");
        assert_eq!(addressed(false, vec![KEY.into(), KEY.into()], true).unwrap(), vec![KEY.to_owned()], "keys deduplicated");
        assert_eq!(addressed(true, vec![KEY.into()], true).unwrap_err().0, 400, "a visitor addresses no one");
        assert_eq!(addressed(false, vec!["AA".repeat(32)], true).unwrap_err().0, 400, "keys are lowercase hex");
        let many: Vec<String> = (0..=MAX_ADDRESSED).map(|i| format!("{i:064x}")).collect();
        assert_eq!(addressed(false, many, true).unwrap_err().0, 400, "at most 16 keys");
        let (status, body) = addressed(false, vec![KEY.into()], false).unwrap_err();
        assert_eq!((status, body["error"].as_str()), (409, Some("FEATURE_NOT_ACTIVE")), "below 1.0.3");
    }

    #[test]
    fn a_link_takes_a_visitors_body_up_to_its_allowance() {
        let mut link = Link::of_entry(&json!({ "t": "link", "link": "k", "now": 5000 }));
        assert_eq!(link.max_body_bytes, 0, "a link journaled before it had terms takes no bodies");
        assert_eq!(visitor_body_gate(Some(&link), 10, true).unwrap_err().1["error"], "FORBIDDEN");
        link.max_body_bytes = 100;
        assert!(visitor_body_gate(Some(&link), 100, true).is_ok());
        assert_eq!(visitor_body_gate(Some(&link), 101, true).unwrap_err().0, 413);
        assert_eq!(visitor_body_gate(Some(&link), 1, false).unwrap_err().0, 409, "below 1.0.3");
    }

    #[test]
    fn link_terms_and_listing_are_the_nodes() {
        assert_eq!(link_body_terms(0, false).unwrap(), 0, "a link without bodies is made on any cluster");
        assert_eq!(link_body_terms(10 << 20, true).unwrap(), 10 << 20);
        assert_eq!(link_body_terms(MAX_PUBLIC_LINK_BODY_BYTES + 1, true).unwrap_err().0, 400);
        assert_eq!(link_body_terms(1, false).unwrap_err().0, 409);
        let l = Link::of_entry(&json!({ "label": "website", "ratePerMinute": 120, "maxBodyBytes": 7, "by": "ada", "now": 9000 }));
        let v = l.view("k");
        let mut keys: Vec<&str> = v.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["createdAt", "createdBy", "expired", "expiresAt", "label", "link", "maxBodyBytes", "ratePerMinute"]);
        assert_eq!((v["maxBodyBytes"].as_u64(), v["createdAt"].as_u64(), v["label"].as_str()), (Some(7), Some(9), Some("website")));
    }
}
