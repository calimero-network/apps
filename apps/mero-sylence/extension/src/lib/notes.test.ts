import { describe, expect, it } from "vitest";
import {
  CHUNK_CHARS,
  MAX_PARTS,
  MEETING_NOTES_SKILL,
  combinePrompt,
  condense,
  evidenceOf,
  groundActions,
  groundedOwner,
  readSummary,
  actionsToAdd,
  chunkTranscript,
  dueWords,
  modelLoadError,
  notesModelFor,
  notesPrompt,
  parseNotes,
  writeNotes,
  type ChatMessage,
} from "./notes";

const line = (seq: number, speaker: string, text: string) => ({ seq, speaker, text });

describe("notes", () => {
  it("reads the model's answer, even with bold, numbering and empty fields", () => {
    const notes = parseNotes(
      [
        "**SUMMARY:**",
        "The team reviewed the launch.",
        "Brave still needs testing.",
        "",
        "**ACTION ITEMS:**",
        "1. Write release notes for the store listing | Eve | Thursday",
        "- **Test Brave shields** | John | Today",
        "* Record the demo video | - | -",
        "- Celebrate | Others | not specified",
        "- Book the venue | Me | Before launch",
        "- Record the demo video for the page | You (I) | Friday",
        "- Merge the release branch | Eve (Guest) | -",
      ].join("\n"),
    );
    expect(notes.summary).toBe("The team reviewed the launch. Brave still needs testing.");
    expect(notes.actions).toEqual([
      { text: "Write release notes for the store listing", assignee: "Eve", due: "Thursday" },
      { text: "Test Brave shields", assignee: "John", due: "Today" },
      { text: "Record the demo video", assignee: "", due: "" },
      { text: "Celebrate", assignee: "", due: "" },
      { text: "Book the venue", assignee: "", due: "Before launch" },
      { text: "Record the demo video for the page", assignee: "", due: "Friday" },
      { text: "Merge the release branch", assignee: "Eve", due: "" },
    ]);
  });

  it("reads an answer with no tasks, or no format at all", () => {
    expect(parseNotes("SUMMARY:\nA short catch-up.\nACTION ITEMS:\n- none").actions).toEqual([]);
    expect(parseNotes("I could not find anything.")).toEqual({ summary: "", actions: [] });
  });

  it("puts the due date in the task's words, once, and drops repeats and fragments", () => {
    const add = actionsToAdd(
      [
        { text: "write the release notes", assignee: "Eve", due: "Thursday" },
        { text: "Write the release notes", assignee: "Eve", due: "Thursday" },
        { text: "Send the deck by Friday", assignee: "", due: "Friday" },
        { text: "Ship", assignee: "", due: "" },
        { text: "Book the venue", assignee: "", due: "Before launch" },
      ],
      ["Book the venue (before launch)"],
    );
    expect(add).toEqual([
      { text: "Write the release notes (by Thursday)", assignee: "Eve" },
      { text: "Send the deck by Friday", assignee: "" },
    ]);
    expect(dueWords("Today")).toBe("by today");
    expect(dueWords("by Friday")).toBe("by Friday");
    expect(dueWords("Before Launch")).toBe("before launch");
    expect(dueWords("")).toBe("");
  });

  it("cuts a long transcript into parts without splitting a line", () => {
    const lines = Array.from({ length: 300 }, (_, i) => line(i, i % 2 ? "others" : "you", `This is sentence number ${i} of the call.`));
    const chunks = chunkTranscript(lines);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(CHUNK_CHARS);
    expect(chunks.join("\n").split("\n")).toHaveLength(300);
    expect(chunks[0]!.startsWith("Me: This is sentence number 0")).toBe(true);
    expect(chunkTranscript([line(0, "you", "   ")])).toEqual([]);
  });

  it("asks with a worked example before the transcript", () => {
    const p = notesPrompt("Me: hi", { index: 1, of: 3 });
    expect(p.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(p[2]!.content).toMatch(/^SUMMARY:/);
    expect(p[3]!.content).toBe("Transcript (part 2 of 3; write notes for this part only):\nMe: hi");
  });

  it("writes notes part by part and combines the summaries", async () => {
    const asked: ChatMessage[][] = [];
    const lines = Array.from({ length: 300 }, (_, i) => line(i, "others", `Long line ${i} about the roadmap and the launch.`));
    const parts: number[] = [];
    const notes = await writeNotes(
      lines,
      {
        generate: async (messages) => {
          asked.push(messages);
          if (messages[0]!.content.startsWith("You combine")) return "Summary: The whole meeting, combined.";
          return `SUMMARY:\nPart ${asked.length}.\nACTION ITEMS:\n- Review the roadmap for launch ${asked.length} | Eve | -`;
        },
      },
      (done, of) => parts.push(done / of),
    );
    const n = chunkTranscript(lines).length;
    expect(asked).toHaveLength(n + 1);
    expect(notes.summary).toBe("The whole meeting, combined.");
    expect(notes.actions).toHaveLength(n);
    // Nobody called Eve is in this call: the owner is the model's guess, so it goes.
    expect(notes.actions.every((a) => a.assignee === "")).toBe(true);
    expect(parts.at(-1)).toBe(1);
  });

  it("says a model that ran out of memory loading in words, and leaves other errors as they are", () => {
    const words = "This laptop ran out of memory loading the notes model. Close other tabs and try again, or use Cloud AI.";
    expect(modelLoadError(new Error("Can't create a session. ERROR_CODE: 6, ERROR_MESSAGE: std::bad_alloc"))).toBe(words);
    expect(modelLoadError("std::bad_alloc")).toBe(words);
    expect(modelLoadError(new Error("WebGPU device lost"))).toBe("WebGPU device lost");
  });

  it("picks the 0.5B on every laptop with WebGPU (the 1.5B can't load in a browser), or none without WebGPU", () => {
    expect(notesModelFor("auto", { webgpu: true, deviceMemoryGb: 8 })).toBe("small");
    expect(notesModelFor("auto", { webgpu: true, deviceMemoryGb: 4 })).toBe("small");
    expect(notesModelFor("better", { webgpu: true, deviceMemoryGb: 16 })).toBe("small");
    expect(notesModelFor("better", { webgpu: true, deviceMemoryGb: 2 })).toBe("small");
    expect(notesModelFor("small", { webgpu: true, deviceMemoryGb: 16 })).toBe("small");
    expect(notesModelFor("auto", { webgpu: false, deviceMemoryGb: 16 })).toBeNull();
    expect(notesModelFor("off", { webgpu: true, deviceMemoryGb: 16 })).toBeNull();
  });

  it("gives the model its writing rules and a worked example that follows them", () => {
    const [system, , example] = notesPrompt("Eve: hi");
    expect(system!.content).toBe(MEETING_NOTES_SKILL);
    for (const rule of [/starts with a verb/, /Never guess a name/, /The meeting discussed/, /small talk/, /language of the transcript/, /- none/]) {
      expect(MEETING_NOTES_SKILL).toMatch(rule);
    }
    // The example reads back in the format; its summary is dropped as a copy of the example.
    const notes = parseNotes(example!.content);
    expect(notes.summary).toBe("");
    expect(notes.actions.map((a) => a.text)).toEqual(["Write the pricing page copy", "Book the photographer"]);
    expect(combinePrompt(["a", "b"])[1]!.content).toBe("Part 1:\na\n\nPart 2:\nb");
  });

  it("reads a summary as a lead sentence and bullets, without the filler opening", () => {
    const notes = parseNotes(
      [
        "Sure! Here are the notes.",
        "```",
        "SUMMARY:",
        "In this meeting, the team agreed to launch on May 3.",
        "- Pricing stays at $12.",
        "- * Pricing stays at $12.",
        "  The yearly plan is still open.",
        "ACTION ITEMS:",
        "- Send the pricing deck to Eve | John | Friday",
        "- Think about a yearly plan | - | -",
        "```",
        "Let me know if you need anything else!",
        "- Celebrate the launch together | - | -",
      ].join("\n"),
    );
    expect(notes.summary).toBe("The team agreed to launch on May 3.\n- Pricing stays at $12.\n- * Pricing stays at $12. The yearly plan is still open.");
    expect(notes.actions).toEqual([{ text: "Send the pricing deck to Eve", assignee: "John", due: "Friday" }]);
    expect(readSummary("Summary: Short catch-up, no decisions.")).toBe("Short catch-up, no decisions.");
    expect(readSummary("- a\n- a\n- b\n- c\n- d\n- e\n- f")).toBe("- A\n- B\n- C\n- D\n- E");
  });

  it("drops what the model copied from the worked example", () => {
    const copied = "SUMMARY:\nThe pricing page design is finished and the launch stays on the 14th; only the copy and the photos are missing.\n- The price stays at 12 dollars a month.\n- John owns the budget.";
    expect(parseNotes(copied).summary).toBe("- John owns the budget.");
    const evidence = evidenceOf([line(0, "you", "John, please send the budget sheet before Monday."), { seq: 1, speaker: "others", name: "Alex Kim", text: "Sure." }]);
    const kept = groundActions(
      [
        { text: "Write the pricing page copy", assignee: "Eve", due: "Wednesday" },
        { text: "Send the budget sheet", assignee: "John", due: "Monday" },
        { text: "Sending budget sheets", assignee: "Sara", due: "" },
        { text: "Review the budget sheet", assignee: "Alex", due: "" },
      ],
      evidence,
    );
    expect(kept).toEqual([
      { text: "Send the budget sheet", assignee: "John", due: "Monday" },
      { text: "Sending budget sheets", assignee: "", due: "" },
      { text: "Review the budget sheet", assignee: "Alex", due: "" },
    ]);
    expect(groundedOwner("alex kim", evidence)).toBe("alex kim");
    expect(groundedOwner("Bob", evidence)).toBe("");
  });

  it("condenses the transcript: filler and stutter out, a speaker's lines joined", () => {
    const rows = condense([
      line(0, "you", "Um, so, the the plan is ready."),
      line(1, "you", "Yeah."),
      line(2, "you", "We ship Friday."),
      { seq: 3, speaker: "others", name: "Eve", text: "okay okay" },
      { seq: 4, speaker: "others", name: "Eve", text: "Can you send the link?" },
    ]);
    expect(rows).toEqual(["Me: The plan is ready. We ship Friday.", "Eve: Can you send the link?"]);
  });

  it("keeps the most informative lines of a meeting too long for its parts, from start to end", () => {
    const lines = Array.from({ length: 3000 }, (_, i) =>
      i % 50 === 7 ? line(i, i % 2 ? "others" : "you", `Decision ${i}: we will ship the beta on Friday and Eve will send the budget.`) : line(i, i % 2 ? "others" : "you", `Some talk number ${i} about nothing much in particular here.`),
    );
    const chunks = chunkTranscript(lines);
    expect(chunks.length).toBeLessThanOrEqual(MAX_PARTS);
    const text = chunks.join("\n");
    for (let i = 7; i < 3000; i += 50) expect(text).toContain(`Decision ${i}:`);
  });
});

