import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DemoBackend } from "./demo";
import { Choices, Resolver } from "./feed/Resolver";
import { sentenceOf } from "./people";
import type { Feed } from "./useFeed";
import type { ActionInput, FeedItem } from "./hyperfeedTypes";

const feed = { busy: false } as unknown as Feed;
const appName = (key: string) => (key === "chat" ? "Chat" : key);

const draft = (call: object): ActionInput => ({
  app: "chat",
  source_context: "ctx-1",
  source_label: "#launch",
  method: "send_message",
  category: "",
  writes: true,
  undoable: false,
  title: "Reply to Maya",
  body: "",
  why: "",
  outcome: "proposed",
  intent_hash: "",
  executor: "",
  note: "",
  chain: "",
  ask: { kind: "reply", prompt: "Reply to Maya", options: [], draft: "On it" },
  grant: "",
  subject: "",
  send_call: JSON.stringify(call),
});

describe("what an agent wrote for you", () => {
  it("shows the exact call before you approve it, with your words in it", async () => {
    const b = new DemoBackend(false, 0);
    const item = await b.recordAction(draft({ method: "send_message", args: { message: "=answer", parent_message: "m-7" } }));
    const { container } = render(<Resolver item={item} feed={feed} />);
    const call = () => container.querySelector(".sends-call")!;
    expect(call()).toHaveTextContent("Sends as you in Chat #launch: send_message");
    expect(call()).toHaveTextContent('"parent_message": "m-7"');
    fireEvent.change(screen.getByLabelText("Reply to Maya"), { target: { value: "Tomorrow" } });
    expect(call()).toHaveTextContent('"message": "Tomorrow"');
  });

  it("shows a draft with nothing to edit in full, beside its Approve", async () => {
    const b = new DemoBackend(false, 0);
    const send = draft({ method: "send_message", args: { message: "We launch Thursday" } });
    const item = await b.recordAction({ ...send, ask: { kind: "", prompt: "", options: [], draft: "" } });
    const { container } = render(<Choices item={item} busy={false} onDecide={() => {}} />);
    expect(container.querySelector(".sends-call")).toHaveAttribute("open");
    expect(container.querySelector(".sends-call")).toHaveTextContent("We launch Thursday");
  });

  it("refuses a draft that sends another call, or not your words", async () => {
    const b = new DemoBackend(false, 0);
    await expect(b.recordAction(draft({ method: "close_issue", args: { why: "=answer" } }))).rejects.toThrow("close_issue");
    await expect(b.recordAction(draft({ method: "send_message", args: { message: "I quit" } }))).rejects.toThrow("=answer");
  });

  it("puts an app's words above a button that says what it does", () => {
    const item = { id: "n1", ask: { kind: "confirm", prompt: "Just mark as read", options: [], draft: "" }, reply_call: "" } as unknown as FeedItem;
    render(<Resolver item={item} feed={feed} />);
    expect(screen.getByRole("button")).toHaveTextContent(/^Confirm$/);
    expect(screen.getByText("Just mark as read").tagName).toBe("P");
  });

  it("never reads as you, or as the app alone", async () => {
    const b = new DemoBackend(false, 0);
    const chat = await b.say("", "Plan");
    expect(sentenceOf(b.startTask(chat.chain, "Build it"), appName).who).toBe("You");
    expect(sentenceOf(b.startTask(chat.chain, "Build it", "", "cloud"), appName)).toMatchObject({ actor: "agent", who: "Cloud" });

    const said = await b.recordNotification({
      key: "n1", app: "chat", source_context: "ctx-1", source_label: "#launch", from: "Maya", title: "Mentioned you", body: "",
      event: "", needs_you: true, chain: "", ask: { kind: "", prompt: "", options: [], draft: "" }, item_type: "", fields: "", reply_call: "",
    });
    expect(sentenceOf(said, appName)).toMatchObject({ actor: "person", who: "Maya" });
    const reported: FeedItem = { ...said, by: "cloud" };
    expect(sentenceOf(reported, appName)).toMatchObject({ actor: "app", who: "Maya (reported by cloud)" });
  });
});
