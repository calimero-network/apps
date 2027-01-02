// The files and links of one folder, under its documents: open each, download a
// file, and with the right to edit the folder, rename and delete them.

import { Suspense, lazy, useState, type MouseEvent, type ReactNode } from 'react';
import {
  Download,
  Eye,
  File,
  FileText,
  Image,
  Link2,
  Loader2,
  MoreHorizontal,
  Pencil,
  PenTool,
  Table2,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { MemberLabel } from '@/components/common/MemberLabel';
import { NameDialog } from '@/components/tags/NameDialog';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { FolderFile, FolderFiles as Files } from '@/hooks/useFolderFiles';
import type { ShowPlace } from '@/hooks/useShowPlace';
import { EMBED_APPS, webLink } from '@/lib/embeds';
import { fileKind, fileSize, isPdfName, opensInPage } from '@/lib/files';
import { pageHere } from '@/lib/links';
import { updatedLabel } from '@/lib/relativeTime';
import { nodeUrl } from '@/lib/servedByNode';
import { useShowing } from '@/lib/showPlace';
import { useStoredFile } from './useStoredFile';

const EmbedDialog = lazy(() => import('./EmbedDialog'));

const MAX_NAME = 255; // the contract's MAX_FILE_NAME_LEN
const NAME = 'block max-w-full truncate rounded text-left font-medium text-foreground';
const OPENS = `${NAME} outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring`;

interface Props {
  folder: Files;
  contextId: string | null;
  namespaceId: string | null;
  canEdit: boolean;
  /** Shows a sheet or a board from its address, for who can add to the folder. */
  places?: ShowPlace;
  now: number;
}

interface RowProps extends Omit<Props, 'folder'> {
  file: FolderFile;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<void>;
}

export function FolderFiles({ folder, contextId, namespaceId, canEdit, places, now }: Props) {
  if (folder.files.length === 0 && !folder.failed) return null;
  return (
    <section aria-labelledby="folder-files" className="px-2 pb-6 pt-5 md:px-4">
      <h2
        id="folder-files"
        className="border-b border-border/60 px-3 pb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
      >
        {folder.files.some((f) => f.url) ? 'Files and links' : 'Files'}
      </h2>
      {folder.failed && (
        <p role="alert" className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
          Couldn&apos;t load this folder&apos;s files and links.
          <Button variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={() => void folder.refetch()}>
            Try again
          </Button>
        </p>
      )}
      <ul>
        {folder.files.map((file) => {
          const Row = file.url ? LinkRow : FileRow;
          return (
            <Row
              key={file.id}
              file={file}
              contextId={contextId}
              namespaceId={namespaceId}
              canEdit={canEdit}
              places={places}
              now={now}
              onRename={(name) => folder.rename(file.id, name)}
              onDelete={() => folder.remove(file.id)}
            />
          );
        })}
      </ul>
    </section>
  );
}

function FileRow(props: RowProps) {
  const { file, contextId } = props;
  const { name } = file;
  const { ready, busy, error, run, viewer } = useStoredFile({ blobId: file.file, name, contextId });
  const opens = opensInPage(name);
  const waits = !ready || busy !== null;
  return (
    <EntryRow
      {...props}
      noun="file"
      Icon={isPdfName(name) ? FileText : opens ? Image : File}
      about={[fileKind(name), fileSize(Number(file.size))].filter(Boolean).join(' · ')}
      title={
        opens && (
          <button
            type="button"
            className={OPENS}
            data-testid="folder-file-name"
            title={name}
            disabled={waits}
            onClick={() => void run('open')}
          >
            {name}
          </button>
        )
      }
      actions={
        <>
          {opens && (
            <Button
              variant="ghost"
              size="sm"
              className="px-2"
              aria-label={`Open ${name}`}
              title="Open"
              disabled={waits}
              onClick={() => void run('open')}
            >
              {busy === 'open' ? <Loader2 aria-hidden className="animate-spin" /> : <Eye aria-hidden />}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="px-2"
            aria-label={`Download ${name}`}
            title="Download"
            disabled={waits}
            onClick={() => void run('download')}
          >
            {busy === 'download' ? <Loader2 aria-hidden className="animate-spin" /> : <Download aria-hidden />}
          </Button>
        </>
      }
      error={error}
    >
      {viewer}
    </EntryRow>
  );
}

const SHOWN_ICONS = { sheet: Table2, design: PenTool };
const isShown = (kind: string): kind is keyof typeof SHOWN_ICONS => kind in SHOWN_ICONS;

function LinkRow(props: RowProps) {
  const { file, contextId, places } = props;
  const { name, shows } = file;
  // Until a view came, it is an ordinary link.
  const embed = isShown(shows) ? file.embed : null;
  const showing = useShowing(embed ? '' : (file.embed ?? ''));
  const found = file.embed && !embed && showing?.state !== 'asking' ? places?.find(file.url ?? '') : null;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const href = webLink(file.url ?? '');
  const here = href && pageHere(href, window.location.origin);
  const follow = (e: MouseEvent) => {
    if (!here || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    navigate(here);
  };
  return (
    <EntryRow
      {...props}
      noun="link"
      Icon={isShown(shows) ? SHOWN_ICONS[shows] : here ? FileText : Link2}
      about={showing?.state === 'asking' ? 'Getting the live view…' : isShown(shows) ? EMBED_APPS[shows] : here ? 'In this workspace' : href ? new URL(href).host : 'Link'}
      title={
        embed ? (
          <button type="button" className={OPENS} data-testid="folder-file-name" title={name} onClick={() => setOpen(true)}>
            {name}
          </button>
        ) : (
          href && (
            <a
              href={here ? nodeUrl(here) : href}
              className={OPENS}
              data-testid="folder-file-name"
              title={href}
              onClick={follow}
              {...(!here && { target: '_blank', rel: 'noopener noreferrer' })}
            >
              {name}
            </a>
          )
        )
      }
      actions={
        found &&
        places && (
          <Button
            variant="outline"
            size="sm"
            title="Everyone who can open this folder sees it"
            data-testid="show-live"
            onClick={() => {
              places
                .show(found, { embed: file.embed ?? undefined })
                .catch((cause: unknown) => console.warn('[embeds] not shown', cause));
            }}
          >
            Show live view
          </Button>
        )
      }
      error={
        showing?.state === 'failed'
          ? `This stays a link. ${showing.why}`
          : showing?.state === 'blocked'
            ? `Your browser kept ${showing.app} from opening.`
            : null
      }
    >
      {open && embed && (
        <Suspense fallback={null}>
          <EmbedDialog id={embed} name={name} link={file.url ?? ''} contextId={contextId} places={places} onClose={() => setOpen(false)} />
        </Suspense>
      )}
    </EntryRow>
  );
}

/** What a file and a link have in common: who added it and when, and its menu. */
function EntryRow({
  file,
  noun,
  Icon,
  title,
  about,
  actions,
  error,
  children,
  namespaceId,
  canEdit,
  now,
  onRename,
  onDelete,
}: Omit<RowProps, 'contextId' | 'places'> & {
  noun: 'file' | 'link';
  Icon: LucideIcon;
  /** Its name as what opens it; without one the name is text. */
  title: ReactNode;
  about: string;
  actions?: ReactNode;
  error?: string | null;
  children?: ReactNode;
}) {
  const { name } = file;
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState<{ error?: string } | null>(null);

  const rename = async (next: string) => {
    try {
      if (next !== name) await onRename(next);
      setRenaming(null);
    } catch (cause) {
      console.warn('[files] rename failed', cause);
      setRenaming({ error: `Couldn't rename the ${noun}. Try again.` });
    }
  };
  const remove = async () => {
    const ok = await confirm({
      title: `Delete ${noun}?`,
      body: (
        <>
          Delete <span className="font-medium">{name}</span> from this folder? Everyone in the folder loses it.
        </>
      ),
      confirmLabel: `Delete ${noun}`,
      destructive: true,
    });
    if (!ok) return;
    try {
      await onDelete();
    } catch (cause) {
      console.warn('[files] delete failed', cause);
      toast.error(`Couldn't delete ${name}`, { description: 'Try again.' });
    }
  };

  return (
    <li className="border-b border-border/60" data-testid={`folder-${noun}`}>
      <div className="flex min-h-[48px] items-center gap-2.5 px-3 py-1.5 text-[13px]">
        <Icon aria-hidden className="h-[15px] w-[15px] shrink-0 text-muted-foreground/80" />
        <div className="min-w-0 flex-1">
          {title || (
            <p data-testid="folder-file-name" className={NAME} title={name}>
              {name}
            </p>
          )}
          <p className="truncate text-xs text-muted-foreground">
            {about}
            {' · '}
            <MemberLabel namespaceId={namespaceId} memberId={file.addedBy} />
          </p>
        </div>
        <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground sm:block">
          {updatedLabel(Number(file.addedAt), now)}
        </span>
        {actions}
        {canEdit && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="px-2" aria-label={`More for ${name}`}>
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setRenaming({})}>
                <Pencil aria-hidden className="mr-2 h-3.5 w-3.5" />
                Rename
              </DropdownMenuItem>
              {file.canDelete && (
                <DropdownMenuItem className="text-destructive" onSelect={() => void remove()}>
                  <Trash2 aria-hidden className="mr-2 h-3.5 w-3.5" />
                  Delete
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {error && (
        <p role="alert" className="px-3 pb-2 text-xs text-destructive">
          {error}
        </p>
      )}
      <NameDialog
        open={!!renaming}
        title={`Rename ${noun}`}
        name={name}
        error={renaming?.error}
        validate={(next) => (next.length > MAX_NAME ? `Names can be up to ${MAX_NAME} characters.` : undefined)}
        onSubmit={(next) => void rename(next)}
        onOpenChange={(open) => !open && setRenaming(null)}
      />
      {children}
    </li>
  );
}
