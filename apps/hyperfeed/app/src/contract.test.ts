import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import scenario from "../../logic/scenarios/feed.json";
import type { ActionMode, AgentMode, Decision, Filter, NotificationMode } from "./backend";
import * as contract from "./contract";
import { DemoBackend } from "./demo";
import type * as T from "./hyperfeedTypes";

const LOGIC = join(import.meta.dirname, "../../logic/src");

describe("the contract's limits and words", () => {
  const source = readdirSync(LOGIC)
    .filter((f) => f.endsWith(".rs"))
    .map((f) => readFileSync(join(LOGIC, f), "utf8"))
    .join("\n");

  /** A Rust constant's value, as JavaScript writes it: numbers, text, and lists of either or of pairs. */
  const inRust = (name: string): unknown => {
    const value = new RegExp(`const ${name}: [^=]+= ([^;]+);`).exec(source)?.[1];
    if (!value) throw new Error(`logic/src has no ${name}`);
    const js = value.replaceAll("&", "").replaceAll("(", "[").replaceAll(")", "]");
    return new Function(`return ${js}`)() as unknown;
  };

  it.each(Object.entries(contract))("%s is the contract's", (name, value) => {
    expect(value).toEqual(inRust(name));
  });
});

/**
 * The scenario the contract's own test runs (`logic/tests/scenarios.rs`), call
 * by call against the demo: what the contract answers, the demo answers, and
 * what it refuses, the demo refuses.
 */
describe("the demo, on the contract's scenario", () => {
  interface Line {
    as: string;
    op: string;
    method: string;
    args: Record<string, unknown>;
    expect?: { ok?: unknown; error?: string };
    save?: string;
  }

  const demo = new DemoBackend(false, 0);
  const a = <V>(args: Record<string, unknown>, name: string) => args[name] as V;
  const str = (args: Record<string, unknown>, name: string) => a<string>(args, name);

  /** How the demo is asked what the scenario asks the contract. Void methods answer `null`. */
  const CALLS: Record<string, (args: Record<string, unknown>) => unknown> = {
    setPolicy: (x) => demo.setPolicy(str(x, "appKey"), a<AgentMode>(x, "agent"), a<NotificationMode>(x, "notifications")),
    setGuard: (x) => demo.setGuard(str(x, "category"), a(x, "enabled")),
    setPaused: (x) => demo.setPaused(a(x, "paused")),
    setAccess: (x) => demo.setAccess(str(x, "agent"), a<T.Folder[]>(x, "folders"), a(x, "shell"), a(x, "web")),
    setAssignment: (x) => demo.setAssignment(str(x, "appKey"), str(x, "agent")),
    agentReach: (x) => demo.agentReach(str(x, "name"), a<T.ReachLine[]>(x, "lines")),
    settings: () => demo.settings(),
    addAgentAccount: (x) => demo.addAgentAccount(str(x, "account"), str(x, "name")),
    removeAgentAccount: (x) => demo.removeAgentAccount(str(x, "account")),
    checkAction: (x) => demo.verdict(str(x, "appKey"), str(x, "category"), a(x, "writes"), a<string | undefined>(x, "method")),
    proposeActions: (x) => demo.proposeActions(str(x, "appKey"), str(x, "applicationId"), a<T.ActionDef[]>(x, "actions"), str(x, "summary")),
    decideActions: async (x) => demo.decideActions(str(x, "appKey"), str(x, "applicationId"), a(x, "decision"), (await demo.actionSets())[0]!.updated_at),
    setActionMode: (x) => demo.setActionMode(str(x, "appKey"), str(x, "action"), a<ActionMode>(x, "mode")),
    actionSets: () => demo.actionSets(),
    recordAction: (x) => demo.recordAction(a<T.ActionInput>(x, "input")),
    recordNotification: (x) => demo.recordNotification(a<T.NotificationInput>(x, "input")),
    feed: (x) => demo.feed(a<Filter>(x, "filter"), str(x, "appKey")),
    chain: (x) => demo.chain(str(x, "chain")),
    markSeen: (x) => demo.markSeen(a(x, "ids")),
    markAllSeen: () => demo.markAllSeen(),
    resolveAction: (x) => demo.resolveAction(str(x, "id"), a<Decision>(x, "decision"), str(x, "answer")),
    answerNotification: (x) => demo.answerNotification(str(x, "id"), str(x, "answer")),
    completeAnswer: (x) => demo.completeAnswer(str(x, "id"), a(x, "outcome"), str(x, "note")),
    say: (x) => demo.say(str(x, "chain"), str(x, "text"), [], str(x, "mode")),
    sayWith: (x) => demo.say(str(x, "chain"), str(x, "text"), a<T.Attachment[]>(x, "attachments")),
    agentSay: (x) => demo.agentSay(str(x, "chain"), str(x, "replyTo"), str(x, "text"), undefined, str(x, "headline")),
    agentAsk: (x) => demo.agentAsk(str(x, "chain"), str(x, "replyTo"), str(x, "text"), a<T.Ask>(x, "ask")),
    startTask: (x) => demo.startTask(str(x, "from"), str(x, "text"), str(x, "headline")),
    lenses: () => demo.lenses(),
    archive: (x) => demo.archive(a(x, "chains"), Number(x.until)),
    claimChain: (x) => demo.claimChain(str(x, "chain"), str(x, "session"), Number(x.ttlMs), str(x, "agent")),
    releaseChain: (x) => demo.releaseChain(str(x, "chain"), str(x, "session")),
    addRule: (x) => demo.addRule(str(x, "text")),
    addAgentRule: (x) => demo.addAgentRule(str(x, "agent"), str(x, "text")),
    proposeRule: (x) => demo.proposeRule(str(x, "text"), str(x, "why"), str(x, "chain")),
    setCheckpoint: (x) => demo.setCheckpoint(str(x, "chain"), a<T.CheckpointInput>(x, "input")),
    checkpoint: (x) => demo.checkpoint(str(x, "chain")),
    addWatch: (x) => demo.addWatch(a<T.WatchInput>(x, "input")),
    watches: (x) => demo.watches(str(x, "chain")),
    recordPr: (x) => demo.recordPr(a<T.PrInput>(x, "input")),
    prs: (x) => demo.prs(str(x, "chain")),
    addLink: (x) => demo.addLink(str(x, "chain"), a<{ subject: string }>(x, "input").subject, a<{ label: string }>(x, "input").label),
    touchSubject: (x) => demo.touchSubject(str(x, "chain"), str(x, "subject")),
    links: (x) => demo.links(str(x, "chain")),
    removeLink: (x) => demo.removeLink(str(x, "chain"), str(x, "subject")),
    setSituation: (x) => demo.setSituation(str(x, "chain"), a<T.SituationInput>(x, "input")),
    clearSituation: (x) => demo.clearSituation(str(x, "chain")),
    situations: () => demo.situations(),
    autoruns: () => demo.autoruns(),
  };

  /**
   * What the demo does not have, because nothing in it is an agent's runtime:
   * its memory, push keys, lease renewals, and lenses it proposes itself. Its
   * one account is the owner, so no one else calls it.
   */
  const NOT_IN_DEMO = [
    "openQuestions", "proposeLens", "decideLens", "item", "agentSeen", "renewChain", "chainLease", "putMemos", "memos", "dropMemos", "clearMemos",
    "setPushKey", "addPushDevice", "pushKey", "pushDevices", "removePushDevice",
  ];

  const lines = (scenario as unknown as Line[]).filter((l) => l.as === "owner");

  it("answers and refuses as the contract does", async () => {
    const saved: Record<string, unknown> = {};
    const called = new Set<string>();
    for (const [i, line] of lines.entries()) {
      const call = CALLS[line.method];
      if (!call) {
        expect(NOT_IN_DEMO, `step ${i}: ${line.method} is new in the scenario`).toContain(line.method);
        continue;
      }
      called.add(line.method);
      const at = `step ${i}: ${line.method} ${JSON.stringify(line.args)}`;
      let out: unknown;
      let refused: string | null = null;
      try {
        out = (await call(line.args)) ?? null;
      } catch (e) {
        refused = (e as Error).message;
      }
      if (line.expect?.error) {
        expect(refused, at).not.toBeNull();
        continue;
      }
      expect(refused, at).toBeNull();
      if (line.save) saved[line.save] = out;
      if (!line.expect) continue;
      const ok = line.expect.ok;
      expect(JSON.parse(JSON.stringify(out)), at).toEqual(typeof ok === "string" && ok.startsWith("$") ? JSON.parse(JSON.stringify(saved[ok.slice(1)])) : ok);
    }
    expect(called.size).toBeGreaterThan(30);
  });
});
