//! What Analyze with Cloud AI asks a language model, and how it reads the answers.
//!
//! `analyzeWithAi` turns a meeting into chat-completions requests: one per
//! person (tone, emotions, profile, key points) and one for the meeting
//! (summary and action items). Each request is one action (`aiPerson`,
//! `aiSummary`) that hands it to the workspace's Private Inference
//! (`uses.inference` in Cargo.toml), which sends it with Calimero's key: this
//! app declares no outbound host and holds no key. The answer comes back
//! through the `aiAnswered` callback, and is saved through a method only the
//! app's own actions reach.
//!
//! Everything here is pure, so it is tested on the host.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The models Cloud AI may be asked for, each one Private Inference offers
/// (its `res/models.json`): the workspace's endpoint allows exactly these
/// (`setModelsFromUnit`). The first is the default for a lens: a 1M-token
/// context, quick and inexpensive.
pub const CLOUD_MODELS: [&str; 4] = [
    "z-ai/glm-5.3-flash",
    "Qwen/Qwen3.8-27B",
    "deepseek-ai/DeepSeek-V4.1-Flash-1017",
    "Qwen/Qwen3.6-35B-A3B-FP8",
];

/// Whether Cloud AI may be asked `model`.
#[must_use]
pub fn cloud_model(model: &str) -> bool {
    CLOUD_MODELS.contains(&model)
}

/// The most a request's messages take, as JSON: Private Inference's `MAX_PROMPT_BYTES`
/// (mdma `products/private-inference/inference/src/lib.rs`). Every request is sized from it.
pub const MAX_PROMPT_BYTES: usize = 192 * 1024;

/// Lines a chunk of a long transcript repeats from the chunk before, so a thought is not cut in two.
pub const CHUNK_OVERLAP: usize = 3;

/// The most tokens a request may spend, thinking included, sized as reasoning models are (25k
/// to 32k). Private Inference clamps a budget to its own cap, so a larger one waits on it.
pub const SUMMARY_TOKENS: u32 = 32_768; // ~1,000 to answer, the rest to think over up to 48 KiB
pub const PERSON_TOKENS: u32 = 16_384; // ~400 to answer, the rest to think over one person's lines
pub const NOTES_TOKENS: u32 = 32_768; // ~2,000 to answer, the rest to think over a full chunk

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

/// Words that mark a line worth keeping when a transcript must be shortened:
/// commitments, requests, decisions, deadlines and money.
const DECISION_WORDS: [&str; 24] = [
    "i'll",
    "i will",
    "we'll",
    "we will",
    "let's",
    "can you",
    "could you",
    "will you",
    "please",
    "decide",
    "agree",
    "need to",
    "have to",
    "going to",
    "deadline",
    "due",
    "launch",
    "ship",
    "next step",
    "action item",
    "follow up",
    "budget",
    "price",
    "cost",
];

/// Words that are a date.
const DATE_WORDS: [&str; 12] = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
    "today",
    "tomorrow",
    "next week",
    "month",
    "quarter",
];

/// Words that carry nothing on their own.
const FILLER_WORDS: [&str; 24] = [
    "um", "umm", "uh", "uhh", "erm", "hmm", "mhm", "ah", "oh", "so", "yeah", "yep", "yes", "no",
    "okay", "ok", "right", "well", "like", "sure", "cool", "great", "thanks", "alright",
];

/// How much a line says, for shortening a transcript: longer lines, lines with
/// a commitment, a number or a date, and questions say more; a line of filler
/// ("Yeah, okay.") says nothing (0).
#[must_use]
pub fn informative(line: &str) -> u32 {
    // The speech, without a "Speaker: " label.
    let text = match line.split_once(": ") {
        Some((who, rest)) if who.len() <= 100 => rest,
        _ => line,
    };
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .filter(|w| !w.is_empty())
        .collect();
    if words.iter().all(|w| FILLER_WORDS.contains(w)) {
        return 0;
    }
    let mut score = u32::try_from(words.len().min(40)).unwrap_or(40) * 5;
    if mentions(&lower, &DECISION_WORDS) {
        score += 100;
    }
    if lower.chars().any(|c| c.is_ascii_digit()) || mentions(&lower, &DATE_WORDS) {
        score += 50;
    }
    if text.trim_end().ends_with('?') {
        score += 25;
    }
    score
}

/// Whether `text` contains any of `words`, in one pass: a place is tried only for the
/// words that start with its byte, as a long transcript is scored line by line.
fn mentions(text: &str, words: &[&str]) -> bool {
    let mut first = [false; 256];
    for w in words {
        first[usize::from(w.as_bytes()[0])] = true;
    }
    let bytes = text.as_bytes();
    (0..bytes.len()).any(|i| {
        first[usize::from(bytes[i])] && words.iter().any(|w| bytes[i..].starts_with(w.as_bytes()))
    })
}

/// How many stretches of the meeting a shortened transcript keeps lines from.
pub const STRETCHES: usize = 24;

/// `lines` joined with newlines, at most `max` bytes. When they do not all fit,
/// the meeting is cut into equal stretches and each keeps its most informative
/// lines ([`informative`]) for its share of the room, so the beginning does not
/// crowd out the end and small talk gives way to decisions; room a stretch
/// leaves goes to the best lines left anywhere. Kept lines stay in order.
#[must_use]
pub fn fit_lines(lines: &[String], max: usize) -> String {
    let total: usize = lines.iter().map(|l| l.len() + 1).sum();
    if total <= max {
        return lines.join("\n");
    }
    let scores: Vec<u32> = lines.iter().map(|l| informative(l)).collect();
    let by_score = |idx: &mut Vec<usize>| {
        idx.sort_by_key(|&i| (std::cmp::Reverse(scores[i]), i));
    };
    let mut keep = vec![false; lines.len()];
    let mut used = 0usize;
    let per = lines.len().div_ceil(STRETCHES).max(1);
    for from in (0..lines.len()).step_by(per) {
        let to = (from + per).min(lines.len());
        let bytes: u64 = lines[from..to].iter().map(|l| l.len() as u64 + 1).sum();
        let room = usize::try_from(bytes * max as u64 / total as u64).unwrap_or(0);
        let mut idx: Vec<usize> = (from..to).collect();
        by_score(&mut idx);
        let mut taken = 0;
        for i in idx {
            let len = lines[i].len() + 1;
            if scores[i] > 0 && taken + len <= room {
                keep[i] = true;
                taken += len;
            }
        }
        used += taken;
    }
    let mut rest: Vec<usize> = (0..lines.len()).filter(|&i| !keep[i]).collect();
    by_score(&mut rest);
    for i in rest {
        let len = lines[i].len() + 1;
        if scores[i] > 0 && used + len <= max {
            keep[i] = true;
            used += len;
        }
    }
    lines
        .iter()
        .zip(keep)
        .filter_map(|(l, k)| k.then_some(l.as_str()))
        .collect::<Vec<_>>()
        .join("\n")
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

/// A request's messages: the instructions, then `text`.
fn messages(instructions: &str, text: &str) -> Value {
    json!([
        { "role": "system", "content": instructions },
        { "role": "user", "content": text },
    ])
}

/// The bytes a request's messages take, as Private Inference counts them (JSON).
fn prompt_bytes(instructions: &str, text: &str) -> usize {
    serde_json::to_vec(&messages(instructions, text)).map_or(usize::MAX, |b| b.len())
}

/// Whether `lines`, joined with newlines after `around`, fit one request of `instructions`
/// ([`MAX_PROMPT_BYTES`]). Measured line by line: a long transcript is never joined to measure it.
#[must_use]
pub fn lines_fit(instructions: &str, around: &str, lines: &[String]) -> bool {
    let text = lines.iter().map(|l| json_len(l) + 2).sum::<usize>();
    text.saturating_sub(2) <= room(instructions, around)
}

/// The bytes left for text in a request of `instructions` whose message without it is `around`.
fn room(instructions: &str, around: &str) -> usize {
    MAX_PROMPT_BYTES.saturating_sub(prompt_bytes(instructions, around))
}

/// The bytes `c` takes in a JSON string.
fn escaped_len(c: char) -> usize {
    match c {
        '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
        c if u32::from(c) < 0x20 => 6,
        c => c.len_utf8(),
    }
}

/// The bytes `s` takes in a JSON string: by bytes, as a long transcript is measured often.
fn json_len(s: &str) -> usize {
    s.len()
        + s.bytes()
            .map(|b| match b {
                b'"' | b'\\' | b'\n' | b'\r' | b'\t' | 0x08 | 0x0c => 1,
                0..0x20 => 5,
                _ => 0,
            })
            .sum::<usize>()
}

/// `s` cut to at most `max` bytes as a JSON string carries it.
fn cut_json(s: &str, max: usize) -> &str {
    let mut used = 0;
    for (at, c) in s.char_indices() {
        used += escaped_len(c);
        if used > max {
            return &s[..at];
        }
    }
    s
}

/// `lines` in time-ordered chunks of at most `room` bytes as a request carries them (joined
/// with newlines), each after the first opening with the last [`CHUNK_OVERLAP`] lines of the one before.
fn split(lines: &[String], room: usize) -> Vec<String> {
    let cost = |l: &String| json_len(l) + 2;
    let mut out = Vec::new();
    let mut from = 0;
    while from < lines.len() {
        let (mut to, mut used) = (from, 0);
        // A line over the room goes alone: Private Inference refuses it, and says why.
        while to < lines.len() && (to == from || used + cost(&lines[to]) <= room) {
            used += cost(&lines[to]);
            to += 1;
        }
        out.push(lines[from..to].join("\n"));
        if to == lines.len() {
            break;
        }
        from = to.saturating_sub(CHUNK_OVERLAP).max(from + 1);
    }
    out
}

/// A request too long to send whole: `lines` in chunks a notes request on `about` carries,
/// and the most bytes each chunk's notes may take for the request over all of them
/// (`instructions`, the notes after `head`) to fit, were there `parts` times as many chunks.
#[must_use]
pub fn chunks(
    lines: &[String],
    about: &str,
    instructions: &str,
    head: &str,
    parts: usize,
) -> (Vec<String>, usize) {
    let around = notes_text(u32::MAX, u32::MAX, usize::MAX, "");
    let chunks = split(lines, room(&notes_instructions(about), &around));
    let count = (chunks.len() * parts).max(1);
    let empty = vec![String::new(); count];
    let max = room(instructions, &notes_joined(head, &empty)) / count;
    (chunks, max)
}

/// [`notes_joined`], each note cut to an equal share of what fits a request of `instructions`.
#[must_use]
pub fn notes_fitting(instructions: &str, head: &str, notes: &[String]) -> String {
    let empty = vec![String::new(); notes.len()];
    let share = room(instructions, &notes_joined(head, &empty)) / notes.len().max(1);
    let cut: Vec<String> = notes
        .iter()
        .map(|n| cut_json(n, share).to_owned())
        .collect();
    notes_joined(head, &cut)
}

/// A chat-completions request, as Private Inference's `complete` takes it: the
/// instructions, then `text`, and at most `max_tokens`. Private Inference takes no
/// `response_format`, so the instructions ask for one JSON object and the parsers read it from prose.
#[must_use]
pub fn request_body_with(model: &str, instructions: &str, text: &str, max_tokens: u32) -> Vec<u8> {
    json!({
        "model": model,
        "messages": messages(instructions, text),
        "max_tokens": max_tokens,
        "temperature": 0.2,
    })
    .to_string()
    .into_bytes()
}

/// The writing rules for one person's insights (`aiPerson`): what a good
/// profile and good key points are, for the large model behind Cloud AI. The
/// answer's JSON shape is added by [`person_instructions`]; [`parse_person`]
/// reads it. Tune the people notes here.
pub const PERSON_RULES: &str = "\
You are an expert meeting analyst. You read the lines one participant said in a meeting and describe their part in it.

The lines:
- They come from automatic speech recognition: expect misheard words, missing punctuation and filler (um, uh, yeah, okay, you know). Read through the errors for the meaning; ignore filler and fragments that make no sense, and never quote them as content.
- When they said too much for one request, you get notes taken on each part of their lines, in order, instead of the lines.
- If the participant is \"the other participants, together\", the lines are several people mixed into one channel: describe them as a group.

The fields:
- \"profile\": one sentence on this person's role in this meeting, based on evidence in their lines: what they led, reported, proposed, decided, asked, objected to or took on. Not personality, not praise.
- \"keyPoints\": 2 to 5 specific points this person actually raised: positions, proposals, commitments, concerns, questions. Each is one short sentence that starts with a verb or a noun (\"Proposed moving the launch to May 3.\", \"Concern: 12 dollars a month is too low for teams.\") and keeps their specifics: what, numbers, dates, names. Never generic traits (\"is engaged\", \"communicates well\", \"was positive\"). Fewer points are better than vague ones; if they said nothing of substance, give [] and say so in the profile.
- \"tone\": one or two words for how they sounded, such as \"curious\" or \"concerned\".
- \"emotions\": how much of their speech carried each emotion group, largest first.

Never invent facts, numbers, dates or names that are not in the lines. Write the profile and points in the language of the lines.";

/// The writing rules for the meeting's summary and action items
/// (`aiSummary`), for the large model behind Cloud AI: how to read the
/// transcript, what a good summary is, what counts as an action item. The
/// answer's JSON shape is added by [`summary_instructions`]; [`parse_summary`]
/// reads it. Tune the summary and action items here.
pub const SUMMARY_RULES: &str = "\
You are an expert meeting note-taker. You read a meeting transcript and write the summary and the action items a participant wants to read after the call.

The transcript:
- One line per turn, \"Speaker: text\". It comes from automatic speech recognition: expect misheard words, missing punctuation and filler (um, uh, yeah, okay, you know). Read through the errors for the meaning; ignore filler and fragments that make no sense, and never quote them as content.
- Speaker labels: a name, or \"you\" (the person who recorded the meeting), \"others\" (several other participants mixed into one channel, not one person), or \"Voice N\" / \"Speaker N\" (an unnamed voice). Names said aloud in the conversation are participants too.
- A meeting too long for one request comes as notes taken on each part of it, in order, instead of its lines: read them as the transcript.

The summary (\"summary\"):
- First line: a one-sentence TL;DR of the outcome.
- Then 3 to 5 lines, each starting with \"- \": what was decided and why, open questions or disagreements, and next steps. Leave out a kind that did not come up.
- Neutral, third person. Refer to people by the names or labels used in the transcript.
- Be specific: keep the numbers, dates, prices, names and product terms that were said, exactly.
- No filler openings (\"The meeting discussed...\", \"In this call...\", \"Participants talked about...\"): state the content directly.
- Never invent facts, numbers, dates, names or decisions. If something is unclear, leave it out.
- If the transcript is very short, only small talk, or mostly unintelligible, write one sentence saying so (such as \"Short check-in with no decisions.\") and no bullets.
- Write in the language of the transcript.

The action items (\"actions\"):
- Only explicit commitments (\"I'll send it\", \"I can take that\"), clear requests that were accepted or not refused (\"Eve, can you...?\"), and tasks the group clearly agreed on. Not vague intentions (\"we should think about...\", \"maybe at some point\"), not things already done, not suggestions nobody took up.
- \"text\": an instruction that starts with a verb and can be acted on without the transcript (\"Send the pricing deck to Eve\", not \"Deck\"). At most 120 characters. The deadline goes in \"due\", not here.
- \"assignee\": the person who committed or was asked, written exactly as their label or name appears in the transcript (\"you\" for the recorder). \"\" when it is unclear or a group (\"others\", \"everyone\", \"the team\"): never guess.
- \"due\": the deadline only if one was said (\"Friday\", \"May 3\", \"end of next week\"), else \"\".
- One item per task: merge duplicates and restatements, most important first. An empty list is fine.";

/// The rules for notes on one chunk of a meeting too long for one request (`aiNotes`): the
/// request over every chunk's notes writes the answer from them alone.
pub const NOTES_RULES: &str = "\
You take notes on one part of a long meeting for a colleague who reads the notes on every part, in order, and writes from them alone what the meeting decided and who does what next: they never see the transcript.

The lines:
- One line per turn, \"Speaker: text\", unless every line is one speaker's. They come from automatic speech recognition: expect misheard words, missing punctuation and filler (um, uh, yeah, okay, you know). Read through the errors for the meaning; ignore filler and fragments that make no sense.
- A part repeats the last few lines of the part before, so a thought is not cut in two.

The notes, one point a line, each starting with \"- \":
- Decisions, and why.
- Commitments and requests: who will do what, and by when, with the speaker's label or name exactly as written in the lines.
- Open questions and disagreements.
- Positions, proposals and concerns, with who raised them.

Keep every number, date, price, name and product term exactly as said. Never invent anything that is not in the lines. Skip small talk. If the part has nothing of substance, write \"- Nothing of substance.\" Plain text in the language of the lines: no JSON, no headings.";

/// What a notes request asks for: [`NOTES_RULES`], and whose lines they are when `about` names a participant.
#[must_use]
pub fn notes_instructions(about: &str) -> String {
    if about.is_empty() {
        NOTES_RULES.to_owned()
    } else {
        format!("{NOTES_RULES}\n\nEvery line was said by {about}: note what they proposed, decided, took on, asked and objected to, and how they sounded.")
    }
}

/// What a notes request sends after the instructions: which part this is, how long the notes may be, and its lines.
#[must_use]
pub fn notes_text(part: u32, parts: u32, max: usize, lines: &str) -> String {
    format!("Part {part} of {parts}. Keep the notes under {max} characters.\n\nLines:\n{lines}")
}

/// What the request over every chunk's notes sends after the instructions: `head`, then each chunk's notes in order.
#[must_use]
pub fn notes_joined(head: &str, notes: &[String]) -> String {
    let parts = notes
        .iter()
        .enumerate()
        .map(|(i, n)| format!("Part {} of {}:\n{n}", i + 1, notes.len()))
        .collect::<Vec<_>>()
        .join("\n\n");
    format!("{head}\n\n{parts}")
}

/// What a summary over notes opens with: who spoke.
#[must_use]
pub fn summary_head(speakers: &[String]) -> String {
    format!(
        "Speakers (as labelled): {}\n\nThe meeting was too long for one request: notes taken on each part of it, in order.",
        speakers.join(", ")
    )
}

/// What a person's insights over notes open with.
#[must_use]
pub fn person_head(name: &str) -> String {
    format!("Notes on the lines said by {name}, taken on each part of the meeting, in order.")
}

/// A model's notes on one chunk: its answer without reasoning, at most `max` bytes as a request carries them.
pub fn parse_notes(content: &str, max: usize) -> Result<String, String> {
    let notes = without_thinking(content);
    let notes = cut_json(notes.trim(), max).trim();
    if notes.is_empty() {
        return Err("the model wrote no notes".to_owned());
    }
    Ok(notes.to_owned())
}

/// What a person request asks for: [`PERSON_RULES`], who the participant is, and the answer's shape.
#[must_use]
pub fn person_instructions(name: &str) -> String {
    format!(
        "{PERSON_RULES}\n\nYou describe one participant: {name}.\n\n\
         Answer with one JSON object and nothing else, no code fence and no text around it: \
         {{\"profile\": string, \"keyPoints\": [string], \"tone\": string, \
         \"emotions\": [{{\"label\": one of {groups}, \"share\": thousandths from 0 to 1000}}]}}. \
         Give at most 4 emotions; their shares sum to at most 1000.",
        groups = EMOTION_GROUPS.join(", "),
    )
}

/// What a summary request asks for: [`SUMMARY_RULES`] and the answer's shape.
#[must_use]
pub fn summary_instructions() -> String {
    format!(
        "{SUMMARY_RULES}\n\n\
         Answer with one JSON object and nothing else, no code fence and no text around it: \
         {{\"summary\": string (the TL;DR line, then the \"- \" lines, separated by \\n), \
         \"actions\": [at most {MAX_AI_ACTIONS} items, each {{\"text\": string, \"assignee\": string, \"due\": string}}]}}."
    )
}

/// The speaker labels of a transcript of `Speaker: text` lines, each once, in the order they first spoke.
#[must_use]
pub fn speakers_in(transcript: &str) -> Vec<String> {
    speakers_of(transcript.lines())
}

/// The speaker labels of `Speaker: text` lines, each once, in the order they first spoke.
#[must_use]
pub fn speakers_of<'a>(lines: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in lines {
        if let Some((who, _)) = line.split_once(": ") {
            let who = who.trim();
            if !who.is_empty() && who.len() <= 100 && !out.iter().any(|w| w == who) {
                out.push(who.to_owned());
            }
        }
    }
    out
}

/// What a summary request sends after the instructions: who spoke, then the transcript.
#[must_use]
pub fn summary_text(transcript: &str) -> String {
    format!("{}{transcript}", summary_around(&speakers_in(transcript)))
}

/// What a summary request sends before the transcript: who spoke.
#[must_use]
pub fn summary_around(speakers: &[String]) -> String {
    format!(
        "Speakers (as labelled): {}\n\nTranscript:\n",
        speakers.join(", ")
    )
}

/// What a person request sends after the instructions: the person's lines, one a line.
#[must_use]
pub fn person_text(name: &str, lines: &str) -> String {
    format!("Lines said by {name}:\n{lines}")
}

/// `content` without a model's `<think>…</think>` reasoning.
fn without_thinking(content: &str) -> String {
    let mut out = String::with_capacity(content.len());
    let mut rest = content;
    while let Some(at) = rest.find("<think>") {
        out.push_str(&rest[..at]);
        match rest[at..].find("</think>") {
            Some(end) => rest = &rest[at + end + "</think>".len()..],
            None => return out,
        }
    }
    out.push_str(rest);
    out
}

/// The JSON object in `content`, tolerating a code fence, reasoning or prose
/// around it: the span from the first `{` to the last `}`, else the first
/// balanced object that reads.
pub(crate) fn object_in(content: &str) -> Result<Value, String> {
    let content = without_thinking(content);
    let start = content.find('{').ok_or("the answer holds no JSON object")?;
    let end = content
        .rfind('}')
        .ok_or("the answer holds no JSON object")?;
    let whole = serde_json::from_str::<Value>(&content[start..=end.max(start)]);
    if let Ok(value @ Value::Object(_)) = whole {
        return Ok(value);
    }
    for (at, _) in content.match_indices('{') {
        if let Some(len) = balanced(&content[at..]) {
            if let Ok(value @ Value::Object(_)) =
                serde_json::from_str::<Value>(&content[at..at + len])
            {
                return Ok(value);
            }
        }
    }
    Err(match whole {
        Err(e) => format!("the answer's JSON does not read: {e}"),
        Ok(_) => "the answer holds no JSON object".to_owned(),
    })
}

/// The length of the `{…}` that opens `s`, braces in strings ignored.
fn balanced(s: &str) -> Option<usize> {
    let (mut depth, mut in_string, mut escaped) = (0usize, false, false);
    for (i, c) in s.char_indices() {
        if in_string {
            match (escaped, c) {
                (true, _) => escaped = false,
                (false, '\\') => escaped = true,
                (false, '"') => in_string = false,
                _ => {}
            }
            continue;
        }
        match c {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(i + 1);
                }
            }
            _ => {}
        }
    }
    None
}

/// A text field: a string, or a list of strings joined one a line (some models answer a list).
pub(crate) fn text_of(value: &Value) -> String {
    match value {
        Value::String(s) => s.trim().to_owned(),
        Value::Array(items) => items
            .iter()
            .map(text_of)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Object(o) => o.get("text").map(text_of).unwrap_or_default(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// The first of `keys` that `value` has, as text.
pub(crate) fn field(value: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|k| value.get(*k))
        .map(text_of)
        .unwrap_or_default()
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

/// Generic traits, not key points ("Is very engaged", "Communicates clearly").
fn generic(point: &str) -> bool {
    const TRAITS: [&str; 12] = [
        "engaged",
        "communicates well",
        "communicated well",
        "communicates clearly",
        "communicated clearly",
        "participated",
        "was positive",
        "is positive",
        "contributed to the discussion",
        "shared their thoughts",
        "was helpful",
        "is helpful",
    ];
    let lower = point.to_lowercase();
    TRAITS.iter().any(|t| lower.contains(t))
}

/// A person answer, kept to what the contract stores: known emotion groups only,
/// shares clamped to 1000, at most `max_emotions`; key points without generic
/// traits or repeats, at most `max_points`.
pub fn parse_person(
    content: &str,
    max_emotions: usize,
    max_points: usize,
) -> Result<AiPerson, String> {
    let value = object_in(content)?;
    let mut emotions: Vec<AiEmotion> = value
        .get("emotions")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|e| {
                    let label = field(e, &["label"]).to_lowercase();
                    let share = e.get("share").and_then(Value::as_f64)?;
                    EMOTION_GROUPS.contains(&label.as_str()).then(|| AiEmotion {
                        label,
                        // Clamped to 0..=1000 first, so the cast cannot truncate.
                        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                        share: share.clamp(0.0, 1_000.0).round() as u32,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    emotions.sort_by_key(|e| std::cmp::Reverse(e.share));
    emotions.truncate(max_emotions);
    let mut seen = std::collections::BTreeSet::new();
    let key_points: Vec<String> = value
        .get("keyPoints")
        .or_else(|| value.get("key_points"))
        .map(text_of)
        .unwrap_or_default()
        .lines()
        .map(|k| {
            k.trim()
                .trim_start_matches(['-', '*', '•'])
                .trim()
                .to_owned()
        })
        .filter(|k| !k.is_empty() && !generic(k) && seen.insert(k.to_lowercase()))
        .take(max_points)
        .collect();
    Ok(AiPerson {
        tone: field(&value, &["tone"]),
        profile: field(&value, &["profile"]),
        emotions,
        key_points,
    })
}

/// Speaker labels and groups that are not one person to give a task to.
const NOBODY: [&str; 13] = [
    "others",
    "other",
    "everyone",
    "everybody",
    "all",
    "team",
    "the team",
    "we",
    "us",
    "someone",
    "somebody",
    "unknown",
    "none",
];

/// `assignee` if the transcript names them (a speaker label or a name said
/// in it), else "": an owner is never a guess.
#[must_use]
pub fn grounded_assignee(assignee: &str, transcript: &str) -> String {
    let name = assignee
        .split('(')
        .next()
        .unwrap_or_default()
        .trim()
        .trim_matches(|c: char| !c.is_alphanumeric());
    if name.is_empty() || NOBODY.contains(&name.to_lowercase().as_str()) {
        return String::new();
    }
    let first = name
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .next()
        .unwrap_or_default()
        .to_lowercase();
    if first.chars().count() < 2 {
        return String::new();
    }
    let said = transcript
        .to_lowercase()
        .split(|c: char| !(c.is_alphanumeric() || c == '\''))
        .any(|w| w == first);
    if said {
        name.to_owned()
    } else {
        String::new()
    }
}

/// Ideas, not tasks: "Think about a yearly plan", "Consider moving the call".
fn vague(task: &str) -> bool {
    const IDEAS: [&str; 7] = [
        "think about",
        "consider",
        "maybe",
        "perhaps",
        "possibly",
        "keep in mind",
        "try to think",
    ];
    let lower = task.to_lowercase();
    IDEAS.iter().any(|i| lower.starts_with(i))
}

/// A task with its deadline in words, when the text does not say it already: "Send the deck (by Friday)".
fn with_due(text: &str, due: &str) -> String {
    let due = due.trim().trim_end_matches('.');
    if due.is_empty() || text.to_lowercase().contains(&due.to_lowercase()) {
        return text.to_owned();
    }
    let lower = due.to_lowercase();
    if ["by ", "before ", "until ", "on "]
        .iter()
        .any(|p| lower.starts_with(p))
    {
        format!("{text} ({due})")
    } else {
        format!("{text} (by {due})")
    }
}

/// A summary answer against the transcript it was asked about: the summary
/// as written; at most [`MAX_AI_ACTIONS`] action items, each once, ideas
/// dropped, the deadline in the text, and an owner only when the transcript
/// names them ([`grounded_assignee`]).
pub fn parse_summary(content: &str, transcript: &str) -> Result<AiSummary, String> {
    let value = object_in(content)?;
    let summary = field(&value, &["summary", "tldr"]).replace('\r', "");
    let mut seen = std::collections::BTreeSet::new();
    let actions = value
        .get("actions")
        .or_else(|| value.get("actionItems"))
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter_map(|a| {
            let text = match a {
                Value::String(s) => s.trim().to_owned(),
                _ => field(a, &["text", "task"]),
            };
            let text = text.trim_end_matches(['.', ';']).trim().to_owned();
            if text.is_empty() || vague(&text) {
                return None;
            }
            let key: String = text
                .to_lowercase()
                .chars()
                .filter(|c| c.is_alphanumeric())
                .collect();
            if !seen.insert(key) {
                return None;
            }
            Some(AiAction {
                text: with_due(&text, &field(a, &["due", "deadline"])),
                assignee: grounded_assignee(&field(a, &["assignee", "owner"]), transcript),
            })
        })
        .take(MAX_AI_ACTIONS)
        .collect();
    Ok(AiSummary { summary, actions })
}

/// `s` cut to at most `max` characters.
#[must_use]
pub fn cut(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

// ── Cloud transcripts ───────────────────────────────────────────────────────

/// A stretch of a Cloud AI transcript, in seconds from the start of its piece.
#[derive(Clone, Debug, PartialEq)]
pub struct Timed {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// A transcript line ready to store: from and to the recording's start, in ms.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TimedLine {
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
}

/// `seconds` as whole ms; a negative or non-finite time is 0.
fn to_ms(seconds: f64) -> u32 {
    if !seconds.is_finite() || seconds <= 0.0 {
        return 0;
    }
    let ms = (seconds * 1000.0).round();
    if ms >= f64::from(u32::MAX) {
        u32::MAX
    } else {
        ms as u32
    }
}

/// How strongly a text may be cut after `word`: a sentence end, a clause break, or neither.
fn break_strength(word: &str) -> u8 {
    let bare = word.trim_end_matches(['"', '\'', ')', ']']);
    match bare.chars().last() {
        Some('.' | '!' | '?' | '…') => 3,
        Some(',' | ';' | ':' | '—' | '–' | '-') => 2,
        _ => 1,
    }
}

/// `text` in about `parts` runs of similar length, cut at the strongest break near
/// each target (the page's `splitSentences` in app/src/lib/upload.ts).
fn split_sentences(text: &str, parts: usize) -> Vec<String> {
    let words: Vec<&str> = text.split(' ').collect();
    if parts <= 1 || words.len() <= 1 {
        return vec![text.to_owned()];
    }
    let target = text.chars().count() as f64 / parts as f64;
    let mut out: Vec<String> = Vec::new();
    let mut cur: Vec<&str> = Vec::new();
    let mut len = 0usize;
    for (i, w) in words.iter().enumerate() {
        cur.push(w);
        len += w.chars().count() + 1;
        if out.len() >= parts - 1 || i == words.len() - 1 {
            continue;
        }
        let strength = break_strength(w);
        let l = len as f64;
        if (l >= target * 0.7 && strength == 3)
            || (l >= target * 0.9 && strength >= 2)
            || l >= target * 1.1
        {
            out.push(cur.join(" "));
            cur.clear();
            len = 0;
        }
    }
    if !cur.is_empty() {
        out.push(cur.join(" "));
    }
    out
}

/// A piece's transcript as lines of the recording: each stretch moved by `offset_ms`
/// (where the piece starts), in time order, empty ones dropped, and one longer than
/// `max_line_ms` split at sentence ends, then clause breaks, then words, with its time
/// shared out by length; a few words over a long stretch stay one line (6 words or
/// more a line). The page splits its own lines the same way (`toSegmentInputs`).
#[must_use]
pub fn cloud_lines(offset_ms: u32, stretches: &[Timed], max_line_ms: u32) -> Vec<TimedLine> {
    let mut sorted: Vec<&Timed> = stretches.iter().collect();
    sorted.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut out = Vec::new();
    for s in sorted {
        let text = s.text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() {
            continue;
        }
        let start = offset_ms.saturating_add(to_ms(s.start));
        let end = offset_ms.saturating_add(to_ms(s.end.max(s.start)));
        let span = end - start;
        let words = text.split(' ').count();
        let by_time = span.div_ceil(max_line_ms.max(1)) as usize;
        let parts = by_time.min((words / 6).max(1));
        let pieces = if parts > 1 {
            split_sentences(&text, parts)
        } else {
            vec![text]
        };
        let total = pieces
            .iter()
            .map(|p| p.chars().count())
            .sum::<usize>()
            .max(1) as u64;
        let mut at = start;
        let last = pieces.len() - 1;
        for (i, p) in pieces.into_iter().enumerate() {
            let next = if i == last {
                end
            } else {
                let share = u64::from(span) * p.chars().count() as u64 / total;
                at.saturating_add(u32::try_from(share).unwrap_or(u32::MAX))
                    .min(end)
            };
            out.push(TimedLine {
                start_ms: at,
                end_ms: next.max(at),
                text: p,
            });
            at = next;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mentions_finds_what_contains_finds() {
        let texts = [
            "",
            "d",
            "due",
            "residue",
            "we'll ship it monday",
            "next  step",
            "no match here",
            "the deadline is due",
            "Quarter",
            "a quarter",
            "hmm i'll",
            "it costs too much",
        ];
        for text in texts {
            let lower = text.to_lowercase();
            for words in [&DECISION_WORDS[..], &DATE_WORDS[..]] {
                let naive = words.iter().any(|w| lower.contains(w));
                assert_eq!(mentions(&lower, words), naive, "{text:?}");
            }
        }
    }

    #[test]
    fn notes_over_the_room_are_cut_to_fit_one_request() {
        let instructions = summary_instructions();
        let short = vec!["- Priya sends the contract.".to_owned(); 3];
        assert_eq!(
            notes_fitting(&instructions, "head", &short),
            notes_joined("head", &short)
        );
        let long = vec!["- point\n".repeat(2_000); 12];
        let text = notes_fitting(&instructions, "head", &long);
        assert!(text.starts_with("head\n\nPart 1 of 12:\n- point"));
        assert!(prompt_bytes(&instructions, &text) <= MAX_PROMPT_BYTES);
    }

    fn timed(start: f64, end: f64, text: &str) -> Timed {
        Timed {
            start,
            end,
            text: text.to_owned(),
        }
    }

    #[test]
    fn cloud_lines_move_by_the_piece_and_come_in_time_order() {
        let lines = cloud_lines(
            60_000,
            &[
                timed(4.2, 6.0, "  second   line "),
                timed(0.0, 3.5, "First line."),
                timed(7.0, 7.5, "   "),
            ],
            12_000,
        );
        assert_eq!(
            lines,
            vec![
                TimedLine {
                    start_ms: 60_000,
                    end_ms: 63_500,
                    text: "First line.".into()
                },
                TimedLine {
                    start_ms: 64_200,
                    end_ms: 66_000,
                    text: "second line".into()
                },
            ]
        );
        // Times the model got wrong do not run backwards or below the piece.
        let odd = cloud_lines(1_000, &[timed(-1.0, f64::NAN, "Hi there")], 12_000);
        assert_eq!((odd[0].start_ms, odd[0].end_ms), (1_000, 1_000));
    }

    #[test]
    fn a_long_stretch_is_split_at_sentence_ends_with_its_time_shared() {
        let text = "We looked at the numbers for the quarter today. They are better than we hoped for. \
                    Sales went up in every region we sell in. Next we plan the launch for the spring.";
        let lines = cloud_lines(0, &[timed(0.0, 28.0, text)], 12_000);
        assert_eq!(lines.len(), 3, "{lines:?}");
        assert!(
            lines.iter().all(|l| l.end_ms - l.start_ms <= 12_000),
            "{lines:?}"
        );
        assert_eq!(lines[0].start_ms, 0);
        assert_eq!(lines[2].end_ms, 28_000);
        for pair in lines.windows(2) {
            assert_eq!(pair[0].end_ms, pair[1].start_ms);
        }
        assert!(lines[0].text.ends_with('.'), "{lines:?}");
        assert_eq!(
            lines
                .iter()
                .map(|l| l.text.as_str())
                .collect::<Vec<_>>()
                .join(" "),
            text.split_whitespace().collect::<Vec<_>>().join(" ")
        );
        // A few words over a long stretch stay one line.
        assert_eq!(
            cloud_lines(0, &[timed(0.0, 25.0, "Okay, sure.")], 12_000).len(),
            1
        );
    }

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
    fn a_request_is_chat_with_the_text() {
        let body: Value =
            serde_json::from_slice(&request_body_with("m", "do", "text", PERSON_TOKENS)).unwrap();
        assert_eq!(body["model"], "m");
        assert_eq!(body["messages"][0]["role"], "system");
        assert_eq!(body["messages"][1]["content"], "text");
        // Private Inference refuses a field it does not know.
        let keys: Vec<&String> = body.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["max_tokens", "messages", "model", "temperature"]);
        // Sized as Private Inference counts a prompt: its messages, as JSON.
        let counted = serde_json::to_vec(&body["messages"]).unwrap().len();
        assert_eq!(counted, prompt_bytes("do", "text"));
    }

    #[test]
    fn text_is_measured_as_json_carries_it() {
        for s in [
            "plain",
            "quote \" and \\ slash",
            "new\nline\ttab",
            "bell \u{7}",
            "héllo ✓",
        ] {
            assert_eq!(
                json_len(s),
                serde_json::to_string(s).unwrap().len() - 2,
                "{s:?}"
            );
        }
        assert_eq!(cut_json("ab\ncd", 3), "ab");
        assert_eq!(cut_json("ab\ncd", 4), "ab\n");
        assert_eq!(cut_json("é", 1), "");
        let instructions = summary_instructions();
        let room = room(&instructions, "");
        let fits = |text: String| lines_fit(&instructions, "", &[text]);
        assert!(fits("x".repeat(room)));
        assert!(!fits("x".repeat(room + 1)));
        assert!(!fits("\"".repeat(room / 2 + 1)));
        // Lines are measured as they are joined.
        let lines = vec!["a\"b".to_owned(), "c".to_owned()];
        assert_eq!(
            lines_fit(&instructions, "", &lines),
            json_len(&lines.join("\n")) <= room
        );
        assert!(lines_fit(
            &instructions,
            "",
            &["x".repeat(room - 3), "y".to_owned()]
        ));
        assert!(!lines_fit(
            &instructions,
            "",
            &["x".repeat(room - 2), "y".to_owned()]
        ));
    }

    #[test]
    fn a_long_transcript_is_split_in_order_with_an_overlap_and_nothing_left_out() {
        let lines: Vec<String> = (0..1000)
            .map(|i| format!("Tom: line {i:04} \"{}\"", "x".repeat(80)))
            .collect();
        let chunks = split(&lines, 10_000);
        assert!(chunks.len() > 1);
        for c in &chunks {
            assert!(json_len(c) <= 10_000, "{}", json_len(c));
        }
        // Every line is in a chunk, in order; each chunk repeats the end of the one before.
        let mut seen: Vec<&str> = Vec::new();
        for (i, c) in chunks.iter().enumerate() {
            let here: Vec<&str> = c.lines().collect();
            if i > 0 {
                assert_eq!(here[..CHUNK_OVERLAP], seen[seen.len() - CHUNK_OVERLAP..]);
                seen.extend(&here[CHUNK_OVERLAP..]);
            } else {
                seen.extend(&here);
            }
        }
        assert_eq!(seen, lines.iter().map(String::as_str).collect::<Vec<_>>());
        // A line over the room goes alone, and the rest still move on.
        let wide = vec!["x".repeat(50), "y".repeat(5), "z".repeat(5)];
        assert_eq!(
            split(&wide, 20),
            [
                "x".repeat(50),
                format!("{}\n{}", "y".repeat(5), "z".repeat(5))
            ]
        );
    }

    #[test]
    fn the_request_over_every_chunks_notes_fits() {
        let lines: Vec<String> = (0..MAX_PROMPT_BYTES / 16)
            .map(|i| format!("Tom: point {i} {}", "y".repeat(90)))
            .collect();
        let instructions = summary_instructions();
        let head = summary_head(&speakers_of(lines.iter().map(String::as_str)));
        let (chunks, max) = chunks(&lines, "", &instructions, &head, 1);
        assert!(chunks.len() >= 5, "{}", chunks.len());
        let around = notes_text(chunks.len() as u32, chunks.len() as u32, max, "");
        for c in &chunks {
            assert!(lines_fit(
                &notes_instructions(""),
                &around,
                std::slice::from_ref(c)
            ));
        }
        // Notes at their most, quotes and newlines included, still fit one request.
        let wordy = "- \"a\"\n".repeat(max);
        let notes: Vec<String> = chunks
            .iter()
            .map(|_| parse_notes(&wordy, max).unwrap())
            .collect();
        assert!(lines_fit(&instructions, "", &[notes_joined(&head, &notes)]));
        assert!(notes_joined(&head, &notes).starts_with("Speakers (as labelled): Tom\n"));
    }

    #[test]
    fn notes_are_the_answer_without_reasoning() {
        assert_eq!(
            parse_notes("<think>hmm</think>\n- Eve sends the deck.\n", 100).unwrap(),
            "- Eve sends the deck."
        );
        assert!(parse_notes("<think>only thinking</think>", 100).is_err());
        assert_eq!(parse_notes("- abcdef", 4).unwrap(), "- ab");
        assert!(notes_instructions("Eve").contains("Every line was said by Eve"));
        assert!(!notes_instructions("Eve").contains("one participant"));
    }

    #[test]
    fn answers_are_read_and_kept_to_what_is_stored() {
        let content = "```json\n{\"tone\":\"Curious\",\"profile\":\"Asked a lot.\",\"emotions\":[{\"label\":\"neutral\",\"share\":300},{\"label\":\"Curious\",\"share\":5000},{\"label\":\"joy\",\"share\":10}],\"keyPoints\":[\"one\",\"\",\"two\"]}\n```";
        let p = parse_person(content, 8, 5).unwrap();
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

        let s = parse_summary(
            r#"{"summary":"We met.","actions":[{"text":"Send the deck","assignee":"Eve"},{"text":" "}]}"#,
            "you: Eve, can you send the deck?",
        )
        .unwrap();
        assert_eq!(s.summary, "We met.");
        assert_eq!(
            s.actions,
            [AiAction {
                text: "Send the deck".into(),
                assignee: "Eve".into()
            }]
        );
        assert!(parse_summary("no json here", "").is_err());
    }

    #[test]
    fn the_rules_say_what_a_good_answer_is() {
        let summary = summary_instructions();
        for rule in [
            "TL;DR",
            "3 to 5",
            "The meeting discussed",
            "never guess",
            "\"due\"",
            "language of the transcript",
            "speech recognition",
            "at most 10 items",
        ] {
            assert!(summary.contains(rule), "summary rules say {rule}");
        }
        let person = person_instructions("Eve");
        for rule in [
            "one participant",
            "Eve",
            "2 to 5",
            "is engaged",
            "\"keyPoints\"",
        ] {
            assert!(person.contains(rule), "person rules say {rule}");
        }
        assert_eq!(
            summary_text("Eve: Hi.\nyou: Hello: there.\nEve: Bye."),
            "Speakers (as labelled): Eve, you\n\nTranscript:\nEve: Hi.\nyou: Hello: there.\nEve: Bye."
        );
    }

    #[test]
    fn messy_summary_answers_are_read_and_checked_against_the_transcript() {
        let transcript = "Eve Parker: I'll send the pricing deck by Friday.\n\
                          you: John, can you book the venue?\n\
                          others: yeah we should think about a yearly plan";
        let content = "<think>The user wants {json}.</think>Sure! Here it is:\n```json\n{\"summary\": [\"Pricing deck due Friday.\", \"- Venue still to book.\"], \
             \"actions\": [\
               {\"text\": \"Send the pricing deck.\", \"assignee\": \"Eve Parker\", \"due\": \"Friday\"},\
               {\"text\": \"send the pricing deck\", \"assignee\": \"Eve\", \"due\": \"\"},\
               {\"text\": \"Book the venue\", \"assignee\": \"John (host)\", \"due\": \"by next week\"},\
               {\"text\": \"Think about a yearly plan\", \"assignee\": \"others\"},\
               {\"text\": \"Update the roadmap\", \"assignee\": \"Priya\"},\
               {\"text\": \"Draft the budget\", \"assignee\": \"others\"}\
             ]}\n```\nLet me know if you need more {details}.";
        let s = parse_summary(content, transcript).unwrap();
        assert_eq!(
            s.summary,
            "Pricing deck due Friday.\n- Venue still to book."
        );
        let got: Vec<(&str, &str)> = s
            .actions
            .iter()
            .map(|a| (a.text.as_str(), a.assignee.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                ("Send the pricing deck (by Friday)", "Eve Parker"),
                ("Book the venue (by next week)", "John"),
                // A name nobody said, and a group, are no owner.
                ("Update the roadmap", ""),
                ("Draft the budget", ""),
            ]
        );
        assert_eq!(grounded_assignee("you", transcript), "you");
        assert_eq!(grounded_assignee("Everyone", transcript), "");
        assert!(parse_summary("```\nnot json {at all\n```", "").is_err());
    }

    #[test]
    fn person_answers_drop_generic_traits_and_repeats() {
        let p = parse_person(
            "Here you go: {\"profile\": \"Led the pricing talk.\", \"tone\": \"concerned\", \
             \"emotions\": [{\"label\": \"concerned\", \"share\": 612.4}, {\"label\": \"positive\", \"share\": -5}], \
             \"keyPoints\": [\"Proposed 15 dollars a month for teams.\", \"Is very engaged.\", \
             \"Communicates clearly with the team.\", \"proposed 15 dollars a month for teams.\", \"Asked who owns the launch on May 3.\"]}",
            8,
            5,
        )
        .unwrap();
        assert_eq!(p.profile, "Led the pricing talk.");
        assert_eq!(
            p.key_points,
            [
                "Proposed 15 dollars a month for teams.",
                "Asked who owns the launch on May 3."
            ]
        );
        assert_eq!(
            p.emotions,
            [
                AiEmotion {
                    label: "concerned".into(),
                    share: 612
                },
                AiEmotion {
                    label: "positive".into(),
                    share: 0
                }
            ]
        );
    }

    #[test]
    fn a_long_transcript_keeps_its_decisions_and_drops_filler_first() {
        let mut lines: Vec<String> = Vec::new();
        for i in 0..2000 {
            lines.push(if i % 100 == 42 {
                format!("Eve: Decision {i:04}: we will ship the beta on Friday for 40 dollars.")
            } else if i % 2 == 0 {
                "John: Yeah, okay.".to_owned()
            } else {
                format!("John: some talk {i:04} about nothing much at all in here")
            });
        }
        let fitted = fit_lines(&lines, 20_000);
        assert!(fitted.len() <= 20_000);
        for i in (42..2000).step_by(100) {
            assert!(fitted.contains(&format!("Decision {i:04}")), "kept {i}");
        }
        assert!(!fitted.contains("Yeah, okay."));
        assert_eq!(informative("Eve: Um, yeah. Okay!"), 0);
        assert!(informative("you: Can you send it by Friday?") > informative("you: nice weather"));
    }
}
