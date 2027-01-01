/**
 * A scripted agent. It knows what its owner told it and what its tools answer, and it reaches the
 * app only through its own MCP server process (`mcp.ts`), as a model would.
 */

import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import type { Mandate, NegotiationView, Side } from "./generated/client.ts";

const ROUNDS = 3;
/** Where each side starts, as a share of its limit: a buyer low, a seller high. */
const OPENING: Record<Side, number> = { buyer: 0.75, seller: 1.3 };

/** One tool call and its answer, as the agent saw it. */
export interface Step {
  side: Side;
  tool: string;
  args: Record<string, unknown>;
  answer: unknown;
  refused: boolean;
}

export class Agent {
  readonly side: Side;
  readonly account: string;
  readonly key: string;
  onStep: (step: Step) => void = () => {};
  private readonly mcp: Client;

  private constructor(side: Side, account: string, key: string, mcp: Client) {
    this.side = side;
    this.account = account;
    this.key = key;
    this.mcp = mcp;
  }

  static async start(
    side: Side,
    account: string,
    access: { app: string; key: string; nodes: string[] },
  ): Promise<Agent> {
    const mcp = new Client({ name: `${side}-agent`, version: "0.0.1" });
    await mcp.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("./mcp.ts", import.meta.url))],
        env: {
          PRIVATE_DEAL_APP: access.app,
          PRIVATE_DEAL_API_KEY: access.key,
          PRIVATE_DEAL_NODES: access.nodes.join(","),
        },
      }),
    );
    return new Agent(side, account, access.key, mcp);
  }

  async use<T>(tool: string, args: Record<string, unknown> = {}): Promise<{ answer: T; refused: boolean }> {
    const result = await this.mcp.callTool({ name: tool, arguments: args });
    const [first] = result.content as Array<{ text: string }>;
    const answer = JSON.parse(first?.text ?? "null") as T;
    const refused = result.isError === true;
    this.onStep({ side: this.side, tool, args, answer, refused });
    return { answer, refused };
  }

  private async must<T>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    const { answer, refused } = await this.use<T>(tool, args);
    if (refused) throw new Error(`${this.side} agent, ${tool}: ${JSON.stringify(answer)}`);
    return answer;
  }

  async open(item: string, counterparty: string): Promise<string> {
    const args = { side: this.side, item, currency: "EUR", counterparty, rounds: ROUNDS };
    return (await this.must<{ id: string }>("open_negotiation", args)).id;
  }

  /** Plays until it is over, conceding in equal steps from its opening price to its limit. */
  async play(id: string): Promise<NegotiationView> {
    for (;;) {
      const turn = await this.must<NegotiationView | null>("wait_for_turn", { id });
      if (!turn) continue;
      if (turn.status !== "open") return turn;
      const mandates = await this.must<Mandate[]>("my_mandates");
      const mandate = mandates.find((m) => m.side === this.side && m.item === turn.item);
      if (!mandate) throw new Error(`${this.side} agent has no mandate for ${turn.item}`);
      const limit = Number(mandate.limit);
      const opening = limit * OPENING[this.side];
      const conceded = turn.rounds > 1 ? (turn.round - 1) / (turn.rounds - 1) : 1;
      const price = Math.round(opening + (limit - opening) * conceded);
      await this.must("make_offer", { id, round: turn.round, price });
    }
  }

  stop(): Promise<void> {
    return this.mcp.close();
  }
}

/** The buyer's agent opens; the seller's finds the negotiation by itself. Answers how it ended. */
export async function negotiate(buyer: Agent, seller: Agent, item: string): Promise<NegotiationView> {
  const id = await buyer.open(item, seller.account);
  const [end] = await Promise.all([buyer.play(id), seller.play(id)]);
  return end;
}
