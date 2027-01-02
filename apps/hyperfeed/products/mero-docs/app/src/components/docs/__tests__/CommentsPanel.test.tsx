// The comments of the open document, over the real hook and a fake folder.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CalimeroError } from '@calimero-network/mero-js';
import { useDocComments } from '@/hooks/useDocComments';
import type { MeroDocsClient } from '@/lib/docsApi';
import { CommentsPanel } from '../CommentsPanel';

let deliver: (event: unknown) => void = () => {};
vi.mock('@/calimero/react', () => ({
  useSubscription: (_ids: string[], handler: (event: unknown) => void) => {
    deliver = handler;
  },
}));
vi.mock('@/hooks/useStreamReconnect', () => ({ useStreamReconnect: () => {} }));
vi.mock('@/hooks/useMemberName', () => ({
  useMemberName: (_ws: string, id: string) => ({ name: id === 'bob' ? 'Bob' : 'Alice', settled: true }),
}));
vi.mock('@/components/ui/confirm-dialog', () => ({ useConfirm: () => async () => true }));

const MINUTE = 60_000;
let rows: { id: string; author: string; docId: string; body: string; createdAt: string }[] = [];
// A second past the minute: on the exact minute, rounding can read as one less.
const say = (id: string, author: string, body: string, ago: number) => ({
  id, author, docId: 'doc-1', body, createdAt: String(Date.now() - ago * MINUTE - 1000),
});
const client = {
  listComments: vi.fn(async (_args: { docId: string }) => rows),
  addComment: vi.fn(async ({ body }: { docId: string; body: string }) => {
    rows = [...rows, say('a-new', 'alice', body, 0)];
    return 'a-new';
  }),
  deleteComment: vi.fn(async ({ id }: { id: string }) => {
    rows = rows.filter((r) => r.id !== id);
    return null;
  }),
};

function Panel({ canWrite = true }: { canWrite?: boolean }) {
  const comments = useDocComments(client as unknown as MeroDocsClient, 'docs-eng', 'doc-1');
  return (
    <CommentsPanel comments={comments} namespaceId="ws" selfId="alice" canWrite={canWrite} sheet={false} onClose={() => {}} />
  );
}
const shown = () => screen.queryAllByRole('listitem').map((li) => li.textContent);
const event = (kind: string) => ({
  contextId: 'docs-eng', type: 'StateMutation', data: { events: [{ kind, data: { id: 'x' } }] },
});

beforeEach(() => {
  vi.clearAllMocks();
  rows = [say('b', 'bob', 'Later', 2), say('c', 'alice', 'First', 5)];
});

describe('CommentsPanel', () => {
  it('lists who said what and when, newest last', async () => {
    render(<Panel />);
    await screen.findByText('Later');
    expect(shown()).toEqual(['Alice(you)5 min agoFirst', 'Bob2 min agoLater']);
    expect(client.listComments).toHaveBeenCalledWith({ docId: 'doc-1' });
  });

  it('posts a comment, then clears the field', async () => {
    render(<Panel />);
    const field = await screen.findByLabelText('Write a comment');
    const post = screen.getByRole('button', { name: 'Comment' }) as HTMLButtonElement;
    fireEvent.change(field, { target: { value: '  ' } });
    expect(post.disabled).toBe(true);
    fireEvent.change(field, { target: { value: ' Looks good ' } });
    fireEvent.click(post);
    await screen.findByText('Looks good');
    expect(client.addComment).toHaveBeenCalledWith({ docId: 'doc-1', body: 'Looks good' });
    // The list is re-read before the field clears.
    await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(''));
  });

  it('keeps what was typed when it is not posted, and says why', async () => {
    client.addComment.mockRejectedValueOnce(new Error('offline'));
    render(<Panel />);
    const field = await screen.findByLabelText('Write a comment');
    fireEvent.change(field, { target: { value: 'Looks good' } });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't post the comment. Try again.");
    expect((field as HTMLTextAreaElement).value).toBe('Looks good');
    client.addComment.mockRejectedValueOnce(new CalimeroError(403, 'FORBIDDEN', 'read only'));
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/not comment on it/));
  });

  it('deletes your own only', async () => {
    render(<Panel />);
    await screen.findByText('First');
    const buttons = screen.getAllByRole('button', { name: 'Delete comment' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    await waitFor(() => expect(shown()).toEqual(['Bob2 min agoLater']));
    expect(client.deleteComment).toHaveBeenCalledWith({ id: 'c' });
  });

  it('shows a reader the comments, with nothing to write or delete', async () => {
    render(<Panel canWrite={false} />);
    await screen.findByText('First');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete comment' })).toBeNull();
    expect(screen.getByText('You can read this document but not comment on it.')).toBeTruthy();
  });

  it("follows other people's comments, and does not re-read as they type", async () => {
    render(<Panel />);
    await screen.findByText('First');
    act(() => deliver(event('TextChanged')));
    expect(client.listComments).toHaveBeenCalledTimes(1);
    rows = [...rows, say('d', 'bob', 'Just in', 0)];
    act(() => deliver(event('CommentAdded')));
    await screen.findByText('Just in');
    rows = [];
    act(() => deliver(event('CommentDeleted')));
    await screen.findByText('No comments yet');
  });

  it('offers to try again when the comments cannot be read', async () => {
    client.listComments.mockRejectedValueOnce(new Error('offline'));
    render(<Panel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText('First');
    expect(screen.queryByText("Couldn't load the comments.")).toBeNull();
  });
});
