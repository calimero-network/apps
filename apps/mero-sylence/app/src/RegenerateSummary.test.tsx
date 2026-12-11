import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SegmentView } from "./sylenceApi";
import type { FromInsightsWorker, ToInsightsWorker } from "./ai/insightsProtocol";
import type { WriterWorker } from "./lib/regenerateActions";
import { fakeWorkspace, meeting } from "./test/workspace";
import { RegenerateSummary } from "./RegenerateSummary";
import { CLOUD_AI_READY, getAnalyzeWith, setAnalyzeWith } from "./lib/analyzeWith";
import { mockBilling, type BillingClient } from "./lib/billing";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const segments: SegmentView[] = [
  { seq: 0, name: "", speaker: "you", text: "Eve, can you send the pricing deck by Friday?", startMs: 0, endMs: 2_000, edited: false },
  { seq: 1, name: "Eve", speaker: "others", text: "Sure, the pricing deck goes out Friday.", startMs: 2_100, endMs: 3_000, edited: false },
  { seq: 2, name: "", speaker: "you", text: "Great, then we book the venue next week.", startMs: 3_100, endMs: 5_000, edited: false },
];

function notesWorker(answer: string): () => WriterWorker {
  return () => {
    const listeners = new Set<(e: Event) => void>();
    return {
      postMessage: (m: ToInsightsWorker) => {
        if (m.type !== "generate") return;
        setTimeout(() => listeners.forEach((fn) => fn({ data: { type: "text", id: m.id, text: answer } satisfies FromInsightsWorker } as MessageEvent)), 0);
      },
      terminate: vi.fn(),
      addEventListener: ((_: string, fn: (e: Event) => void) => listeners.add(fn)) as never,
      removeEventListener: ((_: string, fn: (e: Event) => void) => listeners.delete(fn)) as never,
    };
  };
}

/** Generate summary, then Write summary in the panel that asks which model. */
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
    expect(screen.getByRole("radio", { name: /Local model/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));
    const dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    expect(createWorker).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Download and continue" }));
    expect(await screen.findByText(/Summary written with the Smart notes model/)).toBeTruthy();
    expect(fake.sent.map((s) => [s.method, s.args])).toEqual([["setSummary", { meetingId: "m1", summary: "Pricing deck due Friday." }]]);
  });

  it("asks before replacing a summary: Cancel keeps it, Replace summary writes a new one", async () => {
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
    fireEvent.click(screen.getByRole("button", { name: /Replace summary/ }));
    expect(await screen.findByText(/Summary written with the Smart notes model/)).toBeTruthy();
    expect(fake.sent.map((s) => s.method)).toEqual(["setSummary"]);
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

  it.skipIf(!CLOUD_AI_READY)("locks Cloud AI when the workspace's calls are used up", async () => {
    setAnalyzeWith("cloud");
    const fake = fakeWorkspace({ analyzeWithAi: () => 2 });
    const billing = mockBilling(localStorage, { start: { calls: 0, trial: 0 } });
    render(<RegenerateSummary workspace={fake.workspace} meetingId="m1" summary="" segments={segments} canSave model="qwen" billing={billing} />);
    fireEvent.click(screen.getByTestId("regenerate-summary"));
    expect((await screen.findByTestId("cloud-ai-locked")).textContent).toContain("Out of Cloud AI calls");
    expect((screen.getByRole("button", { name: /Write summary/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(fake.sent).toEqual([]);
  });

  it.skipIf(!CLOUD_AI_READY)("stops at the gate when the calls ran out after the panel opened", async () => {
    setAnalyzeWith("cloud");
    const fake = fakeWorkspace({ analyzeWithAi: () => 2 });
    let credits = 1;
    const billing: BillingClient = {
      mock: true,
      api: mockBilling().api,
      balance: async () => ({ configured: true, credits, trial: 0 }),
      covers: async () => false,
      estimate: () => 1,
    };
    render(<RegenerateSummary workspace={fake.workspace} meetingId="m1" summary="" segments={segments} canSave model="qwen" billing={billing} />);
    fireEvent.click(screen.getByTestId("regenerate-summary"));
    await screen.findByTestId("cloud-ai-calls");
    credits = 0;
    fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("Out of Cloud AI calls");
    expect(screen.getByRole("link", { name: /Buy calls/ }).getAttribute("href")).toBe("#/billing");
    expect(fake.sent).toEqual([]);
  });

  it.skipIf(!CLOUD_AI_READY)("says the backend's no_credits refusal with the way to buy", async () => {
    setAnalyzeWith("cloud");
    const refusal = Object.assign(new Error("NoCredits: none left"), {
      appCode: "CloudAi",
      fields: { code: "no_credits", fatal: true, message: "NoCredits: this workspace has no Cloud AI calls left" },
    });
    const fake = fakeWorkspace({
      analyzeWithAi: () => {
        throw refusal;
      },
    });
    render(<RegenerateSummary workspace={fake.workspace} meetingId="m1" summary="" segments={segments} canSave model="qwen" billing={null} />);
    generate();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Out of Cloud AI calls");
    expect(screen.getByRole("link", { name: /Buy calls/ }).getAttribute("href")).toBe("#/billing");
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
    fireEvent.click(screen.getByRole("radio", { name: /Local model/ }));
    fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));
    expect(await screen.findByText(/Summary written with the Smart notes model/)).toBeTruthy();
    expect(fake.sent.map((s) => s.method)).toEqual(["setSummary"]);
    expect(getAnalyzeWith()).toBe("local");
  });
});
