import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionView, SegmentView } from "./sylenceApi";
import type { FromInsightsWorker, ToInsightsWorker } from "./ai/insightsProtocol";
import type { WriterWorker } from "./lib/regenerateActions";
import { fakeWorkspace } from "./test/workspace";
import { RegenerateActions } from "./RegenerateActions";
import { CLOUD_AI_READY, storedAnalyzeWith } from "./lib/analyzeWith";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const action = (over: Partial<ActionView> = {}): ActionView => ({
  id: "gen",
  meetingId: "m1",
  text: "Old guess",
  assignee: "",
  done: false,
  sourceSeq: null,
  createdBy: "bob",
  createdAt: "1",
  updatedAt: "1",
  ...over,
});

const segments: SegmentView[] = [
  { seq: 0, name: "", speaker: "you", text: "Eve, can you send the deck by Friday?", startMs: 0, endMs: 2_000, edited: false },
  { seq: 1, name: "Eve", speaker: "others", text: "Sure.", startMs: 2_100, endMs: 3_000, edited: false },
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

describe("Regenerate action items", () => {
  const actions = [action(), action({ id: "done", text: "Book the venue", done: true }), action({ id: "team", text: "Call Sam", createdBy: "cy" })];

  it("asks first, then rewrites the generated items with the local model and keeps the ones people worked on", async () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "new" });
    render(
      <RegenerateActions
        workspace={fake.workspace}
        meetingId="m1"
        actions={actions}
        segments={segments}
        writers={["bob"]}
        webgpu={() => true}
        createWorker={notesWorker("SUMMARY:\nDeck talk.\nACTION ITEMS:\n- Send the deck | Eve | Friday\n- Book the venue | - | -")}
        modelsMissing={async () => []}
      />,
    );
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    const confirm = screen.getByTestId("regenerate-confirm");
    expect(confirm.textContent).toContain("1 open item written earlier will be replaced");
    expect(confirm.textContent).toContain("2 items people ticked off, edited or added stay");
    expect(fake.sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /Write action items/ }));
    expect(await screen.findByText(/Wrote 1 with the Smart notes model/)).toBeTruthy();
    expect(fake.sent.map((s) => [s.method, s.args])).toEqual([
      ["removeAction", { actionId: "gen" }],
      ["addAction", { meetingId: "m1", text: "Send the deck (by Friday)", assignee: "Eve", sourceSeq: null }],
    ]);
  });

  it("changes nothing when the confirmation is cancelled", () => {
    const fake = fakeWorkspace({});
    render(<RegenerateActions workspace={fake.workspace} meetingId="m1" actions={actions} segments={segments} writers={["bob"]} webgpu={() => false} />);
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("regenerate-confirm")).toBeNull();
    expect(fake.sent).toEqual([]);
  });

  it("cancels on Esc, and opens on the model picked last", async () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "new" });
    render(<RegenerateActions workspace={fake.workspace} meetingId="m1" actions={actions} segments={segments} writers={["bob"]} webgpu={() => false} />);
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Write the action items again?" }), { key: "Escape" });
    expect(screen.queryByTestId("regenerate-confirm")).toBeNull();
    expect(fake.sent).toEqual([]);

    fireEvent.click(screen.getByTestId("regenerate-actions"));
    expect(screen.getByRole("radio", { name: /On this laptop/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Write action items/ }));
    expect(await screen.findByText(/with phrase matching/)).toBeTruthy();
    // Kept for the action items alone.
    expect(Object.keys(localStorage).filter((k) => k.includes("analyze-with"))).toEqual([expect.stringContaining("analyze-with:actions")]);
    expect(storedAnalyzeWith("actions")).toBe("local");
  });

  it("asks before downloading the notes model: Cancel changes nothing, Download and continue writes them", async () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "new" });
    const createWorker = vi.fn(notesWorker("SUMMARY:\nDeck talk.\nACTION ITEMS:\n- Send the deck | Eve | Friday"));
    render(
      <RegenerateActions
        workspace={fake.workspace}
        meetingId="m1"
        actions={actions}
        segments={segments}
        writers={["bob"]}
        webgpu={() => true}
        createWorker={createWorker}
        modelsMissing={async (repos) => [...repos]}
      />,
    );
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("button", { name: /Write action items/ }));
    let dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    expect(dialog.textContent).toMatch(/Profiles and notes · Qwen2\.5/);
    expect(within(dialog).getByRole("link").getAttribute("href")).toMatch(/^https:\/\/huggingface\.co\/onnx-community\/Qwen2\.5-[\d.]+B-Instruct\/tree\/[0-9a-f]{40}$/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByTestId("regenerate-confirm")).toBeNull();
    });
    expect(createWorker).not.toHaveBeenCalled();
    expect(fake.sent).toEqual([]);
    expect(screen.queryByTestId("regenerate-running")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("button", { name: /Write action items/ }));
    dialog = await screen.findByRole("dialog", { name: "Download a model to this browser?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Download and continue" }));
    expect(await screen.findByText(/Wrote 1 with the Smart notes model/)).toBeTruthy();
    expect(createWorker).toHaveBeenCalledTimes(1);
  });

  it("matches phrases where there is no WebGPU for the notes model", async () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "new" });
    render(<RegenerateActions workspace={fake.workspace} meetingId="m1" actions={actions} segments={segments} writers={["bob"]} webgpu={() => false} />);
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("button", { name: /Write action items/ }));
    expect(await screen.findByText(/with phrase matching/)).toBeTruthy();
    expect(fake.sent[0]).toEqual({ method: "removeAction", args: { actionId: "gen" } });
  });

  it.skipIf(!CLOUD_AI_READY)("shows a callout when Cloud AI isn't approved, and leaves the old items", async () => {
    const fake = fakeWorkspace({ removeAction: () => null, addAction: () => "back", analyzeWithAi: () => 2 });
    render(<RegenerateActions workspace={fake.workspace} meetingId="m1" actions={actions} segments={segments} writers={["bob"]} model="qwen" />);
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    expect(screen.getByTestId("regenerate-confirm").textContent).toContain("sent to Cloud AI");
    fireEvent.click(screen.getByRole("button", { name: /Write action items/ }));
    expect((await screen.findByTestId("regenerate-running")).textContent).toContain("Cloud AI is writing");
    await waitFor(() => expect(fake.sent.some((s) => s.method === "analyzeWithAi")).toBe(true));
    fake.emit({ kind: "ActionFailed", data: { actionId: "x", method: "aiSummary", reason: JSON.stringify({ code: "CloudAi", fields: { code: "awaiting_approval", fatal: true, message: "node words" } }) } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Use the local model for now");
    expect(alert.textContent).not.toMatch(/above/);
    expect(alert.textContent).toMatch(/click Regenerate and pick On this laptop/);
    expect(fake.sent.map((s) => s.method)).toEqual(["analyzeWithAi"]);
  });
});
