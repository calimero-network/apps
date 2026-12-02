//! What Analyze with NEAR AI asks a language model, and how it reads the answers.
//!
//! `analyzeWithAi` turns a meeting into requests to an OpenAI-compatible chat
//! completions endpoint: one per person (tone, emotions, profile, key points)
//! and one for the meeting (summary and action items). Each request is one
//! action (`aiPerson`, `aiSummary`), so it runs outside the log with its own
//! time budget; its answer is saved through a method only the app's own
//! actions reach. The endpoint must be declared under the release's
//! `outbound`, with the key bound to its `authorization` header, so the node
//! attaches the key and the app never holds it. Until the organization approves
//! the endpoint, or while the deployment has no key, the node refuses each
//! request and its starter gets `ActionFailed` with the reason.
//!
//! Everything here is pure, so it is tested on the host.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The chat completions endpoint the manifest declares under `outbound` (Cargo.toml).
pub const AI_ENDPOINT: &str = "https://cloud-api.near.ai/v1/chat/completions";

/// The most transcript text one request carries, in bytes. The node takes a
/// request body of at most 64 KiB; the instructions and JSON around the text
/// need the rest.
pub const MAX_AI_TEXT: usize = 48 * 1024;

/// The most tokens a model may answer with: an answer is a few short fields.
pub const MAX_AI_ANSWER_TOKENS: u32 = 1_200;

/// The most action items one summary may add.
pub const MAX_AI_ACTIONS: usize = 10;

/// The tones a person's emotions are grouped into, as the on-device analysis groups them.
pub const EMOTION_GROUPS: [&str; 6] = [
    "enthusiastic",
    "positive",
    "neutral",
    "curious",
    "concerned",
    "frustrated",
];

/// A speaker's stable key, as the page computes it (`speakerKey`): the name the
/// call page showed, whitespace collapsed and a name repeated back to back
/// ("Eve ParkerEve Parker") cut to one; else `you` or `others`.
#[must_use]
pub fn speaker_key(speaker: &str, name: &str) -> String {
    let collapsed = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = undoubled(&collapsed);
    if !name.is_empty() {
        return name.to_owned();
    }
    if speaker == "you" {
        "you".to_owned()
    } else {
        "others".to_owned()
    }
}

/// `s` without a repeat of itself: "Eve ParkerEve Parker" and "Eve Parker Eve Parker" give "Eve Parker".
fn undoubled(s: &str) -> &str {
    let chars: Vec<(usize, char)> = s.char_indices().collect();
    if chars.len() < 4 {
        return s;
    }
    for &(at, _) in &chars[2..=chars.len() / 2] {
        let (head, rest) = s.split_at(at);
        let head_trimmed = head.trim_end();
        if head_trimmed.chars().count() >= 2 && rest.trim_start() == head_trimmed {
            return head_trimmed;
        }
    }
    s
}

/// `lines` joined with newlines, at most `max` bytes: when they do not all fit,
/// evenly spaced lines from the whole meeting, so the beginning does not crowd
/// out the end.
#[must_use]
pub fn fit_lines(lines: &[String], max: usize) -> String {
    let total: usize = lines.iter().map(|l| l.len() + 1).sum();
    if total <= max {
        return lines.join("\n");
    }
    let step = total.div_ceil(max).max(2);
    let mut out = String::new();
    for line in lines.iter().step_by(step) {
        if out.len() + line.len() + 1 > max {
            break;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
    }
    out
}

/// One person's lines grouped from a transcript, by speaker key, in the order they first spoke.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct People {
    pub order: Vec<String>,
    pub lines: BTreeMap<String, Vec<String>>,
}

impl People {
    pub fn push(&mut self, key: &str, text: &str) {
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        if !self.lines.contains_key(key) {
            self.order.push(key.to_owned());
        }
        self.lines
            .entry(key.to_owned())
            .or_default()
            .push(text.to_owned());
    }
}

/// A chat completions request body: the instructions, then `text`, answered as one JSON object.
#[must_use]
pub fn request_body(model: &str, instructions: &str, text: &str) -> Vec<u8> {
    json!({
        "model": model,
        "messages": [
            { "role": "system", "content": instructions },
            { "role": "user", "content": text },
        ],
        "response_format": { "type": "json_object" },
        "max_tokens": MAX_AI_ANSWER_TOKENS,
        "temperature": 0.2,
    })
    .to_string()
    .into_bytes()
}

/// What a person request asks for.
#[must_use]
pub fn person_instructions(name: &str) -> String {
    format!(
        "You read one participant's lines from a meeting transcript. The participant is {name}. \
         Answer with one JSON object and nothing else: \
         {{\"tone\": one or two words, \"profile\": one or two sentences on how they came across, \
         \"emotions\": [{{\"label\": one of {groups}, \"share\": thousandths from 0 to 1000}}], \
         \"keyPoints\": [up to 5 short points they made]}}. \
         Use the transcript's language. Do not invent anything that is not in the lines.",
        groups = EMOTION_GROUPS.join(", "),
    )
}

/// What a summary request asks for.
#[must_use]
pub fn summary_instructions() -> String {
    format!(
        "You read a meeting transcript, one line per turn as \"Speaker: text\". \
         Answer with one JSON object and nothing else: \
         {{\"summary\": three to six sentences, \"actions\": [up to {MAX_AI_ACTIONS} items, \
         each {{\"text\": what to do, \"assignee\": who should do it, or \"\"}}]}}. \
         Only list tasks someone agreed or was asked to do. Use the transcript's language."
    )
}

/// The model's answer: the first choice's message content.
pub fn answer_content(response: &[u8]) -> Result<String, String> {
    let value: Value =
        serde_json::from_slice(response).map_err(|e| format!("the answer is not JSON: {e}"))?;
    value["choices"][0]["message"]["content"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| "the answer has no message content".to_owned())
}

/// The JSON object in `content`, tolerating a fenced block around it.
fn object_in(content: &str) -> Result<Value, String> {
    let start = content.find('{').ok_or("the answer holds no JSON object")?;
    let end = content
        .rfind('}')
        .ok_or("the answer holds no JSON object")?;
    serde_json::from_str(&content[start..=end])
        .map_err(|e| format!("the answer's JSON does not read: {e}"))
}

/// One emotion and its share, as the model answers it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiEmotion {
    pub label: String,
    pub share: u32,
}

/// A person, as the model answers it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPerson {
    #[serde(default)]
    pub tone: String,
    #[serde(default)]
    pub profile: String,
    #[serde(default)]
    pub emotions: Vec<AiEmotion>,
    #[serde(default)]
    pub key_points: Vec<String>,
}

/// An action item, as the model answers it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiAction {
    pub text: String,
    #[serde(default)]
    pub assignee: String,
}

/// The meeting, as the model answers it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiSummary {
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub actions: Vec<AiAction>,
}

/// A person answer, kept to what the contract stores: known emotion groups only,
/// shares clamped to 1000, at most `max_emotions` and `max_points`.
pub fn parse_person(
    content: &str,
    max_emotions: usize,
    max_points: usize,
) -> Result<AiPerson, String> {
    let mut p: AiPerson = serde_json::from_value(object_in(content)?)
        .map_err(|e| format!("the answer is not a person: {e}"))?;
    p.emotions
        .retain(|e| EMOTION_GROUPS.contains(&e.label.trim().to_lowercase().as_str()));
    for e in &mut p.emotions {
        e.label = e.label.trim().to_lowercase();
        e.share = e.share.min(1_000);
    }
    p.emotions.sort_by_key(|e| std::cmp::Reverse(e.share));
    p.emotions.truncate(max_emotions);
    p.key_points.retain(|k| !k.trim().is_empty());
    p.key_points.truncate(max_points);
    Ok(p)
}

/// A summary answer, with at most [`MAX_AI_ACTIONS`] non-empty action items.
pub fn parse_summary(content: &str) -> Result<AiSummary, String> {
    let mut s: AiSummary = serde_json::from_value(object_in(content)?)
        .map_err(|e| format!("the answer is not a summary: {e}"))?;
    s.actions.retain(|a| !a.text.trim().is_empty());
    s.actions.truncate(MAX_AI_ACTIONS);
    Ok(s)
}

/// `s` cut to at most `max` characters.
#[must_use]
pub fn cut(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speaker_keys_match_the_pages() {
        assert_eq!(speaker_key("others", "Eve ParkerEve Parker"), "Eve Parker");
        assert_eq!(
            speaker_key("others", "  Eve   Parker Eve Parker "),
            "Eve Parker"
        );
        assert_eq!(speaker_key("others", "Anna"), "Anna");
        assert_eq!(speaker_key("you", ""), "you");
        assert_eq!(speaker_key("others", " "), "others");
        assert_eq!(speaker_key("others", "aa"), "aa");
    }

    #[test]
    fn long_transcripts_are_sampled_across_the_whole_meeting() {
        let lines: Vec<String> = (0..1000)
            .map(|i| format!("line {i:04} {}", "x".repeat(90)))
            .collect();
        let fitted = fit_lines(&lines, 10_000);
        assert!(fitted.len() <= 10_000);
        assert!(fitted.contains("line 0000"));
        let last: u32 = fitted.lines().last().unwrap()[5..9].parse().unwrap();
        assert!(last > 800, "the end of the meeting is in: {last}");
        let short = vec!["a".to_owned(), "b".to_owned()];
        assert_eq!(fit_lines(&short, 100), "a\nb");
    }

    #[test]
    fn a_request_is_json_mode_chat_with_the_text() {
        let body: Value = serde_json::from_slice(&request_body("m", "do", "text")).unwrap();
        assert_eq!(body["model"], "m");
        assert_eq!(body["messages"][1]["content"], "text");
        assert_eq!(body["response_format"]["type"], "json_object");
        let at_limit = "x".repeat(MAX_AI_TEXT);
        assert!(request_body("m", &summary_instructions(), &at_limit).len() < 64 * 1024);
        assert!(
            request_body("m", &person_instructions(&"n".repeat(100)), &at_limit).len() < 64 * 1024
        );
    }

    #[test]
    fn answers_are_read_and_kept_to_what_is_stored() {
        let response = json!({ "choices": [{ "message": { "content":
            "```json\n{\"tone\":\"Curious\",\"profile\":\"Asked a lot.\",\"emotions\":[{\"label\":\"neutral\",\"share\":300},{\"label\":\"Curious\",\"share\":5000},{\"label\":\"joy\",\"share\":10}],\"keyPoints\":[\"one\",\"\",\"two\"]}\n```"
        } }] });
        let content = answer_content(response.to_string().as_bytes()).unwrap();
        let p = parse_person(&content, 8, 5).unwrap();
        assert_eq!(p.tone, "Curious");
        assert_eq!(
            p.emotions,
            [
                AiEmotion {
                    label: "curious".into(),
                    share: 1000
                },
                AiEmotion {
                    label: "neutral".into(),
                    share: 300
                }
            ]
        );
        assert_eq!(p.key_points, ["one", "two"]);

        let s = parse_summary(r#"{"summary":"We met.","actions":[{"text":"Send the deck","assignee":"Eve"},{"text":" "}]}"#).unwrap();
        assert_eq!(s.summary, "We met.");
        assert_eq!(
            s.actions,
            [AiAction {
                text: "Send the deck".into(),
                assignee: "Eve".into()
            }]
        );
        assert!(parse_summary("no json here").is_err());
        assert!(answer_content(b"{}").is_err());
    }
}
