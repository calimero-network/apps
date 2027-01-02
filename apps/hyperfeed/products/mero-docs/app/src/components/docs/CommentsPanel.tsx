// The open document's comments, newest last, with a field to write one for
// whoever may write in the folder. Plain text.

import * as React from 'react';
import { Trash2 } from 'lucide-react';

import { MemberLabel } from '@/components/common/MemberLabel';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';
import type { DocComments } from '@/hooks/useDocComments';
import { useNow } from '@/hooks/useNow';
import type { CommentDto } from '@/lib/docsApi';
import { isReadOnlyRefusal } from '@/lib/documentError';
import { updatedLabel } from '@/lib/relativeTime';
import { SidePanel } from './SidePanel';

const MAX_COMMENT_CHARS = 10_000; // the contract's MAX_COMMENT_LEN
const READ_ONLY = 'You can read this document but not comment on it.';
const POST_FAILED = "Couldn't post the comment. Try again.";
const DELETE_FAILED = "Couldn't delete the comment. Try again.";

interface Props {
  comments: DocComments;
  namespaceId: string | null;
  selfId: string | null;
  /** Null until the folder says. */
  canWrite: boolean | null;
  /** Below lg the comments open as a sheet over the document. */
  sheet: boolean;
  onClose: () => void;
}

export function CommentsPanel({
  comments,
  namespaceId,
  selfId,
  canWrite,
  sheet,
  onClose,
}: Props) {
  const { list, failed, retry, add, remove } = comments;
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const now = useNow();
  const confirm = useConfirm();

  // The newest is last: keep it in view when the panel opens and as one arrives.
  const endRef = React.useRef<HTMLLIElement>(null);
  const newest = list?.[list.length - 1]?.id;
  React.useEffect(() => {
    if (newest) endRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newest]);

  const run = async (write: () => Promise<void>, copy: string) => {
    setBusy(true);
    setError(null);
    try {
      await write();
    } catch (cause) {
      console.warn('[CommentsPanel]', copy, cause);
      setError(isReadOnlyRefusal(cause) ? READ_ONLY : copy);
    } finally {
      setBusy(false);
    }
  };
  const body = text.trim();
  const post = () => {
    if (!body || busy) return;
    void run(async () => {
      await add(body);
      setText('');
    }, POST_FAILED);
  };
  const onDelete = async (comment: CommentDto) => {
    const ok = await confirm({
      title: 'Delete comment?',
      body: "This can't be undone.",
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (ok) await run(() => remove(comment.id), DELETE_FAILED);
  };

  return (
    <SidePanel title="Comments" sheet={sheet} onClose={onClose}>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        {list === null && !failed && (
          <p className="text-xs text-muted-foreground">Loading comments…</p>
        )}
        {failed && (
          <div className="mb-3 text-xs text-muted-foreground">
            <p>Couldn't load the comments.</p>
            <Button variant="link" className="h-9 px-0 text-xs" onClick={retry}>
              Try again
            </Button>
          </div>
        )}
        {list?.length === 0 && (
          <p className="text-xs text-muted-foreground">No comments yet</p>
        )}
        {list && list.length > 0 && (
          <ol aria-label="Comments" className="space-y-4">
            {list.map((c) => (
              <li
                key={c.id}
                ref={c.id === newest ? endRef : undefined}
                className="text-[13px]"
              >
                <div className="flex min-h-7 items-center gap-1.5">
                  <MemberLabel
                    namespaceId={namespaceId}
                    memberId={c.author}
                    isSelf={c.author === selfId}
                    className="min-w-0 truncate font-medium text-foreground"
                  />
                  <span className="shrink-0 text-[11.5px] text-muted-foreground">
                    {updatedLabel(c.created_at / 1_000_000, now)}
                  </span>
                  {canWrite && c.author === selfId && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="ml-auto h-7 w-7 text-muted-foreground"
                      aria-label="Delete comment"
                      disabled={busy}
                      onClick={() => void onDelete(c)}
                    >
                      <Trash2 className="!size-3.5" />
                    </Button>
                  )}
                </div>
                <p className="whitespace-pre-wrap break-words leading-[1.5] text-secondary-foreground">
                  {c.body}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>
      <div className="shrink-0 border-t px-4 py-3 empty:hidden">
        {error && (
          <p role="alert" className="mb-2 text-xs text-destructive">
            {error}
          </p>
        )}
        {canWrite ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              post();
            }}
          >
            <textarea
              aria-label="Write a comment"
              placeholder="Write a comment"
              rows={3}
              maxLength={MAX_COMMENT_CHARS}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) post();
              }}
              // 16px on a phone, where iOS zooms into anything smaller.
              className="block w-full resize-none rounded-md border border-input bg-card px-2.5 py-2 text-base text-foreground placeholder:text-muted-foreground/80 focus-visible:border-primary-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:text-[13px]"
            />
            <div className="mt-2 flex justify-end">
              <Button type="submit" size="sm" disabled={!body || busy}>
                Comment
              </Button>
            </div>
          </form>
        ) : (
          canWrite === false && (
            <p className="text-xs text-muted-foreground">{READ_ONLY}</p>
          )
        )}
      </div>
    </SidePanel>
  );
}
