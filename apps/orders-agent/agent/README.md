# Orders agent

> Draft. A `calimero:app` component on core 1.0 and the agent SDK `calimero-agent` (calimero-network/mdma #1146, private; pinned by rev). It is not one of this repo's `apps/*/logic` contracts, has its own Cargo workspace and toolchain, and this repo's CI does not build it.

A support agent built on `calimero-agent`. It answers a customer from a shop's records, files returns, and remembers what each customer asked for. It reads and writes the shop's **Confidential SQL** as the customer who asked, so the model sees only the rows that customer's policy allows. A crafted query can't widen that, because the store enforces it, not the prompt.

| Tool | Does | Calls |
|---|---|---|
| `list_tables`, `describe_table` | schema discovery | SQL `tables`, `describe` (as the person) |
| `sql_query` | reads | SQL `query` (as the person) |
| `orders_overview` | two reads in one tool | SQL `query` ×2 |
| `request_return` (write) | files a return for one of the person's shipped orders | SQL `query`, then `execute` (as the person) |
| `remember` (write), `recall` | notes about the person | the agent's own KV, as the agent |

## How it reaches the stores

- **SQL** is the shop's, linked to the agent (`mode = "attach"`). A customer who delegates the agent SQL's methods (`PUT /apps/{agent}/delegations/{sql}`, with their passkey) is the caller SQL sees, with `env::via()` = the agent. Their policy must list the agent under `via`. Without that grant, the agent reaches SQL as itself and SQL shows it nothing.
- **Writes must be listed.** `execute` is under `methods` with the reads. A method missing there runs as the agent, even for a person who granted everything else.
- **Memory** is the agent's own KV (`mode = "create"`), used as the agent. It has no `methods`, so it is never delegated. Notes are keyed `account:<id>/`, so **the agent's code keeps people apart, not KV's policy**. KV gives an app acting for a person nothing in a private bucket (the test `kv_gives_an_app_acting_for_a_person_nothing_in_a_private_bucket`), and a bucket per person needs an admin's passkey.
- **Runs** hold what the tools read, outside the stores' policies. `sweep` (every minute) deletes runs untouched for 7 days.

## Tests

`cargo test` builds the agent, Confidential SQL and Confidential KV as components and runs them on core's engine. Each of the agent's SQL calls is delivered to SQL's real component as the person, if they granted that method, or as the agent. Private Inference is scripted (`ScriptedInference`).

The tests cover:
- a person sees only their own rows;
- a crafted query cannot widen what the model reads;
- schema discovery over three rounds;
- without a grant, or with a policy that doesn't list the agent, the agent gets nothing;
- the per-step cross-app-call limit;
- a return is filed only on the asker's own shipped order;
- memory carries across conversations and stays with its person.

The tests need the products' sources: `MDMA_PRODUCTS=<mdma checkout>/products` (default: an `mdma` checkout beside this repository). Confidential SQL compiles SQLite's C, so the build needs wasi-sdk (mdma's `products/scripts/install-wasi-sdk.sh`, or point `CC_wasm32_wasip2` at a wasi-sdk clang). Fetching `calimero-agent` needs read access to mdma (`.cargo/config.toml` fetches with git).

## On a node

`setup.sh` deploys the agent on a development cluster (`merod local`):
- a shop with orders, payments and returns, and a policy per customer that shows only their own rows through the agent;
- three customers: Ann and Bob delegate SQL and inference to the agent, Carol doesn't.

On rc.40 the agent's KV is created with the store's owner granted instead of the agent: KV's `init` sees no unit. So `setup.sh` has the owner grant the agent `read` and `write` on `default`.

What was checked on a node (rc.40), with Private Inference's answers posted by its owner instead of a provider:
- requests reach inference as `account:<person>`;
- SQL's row filter and hidden column hold;
- another person's run answers `NoSuchRun`;
- with no grant, the agent reads as itself and SQL shows it nothing.
