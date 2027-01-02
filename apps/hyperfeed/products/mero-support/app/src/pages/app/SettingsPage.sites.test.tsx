// Settings' "Websites that show the widget": the desk's list for its package's frame
// (`PUT /apps/{app}/embed-sites`), checked as the node checks it before it is sent, the node's
// refusals as the owner should read them, and the embed code that follows the list
// (shared/embedSites.ts has the rules; this is the screen).

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@calimero-network/mero-design';

import SettingsPage from './SettingsPage';
import { DeskProvider } from '../../desk/DeskProvider';
import type { AgentBackend } from '../../shared/backend';
import type { EmbedSites } from '../../shared/embedSites';
import type { DeskSettings } from '../../desk/types';

const SETTINGS: DeskSettings = {
  widget: { title: 'Support', greeting: 'Hi', offlineMessage: '', color: '#2f6fdb', requireEmail: false },
  sla: { urgent: 15, high: 60, normal: 480, low: 1440 },
  hours: { enabled: false, utcOffsetMinutes: 0, windows: [] },
  identityVerification: false,
  macros: {},
  available: [],
  me: 'ada',
  admin: true,
  names: { ada: 'Ada' },
} as unknown as DeskSettings;

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const refusal = (status: number, code: string, message = code) => Object.assign(new Error(message), { status, code });

/** A desk whose list reads `read` and whose `PUT` does `put`. */
function desk(read: () => Promise<EmbedSites>, put: (sites: string[]) => Promise<EmbedSites> = async (sites) => ({ sites, allowEmbedding: true })) {
  const setEmbedSites = vi.fn(put);
  const be = {
    mode: 'cluster',
    me: 'ada',
    desk: 'desk-1',
    use() {},
    view: async (method: string) => (method === 'settings' ? SETTINGS : { counts: {}, items: [] }),
    call: async () => null,
    upload: async () => '',
    file: async () => new Blob(),
    egress: async () => ({ on: true }),
    orgNames: async () => ({}),
    setOrgName: async () => {},
    presence: { publish: async () => {}, stream: () => () => {} },
    events: () => () => {},
    createPublicLink: async () => 'TOKEN',
    publicLinks: async () => [],
    allowLinkUploads: async () => {},
    embedSites: vi.fn(read),
    setEmbedSites,
  } as unknown as AgentBackend;
  render(
    <MemoryRouter>
      <ToastProvider>
        <DeskProvider be={be} deskName="Support">
          <SettingsPage />
        </DeskProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
  return { setEmbedSites };
}

const field = async () => (await screen.findByLabelText('Websites that show the widget')) as HTMLTextAreaElement;
const save = () => fireEvent.click(screen.getByTestId('save-sites'));

it('lists the websites and saves the list as the node takes it', async () => {
  const { setEmbedSites } = desk(async () => ({ sites: ['https://shop.example.com'], allowEmbedding: true }));
  const f = await field();
  await vi.waitFor(() => expect(f.value).toBe('https://shop.example.com'));
  fireEvent.change(await field(), { target: { value: 'https://shop.example.com\n  https://*.Acme.example/ \n' } });
  save();
  await vi.waitFor(() => expect(setEmbedSites).toHaveBeenCalledWith(['https://shop.example.com', 'https://*.acme.example']));
  expect(screen.queryByTestId('sites-note')).toBeNull();
});

it.each([
  ['http://shop.example.com', /https:\/\//],
  ['*', /https:\/\//],
  ['https://shop.example.com:8443', /no port or path/],
  ['https://a.example.com\nhttps://a.example.com', /twice/],
  [Array.from({ length: 17 }, (_, i) => `https://s${i}.example.com`).join('\n'), /at most 16/],
])('refuses %j before asking for a passkey', async (typed, says) => {
  const { setEmbedSites } = desk(async () => ({ sites: [], allowEmbedding: true }));
  fireEvent.change(await field(), { target: { value: typed } });
  save();
  expect((await screen.findByTestId('sites-note')).textContent).toMatch(says);
  expect(setEmbedSites).not.toHaveBeenCalled();
});

it('keeps what is typed the moment the field appears', async () => {
  const seen = new MutationObserver(() => {
    const f = screen.queryByLabelText('Websites that show the widget');
    if (!f) return;
    seen.disconnect();
    fireEvent.change(f, { target: { value: 'https://typed.example.com' } });
  });
  seen.observe(document.body, { childList: true, subtree: true });
  desk(async () => ({ sites: [], allowEmbedding: true }));
  const f = await field();
  await new Promise((r) => setTimeout(r, 50));
  expect(f.value).toBe('https://typed.example.com');
});

it('says the cluster needs to be newer on 409 FEATURE_NOT_ACTIVE', async () => {
  desk(
    async () => ({ sites: [], allowEmbedding: true }),
    async () => {
      throw refusal(409, 'FEATURE_NOT_ACTIVE');
    },
  );
  fireEvent.change(await field(), { target: { value: 'https://shop.example.com' } });
  save();
  const note = await screen.findByTestId('sites-note');
  expect(note.textContent).toMatch(/needs cluster version 1\.0\.13/);
  expect(note.className).toContain('muted');
});

it("shows the node's own refusal as a plain error", async () => {
  desk(
    async () => ({ sites: [], allowEmbedding: true }),
    async () => {
      throw refusal(400, 'BAD_EMBED_SITE', 'https://shop.example.com is not a website that may frame a page');
    },
  );
  fireEvent.change(await field(), { target: { value: 'https://shop.example.com' } });
  save();
  const note = await screen.findByTestId('sites-note');
  expect(note.textContent).toBe('https://shop.example.com is not a website that may frame a page');
  expect(note.className).toContain('err');
});

it('says when the organization has switched embedding off', async () => {
  desk(async () => ({ sites: ['https://shop.example.com'], allowEmbedding: false }));
  expect((await screen.findByTestId('embedding-off')).textContent).toMatch(/organization has switched embedding off/);
  expect(screen.getByTestId('embed-mode').dataset.mode).toBe('host');
});

it('a node without the route keeps the fallback and says why', async () => {
  desk(async () => {
    throw refusal(405, 'METHOD_NOT_ALLOWED');
  });
  expect((await screen.findByTestId('sites-note')).textContent).toMatch(/needs cluster version 1\.0\.13/);
  expect(screen.queryByLabelText('Websites that show the widget')).toBeNull();
  expect(screen.getByTestId('embed-mode').dataset.mode).toBe('host');
});

it("the embed code loads the package's widget once websites are listed, and the widget's own host before", async () => {
  // The devserver stands in for the package's host, as the node's own page is.
  vi.stubEnv('VITE_SUPPORT_BACKEND', 'devserver');
  desk(async () => ({ sites: [], allowEmbedding: true }));
  await field();
  fireEvent.click(screen.getByText('Create a public link and embed code'));
  const code = async () => (await screen.findByTestId('embed')).querySelector('pre')!.textContent;
  expect(await code()).toBe(`<script src="${location.origin}/widget/widget.js" data-desk="desk-1" data-link="TOKEN" async></script>`);
  fireEvent.change(await field(), { target: { value: 'https://shop.example.com' } });
  save();
  await vi.waitFor(() => expect(screen.getByTestId('embed-mode').dataset.mode).toBe('package'));
  // The same token: the website pastes the code that frames the package's page.
  expect(await code()).toBe(`<script src="${location.origin}/app/desk-1/widget/widget.js" data-desk="desk-1" data-link="TOKEN" async></script>`);
});
