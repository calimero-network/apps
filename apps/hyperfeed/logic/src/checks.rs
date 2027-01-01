//! Whether what a call brings is well formed, and the ids the feed mints.

use calimero_sdk::prelude::*;

use crate::store::invalid;
use crate::{
    Ask, Attachment, Folder, Hyperfeed, ASK_KINDS, GUARDS, IMAGE_TYPES, ITEM_TYPES, MAX_APP,
    MAX_ATTACHMENTS, MAX_BODY, MAX_CHAIN, MAX_FIELDS, MAX_FOLDERS, MAX_HASH, MAX_HEADLINE,
    MAX_IMAGE_BYTES, MAX_KEY, MAX_LEASE_MS, MAX_LONG_MESSAGE, MAX_MESSAGE, MAX_OPTION, MAX_OPTIONS,
    MAX_PATH, MAX_RULE, MAX_SHORT, MAX_TITLE, MESSAGE_MODES, MIN_LEASE_MS,
};

impl Hyperfeed {
    pub(crate) fn fresh_id() -> String {
        // Seeded per logged run: every replica of the log mints the same id.
        env::random_bytes(16)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    pub(crate) fn check_len(
        field: &str,
        value: &str,
        max: usize,
        required: bool,
    ) -> app::Result<()> {
        if required && value.trim().is_empty() {
            return Err(invalid(format!("{field} must not be empty")));
        }
        if value.len() > max {
            return Err(invalid(format!(
                "{field} is {} bytes, limit is {max}",
                value.len()
            )));
        }
        Ok(())
    }

    pub(crate) fn check_one_of(field: &str, value: &str, allowed: &[&str]) -> app::Result<()> {
        if allowed.contains(&value) {
            Ok(())
        } else {
            Err(invalid(format!(
                "{field} must be one of {}, got {value:?}",
                allowed.join(", ")
            )))
        }
    }

    /// A typed notification's parts: a known type, and JSON objects within
    /// their limits. The contract does not read the JSON beyond its shape; the
    /// lens that wrote it and the client that renders it agree on the rest.
    pub(crate) fn check_typed(item_type: &str, fields: &str, reply_call: &str) -> app::Result<()> {
        Self::check_one_of("item_type", item_type, ITEM_TYPES)?;
        Self::check_len("fields", fields, MAX_FIELDS, false)?;
        Self::check_len("reply_call", reply_call, MAX_FIELDS, false)?;
        if item_type.is_empty() && !(fields.is_empty() && reply_call.is_empty()) {
            return Err(invalid("fields and reply_call need an item_type"));
        }
        if !fields.is_empty() {
            Self::check_json_object("fields", fields)?;
        }
        if !reply_call.is_empty() {
            let call = Self::check_json_object("reply_call", reply_call)?;
            let method = call.get("method").and_then(|m| m.as_str()).unwrap_or("");
            if method.is_empty() || !call.get("args").is_some_and(|a| a.is_object()) {
                return Err(invalid(
                    "reply_call must be {\"method\": \"…\", \"args\": {…}}",
                ));
            }
        }
        Ok(())
    }

    pub(crate) fn check_json_object(
        field: &str,
        value: &str,
    ) -> app::Result<serde_json::Map<String, serde_json::Value>> {
        match serde_json::from_str::<serde_json::Value>(value) {
            Ok(serde_json::Value::Object(map)) => Ok(map),
            _ => Err(invalid(format!("{field} must be a JSON object"))),
        }
    }

    /// App keys are policy keys, shown as labels, so they stay short and plain.
    pub(crate) fn check_app(app: &str) -> app::Result<()> {
        Self::check_len("app", app, MAX_APP, true)?;
        if app
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '.')
        {
            Ok(())
        } else {
            Err(invalid(format!(
                "app must be lowercase letters, digits, '-' or '.', got {app:?}"
            )))
        }
    }

    pub(crate) fn check_category(category: &str) -> app::Result<()> {
        if category.is_empty() || GUARDS.iter().any(|(name, _)| *name == category) {
            Ok(())
        } else {
            let names: Vec<&str> = GUARDS.iter().map(|(name, _)| *name).collect();
            Err(invalid(format!(
                "category must be empty or one of {}, got {category:?}",
                names.join(", ")
            )))
        }
    }

    /// Images on a message of yours: files sent with [`Self::image`], of a
    /// type your agent can look at, within their limits.
    pub(crate) fn check_attachments(attachments: &[Attachment]) -> app::Result<()> {
        if attachments.len() > MAX_ATTACHMENTS {
            return Err(invalid(format!(
                "{} attachments, limit is {MAX_ATTACHMENTS}",
                attachments.len()
            )));
        }
        for (i, a) in attachments.iter().enumerate() {
            let at = format!("attachments[{i}]");
            Self::check_len(&format!("{at}.blob_id"), &a.blob_id, MAX_HASH, true)?;
            if !a.blob_id.chars().all(|c| c.is_ascii_alphanumeric()) {
                return Err(invalid(format!("{at}.blob_id must be letters and digits")));
            }
            Self::check_len(&format!("{at}.name"), &a.name, MAX_SHORT, false)?;
            Self::check_one_of(&format!("{at}.mime"), &a.mime, IMAGE_TYPES)?;
            if a.size == 0 || a.size > MAX_IMAGE_BYTES {
                return Err(invalid(format!(
                    "{at}.size is {} bytes, must be 1 to {MAX_IMAGE_BYTES}",
                    a.size
                )));
            }
        }
        Ok(())
    }

    /// The mode a message of yours was sent with, if any: one of
    /// [`MESSAGE_MODES`]. Empty is none, so a client may always send the field.
    pub(crate) fn check_message_mode(mode: Option<String>) -> app::Result<Option<String>> {
        let Some(mode) = mode.filter(|m| !m.is_empty()) else {
            return Ok(None);
        };
        if !MESSAGE_MODES.contains(&mode.as_str()) {
            return Err(invalid(format!(
                "mode must be one of {}, not {mode}",
                MESSAGE_MODES.join(", ")
            )));
        }
        Ok(Some(mode))
    }

    /// A message's text and headline within their limits, and the headline
    /// to keep: `None` for none. A headline is one line of at most
    /// [`MAX_HEADLINE`] characters, and lets the text run to
    /// [`MAX_LONG_MESSAGE`] bytes; without one the text keeps to
    /// [`MAX_MESSAGE`]. An empty headline is no headline, so a caller can
    /// always pass the field.
    pub(crate) fn check_message(
        text: &str,
        headline: Option<String>,
        required: bool,
    ) -> app::Result<Option<String>> {
        let headline = headline
            .map(|h| h.trim().to_owned())
            .filter(|h| !h.is_empty());
        let Some(h) = headline else {
            Self::check_len("text", text, MAX_MESSAGE, required)?;
            return Ok(None);
        };
        let chars = h.chars().count();
        if chars > MAX_HEADLINE {
            return Err(invalid(format!(
                "headline is {chars} characters, limit is {MAX_HEADLINE}"
            )));
        }
        if h.contains(['\n', '\r']) {
            return Err(invalid("headline must be one line"));
        }
        Self::check_len("text", text, MAX_LONG_MESSAGE, required)?;
        Ok(Some(h))
    }

    pub(crate) fn check_ask(ask: &Ask) -> app::Result<()> {
        Self::check_one_of("ask.kind", &ask.kind, ASK_KINDS)?;
        Self::check_len("ask.prompt", &ask.prompt, MAX_TITLE, false)?;
        Self::check_len("ask.draft", &ask.draft, MAX_BODY, false)?;
        if ask.options.len() > MAX_OPTIONS {
            return Err(invalid(format!(
                "ask.options has {} options, limit is {MAX_OPTIONS}",
                ask.options.len()
            )));
        }
        for option in &ask.options {
            Self::check_len("ask.options[]", option, MAX_OPTION, true)?;
        }
        match ask.kind.as_str() {
            "" if !ask.options.is_empty() || !ask.draft.is_empty() || !ask.prompt.is_empty() => {
                Err(invalid(
                    "an empty ask kind takes no prompt, options or draft",
                ))
            }
            "choose" if ask.options.len() < 2 => {
                Err(invalid("a choose ask needs at least 2 options"))
            }
            "confirm" if !ask.options.is_empty() || !ask.draft.is_empty() => {
                Err(invalid("a confirm ask takes a prompt only"))
            }
            _ => Ok(()),
        }
    }

    /// Whether `answer` resolves `ask`, and the note it is recorded with.
    pub(crate) fn check_answer(ask: &Ask, answer: &str) -> app::Result<String> {
        match ask.kind.as_str() {
            "choose" if ask.options.iter().any(|o| o == answer) => Ok(answer.to_owned()),
            "choose" => Err(invalid(format!(
                "answer must be one of {}",
                ask.options.join(", ")
            ))),
            "reply" => {
                Self::check_len("answer", answer, MAX_BODY, true)?;
                Ok(answer.to_owned())
            }
            "confirm" | "" if answer.is_empty() => Ok(String::new()),
            _ => Err(invalid("this takes no answer")),
        }
    }

    /// What you decide on is what you were shown, where the client says when that was.
    pub(crate) fn check_seen(seen_at: Option<u64>, updated_at: u64) -> app::Result<()> {
        if seen_at.is_none_or(|at| at == updated_at) {
            Ok(())
        } else {
            Err(invalid(
                "your agent changed this since you were shown it: look at it again",
            ))
        }
    }

    pub(crate) fn check_lease(chain: &str, session: &str, ttl_ms: u64) -> app::Result<()> {
        Self::check_len("chain", chain, MAX_CHAIN, true)?;
        Self::check_len("session", session, MAX_KEY, true)?;
        if !(MIN_LEASE_MS..=MAX_LEASE_MS).contains(&ttl_ms) {
            return Err(invalid(format!(
                "ttl_ms must be {MIN_LEASE_MS} to {MAX_LEASE_MS}, got {ttl_ms}"
            )));
        }
        Ok(())
    }

    /// A standing rule's text: one short line, trimmed.
    pub(crate) fn check_rule(text: &str) -> app::Result<String> {
        let text = text.trim();
        Self::check_len("rule", text, MAX_RULE, true)?;
        if text.contains(['\n', '\r']) {
            return Err(invalid("a rule is one line"));
        }
        Ok(text.to_owned())
    }

    /// Folders within their limits: absolute or under `~`, one line each.
    pub(crate) fn check_folders(folders: &[Folder]) -> app::Result<()> {
        if folders.len() > MAX_FOLDERS {
            return Err(invalid(format!(
                "{} folders, limit is {MAX_FOLDERS}",
                folders.len()
            )));
        }
        for f in folders {
            Self::check_len("folder", &f.path, MAX_PATH, true)?;
            if !(f.path.starts_with('/') || f.path == "~" || f.path.starts_with("~/")) {
                return Err(invalid(format!(
                    "folder must be absolute or under ~, got {:?}",
                    f.path
                )));
            }
            if f.path.contains('\n') || f.path.split('/').any(|part| part == "..") {
                return Err(invalid(format!(
                    "folder must be one path with no '..', got {:?}",
                    f.path
                )));
            }
        }
        Ok(())
    }
}
