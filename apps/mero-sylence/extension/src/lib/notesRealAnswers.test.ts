import { describe, expect, it } from "vitest";
import { NOTES_MODELS, chunkTranscript, parseNotes, writeNotes, type ChatMessage } from "./notes";
import type { TranscriptLine } from "./actionItems";

/**
 * What Qwen2.5 Instruct really answered to the notes prompt (transformers.js
 * 4.3.2, greedy, repetition penalty 1.12, sales and support scenario calls;
 * names changed). Each is one `generate` answer.
 */
const REAL = {
  /** 1.5B at q4f16 on WebGPU (Apple GPU): every answer, at any prompt length. */
  q4f16WebGpu: "This!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!",
  /** 1.5B at q4 on WebGPU, a one-part call. */
  better: "SUMMARY:\nJohn wants a centralized platform for summarizing Zoom calls and logging action items in Jira, while Alex suggests a tool priced at $12 per seat for 200 seats ($28,800 annually). They agree to pilot the solution with sales team members starting Jan 6th and complete the rollout before Q3 ends.\n\n- **Decision**: \n  - John approves the budget and signs off on the project.\n  \n- **Next Steps**:\n  - Send the SOC 2 report and pilot proposal to Alex and Eve.\n  - Schedule a security review with Eve next Tuesday at 2 PM.\n  - Forward the DPA to legal once received.\n  - Set up a reference customer in logistics/transport for the CFO's approval.\n\nACTION ITEMS:\n\n- **Write the SOC 2 report** | Alex | Today\n- **Forward the DPA** | Alex | When received\n- **Schedule Security Review** | Eve | Next Tuesday at 2 PM\n- **Set Up Reference Customer** | Alex | Logistics/Transport | Before CFO Approval",
  /** 0.5B at q4 on WebGPU, a one-part support call. */
  small: "SUMMARY:\nSam charges $588 twice on November 30th due to a bank error. Eve explains the issue, provides a refund confirmation letter, and adds a one-month credit for $49. She informs Sam she will receive the refund by December 16th.\nACTION ITEMS:\n- Send the refund confirmation letter to Sam | Eve | December 16\n- Add a one-month credit to Sam's account | Eve | December 16\n- Provide the refund confirmation letter to Sam | Eve | December 16",
  /** 1.5B at q4 on WebGPU, a two-part call: part 1, part 2, then the combine answer. */
  twoParts: ["**SUMMARY:**  \nJohn booked the call to address note-taking inefficiencies in their company's operations.\n\n- **Decision**:  \n   John will use a tool like yours to summarize calls and automate action items in Jira.\n\n- **Next Steps**:  \n   Alex will provide details on the tool and ensure it meets the criteria John outlined.\n\n**ACTION ITEMS:**  \n- Send the pricing information to Alex and Eve tomorrow.", "SUMMARY:\nDesign reviews are mostly handled via a free-tier transcription bot in Google Meet, which gets pasted into Confluence for reference. Sam suggests using Confluence's built-in features more effectively.\n\n- Sam uses the transcription bot for design reviews but needs to improve how his team references these discussions in Confluence.\n- Alex suggests sending an example decision log from a recent design review to demonstrate value.\n- Sam agrees to share such logs and schedule a discussion in early March based on Alex's suggestion.\n- There is no specific action item assigned yet since both parties agree to discuss further details in March.\nACTION ITEMS:\n- Share example decision log from a design review | Sam | early March\n- Schedule a discussion in early March | Alex | TBD", "**Main Outcome:** The meeting agreed to use a tool like yours by John to summarize calls and automate action items in Jira, ensuring it aligns with John's requirements.\n\n**Decision/Next Step:** \n- **Action Item:** Alex will provide details on the tool and confirm its integration with Jira.\n- **Follow-up Action:** Alex will send an example decision log from a recent design review to demonstrate the tool’s effectiveness.\n\n**Bullets:**\n1. John will implement a summarization tool to streamline call summaries and automation in Jira.\n2. Alex will prepare documentation on the chosen tool and ensure seamless integration.\n3. Sam will refine his approach to referencing design review discussions in Confluence.\n4. Alex will facilitate sharing examples of successful decisions logged in Confluence.\n5. Both parties agree to revisit the topic in early March to finalize the implementation plan."] as string[],
};

/** A call long enough for `parts` parts of the transcript. */
function callOf(parts: number): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  const say = "we went through the pilot plan, the budget of 30 thousand dollars, the security review next Tuesday and the Jira integration";
  for (let seq = 0; chunkTranscript(lines).length < parts; seq++) {
    lines.push({ seq, speaker: "spk", name: seq % 2 ? "John" : "Alex", text: `Point ${seq}: ${say}.` });
  }
  return lines;
}

/** A runner that answers with `answers`, in order. */
function replay(answers: readonly string[]) {
  const asked: ChatMessage[][] = [];
  let i = 0;
  return { asked, generate: async (messages: ChatMessage[]) => (asked.push(messages), answers[i++] ?? "") };
}

describe("notes from the real model's answers", () => {
  it("the q4f16 weights' answer on WebGPU holds no notes: why the models run at q4", () => {
    expect(parseNotes(REAL.q4f16WebGpu)).toEqual({ summary: "", actions: [] });
    expect(Object.values(NOTES_MODELS).map((m) => m.dtype)).toEqual(["q4", "q4"]);
  });

  it("a one-part call: the 1.5B's summary, without the labels it adds", async () => {
    const notes = await writeNotes(callOf(1), replay([REAL.better]));
    expect(notes.summary.split("\n")).toEqual([
      "John wants a centralized platform for summarizing Zoom calls and logging action items in Jira, while Alex suggests a tool priced at $12 per seat for 200 seats ($28,800 annually). They agree to pilot the solution with sales team members starting Jan 6th and complete the rollout before Q3 ends.",
      "- John approves the budget and signs off on the project.",
      "- Send the SOC 2 report and pilot proposal to Alex and Eve.",
      "- Schedule a security review with Eve next Tuesday at 2 PM.",
      "- Forward the DPA to legal once received.",
      "- Set up a reference customer in logistics/transport for the CFO's approval.",
    ]);
  });

  it("a one-part call: the 0.5B's summary and tasks", () => {
    const notes = parseNotes(REAL.small);
    expect(notes.summary).toMatch(/^Sam charges \$588 twice on November 30th/);
    expect(notes.actions[0]).toEqual({ text: "Send the refund confirmation letter to Sam", assignee: "Eve", due: "December 16" });
  });

  it("a two-part call: both parts' summaries, then the combined one without its labels", async () => {
    const runner = replay(REAL.twoParts);
    const notes = await writeNotes(callOf(2), runner);
    expect(runner.asked).toHaveLength(3);
    expect(notes.summary.split("\n")).toEqual([
      "The meeting agreed to use a tool like yours by John to summarize calls and automate action items in Jira, ensuring it aligns with John's requirements.",
      "- Alex will provide details on the tool and confirm its integration with Jira.",
      "- Alex will send an example decision log from a recent design review to demonstrate the tool’s effectiveness.",
      "- John will implement a summarization tool to streamline call summaries and automation in Jira.",
      "- Alex will prepare documentation on the chosen tool and ensure seamless integration.",
      "- Sam will refine his approach to referencing design review discussions in Confluence.",
    ]);
  });
});
