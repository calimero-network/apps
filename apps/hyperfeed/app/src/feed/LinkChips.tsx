import { useEffect, useState } from "react";
import type { FeedItem, LinkView } from "../hyperfeedTypes";
import type { Feed } from "../useFeed";
import { canOpen, chainLink, subjectFromLink } from "../links";
import { fieldsOf, resolvable, timeLabel } from "../format";
import { sentenceOf } from "../people";
import { Badge, appName } from "./Badge";
import { Resolver } from "./Resolver";
import { Face } from "./People";

/**
 * A task's links: the things it works on in your other apps, as chips (the
 * app's badge, what it is, how many times teammates did something there).
 * A chip opens what teammates did there, grouped under it, with a reply box
 * where the app takes one; ↗ opens the thing in its app beside the feed;
 * × takes it off the task. "Link" adds one by hand from its address.
 */
export function LinkChips({
  feed,
  chain,
  onOpenApp,
  onOpenChat,
  canAdd = true,
}: {
  feed: Feed;
  chain: string;
  onOpenApp?: (item: FeedItem) => void;
  /** Opens another chat or task: one started from this one, or the one it came from. */
  onOpenChat?: (chain: string) => void;
  /** Offer "+ Link"; without, a chain with no links shows nothing. */
  canAdd?: boolean;
}) {
  const { loadLinks, loadChain, removeLink, nameLink, page } = feed;
  const addLink = canAdd ? feed.addLink : undefined;
  const [links, setLinks] = useState<LinkView[]>([]);
  const [rows, setRows] = useState<FeedItem[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [paste, setPaste] = useState("");
  const [bad, setBad] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!nameLink) return;
    let live = true;
    // Unlabelled links are named from the thing itself (the namer reads each once); a label you or the agent gave wins.
    for (const l of links) {
      if (l.label) continue;
      void nameLink(l).then((name) => {
        if (live && name) setNames((n) => ({ ...n, [l.subject]: name }));
      });
    }
    return () => {
      live = false;
    };
  }, [links, nameLink]);
  useEffect(() => {
    if (!loadLinks) return;
    let live = true;
    Promise.all([loadLinks(chain), loadChain(chain)])
      .then(([l, r]) => {
        if (!live) return;
        setLinks(l);
        setRows(r);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // `page` is the point: re-read whenever the feed changes.
  }, [chain, loadLinks, loadChain, page]);

  if (!loadLinks || (links.length === 0 && !addLink)) return null;
  const shown = links.find((l) => l.subject === open);
  const about = shown ? rows.filter((r) => r.kind === "notification" && r.subject === shown.subject) : [];
  const add = async () => {
    const subject = subjectFromLink(paste);
    if (!subject || !addLink) return setBad(true);
    await addLink(chain, subject, "");
    setPaste("");
    setAdding(false);
    setBad(false);
  };
  return (
    <div className="links" role="group" aria-label="Linked">
      <div className="link-chips">
        {links.map((l) => {
          const to = chainLink(l);
          if (to) {
            // A task started from this chat, or the chat this task came from: opens it here.
            return (
              <span key={l.subject} className="link-chip link-chain">
                <button type="button" className="link-main" title={to.label} disabled={!onOpenChat} onClick={() => onOpenChat?.(to.chain)}>
                  <span className="link-label">{to.label}</span>
                  <span aria-hidden="true">{to.started ? "→" : "←"}</span>
                </button>
              </span>
            );
          }
          const label = linkLabel(l, rows, names[l.subject]);
          return (
            <span key={l.subject} className={`link-chip${open === l.subject ? " open" : ""}`}>
              <button
                type="button"
                className="link-main"
                aria-expanded={open === l.subject}
                title={`${appName(l.app)}: ${label}`}
                onClick={() => setOpen(open === l.subject ? null : l.subject)}
              >
                <Badge app={l.app} size="sm" />
                <span className="link-label">{label}</span>
                {l.activity > 0 && (
                  <span className="link-count" aria-label={`${l.activity} from teammates`}>
                    {l.activity}
                  </span>
                )}
              </button>
              {onOpenApp && canOpen(linkItem(l, label)) && (
                <button type="button" className="link-icon" aria-label={`Open ${label} in ${appName(l.app)}`} onClick={() => onOpenApp(linkItem(l, label))}>
                  ↗
                </button>
              )}
              {removeLink && (
                <button type="button" className="link-icon" aria-label={`Take ${label} off the task`} onClick={() => void removeLink(chain, l.subject)}>
                  ×
                </button>
              )}
            </span>
          );
        })}
        {addLink &&
          (adding ? (
            <span className="link-add">
              <input
                aria-label="Link to add: an app's address"
                placeholder="Paste an issue, board or chat address"
                value={paste}
                autoFocus
                onChange={(e) => {
                  setPaste(e.target.value);
                  setBad(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void add();
                  if (e.key === "Escape") setAdding(false);
                }}
              />
              <button type="button" className="chip" onClick={() => void add()} disabled={!paste.trim()}>
                Add
              </button>
              {bad && <span className="link-bad">Not an address of one of your apps</span>}
            </span>
          ) : (
            <button type="button" className="link-icon link-new" onClick={() => setAdding(true)}>
              + Link
            </button>
          ))}
      </div>
      {shown && (
        <ul className="link-group" aria-label={`In ${linkLabel(shown, rows, names[shown.subject])}`}>
          {about.length === 0 && <li className="link-empty">Nothing from teammates there yet.</li>}
          {about.map((n) => {
            const s = sentenceOf(n, appName);
            const text = fieldsOf(n).text;
            return (
              <li key={n.id} className="link-step">
                <Face s={s} item={n} size="sm" />
                <span className="link-step-body">
                  <span>
                    <strong>{s.who}</strong> <span className="row-time">{timeLabel(n.at)}</span>
                  </span>
                  <p>{typeof text === "string" && text ? text : n.title}</p>
                  {resolvable(n) && <Resolver key={n.id} item={n} feed={feed} />}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * What a link's chip says: its label; else what the thing itself is called
 * (`named`, from {@link NameLink}); else where a teammate's notification
 * about it says it is (an issue's title, "#launch"); else the app and the thing's id.
 */
function linkLabel(link: LinkView, rows: FeedItem[], named = ""): string {
  if (link.label) return link.label;
  if (named) return named;
  for (const r of rows) {
    if (r.subject !== link.subject) continue;
    const where = fieldsOf(r).where;
    if (typeof where === "string" && where) return where;
  }
  return link.item ? `${appName(link.app)} ${link.item.length > 14 ? `…${link.item.slice(-8)}` : link.item}` : appName(link.app);
}

/** A link as a row, for opening it in its app. */
function linkItem(link: LinkView, label: string): FeedItem {
  return { app: link.app, source_context: link.context, source_label: label } as Partial<FeedItem> as FeedItem;
}
