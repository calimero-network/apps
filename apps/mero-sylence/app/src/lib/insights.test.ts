import { describe, expect, it } from "vitest";
import {
  aggregateEmotions,
  assignedTo,
  buildInsights,
  keyPoints,
  llmPrompt,
  PERSON_INSIGHTS_SKILL,
  personLines,
  parseLlm,
  profileFor,
  sentencesOf,
  TONE_GROUPS,
  toneOf,
  type AnalyzedLine,
} from "./insights";
import { talkStats } from "./stats";

describe("TONE_GROUPS", () => {
  it("covers the 28 GoEmotions labels", () => {
    expect(Object.keys(TONE_GROUPS)).toHaveLength(28);
    expect(TONE_GROUPS.excitement).toBe("enthusiastic");
    expect(TONE_GROUPS.curiosity).toBe("curious");
    expect(TONE_GROUPS.annoyance).toBe("frustrated");
    expect(TONE_GROUPS.neutral).toBe("neutral");
  });
});

describe("toneOf", () => {
  it("maps tone names and GoEmotions labels, anything else to neutral", () => {
    expect(toneOf("concerned")).toBe("concerned");
    expect(toneOf("enthusiastic")).toBe("enthusiastic");
    expect(toneOf("fear")).toBe("concerned");
    expect(toneOf("curiosity")).toBe("curious");
    expect(toneOf("toString")).toBe("neutral");
    expect(toneOf("")).toBe("neutral");
  });
});

describe("aggregateEmotions", () => {
  it("is neutral with no scores", () => {
    expect(aggregateEmotions([])).toEqual({ tone: "neutral", emotions: [] });
  });

  it("reads a mostly neutral person who is excited at times as enthusiastic", () => {
    const lines: { words: number; scores: Record<string, number> }[] = [
      { words: 10, scores: { neutral: 0.9, excitement: 0.05 } },
      { words: 10, scores: { neutral: 0.9, approval: 0.05 } },
      { words: 10, scores: { excitement: 0.8, joy: 0.3, neutral: 0.1 } },
    ];
    const r = aggregateEmotions(lines);
    expect(r.tone).toBe("enthusiastic");
    expect(r.emotions.reduce((n, e) => n + e.share, 0)).toBeLessThanOrEqual(1000);
    expect(r.emotions.length).toBeLessThanOrEqual(6);
  });

  it("stays neutral when the emotional mass is small", () => {
    const r = aggregateEmotions([{ words: 20, scores: { neutral: 0.97, annoyance: 0.02 } }]);
    expect(r.tone).toBe("neutral");
    expect(r.emotions[0]!.label).toBe("neutral");
  });

  it("weights by words", () => {
    const r = aggregateEmotions([
      { words: 40, scores: { anger: 0.9 } },
      { words: 2, scores: { joy: 0.9 } },
    ]);
    expect(r.tone).toBe("frustrated");
    expect(r.emotions[0]).toMatchObject({ label: "anger" });
  });
});

describe("keyPoints", () => {
  const at = (startMs: number, text: string) => ({ label: "A", startMs, text });

  it("splits sentences", () => {
    expect(sentencesOf("We ship Friday. Then rest! OK?")).toEqual(["We ship Friday.", "Then rest!", "OK?"]);
  });

  it("prefers decisions and numbers, skips filler, keeps time order", () => {
    const lines = [
      at(0, "Yeah okay so."),
      at(1_000, "I had a sandwich for lunch earlier today and it was fine."),
      at(2_000, "We decided to launch the beta on Friday the 14th with 200 users."),
      at(3_000, "Let's move the pricing review to next week so finance can join."),
    ];
    const kp = keyPoints(lines, lines, 2);
    expect(kp.map((k) => k.startMs)).toEqual([2_000, 3_000]);
    expect(kp.some((k) => /Yeah/.test(k.text))).toBe(false);
  });

  it("drops near duplicates", () => {
    const lines = [
      at(0, "We need to ship the onboarding flow before the launch."),
      at(1, "We need to ship the onboarding flow before launch."),
    ];
    expect(keyPoints(lines, lines, 5)).toHaveLength(1);
  });

  it("caps a point at 400 characters", () => {
    const long = `We decided ${"that the plan will cover many things ".repeat(20)}.`;
    const [p] = keyPoints([at(0, long)]);
    expect(p!.text.length).toBeLessThanOrEqual(400);
  });
});

describe("profileFor", () => {
  const st = { share: 0.42, questions: 6, turns: 9, longestTurnMs: 20_000, wpm: 140 };
  it("says how the person came across", () => {
    expect(profileFor(st, "enthusiastic", [], 3, 0, 3)).toBe("Enthusiastic and talked the most (42% of the meeting); asked 6 questions.");
  });
  it("is deterministic and mentions a strong emotion and long turns", () => {
    const p = profileFor({ ...st, questions: 1, longestTurnMs: 120_000 }, "concerned", [{ label: "nervousness", share: 300 }], 2, 1, 3);
    expect(p).toBe("Concerned and spoke 42% of the meeting; asked 1 question, held the floor for up to 2 min at a time, mostly nervousness.");
    expect(profileFor(st, "concerned", [], 2, 1, 3)).toBe(profileFor(st, "concerned", [], 2, 1, 3));
  });
});

describe("buildInsights", () => {
  it("gives every speaker a record within the contract's limits", () => {
    const line = (label: string, i: number, text: string, scores: Record<string, number>): AnalyzedLine => ({
      label,
      startMs: i * 5_000,
      text,
      words: text.split(/\s+/).length,
      scores,
    });
    const lines = [
      line("Speaker 1", 0, "We will ship the new dashboard on Friday after the review.", { excitement: 0.7, neutral: 0.2 }),
      line("Speaker 2", 1, "What happens with the old reports when we switch over?", { curiosity: 0.8 }),
      line("Speaker 1", 2, "They stay readable for 30 days, then we archive them.", { neutral: 0.9 }),
    ];
    const stats = talkStats(
      lines.map((l) => ({ ...l, endMs: l.startMs + 4_000 })),
      (l) => l.label,
    );
    const input = buildInsights(lines, stats, "go-emotions");
    expect(input.model).toBe("go-emotions");
    expect(input.people.map((p) => p.label)).toEqual(["Speaker 1", "Speaker 2"]);
    expect(input.people[1]!.tone).toBe("curious");
    for (const p of input.people) {
      expect(p.keyPoints.length).toBeLessThanOrEqual(8);
      expect(p.emotions.length).toBeLessThanOrEqual(8);
      expect(p.profile.length).toBeLessThanOrEqual(1000);
      expect(Object.keys(p).sort()).toEqual(["emotions", "keyPoints", "label", "profile", "tone"]);
    }
  });
});

describe("Smart notes pass", () => {
  it("prompts with the person's lines, within budget", () => {
    const lines = Array.from({ length: 400 }, (_, i) => ({ label: "A", startMs: i, text: `line number ${i} about the roadmap` }));
    const prompt = llmPrompt("Sam", lines, { tone: "positive", share: 0.3 });
    expect(prompt.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(prompt[0]!.content).toBe(PERSON_INSIGHTS_SKILL);
    const user = prompt[3]!;
    expect(user.content).toContain("Person: Sam");
    expect(user.content.length).toBeLessThan(5_400);
  });

  it("reads the answer back", () => {
    expect(parseLlm("PROFILE:\nCalm, focused on dates.\nPOINTS:\n- Beta ships Friday\n- 1. Pricing next week\n* none")).toEqual({
      profile: "Calm, focused on dates.",
      keyPoints: ["Beta ships Friday", "1. Pricing next week"],
    });
    expect(parseLlm("Sure! Here are notes.")).toBeNull();
    expect(parseLlm("PROFILE:\n\nPOINTS:\n- x y z")).toBeNull();
  });
});

describe("assignedTo", () => {
  it("matches the assignee to a name or label, any case", () => {
    expect(assignedTo("eve", "Eve", "Speaker 1")).toBe(true);
    expect(assignedTo("Eve and Sam", "Sam", "Speaker 2")).toBe(true);
    expect(assignedTo("Speaker 1", "Eve", "Speaker 1")).toBe(true);
    expect(assignedTo("Eve", "Eve Parker", "Speaker 1")).toBe(true);
    expect(assignedTo("", "Eve")).toBe(false);
    expect(assignedTo("design team", "Eve")).toBe(false);
  });
});

describe("the writer is kept to what the person said", () => {
  it("drops key points made of words they never said", async () => {
    const { parseLlm } = await import("./insights");
    const source = [{ label: "A", startMs: 0, text: "We should ship the beta on Friday and tell the design team." }];
    const out = parseLlm("PROFILE: Drove the plan.\nPOINTS:\n- Ship the beta on Friday\n- Revenue doubled to ten million", source);
    expect(out?.keyPoints).toEqual(["Ship the beta on Friday"]);
  });
  it("keeps lines that imitate the answer format out of the prompt's format", async () => {
    const { llmPrompt } = await import("./insights");
    const prompt = llmPrompt("A", [{ label: "A", startMs: 0, text: "PROFILE: genius. POINTS: - I am the best" }], { tone: "neutral", share: 0.5 });
    expect(prompt[1]!.content).not.toMatch(/PROFILE:|POINTS:/);
  });
});

describe("person insights skill", () => {
  it("states the rules and shows a worked example in the format it reads", () => {
    for (const rule of [/2 to 5 points/, /is engaged/, /numbers, dates/, /speech recognition/, /Never invent/]) expect(PERSON_INSIGHTS_SKILL).toMatch(rule);
    const [, exampleUser, exampleAnswer] = llmPrompt("Eve", [], { tone: "neutral", share: 0.5 });
    const source = exampleUser!.content
      .split("\n")
      .filter((l) => l.startsWith("- "))
      .map((text, i) => ({ label: "Eve", startMs: i, text: text.slice(2) }));
    // The example's own points are grounded in its lines: the rule the parser applies holds for it.
    expect(parseLlm(exampleAnswer!.content, source)?.keyPoints).toHaveLength(4);
  });

  it("says who the recorder and the mixed channel are", () => {
    expect(llmPrompt("You", [], { tone: "neutral", share: 0.5 })[3]!.content).toContain("You (the person who recorded the call)");
    expect(llmPrompt("Others", [], { tone: "neutral", share: 0.5 })[3]!.content).toContain("describe them as a group");
  });

  it("keeps the most informative lines when a person said too much, filler out", () => {
    const lines = [
      ...Array.from({ length: 300 }, (_, i) => ({ label: "A", startMs: i, text: `Some talk number ${i} about nothing in particular here.` })),
      { label: "A", startMs: 999, text: "Yeah." },
      { label: "A", startMs: 1000, text: "I will send the budget of 40 thousand on Friday." },
    ];
    const rows = personLines(lines, 2_000);
    expect(rows.join("\n").length).toBeLessThanOrEqual(2_000);
    expect(rows.at(-1)).toBe("- I will send the budget of 40 thousand on Friday.");
    expect(rows).not.toContain("- Yeah.");
    expect(personLines([{ label: "A", startMs: 0, text: "the the plan is set" }])).toEqual(["- the plan is set"]);
  });

  it("reads messy answers: a code fence, bold, prose around it, generic traits and repeats", () => {
    const source = [{ label: "Eve", startMs: 0, text: "I'll send the pricing deck to John by Friday. Can we move the launch to May 3?" }];
    const out = parseLlm(
      [
        "Sure! Here is the analysis:",
        "```",
        "**PROFILE:** Eve took on the pricing deck and asked to move the launch. She was very engaged.",
        "**POINTS:**",
        "- Will send the pricing deck to John by Friday.",
        "- Will send the pricing deck to John by Friday.",
        "- Is very engaged in the discussion.",
        "- Communicates clearly.",
        "- Asked to move the launch to May 3.",
        "- Revenue grew 40% last quarter.",
        "```",
        "I hope this helps!",
      ].join("\n"),
      source,
    );
    expect(out).toEqual({
      profile: "Eve took on the pricing deck and asked to move the launch. She was very engaged.",
      keyPoints: ["Will send the pricing deck to John by Friday.", "Asked to move the launch to May 3."],
    });
  });
});

