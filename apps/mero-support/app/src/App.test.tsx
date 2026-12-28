import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type CalimeroSession } from '@calimero-network/mero-js';
import { withRoutes } from '@calimero-apps/connect/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import App from './App';
import type { SessionDeps } from './session';
import { APP_PACKAGE } from './config';

const door = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@calimero-apps/passkey', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@calimero-apps/passkey')>();
  return {
    ...actual,
    HyperfeedDoor: (props: Record<string, unknown>) => {
      door.props = props;
      return <button onClick={props.onSignIn as () => void}>the front door</button>;
    },
  };
});
vi.mock('./pages/landing/LandingPage', () => ({
  default: ({ onConnect }: { onConnect: () => void }) => <button onClick={onConnect}>landing sign in</button>,
}));
vi.mock('./pages/app/console', () => ({ ClusterConsole: () => <p>the console</p>, DevConsole: () => null }));

const SESSION: CalimeroSession = { accountId: 'acct-ada', sessionToken: 's', refreshToken: 'r', expiresAt: 9e12 };

function deps(): SessionDeps {
  let session: CalimeroSession | undefined;
  const client = withRoutes({
    nodes: [],
    get session() {
      return session;
    },
    useSession: vi.fn((s: CalimeroSession) => {
      session = s;
    }),
    signIn: vi.fn(async () => (session = SESSION)),
    me: vi.fn(async () => ({ accountId: 'acct-ada', orgs: [] })),
    listApps: vi.fn(async () => []),
  });
  return { env: { DEV: true, VITE_CALIMERO_BUNDLE: 'b' }, makeClient: async () => client, passkey: () => ({}) as never };
}

const at = (path: string) => {
  window.history.replaceState(null, '', path);
  render(<App deps={deps()} />);
};

describe('signed out', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    door.props = null;
  });
  afterEach(cleanup);

  it('keeps the landing page at /, and goes to Hyperfeed only from its sign-in', async () => {
    at('/');
    fireEvent.click(await screen.findByText('landing sign in'));
    await screen.findByText('the front door');
    expect(door.props).toMatchObject({ name: 'Support', package: APP_PACKAGE, at: '/app' });
  });

  it('sends a console link to Hyperfeed, to come back to the same page', async () => {
    at('/app/inbox/open/12?app=desk#embed');
    await screen.findByText('the front door');
    expect(door.props).toMatchObject({ status: 'signed-out', at: '/app/inbox/open/12?app=desk#embed' });
    expect(screen.queryByText('the console')).toBeNull();
  });

  it('signs in here where the cluster has no Hyperfeed', async () => {
    at('/login');
    fireEvent.click(await screen.findByText('the front door'));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
  });
});
