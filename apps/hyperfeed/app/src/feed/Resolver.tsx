import { useId, useState } from "react";
import type { FeedItem } from "../hyperfeedTypes";
import type { Feed } from "../useFeed";
import { choicesFor, statusOf } from "../format";
import { fillReplyCall } from "../lens/lens";
import { appName } from "./Badge";

export function Status({ item }: { item: FeedItem }) {
  const s = statusOf(item);
  return <span className={`pill pill-${s.tone}`}>{s.label}</span>;
}

type Decide = (d: "approve" | "decline" | "undo" | "keep") => void;

export function Choices({ item, busy, onDecide }: { item: FeedItem; busy: boolean; onDecide: Decide }) {
  const c = choicesFor(item);
  return (
    <>
      {c.approve && <SendsCall item={item} answer={item.note || item.ask.draft} />}
      {c.approve && (
        <button type="button" className="primary small" disabled={busy} onClick={() => onDecide("approve")}>
          {c.approve}
        </button>
      )}
      {c.decline && (
        <button type="button" className="ghost small" disabled={busy} onClick={() => onDecide("decline")}>
          Decline
        </button>
      )}
      {c.keep && (
        <button type="button" className="ghost small" disabled={busy} onClick={() => onDecide("keep")}>
          Keep it
        </button>
      )}
      {c.undo && (
        <button type="button" className="ghost small" disabled={busy} onClick={() => onDecide("undo")}>
          Undo
        </button>
      )}
    </>
  );
}

/** Settles what only had to be read: a notification that needs you and has nothing to answer. */
export function GotIt({ item, feed }: { item: FeedItem; feed: Feed }) {
  if (item.kind !== "notification" || item.ask.kind || !item.needs_you) return null;
  return (
    <button type="button" className="primary small" disabled={feed.busy} onClick={() => void feed.markSeen([item.id])}>
      Got it
    </button>
  );
}

/**
 * The fastest way to resolve a row, shaped by its ask.
 *
 * A reply is a text box (the agent's draft when it wrote one) with suggested
 * replies one tap away; a choice is one button per option; a confirm is one
 * button. On a notification the answer goes to `answer_notification`; on a
 * proposal it approves with that answer; on your agent's question it is your
 * next message in the chain. Either way your agent carries it out.
 *
 * `suggested` is the answer Hyperfeed's card suggests: it fills the reply until
 * you type, or marks the option.
 */
export function Resolver({ item, feed, suggested = "" }: { item: FeedItem; feed: Feed; suggested?: string }) {
  const id = useId();
  // Null until you type: a suggestion that arrives late never replaces your words.
  const [typed, setText] = useState<string | null>(null);
  const text = typed ?? (item.ask.draft || suggested);
  const isAction = item.kind === "action";
  const submit = async (answer: string) => {
    if (isAction) return feed.resolve(item.id, "approve", answer);
    if (item.kind === "message") return feed.answerAsk(item, answer);
    return feed.answer(item.id, answer);
  };
  const { kind, prompt, options } = item.ask;

  if (kind === "choose") {
    return (
      <div className="resolver" role="group" aria-label={prompt || "Choose"}>
        {prompt && <span className="resolver-prompt">{prompt}</span>}
        <div className="resolver-options">
          {options.map((o) => (
            <button key={o} type="button" className={`option small${o === suggested ? " suggested" : ""}`} disabled={feed.busy} onClick={() => void submit(o)}>
              {o}
              {o === suggested && <span className="option-hint"> · suggested</span>}
            </button>
          ))}
        </div>
        <SendsCall item={item} answer="(what you pick)" />
      </div>
    );
  }

  if (kind === "confirm") {
    return (
      <div className="resolver">
        {prompt && <p className="resolver-prompt">{prompt}</p>}
        <SendsCall item={item} answer="" />
        <button type="button" className="primary small" disabled={feed.busy} onClick={() => void submit("")}>
          Confirm
        </button>
      </div>
    );
  }

  return (
    <form
      className="resolver"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) void submit(text.trim());
      }}
    >
      <label htmlFor={`${id}-reply`} className="resolver-prompt">
        {prompt || "Reply"}
        {suggested && typed === null && !item.ask.draft && <span className="option-hint"> · drafted for you, check it before you send</span>}
      </label>
      {options.length > 0 && (
        <div className="chips" aria-label="Suggested replies">
          {options.map((o) => (
            <button key={o} type="button" className="chip" onClick={() => setText(o)}>
              {o}
            </button>
          ))}
        </div>
      )}
      <div className="reply-row">
        <textarea
          id={`${id}-reply`}
          value={text}
          rows={2}
          placeholder="Write a reply…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) void submit(text.trim());
          }}
        />
        <button type="submit" className="primary small" disabled={feed.busy || !text.trim()}>
          {isAction ? "Approve & send" : "Send"}
        </button>
      </div>
      <SendsCall item={item} answer={text.trim()} />
    </form>
  );
}

/** A question a newer one replaced before you answered it: its buttons are gone. */
export function replaced(item: FeedItem): boolean {
  return Boolean(item.superseded_by) && (item.status === "asked" || item.status === "received");
}

/** What was said on the latest step, as a line under the row. */
export function answerLine(item: FeedItem): string {
  if (item.kind === "notification") {
    if (item.status === "answered") return item.ask.kind === "reply" ? `You replied: "${item.note}"` : `You chose "${item.note}"`;
    return item.note;
  }
  if (item.kind === "message" && item.status === "answered" && item.from === "agent") return `You answered: "${item.note}"`;
  if (item.status === "approved" && item.ask.kind === "choose") return `You picked "${item.note}"`;
  if (item.status === "approved" && item.ask.kind === "reply") return `You approved: "${item.note}"`;
  return item.note;
}

/** The command a row for a tool on your computer ran: one line says it, the rest is here when you want it. */
/**
 * The call an agent wrote for you to send, as it goes out with `answer` in it.
 * It is sent as you, so you see it before you approve; the title is only the
 * agent's word for it. It starts open: what else the call says must
 * not be missed. A call your own lens or the app wrote needs no telling.
 */
function SendsCall({ item, answer }: { item: FeedItem; answer: string }) {
  if (!item.reply_call || !(item.kind === "action" || item.by)) return null;
  let method = "";
  let args = item.reply_call;
  try {
    const call = fillReplyCall(item.reply_call, answer);
    method = call.method;
    args = JSON.stringify(call.args, null, 2);
  } catch {
    // What can't be filled in is shown as it was written.
  }
  return (
    <details className="row-details sends-call" open>
      <summary>
        Sends as you in {appName(item.app)}
        {item.source_label && ` ${item.source_label}`}: <code>{method || "?"}</code>
      </summary>
      <pre>{args}</pre>
    </details>
  );
}

export function CommandDetails({ command }: { command: string }) {
  return (
    <details className="row-details">
      <summary>Details</summary>
      <pre>{command}</pre>
    </details>
  );
}
