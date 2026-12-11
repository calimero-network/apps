import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Brief, FolderMeeting, FolderView, Report, Review } from "./generated/client";
import { FolderPage, speakerOptions } from "./FolderPage";
import type { FolderTab } from "./route";
import { lensKey } from "./lib/lens";
import { fakeWorkspace, meeting } from "./test/workspace";
import { Live } from "./test/live";
import { LensRunsProvider } from "./LensRuns";

const flags = vi.hoisted(() => ({ cloud: true }));
vi.mock("./lib/analyzeWith", async (original) => {
  const real = await original<typeof import("./lib/analyzeWith")>();
  return {
    ...real,
    get CLOUD_AI_READY() {
      return flags.cloud;
    },
  };
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  flags.cloud = true;
});

const EMPTY: Brief = { role: "", needs: "", lookFor: "", questions: [], criteria: [] };
const BRIEF: Brief = { role: "Backend engineer", needs: "Distributed systems", lookFor: "", questions: [], criteria: [{ name: "Systems", weight: 3 }] };

const folderView = (over: Partial<FolderView> = {}): FolderView => ({
  id: "f1",
  name: "Backend engineer, Q1",
  kind: "interview",
  createdBy: "bob",
  createdAt: "1",
  updatedAt: "1",
  meetings: 2,
  brief: EMPTY,
  briefBy: "",
  briefAt: "0",
  canManage: true,
  ...over,
});

const speakers = [
  { speaker: "you", name: "" },
  { speaker: "others", name: "Eve" },
  { speaker: "others", name: "Sam" },
];

const entry = (id: string, title: string, over: Partial<FolderMeeting> = {}): FolderMeeting => ({
  meeting: meeting({ id, title, speakers }),
  addedBy: "bob",
  addedAt: "1",
  candidate: "",
  interviewers: [],
  rolesBy: "",
  rolesAt: "0",
  ...over,
});

const review = (meetingId: string, over: Partial<Review> = {}): Review => ({
  meetingId,
  key: "k",
  candidate: "Eve",
  name: "Eve",
  model: "qwen2.5-1.5b + go-emotions",
  overall: 70,
  attitude: { score: 60, note: "Tone: mostly positive." },
  knowledge: 75,
  answers: [{ question: "Leader election", score: 80, note: "Correct", confidence: 100, quotes: [{ seq: 3, startMs: 65_000, text: "Raft with randomized timeouts" }] }],
  criteria: [{ name: "Systems", score: 80, note: "" }],
  risk: "Little on operations",
  summary: "Strong on fundamentals.",
  updatedBy: "bob",
  updatedAt: "1",
  ...over,
});

function setup({
  folder = folderView(),
  items = [entry("aa11", "Eve, round 1"), entry("bb22", "Sam, round 1")],
  reviews = [] as Review[],
  report = null as Report | null,
  tab = "calls" as FolderTab,
  all = [meeting({ id: "aa11", title: "Eve, round 1" }), meeting({ id: "bb22", title: "Sam, round 1" }), meeting({ id: "cc33", title: "Alex, round 1" })],
} = {}) {
  let state = { folder, items };
  const fake = fakeWorkspace({
    getFolder: () => state.folder,
    folderMeetings: () => state.items,
    lensReviews: () => reviews,
    lensReport: () => report,
    listMeetings: () => all,
    addToFolder: (args) => {
      const m = all.find((x) => x.id === args.meetingId)!;
      state = { ...state, items: [...state.items, entry(m.id, m.title)], folder: { ...state.folder, meetings: state.folder.meetings + 1 } };
      return state.folder;
    },
    removeFromFolder: (args) => {
      state = { ...state, items: state.items.filter((i) => i.meeting.id !== args.meetingId), folder: { ...state.folder, meetings: state.folder.meetings - 1 } };
      return state.folder;
    },
    setRoles: (args) => {
      state = {
        ...state,
        items: state.items.map((i) => (i.meeting.id === args.meetingId ? { ...i, candidate: args.candidate as string, interviewers: args.interviewers as string[] } : i)),
      };
      return null;
    },
    setBrief: (args) => {
      state = { ...state, folder: { ...state.folder, brief: args.brief as Brief, briefBy: "bob", briefAt: "2" } };
      return state.folder;
    },
    renameFolder: (args) => {
      state = { ...state, folder: { ...state.folder, name: args.name as string } };
      return state.folder;
    },
    setFolderKind: (args) => {
      state = { ...state, folder: { ...state.folder, kind: args.kind as string } };
      return state.folder;
    },
    deleteFolder: () => null,
  });
  const onTab = vi.fn();
  const onBack = vi.fn();
  const onOpenMeeting = vi.fn();
  render(
    <Live workspace={fake.workspace}>
      {(ws) => (
        <LensRunsProvider workspace={ws} billing={null}>
          <FolderPage workspace={ws} folderId="f1" tab={tab} onTab={onTab} onBack={onBack} onOpenMeeting={onOpenMeeting} />
        </LensRunsProvider>
      )}
    </Live>,
  );
  return { fake, onTab, onBack, onOpenMeeting };
}

describe("a plain collection", () => {
  it("lists its calls with no tabs; calls are added, opened and taken out (the call stays)", async () => {
    const { fake, onOpenMeeting } = setup({ folder: folderView({ kind: "plain", name: "Customer calls" }) });
    expect(await screen.findByRole("heading", { name: /Customer calls/ })).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByTestId("roles-button")).toBeNull();
    const rows = await screen.findAllByTestId("folder-call");
    expect(rows).toHaveLength(2);
    fireEvent.click(rows[0]!);
    expect(onOpenMeeting).toHaveBeenCalledWith("aa11");

    fireEvent.click(screen.getByTestId("add-calls"));
    const add = await screen.findByTestId("add-call");
    expect(add.textContent).toMatch(/Alex, round 1/);
    fireEvent.click(add);
    await waitFor(() => expect(screen.getAllByTestId("folder-call")).toHaveLength(3));
    expect(fake.sent.find((s) => s.method === "addToFolder")?.args).toEqual({ folderId: "f1", meetingId: "cc33" });

    fireEvent.click(screen.getByRole("button", { name: "Remove Eve, round 1 from this collection" }));
    await waitFor(() => expect(screen.getAllByTestId("folder-call")).toHaveLength(2));
    expect(fake.sent.some((s) => s.method === "deleteMeeting")).toBe(false);
  });

  it("is renamed, turned into an interview review, and deleted by whoever manages it", async () => {
    const { fake, onBack } = setup({ folder: folderView({ kind: "plain", name: "Calls" }) });
    fireEvent.click(await screen.findByRole("button", { name: "Rename collection" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Collection name" }), { target: { value: "Hiring" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { name: /Hiring/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Interview review" }));
    expect(await screen.findByRole("tablist", { name: "Collection" })).toBeTruthy();
    expect(fake.sent.find((s) => s.method === "setFolderKind")?.args).toEqual({ folderId: "f1", kind: "interview" });
    fireEvent.click(screen.getByTestId("delete-folder"));
    const dialog = await screen.findByTestId("delete-folder-dialog");
    expect(within(dialog).getByText(/stay where they are/)).toBeTruthy();
    fireEvent.click(within(dialog).getByTestId("confirm-delete-folder"));
    await waitFor(() => expect(onBack).toHaveBeenCalled());
  });

  it("shows its kind but no tools to someone who doesn't manage it", async () => {
    setup({ folder: folderView({ kind: "plain", canManage: false }) });
    expect(await screen.findByText("Collection", { selector: ".badge" })).toBeTruthy();
    expect(screen.queryByTestId("delete-folder")).toBeNull();
    expect(screen.queryByRole("button", { name: "Rename collection" })).toBeNull();
  });

  it("says when it was deleted", async () => {
    const fake = fakeWorkspace({
      getFolder: () => {
        throw { appCode: "NotFound", fields: { message: "no such collection" } };
      },
      folderMeetings: () => [],
    });
    const onBack = vi.fn();
    render(<FolderPage workspace={fake.workspace} folderId="f1" onTab={() => undefined} onBack={onBack} onOpenMeeting={() => undefined} />);
    expect(await screen.findByText("This collection was deleted.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /All collections/ }));
    expect(onBack).toHaveBeenCalled();
  });
});

describe("an interview review", () => {
  it("has calls, brief and results tabs, and flags a brief still to write", async () => {
    const { onTab } = setup();
    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Calls2", "Brief", "Results"]);
    expect(within(tabs[1]!).getByLabelText("to write")).toBeTruthy();
    fireEvent.click(tabs[2]!);
    expect(onTab).toHaveBeenCalledWith("results");
  });

  it("confirms who's who in a call: the candidate and the interviewers", async () => {
    const { fake } = setup();
    const [first] = await screen.findAllByTestId("roles-button");
    expect(first!.textContent).toMatch(/Auto/);
    fireEvent.click(first!);
    const picker = await screen.findByTestId("roles-picker");
    // Until a candidate is picked, there is nobody to confirm as interviewer.
    expect(within(picker).queryAllByRole("checkbox")).toHaveLength(0);
    const select = within(picker).getByTestId("candidate-select");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["Auto: who talks most", "Eve", "Sam"]);
    fireEvent.change(select, { target: { value: "Eve" } });
    expect(within(picker).getAllByRole("checkbox").map((c) => c.parentElement!.textContent)).toEqual(["Interviewer", "Sam"]);
    fireEvent.click(within(picker).getByRole("checkbox", { name: "Interviewer" }));
    fireEvent.click(within(picker).getByTestId("save-roles"));
    await waitFor(() => expect(screen.getAllByTestId("roles-button")[0]!.textContent).toMatch(/Eve/));
    expect(fake.sent.find((s) => s.method === "setRoles")?.args).toEqual({ folderId: "f1", meetingId: "aa11", candidate: "Eve", interviewers: ["you"] });
  });

  it("saves the brief, cleaned, and goes to the results", async () => {
    const { fake, onTab } = setup({ tab: "brief" });
    const editor = await screen.findByTestId("brief-editor");
    const save = within(editor).getByTestId("save-brief");
    expect(save).toHaveProperty("disabled", true);
    fireEvent.change(within(editor).getByTestId("brief-role"), { target: { value: "Backend engineer" } });
    fireEvent.click(within(editor).getByTestId("add-question"));
    fireEvent.change(within(editor).getByRole("textbox", { name: "Question 1" }), { target: { value: "  Consensus  " } });
    fireEvent.click(within(editor).getByTestId("add-question"));
    fireEvent.click(within(editor).getByTestId("add-criterion"));
    fireEvent.change(within(editor).getByRole("textbox", { name: "Criterion 1" }), { target: { value: "Systems" } });
    fireEvent.click(within(editor).getByRole("radio", { name: "Weight 5" }));
    fireEvent.click(within(editor).getByTestId("add-criterion"));
    fireEvent.change(within(editor).getByRole("textbox", { name: "Criterion 2" }), { target: { value: "systems" } });
    expect(within(editor).getByText(/is there twice/)).toBeTruthy();
    expect(save).toHaveProperty("disabled", true);
    fireEvent.click(within(editor).getByRole("button", { name: "Remove criterion 2" }));
    fireEvent.click(save);
    await waitFor(() => expect(onTab).toHaveBeenCalledWith("results"));
    expect(fake.sent.find((s) => s.method === "setBrief")?.args).toEqual({
      folderId: "f1",
      brief: { role: "Backend engineer", needs: "", lookFor: "", questions: ["Consensus"], criteria: [{ name: "Systems", weight: 5 }] },
    });
  });

  it("asks for the brief before any review", async () => {
    const { onTab } = setup({ tab: "results" });
    fireEvent.click(await screen.findByTestId("write-brief"));
    expect(onTab).toHaveBeenCalledWith("brief");
    expect(screen.queryByTestId("run-lens")).toBeNull();
  });

  it("reviews with Cloud AI, with no model to pick", async () => {
    setup({ tab: "results", folder: folderView({ brief: BRIEF }) });
    const run = await screen.findByTestId("run-lens");
    expect(run.textContent).toMatch(/Review 2 calls/);
    expect(within(screen.getByTestId("lens-runner")).queryByRole("radio")).toBeNull();
    expect(screen.getByTestId("lens-note").textContent).toMatch(/Cloud AI grades each call/);
    // Both calls wait for a review, each with its own button.
    expect(screen.getAllByTestId("review-call")).toHaveLength(2);
  });

  it("says reviews are coming soon, with nothing to start, while Cloud AI is off", async () => {
    flags.cloud = false;
    setup({ tab: "results", folder: folderView({ brief: BRIEF }) });
    const note = await screen.findByTestId("lens-note");
    expect(note.textContent).toMatch(/needs Cloud AI/);
    expect(screen.getByTestId("lens-runner").textContent).toMatch(/Coming soon/);
    expect(screen.queryByTestId("run-lens")).toBeNull();
    expect(screen.queryByTestId("review-call")).toBeNull();
  });

  it("ranks the reviewed calls, names the best fit, and opens a quote at its line", async () => {
    const items = [entry("aa11", "Eve, round 1", { candidate: "Eve" }), entry("bb22", "Sam, round 1", { candidate: "Sam" })];
    const current = (id: string, who: string, over: Partial<Review>) => review(id, { key: lensKey(BRIEF, who, items.find((i) => i.meeting.id === id)!.meeting), candidate: who, name: who, ...over });
    const reviews = [current("bb22", "Sam", { overall: 62, risk: "" }), current("aa11", "Eve", { overall: 81 })];
    const report: Report = {
      key: "r",
      model: "local",
      order: ["aa11", "bb22"],
      best: "aa11",
      reason: "Deepest answers on consensus.",
      risks: [{ meetingId: "bb22", text: "Shallow on scale" }],
      updatedBy: "bob",
      updatedAt: "1",
    };
    const { onOpenMeeting } = setup({ tab: "results", folder: folderView({ brief: BRIEF }), items, reviews, report });
    const best = await screen.findByTestId("lens-best");
    expect(best.textContent).toMatch(/Eve/);
    expect(best.textContent).toMatch(/Deepest answers on consensus\./);
    expect(best.textContent).toMatch(/81/);
    const rows = screen.getAllByTestId("lens-row");
    expect(rows.map((r) => within(r).getByRole("rowheader").querySelector(".lens-name")!.textContent)).toEqual(["Eve", "Sam"]);
    expect(within(screen.getByTestId("lens-ranking")).getByRole("columnheader", { name: "Systems" })).toBeTruthy();
    expect(screen.getByTestId("run-lens").textContent).toMatch(/Review all again/);
    const sam = screen.getByRole("region", { name: "Review of Sam" });
    expect(within(sam).getByText("Shallow on scale")).toBeTruthy();
    const eve = screen.getByRole("region", { name: "Review of Eve" });
    fireEvent.click(within(eve).getByRole("button", { name: /Raft with randomized timeouts/ }));
    expect(onOpenMeeting).toHaveBeenCalledWith("aa11", 3);
  });

  it("exports the review as text, a .md file or a PDF", async () => {
    const items = [entry("aa11", "Eve, round 1", { candidate: "Eve" })];
    setup({ tab: "results", folder: folderView({ brief: BRIEF }), items, reviews: [review("aa11", { key: lensKey(BRIEF, "Eve", items[0]!.meeting), candidate: "Eve", name: "Eve" })] });
    fireEvent.click(await screen.findByTestId("lens-export"));
    const menu = await screen.findByRole("menu", { name: "Export the review" });
    expect(within(menu).getAllByRole("menuitem").map((b) => b.textContent?.trim())).toEqual(["Copy as text", "Download .md", "Save as PDF"]);
  });

  it("marks a review out of date when the brief changed", async () => {
    setup({ tab: "results", folder: folderView({ brief: BRIEF }), items: [entry("aa11", "Eve, round 1", { candidate: "Eve" })], reviews: [review("aa11", { key: "old" })] });
    const row = await screen.findByTestId("lens-row");
    expect(row.textContent).toMatch(/Out of date/);
    expect(screen.getByTestId("run-lens").textContent).toMatch(/Review 1 call/);
  });
});

describe("speaker options", () => {
  it("lists every speaker once, the recorder first, by the name they read as", () => {
    expect(
      speakerOptions({
        speakers: [{ speaker: "others", name: "Eve" }, { speaker: "you", name: "" }, { speaker: "others", name: "Eve" }],
        speakerNames: [{ label: "you", name: "Bob" }],
      }),
    ).toEqual([
      { label: "you", name: "Bob" },
      { label: "Eve", name: "Eve" },
    ]);
  });
});
