// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import LinksPanel from './LinksPanel';

const link = (id: string, canRevoke: boolean) => ({ id, name: `Range ${id}`, where: 'Budget!A1:B2', by: 'you', canRevoke });
const props = () => ({
  selection: null, shown: 'A1:B2', workbooks: [], outgoing: [], incoming: [], copied: [link('a', true), link('b', false)], canEdit: true,
  onPublish: vi.fn(), onPush: vi.fn(), onUnpublish: vi.fn(), onUnlink: vi.fn(), onClose: vi.fn(),
  onCopyLink: vi.fn().mockResolvedValue(undefined), onRevoke: vi.fn().mockResolvedValue(undefined),
});
afterEach(cleanup);

describe('LinksPanel, links for documents', () => {
  it('says who will see the range, and copies its link', async () => {
    const p = props();
    render(<LinksPanel {...p} />);
    expect(screen.getByText(/everyone who can open that document sees it/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('action-copy-link'));
    expect(await screen.findByText(/Link copied/)).toBeTruthy();
    expect(p.onCopyLink).toHaveBeenCalledOnce();
  });

  it('offers to revoke only the links this account may', async () => {
    const p = props();
    render(<LinksPanel {...p} />);
    expect(screen.getAllByTestId('item-EmbedLink')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText(/no longer show it/)).toBeTruthy();
    expect(p.onRevoke).toHaveBeenCalledWith('a');
  });

  it('copies nothing for someone who only views, or with nothing to show', () => {
    const { rerender } = render(<LinksPanel {...props()} canEdit={false} />);
    expect(screen.queryByTestId('action-copy-link')).toBeNull();
    rerender(<LinksPanel {...props()} shown={null} />);
    expect(screen.queryByTestId('action-copy-link')).toBeNull();
  });
});
