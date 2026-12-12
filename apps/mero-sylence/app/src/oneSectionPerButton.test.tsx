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
import { AI_MODEL, CLOUD_AI_READY, setAnalyzeWith } from "./lib/analyzeWith";
import { markTried } from "./lib/autoSummary";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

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

/** An ended meeting with no summary yet, opened by its recorder. */
function setup() {
  const fake = fakeWorkspace({
    getMeeting: () => meeting({ segments: lines.length }),
    listActions: () => [generated],
    transcript: () => ({ segments: lines, next: null }),
    insights: () => null,
    analyzeWithAi: () => 2,
    shareLinkStatus: () => ({ enabled: false, token: "" }),
    listShares: () => [],
  });
  render(<MeetingPage workspace={fake.workspace} meetingId="aa11" me="bob" isOwner={false} onBack={vi.fn()} />);
  const asked = () => fake.sent.filter((s) => s.method === "analyzeWithAi").map((s) => s.args);
  const summaryCard = () => screen.getByRole("heading", { name: "Summary" }).closest("section")!;
  const peopleCard = () => screen.getByRole("heading", { name: "People" }).closest("section")!;
  const actionsCard = () => screen.getByRole("heading", { name: "Action items" }).closest("section")!;
  return { ...fake, asked, summaryCard, peopleCard, actionsCard };
}

describe("a button runs only its own section", () => {
  it("is on in this build", () => {
    expect(CLOUD_AI_READY).toBe(true);
  });

  it("Analyze on Cloud AI asks for the people only, and the summary stays as it is", async () => {
    setAnalyzeWith("cloud", "analyze");
    markTried("aa11");
    const page = setup();
    await screen.findByText("Then demos");
    fireEvent.click(within(page.peopleCard()).getByRole("button", { name: /^Analyze$/ }));

    await waitFor(() => expect(page.asked()).toEqual([{ meetingId: "aa11", model: AI_MODEL, only: "people" }]));
    expect(within(page.peopleCard()).getByRole("status").textContent).toContain("Cloud AI is writing");
    // The summary card neither says it is being written nor locks its button.
    expect(within(page.summaryCard()).queryByTestId("summary-writing")).toBeNull();
    expect((within(page.summaryCard()).getByTestId("regenerate-summary") as HTMLButtonElement).disabled).toBe(false);
    expect(within(page.actionsCard()).queryByTestId("regenerate-running")).toBeNull();
  });

  it("Generate summary on Cloud AI asks for the summary only, and People stays as it is", async () => {
    setAnalyzeWith("cloud", "summary");
    markTried("aa11");
    const page = setup();
    await screen.findByText("Then demos");
    fireEvent.click(within(page.summaryCard()).getByTestId("regenerate-summary"));
    fireEvent.click(screen.getByRole("button", { name: /Write summary/ }));

    await waitFor(() => expect(page.asked()).toEqual([{ meetingId: "aa11", model: AI_MODEL, only: "summary" }]));
    expect(await within(page.summaryCard()).findByTestId("regenerate-summary-running")).toBeTruthy();
    expect(within(page.peopleCard()).queryByRole("status")).toBeNull();
    expect(within(page.peopleCard()).getByRole("button", { name: /^Analyze$/ })).toBeTruthy();
    expect(within(page.actionsCard()).queryByTestId("regenerate-running")).toBeNull();
    expect(within(page.actionsCard()).getByText("Old guess")).toBeTruthy();
  });

  it("Regenerate action items on Cloud AI asks for the action items only, and the summary and People stay as they are", async () => {
    setAnalyzeWith("cloud", "actions");
    markTried("aa11");
    const page = setup();
    await screen.findByText("Then demos");
    fireEvent.click(await screen.findByTestId("regenerate-actions"));
    const dialog = screen.getByTestId("regenerate-confirm");
    fireEvent.click(within(dialog).getByRole("radio", { name: /Cloud AI/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: /Write action items/ }));

    await waitFor(() => expect(page.asked()).toEqual([{ meetingId: "aa11", model: AI_MODEL, replace: ["gen"], only: "actions" }]));
    expect(await within(page.actionsCard()).findByTestId("regenerate-running")).toBeTruthy();
    expect(within(page.summaryCard()).queryByTestId("regenerate-summary-running")).toBeNull();
    expect(within(page.summaryCard()).queryByTestId("summary-writing")).toBeNull();
    expect((within(page.summaryCard()).getByTestId("regenerate-summary") as HTMLButtonElement).disabled).toBe(false);
    expect(within(page.peopleCard()).queryByRole("status")).toBeNull();
  });

  it("right after the call, the automatic Cloud AI run still writes every section", async () => {
    setAnalyzeWith("cloud", "summary");
    const page = setup();
    await waitFor(() => expect(page.asked()).toEqual([{ meetingId: "aa11", model: AI_MODEL }]));
    expect(await within(page.summaryCard()).findByTestId("summary-writing")).toBeTruthy();
  });

  it("Regenerate action items on Cloud AI asks for the action items only", async () => {
    setAnalyzeWith("cloud", "actions");
    const fake = fakeWorkspace({ analyzeWithAi: () => 2 });
    render(<RegenerateActions workspace={fake.workspace} meetingId="aa11" actions={[generated]} segments={lines} writers={["bob"]} model="qwen" />);
    fireEvent.click(screen.getByTestId("regenerate-actions"));
    fireEvent.click(screen.getByRole("radio", { name: /Cloud AI/ }));
    fireEvent.click(screen.getByRole("button", { name: /Write action items/ }));
    await waitFor(() =>
      expect(fake.sent.filter((s) => s.method === "analyzeWithAi").map((s) => s.args)).toEqual([
        { meetingId: "aa11", model: "qwen", replace: ["gen"], only: "actions" },
      ]),
    );
  });
});
