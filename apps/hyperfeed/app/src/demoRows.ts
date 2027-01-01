/** The demo's blank rows and inputs, filled in by what each one says. */
import type { ActionInput, Ask, FeedItem, NotificationInput, Step } from "./hyperfeedTypes";

export const NO_ASK: Ask = { kind: "", prompt: "", options: [], draft: "" };

export function action(input: Partial<ActionInput>): ActionInput {
  return {
    app: "chat",
    source_context: `${input.app ?? "chat"}-context`,
    source_label: "",
    method: "",
    category: "",
    writes: true,
    undoable: false,
    title: "",
    body: "",
    why: "",
    outcome: "done",
    intent_hash: "",
    executor: "",
    note: "",
    chain: "",
    ask: NO_ASK,
    grant: "",
    subject: "",
    send_call: "",
    ...input,
  };
}

export function notification(input: Partial<NotificationInput> & { key: string }): NotificationInput {
  return {
    app: "chat",
    source_context: `${input.app ?? "chat"}-context`,
    source_label: "",
    from: "",
    title: "",
    body: "",
    event: "",
    needs_you: false,
    chain: "",
    ask: NO_ASK,
    item_type: "",
    fields: "",
    reply_call: "",
    ...input,
  };
}

export function fakeHash(n: number): string {
  let h = 2166136261 ^ n;
  let out = "";
  for (let i = 0; i < 16; i++) {
    h = Math.imul(h ^ (h >>> 13), 16777619) >>> 0;
    out += (h & 0xff).toString(16).padStart(2, "0");
  }
  return out;
}

export function copy(item: FeedItem): FeedItem {
  return {
    ...item,
    ask: { ...item.ask, options: [...item.ask.options] },
    history: item.history.map((s: Step) => ({ ...s })),
    attachments: item.attachments.map((a) => ({ ...a })),
  };
}

export function blank(id: string, kind: FeedItem["kind"], app: string, at: number, chain: string, ask: Ask): FeedItem {
  return {
    id,
    kind,
    chain,
    chain_len: 1,
    chain_at: at,
    app,
    source_context: "",
    source_label: "",
    title: "",
    body: "",
    at,
    needs_you: false,
    status: "",
    status_at: at,
    note: "",
    ask,
    history: [],
    method: "",
    category: "",
    why: "",
    intent_hash: "",
    executor: "",
    undoable: false,
    breach: "",
    reviewed_at: 0,
    from: "",
    event: "",
    seen: kind !== "notification",
    reply_to: "",
    item_type: "",
    fields: "",
    reply_call: "",
    doing: "",
    doing_at: 0,
    attachments: [],
    steps: [],
    draft: "",
    stop_at: 0, headline: "", mode: "",
    superseded_by: "",
    answers: "",
    answers_superseded: false, held_by: "", held_since: 0, subject: "",
  };
}
