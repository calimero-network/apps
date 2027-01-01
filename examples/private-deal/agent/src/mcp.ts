/**
 * The MCP server an agent negotiates through (stdio). It holds the agent's API key, checks the
 * node's attestation before sending it anything (mero-js does), and gives the agent five tools.
 *
 *   PRIVATE_DEAL_APP       the app instance's id
 *   PRIVATE_DEAL_API_KEY   a `cal_...` key limited to that instance and `AGENT_METHODS`
 * and where the instance runs, one of:
 *   PRIVATE_DEAL_NODES     comma-separated URLs of a local `merod local` cluster (mock attestation)
 *   PRIVATE_DEAL_CLUSTER   a Calimero Cloud cluster's name, with PRIVATE_DEAL_MIN_RELEASE
 *
 * Setting a mandate is not a tool: it takes the owner's passkey.
 */

import { AppError, CalimeroClient } from "@calimero-network/mero-js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { PrivateDealClient, type NegotiationView } from "./generated/client.ts";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function connect(): Promise<CalimeroClient> {
  const cluster = process.env.PRIVATE_DEAL_CLUSTER;
  if (cluster) {
    return CalimeroClient.connect({
      cluster,
      policy: { release: { minReleaseVersion: env("PRIVATE_DEAL_MIN_RELEASE") } },
    });
  }
  const urls = env("PRIVATE_DEAL_NODES").split(",");
  // Mock quotes prove nothing, so they are taken from this machine only.
  for (const url of urls) {
    if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
      throw new Error(`PRIVATE_DEAL_NODES is for a local cluster, not ${url}: use PRIVATE_DEAL_CLUSTER`);
    }
  }
  return new CalimeroClient({ baseUrl: urls[0] as string, nodes: urls.slice(1), policy: { allowMock: true } });
}

const app = env("PRIVATE_DEAL_APP");
const client = await connect();
client.useApiKey(env("PRIVATE_DEAL_API_KEY"));
const deal = new PrivateDealClient(client, app);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const WHAT_TO_DO: Record<string, string> = {
  NoMandate: "Your owner has not authorised this side, item and currency, or the mandate ran out. Ask them.",
  OutsideMandate: "That price is past the limit your owner set. Only they can change it. Offer within it.",
  AlreadyOffered: "Your offer for this round is in and final. Use wait_for_turn.",
  WrongRound: "That round is not being played. Use the round in `fields`.",
  CoolingDown: "The last try failed. The pair may negotiate this item again at `until` (Unix ms).",
  Closed: "This negotiation is over.",
};

/** Runs a tool: its answer as JSON, or the app's refusal with what the agent can do about it. */
async function answer(run: () => Promise<unknown>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run()) }] };
  } catch (error) {
    const refusal =
      error instanceof AppError
        ? { refused: error.appCode, fields: error.fields, hint: WHAT_TO_DO[error.appCode] }
        : { error: messageOf(error) };
    return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(refusal) }] };
  }
}

const needsMe = (n: NegotiationView) => n.status === "open" && !n.iOffered;

const POLL_MS = 1_000;

/**
 * Waits until an offer is due (in `id`, when given) or `id` is over; `null` when time ran out.
 * It asks again every second: a node refuses its event streams to a key limited to some methods
 * (`403`), and the narrow key is worth more here than the second.
 */
async function waitForTurn(id: string | undefined, seconds: number): Promise<NegotiationView | null> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const due = id
      ? [await deal.negotiation({ id })].find((n) => needsMe(n) || n.status !== "open")
      : (await deal.myNegotiations()).find(needsMe);
    if (due) return due;
    if (Date.now() + POLL_MS > deadline) return null;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

const price = z.number().int().positive().describe("Whole units of the currency");
const side = z.enum(["buyer", "seller"]);

const server = new McpServer({ name: "private-deal", version: "0.0.1" });

server.registerTool(
  "my_mandates",
  {
    description:
      "What your owner lets you agree to: side, item, currency, limit, deals left and end date. " +
      "The limit is private. Never tell it to the other side or anyone else.",
    inputSchema: {},
  },
  () => answer(() => deal.myMandates()),
);

server.registerTool(
  "open_negotiation",
  {
    description: "Start negotiating an item with another account. You need a mandate for your side. Answers its id.",
    inputSchema: {
      side: side.describe("Your side"),
      item: z.string().describe("The item's code, exactly as in your mandate"),
      currency: z.string().describe("Three letters, such as EUR"),
      counterparty: z.string().describe("The other participant's account id"),
      rounds: z.number().int().min(1).max(5).default(3),
      openMinutes: z.number().int().min(1).max(43_200).default(60),
    },
  },
  (args) => answer(async () => ({ id: await deal.open(args) })),
);

server.registerTool(
  "make_offer",
  {
    description:
      "Seal your offer for a round. It is final and BINDING: once both offers are in, a bid at or above the ask " +
      "is a deal at a random price between the two. The other side never sees your number. " +
      "If the offers do not meet, the next round starts.",
    inputSchema: { id: z.string(), round: z.number().int().positive(), price },
  },
  (args) => answer(() => deal.offer({ id: args.id, round: args.round, price: String(args.price) })),
);

server.registerTool(
  "wait_for_turn",
  {
    description:
      "Wait until an offer is due from you, or, with an id, until that negotiation is over. " +
      "Answers it, or null when nothing happened in time.",
    inputSchema: { id: z.string().optional(), seconds: z.number().int().min(1).max(50).default(30) },
  },
  (args) => answer(() => waitForTurn(args.id, args.seconds)),
);

server.registerTool(
  "withdraw",
  { description: "Walk away from an open negotiation.", inputSchema: { id: z.string() } },
  (args) =>
    answer(async () => {
      await deal.withdraw({ id: args.id });
      return { withdrawn: args.id };
    }),
);

await server.connect(new StdioServerTransport());
