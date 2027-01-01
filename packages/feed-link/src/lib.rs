//! How a Calimero app sends a person what needs them, into their Hyperfeed feed.
//!
//! The person connects the app once: their feed makes a code, the app's page
//! hands feed and code to the app ([`Link`]), and the app introduces itself to
//! the feed with [`CONNECT`]. From then on the app sends each thing that needs
//! them as a [`Note`] with [`POST`]. Both are messages between apps
//! (<https://calimero-network.github.io/core/protocol/xcall/>), so they arrive
//! with no page open, and only inside one organization.
//!
//! No `calimero-sdk` here: the app keeps the links in a collection of its own
//! and sends the messages with `env::xcall`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The feed's method an app introduces itself with: [`connect_args`].
pub const CONNECT: &str = "connectApp";
/// The feed's method that takes a [`Note`]: [`post_args`].
pub const POST: &str = "postFromApp";
/// The feed's method an app says goodbye with: no arguments, or [`turned_off`].
pub const LEAVE: &str = "leaveFeed";

/// How long a link lasts without its person using the app. The app cannot see
/// that someone lost access, so a link nobody renews ends by itself.
pub const LINK_MS: u64 = 30 * 24 * 60 * 60 * 1_000;
/// A link is renewed once it has used up this much, so a busy app does not write on every call.
const RENEW_AFTER_MS: u64 = 24 * 60 * 60 * 1_000;
/// Messages one run may send for its alerts: the platform's limit is 100, and the app may send its own.
pub const MAX_ALERTS: usize = 90;

const MAX_ID: usize = 200;
/// The feed's limits on a note (`apps/hyperfeed/logic`), in bytes.
const MAX_TITLE: usize = 200;
const MAX_BODY: usize = 2_000;
const MAX_SHORT: usize = 120;
/// A field's text: `fields` as a whole must fit 4,000 bytes once written as JSON.
const MAX_FIELD: usize = 1_200;

/// Where one person's alerts go.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Link {
    /// The feed's app id.
    pub feed: String,
    /// What the feed knows this kind of app by.
    pub code: String,
    /// This instance in words, as the feed lists it: `#launch`.
    pub name: String,
    /// The team that gave the person access, checked before every alert; `None` when everyone in the organization has it.
    pub team: Option<String>,
    pub until: u64,
}

impl Link {
    /// A link from `now`, or what is wrong with it.
    ///
    /// # Errors
    ///
    /// The problem, in words.
    pub fn new(
        feed: String,
        code: String,
        name: &str,
        team: Option<String>,
        now: u64,
    ) -> Result<Self, &'static str> {
        if feed.is_empty() || feed.len() > MAX_ID {
            return Err("that is not a feed");
        }
        if code.is_empty() || code.len() > MAX_ID {
            return Err("that is not a feed's code");
        }
        if team
            .as_ref()
            .is_some_and(|t| t.is_empty() || t.len() > MAX_ID)
        {
            return Err("that is not a team");
        }
        Ok(Self {
            feed,
            code,
            name: clip(name, MAX_SHORT),
            team,
            until: now + LINK_MS,
        })
    }

    #[must_use]
    pub fn live(&self, now: u64) -> bool {
        now < self.until
    }

    /// The link renewed, when it is due; `None` when there is nothing to write.
    #[must_use]
    pub fn renewed(&self, now: u64) -> Option<Self> {
        let used = LINK_MS.saturating_sub(self.until.saturating_sub(now));
        (used >= RENEW_AFTER_MS).then(|| Self {
            until: now + LINK_MS,
            ..self.clone()
        })
    }
}

/// What a note is about, which decides the card the feed draws.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Someone wrote to you. Fields: `from`, `from_id`, `text`, `where`, `is_dm`.
    Message,
    /// Something is yours to do. Fields: `what`, `detail`, `due`, `where`.
    Assignment,
    /// You were invited to something. Fields: `from_id`, `what`, `when`, `where`.
    Invite,
    /// Something you are part of changed. Fields: `from_id`, `what`, `when`, `summary`, `where`.
    Change,
}

impl Kind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Message => "message",
            Self::Assignment => "assignment",
            Self::Invite => "invite",
            Self::Change => "change",
        }
    }
}

/// How the person answers from the feed: the feed calls `method` here, as them.
#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    pub prompt: String,
    /// In `snake_case`, as the feed's lenses name methods.
    pub method: &'static str,
    /// `"=answer"` where the answer goes, `"=str(now_s())"` for the time in seconds, as a `u64` travels.
    pub args: Value,
}

/// One thing that needs a person.
#[derive(Debug, Clone, PartialEq)]
pub struct Note {
    /// The same for the same thing: a second note under it is dropped.
    pub key: String,
    /// The app's event, e.g. `MessageSent`.
    pub event: &'static str,
    pub kind: Kind,
    pub title: String,
    pub body: String,
    pub from: String,
    /// Where it happened, in words: `#launch`.
    pub place: String,
    pub needs_you: bool,
    /// An object; the kind says which.
    pub fields: Value,
    pub reply: Option<Reply>,
}

/// The two expressions a [`Reply`]'s arguments may hold.
const EXPRESSIONS: [&str; 2] = ["=answer", "=str(now_s())"];

/// `args` with every other text as itself: the feed runs one that starts with
/// `=`, and an id may be somebody else's words.
fn quoted(args: &Value) -> Value {
    match args {
        Value::String(s) if s.starts_with('=') && !EXPRESSIONS.contains(&s.as_str()) => json!(
            format!("=\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
        ),
        Value::Array(all) => all.iter().map(quoted).collect(),
        Value::Object(all) => all.iter().map(|(k, v)| (k.clone(), quoted(v))).collect(),
        other => other.clone(),
    }
}

/// [`LEAVE`]'s arguments when the person turned the feed off in the app: the feed
/// then takes nothing from any instance of it until they connect it again.
#[must_use]
pub fn turned_off() -> Value {
    json!({ "off": true })
}

/// [`CONNECT`]'s arguments.
#[must_use]
pub fn connect_args(link: &Link) -> Value {
    json!({ "code": link.code, "name": link.name })
}

/// [`POST`]'s arguments, cut to what a feed takes: a long message must not lose its alert.
#[must_use]
pub fn post_args(note: &Note) -> Value {
    let mut fields = note.fields.clone();
    if let Some(all) = fields.as_object_mut() {
        for v in all.values_mut() {
            if let Value::String(s) = v {
                *s = clip(s, MAX_FIELD);
            }
        }
    }
    let mut fields = fields.to_string();
    // Escaping can double a text's length: say less rather than nothing.
    if fields.len() > 4_000 {
        fields =
            json!({ "where": clip(&note.place, MAX_SHORT), "from": clip(&note.from, MAX_SHORT) })
                .to_string();
    }
    let ask = note.reply.as_ref().map_or_else(
        || json!({ "kind": "", "prompt": "", "options": [], "draft": "" }),
        |r| json!({ "kind": "reply", "prompt": clip(&r.prompt, MAX_SHORT), "options": [], "draft": "" }),
    );
    json!({ "input": {
        "key": note.key,
        "event": note.event,
        "item_type": note.kind.as_str(),
        "title": clip(&note.title, MAX_TITLE),
        "body": clip(&note.body, MAX_BODY),
        "from": clip(&note.from, MAX_SHORT),
        "source_label": clip(&note.place, MAX_SHORT),
        "needs_you": note.needs_you,
        "ask": ask,
        "fields": fields,
        "reply_call": note.reply.as_ref().map_or_else(String::new, |r| {
            json!({ "method": r.method, "args": quoted(&r.args) }).to_string()
        }),
    } })
}

/// `html` as the words it shows: tags dropped, the common entities decoded.
/// A chat stores what its editor wrote; a feed shows text.
#[must_use]
pub fn plain(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(i) = rest.find('<') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let tag = rest[1..].starts_with(|c: char| c.is_ascii_alphabetic() || c == '/' || c == '!');
        match rest.find('>') {
            Some(end) if tag => {
                let name = rest[1..end].trim_start_matches('/').to_ascii_lowercase();
                // Blocks and breaks end a line or a word; `<b>` and the like join.
                if ["br", "p", "div", "li"].iter().any(|b| {
                    name.strip_prefix(b)
                        .is_some_and(|r| !r.starts_with(|c: char| c.is_ascii_alphanumeric()))
                }) {
                    out.push(' ');
                }
                rest = &rest[end + 1..];
            }
            _ => {
                out.push('<');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    // `&amp;` last: `&amp;lt;` is the text `&lt;`.
    let out = out
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `text` cut to at most `max` bytes, between characters.
fn clip(text: &str, max: usize) -> String {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(text: &str) -> Note {
        Note {
            key: "m1".into(),
            event: "MessageSent",
            kind: Kind::Message,
            title: "Mentioned you".into(),
            body: text.into(),
            from: "Ana".into(),
            place: "#launch".into(),
            needs_you: true,
            fields: json!({ "from": "Ana", "text": text, "where": "#launch" }),
            reply: None,
        }
    }

    #[test]
    fn a_long_message_still_fits_a_feed() {
        for text in [
            "š".repeat(20_000),
            "\u{1}".repeat(20_000),
            "\"".repeat(20_000),
        ] {
            let args = post_args(&note(&text));
            let input = &args["input"];
            assert!(input["body"].as_str().unwrap().len() <= MAX_BODY);
            let fields = input["fields"].as_str().unwrap();
            assert!(fields.len() <= 4_000, "{}", fields.len());
            assert_eq!(
                serde_json::from_str::<Value>(fields).unwrap()["where"],
                "#launch"
            );
        }
    }

    #[test]
    fn a_message_is_read_as_its_words() {
        for (html, words) in [
            (
                "<p>Hi <span class=\"mention\">@bob</span>,</p><p>look&nbsp;here</p>",
                "Hi @bob, look here",
            ),
            ("<b>bo</b>ld<br>next", "bold next"),
            ("a < b && c > d", "a < b && c > d"),
            ("1 &lt; 2 &amp;lt;", "1 < 2 &lt;"),
            ("cut <span", "cut <span"),
        ] {
            assert_eq!(plain(html), words);
        }
    }

    #[test]
    fn an_id_in_a_reply_is_never_run() {
        let mut n = note("hi");
        n.reply = Some(Reply {
            prompt: "Reply".into(),
            method: "add_reply",
            args: json!({ "id": "=answer + \"x\\\"", "body": "=answer", "at": ["=str(now_s())"], "n": 1 }),
        });
        let call = post_args(&n)["input"]["reply_call"].clone();
        assert_eq!(
            serde_json::from_str::<Value>(call.as_str().unwrap()).unwrap()["args"],
            json!({ "id": "=\"=answer + \\\"x\\\\\\\"\"", "body": "=answer", "at": ["=str(now_s())"], "n": 1 })
        );
    }

    #[test]
    fn a_link_ends_by_itself_and_is_renewed_at_most_daily() {
        let link = Link::new("feed".into(), "code".into(), "#launch", None, 1_000).unwrap();
        assert!(link.live(1_000 + LINK_MS - 1));
        assert!(!link.live(1_000 + LINK_MS));
        assert_eq!(link.renewed(1_000 + RENEW_AFTER_MS - 1), None);
        let again = link.renewed(1_000 + RENEW_AFTER_MS).unwrap();
        assert_eq!(again.until, 1_000 + RENEW_AFTER_MS + LINK_MS);
    }
}
