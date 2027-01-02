// Deleting a conversation: asked first, called until the desk says it is done (a long one goes
// in steps), then back to the list.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '@calimero-network/mero-design';

import InboxPage from './InboxPage';
import { DeskProvider } from '../../desk/DeskProvider';
import type { AgentBackend } from '../../shared/backend';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const conversation = {
  id: '7', kind: 'chat', subject: 'Hello', status: 'open', priority: 'normal', assignee: null, requester: 'a'.repeat(64),
  requesterName: 'The Boss', requesterEmail: '', verified: false, tags: [], createdAt: '1', updatedAt: '1', firstResponseAt: '0', dueAt: '0',
  breached: false, messages: '1', lastFrom: 'customer', preview: 'Hello', rating: '0', ratingComment: '',
};
const settings = { macros: {}, available: [], me: 'ada', admin: true, names: { ada: 'Ada' } };

function open() {
  let steps = 0;
  let gone = false;
  const call = vi.fn(async (method: string) => (method === 'deleteConversation' ? { done: (gone = ++steps === 3) } : null));
  const view = async (method: string) => {
    if (method === 'settings') return settings;
    if (method === 'inbox') return { conversations: gone ? [] : [conversation], next: null, counts: { open: gone ? 0 : 1, pending: 0, solved: 0, closed: 0 } };
    if (method === 'conversation') {
      if (gone) throw new Error('NoSuchConversation');
      return { conversation, messages: [], typing: [] };
    }
    if (method === 'customer') return [{ key: conversation.requester, name: 'The Boss', email: '', userId: null, verified: false, firstSeen: '1', lastSeen: '1' }, []];
    return [];
  };
  const be = {
    mode: 'cluster', me: 'ada', desk: 'desk-1', view, call,
    orgNames: async () => ({}), setOrgName: async () => {}, publicLinks: async () => [], egress: async () => ({ on: true }),
    presence: { publish: async () => {}, stream: () => () => {} },
    events: () => () => {},
  } as unknown as AgentBackend;
  render(
    <MemoryRouter initialEntries={['/app/inbox/open/7']}>
      <ToastProvider>
        <DeskProvider be={be} deskName="Support">
          <Routes>
            <Route element={<Outlet context={{ devAccounts: null, workspace: null, openNewTicket: () => {}, openInvite: null }} />}>
              <Route path="/app/inbox/:view" element={<InboxPage />} />
              <Route path="/app/inbox/:view/:id" element={<InboxPage />} />
            </Route>
          </Routes>
        </DeskProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
  return call;
}

it('deletes a conversation once the agent confirms, and leaves it', async () => {
  const call = open();
  const button = await screen.findByTestId('delete-conversation');
  // Unsigned details are shown as the visitor's word.
  expect((await screen.findByText(/as the visitor gave them/)).textContent).toContain('not verified');

  const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(button);
  expect(call).not.toHaveBeenCalled();

  ask.mockReturnValue(true);
  fireEvent.click(button);
  await screen.findByText('No conversations yet');
  await waitFor(() => expect(screen.queryByText('This conversation is not here')).toBeNull());
  expect(screen.queryByTestId('conversation')).toBeNull();
  expect(call.mock.calls.filter(([m]) => m === 'deleteConversation')).toHaveLength(3);
});
