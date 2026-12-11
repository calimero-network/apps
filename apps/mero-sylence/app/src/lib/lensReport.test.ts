import { describe, expect, it } from "vitest";
import type { Brief, FolderMeeting, Report, Review } from "../generated/client";
import { meeting } from "../test/workspace";
import { lensHtml, lensMarkdown, printHtml, summarizeLens, type LensExport } from "./lensReport";

const brief: Brief = { role: "Backend engineer", needs: "", lookFor: "", questions: [], criteria: [{ name: "Systems", weight: 3 }, { name: "Communication", weight: 1 }] };

const item = (id: string, title: string): FolderMeeting => ({
  meeting: meeting({ id, title }),
  addedBy: "bob",
  addedAt: "1",
  candidate: "",
  interviewers: [],
  rolesBy: "",
  rolesAt: "0",
});

const review = (meetingId: string, name: string, overall: number, over: Partial<Review> = {}): Review => ({
  meetingId,
  key: "k",
  candidate: name,
  name,
  model: "z-ai/glm-5.3-flash",
  overall,
  attitude: { score: 70, note: "Tone: calm." },
  knowledge: overall,
  answers: [],
  criteria: [],
  risk: "",
  summary: "",
  updatedBy: "bob",
  updatedAt: "1",
  ...over,
});

const items = [item("aa11", "Call with Eve"), item("bb22", "Call with Sam")];
const eve = review("aa11", "Eve", 88, {
  summary: "Strong on consensus.",
  criteria: [{ name: "Systems", score: 100, note: "Raft, quorums." }],
  answers: [{ question: "Leader election", score: 100, note: "Correct", confidence: 100, quotes: [{ seq: 1, startMs: 65_000, text: "Raft with <randomized> timeouts" }] }],
});
const sam = review("bb22", "Sam | Jr", 40, { risk: "Shallow on scale" });
const report: Report = { key: "r", model: "m", order: ["aa11", "bb22"], best: "aa11", reason: "Deepest answers.", risks: [{ meetingId: "aa11", text: "Little on operations" }], updatedBy: "bob", updatedAt: "1765450000000" };

const share = (r: Report | null = report): LensExport => ({ collection: "Backend, Q1", brief, summary: summarizeLens(items, [sam, eve], r), comparedAt: r?.updatedAt ?? "", locale: "en-GB" });

describe("the review as Markdown", () => {
  it("leads with the best fit, then the ranking, then each call with its evidence", () => {
    const md = lensMarkdown(share());
    expect(md.startsWith("# Backend, Q1: interview review\n")).toBe(true);
    expect(md).toContain("## Best fit: Eve (88/100)");
    expect(md).toContain("Deepest answers.");
    expect(md).toContain("| # | Candidate | Overall | Attitude | Knowledge | Systems | Communication |");
    expect(md).toContain("| 1 | Eve | 88 | 70 | 88 | 100 | — |");
    // A pipe in a name does not break the table.
    expect(md).toContain("| 2 | Sam \\| Jr | 40 | 70 | 40 | — | — |");
    expect(md).toContain("**Main risk:** Little on operations");
    expect(md).toContain("**Main risk:** Shallow on scale");
    expect(md).toContain('  > "Raft with <randomized> timeouts" (1:05)');
    expect(md.indexOf("## Eve")).toBeLessThan(md.indexOf("## Sam | Jr"));
  });

  it("falls back to the scores' order and a plain reason before any comparison", () => {
    const md = lensMarkdown(share(null));
    expect(md).toContain("## Best fit: Eve (88/100)");
    expect(md).toContain("highest overall score");
    expect(md).not.toContain("Compared");
  });
});

describe("the review as a printable page", () => {
  it("escapes what people wrote and holds the same rows", () => {
    const html = lensHtml(share());
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<title>Backend, Q1: interview review</title>");
    expect(html).toContain("“Raft with &lt;randomized&gt; timeouts”");
    expect(html).not.toContain("<randomized>");
    expect(html.match(/<tr><td>/g)).toHaveLength(2);
  });

  it("prints from a hidden frame holding the page", () => {
    const frame = printHtml("<!doctype html><p>hi</p>");
    expect(frame.isConnected).toBe(true);
    expect(frame.srcdoc).toContain("<p>hi</p>");
    expect(frame.getAttribute("aria-hidden")).toBe("true");
    frame.remove();
  });
});
