import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SegmentView } from "./sylenceApi";
import type { FromInsightsWorker, ToInsightsWorker } from "./ai/insightsProtocol";
import type { WriterWorker } from "./lib/regenerateActions";
import { fakeWorkspace, meeting } from "./test/workspace";
import { RegenerateSummary } from "./RegenerateSummary";
import { CLOUD_AI_READY, getAnalyzeWith, setAnalyzeWith, storedAnalyzeWith } from "./lib/analyzeWith";
import type { BillingClient } from "./lib/billing";
import { wasTried } from "./lib/autoSummary";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const segments: SegmentView[] = [
  { seq: 0, name: "", speaker: "you", text: "Eve, can you send the pricing deck by Friday?", startMs: 0, endMs: 2_000, edited: false },
  { seq: 1, name: "Eve", speaker: "others", text: "Sure, the pricing deck goes out Friday.", startMs: 2_100, endMs: 3_000, edited: false },
  { seq: 2, name: "", speaker: "you", text: "Great, then we book the venue next week.", startMs: 3_100, endMs: 5_000, edited: false },
];

function notesWorker(answer: string, delayMs = 0): () => WriterWorker {
  return () => {
    const listeners = new Set<(e: Event) => void>();
    return {
      postMessage: (m: ToInsightsWorker) => {
        if (m.type !== "generate") return;
        setTimeout(() => listeners.forEach((fn) => fn({ data: { type: "text", id: m.id, text: answer } satisfies FromInsightsWorker } as MessageEvent)), delayMs);
      },
      terminate: vi.fn(),
      addEventListener: ((_: string, fn: (e: Event) => void) => listeners.add(fn)) as never,
      removeEventListener: ((_: string, fn: (e: Event) => void) => listeners.delete(fn)) as never,
    };
  };
}

/** Generate summary, then Write summary in the dialog that asks which model. */
function generate() {
  fireEvent.click(screen.getByTestId("regenerate-summary"));
  fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));
}

const answer = "SUMMARY:\nPricing deck due Friday.\nACTION ITEMS:\n- Send the deck | Eve | Friday";

describe("Generate and regenerate the summary", () => {
  it("generates a missing summary with the local model, once the download is approved", async () => {
    const fake = fakeWorkspace({ setSummary: (a) => meeting({ summary: String(a.summary) }) });
    const createWorker = vi.fn(notesWorker(answer));
    render(
      <RegenerateSummary
        workspace={fake.workspace}
        meetingId="m1"
        summary=""
        segments={segments}
        canSave
        webgpu={() => true}
        createWorker={createWorker}
        modelsMissing={async (repos) => [...repos]}
        billing={null}
      />,
    );
    const button = screen.getByTestId("regenerate-summary");
    expect(button.textContent).toContain("Generate summary");
    fireEvent.click(button);
    expect(screen.getByTestId("regenerate-summary-confirm").textContent).toContain("Write a summary?");
    expect(screen.getByRole("radio", { name: /On this laptop/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));
    const dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    expect(createWorker).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Download and continue" }));
    expect(await screen.findByText(/Summary written with the Smart notes model/)).toBeTruthy();
    expect(fake.sent.map((s) => [s.method, s.args])).toEqual([["setSummary", { meetingId: "m1", summary: "Pricing deck due Friday." }]]);
  });

  it("asks before replacing a summary: Cancel keeps it, Write summary writes a new one", async () => {
    const fake = fakeWorkspace({ setSummary: (a) => meeting({ summary: String(a.summary) }) });
    render(
      <RegenerateSummary
        workspace={fake.workspace}
        meetingId="m1"
        summary="Edited by hand."
        segments={segments}
        canSave
        webgpu={() => true}
        createWorker={notesWorker(answer)}
        modelsMissing={async () => []}
        billing={null}
      />,
    );
    const button = screen.getByTestId("regenerate-summary");
    expect(button.textContent).toContain("Regenerate");
    fireEvent.click(button);
    expect(screen.getByTestId("regenerate-summary-confirm").textContent).toContain("Replace the current summary?");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("regenerate-summary-confirm")).toBeNull();
    expect(fake.sent).toEqual([]);

    fireEvent.click(screen.getByTestId("regenerate-summary"));
    fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));
    expect(await screen.findByText(/Summary written with the Smart notes model/)).toBeTruthy();
    expect(fake.sent.map((s) => s.method)).toEqual(["setSummary"]);
  });

  it("asks in a dialog that Esc cancels, and remembers the model picked only once it writes", async () => {
    const fake = fakeWorkspace({ setSummary: (a) => meeting({ summary: String(a.summary) }) });
    render(
      <RegenerateSummary
        workspace={fake.workspace}
        meetingId="m1"
        summary="Edited by hand."
        segments={segments}
        canSave
        webgpu={() => true}
        createWorker={notesWorker(answer)}
        modelsMissing={async () => []}
        billing={null}
      />,
    );
    fireEvent.click(screen.getByTestId("regenerate-summary"));
    const dialog = screen.getByRole("dialog", { name: "Replace the current summary?" });
    expect(screen.getByTestId("regenerate-summary-confirm-warning").textContent).toContain("changes made to the current one by hand are lost");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(Object.keys(localStorage).filter((k) => k.includes("analyze-with"))).toEqual([]);
    expect(fake.sent).toEqual([]);

    fireEvent.click(screen.getByTestId("regenerate-summary"));
    fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));
    expect(await screen.findByText(/Summary written with the Smart notes model/)).toBeTruthy();
    // Kept for the summary alone.
    expect(Object.keys(localStorage).filter((k) => k.includes("analyze-with"))).toEqual([expect.stringContaining("analyze-with:summary")]);
    expect(storedAnalyzeWith("summary")).toBe("local");
  });

  it("says Cloud AI is writing the summary in the button's place while it does", () => {
    const fake = fakeWorkspace({});
    render(<RegenerateSummary workspace={fake.workspace} meetingId="m1" summary="" segments={segments} canSave busy writing billing={null} />);
    expect(screen.getByTestId("summary-writing").textContent).toContain("Cloud AI is writing the summary");
    expect(screen.queryByTestId("regenerate-summary")).toBeNull();
  });

  it("says why when there is no WebGPU for the local model", async () => {
    const fake = fakeWorkspace({});
    render(<RegenerateSummary workspace={fake.workspace} meetingId="m1" summary="" segments={segments} canSave webgpu={() => false} billing={null} />);
    generate();
    expect((await screen.findByRole("alert")).textContent).toMatch(/no WebGPU.*Pick Cloud AI/);
    expect(fake.sent).toEqual([]);
  });

  it.skipIf(!CLOUD_AI_READY)("waits for Cloud AI's summary when Cloud AI is picked", async () => {
    setAnalyzeWith("cloud");
    const fake = fakeWorkspace({ analyzeWithAi: () => 2 });
    render(<RegenerateSummary workspace={fake.workspace} meetingId="m1" summary="" segments={segments} canSave={false} model="qwen" billing={null} />);
    generate();
    expect((await screen.findByTestId("regenerate-summary-running")).textContent).toContain("Cloud AI is writing the summary");
    await waitFor(() => expect(fake.sent.map((s) => s.method)).toEqual(["analyzeWithAi"]));
    fake.emit({ kind: "MeetingChanged", data: { id: "m1" } });
    expect(await screen.findByText(/Summary written with Cloud AI/)).toBeTruthy();
  });

  it.skipIf(!CLOUD_AI_READY)("explains a failed Cloud AI summary", async () => {
    setAnalyzeWith("cloud");
    const fake = fakeWorkspace({ analyzeWithAi: () => 2 });
    render(<RegenerateSummary workspace={fake.workspace} meetingId="m1" summary="" segments={segments} canSave model="qwen" billing={null} />);
    generate();
    await waitFor(() => expect(fake.sent.some((s) => s.method === "analyzeWithAi")).toBe(true));
    // A person's request failing is not the summary's.
    fake.emit({ kind: "AiFailed", data: { method: "aiPerson", reason: "NotLinked" } } as never);
    expect(screen.queryByRole("alert")).toBeNull();
    fake.emit({ kind: "AiFailed", data: { method: "aiSummary", reason: "no endpoint", code: "not_linked", fatal: true } } as never);
    expect((await screen.findByRole("alert")).textContent).toContain("isn't connected to Cloud AI yet");
    expect(screen.getByTestId("regenerate-summary").textContent).toContain("Generate summary");
  });

  it.skipIf(!CLOUD_AI_READY)("stops at the Cloud AI billing gate when the calls are used up", async () => {
    setAnalyzeWith("cloud");
    const fake = fakeWorkspace({ analyzeWithAi: () => 2 });
    const billing: BillingClient = {
      mock: true,
      balance: async () => ({ plan: "free", credits: 0, recent: [] }),
      packs: async () => [],
      checkout: async () => "",
      estimate: () => 1,
    };
    render(<RegenerateSummary workspace={fake.workspace} meetingId="m1" summary="" segments={segments} canSave model="qwen" billing={billing} />);
    generate();
    expect((await screen.findByRole("alert")).textContent).toContain("Out of Cloud AI calls");
    expect(fake.sent).toEqual([]);
  });

  it.skipIf(!CLOUD_AI_READY)("offers the remembered model for a first summary, and the local one instead when picked", async () => {
    setAnalyzeWith("cloud");
    const fake = fakeWorkspace({ setSummary: (a) => meeting({ summary: String(a.summary) }) });
    render(
      <RegenerateSummary
        workspace={fake.workspace}
        meetingId="m1"
        summary=""
        segments={segments}
        canSave
        webgpu={() => true}
        createWorker={notesWorker(answer)}
        modelsMissing={async () => []}
        billing={null}
      />,
    );
    fireEvent.click(screen.getByTestId("regenerate-summary"));
    expect(screen.getByRole("radio", { name: /Cloud AI/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: /On this laptop/ }));
    fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));
    expect(await screen.findByText(/Summary written with the Smart notes model/)).toBeTruthy();
    expect(fake.sent.map((s) => s.method)).toEqual(["setSummary"]);
    expect(getAnalyzeWith("summary")).toBe("local");
    // Only the summary's choice changed: Analyze still starts on Cloud AI.
    expect(getAnalyzeWith("analyze")).toBe("cloud");
  });
});

describe("the summary written by itself on this laptop after the call", () => {
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const props = (over: Partial<Parameters<typeof RegenerateSummary>[0]> = {}) => {
    const fake = fakeWorkspace({ setSummary: (a) => meeting({ summary: String(a.summary) }) });
    const createWorker = vi.fn(notesWorker(answer));
    return {
      fake,
      createWorker,
      props: {
        workspace: fake.workspace,
        meetingId: "m1",
        summary: "",
        segments,
        canSave: true,
        webgpu: () => true,
        createWorker,
        modelsMissing: async () => [],
        billing: null,
        auto: true,
        ...over,
      } as Parameters<typeof RegenerateSummary>[0],
    };
  };

  it("writes it once with the downloaded notes model, with no dialog", async () => {
    const { fake, createWorker, props: p } = props();
    const first = render(<RegenerateSummary {...p} />);
    expect(await screen.findByText(/Summary written with the Smart notes model/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fake.sent.map((s) => [s.method, s.args])).toEqual([["setSummary", { meetingId: "m1", summary: "Pricing deck due Friday." }]]);
    expect(wasTried("m1")).toBe(true);
    // Once per meeting: opened again, it waits for the button.
    first.unmount();
    render(<RegenerateSummary {...p} />);
    await settle();
    expect(createWorker).toHaveBeenCalledTimes(1);
    // The remembered choice is the person's: a run by itself doesn't keep one.
    expect(Object.keys(localStorage).some((k) => k.includes("analyze-with"))).toBe(false);
  });

  it("leaves it to the button when the notes model isn't downloaded: no download, no prompt", async () => {
    const { fake, createWorker, props: p } = props({ modelsMissing: async (repos) => [...repos] });
    render(<RegenerateSummary {...p} />);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createWorker).not.toHaveBeenCalled();
    expect(fake.sent).toEqual([]);
    expect(wasTried("m1")).toBe(false);
    expect(screen.getByTestId("regenerate-summary").textContent).toContain("Generate summary");
  });

  it("does nothing without WebGPU, for someone who can't save it, with a summary already, or without auto", async () => {
    for (const over of [{ webgpu: () => false }, { canSave: false }, { summary: "Written by hand." }, { auto: false }]) {
      const { fake, createWorker, props: p } = props(over);
      const view = render(<RegenerateSummary {...p} />);
      await settle();
      expect(createWorker).not.toHaveBeenCalled();
      expect(fake.sent).toEqual([]);
      view.unmount();
    }
  });

  it("keeps a summary someone wrote while it was writing", async () => {
    const { fake, props: p } = props({ createWorker: notesWorker(answer, 60) });
    const view = render(<RegenerateSummary {...p} />);
    await screen.findByTestId("regenerate-summary-running");
    view.rerender(<RegenerateSummary {...p} summary="Mine." />);
    await new Promise((r) => setTimeout(r, 120));
    expect(fake.sent).toEqual([]);
    expect(screen.queryByTestId("regenerate-summary-running")).toBeNull();
  });

  it.skipIf(!CLOUD_AI_READY)("leaves Cloud AI's choice to Cloud AI: nothing runs on this laptop", async () => {
    setAnalyzeWith("cloud", "summary");
    const { fake, createWorker, props: p } = props();
    render(<RegenerateSummary {...p} />);
    await settle();
    expect(createWorker).not.toHaveBeenCalled();
    expect(fake.sent).toEqual([]);
  });
});
