//! Plays Calimero's Confidential Inference on `merod local`, where no app may reach
//! the network: the calls Hyperfeed makes (`complete`, its callback, `result`,
//! `forget`), with answers written by rule from the request. There is no model
//! here; it exists so the whole path runs in the browser suite.

use calimero_sdk::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Serialize, Deserialize, AbiType)]
#[serde(tag = "role", rename_all = "lowercase")]
pub enum Message {
    System {
        content: String,
    },
    User {
        content: String,
    },
    Assistant {
        content: Option<String>,
        tool_calls: Option<Vec<String>>,
    },
}

#[derive(Clone, Serialize, Deserialize, AbiType)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<Message>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
    pub tools: Option<Vec<String>>,
    pub tool_choice: Option<String>,
    pub stream: Option<bool>,
    pub callback: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, AbiType)]
#[abi(plain)]
pub struct Usage {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub total_tokens: u32,
}

#[derive(Clone, Serialize, Deserialize, AbiType)]
pub struct Answer {
    pub message: Message,
    pub finish_reason: String,
    pub usage: Usage,
}

#[derive(Clone, Serialize, Deserialize, AbiType)]
#[serde(rename_all = "camelCase")]
pub struct Completion {
    pub request_id: String,
    pub model: String,
    pub status: String,
    pub answer: Option<Answer>,
    pub transcript: Option<String>,
    pub error: Option<String>,
    pub code: Option<String>,
    pub created_at: String,
    pub action: Option<String>,
}

#[app::state(version = 1)]
pub struct StandIn {
    answers: UnorderedMap<String, Completion>,
}

/// The answer Hyperfeed's prompt asks for, from the row it is about.
fn written(request: &ChatRequest) -> String {
    let mut system = "";
    let mut data = Value::Null;
    for m in &request.messages {
        match m {
            Message::System { content } => system = content,
            Message::User { content } => {
                data = serde_json::from_str(content).unwrap_or(Value::Null);
            }
            Message::Assistant { .. } => {}
        }
    }
    let row = data["data"]["thread"]
        .as_array()
        .and_then(|rows| rows.iter().find(|r| r["answer_this"] == true))
        .cloned()
        .unwrap_or(Value::Null);
    let s = |key: &str| row[key].as_str().unwrap_or_default().to_owned();
    let waiting = data["data"]["also_waiting"].as_array().map_or(0, Vec::len);
    if system.contains("\"say\"") {
        let first = data["data"]["also_waiting"][0]["title"].as_str();
        let say = match first {
            Some(title) => {
                format!("{waiting} things wait for you. I would start with \"{title}\".")
            }
            None => "Nothing waits for you right now.".to_owned(),
        };
        return json!({ "say": say, "options": [], "rule": "" }).to_string();
    }
    let (from, place) = (s("from"), s("where"));
    let who = if from.is_empty() { "Someone" } else { &from };
    json!({
        "headline": format!("{who} is waiting for you in {place}"),
        "summary": format!("{}: {}", s("title"), s("text")),
        "recommend": format!("Answer {who} now: it is short, and they cannot go on without you."),
        "reason": format!("{who} is waiting for your answer."),
        "score": 80,
        "draft": row["options"][0].as_str().map_or_else(
            || format!("Thanks {who}, I am on it and will come back to you today."),
            str::to_owned,
        ),
    })
    .to_string()
}

#[app::logic]
impl StandIn {
    #[app::init]
    pub fn init() -> app::Result<Self> {
        Ok(Self::load())
    }

    #[app::allow(app = "*")]
    pub fn set_models_from_unit(&mut self, models: Vec<String>) -> app::Result<()> {
        let _ = models;
        Ok(())
    }

    #[app::allow(app = "*")]
    pub fn complete(&mut self, request: ChatRequest) -> app::Result<String> {
        let id: String = env::random_bytes(8)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let content = written(&request);
        let _ = self.answers.insert(
            &id,
            &Completion {
                request_id: id.clone(),
                model: request.model,
                status: "done".to_owned(),
                answer: Some(Answer {
                    message: Message::Assistant {
                        content: Some(content),
                        tool_calls: None,
                    },
                    finish_reason: "stop".to_owned(),
                    usage: Usage {
                        prompt_tokens: 0,
                        completion_tokens: 0,
                        total_tokens: 0,
                    },
                }),
                transcript: None,
                error: None,
                code: None,
                created_at: env::time_now().to_string(),
                action: None,
            },
        )?;
        if let (env::Caller::App(app), Some(callback)) = (env::caller(), request.callback) {
            env::xcall(&app, &callback, &json!({ "requestId": id }))?;
        }
        Ok(id)
    }

    #[app::view]
    #[app::allow(app = "*")]
    pub fn result(&self, request_id: String) -> app::Result<Completion> {
        self.answers
            .get(&request_id)?
            .ok_or_else(|| Error::NoSuchRequest.into())
    }

    #[app::allow(app = "*")]
    pub fn forget(&mut self, request_id: String) -> app::Result<()> {
        let _ = self.answers.remove(&request_id)?;
        Ok(())
    }
}

#[app::error]
pub enum Error {
    /// No such request.
    NoSuchRequest,
}
