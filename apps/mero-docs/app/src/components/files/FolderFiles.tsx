// The files of one folder, under its documents: open or download each, and with
// the right to edit the folder, rename and delete them.

import { useState } from 'react';
import { Download, Eye, File, FileText, Image, Loader2, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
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
import { fileKind, fileSize, isPdfName, opensInPage } from '@/lib/files';
import { updatedLabel } from '@/lib/relativeTime';
import { useStoredFile } from './useStoredFile';

const MAX_NAME = 255; // the contract's MAX_FILE_NAME_LEN

interface Props {
  folder: Files;
  contextId: string | null;
  namespaceId: string | null;
  canEdit: boolean;
  now: number;
}

export function FolderFiles({ folder, contextId, namespaceId, canEdit, now }: Props) {
  if (folder.files.length === 0 && !folder.failed) return null;
  return (
    <section aria-labelledby="folder-files" className="px-2 pb-6 pt-5 md:px-4">
      <h2
        id="folder-files"
        className="border-b border-border/60 px-3 pb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground"
      >
        Files
      </h2>
      {folder.failed && (
        <p role="alert" className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
          Couldn&apos;t load this folder&apos;s files.
          <Button variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={() => void folder.refetch()}>
            Try again
          </Button>
        </p>
      )}
      <ul>
        {folder.files.map((file) => (
          <FileRow
            key={file.id}
            file={file}
            contextId={contextId}
            namespaceId={namespaceId}
            canEdit={canEdit}
            now={now}
            onRename={(name) => folder.rename(file.id, name)}
            onDelete={() => folder.remove(file.id)}
          />
        ))}
      </ul>
    </section>
  );
}

function FileRow({
  file,
  contextId,
  namespaceId,
  canEdit,
  now,
  onRename,
  onDelete,
}: Omit<Props, 'folder'> & {
  file: FolderFile;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const { name } = file;
  const { ready, busy, error, run, viewer } = useStoredFile({ blobId: file.file, name, contextId });
  const confirm = useConfirm();
  const [renaming, setRenaming] = useState<{ error?: string } | null>(null);
  const opens = opensInPage(name);
  const Icon = isPdfName(name) ? FileText : opens ? Image : File;

  const rename = async (next: string) => {
    try {
      if (next !== name) await onRename(next);
      setRenaming(null);
    } catch (cause) {
      console.warn('[files] rename failed', cause);
      setRenaming({ error: "Couldn't rename the file. Try again." });
    }
  };
  const remove = async () => {
    const ok = await confirm({
      title: 'Delete file?',
      body: (
        <>
          Delete <span className="font-medium">{name}</span> from this folder? Everyone in the folder loses it.
        </>
      ),
      confirmLabel: 'Delete file',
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
    <li className="border-b border-border/60" data-testid="folder-file">
      <div className="flex min-h-[48px] items-center gap-2.5 px-3 py-1.5 text-[13px]">
        <Icon aria-hidden className="h-[15px] w-[15px] shrink-0 text-muted-foreground/80" />
        <div className="min-w-0 flex-1">
          {opens ? (
            <button
              type="button"
              className="block max-w-full truncate rounded text-left font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="folder-file-name"
              title={name}
              disabled={!ready || busy !== null}
              onClick={() => void run('open')}
            >
              {name}
            </button>
          ) : (
            <p data-testid="folder-file-name" className="truncate font-medium text-foreground" title={name}>
              {name}
            </p>
          )}
          <p className="truncate text-xs text-muted-foreground">
            {[fileKind(name), fileSize(Number(file.size))].filter(Boolean).join(' · ')}
            {' · '}
            <MemberLabel namespaceId={namespaceId} memberId={file.addedBy} />
          </p>
        </div>
        <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground sm:block">
          {updatedLabel(Number(file.addedAt), now)}
        </span>
        {opens && (
          <Button
            variant="ghost"
            size="sm"
            className="px-2"
            aria-label={`Open ${name}`}
            title="Open"
            disabled={!ready || busy !== null}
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
          disabled={!ready || busy !== null}
          onClick={() => void run('download')}
        >
          {busy === 'download' ? <Loader2 aria-hidden className="animate-spin" /> : <Download aria-hidden />}
        </Button>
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
        title="Rename file"
        name={name}
        error={renaming?.error}
        validate={(next) => (next.length > MAX_NAME ? `Names can be up to ${MAX_NAME} characters.` : undefined)}
        onSubmit={(next) => void rename(next)}
        onOpenChange={(open) => !open && setRenaming(null)}
      />
      {viewer}
    </li>
  );
}
