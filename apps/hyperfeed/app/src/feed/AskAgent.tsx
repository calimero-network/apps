import { useEffect, useId, useState } from "react";
import type { FeedItem } from "../hyperfeedTypes";
import type { Feed } from "../useFeed";
import { notPickedUp } from "../theme";
import { AttachButton, PickedImages, useImagePicker } from "../ImagePicker";
import { Spark } from "./AgentDigestCard";

/**
 * Talk to your agent: about a chain, or with `chain` "" about anything, which
 * starts a chain of its own. Your agent answers in that chain, and whatever it
 * proposes or does because of it lands there too, under your rules.
 */
export function AskAgent({
  feed,
  chain,
  label,
  onPosted,
}: {
  feed: Feed;
  chain: string;
  label: string;
  onPosted?: (message: FeedItem) => void;
}) {
  const id = useId();
  const [text, setText] = useState("");
  // Images go with it as they do in Chat: picked, pasted or dropped.
  const picker = useImagePicker(feed.images);
  const sendable = (text.trim() || picker.picked.length > 0) && !feed.busy && !picker.uploading;
  const send = async () => {
    const t = text.trim();
    if (!sendable) return;
    const attachments = await picker.upload();
    if (!attachments) return;
    // Which agent answers is set per app in Settings → Agents, not per message.
    const posted = await feed.say(chain, t, attachments);
    if (!posted) return;
    setText("");
    picker.clear();
    onPosted?.(posted);
  };
  return (
    <form
      className={`ask ${chain ? "ask-inline" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      onDragOver={picker.onDragOver}
      onDrop={picker.onDrop}
    >
      <PickedImages picker={picker} />
      <label htmlFor={`${id}-ask`} className="ask-label">
        <Spark />
        <span className={chain ? "" : "sr-only"}>{label}</span>
      </label>
      <textarea
        id={`${id}-ask`}
        value={text}
        rows={1}
        aria-label={label}
        placeholder={chain ? "Ask about this, or tell your agent what to do next…" : "Tell your agent… (Enter to send)"}
        onChange={(e) => setText(e.target.value)}
        onPaste={picker.onPaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <AttachButton picker={picker} busy={feed.busy} />
      <button type="submit" className="primary small" disabled={!sendable}>
        {picker.uploading ? "Uploading…" : "Send"}
      </button>
    </form>
  );
}

/** How long a message may wait before the feed wonders where your agent is. */
const AGENT_LATE_MS = 10_000;

/** Under a message nothing has picked up: a hint that no agent may be running. */
export function LateHint({ item, live, ai }: { item: FeedItem; live: boolean; ai: Feed["ai"] }) {
  const waiting = item.kind === "message" && item.from === "you" && item.status === "waiting";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!waiting) return;
    const left = item.status_at + AGENT_LATE_MS - Date.now();
    if (left <= 0) {
      setNow(Date.now());
      return;
    }
    const timer = window.setTimeout(() => setNow(Date.now()), left);
    return () => window.clearTimeout(timer);
  }, [waiting, item.status_at]);
  if (!waiting || now - item.status_at < AGENT_LATE_MS) return null;
  return (
    <p className="hint" role="status">
      {notPickedUp(live, ai)}
    </p>
  );
}
