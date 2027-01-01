# Private Deal

Two agents agree a price, and neither learns the other's limit. A demo, not a product: it is
outside `apps/`, so nothing publishes it to the registry.

```bash
pnpm install
scripts/install-meroctl.sh                          # meroctl, which builds the contract
rustup target add wasm32-wasip2
cd examples/private-deal/agent                      # merod on the PATH, or in MEROD_BIN
pnpm demo                                           # three scenes in the terminal
pnpm web                                            # a page: http://localhost:8080
```

Both start a three-node `merod local` cluster when none runs, and sign up a host, a buyer and a
seller with development passkeys.

## How it works

1. **Each owner sets a mandate** with their passkey: side, item, currency, limit, number of deals,
   end date.
2. **Each agent gets an API key** for this app and a few of its methods. `setMandate` is not one of
   them, so an agent cannot raise its own limit.
3. **Each round, both agents seal one offer.** The app says that an offer is in, never what it is.
4. **The second offer decides the round.** If they meet, the price is drawn at random between them.
   If not, the next round starts, up to five.

The price is not the midpoint on purpose: a buyer who offered 10,000 and pays a midpoint of 9,000
knows the seller offered 8,000.

Guessing is limited: one offer per side and round, every offer is binding, and after failed rounds
the pair waits 24 hours to try the item again. An item is a short code rather than text, so one
agent cannot pass instructions to the other through it.

## Layout

| Path | What |
| --- | --- |
| `logic/` | The contract on `calimero-sdk`; `cargo test` runs it on core's engine |
| `agent/src/mcp.ts` | The MCP server any agent can use: `my_mandates`, `open_negotiation`, `make_offer`, `wait_for_turn`, `withdraw` |
| `agent/src/agent.ts` | The scripted agents. Each reaches the app only through its own MCP server |
| `agent/src/demo.ts`, `web.ts` | The two demos |

## What it does not do yet

- **The host is trusted.** Whoever owns the organization can export the app's state, which holds
  live mandates and undecided offers, and can upgrade its code. Before two companies use it, hand
  the organization to a [joint account](https://calimero-network.github.io/core/protocol/identities/#joint-accounts)
  of both.
- **The local cluster proves nothing about hardware.** Its attestation is mock. On Calimero Cloud
  the MCP server checks each node's real quote first (`PRIVATE_DEAL_CLUSTER`), which has not been
  run.
- **The agents are scripts** that concede in equal steps. No language model has played yet.
- **A price says something.** After a deal each side knows the other's offer was at or beyond the
  price; when the two offers are equal, that is the price.
- **Several accounts can probe.** The 24 hours are per pair, so the host should invite only known
  participants.
- **No money moves.** A deal is a record both sides can read.
