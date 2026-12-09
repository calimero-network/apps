import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError, TrapError } from '@calimero-network/mero-js';
import type { Config } from './config.ts';
import {
  callMethod,
  createFolderLister,
  createTargetResolver,
  describe,
  findWorkspace,
  listWorkspaceFolders,
  pickFolder,
  viewMethod,
  type Client,
} from './node.ts';

const cfg: Config = {
  target: { kind: 'local', nodes: ['http://127.0.0.1:2501'] },
  apiKey: 'key',
  workspaceRaw: 'my-team',
  source: 'bundle-hash',
};

type App = { appId: string; name: string; org: string | null };

/** A client whose app list is `apps` (mutable, so a test can grow it) and that counts what it is asked. */
function fakeClient(apps: App[], opts: { failFirstMe?: boolean } = {}) {
  const counts = { me: 0, list: 0 };
  const filters: unknown[] = [];
  const sent: Array<{ kind: string; app: string; method: string; args: unknown }> = [];
  const c = {
    auth: {
      me: async () => {
        counts.me += 1;
        if (opts.failFirstMe && counts.me === 1) throw new Error('cluster not up');
        return { orgs: [{ orgId: 'org-1', name: 'my-team' }, { orgId: 'org-2', name: 'Other' }] };
      },
    },
    apps: {
      list: async (filter: unknown) => {
        counts.list += 1;
        filters.push(filter);
        return { apps: [...apps] };
      },
      call: async (req: { app: string; method: string; args: unknown }) => {
        sent.push({ kind: 'call', ...req });
        return { index: 1, result: 'called', events: [] };
      },
      view: async (req: { app: string; method: string; args: unknown }) => {
        sent.push({ kind: 'view', ...req });
        return { index: 1, result: 'viewed' };
      },
    },
  } as unknown as Client;
  return { c, counts, filters, sent };
}

const twoFolders: App[] = [
  { appId: 'app-2', name: 'frontend', org: 'org-1' },
  { appId: 'app-1', name: 'backend', org: 'org-1' },
  { appId: 'x', name: 'elsewhere', org: 'org-2' },
  { appId: 'p', name: 'private', org: null },
];

// ---- calls and views ----

test('callMethod and viewMethod send app, method and args, and answer the result', async () => {
  const { c, sent } = fakeClient([]);
  assert.equal(await callMethod(c, { appId: 'app-1' }, 'createBoard', { name: 'Q4', rank: null }), 'called');
  assert.equal(await viewMethod(c, { appId: 'app-1' }, 'listBoards', { includeArchived: false }), 'viewed');
  assert.deepEqual(sent, [
    { kind: 'call', app: 'app-1', method: 'createBoard', args: { name: 'Q4', rank: null } },
    { kind: 'view', app: 'app-1', method: 'listBoards', args: { includeArchived: false } },
  ]);
});

// ---- errors ----

test('a contract refusal reads as its code and fields', () => {
  const err = new AppError('app error', {
    code: 'Invalid',
    fields: { message: 'list still holds cards; move or archive them first' },
  });
  assert.equal(describe(err), 'Invalid {"message":"list still holds cards; move or archive them first"}');
  assert.equal(describe(new AppError('app error', { code: 'NotFound', fields: {} })), 'NotFound');
});

test('a trap, and any other error, read as one line', () => {
  assert.equal(describe(new TrapError('trap', { kind: 'OutOfFuel' })), 'the app aborted the call (OutOfFuel)');
  assert.equal(describe(new Error('boom')), 'boom');
  assert.equal(describe('plain'), 'plain');
});

// ---- workspace ----

test('findWorkspace matches by organization id or by name', async () => {
  const { c } = fakeClient([]);
  assert.equal((await findWorkspace(c, cfg)).orgId, 'org-1');
  assert.equal((await findWorkspace(c, { ...cfg, workspaceRaw: 'org-2' })).name, 'Other');
});

test('an unknown workspace names the ones the account is in', async () => {
  const { c } = fakeClient([]);
  await assert.rejects(findWorkspace(c, { ...cfg, workspaceRaw: 'Nope' }), /Workspace "Nope" not found. Available workspaces: my-team, Other/);
  await assert.rejects(findWorkspace(c, { ...cfg, workspaceRaw: undefined }), /BOARD_WORKSPACE is not set/);
});

test('folders are the org instances of this app, by name; the filter is the bundle or the package', async () => {
  const { c, filters } = fakeClient(twoFolders);
  assert.deepEqual(await listWorkspaceFolders(c, cfg, 'org-1'), [
    { appId: 'app-1', name: 'backend' },
    { appId: 'app-2', name: 'frontend' },
  ]);
  await listWorkspaceFolders(c, { ...cfg, source: { package: 'com.calimero.mero-board' } }, 'org-1');
  assert.deepEqual(filters, [{ bundle: 'bundle-hash' }, { package: 'com.calimero.mero-board' }]);
});

// ---- pickFolder ----

const folders = [
  { appId: 'app-1', name: 'frontend' },
  { appId: 'app-2', name: 'backend' },
];

test('pickFolder returns the named match when wanted is set', () => {
  assert.deepEqual(pickFolder(folders, 'backend'), { appId: 'app-2', name: 'backend' });
});

test('pickFolder throws a helpful error listing available folders when the wanted name is not found', () => {
  assert.throws(() => pickFolder(folders, 'missing'), /"missing" not found.*frontend.*backend/s);
});

test('pickFolder returns the only folder when none is wanted', () => {
  assert.deepEqual(pickFolder([folders[0]!]), folders[0]);
});

test('pickFolder throws when multiple folders exist and none is wanted', () => {
  assert.throws(() => pickFolder(folders), /Multiple folders exist.*frontend.*backend/s);
});

test('pickFolder throws when no folders exist', () => {
  assert.throws(() => pickFolder([]), /No folders found/);
});

// ---- createFolderLister ----

test('createFolderLister caches across calls and does not re-fetch', async () => {
  const { c, counts } = fakeClient(twoFolders);
  const list = createFolderLister(cfg, async () => c);
  const first = await list();
  const second = await list();
  assert.deepEqual(second, first);
  assert.equal(counts.me, 1);
  assert.equal(counts.list, 1);
});

test('createFolderLister does not cache a rejected resolution', async () => {
  const { c, counts } = fakeClient(twoFolders, { failFirstMe: true });
  const list = createFolderLister(cfg, async () => c);
  await assert.rejects(list(), /cluster not up/);
  assert.equal((await list()).length, 2);
  assert.equal(counts.me, 2);
});

test('createFolderLister.invalidate re-lists the folders but keeps the workspace', async () => {
  const { c, counts } = fakeClient(twoFolders);
  const list = createFolderLister(cfg, async () => c);
  await list();
  list.invalidate();
  await list();
  assert.equal(counts.list, 2);
  assert.equal(counts.me, 1);
});

// ---- createTargetResolver ----

test('createTargetResolver resolves the explicit folder param over BOARD_FOLDER', async () => {
  const { c } = fakeClient(twoFolders);
  const resolve = createTargetResolver({ ...cfg, folderDefault: 'backend' }, createFolderLister(cfg, async () => c));
  assert.deepEqual(await resolve('frontend'), { appId: 'app-2' });
});

test('createTargetResolver falls back to BOARD_FOLDER when no folder param is given', async () => {
  const { c } = fakeClient(twoFolders);
  const resolve = createTargetResolver({ ...cfg, folderDefault: 'backend' }, createFolderLister(cfg, async () => c));
  assert.deepEqual(await resolve(), { appId: 'app-1' });
});

test('createTargetResolver infers the single folder when neither folder param nor BOARD_FOLDER is set', async () => {
  const { c } = fakeClient([{ appId: 'app-9', name: 'only', org: 'org-1' }]);
  const resolve = createTargetResolver(cfg, createFolderLister(cfg, async () => c));
  assert.deepEqual(await resolve(), { appId: 'app-9' });
});

test('createTargetResolver rejects with a helpful error when the folder param does not match', async () => {
  const { c } = fakeClient(twoFolders);
  const resolve = createTargetResolver(cfg, createFolderLister(cfg, async () => c));
  await assert.rejects(resolve('nope'), /"nope" not found.*backend.*frontend/s);
});

test('createTargetResolver re-lists once on a named miss, so a folder added elsewhere resolves', async () => {
  const apps: App[] = [{ appId: 'app-1', name: 'frontend', org: 'org-1' }];
  const { c, counts } = fakeClient(apps);
  const resolve = createTargetResolver(cfg, createFolderLister(cfg, async () => c));
  await resolve('frontend');
  assert.equal(counts.list, 1);
  apps.push({ appId: 'app-ui', name: 'design', org: 'org-1' });
  assert.deepEqual(await resolve('design'), { appId: 'app-ui' });
  assert.equal(counts.list, 2, 'exactly one fresh listing on the miss');
  await assert.rejects(resolve('nope'), /Folder "nope" not found/);
  assert.equal(counts.list, 3, 'a real miss re-lists once, then reports');
});

test('BOARD_APP pins one folder and ignores the folder param', async () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (msg: string) => void logged.push(msg);
  try {
    const resolve = createTargetResolver({ ...cfg, appRaw: 'app-pin' }, Object.assign(
      async () => {
        throw new Error('not listed');
      },
      { invalidate: () => {} },
    ));
    assert.deepEqual(await resolve('frontend'), { appId: 'app-pin' });
    assert.match(logged.join('\n'), /folder "frontend" ignored - BOARD_APP pins one folder/);
  } finally {
    console.error = original;
  }
});
