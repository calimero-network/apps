// A range of a spreadsheet or a board, shown in the document. The other app
// sends it here; this block only names it, and links to where it is edited.

import { useContext, type ReactNode } from 'react';
import { createBlockConfig } from '@blocknote/core';
import { createReactBlockSpec, type ReactCustomBlockRenderProps } from '@blocknote/react';
import { ArrowUpRight, PenTool, Table2 } from 'lucide-react';
import { useEmbed, useEmbedPicture } from '@/hooks/useEmbed';
import { useNow } from '@/hooks/useNow';
import type { EmbedView } from '@/generated/client';
import { EMBED_APPS, embedSource, isEmbedId, type EmbedKind } from '@/lib/embeds';
import { whenLabel } from '@/lib/relativeTime';
import { Button } from '@/components/ui/button';
import { EmbedPagesContext, FilesContext } from './filesContext';

const WAITING = 'Waiting for the first view of this.';
const MISSING = 'This is no longer shown here. Add it again to see it.';
const FAILED = "This can't be loaded right now.";
const STOPPED = 'No longer shown here. Someone stopped it where it is edited.';

const createEmbedBlockConfig = createBlockConfig(
  () => ({ type: 'embed', propSchema: { embed: { default: '' } }, content: 'none' }) as const,
);

type Props = ReactCustomBlockRenderProps<typeof createEmbedBlockConfig>;

const isKind = (kind: string): kind is EmbedKind => kind in EMBED_APPS;

function EmbedCard({ block }: Props) {
  const id = block.props.embed;
  const contextId = useContext(FilesContext);
  const known = isEmbedId(id);
  const { embed, retry } = useEmbed(id, known ? contextId : null);
  if (!known || embed.status === 'missing') return <Notice state="missing">{MISSING}</Notice>;
  if (embed.status === 'loading') return <Notice state="loading">Loading…</Notice>;
  if (embed.status === 'failed') {
    return (
      <Notice state="failed">
        {FAILED}{' '}
        <Button variant="outline" size="sm" onClick={retry}>
          Try again
        </Button>
      </Notice>
    );
  }
  if (embed.view.state === 'waiting') return <Notice state="waiting">{WAITING}</Notice>;
  return <Shown view={embed.view} contextId={contextId} />;
}

function Notice({ state, children }: { state: string; children: ReactNode }) {
  return (
    <div
      role="status"
      contentEditable={false}
      data-embed-state={state}
      className="w-full rounded-lg border border-dashed border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

function Shown({ view, contextId }: { view: EmbedView; contextId: string | null }) {
  const now = useNow();
  const page = useContext(EmbedPagesContext)[view.kind as EmbedKind];
  const picture = useEmbedPicture(view.id, view.picture, contextId);
  const app = isKind(view.kind) ? EMBED_APPS[view.kind] : 'another app';
  const Icon = view.kind === 'design' ? PenTool : Table2;
  const live = view.state === 'live';
  return (
    <figure
      contentEditable={false}
      data-testid="embed"
      data-embed-state={view.state}
      className="m-0 w-full overflow-hidden rounded-lg border border-border bg-card text-card-foreground"
    >
      <figcaption className="flex items-center gap-3 px-3 py-2">
        <Icon aria-hidden className="h-5 w-5 shrink-0 text-muted-foreground" />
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
      {live && view.rows.length > 0 && <Cells rows={view.rows} name={view.name} />}
      {live && view.picture && (
        <div className="flex min-h-40 items-center justify-center border-t border-border bg-white">
          {picture && <img src={picture} alt={view.name} className="max-h-96 max-w-full" draggable={false} />}
        </div>
      )}
    </figure>
  );
}

function Cells({ rows, name }: { rows: string[][]; name: string }) {
  return (
    <div className="max-h-96 overflow-auto border-t border-border">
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

// No `parse` rule, as for a file: pasted HTML never becomes an embed, except one copied from a document here.
export const embedBlock = createReactBlockSpec(createEmbedBlockConfig, {
  render: EmbedCard,
  // The id means nothing outside this app.
  toExternalHTML: () => <p />,
})();
