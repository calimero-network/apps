import type { FeedItem } from "../hyperfeedTypes";
import { progressLine, timeLabel } from "../format";
import { placeOf, sentenceOf, type Sentence } from "../people";
import { Badge, appName } from "./Badge";
import { Spark } from "./AgentDigestCard";
import { Status } from "./Resolver";
import { whereOf } from "./Row";

/** A sentence's face: a teammate's initials, an app's badge, you or your agent. */
export function Face({ s, item, size }: { s: Sentence; item: FeedItem; size: "sm" | "md" }) {
  if (s.actor === "person") {
    return (
      <span className={`badge badge-${size} badge-person`} title={s.who} aria-hidden="true">
        {s.initials}
      </span>
    );
  }
  if (s.actor === "app") return <Badge app={item.app} size={size} />;
  return (
    <span className={`badge badge-${size} ${s.actor === "you" ? "badge-you" : "badge-agent"}`} aria-hidden="true">
      {s.actor === "you" ? "You" : <Spark />}
    </span>
  );
}

/**
 * A row: who did what, as one sentence, with where under it.
 * `chat` is the message of yours that started the chain when the row is your
 * agent's answer to it: the row is that conversation, and the answer is in its thread.
 */
export function PeopleLine({ item, chat, turnShown = false }: { item: FeedItem; chat: FeedItem | null; turnShown?: boolean }) {
  const shown = chat ?? item;
  const s = sentenceOf(shown, appName);
  // Opened, your agent's turn shows under the message: the line does not say it twice.
  const working = turnShown ? "" : progressLine(item);
  const place = placeOf(shown, appName);
  return (
    <>
      <Face s={s} item={shown} size="md" />
      <span className="row-text">
        <span className="row-title people-sentence">
          <strong>{s.who}</strong> {s.verb}
          {s.what && <span className="people-what"> {s.what}</span>}
        </span>
        <span className="row-where">{working ? `Working: ${working}` : chat ? `Agent replied${place ? ` · ${place}` : ""}` : place || whereOf(shown)}</span>
      </span>
      {!turnShown && <Status item={chat ? { ...chat, status: "answered" } : item} />}
      {item.chain_len > 1 && <span className="row-steps">{item.chain_len}</span>}
      <span className="row-time">{timeLabel(item.chain_at || item.at)}</span>
    </>
  );
}

/** A card's head: who wants what, as a sentence, with where and when under it. */
export function NeedHead({ item }: { item: FeedItem }) {
  const s = sentenceOf(item, appName);
  const working = progressLine(item);
  return (
    <>
      <Face s={s} item={item} size="sm" />
      <span className="need-text">
        <span className="need-sentence">
          <strong>{s.who}</strong> {s.verb}
          {s.what && <span className="need-object">{s.what}</span>}
        </span>
        <span className="need-where">
          {working
            ? `Working: ${working}`
            : `${item.app ? appName(item.app) : "Your agent"}${item.source_label ? ` · ${item.source_label}` : ""} · ${timeLabel(item.chain_at || item.at)}`}
        </span>
      </span>
      <Status item={item} />
    </>
  );
}
