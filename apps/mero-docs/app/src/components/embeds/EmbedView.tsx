// What another app shows here, a range of a spreadsheet or a board, and each
// way there is nothing to show. A document's block and a folder's link use it.

import { useContext, useEffect, useState, type ReactNode } from 'react';
import { ArrowUpRight, PenTool, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmbedPagesContext, FilesContext } from '@/components/editor/blocknote/filesContext';
import type { EmbedView as View } from '@/generated/client';
import { useEmbed, useEmbedPicture } from '@/hooks/useEmbed';
import { useNow } from '@/hooks/useNow';
import { EMBED_APPS, embedSource, isEmbedId, webLink, type EmbedKind } from '@/lib/embeds';
import { whenLabel } from '@/lib/relativeTime';

const WAITING = 'Waiting for the first view of this.';
const ASKING = 'Getting what this link shows…';
const NO_ANSWER = 'The app this links to did not answer.';
const REFUSED = "This link no longer works, so what it links to can't be shown here.";
const UNREACHABLE = "This link goes to another organization or to something that is gone, so it can't be shown here.";
const MISSING = 'This is no longer shown here. Add it again to see it.';
const FAILED = "This can't be loaded right now.";
const STOPPED = 'No longer shown here. Someone stopped it where it is edited.';

/** How long the app a link names has to answer. One that comes later still shows. */
export const ANSWER_MS = 15_000;

const isKind = (kind: string): kind is EmbedKind => kind in EMBED_APPS;

export const EmbedIcon = ({ kind, className }: { kind: string; className: string }) => {
  const Icon = kind === 'design' ? PenTool : Table2;
  return <Icon aria-hidden className={className} />;
};

/** `link` is the address it was made from, for when there is nothing to show; `tall` gives it the height it has. */
export function EmbedView({ id, link = '', tall = false }: { id: string; link?: string; tall?: boolean }) {
  const contextId = useContext(FilesContext);
  const known = isEmbedId(id);
  const { embed, retry } = useEmbed(id, known ? contextId : null);
  if (!known || embed.status === 'missing') return <Notice state="missing" link={link}>{MISSING}</Notice>;
  if (embed.status === 'loading') return <Notice state="loading">Loading…</Notice>;
  if (embed.status === 'failed') {
    return (
      <Notice state="failed" link={link}>
        {FAILED}{' '}
        <Button variant="outline" size="sm" onClick={retry}>
          Try again
        </Button>
      </Notice>
    );
  }
  const { view } = embed;
  if (view.state === 'refused') return <Notice state="refused" link={link}>{REFUSED}</Notice>;
  if (view.state === 'unreachable') return <Notice state="unreachable" link={link}>{UNREACHABLE}</Notice>;
  if (view.state === 'waiting') {
    // Without a source, a person is still picking what to show on the other app's page.
    return view.source ? <Asking since={Number(view.updatedAt)} link={link} /> : <Notice state="waiting">{WAITING}</Notice>;
  }
  return <Shown view={view} contextId={contextId} tall={tall} />;
}

function Asking({ since, link }: { since: number; link: string }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const left = Math.min(ANSWER_MS, Math.max(0, since + ANSWER_MS - Date.now()));
    const timer = setTimeout(() => setLate(true), left);
    return () => clearTimeout(timer);
  }, [since]);
  return late ? <Notice state="no-answer" link={link}>{NO_ANSWER}</Notice> : <Notice state="waiting">{ASKING}</Notice>;
}

function Notice({ state, link = '', children }: { state: string; link?: string; children: ReactNode }) {
  const href = webLink(link);
  return (
    <div
      role="status"
      contentEditable={false}
      data-embed-state={state}
      className="w-full rounded-lg border border-dashed border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
    >
      {children}
      {href && (
        <a href={href} target="_blank" rel="noopener noreferrer" className="mt-1 block truncate">
          {href}
        </a>
      )}
    </div>
  );
}

function Shown({ view, contextId, tall }: { view: View; contextId: string | null; tall: boolean }) {
  const now = useNow();
  const page = useContext(EmbedPagesContext)[view.kind as EmbedKind];
  const picture = useEmbedPicture(view.id, view.picture, contextId);
  const app = isKind(view.kind) ? EMBED_APPS[view.kind] : 'another app';
  const live = view.state === 'live';
  return (
    <figure
      contentEditable={false}
      data-testid="embed"
      data-embed-state={view.state}
      className="m-0 w-full overflow-hidden rounded-lg border border-border bg-card text-card-foreground"
    >
      <figcaption className="flex items-center gap-3 px-3 py-2">
        <EmbedIcon kind={view.kind} className="h-5 w-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium leading-normal" title={view.name}>
            {view.name}
          </p>
          <p className="truncate text-xs leading-normal text-muted-foreground">
            {live ? `${app} · updated ${whenLabel(Number(view.updatedAt), now)}` : STOPPED}
          </p>
        </div>
        {page && (
          <Button asChild variant="outline" size="sm" className="!text-foreground !no-underline">
            <a href={embedSource(page, view)} target="_blank" rel="noreferrer" aria-label={`Open ${view.name} in ${app}`}>
              Open
              <ArrowUpRight aria-hidden />
            </a>
          </Button>
        )}
      </figcaption>
      {live && view.rows.length > 0 && <Cells rows={view.rows} name={view.name} tall={tall} />}
      {live && view.picture && (
        <div className="flex min-h-40 items-center justify-center border-t border-border bg-white">
          {picture && (
            <img src={picture} alt={view.name} className={tall ? 'max-w-full' : 'max-h-96 max-w-full'} draggable={false} />
          )}
        </div>
      )}
    </figure>
  );
}

function Cells({ rows, name, tall }: { rows: string[][]; name: string; tall: boolean }) {
  return (
    <div className={`${tall ? '' : 'max-h-96 '}overflow-auto border-t border-border`}>
      <table aria-label={name} className="w-full border-collapse text-sm">
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c} className="whitespace-nowrap border-b border-r border-border px-3 py-1.5 last:border-r-0">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
