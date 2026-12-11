import { afterEach, describe, expect, it } from "vitest";
import viewerJs from "./viewer.js?raw";
import { scriptJson } from "../exportWorkspace";

/** Draws `data` as the viewer would on a page of `kind`. */
function show(kind: "index" | "meeting", data: unknown) {
  document.body.setAttribute("data-page", kind);
  document.body.innerHTML = `<div id="app"></div><script type="application/json" id="sylence-data">${scriptJson(data)}</script>`;
  new Function(viewerJs)();
}

afterEach(() => {
  document.body.innerHTML = "";
});

const MEETING = {
  v: 1,
  workspace: "Acme",
  exportedAt: "Fri 11 Dec 2026, 10:00",
  meeting: { title: "Weekly sync", when: "Mon 23 Nov 2026, 14:05", platform: "Google Meet", duration: "12 min", summary: "Ship on Friday." },
  audio: { src: "../audio/weekly-sync.webm", mime: "audio/webm" },
  audioNote: "",
  markdown: "../transcripts/weekly-sync.md",
  collections: ["Hiring"],
  segments: [
    { startMs: 0, speaker: "John", text: "Hello all" },
    { startMs: 65_000, speaker: "Eve", text: "<b>Ship</b> it" },
  ],
  speakers: [
    { name: "John", lines: 1, talkMs: 3_000 },
    { name: "Eve", lines: 1, talkMs: 1_000 },
  ],
  actions: [{ text: "Send the notes", assignee: "Sam", done: true }],
  people: [{ name: "Eve", tone: "Warm", profile: "Asks good questions.", keyPoints: ["Wants a date"], emotions: [{ label: "calm", share: 0.6 }] }],
};

describe("offline viewer", () => {
  it("shows a meeting read-only, and a timestamp seeks the recording", () => {
    show("meeting", MEETING);
    expect(document.querySelector("h1")?.textContent).toBe("Weekly sync");
    expect(document.querySelector("audio")?.getAttribute("src")).toBe("../audio/weekly-sync.webm");
    expect(document.querySelectorAll(".line")).toHaveLength(2);
    // Text is text: markup in a line is not markup.
    expect(document.querySelector(".line:nth-child(2) .said")?.textContent).toBe("<b>Ship</b> it");
    expect(document.querySelector(".said b")).toBeNull();
    expect(document.body.textContent).toContain("Send the notes");
    expect(document.body.textContent).toContain("Asks good questions.");
    // Nothing to fill in or send.
    expect(document.querySelector("form, textarea, input:not([type=search]), [contenteditable]")).toBeNull();

    const audio = document.querySelector("audio")!;
    audio.play = () => Promise.resolve();
    const stamps = document.querySelectorAll<HTMLButtonElement>(".stamp");
    expect(stamps[1]?.textContent).toBe("1:05");
    stamps[1]!.click();
    expect(audio.currentTime).toBe(65);
  });

  it("says when a meeting has no recording", () => {
    show("meeting", { ...MEETING, audio: null, audioNote: "This meeting has no recording." });
    expect(document.querySelector("audio")).toBeNull();
    expect(document.body.textContent).toContain("This meeting has no recording.");
    expect(document.querySelector<HTMLButtonElement>(".stamp")?.disabled).toBe(true);
  });

  it("lists and searches meetings, and filters by collection", () => {
    show("index", {
      v: 1,
      workspace: "Acme",
      exportedAt: "",
      part: null,
      meetings: [
        { slug: "weekly-sync", title: "Weekly sync", when: "", startedAt: 0, duration: "12 min", platform: "Google Meet", summary: "Ship on Friday.", people: ["John", "Eve"], actions: 1, openActions: 0, hasAudio: true, collections: ["Hiring"] },
        { slug: "design-review", title: "Design review", when: "", startedAt: 0, duration: "", platform: "Zoom", summary: "", people: ["Alex"], actions: 0, openActions: 0, hasAudio: false, collections: [] },
      ],
      collections: [{ name: "Hiring", kind: "interviews", slugs: ["weekly-sync"] }],
    });
    const links = () => [...document.querySelectorAll<HTMLAnchorElement>(".row-link")].map((a) => a.getAttribute("href"));
    expect(links()).toEqual(["meetings/weekly-sync.html", "meetings/design-review.html"]);

    const search = document.querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "alex";
    search.dispatchEvent(new Event("input"));
    expect(links()).toEqual(["meetings/design-review.html"]);
    search.value = "";
    search.dispatchEvent(new Event("input"));

    const hiring = [...document.querySelectorAll<HTMLButtonElement>(".chip")].find((b) => b.textContent?.includes("Hiring"))!;
    hiring.click();
    expect(links()).toEqual(["meetings/weekly-sync.html"]);
  });
});
