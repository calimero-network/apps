import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ToastProvider } from '@calimero-network/mero-design';

import { DeskProvider, useDesk } from './DeskProvider';
import { presenceHex } from '../shared/util';
import type { AgentBackend, PresenceEntry } from '../shared/backend';
import type { DeskSettings } from './types';

afterEach(() => {
  vi.useRealTimers();
});

const SETTINGS: DeskSettings = {
  widget: { title: '', greeting: '', color: '#2f6fdb' } as DeskSettings['widget'],
  sla: {} as DeskSettings['sla'],
  hours: {} as DeskSettings['hours'],
  identityVerification: false,
  macros: {},
  available: [],
  me: 'sam',
  admin: true,
  names: { sam: 'Sam' },
  storage: { files: '0', maxFiles: '10000', bytes: '0', maxBytes: '5368709120' },
};

/** A desk whose organization names `dee` only once `named` is set, and a presence stream the test drives. */
function fakeDesk() {
  const state = { named: false, push: (_: PresenceEntry) => {}, orgReads: 0, agentReads: 0 };
  const be = {
    mode: 'cluster',
    me: 'sam',
    desk: 'desk-1',
    use() {},
    view: async (method: string) => (method === 'settings' ? SETTINGS : { counts: {}, items: [] }),
    call: async () => null,
    upload: async () => '',
    file: async () => new Blob(),
    egress: async () => ({ on: true }),
    orgNames: async () => {
      state.orgReads++;
      return state.named ? { sam: 'Sam', dee: 'Dee' } : { sam: 'Sam' };
    },
    setOrgName: async () => {},
    presence: {
      publish: async () => {},
      stream(on: (kind: 'snapshot' | 'presence', data: PresenceEntry[] | PresenceEntry) => void) {
        on('snapshot', []);
        state.push = (e) => on('presence', e);
        return () => {};
      },
    },
    events: () => () => {},
    createPublicLink: async () => '',
  } as unknown as AgentBackend;
  return { be, state };
}

function Here() {
  const { here, nameOf } = useDesk();
  return <p data-testid="here">{[...here.keys()].map(nameOf).join(',')}</p>;
}

// An invited agent opens a conversation before they give their name (the console asks it once
// they are in), then names themselves and stays put: presence repeats nothing, yet the other
// consoles must learn the name. They showed the account id for good.
it('learns the name of an agent who names themselves after they appeared', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { be, state } = fakeDesk();
  const onAgentsChanged = vi.fn();
  render(
    <ToastProvider>
      <DeskProvider be={be} deskName="Support" onAgentsChanged={onAgentsChanged}>
        <Here />
      </DeskProvider>
    </ToastProvider>,
  );
  await screen.findByTestId('here');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
  await act(async () => {
    state.push({ account: 'dee', state: presenceHex({ conv: '1', writing: null }) });
    await vi.advanceTimersByTimeAsync(50);
  });
  expect(screen.getByTestId('here').textContent).not.toContain('Dee');

  state.named = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_500);
  });
  expect(screen.getByTestId('here').textContent).toBe('Dee');
  // The caller re-read the organization's agents too (the sidebar's count).
  expect(onAgentsChanged).toHaveBeenCalled();

  // Named: no more polling.
  const reads = state.orgReads;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(state.orgReads).toBe(reads);
});
