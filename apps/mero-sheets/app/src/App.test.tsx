// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CalimeroError, type AppInfo, type CalimeroClient, type CalimeroSession } from '@calimero-network/mero-js';
import { EMBED_KEY, FEED_CONNECT_KEY, SessionStore, captureOpenAt, openAtPending, resolveTarget } from '@calimero-apps/connect';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import App from './App';
import { APP, type SessionDeps } from './session';
import { APP_PACKAGE } from './config';
import { capturePlace } from './lib/address';
import { invites, migrateLegacyInvite } from './lib/workspaces';
import { withRoutes } from '@calimero-apps/connect/testing';

/** Hold an invite stored the way an earlier build stored it: it moves into the shared store. */
function hold(legacy: string) {
  localStorage.setItem(`${APP}:pending-invite`, legacy);
  migrateLegacyInvite();
}

// The front door is generated and tested on its own; here it is the door.
// The shared dialog is mero-react's to test: here only what the app hands it and does after.
vi.mock('@calimero-network/mero-react', async (importOriginal) => {
  const { createElement } = await import('react');
  return {
    ...(await importOriginal<object>()),
    CreateWorkspaceDialog: (p: {
      open: boolean;
      defaultSelfName?: string;
      release: unknown;
      labels?: { title?: string };
      onCreated: (w: { orgId: string; name: string; selfName: string }) => void;
    }) =>
      p.open
        ? createElement(
            'div',
            { 'data-testid': 'create-dialog' },
            createElement('h2', { 'data-testid': 'create-title' }, p.labels?.title),
            createElement('p', { 'data-testid': 'create-self' }, p.defaultSelfName),
            createElement('pre', { 'data-testid': 'create-release' }, JSON.stringify(p.release)),
            createElement(
              'button',
              { 'data-testid': 'create-done', onClick: () => p.onCreated({ orgId: 'org-new', name: 'Hyperfeed Sheets', selfName: 'Alice' }) },
              'done',
            ),
          )
        : null,
    InviteDialog: (p: {
      open: boolean;
      org: string;
      teams?: string[];
      linkBase?: string;
      appName?: string;
      uses?: number;
      labels?: { note?: string };
      shareExtra?: (link: string) => ReactNode;
      onClose: () => void;
    }) =>
      p.open
        ? createElement(
            'div',
            null,
            createElement('pre', { 'data-testid': 'invite-dialog' }, JSON.stringify({ org: p.org, teams: p.teams, linkBase: p.linkBase, appName: p.appName, uses: p.uses, note: p.labels?.note })),
            createElement('div', { 'data-testid': 'invite-extra' }, p.shareExtra?.('https://x.test/?org=o#invite=tok')),
          )
        : null,
    AcceptInviteDialog: (p: {
      open: boolean;
      token: string;
      org?: string;
      appName?: string;
      onClose: () => void;
      onError?: (e: unknown) => void;
      onJoined: (j: { org: string }) => void;
    }) =>
      p.open
        ? createElement(
            'div',
            { 'data-testid': 'accept-dialog' },
            createElement('p', { 'data-testid': 'accept-token' }, `${p.token} ${p.appName} ${p.org}`),
            createElement('button', { 'data-testid': 'accept-join', onClick: () => p.onJoined({ org: 'org-1' }) }, 'join'),
            createElement('button', { 'data-testid': 'accept-close', onClick: p.onClose }, 'close'),
            createElement(
              'button',
              { 'data-testid': 'accept-spent', onClick: () => p.onError?.(new CalimeroError(400, 'REJECTED', 'this invite was used up, revoked or never existed')) },
              'spent',
            ),
            createElement(
              'button',
              { 'data-testid': 'accept-lapsed', onClick: () => p.onError?.(new CalimeroError(401, 'UNAUTHORIZED', 'session ended')) },
              'lapsed',
            ),
          )
        : null,
  };
});


// The recalc engine is a wasm module; the screens fall back to the node's
// computed values and plain cell order when it is not there.
vi.mock('./engine/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./engine/engine')>()),
  initEngine: async () => {},
}));

beforeAll(() => {
  window.scrollTo = vi.fn() as never;
  Element.prototype.scrollTo = vi.fn() as never;
  Element.prototype.scrollIntoView = vi.fn() as never;
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as Record<string, unknown>).IntersectionObserver = Observer;
  (globalThis as Record<string, unknown>).ResizeObserver = Observer;
});

beforeEach(() => {
  localStorage.clear();
  invites.drop();
  window.history.replaceState(null, '', '/');
});
afterEach(cleanup);

const ME = 'acct-alice';
const SESSION: CalimeroSession = { accountId: ME, sessionToken: 's', refreshToken: 'r', expiresAt: 9e12 };
const DEV_ENV = { DEV: true, VITE_CALIMERO_BUNDLE: 'bundle-hash' };

const BUDGET: AppInfo = {
  appId: 'sheet-1',
  name: 'Q3 Budget',
  owner: ME,
  org: 'org-1',
  bundle: 'bundle-hash',
  package: null,
  version: null,
  deployment: null,
};

/** What the workbook's views answer: v1's shapes, 64-bit integers as strings. */
const VIEWS: Record<string, unknown> = {
  whoami: ME,
  getProject: { id: 'proj-1', name: 'Q3 Budget', created_at: '1700000000000000000' },
  listSheets: [{ id: 'sheet-a', name: 'Sheet 1', position: 0, created_at: '1700000000000000000', linked_from: '' }],
  getMembers: [{ id: ME, nickname: 'Alice', joined_at: '1', updated_at: '1', account: ME, role: 'owner' }],
};

function fakeClient(
  orgs: Array<{ orgId: string; name: string; role: string }> = [{ orgId: 'org-1', name: 'Team', role: 'owner' }],
  opts: { foreign?: AppInfo[]; sheets?: AppInfo[] } = {},
) {
  let session: CalimeroSession | undefined;
  let apps: AppInfo[] = opts.sheets ?? (orgs.length ? [BUDGET] : []);
  const foreign = opts.foreign ?? [];
  return withRoutes({
    get session() {
      return session;
    },
    useSession: vi.fn((s: CalimeroSession) => {
      session = s;
    }),
    signIn: vi.fn(async () => {
      session = SESSION;
      return SESSION;
    }),
    signUp: vi.fn(async () => {
      session = SESSION;
      return SESSION;
    }),
    signOut: vi.fn(async () => {
      session = undefined;
    }),
    me: vi.fn(async () => ({ orgs })),
    getOrg: vi.fn(
      async (): Promise<Record<string, unknown>> => ({
        name: 'Team',
        members: { [ME]: 'owner' },
        memberMetadata: { [ME]: { name: 'Alice' } },
      }),
    ),
    listApps: vi.fn(async (filter?: { bundle?: string }) =>
      [...apps, ...foreign].filter((a) => !filter?.bundle || a.bundle === filter.bundle),
    ),
    getApp: vi.fn(async (appId: string) => ({ appId, org: 'org-1', grants: [{ kind: 'org' }] })),
    createOrg: vi.fn(async (name: string) => {
      orgs = [...orgs, { orgId: 'org-new', name, role: 'owner' }];
      return 'org-new';
    }),
    setCapabilities: vi.fn(async () => undefined),
    createApp: vi.fn(async (name: string, _source: unknown, opts: { org?: string }) => {
      apps = [...apps, { ...BUDGET, appId: 'sheet-new', name, org: opts.org ?? "" }];
      return 'sheet-new';
    }),
    call: vi.fn(async (_app: string, method: string) => ({ index: 1, result: method === 'createSheet' ? 'sheet-a' : null, events: [] })),
    view: vi.fn(async (_app: string, method: string) => ({ index: 1, result: VIEWS[method] ?? [] })),
    events: vi.fn(async function* () {}),
    presenceStream: vi.fn(async function* () {}),
    publishPresence: vi.fn(async () => undefined),
    listAppTeams: vi.fn(async () => ({ mode: 'standalone', appTeams: [] as { package: string; teamId: string }[] })),
    setMemberMetadata: vi.fn(async (_org: string, _account: string, _meta: unknown): Promise<void> => undefined),
  });
}

function deps(client: ReturnType<typeof fakeClient>): SessionDeps {
  return {
    env: DEV_ENV,
    makeClient: vi.fn(async () => withRoutes(client)),
    passkey: () => ({ create: vi.fn(), get: vi.fn() }),
  };
}

/** The app served as its package: invites name its app team. */
function packageDeps(client: ReturnType<typeof fakeClient>): SessionDeps {
  return { ...deps(client), env: { DEV: true, VITE_CALIMERO_PACKAGE: APP_PACKAGE } };
}

/** A session an earlier visit left behind. */
function remember() {
  const store = new SessionStore(APP, resolveTarget(DEV_ENV));
  store.sync({ session: SESSION } as unknown as CalimeroClient);
}

describe('App', () => {
  it('signs in with a passkey from the front door and lists the workspace’s spreadsheets', async () => {
    const client = fakeClient();
    render(<App deps={deps(client)} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    fireEvent.click(await screen.findByTestId('signin-passkey'));
    await screen.findByText('Q3 Budget');
    expect(client.signIn).toHaveBeenCalled();
    await waitFor(() => expect(client.listApps).toHaveBeenCalledWith({ bundle: 'bundle-hash' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Team');
  });

  it('opens a spreadsheet: reads the workbook with camelCase views on its app instance', async () => {
    remember();
    const client = fakeClient();
    render(<App deps={deps(client)} />);
    fireEvent.click(await screen.findByText('Q3 Budget'));
    await waitFor(() => expect(client.view).toHaveBeenCalledWith('sheet-1', 'listSheets', {}));
    await waitFor(() => expect(client.view).toHaveBeenCalledWith('sheet-1', 'whoami', {}));
    await waitFor(() => expect(client.events).toHaveBeenCalledWith('sheet-1', 2, expect.anything()));
  });

  it('places the node shield in an open spreadsheet beside the live pill, with no floating one', async () => {
    remember();
    render(<App deps={deps(fakeClient())} />);
    fireEvent.click(await screen.findByText('Q3 Budget'));
    const pill = await screen.findByTitle(/^(Live|Offline)$/);
    expect(screen.getAllByTestId('node-shield')).toHaveLength(1);
    expect(pill.parentElement?.contains(screen.getByTestId('node-shield'))).toBe(true);
  });

  it('asks the shared dialog for the workspace of the first spreadsheet, then names it in the contract', async () => {
    remember();
    const client = fakeClient([]);
    render(<App deps={deps(client)} />);
    const name = await screen.findByTestId('field-name');
    fireEvent.change(name, { target: { value: 'Forecast' } });
    await waitFor(() => expect((screen.getByTestId('action-init_project') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('action-init_project'));
    expect((await screen.findByTestId('create-title')).textContent).toBe('Create your workspace');
    expect(client.createApp).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('create-done'));
    await waitFor(() => expect(client.createApp).toHaveBeenCalledWith('Forecast', 'bundle-hash', { org: 'org-new' }));
    expect(client.createOrg).not.toHaveBeenCalled();
    expect(client.setCapabilities).toHaveBeenCalled();
    await waitFor(() => expect(client.call).toHaveBeenCalledWith('sheet-new', 'initProject', { name: 'Forecast' }));
  });

  describe('an org made for another app', () => {
    // The account of the bug: in `overworld`, which holds only a Hyperfeed Blocks world.
    const OVERWORLD = [{ orgId: 'ow', name: 'overworld', role: 'owner' }];
    const BLOCKS: AppInfo = {
      appId: 'blocks-1',
      name: 'overworld',
      owner: ME,
      org: 'ow',
      bundle: 'blocks-bundle',
      package: 'com.calimero.mero-blocks',
      version: null,
      deployment: null,
    };

    it('is not the workspace: none is shown and creating makes a new org', async () => {
      remember();
      const client = fakeClient(OVERWORLD, { foreign: [BLOCKS], sheets: [] });
      render(<App deps={deps(client)} />);
      const name = await screen.findByTestId('field-name');
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Hyperfeed Sheets');
      expect(screen.queryByTestId('connect-org-ow')).toBeNull();
      fireEvent.change(name, { target: { value: 'Forecast' } });
      await waitFor(() => expect((screen.getByTestId('action-init_project') as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByTestId('action-init_project'));
      fireEvent.click(await screen.findByTestId('create-done'));
      await waitFor(() => expect(client.createApp).toHaveBeenCalledWith('Forecast', 'bundle-hash', { org: 'org-new' }));
      expect(client.createApp).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), { org: 'ow' });
    });

    it('is offered under "Connect to an existing organization", and a spreadsheet is created there on choice', async () => {
      remember();
      const client = fakeClient(OVERWORLD, { foreign: [BLOCKS], sheets: [] });
      client.getOrg.mockResolvedValue({ name: 'overworld', members: { [ME]: 'owner' }, memberMetadata: { [ME]: { name: 'Alice' } } });
      render(<App deps={deps(client)} />);
      fireEvent.click(await screen.findByTestId('connect-existing-org'));
      const choice = await screen.findByTestId('connect-org-ow');
      expect(choice.textContent).toContain('Hyperfeed Blocks: overworld');
      fireEvent.click(choice);
      await waitFor(() =>
        expect(client.createApp).toHaveBeenCalledWith('Untitled Spreadsheet', 'bundle-hash', { org: 'ow' }),
      );
      expect(client.createOrg).not.toHaveBeenCalled();
    });

    it('leaves an org that holds spreadsheets listed and resumable', async () => {
      remember();
      const client = fakeClient([...OVERWORLD, { orgId: 'org-1', name: 'Team', role: 'owner' }], {
        foreign: [BLOCKS],
        sheets: [BUDGET],
      });
      render(<App deps={deps(client)} />);
      await screen.findByText('Q3 Budget');
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Team');
    });
  });

  it('asks before redeeming an invitation, then opens the spreadsheet the link names', async () => {
    remember();
    hold(JSON.stringify({ token: 'tok-1', sheet: 'sheet-1' }));
    const client = fakeClient();
    render(<App deps={deps(client)} />);
    expect((await screen.findByTestId('accept-token')).textContent).toMatch(/^tok-1 Hyperfeed Sheets undefined$/);
    fireEvent.click(screen.getByTestId('accept-join'));
    await waitFor(() => expect(client.view).toHaveBeenCalledWith('sheet-1', 'listSheets', {}));
    expect(invites.token()).toBeNull();
  });

  it('"Close" on the join dialog drops the invite and joins nothing', async () => {
    remember();
    hold(JSON.stringify({ token: 'tok-1', sheet: null }));
    render(<App deps={deps(fakeClient())} />);
    fireEvent.click(await screen.findByTestId('accept-close'));
    expect(screen.queryByTestId('accept-dialog')).toBeNull();
    expect(invites.token()).toBeNull();
  });

  it('joining a workspace that has no name for you asks it once, saves it to the workspace, then opens the spreadsheet', async () => {
    remember();
    localStorage.setItem('calimero-names:last', 'Ali');
    hold(JSON.stringify({ token: 'tok-1', sheet: 'sheet-1' }));
    const client = fakeClient();
    // Not in the workspace until the dialog reports the join.
    client.me.mockImplementation(async () => ({ orgs: [] }));
    const meta: Record<string, unknown> = {};
    client.getOrg.mockImplementation(async () => ({ name: 'Team', members: { [ME]: 'member' }, memberMetadata: { ...meta } }));
    client.setMemberMetadata.mockImplementation(async (_org: string, account: string, m: unknown) => {
      meta[account] = m;
    });
    client.view.mockImplementation(async (_app: string, method: string) => ({
      index: 1,
      result: method === 'getMembers' ? [] : (VIEWS[method] ?? []),
    }));
    render(<App deps={deps(client)} />);
    fireEvent.click(await screen.findByTestId('accept-join'));
    client.me.mockImplementation(async () => ({ orgs: [{ orgId: 'org-1', name: 'Team', role: 'member' }] }));
    const field = (await screen.findByTestId('field-nickname')) as HTMLInputElement;
    expect(field.value).toBe('Ali');
    expect(client.view).not.toHaveBeenCalledWith('sheet-1', 'listSheets', {});
    fireEvent.click(screen.getByTestId('action-join'));
    await waitFor(() => expect(client.setMemberMetadata).toHaveBeenCalledWith('org-1', ME, { name: 'Ali' }));
    await waitFor(() => expect(client.view).toHaveBeenCalledWith('sheet-1', 'listSheets', {}));
    // The spreadsheet takes the workspace's name into its roster without asking.
    await waitFor(() => expect(client.call).toHaveBeenCalledWith('sheet-1', 'join', { nickname: 'Ali' }));
    expect(screen.queryByTestId('nickname-modal')).toBeNull();
  });

  it('opening a spreadsheet in a workspace that has your name never asks, and fills the roster silently', async () => {
    remember();
    const client = fakeClient();
    client.view.mockImplementation(async (_app: string, method: string) => ({
      index: 1,
      result: method === 'getMembers' ? [] : (VIEWS[method] ?? []),
    }));
    render(<App deps={deps(client)} />);
    fireEvent.click(await screen.findByText('Q3 Budget'));
    await waitFor(() => expect(client.call).toHaveBeenCalledWith('sheet-1', 'join', { nickname: 'Alice' }));
    expect(screen.queryByTestId('nickname-modal')).toBeNull();
    expect(client.setMemberMetadata).not.toHaveBeenCalled();
  });

  it('signed out with a pending invite, shows the invitation page instead of the front door', async () => {
    hold(JSON.stringify({ token: 'tok-1', sheet: null }));
    render(<App deps={deps(fakeClient())} />);
    const page = await screen.findByTestId('invitation-page');
    expect(page.textContent).toContain("You're invited");
    expect(page.textContent).toContain("You've been invited to join the workspace");
    expect(screen.getByTestId('signin-passkey')).toBeTruthy();
    expect(screen.queryByTestId('hyperfeed-door')).toBeNull();
  });

  it('signing in on the invitation page goes straight to the join prompt, then into the workspace', async () => {
    hold(JSON.stringify({ token: 'tok-1', sheet: 'sheet-1' }));
    const client = fakeClient();
    render(<App deps={deps(client)} />);
    await screen.findByTestId('invitation-page');
    fireEvent.click(screen.getByTestId('signin-passkey'));
    fireEvent.click(await screen.findByTestId('accept-join'));
    await waitFor(() => expect(client.view).toHaveBeenCalledWith('sheet-1', 'listSheets', {}));
    expect(screen.queryByTestId('invitation-page')).toBeNull();
  });

  it('an invited newcomer creates the account and joins in one click, and lands in the spreadsheet', async () => {
    hold(JSON.stringify({ token: 'tok-1', sheet: 'sheet-1', org: 'org-1' }));
    const client = fakeClient();
    render(<App deps={deps(client)} />);
    const create = await screen.findByTestId('signup-passkey');
    expect(create.textContent).toBe('Create your account and join the workspace');
    fireEvent.click(create);
    fireEvent.click(await screen.findByTestId('signup-create'));
    await waitFor(() => expect(client.signUp).toHaveBeenCalledWith(expect.anything(), '', { invite: 'tok-1' }));
    await waitFor(() => expect(client.view).toHaveBeenCalledWith('sheet-1', 'listSheets', {}));
    expect(client.signIn).not.toHaveBeenCalled();
    expect(screen.queryByTestId('accept-dialog')).toBeNull();
    expect(screen.queryByTestId('invitation-page')).toBeNull();
    expect(invites.token()).toBeNull();
  });

  it('"Not now" on the invitation page shows the front door and keeps the token', async () => {
    hold(JSON.stringify({ token: 'tok-1', sheet: null }));
    render(<App deps={deps(fakeClient())} />);
    fireEvent.click(await screen.findByTestId('invitation-not-now'));
    await screen.findByTestId('hyperfeed-door');
    expect(screen.queryByTestId('invitation-page')).toBeNull();
    expect(invites.token()).not.toBeNull();
  });

  it("hands the link's workspace to the dialog, which tells a member without spending the invite", async () => {
    remember();
    hold(JSON.stringify({ token: 'tok-1', sheet: null, org: 'org-1' }));
    render(<App deps={deps(fakeClient())} />);
    expect((await screen.findByTestId('accept-token')).textContent).toBe('tok-1 Hyperfeed Sheets org-1');
  });

  it('a member who continues drops the invite and opens the workspace', async () => {
    remember();
    hold(JSON.stringify({ token: 'tok-1', sheet: 'sheet-1', org: 'org-1' }));
    const client = fakeClient();
    render(<App deps={deps(client)} />);
    fireEvent.click(await screen.findByTestId('accept-join'));
    await waitFor(() => expect(client.view).toHaveBeenCalledWith('sheet-1', 'listSheets', {}));
    expect(invites.token()).toBeNull();
  });

  it('a spent invite is dropped from storage but stays on screen until Close', async () => {
    remember();
    hold(JSON.stringify({ token: 'tok-1', sheet: null }));
    render(<App deps={deps(fakeClient())} />);
    fireEvent.click(await screen.findByTestId('accept-spent'));
    expect(invites.token()).toBeNull();
    expect(screen.getByTestId('accept-dialog')).toBeTruthy();
    fireEvent.click(screen.getByTestId('accept-close'));
    await waitFor(() => expect(screen.queryByTestId('accept-dialog')).toBeNull());
  });

  it('keeps the invite when the failure is a lapsed session, not the invite', async () => {
    remember();
    hold(JSON.stringify({ token: 'tok-1', sheet: null }));
    render(<App deps={deps(fakeClient())} />);
    fireEvent.click(await screen.findByTestId('accept-lapsed'));
    expect(invites.token()).toBe('tok-1');
  });

  it('takes an invitation link off the address bar before the first render', async () => {
    const { captureInvite, pendingInvite } = await import('./lib/workspaces');
    window.history.replaceState(null, '', '/?invite=tok-2&sheet=sheet-9');
    captureInvite();
    expect(pendingInvite()).toEqual({ token: 'tok-2', sheet: 'sheet-9', org: null });
    expect(window.location.search).toBe('');
  });

  it('takes an invitation link the shared dialog made (token in the fragment) off the address bar', async () => {
    const { captureInvite, pendingInvite } = await import('./lib/workspaces');
    window.history.replaceState(null, '', '/?org=org-3&sheet=sheet-9#invite=tok-3');
    captureInvite();
    expect(pendingInvite()).toEqual({ token: 'tok-3', sheet: 'sheet-9', org: 'org-3' });
    expect(window.location.search + window.location.hash).toBe('');
  });

  it('Invite opens the shared dialog for this workspace, naming the app team and a link to the open spreadsheet', async () => {
    remember();
    const client = fakeClient();
    client.listAppTeams.mockImplementation(async () => ({ mode: 'standalone', appTeams: [{ package: APP_PACKAGE, teamId: 'team-1' }] }));
    render(<App deps={packageDeps(client)} />);
    fireEvent.click(await screen.findByText('Q3 Budget'));
    fireEvent.click(await screen.findByLabelText('Invite collaborators'));
    const shown = JSON.parse((await screen.findByTestId('invite-dialog')).textContent ?? '');
    expect(shown).toMatchObject({ org: 'org-1', teams: ['team-1'], appName: 'Hyperfeed Sheets', uses: 1 });
    expect(shown.note).toBeUndefined();
    expect(screen.getByTestId('invite-extra').querySelector('svg')).not.toBeNull();
    expect(new URL(shown.linkBase).searchParams.get('sheet')).toBe('sheet-1');
  });

  it('a shared org adds the app-only note to the invite', async () => {
    remember();
    const client = fakeClient();
    client.listAppTeams.mockImplementation(async () => ({ mode: 'shared', appTeams: [{ package: APP_PACKAGE, teamId: 'team-1' }] }));
    render(<App deps={packageDeps(client)} />);
    fireEvent.click(await screen.findByText('Q3 Budget'));
    fireEvent.click(await screen.findByLabelText('Invite collaborators'));
    const shown = JSON.parse((await screen.findByTestId('invite-dialog')).textContent ?? '');
    expect(shown.note).toBe("Invites to Hyperfeed Sheets only: this organization's other apps are managed in Calimero Home.");
  });

  it('an org with app teams but none for this app: Invite says so and opens no dialog', async () => {
    remember();
    const client = fakeClient();
    client.listAppTeams.mockImplementation(async () => ({ mode: 'shared', appTeams: [{ package: 'com.calimero.other', teamId: 'team-9' }] }));
    render(<App deps={packageDeps(client)} />);
    fireEvent.click(await screen.findByText('Q3 Budget'));
    fireEvent.click(await screen.findByLabelText('Invite collaborators'));
    expect((await screen.findByTestId('toast-invite-error')).textContent).toMatch(/not set up/);
    expect(screen.queryByTestId('invite-dialog')).toBeNull();
  });
});

/** Hyperfeed's page, which opened this one to connect a feed in `org-1`. */
function hyperfeedOpened() {
  const origin = 'http://feed.test';
  vi.stubEnv('VITE_CALIMERO_APP_ORIGINS', JSON.stringify({ 'com.calimero.hyperfeed': origin }));
  const offer = { type: 'calimero:feed-offer', feed: 'feed-1', code: 'code', org: 'org-1', account: ME };
  const opener = {
    postMessage: vi.fn(
      ({ type }: { type: string }) =>
        type === 'calimero:feed-hello' &&
        window.dispatchEvent(new MessageEvent('message', { origin, source: opener as never, data: offer })),
    ),
  };
  Object.defineProperty(window, 'opener', { configurable: true, value: opener });
  sessionStorage.setItem(FEED_CONNECT_KEY, '1');
}

describe('Hyperfeed', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    Object.defineProperty(window, 'opener', { configurable: true, value: null });
    sessionStorage.clear();
    localStorage.clear();
  });

  it('connects the spreadsheets of the feed’s organization by itself when Hyperfeed opened the tab', async () => {
    remember();
    hyperfeedOpened();
    const client = fakeClient([{ orgId: 'org-1', name: 'Team', role: 'owner' }], {
      sheets: [BUDGET, { ...BUDGET, appId: 'sheet-2', org: 'org-2', name: 'Elsewhere' }],
    });
    render(<App deps={deps(client)} />);
    await waitFor(
      () =>
        expect(client.call.mock.calls.filter(([, method]) => method === 'connectFeed')).toEqual([
      ['sheet-1', 'connectFeed', { feed: 'feed-1', code: 'code', name: 'Q3 Budget', team: null }],
    ]),
      { timeout: 5_000 },
    );
  });

  it('connects a new spreadsheet to the feed the others use, and disconnects them all', async () => {
    remember();
    const client = fakeClient([{ orgId: 'org-1', name: 'Team', role: 'owner' }], {
      sheets: [BUDGET, { ...BUDGET, appId: 'sheet-2', name: 'New one' }],
    });
    const link = { feed: 'feed-1', code: 'code', until: '9000000000000' };
    client.view.mockImplementation(async (app: string, method: string) => ({
      index: 1,
      result: method === 'myFeed' ? (app === 'sheet-1' ? link : (null as unknown as object)) : (VIEWS[method] ?? []),
    }));
    const calls = (name: string) => client.call.mock.calls.filter(([, method]) => method === name).map(([app]) => app);
    render(<App deps={deps(client)} />);
    await waitFor(() => expect(calls('connectFeed')).toEqual(['sheet-2']));
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(screen.queryByTestId('feed-setting')).toBeNull());
    expect(calls('disconnectFeed').sort()).toEqual(['sheet-1', 'sheet-2']);
  });
});

describe('a place Hyperfeed opens', () => {
  const SHEETS = [
    { id: 'sheet-a', name: 'Sheet 1', position: 0, created_at: '1', linked_from: '' },
    { id: 'sheet-b', name: 'Costs', position: 1, created_at: '1', linked_from: '' },
  ];
  const COMMENT = {
    id: 'cmt-1', sheet_id: 'sheet-b', row_id: '2', col_id: '1', author: 'acct-bob', text: 'Is this right?',
    mentions: [], parent: '', created_at: '1', updated_at: '1', resolved: false,
  };
  const CELL = {
    sheet_id: 'sheet-b', row_id: '0', col_id: '0', raw_value: 'Rent', computed_value: 'Rent', format: '',
    last_editor: ME, last_edited_at: '1',
  };
  /** The page at `?open=…`, as `index.tsx` starts it, for someone in two organizations. */
  function openedAt(app: string, item: string) {
    window.history.replaceState(null, '', `/?${new URLSearchParams({ open: app, item })}`);
    captureOpenAt();
    const client = fakeClient(
      [{ orgId: 'org-1', name: 'Team', role: 'owner' }, { orgId: 'org-2', name: 'Other', role: 'member' }],
      { sheets: [BUDGET, { ...BUDGET, appId: 'sheet-2', org: 'org-2', name: 'Elsewhere' }] },
    );
    client.view.mockImplementation(async (_app: string, method: string) => ({
      index: 1,
      result: method === 'listSheets' ? SHEETS : method === 'getComments' ? [COMMENT] : (VIEWS[method] ?? []),
    }));
    return client;
  }
  /** Behind the whole boot chain, which is slow on a busy machine. */
  const BOOT = { timeout: 10_000 };
  const activeTab = () => screen.getByRole('tab', { selected: true }).textContent;

  it('opens the comment’s cell, on its sheet, with the thread', async () => {
    remember();
    render(<App deps={deps(openedAt('sheet-2', 'sheet-b:2:1'))} />);
    expect(await screen.findByText('Is this right?', {}, BOOT)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cell B3' }).getAttribute('aria-pressed')).toBe('true');
    expect(activeTab()).toContain('Costs');
    expect(openAtPending()).toBeNull();
  }, 20_000);

  it('does so after signing in too', async () => {
    render(<App deps={deps(openedAt('sheet-2', 'sheet-b:2:1'))} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    fireEvent.click(await screen.findByTestId('signin-passkey'));
    expect(await screen.findByText('Is this right?', {}, BOOT)).toBeTruthy();
  }, 20_000);

  it('opens an alert’s sheet, with no comments to show', async () => {
    remember();
    render(<App deps={deps(openedAt('sheet-2', 'sheet-b'))} />);
    await waitFor(() => expect(activeTab()).toContain('Costs'), BOOT);
    expect(openAtPending()).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Comments' })).toBeNull();
  }, 20_000);

  /** The page at a sheet's own address, likewise. */
  function openedOn(address: string) {
    const client = openedAt('', '');
    window.history.replaceState(null, '', address);
    capturePlace();
    return client;
  }
  const here = () => window.location.pathname + window.location.search;

  it('keeps the address of the open sheet in the address bar, without a step to go back through', async () => {
    remember();
    const steps = window.history.length;
    render(<App deps={deps(openedAt('sheet-2', 'sheet-b'))} />);
    await waitFor(() => expect(here()).toBe('/mero-sheets/sheet-2/sheet-b'), BOOT);
    fireEvent.click(screen.getByRole('tab', { name: /Sheet 1/ }));
    await waitFor(() => expect(here()).toBe('/mero-sheets/sheet-2/sheet-a'));
    expect(window.history.length).toBe(steps);
  }, 20_000);

  it('opens a copied address at its sheet and cells, after signing in too', async () => {
    const address = '/mero-sheets/sheet-2/sheet-b?range=B2:C3';
    render(<App deps={deps(openedOn(address))} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    fireEvent.click(await screen.findByTestId('signin-passkey'));
    await waitFor(() => expect(activeTab()).toContain('Costs'), BOOT);
    // It follows the sheet and the selection, so it stays only where both are what it named.
    await new Promise((r) => setTimeout(r, 400));
    expect(here()).toBe(address);
  }, 20_000);

  it('goes to the sheet, and says so, when the address names no cells of it', async () => {
    remember();
    render(<App deps={deps(openedOn('/mero-sheets/sheet-2/sheet-b?range=ZZZ0'))} />);
    expect((await screen.findByText(/names cells that are not in this sheet/, {}, BOOT))).toBeTruthy();
    expect(activeTab()).toContain('Costs');
    await waitFor(() => expect(here()).toBe('/mero-sheets/sheet-2/sheet-b'));
  }, 20_000);

  it('sends what the address names, once, to the document that opened it there', async () => {
    remember();
    sessionStorage.setItem(EMBED_KEY, '1');
    const DOCS = 'http://docs.test';
    vi.stubEnv('VITE_CALIMERO_APP_ORIGINS', JSON.stringify({ 'com.calimero.mero-drive-docs': DOCS }));
    const opener = { postMessage: vi.fn() };
    Object.defineProperty(window, 'opener', { configurable: true, value: opener });
    vi.spyOn(window, 'close').mockImplementation(() => {});
    const client = openedOn('/mero-sheets/sheet-2/sheet-b');
    const answered = client.view.getMockImplementation()!;
    // Only the sheet the address names holds anything: what the page passes on its way there is no answer.
    client.view.mockImplementation(async (app: string, method: string) =>
      method === 'getAllCells' ? { index: 1, result: [CELL] } : answered(app, method),
    );
    const offer = { docs: 'docs-1', embed: 'embed-1', org: 'org-2', document: 'Plan', at: 'sheet-2/sheet-b/' };
    render(<App deps={deps(client)} />);
    await waitFor(() => expect(opener.postMessage).toHaveBeenCalled(), BOOT);
    window.dispatchEvent(new MessageEvent('message', {
      origin: DOCS, source: opener as never, data: { type: 'calimero:embed-offer', ...offer },
    }));
    const said = () => opener.postMessage.mock.calls.map(([m]) => m).filter((m) => m.type === 'calimero:embed-done');
    await waitFor(() => expect(said()).toEqual([{ type: 'calimero:embed-done', name: 'Elsewhere: Costs' }]), BOOT);
    expect(client.call.mock.calls.filter(([, method]) => method === 'publishEmbed')).toEqual([
      ['sheet-2', 'publishEmbed', expect.objectContaining({ sheetId: 'sheet-b', topRowId: '0', bottomRowId: '0', docs: 'docs-1', embed: 'embed-1' })],
    ]);
    Object.defineProperty(window, 'opener', { configurable: true, value: null });
    vi.unstubAllEnvs();
  }, 20_000);

  it('sends nothing of a sheet whose address was opened as if by a document, with no document there', async () => {
    remember();
    sessionStorage.setItem(EMBED_KEY, '1');
    const client = openedOn('/mero-sheets/sheet-2/sheet-b?range=A1:B2');
    render(<App deps={deps(client)} />);
    await waitFor(() => expect(activeTab()).toContain('Costs'), BOOT);
    expect(await screen.findByText(/Hyperfeed Docs did not answer/, {}, BOOT)).toBeTruthy();
    expect(client.call).not.toHaveBeenCalledWith(expect.anything(), 'publishEmbed', expect.anything());
    sessionStorage.clear();
  }, 20_000);

  it('says so on the list of spreadsheets when the person does not reach it', async () => {
    remember();
    render(<App deps={deps(openedAt('gone', 'sheet-b'))} />);
    expect((await screen.findByTestId('toast-consent', {}, BOOT)).textContent).toMatch(/you may not have access/);
    expect(await screen.findByText('Q3 Budget')).toBeTruthy();
    expect(openAtPending()).toBeNull();
  }, 20_000);
});
