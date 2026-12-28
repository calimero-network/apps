// Settings' public links: a link made before `maxBodyBytes` gains the widget's uploads in place,
// so the website keeps its embed code (shared/live.ts has the rules; this is the screen).

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@calimero-network/mero-design';

import SettingsPage from './SettingsPage';
import { DeskProvider } from '../../desk/DeskProvider';
import { VISITOR_BODY_BYTES, type PublicLink } from '../../shared/live';
import type { AgentBackend } from '../../shared/backend';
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

afterEach(cleanup);

const OLD = 'a1'.repeat(32);
const NEW = 'b2'.repeat(32);

/** A desk with two links: one made before uploads (`maxBodyBytes` 0), one with them. */
function desk(allow: (link: string, links: PublicLink[]) => Promise<void>) {
  const links: PublicLink[] = [
    { link: OLD, label: 'website', maxBodyBytes: 0, expired: false, createdAt: 1_766_000_000 },
    { link: NEW, label: 'docs', maxBodyBytes: VISITOR_BODY_BYTES, expired: false, createdAt: 1_766_100_000 },
  ];
  const allowLinkUploads = vi.fn((link: string) => allow(link, links));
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
    createPublicLink: async () => '',
    publicLinks: async () => links.map((l) => ({ ...l })),
    allowLinkUploads,
    embedSites: async () => ({ sites: [], allowEmbedding: true }),
    setEmbedSites: async (sites: string[]) => ({ sites, allowEmbedding: true }),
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
  return { allowLinkUploads };
}

const row = async (link: string) => {
  const rows = await screen.findAllByTestId('public-link');
  return rows.find((r) => r.dataset.link === link)!;
};

it('shows which links take uploads, and gives an old one uploads in place', async () => {
  const { allowLinkUploads } = desk(async (link, links) => {
    links.find((l) => l.link === link)!.maxBodyBytes = VISITOR_BODY_BYTES;
  });
  const old = await row(OLD);
  expect(within(old).getByTestId('link-uploads').textContent).toBe('Files in pieces');
  expect(within(await row(NEW)).getByTestId('link-uploads').textContent).toBe('Takes files up to 10 MiB');
  expect(within(await row(NEW)).queryByTestId('allow-uploads')).toBeNull();

  fireEvent.click(within(old).getByTestId('allow-uploads'));
  expect(allowLinkUploads).toHaveBeenCalledWith(OLD);
  // The list is read again: the old link now takes them, and offers nothing more.
  await vi.waitFor(async () => expect(within(await row(OLD)).getByTestId('link-uploads').dataset.uploads).toBe('yes'));
  expect(within(await row(OLD)).queryByTestId('allow-uploads')).toBeNull();
});

it('says the cluster does not support it yet on 409 FEATURE_NOT_ACTIVE', async () => {
  desk(async () => {
    throw Object.assign(new Error('FEATURE_NOT_ACTIVE'), { status: 409, code: 'FEATURE_NOT_ACTIVE' });
  });
  fireEvent.click(within(await row(OLD)).getByTestId('allow-uploads'));
  const note = await screen.findByTestId('link-note');
  expect(note.textContent).toMatch(/doesn't support uploads on an existing link yet/);
  expect(note.className).toContain('muted');
});

it('shows a plain error when the link is gone (404) or the agent may not (403)', async () => {
  desk(async () => {
    throw Object.assign(new Error('this public link was revoked or never existed'), { status: 404, code: 'NOT_FOUND' });
  });
  fireEvent.click(within(await row(OLD)).getByTestId('allow-uploads'));
  const note = await screen.findByTestId('link-note');
  expect(note.textContent).toBe('this public link was revoked or never existed');
  expect(note.className).toContain('err');
});
