import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { AppError } from '@calimero-network/mero-js';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Config } from './config.ts';
import type { Client, ResolvedTarget } from './node.ts';
import {
  shapes,
  camelArgs,
  createCard,
  listCards,
  moveCard,
  moveList,
  setCard,
  listFolders,
  addFolder,
  createServer,
} from './index.ts';

const cfg: Config = {
  target: { kind: 'local', nodes: ['http://127.0.0.1:2501'] },
  apiKey: 'key',
  workspaceRaw: 'my-team',
  source: { package: 'com.calimero.mero-board' },
};
const pinnedCfg: Config = { ...cfg, workspaceRaw: undefined, appRaw: 'app-1' };
const target: ResolvedTarget = { appId: 'app-1' };

interface Sent {
  kind: 'call' | 'view';
  app: string;
  method: string;
  args: Record<string, unknown>;
}

type Answer = unknown | ((args: Record<string, unknown>) => unknown);
type App = { appId: string; name: string; org: string | null };

/**
 * A client that records every call and view it is sent and answers each from
 * `results` (by method name; a function gets the args; an Error is thrown).
 * Its app list is `apps`, which `apps.create` grows as the cluster would.
 */
function fakeClient(results: Record<string, Answer> = {}, apps: App[] = []) {
  const sent: Sent[] = [];
  const created: unknown[] = [];
  const counts = { list: 0 };
  const answer =
    (kind: Sent['kind']) =>
    async ({ app, method, args }: { app: string; method: string; args?: Record<string, unknown> }) => {
      sent.push({ kind, app, method, args: args ?? {} });
      const r = results[method];
      if (r instanceof Error) throw r;
      const result = typeof r === 'function' ? (r as (a: Record<string, unknown>) => unknown)(args ?? {}) : (r ?? null);
      return { index: 1, result, events: [] };
    };
  const client = {
    apps: {
      call: answer('call'),
      view: answer('view'),
      list: async () => {
        counts.list += 1;
        return {
          apps: apps.map((a) => ({ ...a, owner: 'acct', bundle: 'b', package: 'com.calimero.mero-board', version: '1' })),
        };
      },
      create: async (args: { name: string; org: string }) => {
        created.push(args);
        const appId = `app-new-${created.length}`;
        apps.push({ appId, name: args.name, org: args.org });
        return { appId };
      },
    },
    auth: { me: async () => ({ orgs: [{ orgId: 'org-1', name: 'my-team', role: 'owner' }] }) },
  } as unknown as Client;
  return { client, sent, created, counts };
}

// A board with two lists: todo [a(i), b(r)] and doing [d(i)], as the contract answers it.
const board = {
  board: { id: 'board-1' },
  lists: [
    { id: 'todo', boardId: 'board-1', rank: 'i' },
    { id: 'doing', boardId: 'board-1', rank: 'r' },
  ],
  cards: [
    { id: 'a', boardId: 'board-1', listId: 'todo', rank: 'i' },
    { id: 'b', boardId: 'board-1', listId: 'todo', rank: 'r' },
    { id: 'd', boardId: 'board-1', listId: 'doing', rank: 'i' },
  ],
};

// ---- Schemas (the tool arguments are unchanged) ----

test('create_card schema requires board_id, list_id and title; labels default to []', () => {
  const schema = z.object(shapes.createCard);
  assert.equal(schema.safeParse({ board_id: 'b', title: 'T' }).success, false);
  const parsed = schema.parse({ board_id: 'b', list_id: 'l', title: 'T' });
  assert.deepEqual(parsed.labels, []);
  assert.equal(schema.safeParse({ board_id: 'b', list_id: 'l', title: 'x'.repeat(65) }).success, false);
});

test('move_card schema accepts top, bottom and after:<id> only', () => {
  const schema = z.object(shapes.moveCard);
  for (const position of ['top', 'bottom', 'after:card-1']) {
    assert.equal(schema.safeParse({ card_id: 'c', list_id: 'l', position }).success, true, position);
  }
  for (const position of ['middle', 'after:', 'Top']) {
    assert.equal(schema.safeParse({ card_id: 'c', list_id: 'l', position }).success, false, position);
  }
});

test('set_card schema distinguishes null (clear) from omitted', () => {
  const schema = z.object(shapes.setCard);
  const cleared = schema.parse({ card_id: 'c', assignee: null, due_at: null });
  assert.equal(cleared.assignee, null);
  assert.equal(cleared.due_at, null);
  const omitted = schema.parse({ card_id: 'c' });
  assert.equal('assignee' in omitted ? omitted.assignee : undefined, undefined);
  assert.equal('due_at' in omitted ? omitted.due_at : undefined, undefined);
});

test('camelArgs renames snake_case keys and drops folder', () => {
  assert.deepEqual(camelArgs({ board_id: 'b', include_archived: true, folder: 'f', name: 'n' }), {
    boardId: 'b',
    includeArchived: true,
    name: 'n',
  });
});

// ---- Request shaping: ABI names (camelCase), calls vs views ----

test('createCard calls createCard with rank null and nulls for omitted optionals', async () => {
  const { client, sent } = fakeClient({ createCard: 'card-1' });
  const id = await createCard(client, target, { board_id: 'board-1', list_id: 'todo', title: 'Write it', labels: [] });
  assert.equal(id, 'card-1');
  assert.deepEqual(sent, [
    {
      kind: 'call',
      app: 'app-1',
      method: 'createCard',
      args: {
        boardId: 'board-1',
        listId: 'todo',
        title: 'Write it',
        description: null,
        assignee: null,
        dueAt: null,
        labels: [],
        rank: null,
      },
    },
  ]);
});

test('createCard forwards provided optionals, the due date as a decimal string', async () => {
  const { client, sent } = fakeClient({ createCard: 'card-1' });
  await createCard(client, target, {
    board_id: 'board-1',
    list_id: 'todo',
    title: 'Write it',
    description: 'Draft',
    assignee: 'acct',
    due_at: 1767225600000,
    labels: ['marketing'],
  });
  assert.deepEqual(sent[0]!.args, {
    boardId: 'board-1',
    listId: 'todo',
    title: 'Write it',
    description: 'Draft',
    assignee: 'acct',
    dueAt: '1767225600000',
    labels: ['marketing'],
    rank: null,
  });
});

test('listCards is a view and sends null for omitted filters and includeArchived as given', async () => {
  const { client, sent } = fakeClient({ listCards: [] });
  await listCards(client, target, { assignee: 'acct', include_archived: true });
  assert.deepEqual(sent, [
    {
      kind: 'view',
      app: 'app-1',
      method: 'listCards',
      args: { boardId: null, listId: null, assignee: 'acct', label: null, includeArchived: true },
    },
  ]);
});

test('moveCard views getCard then getBoard, then calls moveCard with a rank between the neighbours', async () => {
  const { client, sent } = fakeClient({
    getCard: { card: { id: 'd', boardId: 'board-1', listId: 'doing', rank: 'i' } },
    getBoard: board,
  });
  const result = await moveCard(client, target, { card_id: 'd', list_id: 'todo', position: 'after:a' });
  assert.deepEqual(
    sent.map((s) => [s.kind, s.method]),
    [
      ['view', 'getCard'],
      ['view', 'getBoard'],
      ['call', 'moveCard'],
    ],
  );
  assert.deepEqual(sent[0]!.args, { cardId: 'd' });
  assert.deepEqual(sent[1]!.args, { boardId: 'board-1' });
  const rank = sent[2]!.args.rank as string;
  assert.ok(rank > 'i' && rank < 'r', `rank ${rank} not between a(i) and b(r)`);
  assert.deepEqual(sent[2]!.args, { cardId: 'd', listId: 'todo', rank });
  assert.deepEqual(result, { card_id: 'd', list_id: 'todo', rank });
});

test('moveCard to top of a list ranks before its first card', async () => {
  const { client, sent } = fakeClient({
    getCard: { card: { id: 'd', boardId: 'board-1', listId: 'doing', rank: 'i' } },
    getBoard: board,
  });
  await moveCard(client, target, { card_id: 'd', list_id: 'todo', position: 'top' });
  assert.ok((sent[2]!.args.rank as string) < 'i');
});

test('moveCard with after: naming a card in another list rejects without calling moveCard', async () => {
  const { client, sent } = fakeClient({
    getCard: { card: { id: 'a', boardId: 'board-1', listId: 'todo', rank: 'i' } },
    getBoard: board,
  });
  await assert.rejects(moveCard(client, target, { card_id: 'a', list_id: 'todo', position: 'after:d' }), /not in list todo/);
  assert.ok(!sent.some((s) => s.method === 'moveCard'));
});

test('moveCard to a list on another board rejects without calling moveCard', async () => {
  const { client, sent } = fakeClient({
    getCard: { card: { id: 'a', boardId: 'board-1', listId: 'todo', rank: 'i' } },
    getBoard: board,
  });
  await assert.rejects(
    moveCard(client, target, { card_id: 'a', list_id: 'elsewhere', position: 'top' }),
    /not on the card's board/,
  );
  assert.ok(!sent.some((s) => s.method === 'moveCard'));
});

test('moveList finds the board of the list and calls moveList with a rank among its lists', async () => {
  const other = { board: { id: 'board-0' }, lists: [{ id: 'x', rank: 'i' }], cards: [] };
  const { client, sent } = fakeClient({
    listBoards: [{ id: 'board-0' }, { id: 'board-1' }],
    getBoard: (args: Record<string, unknown>) => (args.boardId === 'board-1' ? board : other),
  });
  const result = await moveList(client, target, { list_id: 'doing', position: 'top' });
  assert.deepEqual(sent[0], { kind: 'view', app: 'app-1', method: 'listBoards', args: { includeArchived: true } });
  const last = sent[sent.length - 1]!;
  assert.equal(last.kind, 'call');
  assert.equal(last.method, 'moveList');
  const rank = last.args.rank as string;
  assert.ok(rank < 'i', `rank ${rank} not before todo(i)`);
  assert.deepEqual(last.args, { listId: 'doing', rank });
  assert.deepEqual(result, { list_id: 'doing', rank });
});

test('moveList with after: naming a list on another board rejects without calling moveList', async () => {
  const { client, sent } = fakeClient({ listBoards: [{ id: 'board-1' }], getBoard: board });
  await assert.rejects(
    moveList(client, target, { list_id: 'doing', position: 'after:x' }),
    /not another list on the same board/,
  );
  assert.ok(!sent.some((s) => s.method === 'moveList'));
});

test('setCard with only archived calls exactly setCardArchived, then views the card', async () => {
  const { client, sent } = fakeClient({ getCard: { card: { id: 'c' } } });
  await setCard(client, target, { card_id: 'c', archived: true });
  assert.deepEqual(
    sent.map((s) => [s.kind, s.method, s.args]),
    [
      ['call', 'setCardArchived', { cardId: 'c', archived: true }],
      ['view', 'getCard', { cardId: 'c' }],
    ],
  );
});

test('setCard sends null to clear assignee and dueAt, the due date as a string, and skips omitted fields', async () => {
  const { client, sent } = fakeClient({ getCard: { card: { id: 'c' } } });
  await setCard(client, target, { card_id: 'c', title: 'New', assignee: null, due_at: null });
  await setCard(client, target, { card_id: 'c', description: '', due_at: 5 });
  assert.deepEqual(
    sent.map((s) => [s.method, s.args]),
    [
      ['setCardTitle', { cardId: 'c', title: 'New' }],
      ['setCardAssignee', { cardId: 'c', assignee: null }],
      ['setCardDue', { cardId: 'c', dueAt: null }],
      ['getCard', { cardId: 'c' }],
      ['setCardDescription', { cardId: 'c', description: '' }],
      ['setCardDue', { cardId: 'c', dueAt: '5' }],
      ['getCard', { cardId: 'c' }],
    ],
  );
});

test('listFolders maps workspace folders to name + app_id', () => {
  assert.deepEqual(listFolders([{ appId: 'app-1', name: 'marketing' }]), [{ name: 'marketing', app_id: 'app-1' }]);
});

// ---- addFolder (add_folder tool) ----

test('addFolder creates an instance of the package in the workspace org, named after the folder, and calls nothing', async () => {
  const { client, sent, created } = fakeClient({}, [{ appId: 'a-1', name: 'design', org: 'org-1' }]);
  const out = await addFolder(client, cfg, { name: ' marketing ' });
  assert.deepEqual(out, { appId: 'app-new-1', name: 'marketing' });
  assert.deepEqual(created, [{ name: 'marketing', package: 'com.calimero.mero-board', org: 'org-1' }]);
  assert.equal(sent.length, 0);
});

test('addFolder creates from the dev bundle when BOARD_BUNDLE is set', async () => {
  const { client, created } = fakeClient();
  await addFolder(client, { ...cfg, source: 'bundle-hash' }, { name: 'marketing' });
  assert.deepEqual(created, [{ name: 'marketing', bundle: 'bundle-hash', org: 'org-1' }]);
});

test('addFolder rejects a duplicate folder name without creating anything', async () => {
  const { client, created } = fakeClient({}, [{ appId: 'a-1', name: 'marketing', org: 'org-1' }]);
  await assert.rejects(addFolder(client, cfg, { name: 'marketing' }), /"marketing" already exists/);
  assert.equal(created.length, 0);
});

test('addFolder rejects when BOARD_WORKSPACE is unset (BOARD_APP pin mode)', async () => {
  const { client, created } = fakeClient();
  await assert.rejects(addFolder(client, pinnedCfg, { name: 'marketing' }), /BOARD_WORKSPACE/);
  assert.equal(created.length, 0);
});

// ---- Server ----

const EXPECTED_TOOLS = [
  'list_folders',
  'add_folder',
  'list_boards',
  'create_board',
  'rename_board',
  'archive_board',
  'delete_board',
  'get_board',
  'create_list',
  'rename_list',
  'move_list',
  'delete_list',
  'create_card',
  'list_cards',
  'get_card',
  'move_card',
  'set_card',
  'add_label',
  'remove_label',
  'add_checklist_item',
  'set_checklist_item_done',
  'add_comment',
  'delete_card',
];

async function connected(serverCfg: Config, client: Client) {
  const server = createServer(serverCfg, async () => client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const mcp = new McpClient({ name: 'test', version: '0' });
  await mcp.connect(clientTransport);
  return mcp;
}

const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

test('createServer builds without connecting (no client until a tool runs)', () => {
  let connectedCount = 0;
  const server = createServer(cfg, async () => {
    connectedCount += 1;
    return fakeClient().client;
  });
  assert.ok(server);
  assert.equal(connectedCount, 0);
});

test('the server registers exactly the board tools, each board tool taking folder', async () => {
  const mcp = await connected(cfg, fakeClient().client);
  const { tools } = await mcp.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [...EXPECTED_TOOLS].sort());
  for (const t of tools) {
    if (t.name === 'list_folders' || t.name === 'add_folder') continue;
    assert.ok(t.inputSchema.properties && 'folder' in t.inputSchema.properties, `${t.name} takes no folder`);
  }
  await mcp.close();
});

test('pass-through tools drop folder and send camelCase contract args to the pinned app', async () => {
  const { client, sent } = fakeClient({ createBoard: 'board-9', listBoards: [], getBoard: board, getCard: { card: {} } });
  const mcp = await connected(pinnedCfg, client);
  const created = await mcp.callTool({ name: 'create_board', arguments: { name: 'Q4' } });
  assert.deepEqual(JSON.parse(textOf(created)), { id: 'board-9' });
  await mcp.callTool({ name: 'archive_board', arguments: { board_id: 'board-9', archived: true } });
  await mcp.callTool({ name: 'set_checklist_item_done', arguments: { item_id: 'item-1', done: true } });
  await mcp.callTool({ name: 'list_boards', arguments: { folder: 'ignored' } });
  await mcp.callTool({ name: 'get_board', arguments: { board_id: 'board-9' } });
  await mcp.callTool({ name: 'get_card', arguments: { card_id: 'c-1' } });
  await mcp.callTool({ name: 'rename_list', arguments: { list_id: 'l-1', name: 'Done' } });
  await mcp.callTool({ name: 'add_label', arguments: { card_id: 'c-1', label: 'ui' } });
  await mcp.callTool({ name: 'remove_label', arguments: { card_id: 'c-1', label: 'ui' } });
  await mcp.close();

  assert.deepEqual(
    sent.map((s) => [s.kind, s.method, s.args]),
    [
      ['call', 'createBoard', { name: 'Q4', rank: null }],
      ['call', 'setBoardArchived', { boardId: 'board-9', archived: true }],
      ['call', 'setChecklistItemDone', { itemId: 'item-1', done: true }],
      ['view', 'listBoards', { includeArchived: false }],
      ['view', 'getBoard', { boardId: 'board-9' }],
      ['view', 'getCard', { cardId: 'c-1' }],
      ['call', 'renameList', { listId: 'l-1', name: 'Done' }],
      ['call', 'addLabel', { cardId: 'c-1', label: 'ui' }],
      ['call', 'removeLabel', { cardId: 'c-1', label: 'ui' }],
    ],
  );
  assert.ok(sent.every((s) => s.app === 'app-1'));
});

test('the id-returning tools wrap the contract id; the writes answer ok', async () => {
  const { client, sent } = fakeClient({ createList: 'list-1', addChecklistItem: 'item-1', addComment: 'comment-1', createCard: 'card-1' });
  const mcp = await connected(pinnedCfg, client);
  assert.deepEqual(JSON.parse(textOf(await mcp.callTool({ name: 'create_list', arguments: { board_id: 'b', name: 'Todo' } }))), { id: 'list-1' });
  assert.deepEqual(JSON.parse(textOf(await mcp.callTool({ name: 'add_checklist_item', arguments: { card_id: 'c', text: 'x' } }))), { id: 'item-1' });
  assert.deepEqual(JSON.parse(textOf(await mcp.callTool({ name: 'add_comment', arguments: { card_id: 'c', body: 'hi' } }))), { id: 'comment-1' });
  assert.deepEqual(
    JSON.parse(textOf(await mcp.callTool({ name: 'create_card', arguments: { board_id: 'b', list_id: 'l', title: 'T', due_at: 7 } }))),
    { id: 'card-1' },
  );
  assert.deepEqual(JSON.parse(textOf(await mcp.callTool({ name: 'delete_card', arguments: { card_id: 'c' } }))), { ok: true });
  assert.deepEqual(JSON.parse(textOf(await mcp.callTool({ name: 'delete_board', arguments: { board_id: 'b' } }))), { ok: true });
  await mcp.close();
  assert.deepEqual(
    sent.map((s) => [s.method, s.args]),
    [
      ['createList', { boardId: 'b', name: 'Todo', rank: null }],
      ['addChecklistItem', { cardId: 'c', text: 'x', rank: null }],
      ['addComment', { cardId: 'c', body: 'hi' }],
      [
        'createCard',
        { boardId: 'b', listId: 'l', title: 'T', description: null, assignee: null, dueAt: '7', labels: [], rank: null },
      ],
      ['deleteCard', { cardId: 'c' }],
      ['deleteBoard', { boardId: 'b' }],
    ],
  );
});

test('after add_folder, list_folders and folder=<new> see the new folder without a restart', async () => {
  const { client, sent } = fakeClient({ listBoards: [] }, [{ appId: 'app-1', name: 'frontend', org: 'org-1' }]);
  const mcp = await connected(cfg, client);
  // Warm both caches with the one-folder listing.
  assert.deepEqual(JSON.parse(textOf(await mcp.callTool({ name: 'list_folders', arguments: {} }))), [
    { name: 'frontend', app_id: 'app-1' },
  ]);
  await mcp.callTool({ name: 'list_boards', arguments: { folder: 'frontend' } });

  const added = await mcp.callTool({ name: 'add_folder', arguments: { name: 'marketing' } });
  assert.equal(added.isError, undefined, textOf(added));
  assert.deepEqual(JSON.parse(textOf(added)), { appId: 'app-new-1', name: 'marketing' });

  assert.deepEqual(JSON.parse(textOf(await mcp.callTool({ name: 'list_folders', arguments: {} }))), [
    { name: 'frontend', app_id: 'app-1' },
    { name: 'marketing', app_id: 'app-new-1' },
  ]);
  const boards = await mcp.callTool({ name: 'list_boards', arguments: { folder: 'marketing' } });
  assert.equal(boards.isError, undefined, textOf(boards));
  await mcp.close();
  assert.deepEqual(
    sent.map((s) => s.app),
    ['app-1', 'app-new-1'],
  );
});

test('list_folders is cached, and add_folder refreshes it even with BOARD_APP pinning the tools', async () => {
  const { client, counts } = fakeClient({}, [{ appId: 'app-old', name: 'old', org: 'org-1' }]);
  const mcp = await connected({ ...cfg, appRaw: 'app-pin' }, client);
  await mcp.callTool({ name: 'list_folders', arguments: {} });
  await mcp.callTool({ name: 'list_folders', arguments: {} });
  assert.equal(counts.list, 1, 'second list_folders is served from cache');
  await mcp.callTool({ name: 'add_folder', arguments: { name: 'fresh' } });
  const before = counts.list;
  const res = await mcp.callTool({ name: 'list_folders', arguments: {} });
  assert.equal(counts.list, before + 1, 'list_folders re-fetches after add_folder');
  assert.match(textOf(res), /fresh/);
  await mcp.close();
});

test('a folder added elsewhere (e.g. in the app) resolves after one re-list on the miss', async () => {
  const apps: App[] = [{ appId: 'app-1', name: 'frontend', org: 'org-1' }];
  const { client, counts, sent } = fakeClient({ listBoards: [] }, apps);
  const mcp = await connected(cfg, client);
  await mcp.callTool({ name: 'list_boards', arguments: { folder: 'frontend' } });
  assert.equal(counts.list, 1);
  apps.push({ appId: 'app-ui', name: 'design', org: 'org-1' });
  const boards = await mcp.callTool({ name: 'list_boards', arguments: { folder: 'design' } });
  assert.equal(boards.isError, undefined, textOf(boards));
  assert.equal(counts.list, 2, 'exactly one fresh listing on the miss');
  const missing = await mcp.callTool({ name: 'list_boards', arguments: { folder: 'nope' } });
  assert.equal(missing.isError, true);
  assert.match(textOf(missing), /Folder "nope" not found/);
  assert.equal(counts.list, 3, 'a real miss re-lists once, then reports');
  await mcp.close();
  assert.deepEqual(sent.map((s) => s.app), ['app-1', 'app-ui']);
});

test('a contract refusal reaches the agent as its code and message', async () => {
  const { client } = fakeClient({
    deleteList: new AppError('app error', {
      code: 'Invalid',
      fields: { message: 'list still holds cards; move or archive them first' },
    }),
  });
  const mcp = await connected(pinnedCfg, client);
  const res = await mcp.callTool({ name: 'delete_list', arguments: { list_id: 'list-1' } });
  assert.equal(res.isError, true);
  assert.equal(textOf(res), 'Error: Invalid {"message":"list still holds cards; move or archive them first"}');
  await mcp.close();
});

test('a failed connection is retried on the next tool call', async () => {
  let attempts = 0;
  const { client } = fakeClient({ listBoards: [] });
  const server = createServer(pinnedCfg, async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('no node answered');
    return client;
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const mcp = new McpClient({ name: 'test', version: '0' });
  await mcp.connect(clientTransport);
  const first = await mcp.callTool({ name: 'list_boards', arguments: {} });
  assert.equal(first.isError, true);
  assert.match(textOf(first), /no node answered/);
  const second = await mcp.callTool({ name: 'list_boards', arguments: {} });
  assert.equal(second.isError, undefined, textOf(second));
  await mcp.close();
});
