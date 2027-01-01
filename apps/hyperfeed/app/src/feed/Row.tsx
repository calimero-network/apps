import { useEffect, useId, useRef, useState } from "react";
import type { FeedItem } from "../hyperfeedTypes";
import type { Feed } from "../useFeed";
import { appLook } from "../apps";
import { canOpen } from "../links";
import { agentLive } from "../theme";
import { choicesFor, fieldsOf, localCommand, noRetryLine, previewOf, REPLACED, resolvable, saysMore, TYPE_LABELS, typedFacts, saidBy, writeText, writtenBy, type Lane } from "../format";
import { answersYou, mayAnswer, useChainRoot } from "../people";
import { WorkBlock } from "../WorkBlock";
import { Markdown } from "../markdown";
import { RefCards, useMergeContext } from "../RefCards";
import { findRefs } from "../github";
import { appName } from "./Badge";
import { LinkChips } from "./LinkChips";
import { Choices, Resolver, replaced, answerLine, CommandDetails } from "./Resolver";
import { PeopleLine, NeedHead } from "./People";
import { Story } from "./Chain";
import { AskAgent, LateHint } from "./AskAgent";

/** How long "Later" puts a row away. */
export const LATER_MS = 3 * 60 * 60 * 1000;

/** A conversation longer than this many rows reads better in Chat: its row offers "Continue in chat". */
const LONG_CHAT = 6;

/** Who a row is from, and where: one short line. */
export function whereOf(item: FeedItem): string {
  const who =
    item.kind === "message" && item.from === "you"
      ? writtenBy(item) || "You, to your agent"
      : item.kind === "action" || item.kind === "message"
        ? "Your agent"
        : saidBy(item, item.from || appName(item.app));
  const app = item.app ? ` · ${appName(item.app)}${item.source_label ? ` ${item.source_label}` : ""}` : "";
  return `${who}${app}`;
}

/** The body, when it says more than the title it starts with (a message's: its headline). */
function extraBody(item: FeedItem): string {
  const body = item.body.trim();
  if (item.kind === "message") return saysMore(item) ? body : "";
  const title = item.title.replace(/…$/, "").trim();
  if (!body || body === title) return "";
  return body;
}

/**
 * A message's text: its first lines on the row, read without a click, and
 * the rest behind "More", so a long answer does not push the buttons out of
 * reach.
 */
function MoreBody({ body }: { body: string }) {
  const [more, setMore] = useState(false);
  const id = useId();
  const preview = previewOf(body);
  const cut = preview !== body;
  return (
    <div className="more-body">
      <div id={id}>
        {(more || !cut || preview) && <Markdown className="quote more-text md-body" text={more || !cut ? body : preview} />}
      </div>
      {cut && (
        <button type="button" className="link small" aria-expanded={more} aria-controls={id} onClick={() => setMore((v) => !v)}>
          {more ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

/**
 * The PRs and runs your agent's answer links to, as Chat shows them: where
 * each stands, and Merge, a merge watch on this chain.
 */
function RowRefCards({ item, feed }: { item: FeedItem; feed: Feed }) {
  const { merge } = useMergeContext(feed, item.chain);
  return <RefCards text={item.body} busy={feed.busy} onSend={(request) => void feed.say(item.chain, request, [])} merge={merge} />;
}

/**
 * The way to a row's conversation in Chat, for its whole history: on your
 * agent's messages, and on any chain you started by saying something. A long
 * one says to continue there.
 */
function ChatLink({ item, feed, onChat }: { item: FeedItem; feed: Feed; onChat: (chain: string) => void }) {
  const root = useChainRoot(item.kind === "message" ? "" : item.chain, feed.loadChain);
  const chat = item.kind === "message" || (root?.kind === "message" && root.from === "you");
  if (!chat) return null;
  return (
    <button type="button" className="ghost small" onClick={() => onChat(item.chain)}>
      {item.chain_len > LONG_CHAT ? "Continue in chat" : "Open chat"}
    </button>
  );
}

/**
 * One chain: a line that opens in place, or with `card` a card in the strip of
 * what needs you, which says who wants what and carries its buttons, so it is
 * settled without opening. Opened, either shows the rest: the body, the flow,
 * Open in its app, Later and Archive.
 */
export function Row({
  item,
  lane,
  archived,
  card,
  expanded,
  onToggle,
  feed,
  onChat,
  onOpenApp,
  onArchive,
  onLater,
}: {
  item: FeedItem;
  lane: Lane;
  archived?: boolean;
  card?: boolean;
  expanded: boolean;
  onToggle: () => void;
  feed: Feed;
  onChat?: (chain: string) => void;
  onOpenApp?: (item: FeedItem) => void;
  onArchive: (item: FeedItem) => void;
  onLater: (item: FeedItem) => void;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const bodyId = useId();
  useEffect(() => {
    if (expanded) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [expanded]);
  // Your agent's answer in a chat you started reads as that chat: the answer stays in its thread.
  const root = useChainRoot(mayAnswer(item) ? item.chain : "", feed.loadChain);
  const chat = answersYou(item, root) ? root : null;
  return (
    <li ref={ref} className={`row ${card ? "need" : ""} ${expanded ? "open" : ""} ${item.needs_you ? "needs" : ""}`}>
      <button type="button" className={card ? "need-line" : "row-line"} aria-expanded={expanded} aria-controls={bodyId} onClick={onToggle}>
        {card ? <NeedHead item={item} /> : <PeopleLine item={item} chat={chat} turnShown={expanded && turnShows(item)} />}
      </button>
      {/* On a card the answer is always there: the reason the strip exists. */}
      {card && <Settle item={item} feed={feed} onArchive={onArchive} />}
      {expanded && (
        <RowBody
          id={bodyId}
          item={item}
          lane={lane}
          archived={archived}
          card={card}
          feed={feed}
          onChat={onChat}
          onOpenApp={onOpenApp}
          onArchive={onArchive}
          onLater={onLater}
        />
      )}
    </li>
  );
}

/** Whether a row's body shows your agent's turn (Working…, its steps, Stop), so its line need not say it too. */
export function turnShows(item: FeedItem): boolean {
  return item.kind === "message" && item.from === "you" && item.status === "thinking";
}

/**
 * Everything about a chain, opened: the body, the answer or the decision,
 * Open chat, Later and Archive, its links, its flow, and a box to talk to
 * your agent about it. A row opens into it; Team shows the open one the same.
 */
export function RowBody({
  id,
  item,
  lane,
  archived,
  card,
  feed,
  onChat,
  onOpenApp,
  onArchive,
  onLater,
}: {
  id?: string;
  item: FeedItem;
  lane: Lane;
  archived?: boolean;
  /** Its card already carries the answer and the decision. */
  card?: boolean;
  feed: Feed;
  onChat?: (chain: string) => void;
  onOpenApp?: (item: FeedItem) => void;
  onArchive: (item: FeedItem) => void;
  onLater: (item: FeedItem) => void;
}) {
  const body = extraBody(item);
  const command = localCommand(item);
  const openable = Boolean(onOpenApp) && canOpen(item);
  const noRetry = noRetryLine(item, appName);
  return (
    <div id={id} className="row-body">
      {command ? (
        <CommandDetails command={command} />
      ) : (
        body &&
        (item.kind === "action" ? (
          <p className="write-text">{writeText(item)}</p>
        ) : item.kind === "message" && saysMore(item) ? (
          <MoreBody key={item.id} body={body} />
        ) : (
          <p className="quote">{body}</p>
        ))
      )}
      {item.kind === "message" && item.from === "agent" && findRefs(item.body).length > 0 && <RowRefCards item={item} feed={feed} />}
      {/* Your agent's turn on what you said: its steps as they happen, the answer as it is written, and Stop. */}
      <WorkBlock item={item} clock={Date.now} busy={feed.busy} onStop={(id) => void feed.stop(id)} />
      <Typed item={item} />
      {item.breach && <p className="breach">Your agent {item.breach}.</p>}
      {item.why && item.kind === "action" && <p className="why">Why: {item.why}</p>}
      {item.note && <p className="note">{answerLine(item)}</p>}
      {replaced(item) && <p className="note replaced">{REPLACED}</p>}
      {noRetry && <p className="note">{noRetry}</p>}
      <LateHint item={item} live={agentLive(feed.settings?.agents)} ai={feed.ai} />
      {!card && resolvable(item) && (
        <div className="row-answer">
          <Resolver key={item.id} item={item} feed={feed} />
        </div>
      )}
      {/* The decision comes before the flow: a long history must not push Approve out of reach. */}
      <div className="actions">
        {!card && <Choices item={item} busy={feed.busy} onDecide={(d) => void feed.resolve(item.id, d)} />}
        {openable && (
          <button type="button" className="ghost small" onClick={() => onOpenApp?.(item)}>
            Open in {appName(item.app)}
            <kbd>O</kbd>
          </button>
        )}
        {onChat && <ChatLink item={item} feed={feed} onChat={onChat} />}
        <span className="grow" />
        {archived ? (
          <button type="button" className="ghost small" disabled={feed.busy} onClick={() => void feed.unarchive([item.chain])}>
            Unarchive
          </button>
        ) : (
          <>
            {lane !== "done" && (
              <button type="button" className="ghost small" disabled={feed.busy} onClick={() => onLater(item)}>
                Later
                <kbd>S</kbd>
              </button>
            )}
            {/* A card that can only be archived already carries Archive. */}
            {!(card && noRetry) && (
              <button type="button" className="ghost small" disabled={feed.busy} onClick={() => onArchive(item)}>
                Archive
                <kbd>E</kbd>
              </button>
            )}
          </>
        )}
      </div>
      <LinkChips feed={feed} chain={item.chain} onOpenApp={onOpenApp} onOpenChat={onChat} canAdd={false} />
      {item.chain_len > 1 && <Story chain={item.chain} lead={item} feed={feed} />}
      <AskAgent
        key={item.chain}
        feed={feed}
        chain={item.chain}
        label={item.kind === "message" ? "Say more to your agent" : "Talk to your agent about this"}
      />
    </div>
  );
}

/**
 * What settles a card, right on it: the reply, the options, Approve and
 * Decline; or, for a failure no retry can fix, Archive.
 */
function Settle({ item, feed, onArchive }: { item: FeedItem; feed: Feed; onArchive: (item: FeedItem) => void }) {
  const c = choicesFor(item);
  const decides = Boolean(c.approve) || c.decline || c.keep || c.undo || c.archive;
  if (!resolvable(item) && !decides) return null;
  return (
    <div className="need-settle">
      {resolvable(item) && <Resolver key={item.id} item={item} feed={feed} />}
      {decides && (
        <div className="actions">
          <Choices item={item} busy={feed.busy} onDecide={(d) => void feed.resolve(item.id, d)} />
          {c.archive && (
            <button type="button" className="ghost small" disabled={feed.busy} onClick={() => onArchive(item)}>
              Archive
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * What a typed row adds: the type's facts (when, due, the game), and a poll's
 * options when it cannot be answered from here.
 */
function Typed({ item }: { item: FeedItem }) {
  if (!item.item_type) return null;
  const facts = typedFacts(item);
  const f = fieldsOf(item);
  const options = item.item_type === "poll" && !resolvable(item) && Array.isArray(f.options) ? (f.options as unknown[]).map(String) : [];
  return (
    <div className="typed">
      <span className="type-tag">{TYPE_LABELS[item.item_type] ?? item.item_type}</span>
      {facts.length > 0 && (
        <dl className="typed-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {options.length > 0 && (
        <div className="chips" aria-label="Options">
          {options.map((o) => (
            <span key={o} className="chip static">
              {o}
            </span>
          ))}
          <span className="muted small-text">Vote in {appLook(item.app).name}</span>
        </div>
      )}
    </div>
  );
}
