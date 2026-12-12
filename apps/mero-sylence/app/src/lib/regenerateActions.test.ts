import { describe, expect, it, vi } from "vitest";
import type { ActionView, SegmentView } from "../sylenceApi";
import type { AppEvent } from "../generated/client";
import type { EventListener, Workspace } from "../useWorkspace";
import type { FromInsightsWorker, ToInsightsWorker } from "../ai/insightsProtocol";
import {
  findActionsByPhrase,
  planRegenerate,
  regenerateWithCloudAi,
  replaceActions,
  writeActionsWithModel,
  writerOn,
  type WriterWorker,
} from "./regenerateActions";

const action = (over: Partial<ActionView> = {}): ActionView => ({
  id: "a1",
  meetingId: "m1",
  text: "Send the deck",
  assignee: "",
  done: false,
  sourceSeq: null,
  createdBy: "bob",
  createdAt: "10",
  updatedAt: "10",
  ...over,
});

const seg = (seq: number, text: string, speaker = "others", name = ""): SegmentView => ({
  seq,
  name,
  speaker,
  text,
  startMs: seq * 1_000,
  endMs: seq * 1_000 + 900,
  edited: false,
});

/** A fake `act` over a contract that only records what it was asked. */
function contract(answers: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
  const calls: { method: string; args: Record<string, unknown> }[] = [];
  const client = new Proxy(
    {},
    {
      get:
        (_t, method: string) =>
        async (args: Record<string, unknown>) => {
          calls.push({ method, args });
          return answers[method]?.(args) ?? null;
        },
    },
  );
  const act = (async (fn: (c: never) => Promise<unknown>) => fn(client as never)) as Workspace["act"];
  return { act, calls };
}

function events() {
  const listeners = new Set<EventListener>();
  const subscribe: Workspace["subscribe"] = (fn) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  };
  const emit = (e: AppEvent) => listeners.forEach((fn) => fn(e));
  return { subscribe, emit, listeners };
}

describe("regenerating action items", () => {
  it("replaces only open, untouched items added by the recorder or whoever regenerates", () => {
    const generated = action({ id: "gen" });
    const mine = action({ id: "mine", createdBy: "me" });
    const done = action({ id: "done", done: true });
    const edited = action({ id: "edited", updatedAt: "11" });
    const teammate = action({ id: "team", createdBy: "cy" });
    const { keep, replace } = planRegenerate([generated, mine, done, edited, teammate], ["bob", "me"]);
    expect(replace.map((a) => a.id)).toEqual(["gen", "mine"]);
    expect(keep.map((a) => a.id)).toEqual(["done", "edited", "team"]);
  });

  it("writes new items with the notes model, never repeating a kept one", async () => {
    const generate = vi.fn(async () =>
      ["SUMMARY:", "They planned the launch.", "ACTION ITEMS:", "- Send the deck | Eve | Friday", "- Book the venue | Sam | -"].join("\n"),
    );
    const parts: [number, number][] = [];
    const add = await writeActionsWithModel([seg(0, "Eve, send the deck by Friday"), seg(1, "Sam books the venue")], generate, ["Book the venue"], (d, o) =>
      parts.push([d, o]),
    );
    expect(add).toEqual([{ text: "Send the deck (by Friday)", assignee: "Eve", sourceSeq: null }]);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(parts).toEqual([[1, 1]]);
  });

  it("keeps the model to the transcript: a made-up owner cleared, a made-up or copied task dropped", async () => {
    const generate = vi.fn(async () =>
      [
        "```",
        "SUMMARY:",
        "The launch plan is set.",
        "ACTION ITEMS:",
        "- Send the launch email to the list | Priya | Friday",
        "- Write the pricing page copy | Eve | Wednesday",
        "```",
        "Hope this helps!",
      ].join("\n"),
    );
    const add = await writeActionsWithModel([seg(0, "Okay, can someone send the launch email to the list by Friday?")], generate, []);
    expect(add).toEqual([{ text: "Send the launch email to the list (by Friday)", assignee: "", sourceSeq: null }]);
  });

  it("finds items by phrase without a notes model, each pointing at its line", () => {
    const add = findActionsByPhrase([seg(0, "I'll send the deck tomorrow.", "you"), seg(1, "Sounds good.")], []);
    expect(add.length).toBeGreaterThan(0);
    expect(add.every((a) => a.sourceSeq === 0)).toBe(true);
  });

  it("removes the old items, then adds the new ones", async () => {
    const { act, calls } = contract();
    const added = await replaceActions(act, "m1", [action({ id: "old" })], [{ text: "Book the venue", assignee: "Sam", sourceSeq: 3 }]);
    expect(added).toBe(1);
    expect(calls).toEqual([
      { method: "removeAction", args: { actionId: "old" } },
      { method: "addAction", args: { meetingId: "m1", text: "Book the venue", assignee: "Sam", sourceSeq: 3 } },
    ]);
  });

  it("asks the writer through the insights worker: loads it once, then one prompt at a time", async () => {
    const sent: ToInsightsWorker[] = [];
    const listeners = new Set<(e: Event) => void>();
    const worker: WriterWorker = {
      postMessage: (m: ToInsightsWorker) => {
        sent.push(m);
        if (m.type !== "generate") return;
        setTimeout(() => {
          const reply = (data: FromInsightsWorker) => listeners.forEach((fn) => fn({ data } as MessageEvent));
          reply({ type: "progress", step: "writer", fraction: 0.5 });
          reply({ type: "text", id: m.id, text: `answer ${m.id}` });
        }, 0);
      },
      terminate: vi.fn(),
      addEventListener: ((_: string, fn: (e: Event) => void) => listeners.add(fn)) as never,
      removeEventListener: ((_: string, fn: (e: Event) => void) => listeners.delete(fn)) as never,
    };
    const loads: number[] = [];
    const generate = writerOn(worker, "small", (f) => loads.push(f));
    expect(await generate([{ role: "user", content: "a" }])).toBe("answer 1");
    expect(await generate([{ role: "user", content: "b" }])).toBe("answer 2");
    expect(sent.map((m) => m.type)).toEqual(["loadWriter", "generate", "generate"]);
    expect(loads[0]).toBe(0.5);
    expect(listeners.size).toBe(0);
  });

  describe("with Cloud AI", () => {
    it("asks the contract to replace the old items and ends on the new answer, removing nothing itself", async () => {
      const { act, calls } = contract({ analyzeWithAi: () => 3 });
      const ev = events();
      const done = regenerateWithCloudAi({ act, subscribe: ev.subscribe, meetingId: "m1", model: "qwen", remove: [action({ id: "old" })], waitMs: 5_000 });
      await vi.waitFor(() => expect(calls.some((c) => c.method === "analyzeWithAi")).toBe(true));
      // The replaced item's own event is not the answer.
      ev.emit({ kind: "ActionChanged", data: { id: "old", meetingId: "m1" } });
      ev.emit({ kind: "ActionChanged", data: { id: "new1", meetingId: "m1" } });
      await done;
      expect(calls).toEqual([{ method: "analyzeWithAi", args: { meetingId: "m1", model: "qwen", replace: ["old"], only: "actions" } }]);
      expect(ev.listeners.size).toBe(0);
    });

    it("ends on the contract's word that the items were read, not on a summary saved meanwhile", async () => {
      const { act } = contract({ analyzeWithAi: () => 1 });
      const ev = events();
      let ended = false;
      const done = regenerateWithCloudAi({ act, subscribe: ev.subscribe, meetingId: "m1", model: "qwen", remove: [], waitMs: 5_000 }).then(() => {
        ended = true;
      });
      await vi.waitFor(() => expect(ev.listeners.size).toBe(1));
      ev.emit({ kind: "MeetingChanged", data: { id: "m1" } });
      await new Promise((r) => setTimeout(r, 10));
      expect(ended).toBe(false);
      // Nothing new found: an empty id.
      ev.emit({ kind: "ActionChanged", data: { id: "", meetingId: "m1" } });
      await done;
      expect(ended).toBe(true);
    });

    it("leaves the old items as they were, ids and all, and says why when the request fails", async () => {
      const { act, calls } = contract({ analyzeWithAi: () => 2 });
      const ev = events();
      const old = action({ id: "old", text: "Send the deck", assignee: "Eve", sourceSeq: 4 });
      const done = regenerateWithCloudAi({ act, subscribe: ev.subscribe, meetingId: "m1", model: "qwen", remove: [old], waitMs: 5_000 });
      await vi.waitFor(() => expect(calls.some((c) => c.method === "analyzeWithAi")).toBe(true));
      ev.emit({ kind: "ActionFailed", data: { actionId: "x", method: "aiPerson", reason: "ignored" } });
      ev.emit({ kind: "ActionFailed", data: { actionId: "y", method: "aiSummary", reason: JSON.stringify({ code: "CloudAi", fields: { code: "not_approved", fatal: true, message: "node words" } }) } });
      await expect(done).rejects.toThrow(/isn't turned on for this workspace/);
      expect(calls.map((c) => c.method)).toEqual(["analyzeWithAi"]);
    });

    it("says why when the request fails after Cloud AI took it", async () => {
      const { act, calls } = contract({ analyzeWithAi: () => 2 });
      const ev = events();
      const done = regenerateWithCloudAi({ act, subscribe: ev.subscribe, meetingId: "m1", model: "qwen", remove: [action({ id: "old" })], waitMs: 5_000 });
      await vi.waitFor(() => expect(calls.some((c) => c.method === "analyzeWithAi")).toBe(true));
      ev.emit({ kind: "AiFailed", data: { method: "aiSummary", reason: "used", code: "over_monthly_limit", fatal: true, meetingId: "m1", folderId: "" } });
      await expect(done).rejects.toThrow(/allowance for the month/);
      expect(calls.map((c) => c.method)).toEqual(["analyzeWithAi"]);
    });

    it("touches no item when nothing answers in time, so a late answer cannot duplicate them", async () => {
      const { act, calls } = contract({ analyzeWithAi: () => 2 });
      const ev = events();
      await expect(
        regenerateWithCloudAi({ act, subscribe: ev.subscribe, meetingId: "m1", model: "qwen", remove: [action({ id: "old" })], waitMs: 5 }),
      ).rejects.toThrow(/^No answer from Cloud AI/);
      expect(calls.map((c) => c.method)).toEqual(["analyzeWithAi"]);
    });
  });
});
