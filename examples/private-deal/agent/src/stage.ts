/**
 * What both demos need on a local cluster: the contract uploaded, a host organization with a buyer
 * and a seller in it, and an agent for each that holds an API key and nothing else.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { passkeyConfirm } from "@calimero-network/mero-js";
import {
  LOCAL_NODES,
  ROOT,
  STATE_DIR,
  healthy,
  signUp,
  startCluster,
  type Person,
} from "@calimero-apps/merod-local/src/cluster.ts";

import { Agent } from "./agent.ts";
import { PrivateDealClient, type Side } from "./generated/client.ts";

const LOGIC = resolve(dirname(fileURLToPath(import.meta.url)), "../../logic");

/** All an agent's key may call. `setMandate` is not here, and would ask for a passkey anyway. */
const AGENT_METHODS = ["open", "offer", "withdraw", "myMandates", "negotiation", "myNegotiations"];

const ROLES = { buyer: "ann", seller: "sam" } as const;

export interface Stage {
  host: Person;
  buyer: Agent;
  seller: Agent;
  app: string;
  /** The owner of `side` authorises their agent, with their passkey. */
  setMandate(side: Side, item: string, limit: number): Promise<void>;
  /** What the host, who owns the organization, reads from the app. */
  hostSees(): Promise<unknown>;
  stop(): Promise<void>;
}

function buildContract(): Uint8Array<ArrayBuffer> {
  const built = spawnSync(join(ROOT, "scripts/component-build.sh"), [LOGIC], {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
  });
  const path = built.stdout?.trim().split("\n").pop();
  if (built.status !== 0 || !path) throw new Error("building the contract failed");
  return new Uint8Array(readFileSync(path));
}

export async function setStage(log: (line: string) => void): Promise<Stage> {
  log("building the contract");
  const body = buildContract();
  const running = await healthy(LOCAL_NODES[0] as string);
  log(running ? "using the local cluster already running" : "starting a local three-node cluster");
  const cluster = running ? undefined : await startCluster({ fresh: true, log: join(STATE_DIR, "merod.log") });

  const agents: Agent[] = [];
  const stop = async () => {
    await Promise.all(agents.map((a) => a.stop()));
    cluster?.stop();
  };
  try {
    log("signing up the host, a buyer (ann) and a seller (sam)");
    const run = Date.now().toString(36);
    const [host, ann, sam] = (await Promise.all(
      ["host", ROLES.buyer, ROLES.seller].map((name, i) => signUp(`${name}-${run}`, LOCAL_NODES[i] as string)),
    )) as [Person, Person, Person];
    const { hash } = await host.client.packages.bundlePut({ body, contentType: "application/wasm" });
    const { orgId } = await host.client.orgs.create({ name: `private-deal-${run}` });
    for (const person of [ann, sam]) {
      const { token } = await host.client.orgs.inviteCreate(
        { org: orgId, role: "member", teams: [] },
        { confirm: passkeyConfirm(host.passkey) },
      );
      await person.client.orgs.inviteRedeem({ token });
    }
    const app = (await host.client.apps.create({ name: `private-deal-${run}`, bundle: hash, org: orgId })).appId;

    const agentOf = async (side: Side, person: Person) => {
      const { key } = await person.client.auth.apikeyCreate(
        { label: `${side} agent`, apps: [app], methods: AGENT_METHODS, ttlSecs: 86_400 },
        { confirm: passkeyConfirm(person.passkey) },
      );
      const agent = await Agent.start(side, person.accountId, { app, key, nodes: LOCAL_NODES });
      agents.push(agent);
      return agent;
    };
    const buyer = await agentOf("buyer", ann);
    const seller = await agentOf("seller", sam);

    return {
      host,
      buyer,
      seller,
      app,
      stop,
      setMandate: async (side, item, limit) => {
        const person = side === "buyer" ? ann : sam;
        await new PrivateDealClient(person.client, app).setMandate(
          { side, item, currency: "EUR", limit: String(limit), deals: 1, validHours: 24 },
          { confirm: passkeyConfirm(person.passkey) },
        );
      },
      hostSees: () => new PrivateDealClient(host.client, app).myNegotiations(),
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
