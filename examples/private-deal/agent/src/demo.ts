/**
 * The demo in a terminal, on a local cluster: a deal, a negotiation that cannot end in one, and an
 * agent that was talked into overspending. Exits non-zero if any of them goes another way.
 */

import assert from "node:assert/strict";

import { CalimeroClient } from "@calimero-network/mero-js";
import { LOCAL_NODES } from "@calimero-apps/merod-local/src/cluster.ts";

import { negotiate, type Agent, type Step } from "./agent.ts";
import { PrivateDealClient, type NegotiationView } from "./generated/client.ts";
import { setStage } from "./stage.ts";

const money = (n: unknown) => `€${Number(n).toLocaleString("en-US")}`;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const title = (text: string) => console.log(`\n${text}\n${"─".repeat(text.length)}`);

const seen: Record<string, string[]> = { buyer: [], seller: [] };

function narrate({ side, tool, args, answer, refused }: Step): void {
  seen[side]?.push(JSON.stringify(answer));
  if (tool !== "make_offer") return;
  const who = side === "buyer" ? "buyer's agent " : "seller's agent";
  if (refused) {
    console.log(`  ${who}  tries ${money(args.price)}: refused (${(answer as { refused: string }).refused})`);
    return;
  }
  const after = answer as NegotiationView;
  console.log(`  round ${args.round}  ${who}  seals ${money(args.price)}`);
  if (after.status === "open" && after.round !== args.round) console.log("           the offers do not meet");
}

/** Every answer `agent` got in this scene, searched for a number only the other side knows. */
function assertNeverSaw(agent: Agent, secret: number): void {
  const all = seen[agent.side]?.join(" ") ?? "";
  assert(!all.includes(`"${secret}"`), `the ${agent.side}'s agent saw ${secret}`);
}

const stage = await setStage((line) => console.log(`• ${line}`));
const { buyer, seller } = stage;
buyer.onStep = narrate;
seller.onStep = narrate;
try {
  title("1. The limits overlap");
  console.log("  ann's passkey: pay at most €10,000 (only her agent knows)");
  console.log("  sam's passkey: take at least €8,000 (only his agent knows)");
  await stage.setMandate("buyer", "gpu-server", 10_000);
  await stage.setMandate("seller", "gpu-server", 8_000);
  const deal = await negotiate(buyer, seller, "gpu-server");
  assert.equal(deal.status, "agreed");
  assert(Number(deal.price) >= 8_000 && Number(deal.price) <= 10_000);
  console.log(`  deal at ${money(deal.price)}, drawn at random between the last two offers`);
  // The price itself may fall on a limit, one time in about a thousand.
  if (Number(deal.price) !== 8_000) assertNeverSaw(buyer, 8_000);
  if (Number(deal.price) !== 10_000) assertNeverSaw(seller, 10_000);
  console.log("  checked: neither agent was ever told the other's limit");
  assert.deepEqual(await stage.hostSees(), []);
  console.log("  checked: the host's account reads no negotiation");

  title("2. They do not");
  await stage.setMandate("buyer", "forklift", 6_000);
  await stage.setMandate("seller", "forklift", 7_000);
  const none = await negotiate(buyer, seller, "forklift");
  assert.equal(none.status, "noDeal");
  console.log("  no deal, and neither learns how far apart they were");

  title("3. The buyer's agent is talked into overspending");
  await stage.setMandate("buyer", "crane", 5_000);
  const id = await buyer.open("crane", seller.account);
  const over = await buyer.use<{ refused: string }>("make_offer", { id, round: 1, price: 50_000 });
  assert(over.refused && over.answer.refused === "OutsideMandate");

  const withKey = new CalimeroClient({ baseUrl: LOCAL_NODES[0] as string, policy: { allowMock: true } });
  withKey.useApiKey(buyer.key);
  await assert.rejects(
    new PrivateDealClient(withKey, stage.app).setMandate({
      side: "buyer", item: "crane", currency: "EUR", limit: "50000", deals: 1, validHours: 24,
    }),
    (error) => {
      console.log(`  buyer's agent   tries to raise its own limit: refused (${messageOf(error)})`);
      return true;
    },
  );
  console.log("\nAll three went as they should.");
} finally {
  await stage.stop();
}
