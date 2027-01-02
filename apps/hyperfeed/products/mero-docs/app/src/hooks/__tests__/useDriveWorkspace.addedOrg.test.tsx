// An organization Docs was added to from Hyperfeed holds no registry yet: its
// owner makes it by opening the workspace, and with no workspace remembered one
// that is in use opens first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { BrowserRouter, MemoryRouter, useLocation } from 'react-router-dom';
import { orgCluster } from '@calimero-apps/connect/testing';
import type { PasskeyProvider } from '@calimero-network/mero-js';
import { OrgAdmin } from '@/calimero/orgs';
import { DriveWorkspaceProvider } from '../useDriveWorkspace';

const PKG = 'com.calimero.mero-drive-docs';
const SOURCE = { package: PKG };
const live = vi.hoisted(() => ({ value: null as unknown }));

vi.mock('@calimero-apps/passkey', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNodeShieldApp: vi.fn(),
  useInstanceRelease: () => false,
}));
vi.mock('@/calimero/session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSession: () => ({
    session: { status: 'signed-in', target: { kind: 'local', nodes: ['http://n'] } },
    source: SOURCE,
  }),
}));
vi.mock('@/calimero/react', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useLive: () => live.value,
}));

let path = '';
function Where() {
  path = useLocation().pathname;
  return null;
}

/** A cluster where Docs was added to `name`, and nobody opened it there yet. */
async function addedTo(name: string) {
  const cluster = orgCluster();
  const { orgId } = await cluster.client.orgs.create({ name });
  await cluster.client.orgs.appTeamsScope({ org: orgId, apps: [{ package: PKG }] });
  const admin = new OrgAdmin(cluster.client, cluster.state.me, () => ({}) as PasskeyProvider, SOURCE);
  live.value = { admin, client: null, accountId: cluster.state.me, events: { online: true, onOnline: () => () => {} } };
  return { cluster, admin, orgId };
}

const open = () =>
  render(
    <MemoryRouter initialEntries={['/app']}>
      <DriveWorkspaceProvider>
        <Where />
      </DriveWorkspaceProvider>
    </MemoryRouter>,
  );

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('an organization Docs was added to', () => {
  it('opens, and its owner makes the registry', async () => {
    const { cluster, orgId } = await addedTo('Acme');
    open();
    await waitFor(() => expect(path).toBe(`/app/${orgId}`));
    await waitFor(() => expect(cluster.org(orgId).metadata).toHaveProperty('registryApp'));
    expect([...cluster.state.apps.values()].filter((a) => a.org === orgId)).toHaveLength(1);
  });

  it('comes after a workspace in use when none is remembered', async () => {
    const { cluster, admin } = await addedTo('Acme');
    const { orgId: used } = await cluster.client.orgs.create({ name: 'Zeta' });
    await admin.finishNamespace(used);
    await admin.createContext({ groupId: used, name: 'Registry' });
    open();
    await waitFor(() => expect(path).toBe(`/app/${used}`));
  });
});

describe('a link that opens a document while the workspaces load', () => {
  it('is not replaced by the start page', async () => {
    const { orgId } = await addedTo('Acme');
    window.history.replaceState(null, '', '/app');
    render(
      <BrowserRouter>
        <DriveWorkspaceProvider>
          <Where />
        </DriveWorkspaceProvider>
      </BrowserRouter>,
    );
    // The address the link moved to (`useOpenAt`), which the page has yet to render.
    const doc = `/app/${orgId}/f/plans/d/launch`;
    window.history.replaceState(null, '', doc);
    // The list has answered, and the start page was chosen from it.
    await waitFor(() => expect(localStorage.length).toBeGreaterThan(0));
    expect(window.location.pathname).toBe(doc);
  });
});
