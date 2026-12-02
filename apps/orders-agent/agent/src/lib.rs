//! Orders Agent (spike): the PR's support agent, but with its data where a real agent's is.
//!
//! The orders live in the shop's Confidential SQL dataset, not in this app. Every tool is a
//! cross-app call to SQL made during the person's own `ask`/`next` call, so SQL applies that
//! person's policy (when it lists this app under `via`) and nobody else's: the model cannot
//! read rows, columns or tables the asker could not read themselves.

use calimero_agent::{self as agent, Agent, AgentApp, RunView, Runs};
use calimero_sdk::prelude::*;
use serde_json::{json, Value};

pub const MODEL: &str = "deepseek-ai/DeepSeek-V3.1";

fn agent() -> Agent {
    Agent::new(MODEL)
        .system(
            "You are a support assistant for a shop. Answer questions about the caller's own \
             orders using only what the tools return. Use list_tables and describe_table to \
             learn the schema, then sql_query. You can file a return for a shipped order with \
             request_return. Call recall at the start of a conversation to see what you noted \
             about this customer before, and remember to note lasting preferences. If a tool \
             refuses or finds nothing, say so.",
        )
        .max_steps(6)
        .allow_writes()
}

#[app::state(version = 1)]
pub struct OrdersAgent {
    runs: Runs,
}

impl AgentApp for OrdersAgent {
    fn runs(&self) -> &Runs {
        &self.runs
    }
    fn runs_mut(&mut self) -> &mut Runs {
        &mut self.runs
    }
}

fn sql_app() -> app::Result<String> {
    env::linked("sql").ok_or_else(|| AppError::with_fields("NotLinked", json!({ "name": "sql" })))
}

fn memory_app() -> app::Result<String> {
    env::linked("memory")
        .ok_or_else(|| AppError::with_fields("NotLinked", json!({ "name": "memory" })))
}

/// The asking person's account: who every tool acts for.
fn account() -> app::Result<String> {
    match env::caller() {
        env::Caller::Account(a) | env::Caller::ApiKey { account: a, .. } => Ok(a),
        _ => Err(AppError::login_required()),
    }
}

/// The KV bucket and key prefix of the asker's notes.
///
/// DESIGN NOTE: isolation between people is enforced HERE, by this code, not by KV's policy.
/// KV gives an app calling for a person nothing in a private bucket, and a shared bucket is
/// readable by everyone granted on it, so per-person memory through delegation is not
/// possible; the agent uses its own store as itself and keys every note by the asker.
const MEMORY_BUCKET: &str = "default";
const MAX_NOTE: usize = 1000;
fn note_prefix() -> app::Result<String> {
    Ok(format!("account:{}/", account()?))
}

fn text(s: &str) -> Value {
    json!({ "text": s })
}

#[agent::tools]
impl OrdersAgent {
    /// The tables the caller can see, each with what they may read of it.
    #[tool]
    async fn list_tables(&self) -> app::Result<Value> {
        env::xcall_view(&sql_app()?, "tables", &json!({})).await
    }

    /// A table's columns and the caller's rule on each (allow, hash or deny).
    #[tool]
    async fn describe_table(&self, table: String) -> app::Result<Value> {
        env::xcall_view(&sql_app()?, "describe", &json!({ "table": table })).await
    }

    /// The orders table's columns and the caller's open orders, in one answer.
    #[tool]
    async fn orders_overview(&self) -> app::Result<Value> {
        let sql = sql_app()?;
        let columns: Value =
            env::xcall_view(&sql, "describe", &json!({ "table": "orders" })).await?;
        let open: Value = env::xcall_view(
            &sql,
            "query",
            &json!({ "sql": "SELECT id, item FROM orders WHERE status = 'open'" }),
        )
        .await?;
        Ok(json!({ "columns": columns["columns"], "open": open["rows"] }))
    }

    /// Files a return for one of the caller's shipped orders; the new return's id.
    #[tool(write)]
    async fn request_return(&mut self, order_id: String, reason: String) -> app::Result<Value> {
        let sql = sql_app()?;
        // Read as the caller: an order of someone else's is not there at all.
        let found: Value = env::xcall_view(
            &sql,
            "query",
            &json!({ "sql": "SELECT status FROM orders WHERE id = $1", "params": [text(&order_id)] }),
        )
        .await?;
        let Some(row) = found["rows"].get(0) else {
            return Err(AppError::with_fields(
                "NoSuchOrder",
                json!({ "orderId": order_id }),
            ));
        };
        if row[0]["text"] != "shipped" {
            return Err(AppError::with_fields(
                "NotShipped",
                json!({ "orderId": order_id, "status": row[0] }),
            ));
        }
        let id = env::unique_id();
        // Written as the caller too: SQL's row filter refuses a row outside their own.
        let _: Value = env::xcall_call(
            &sql,
            "execute",
            &json!({
                "sql": "INSERT INTO returns (id, customer, order_id, reason, status) \
                        VALUES ($1, $2, $3, $4, 'requested')",
                "params": [text(&id), text(&account()?), text(&order_id), text(&reason)],
            }),
        )
        .await?;
        Ok(json!({ "returnId": id, "orderId": order_id, "status": "requested" }))
    }

    /// Notes something lasting about the caller (a preference, a situation) for later
    /// conversations. Notes are the caller's alone.
    #[tool(write)]
    async fn remember(&mut self, note: String) -> app::Result<Value> {
        if note.trim().is_empty() || note.len() > MAX_NOTE {
            return Err(AppError::with_fields("BadNote", json!({ "max": MAX_NOTE })));
        }
        let key = format!("{}{}", note_prefix()?, env::unique_id());
        let _: Value = env::xcall_call(
            &memory_app()?,
            "set",
            &json!({ "bucket": MEMORY_BUCKET, "key": key, "value": note }),
        )
        .await?;
        Ok(json!({ "noted": true }))
    }

    /// What was noted about the caller in earlier conversations, oldest first.
    #[tool]
    async fn recall(&self) -> app::Result<Value> {
        let page: Value = env::xcall_view(
            &memory_app()?,
            "list",
            &json!({ "bucket": MEMORY_BUCKET, "prefix": note_prefix()?, "limit": 50 }),
        )
        .await?;
        let notes: Vec<Value> = page["items"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|e| e["value"].clone())
            .collect();
        Ok(json!({ "notes": notes }))
    }

    /// Runs one read-only SQL statement (SQLite dialect) under the caller's policy; at most
    /// `limit` rows (50 when absent).
    #[tool]
    async fn sql_query(&self, sql: String, limit: Option<u32>) -> app::Result<Value> {
        let limit = limit.unwrap_or(50).min(200);
        env::xcall_view(&sql_app()?, "query", &json!({ "sql": sql, "limit": limit })).await
    }
}

#[app::logic]
impl OrdersAgent {
    #[app::init]
    pub fn init() -> app::Result<Self> {
        Ok(Self::load())
    }

    pub async fn ask(&mut self, text: String, after: Option<String>) -> app::Result<RunView> {
        agent().ask(self, text, after).await
    }

    pub async fn next(&mut self, run: String) -> app::Result<RunView> {
        agent().next(self, run).await
    }

    pub async fn cancel(&mut self, run: String) -> app::Result<RunView> {
        agent().cancel(self, run).await
    }

    pub async fn delete_run(&mut self, run: String) -> app::Result<()> {
        agent().delete(self, run).await
    }

    /// Deletes runs untouched for 7 days: a run's transcript holds the rows its tools read,
    /// outside the shop's policies, and should not outlive the conversation.
    #[app::every("1m")]
    pub fn sweep(&mut self) -> app::Result<()> {
        agent().sweep(self).map(drop)
    }

    #[app::view]
    pub fn run(&self, run: String) -> app::Result<RunView> {
        agent().view(self, &run)
    }

    #[app::view]
    pub fn runs(&self, limit: Option<u32>) -> app::Result<Vec<RunView>> {
        agent().list(self, limit.unwrap_or(100))
    }
}
