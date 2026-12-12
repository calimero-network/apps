import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Cloud AI can be picked in this build, as on staging.
vi.hoisted(() => {
  vi.stubEnv("VITE_SYLENCE_CLOUD_AI", "1");
});

import type { ActionView, SegmentView } from "./sylenceApi";
import { MeetingPage } from "./MeetingPage";
import { RegenerateActions } from "./RegenerateActions";
import { fakeWorkspace, meeting } from "./test/workspace";
import { AI_MODEL, setAnalyzeWith } from "./lib/analyzeWith";
import { markTried } from "./lib/autoSummary";
import { analyzeSection, refusesOnly } from "./lib/scopedAnalyze";
import { regenerateWithCloudAi } from "./lib/regenerateActions";
import { summarizeWithCloudAi } from "./lib/regenerateSummary";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/**
 * What mero-js throws when a contract from before `only` is sent one: `422 APP_ERROR`, `appCode`
 * `BadArgs`, serde's words in `fields.message` (the page shows them as "Only: unknown field…").
 */
const unknownOnly = () =>
  Object.assign(new Error("422 APP_ERROR: the app refused the call"), {
    status: 422,
    code: "APP_ERROR",
    appCode: "BadArgs",
    fields: { message: "only: unknown field `only`, expected one of `meetingId`, `model`, `replace`" },
  });

/** `analyzeWithAi` as the contract before `only` answers it: every section, or `BadArgs` for the new field. */
const oldAnalyze = (queued = 3) => (args: Record<string, unknown>) => {
  if ("only" in args) throw unknownOnly();
  return queued;
};

const seg = (seq: number, text: string, speaker = "others", name = ""): SegmentView => ({
  seq,
  name,
  startMs: seq * 65_000,
  endMs: seq * 65_000 + 2_500,
  speaker,
  text,
  edited: false,
});

const lines = [seg(0, "Morning all", "you"), seg(1, "Cy will send the deck", "others", "Cy"), seg(2, "Then demos", "you")];

const generated: ActionView = {
  id: "gen",
  meetingId: "aa11",
  text: "Old guess",
  assignee: "",
  done: false,
  sourceSeq: null,
  createdBy: "bob",
  createdAt: "1",
  updatedAt: "1",
};

const asked = (sent: { method: string; args: Record<string, unknown> }[]) => sent.filter((s) => s.method === "analyzeWithAi").map((s) => s.args);

describe("refusesOnly", () => {
  it("knows the old contract's refusal of `only`, and nothing else", () => {
    expect(refusesOnly(unknownOnly())).toBe(true);
    expect(refusesOnly({ appCode: "BadArgs", fields: { message: "unknown field `only`, expected one of `meetingId`" } })).toBe(true);
    expect(refusesOnly(Object.assign(new Error("unknown field `replace`"), { appCode: "BadArgs" }))).toBe(false);
    expect(refusesOnly(Object.assign(new Error("unknown field `only`"), { appCode: "Forbidden" }))).toBe(false);
    expect(refusesOnly(new Error("network"))).toBe(false);
    expect(refusesOnly(null)).toBe(false);
  });
});

describe("analyzeSection", () => {
  it("sends `only` to a contract that takes it", async () => {
    const fake = fakeWorkspace({ analyzeWithAi: () => 1 });
    expect(await analyzeSection(fake.workspace.act, { meetingId: "m1", model: "qwen", only: "summary" })).toEqual({ queued: 1, scoped: true });
    expect(asked(fake.sent)).toEqual([{ meetingId: "m1", model: "qwen", only: "summary" }]);
  });

  it("asks an old contract again without `only`, once, and remembers it for the workspace", async () => {
    const fake = fakeWorkspace({ analyzeWithAi: oldAnalyze(3) });
    expect(await analyzeSection(fake.workspace.act, { meetingId: "m1", model: "qwen", replace: ["a"], only: "actions" })).toEqual({ queued: 3, scoped: false });
    expect(asked(fake.sent)).toEqual([
      { meetingId: "m1", model: "qwen", replace: ["a"], only: "actions" },
      { meetingId: "m1", model: "qwen", replace: ["a"] },
    ]);
    // The next one goes straight to the old shape.
    await analyzeSection(fake.workspace.act, { meetingId: "m1", model: "qwen", only: "people" });
    expect(asked(fake.sent).at(-1)).toEqual({ meetingId: "m1", model: "qwen" });
    expect(asked(fake.sent)).toHaveLength(3);
  });

  it("throws any other refusal as it came", async () => {
    const refused = Object.assign(new Error("not now"), { appCode: "CloudAi", fields: { code: "not_approved" } });
    const fake = fakeWorkspace({
      analyzeWithAi: () => {
        throw refused;
      },
    });
    await expect(analyzeSection(fake.workspace.act, { meetingId: "m1", model: "qwen", only: "summary" })).rejects.toMatchObject({ appCode: "CloudAi", fields: { code: "not_approved" } });
    expect(asked(fake.sent)).toHaveLength(1);
  });
});

describe("on a workspace whose contract predates `only`", () => {
  it("Regenerate action items ends on the meeting's MeetingChanged, as before, not waiting for an empty ActionChanged", async () => {
    const fake = fakeWorkspace({ analyzeWithAi: oldAnalyze(2) });
    let ended = false;
    const done = regenerateWithCloudAi({
      act: fake.workspace.act,
      subscribe: fake.workspace.subscribe,
      meetingId: "aa11",
      model: "qwen",
      remove: [generated],
      waitMs: 5_000,
    }).then(() => {
      ended = true;
    });
    await waitFor(() => expect(asked(fake.sent)).toHaveLength(2));
    expect(asked(fake.sent)[1]).toEqual({ meetingId: "aa11", model: "qwen", replace: ["gen"] });
    await new Promise((r) => setTimeout(r, 0));
    expect(ended).toBe(false);
    fake.emit({ kind: "MeetingChanged", data: { id: "aa11" } } as never);
    await done;
    expect(ended).toBe(true);
  });

  it("Regenerate action items still ends when the old contract's MeetingChanged came before its call answered", async () => {
    let emit: (() => void) | null = null;
    const fake = fakeWorkspace({
      analyzeWithAi: (args) => {
        if ("only" in args) throw unknownOnly();
        emit?.();
        return 2;
      },
    });
    emit = () => fake.emit({ kind: "MeetingChanged", data: { id: "aa11" } } as never);
    await regenerateWithCloudAi({
      act: fake.workspace.act,
      subscribe: fake.workspace.subscribe,
      meetingId: "aa11",
      model: "qwen",
      remove: [],
      waitMs: 5_000,
    });
  });

  it("with a new contract, a MeetingChanged alone does not end Regenerate action items", async () => {
    const fake = fakeWorkspace({ analyzeWithAi: () => 1 });
    let ended = false;
    const done = regenerateWithCloudAi({
      act: fake.workspace.act,
      subscribe: fake.workspace.subscribe,
      meetingId: "aa11",
      model: "qwen",
      remove: [],
      waitMs: 5_000,
    }).then(() => {
      ended = true;
    });
    await waitFor(() => expect(asked(fake.sent)).toEqual([{ meetingId: "aa11", model: "qwen", replace: [], only: "actions" }]));
    fake.emit({ kind: "MeetingChanged", data: { id: "aa11" } } as never);
    await new Promise((r) => setTimeout(r, 10));
    expect(ended).toBe(false);
    fake.emit({ kind: "ActionChanged", data: { id: "", meetingId: "aa11" } } as never);
    await done;
  });

  it("Write summary ends on the summary's MeetingChanged", async () => {
    const fake = fakeWorkspace({ analyzeWithAi: oldAnalyze(2) });
    const done = summarizeWithCloudAi({ act: fake.workspace.act, subscribe: fake.workspace.subscribe, meetingId: "aa11", model: "qwen", waitMs: 5_000 });
    await waitFor(() => expect(asked(fake.sent)).toHaveLength(2));
    expect(asked(fake.sent)).toEqual([
      { meetingId: "aa11", model: "qwen", only: "summary" },
      { meetingId: "aa11", model: "qwen" },
    ]);
    fake.emit({ kind: "MeetingChanged", data: { id: "aa11" } } as never);
    await done;
  });

  /** An ended meeting with no summary yet, opened by its recorder, on the old contract. */
  function page() {
    const fake = fakeWorkspace({
      getMeeting: () => meeting({ segments: lines.length }),
      listActions: () => [generated],
      transcript: () => ({ segments: lines, next: null }),
      insights: () => null,
      analyzeWithAi: oldAnalyze(3),
      shareLinkStatus: () => ({ enabled: false, token: "" }),
      listShares: () => [],
    });
    render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me="bob" isOwner={false} onBack={vi.fn()} />);
    const card = (name: string) => screen.getByRole("heading", { name }).closest("section")!;
    return { ...fake, card };
  }

  it("Analyze (people) runs every section and shows no error", async () => {
    setAnalyzeWith("cloud", "analyze");
    markTried("aa11");
    const p = page();
    await screen.findByText("Then demos");
    fireEvent.click(within(p.card("People")).getByRole("button", { name: /^Analyze$/ }));
    await waitFor(() =>
      expect(asked(p.sent)).toEqual([
        { meetingId: "aa11", model: AI_MODEL, only: "people" },
        { meetingId: "aa11", model: AI_MODEL },
      ]),
    );
    expect(within(p.card("People")).getByRole("status").textContent).toContain("Cloud AI is writing");
    // The old contract writes the summary too: its card says so.
    expect(await within(p.card("Summary")).findByTestId("summary-writing")).toBeTruthy();
    expect(screen.queryByText(/unknown field/)).toBeNull();
    p.emit({ kind: "InsightsChanged", data: { meetingId: "aa11" } } as never);
    await waitFor(() => expect(within(p.card("People")).queryByText(/Cloud AI is writing/)).toBeNull());
    expect(screen.queryByText(/unknown field/)).toBeNull();
  });

  it("Write summary asks again without `only` and shows no error", async () => {
    setAnalyzeWith("cloud", "summary");
    markTried("aa11");
    const p = page();
    await screen.findByText("Then demos");
    fireEvent.click(within(p.card("Summary")).getByTestId("regenerate-summary"));
    fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));
    await waitFor(() =>
      expect(asked(p.sent)).toEqual([
        { meetingId: "aa11", model: AI_MODEL, only: "summary" },
        { meetingId: "aa11", model: AI_MODEL },
      ]),
    );
    expect(await within(p.card("Summary")).findByTestId("regenerate-summary-running")).toBeTruthy();
    expect(screen.queryByText(/unknown field/)).toBeNull();
  });

  it("Regenerate action items asks again without `only`, then finishes on the old answer", async () => {
    setAnalyzeWith("cloud", "actions");
    const fake = fakeWorkspace({ analyzeWithAi: oldAnalyze(2) });
    render(<RegenerateActions workspace={fake.workspace} meetingId="aa11" actions={[generated]} segments={lines} writers={["bob"]} model="qwen" />);
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    fireEvent.click(screen.getByRole("button", { name: /Write action items/ }));
    await waitFor(() =>
      expect(asked(fake.sent)).toEqual([
        { meetingId: "aa11", model: "qwen", replace: ["gen"], only: "actions" },
        { meetingId: "aa11", model: "qwen", replace: ["gen"] },
      ]),
    );
    expect(await screen.findByTestId("regenerate-running")).toBeTruthy();
    fake.emit({ kind: "MeetingChanged", data: { id: "aa11" } } as never);
    await waitFor(() => expect(screen.queryByTestId("regenerate-running")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

});
