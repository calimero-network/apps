//! What a lens asks a model about the calls in a collection, and how it reads the answers.
//!
//! A collection of kind `interview` carries a brief ([`crate::Brief`]): the
//! role, what it needs, what to look for, questions to cover and weighted
//! criteria. Reading the collection is two passes:
//!
//! 1. One request per call ([`review_instructions`], [`review_text`]): the
//!    call's transcript, its lines numbered, for one person (the candidate):
//!    each question they answered graded 0–5 against the brief, with quoted
//!    lines, and each criterion. [`parse_review`] reads the answer, tolerating
//!    prose, code fences and loose JSON. Attitude is not the model's: the page
//!    works it out from the emotion model and talk stats, deterministically,
//!    and sends it with the request.
//! 2. One request over every call's review ([`rank_instructions`],
//!    [`rank_text`]): the order is the scores' ([`rank`], a weighted sum in
//!    code); the model only writes why the best fit fits and each candidate's
//!    main risk, from those scores and the evidence ([`parse_rank`]). The top
//!    score stands in when it names nobody.
//!
//! The page runs the same prompts on a model in the browser (`app/src/lib/lens.ts`);
//! the contract runs them on Cloud AI. Everything here is pure, so it is tested on the host.

use serde_json::Value;

use crate::ai::{field, object_in, text_of};
use crate::{AnswerReview, Brief, CriterionScore, Quote, Score};

/// The most transcript text one call's request carries, in bytes: the brief
/// and the instructions take the rest of the node's 64 KiB request body.
pub const MAX_LENS_TEXT: usize = 40 * 1024;

/// The most tokens one lens answer may take: a dozen answers with quotes.
pub const MAX_LENS_ANSWER_TOKENS: u32 = 3_000;

/// Answers and quotes a review keeps.
pub const MAX_ANSWERS: usize = 12;
pub const MAX_QUOTES: usize = 3;
/// Characters of a note, a quote, a risk, a summary.
pub const MAX_NOTE: usize = 600;
pub const MAX_QUOTE: usize = 300;
pub const MAX_REASON: usize = 1_000;

/// The Cloud AI models a lens may ask: NEAR AI's private models (`owned_by`
/// `nearai`, run in NEAR's TEE), never the proxied third-party ones. The first
/// is the default: JSON mode and structured outputs, a 1M-token context, cheap.
pub const LENS_MODELS: [&str; 4] = [
    "z-ai/glm-5.3-flash",
    "Qwen/Qwen3.8-27B",
    "deepseek-ai/DeepSeek-V4.1-Flash-1017",
    "Qwen/Qwen3.6-35B-A3B-FP8",
];

/// Whether a lens may ask `model`.
#[must_use]
pub fn allowed_model(model: &str) -> bool {
    LENS_MODELS.contains(&model)
}

/// A line's role in the call, as every prompt labels it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Interviewer,
    Candidate,
}

/// How the overall score weighs attitude, knowledge and the brief's criteria, in percent.
pub const ATTITUDE_WEIGHT: u32 = 25;
pub const KNOWLEDGE_WEIGHT: u32 = 35;
pub const CRITERIA_WEIGHT: u32 = 40;

/// The rules for one call's review. The answer's shape is added by [`review_instructions`].
pub const REVIEW_RULES: &str = "\
You help a hiring team read one interview. You grade what one person, the candidate, answered, against the team's brief for the role. You are an assistant: be fair, specific and cautious, and base every judgement on what the candidate said in this call.

The transcript:
- One line per turn: \"[N] m:ss INTERVIEWER (Name): text\" or \"[N] m:ss CANDIDATE (Name): text\", where N is the line number. The roles are confirmed by the team. It comes from automatic speech recognition: expect misheard words and filler. Read through the errors; never hold transcription errors against the candidate.
- Questions come only from INTERVIEWER lines. Only CANDIDATE lines are graded: INTERVIEWER lines are never graded, quoted as evidence or credited to the candidate, even when they explain or hint at an answer.
- Long calls are shortened to their most informative lines, so gaps are normal.

What to judge:
- \"answers\": each substantive question the interviewers asked that the candidate answered, in the order asked. For each: the question in a few words, how correct and deep the answer was (a score), one sentence on why, and up to 2 short quotes of the candidate's own words with their line number N. Skip small talk.
- \"criteria\": each criterion of the brief, by its exact name, with a score and one sentence. If the call gives no evidence for a criterion, leave it out rather than guess.
- \"risk\": the main risk or open question about this candidate for this role, in one sentence.
- \"summary\": two sentences on how the candidate came across for this role.

Scores are whole numbers from 0 (wrong or no answer) to 5 (correct, deep and specific). Never invent facts, quotes or line numbers. Quotes are copied word for word from CANDIDATE lines, with that line's N; a quote that is not in a CANDIDATE line is discarded. Write in the language of the transcript.";

/// The rules for the comparison pass. The answer's shape is added by [`rank_instructions`].
pub const RANK_RULES: &str = "\
You help a hiring team compare the candidates it interviewed for one role. Each candidate is listed in score order with the scores (0 to 100) computed from their interview and the evidence quoted from it. The order is already decided by the scores; do not change it. Write two things: why the best fit fits the role, in two or three sentences that compare them with the others using the brief's priorities, and each candidate's main risk for this role, in one sentence. This is a recommendation for the team, not a decision: say what the team should still check. Never invent facts that are not in the scores, notes or evidence.";

/// The brief as the model reads it.
#[must_use]
pub fn brief_text(brief: &Brief) -> String {
    let mut out = format!("Role: {}\n", or_dash(&brief.role));
    if !brief.needs.trim().is_empty() {
        out.push_str(&format!("What the role needs: {}\n", brief.needs.trim()));
    }
    if !brief.look_for.trim().is_empty() {
        out.push_str(&format!("What to look for: {}\n", brief.look_for.trim()));
    }
    if !brief.questions.is_empty() {
        out.push_str("Questions or topics the interview should cover:\n");
        for q in &brief.questions {
            out.push_str(&format!("- {}\n", q.trim()));
        }
    }
    if !brief.criteria.is_empty() {
        out.push_str("Criteria (weight 1 to 5):\n");
        for c in &brief.criteria {
            out.push_str(&format!("- {} (weight {})\n", c.name.trim(), c.weight));
        }
    }
    out
}

fn or_dash(s: &str) -> &str {
    let s = s.trim();
    if s.is_empty() {
        "-"
    } else {
        s
    }
}

/// What one call's request asks: [`REVIEW_RULES`], the brief, who the candidate is, and the answer's shape.
#[must_use]
pub fn review_instructions(brief: &Brief, candidate: &str) -> String {
    format!(
        "{REVIEW_RULES}\n\nThe brief:\n{brief}\nThe candidate is: {candidate}.\n\n\
         Answer with one JSON object and nothing else, no code fence and no text around it: \
         {{\"answers\": [at most {MAX_ANSWERS} items, each {{\"question\": string, \"score\": 0-5, \"note\": string, \
         \"quotes\": [{{\"line\": N, \"text\": string}}]}}], \
         \"criteria\": [{{\"name\": string, \"score\": 0-5, \"note\": string}}], \
         \"risk\": string, \"summary\": string}}.",
        brief = brief_text(brief),
    )
}

/// One transcript line as the model reads it: `[N] m:ss Speaker: text`.
#[must_use]
pub fn line(seq: u32, start_ms: u32, role: Role, name: &str, text: &str) -> String {
    let s = start_ms / 1_000;
    let role = match role {
        Role::Interviewer => "INTERVIEWER",
        Role::Candidate => "CANDIDATE",
    };
    format!(
        "[{seq}] {}:{:02} {role} ({name}): {}",
        s / 60,
        s % 60,
        text.trim()
    )
}

/// The candidate's lines in a transcript made of [`line`]s: number and text.
#[must_use]
pub fn candidate_lines(text: &str) -> Vec<(u32, String)> {
    text.lines()
        .filter_map(|l| {
            let seq: u32 = l.strip_prefix('[')?.split_once(']')?.0.parse().ok()?;
            let (_, rest) = l.split_once(" CANDIDATE (")?;
            let (_, said) = rest.split_once("): ")?;
            Some((seq, said.to_owned()))
        })
        .collect()
}

/// Lower case, words separated by single spaces, punctuation at the ends dropped: how quotes are matched.
fn plain(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
        .trim_matches(|c: char| !c.is_alphanumeric())
        .to_owned()
}

/// How sure an answer's grade is, 0–100: 100 with its evidence checked, less
/// for each quote that did not hold up, 50 with no evidence at all.
#[must_use]
pub fn confidence(kept: usize, dropped: usize) -> u32 {
    if kept == 0 && dropped == 0 {
        return 50;
    }
    // At most MAX_QUOTES-ish items each.
    #[allow(clippy::cast_possible_truncation)]
    let lost = (dropped as u32).saturating_mul(30);
    if kept == 0 {
        20u32.saturating_sub(lost / 10)
    } else {
        100u32.saturating_sub(lost)
    }
}

/// What one call's request sends after the instructions.
#[must_use]
pub fn review_text(title: &str, lines: &str) -> String {
    format!("Call: {title}\n\nTranscript:\n{lines}")
}

/// The scale the model grades on: 0 to this.
pub const SCALE: f64 = 5.0;

/// A 0–5 score (or "4/5", "8/10", a percentage) as 0–100.
#[must_use]
pub fn score_of(value: &Value) -> Option<u32> {
    let pct = match value {
        Value::Number(n) => on_scale(n.as_f64()?),
        Value::String(s) => {
            let s = s.trim();
            if let Some(p) = s.strip_suffix('%') {
                p.trim().parse::<f64>().ok()?
            } else if let Some((a, b)) = s.split_once('/') {
                let (a, b) = (a.trim().parse::<f64>().ok()?, b.trim().parse::<f64>().ok()?);
                if b <= 0.0 {
                    return None;
                }
                a / b * 100.0
            } else {
                on_scale(s.parse::<f64>().ok()?)
            }
        }
        Value::Object(o) => return o.get("score").and_then(score_of),
        _ => return None,
    };
    if !pct.is_finite() || !(0.0..=100.0).contains(&pct) {
        return None;
    }
    // In 0..=100 by the check above.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    Some(pct.round() as u32)
}

/// A bare number: on the 0–5 scale, else a percentage.
fn on_scale(n: f64) -> f64 {
    if (0.0..=SCALE).contains(&n) {
        n / SCALE * 100.0
    } else {
        n
    }
}

/// The line number a quote names: `12`, `"12"`, `"#12"`, `"[12]"`.
fn line_of(value: &Value) -> Option<u32> {
    match value {
        Value::Number(n) => n.as_u64().and_then(|n| u32::try_from(n).ok()),
        Value::String(s) => s
            .trim()
            .trim_start_matches(['[', '#'])
            .trim_end_matches(']')
            .trim()
            .parse()
            .ok(),
        _ => None,
    }
}

/// Lower-case letters and digits only: how criterion names are matched.
fn norm(s: &str) -> String {
    s.chars()
        .filter(char::is_ascii_alphanumeric)
        .collect::<String>()
        .to_lowercase()
}

/// A call's review as the model answered it, before the contract adds who and when.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ParsedReview {
    pub attitude: Option<Score>,
    pub answers: Vec<AnswerReview>,
    pub criteria: Vec<CriterionScore>,
    pub risk: String,
    pub summary: String,
}

/// Reads one call's answer. `candidate` holds the candidate's lines the model
/// was shown: `(seq, startMs, text)`. Every quote is checked in code: it must
/// be found (case and spacing aside) in a candidate line, and it is pointed at
/// that line; a quote of an interviewer line, of a line not shown or of words
/// nobody said is dropped and lowers the answer's `confidence`. Criteria are
/// kept only when they name one of the brief's, in the brief's order.
pub fn parse_review(
    content: &str,
    brief: &Brief,
    candidate: &[(u32, u32, String)],
) -> Result<ParsedReview, String> {
    let value = object_in(content)?;
    let attitude = value
        .get("attitude")
        .and_then(|a| {
            score_of(a).map(|score| Score {
                score,
                note: cut(&field(a, &["note", "why", "comment"]), MAX_NOTE),
            })
        })
        .or_else(|| {
            value
                .get("attitudeScore")
                .and_then(score_of)
                .map(|score| Score {
                    score,
                    note: String::new(),
                })
        });

    let answer_list = ["answers", "questions", "knowledge"]
        .iter()
        .find_map(|k| value.get(*k).and_then(Value::as_array))
        .cloned()
        .unwrap_or_default();
    let mut answers = Vec::new();
    for a in answer_list {
        let question = cut(&field(&a, &["question", "topic", "q"]), MAX_NOTE);
        let Some(score) = a.get("score").and_then(score_of) else {
            continue;
        };
        if question.is_empty() {
            continue;
        }
        let mut quotes: Vec<Quote> = Vec::new();
        let mut dropped = 0usize;
        let quote_list = ["quotes", "evidence", "quote"]
            .iter()
            .find_map(|k| a.get(*k))
            .cloned()
            .unwrap_or(Value::Null);
        let quote_items = match quote_list {
            Value::Array(items) => items,
            Value::Null => Vec::new(),
            other => vec![other],
        };
        for q in quote_items {
            let (seq, text) = match &q {
                Value::Object(_) => (
                    ["line", "seq", "n"]
                        .iter()
                        .find_map(|k| q.get(*k).and_then(line_of)),
                    field(&q, &["text", "quote"]),
                ),
                Value::String(s) => {
                    // "[12] words": a line number in front.
                    let s = s.trim();
                    let seq = s
                        .strip_prefix('[')
                        .and_then(|r| r.split_once(']'))
                        .and_then(|(n, _)| n.trim().trim_start_matches('#').parse().ok());
                    let text = s.split_once(']').map_or(s, |(_, t)| t).trim().to_owned();
                    (seq, text)
                }
                _ => (None, String::new()),
            };
            let text = cut(text.trim().trim_matches('"'), MAX_QUOTE);
            let said = plain(&text);
            // The named line if the words are in it, else any candidate line that has them.
            let found = candidate
                .iter()
                .find(|(s, _, t)| Some(*s) == seq && !said.is_empty() && plain(t).contains(&said))
                .or_else(|| {
                    candidate
                        .iter()
                        .find(|(_, _, t)| !said.is_empty() && plain(t).contains(&said))
                });
            let Some(&(seq, start_ms, _)) = found else {
                dropped += 1;
                continue;
            };
            if quotes.iter().any(|x| x.seq == seq) {
                continue;
            }
            quotes.push(Quote {
                seq,
                start_ms,
                text,
            });
            if quotes.len() >= MAX_QUOTES {
                break;
            }
        }
        answers.push(AnswerReview {
            question,
            score,
            note: cut(&field(&a, &["note", "why", "comment"]), MAX_NOTE),
            confidence: confidence(quotes.len(), dropped),
            quotes,
        });
        if answers.len() >= MAX_ANSWERS {
            break;
        }
    }

    // `[{name, score, note}]`, or `{name: score}` / `{name: {score, note}}`.
    let mut given: Vec<(String, u32, String)> = Vec::new();
    match value.get("criteria") {
        Some(Value::Array(items)) => {
            for c in items {
                if let Some(score) = c.get("score").and_then(score_of) {
                    given.push((
                        field(c, &["name", "criterion"]),
                        score,
                        field(c, &["note", "why", "comment"]),
                    ));
                }
            }
        }
        Some(Value::Object(map)) => {
            for (name, v) in map {
                if let Some(score) = score_of(v) {
                    given.push((name.clone(), score, field(v, &["note", "why"])));
                }
            }
        }
        _ => {}
    }
    let mut criteria = Vec::new();
    for (i, c) in brief.criteria.iter().enumerate() {
        let want = norm(&c.name);
        let hit = given
            .iter()
            .find(|(n, _, _)| norm(n) == want)
            .or_else(|| {
                given.iter().find(|(n, _, _)| {
                    !norm(n).is_empty() && (norm(n).contains(&want) || want.contains(&norm(n)))
                })
            })
            .or_else(|| (given.len() == brief.criteria.len()).then(|| &given[i]));
        if let Some((_, score, note)) = hit {
            criteria.push(CriterionScore {
                name: c.name.clone(),
                score: *score,
                note: cut(note, MAX_NOTE),
            });
        }
    }

    if attitude.is_none() && answers.is_empty() && criteria.is_empty() {
        return Err("the answer holds no scores".to_owned());
    }
    Ok(ParsedReview {
        attitude,
        answers,
        criteria,
        risk: cut(
            &field(&value, &["risk", "mainRisk", "main_risk", "concern"]),
            MAX_NOTE,
        ),
        summary: cut(
            &field(&value, &["summary", "overview", "verdict"]),
            MAX_NOTE,
        ),
    })
}

/// The mean of the answers' scores, if any.
#[must_use]
pub fn knowledge(answers: &[AnswerReview]) -> Option<u32> {
    if answers.is_empty() {
        return None;
    }
    let sum: u32 = answers.iter().map(|a| a.score.min(100)).sum();
    // At most MAX_ANSWERS items.
    #[allow(clippy::cast_possible_truncation)]
    let n = answers.len() as u32;
    Some((sum + n / 2) / n)
}

/// The criteria's mean weighted by the brief (a criterion the brief no longer has weighs 1).
#[must_use]
pub fn criteria_score(criteria: &[CriterionScore], brief: &Brief) -> Option<u32> {
    let (mut sum, mut weights) = (0u32, 0u32);
    for c in criteria {
        let w = brief
            .criteria
            .iter()
            .find(|b| norm(&b.name) == norm(&c.name))
            .map_or(1, |b| b.weight.max(1));
        sum += c.score.min(100) * w;
        weights += w;
    }
    (weights > 0).then(|| (sum + weights / 2) / weights)
}

/// The overall score, 0–100: attitude, knowledge and the criteria by
/// [`ATTITUDE_WEIGHT`], [`KNOWLEDGE_WEIGHT`] and [`CRITERIA_WEIGHT`], over the parts there are.
#[must_use]
pub fn overall(attitude: Option<u32>, knowledge: Option<u32>, criteria: Option<u32>) -> u32 {
    let parts = [
        (attitude, ATTITUDE_WEIGHT),
        (knowledge, KNOWLEDGE_WEIGHT),
        (criteria, CRITERIA_WEIGHT),
    ];
    let (mut sum, mut weights) = (0u32, 0u32);
    for (score, w) in parts {
        if let Some(s) = score {
            sum += s.min(100) * w;
            weights += w;
        }
    }
    (sum + weights / 2).checked_div(weights).unwrap_or(0)
}

/// One candidate in the comparison: who, which call, and their scores.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ranked {
    pub meeting_id: String,
    pub name: String,
    pub title: String,
    pub overall: u32,
    pub attitude: Option<u32>,
    pub knowledge: Option<u32>,
    pub criteria: Vec<(String, u32)>,
    pub risk: String,
    pub summary: String,
    /// Quotes with the question they answered: `"Raft" — "leader election…"`.
    pub evidence: Vec<String>,
}

/// The order of the candidates: overall score, then knowledge, then attitude, then name.
pub fn rank(list: &mut [Ranked]) {
    list.sort_by(|a, b| {
        b.overall
            .cmp(&a.overall)
            .then(b.knowledge.cmp(&a.knowledge))
            .then(b.attitude.cmp(&a.attitude))
            .then(a.name.cmp(&b.name))
            .then(a.meeting_id.cmp(&b.meeting_id))
    });
}

/// What the comparison asks: [`RANK_RULES`], the brief, and the answer's shape.
#[must_use]
pub fn rank_instructions(brief: &Brief) -> String {
    format!(
        "{RANK_RULES}\n\nThe brief:\n{brief}\n\
         Answer with one JSON object and nothing else, no code fence and no text around it: \
         {{\"best\": the best fit's tag such as \"C1\", \"reason\": string, \
         \"risks\": {{\"C1\": string, \"C2\": string, ...}} one per candidate}}.",
        brief = brief_text(brief),
    )
}

/// The candidates as the comparison reads them, tagged `C1`, `C2`, … in ranked order.
#[must_use]
pub fn rank_text(list: &[Ranked]) -> String {
    let opt = |s: Option<u32>| s.map_or_else(|| "-".to_owned(), |s| s.to_string());
    list.iter()
        .enumerate()
        .map(|(i, r)| {
            let criteria = r
                .criteria
                .iter()
                .map(|(n, s)| format!("{n} {s}"))
                .collect::<Vec<_>>()
                .join(", ");
            format!(
                "C{n}: {name} (call \"{title}\"). Overall {overall}/100, attitude {att}, knowledge {kn}{crit}.\nSummary: {summary}\nNoted in the call: {risk}{evidence}",
                n = i + 1,
                name = r.name,
                title = r.title,
                overall = r.overall,
                att = opt(r.attitude),
                kn = opt(r.knowledge),
                crit = if criteria.is_empty() { String::new() } else { format!("; criteria: {criteria}") },
                summary = or_dash(&r.summary),
                risk = or_dash(&r.risk),
                evidence = if r.evidence.is_empty() {
                    String::new()
                } else {
                    format!("\nEvidence:\n{}", r.evidence.iter().map(|e| format!("- {e}")).collect::<Vec<_>>().join("\n"))
                },
            )
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The comparison's answer.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RankAnswer {
    /// The best fit's index into the ranked list; `None` when the answer names nobody there.
    pub best: Option<usize>,
    pub reason: String,
    /// Each candidate's main risk, by index into the ranked list ("" when not given).
    pub risks: Vec<String>,
}

/// A candidate tag (`C2`), a number or a name, as an index into `list`.
fn tag_index(tag: &str, list: &[Ranked]) -> Option<usize> {
    let bare = tag.trim().trim_start_matches(['C', 'c']).trim();
    bare.parse::<usize>()
        .ok()
        .filter(|n| (1..=list.len()).contains(n))
        .map(|n| n - 1)
        .or_else(|| {
            let want = norm(tag);
            (!want.is_empty())
                .then(|| list.iter().position(|r| norm(&r.name) == want))
                .flatten()
        })
}

/// Reads the comparison: the best fit (a tag, a number or a name), why, and
/// each candidate's risk, as `{"C1": "…"}`, `[{"candidate": "C1", "risk": "…"}]`
/// or a list in ranked order.
pub fn parse_rank(content: &str, list: &[Ranked]) -> Result<RankAnswer, String> {
    let value = object_in(content)?;
    let best = ["best", "bestFit", "best_fit", "pick", "candidate"]
        .iter()
        .find_map(|k| value.get(*k))
        .map(text_of)
        .unwrap_or_default();
    let mut risks = vec![String::new(); list.len()];
    match value.get("risks").or_else(|| value.get("risk")) {
        Some(Value::Object(map)) => {
            for (tag, v) in map {
                if let Some(i) = tag_index(tag, list) {
                    risks[i] = cut(&text_of(v), MAX_NOTE);
                }
            }
        }
        Some(Value::Array(items)) => {
            for (n, item) in items.iter().enumerate() {
                let i = match item {
                    Value::Object(_) => {
                        tag_index(&field(item, &["candidate", "tag", "id", "name"]), list)
                    }
                    _ => (n < list.len()).then_some(n),
                };
                if let Some(i) = i {
                    risks[i] = cut(
                        &match item {
                            Value::Object(_) => field(item, &["risk", "text", "note"]),
                            other => text_of(other),
                        },
                        MAX_NOTE,
                    );
                }
            }
        }
        _ => {}
    }
    Ok(RankAnswer {
        best: tag_index(&best, list),
        reason: cut(&field(&value, &["reason", "why", "summary"]), MAX_REASON),
        risks,
    })
}

/// Why the top score is the best fit, when the model gave no reason of its own.
#[must_use]
pub fn fallback_reason(list: &[Ranked]) -> String {
    match list {
        [] => String::new(),
        [only] => format!(
            "{} is the only candidate reviewed so far, at {}/100.",
            only.name, only.overall
        ),
        [top, next, ..] => format!(
            "{} has the highest overall score ({}/100, next {} at {}/100). Read the evidence before deciding.",
            top.name, top.overall, next.name, next.overall
        ),
    }
}

/// `s` trimmed and cut to at most `max` characters.
#[must_use]
pub fn cut(s: &str, max: usize) -> String {
    s.trim().chars().take(max).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Criterion;

    fn brief() -> Brief {
        Brief {
            role: "Backend engineer".into(),
            needs: "Rust, distributed systems".into(),
            look_for: "Clear thinking".into(),
            questions: vec!["Consensus".into()],
            criteria: vec![
                Criterion {
                    name: "Rust".into(),
                    weight: 3,
                },
                Criterion {
                    name: "Communication".into(),
                    weight: 1,
                },
            ],
        }
    }

    #[test]
    fn scores_read_in_any_shape() {
        assert_eq!(score_of(&serde_json::json!(4)), Some(80));
        assert_eq!(score_of(&serde_json::json!(2.5)), Some(50));
        assert_eq!(score_of(&serde_json::json!("8/10")), Some(80));
        assert_eq!(score_of(&serde_json::json!("3/5")), Some(60));
        assert_eq!(score_of(&serde_json::json!("65%")), Some(65));
        assert_eq!(score_of(&serde_json::json!(85)), Some(85));
        assert_eq!(score_of(&serde_json::json!({ "score": 1 })), Some(20));
        assert_eq!(score_of(&serde_json::json!(-1)), None);
        assert_eq!(score_of(&serde_json::json!(250)), None);
        assert_eq!(score_of(&serde_json::json!("great")), None);
    }

    #[test]
    fn a_review_reads_through_prose_and_drops_made_up_lines() {
        let content = r#"Sure! Here it is:
```json
{"attitude": {"score": 4, "note": "Engaged"},
 "answers": [
   {"question": "Raft", "score": "7/10", "note": "Solid", "quotes": [{"line": 4, "text": "leader election"}, {"line": 99, "text": "made up"}]},
   {"question": "", "score": 5},
   {"question": "Lifetimes", "score": 3, "evidence": ["[6] borrow checker"]}
 ],
 "criteria": {"rust": 4.5, "Communication skills": {"score": 3, "note": "ok"}, "Golf": 5},
 "risk": "Little production experience",
 "summary": "Strong."}
```"#;
        let lines = [
            (
                4,
                12_000,
                "I'd use leader election with a quorum".to_owned(),
            ),
            (6, 30_000, "The Borrow  checker stops data races".to_owned()),
        ];
        let r = parse_review(content, &brief(), &lines).unwrap();
        assert_eq!(r.attitude.unwrap().score, 80);
        assert_eq!(r.answers.len(), 2);
        assert_eq!(r.answers[0].quotes.len(), 1);
        assert_eq!(r.answers[0].quotes[0].start_ms, 12_000);
        // One quote of two was made up: less sure.
        assert_eq!(r.answers[0].confidence, 70);
        assert_eq!(r.answers[1].confidence, 100);
        assert_eq!(r.answers[1].quotes[0].seq, 6);
        assert_eq!(r.answers[1].quotes[0].text, "borrow checker");
        assert_eq!(
            r.criteria
                .iter()
                .map(|c| (c.name.as_str(), c.score))
                .collect::<Vec<_>>(),
            vec![("Rust", 90), ("Communication", 60)]
        );
        assert_eq!(r.risk, "Little production experience");
    }

    #[test]
    fn only_the_candidates_own_words_count_as_evidence() {
        let transcript = [
            line(
                0,
                0,
                Role::Interviewer,
                "John",
                "Explain how Raft elects a leader?",
            ),
            line(
                1,
                5_000,
                Role::Candidate,
                "Eve",
                "Nodes time out and ask for votes.",
            ),
            line(
                2,
                9_000,
                Role::Interviewer,
                "John",
                "Right, a majority of votes wins.",
            ),
        ]
        .join("\n");
        let cand: Vec<(u32, u32, String)> = candidate_lines(&transcript)
            .into_iter()
            .map(|(seq, t)| (seq, if seq == 1 { 5_000 } else { 0 }, t))
            .collect();
        assert_eq!(
            cand,
            vec![(1, 5_000, "Nodes time out and ask for votes.".to_owned())]
        );
        let content = r#"{"answers": [
            {"question": "Raft", "score": 4, "quotes": [
                {"line": 2, "text": "a majority of votes wins"},
                {"line": 0, "text": "ask for votes"},
                {"line": 1, "text": "they use Paxos"}]}]}"#;
        let r = parse_review(content, &brief(), &cand).unwrap();
        // The interviewer's words are dropped; the candidate's are pointed at their own line.
        assert_eq!(
            r.answers[0].quotes,
            vec![Quote {
                seq: 1,
                start_ms: 5_000,
                text: "ask for votes".into()
            }]
        );
        assert_eq!(r.answers[0].confidence, 40);
        assert!(allowed_model("z-ai/glm-5.3-flash"));
        assert!(!allowed_model("anthropic/claude"));
    }

    #[test]
    fn an_answer_without_scores_is_refused() {
        assert!(parse_review("no json here", &brief(), &[]).is_err());
        assert!(parse_review(r#"{"summary": "fine"}"#, &brief(), &[]).is_err());
    }

    #[test]
    fn the_overall_weighs_what_is_there() {
        assert_eq!(
            overall(Some(80), Some(60), Some(70)),
            (80 * 25 + 60 * 35 + 70 * 40 + 50) / 100
        );
        assert_eq!(overall(None, Some(60), None), 60);
        assert_eq!(overall(None, None, None), 0);
        let c = vec![
            CriterionScore {
                name: "Rust".into(),
                score: 90,
                note: String::new(),
            },
            CriterionScore {
                name: "Communication".into(),
                score: 50,
                note: String::new(),
            },
        ];
        assert_eq!(criteria_score(&c, &brief()), Some((90 * 3 + 50 + 2) / 4));
    }

    fn ranked(id: &str, name: &str, overall: u32) -> Ranked {
        Ranked {
            meeting_id: id.into(),
            name: name.into(),
            title: "Call".into(),
            overall,
            attitude: Some(overall),
            knowledge: Some(overall),
            criteria: vec![],
            risk: String::new(),
            summary: String::new(),
            evidence: vec![],
        }
    }

    #[test]
    fn ranking_and_the_best_fit() {
        let mut list = vec![
            ranked("a", "Eve", 60),
            ranked("b", "Sam", 82),
            ranked("c", "Alex", 82),
        ];
        rank(&mut list);
        assert_eq!(
            list.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(),
            ["Alex", "Sam", "Eve"]
        );
        let a = parse_rank(
            r#"{"best": "C2", "reason": "Deeper", "risks": {"C1": "Junior", "c3": "Vague", "C7": "x"}}"#,
            &list,
        )
        .unwrap();
        assert_eq!(a.best, Some(1));
        assert_eq!(a.reason, "Deeper");
        assert_eq!(
            a.risks,
            vec!["Junior".to_owned(), String::new(), "Vague".to_owned()]
        );
        let a = parse_rank(r#"{"best": "eve", "risks": ["a", "b"]}"#, &list).unwrap();
        assert_eq!(a.best, Some(2));
        assert_eq!(a.risks, vec!["a".to_owned(), "b".to_owned(), String::new()]);
        let a = parse_rank(
            r#"{"best": "C9", "risks": [{"candidate": "C3", "risk": "r"}]}"#,
            &list,
        )
        .unwrap();
        assert_eq!(a.best, None);
        assert_eq!(a.risks[2], "r");
        assert!(fallback_reason(&list).starts_with("Alex has the highest"));
        assert!(rank_text(&list).contains("C3: Eve"));
    }

    #[test]
    fn a_full_request_fits_the_node() {
        let big = Brief {
            role: "r".repeat(120),
            needs: "n".repeat(2_000),
            look_for: "l".repeat(2_000),
            questions: vec!["q".repeat(300); 12],
            criteria: vec![
                Criterion {
                    name: "c".repeat(120),
                    weight: 5
                };
                8
            ],
        };
        let text = review_text(&"t".repeat(200), &"x".repeat(MAX_LENS_TEXT));
        let body =
            crate::ai::request_body("m", &review_instructions(&big, &"n".repeat(100)), &text);
        assert!(body.len() < 64 * 1024, "{}", body.len());
    }
}
