#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, type Config } from './config.ts';
import {
  callMethod,
  connect,
  createFolderLister,
  createTargetResolver,
  describe,
  findWorkspace,
  listWorkspaceFolders,
  viewMethod,
  type Client,
  type ResolvedTarget,
  type WorkspaceFolder,
} from './node.ts';
import { resolveRank, positionSchemaDescription, type Position, type Ranked } from './position.ts';

// A folder (by name) to target within the workspace; defaults to
// BOARD_FOLDER, else the workspace's only folder.
const folderParam = z
  .string()
  .optional()
  .describe("Folder (by name) to target; defaults to BOARD_FOLDER or the workspace's only folder.");

const POSITION_RE = /^(top|bottom|after:.+)$/;
const POSITION_MSG = "position must be 'top', 'bottom' or 'after:<id>'";

// ---- Tool input schemas ----

export const shapes = {
  listFolders: {},
  addFolder: { name: z.string().min(1, 'name is required') },
  listBoards: { include_archived: z.boolean().default(false), folder: folderParam },
  createBoard: { name: z.string().min(1).max(64), folder: folderParam },
  renameBoard: { board_id: z.string().min(1), name: z.string().min(1).max(64), folder: folderParam },
  archiveBoard: { board_id: z.string().min(1), archived: z.boolean(), folder: folderParam },
  deleteBoard: { board_id: z.string().min(1), folder: folderParam },
  getBoard: { board_id: z.string().min(1), folder: folderParam },
  createList: { board_id: z.string().min(1), name: z.string().min(1).max(64), folder: folderParam },
  renameList: { list_id: z.string().min(1), name: z.string().min(1).max(64), folder: folderParam },
  moveList: {
    list_id: z.string().min(1),
    position: z
      .string()
      .regex(POSITION_RE, POSITION_MSG)
      .describe("Where to place it: 'top', 'bottom', or 'after:<list id>' (another list on the same board)."),
    folder: folderParam,
  },
  deleteList: { list_id: z.string().min(1), folder: folderParam },
  createCard: {
    board_id: z.string().min(1),
    list_id: z.string().min(1),
    title: z.string().min(1).max(64),
    description: z.string().optional(),
    assignee: z.string().optional().describe('Account id (or any text) of the assignee.'),
    due_at: z.number().int().nonnegative().optional().describe('Due date, unix milliseconds.'),
    labels: z.array(z.string().min(1).max(32)).default([]),
    folder: folderParam,
  },
  listCards: {
    board_id: z.string().optional(),
    list_id: z.string().optional(),
    assignee: z.string().optional(),
    label: z.string().optional(),
    include_archived: z.boolean().default(false),
    folder: folderParam,
  },
  getCard: { card_id: z.string().min(1), folder: folderParam },
  moveCard: {
    card_id: z.string().min(1),
    list_id: z.string().min(1).describe('Target list; must be on the same board as the card.'),
    position: z.string().regex(POSITION_RE, POSITION_MSG).describe(positionSchemaDescription),
    folder: folderParam,
  },
  setCard: {
    card_id: z.string().min(1),
    title: z.string().min(1).max(64).optional(),
    description: z.string().optional(),
    assignee: z.string().nullable().optional().describe('New assignee; null clears, omit to leave unchanged.'),
    due_at: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .optional()
      .describe('New due date in unix milliseconds; null clears, omit to leave unchanged.'),
    archived: z.boolean().optional(),
    folder: folderParam,
  },
  addLabel: { card_id: z.string().min(1), label: z.string().min(1).max(32), folder: folderParam },
  removeLabel: { card_id: z.string().min(1), label: z.string().min(1), folder: folderParam },
  addChecklistItem: { card_id: z.string().min(1), text: z.string().min(1), folder: folderParam },
  setChecklistItemDone: { item_id: z.string().min(1), done: z.boolean(), folder: folderParam },
  addComment: { card_id: z.string().min(1), body: z.string().min(1), folder: folderParam },
  deleteCard: { card_id: z.string().min(1), folder: folderParam },
};

type Args<K extends keyof typeof shapes> = z.infer<z.ZodObject<(typeof shapes)[K]>>;

/** The contract's answers this server reads (camelCase; 64-bit integers as decimal strings). */
interface WireCard {
  id: string;
  boardId: string;
  listId: string;
  rank: string;
}
interface BoardDetail {
  board: { id: string };
  lists: Array<{ id: string; rank: string }>;
  cards: WireCard[];
}
interface CardDetail {
  card: WireCard;
}

/** A u64 on the wire is a decimal string; the tools take unix milliseconds as a number. */
function u64(value: number | null | undefined): string | null {
  return value === undefined || value === null ? null : String(value);
}

/** `board_id` -> `boardId`: the tools take snake_case, the contract camelCase. */
export function camelArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === 'folder') continue;
    out[k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())] = v;
  }
  return out;
}

/** The board's cards as position.ts ranks them. */
function ranked(cards: WireCard[]): Ranked[] {
  return cards.map((c) => ({ id: c.id, list_id: c.listId, rank: c.rank }));
}

// ---- The tools' work, against a client and a resolved folder ----

export function createCard(client: Client, target: ResolvedTarget, args: Args<'createCard'>) {
  return callMethod<string>(client, target, 'createCard', {
    boardId: args.board_id,
    listId: args.list_id,
    title: args.title,
    description: args.description ?? null,
    assignee: args.assignee ?? null,
    dueAt: u64(args.due_at),
    labels: args.labels,
    rank: null,
  });
}

export function listCards(client: Client, target: ResolvedTarget, args: Args<'listCards'>) {
  return viewMethod(client, target, 'listCards', {
    boardId: args.board_id ?? null,
    listId: args.list_id ?? null,
    assignee: args.assignee ?? null,
    label: args.label ?? null,
    includeArchived: args.include_archived,
  });
}

function getBoardDetail(client: Client, target: ResolvedTarget, boardId: string): Promise<BoardDetail> {
  return viewMethod<BoardDetail>(client, target, 'getBoard', { boardId });
}

/** Moves a card to `list_id` at `position`, computing the rank from the board's current cards. */
export async function moveCard(
  client: Client,
  target: ResolvedTarget,
  args: Pick<Args<'moveCard'>, 'card_id' | 'list_id' | 'position'>,
) {
  const { card } = await viewMethod<CardDetail>(client, target, 'getCard', { cardId: args.card_id });
  const board = await getBoardDetail(client, target, card.boardId);
  if (!board.lists.some((l) => l.id === args.list_id)) {
    throw new Error(`list ${args.list_id} is not on the card's board ${card.boardId}`);
  }
  const rank = resolveRank(ranked(board.cards), args.list_id, args.position as Position, args.card_id);
  await callMethod(client, target, 'moveCard', { cardId: args.card_id, listId: args.list_id, rank });
  return { card_id: args.card_id, list_id: args.list_id, rank };
}

/** The board a list belongs to: scans every board in the folder (fine at folder scale). */
async function boardOfList(client: Client, target: ResolvedTarget, listId: string): Promise<BoardDetail> {
  const boards = await viewMethod<Array<{ id: string }>>(client, target, 'listBoards', { includeArchived: true });
  for (const b of boards) {
    const detail = await getBoardDetail(client, target, b.id);
    if (detail.lists.some((l) => l.id === listId)) return detail;
  }
  throw new Error(`list ${listId} not found in this folder`);
}

/** Moves a list among its board's lists at `position`. */
export async function moveList(
  client: Client,
  target: ResolvedTarget,
  args: Pick<Args<'moveList'>, 'list_id' | 'position'>,
) {
  const { lists } = await boardOfList(client, target, args.list_id);
  if (args.position.startsWith('after:')) {
    const afterId = args.position.slice('after:'.length);
    if (afterId === args.list_id || !lists.some((l) => l.id === afterId)) {
      throw new Error(`list ${afterId} is not another list on the same board`);
    }
  }
  const asRanked: Ranked[] = lists.map((l) => ({ id: l.id, list_id: 'board', rank: l.rank }));
  const rank = resolveRank(asRanked, 'board', args.position as Position, args.list_id);
  await callMethod(client, target, 'moveList', { listId: args.list_id, rank });
  return { list_id: args.list_id, rank };
}

/** Applies each provided field with its own setter; `null` clears assignee/due_at, omission leaves them. */
export async function setCard(client: Client, target: ResolvedTarget, args: Omit<Args<'setCard'>, 'folder'>) {
  const cardId = args.card_id;
  if (args.title !== undefined) await callMethod(client, target, 'setCardTitle', { cardId, title: args.title });
  if (args.description !== undefined) {
    await callMethod(client, target, 'setCardDescription', { cardId, description: args.description });
  }
  if (args.assignee !== undefined) {
    await callMethod(client, target, 'setCardAssignee', { cardId, assignee: args.assignee });
  }
  if (args.due_at !== undefined) await callMethod(client, target, 'setCardDue', { cardId, dueAt: u64(args.due_at) });
  if (args.archived !== undefined) {
    await callMethod(client, target, 'setCardArchived', { cardId, archived: args.archived });
  }
  return viewMethod(client, target, 'getCard', { cardId });
}

/** The workspace's folders, each with its name and app instance id. */
export function listFolders(folders: WorkspaceFolder[]): Array<{ name: string; app_id: string }> {
  return folders.map((f) => ({ name: f.name, app_id: f.appId }));
}

/** Adds a folder: an instance of this app in the workspace's organization, named `name`. Mirrors the app's add-folder. */
export async function addFolder(client: Client, cfg: Config, args: Args<'addFolder'>): Promise<{ appId: string; name: string }> {
  if (!cfg.workspaceRaw) {
    throw new Error('add_folder requires BOARD_WORKSPACE (BOARD_APP pins one folder, with no workspace to add to).');
  }
  const name = args.name.trim();
  const org = await findWorkspace(client, cfg);
  const existing = await listWorkspaceFolders(client, cfg, org.orgId);
  if (existing.some((f) => f.name === name)) {
    throw new Error(`Folder "${name}" already exists.`);
  }
  const source = typeof cfg.source === 'string' ? { bundle: cfg.source } : cfg.source;
  const { appId } = await client.apps.create({ name, ...source, org: org.orgId });
  return { appId, name };
}

// ---- MCP result helpers ----

function textResult(data: unknown) {
  const text = typeof data === 'string' ? data : JSON.stringify(data ?? { ok: true }, null, 2);
  return { content: [{ type: 'text' as const, text }] };
}

function errorResult(err: unknown) {
  return { content: [{ type: 'text' as const, text: `Error: ${describe(err)}` }], isError: true };
}

// ---- Server wiring ----

export function createServer(cfg: Config = loadConfig(), getClient?: () => Promise<Client>): McpServer {
  const server = new McpServer({ name: 'board-mcp', version: '0.1.0' });

  // One client per process, connected (and its node attested) on first use.
  let clientCached: Promise<Client> | null = null;
  const client =
    getClient ??
    (() =>
      (clientCached ??= connect(cfg).catch((err) => {
        clientCached = null;
        throw err;
      })));
  // One folder cache, shared by the resolver and list_folders, so add_folder
  // can invalidate both at once.
  const listFoldersCache = createFolderLister(cfg, client);
  const target = createTargetResolver(cfg, listFoldersCache);

  /** Registers a tool whose handler result is returned as JSON text, errors as an MCP error result. */
  function tool<K extends keyof typeof shapes>(
    name: string,
    description: string,
    key: K,
    run: (args: Args<K>) => Promise<unknown>,
  ) {
    // K is generic here, so the SDK cannot infer the handler args from shapes[key]; the
    // SDK still validates against that shape at runtime before calling us.
    const inputSchema: z.ZodRawShape = shapes[key];
    server.registerTool(name, { description, inputSchema }, async (args: Record<string, unknown>) => {
      try {
        return textResult(await run(args as Args<K>));
      } catch (err) {
        return errorResult(err);
      }
    });
  }

  /** A tool that forwards its args (minus `folder`, camelCased) to one contract method. */
  function passThrough<K extends keyof typeof shapes>(
    name: string,
    description: string,
    key: K,
    method: string,
    kind: 'call' | 'view',
    wrap?: (out: unknown, args: Args<K>) => unknown,
  ) {
    tool(name, description, key, async (args) => {
      const a = args as Args<K> & { folder?: string };
      const send = kind === 'view' ? viewMethod : callMethod;
      const out = await send(await client(), await target(a.folder), method, camelArgs(a as Record<string, unknown>));
      return wrap ? wrap(out, args) : out;
    });
  }

  const ok = () => ({ ok: true });
  const asId = (out: unknown) => ({ id: out });

  // Folders
  tool(
    'list_folders',
    'List the folders in BOARD_WORKSPACE (instances of mero-board in its organization), each with its name and app id.',
    'listFolders',
    async () => listFolders(await listFoldersCache()),
  );
  tool(
    'add_folder',
    'Create a folder: a new instance of mero-board in BOARD_WORKSPACE, named by `name`. Returns its app id. Requires BOARD_WORKSPACE.',
    'addFolder',
    async (args) => {
      const created = await addFolder(await client(), cfg, args);
      // The new folder must show in list_folders and resolve as folder=<name> now.
      target.invalidate();
      listFoldersCache.invalidate();
      return created;
    },
  );

  // Boards
  passThrough('list_boards', "List the folder's boards by rank; archived ones only with include_archived.", 'listBoards', 'listBoards', 'view');
  tool('create_board', 'Create a board (appended last) and return its id. Add columns with create_list.', 'createBoard', async (args) =>
    asId(await callMethod(await client(), await target(args.folder), 'createBoard', { name: args.name, rank: null })),
  );
  passThrough('rename_board', 'Rename a board.', 'renameBoard', 'renameBoard', 'call', ok);
  passThrough('archive_board', 'Archive (archived: true) or restore (false) a board.', 'archiveBoard', 'setBoardArchived', 'call', ok);
  passThrough(
    'delete_board',
    'Delete a board with its lists and every card on it, with their checklists, labels and comments. Creator only.',
    'deleteBoard',
    'deleteBoard',
    'call',
    ok,
  );
  passThrough(
    'get_board',
    'Get a board with its lists and every card, both by rank. Archived cards are included with archived: true; skip them for the board view. Group cards by listId for columns.',
    'getBoard',
    'getBoard',
    'view',
  );

  // Lists
  tool('create_list', 'Add a list (column) at the end of a board and return its id.', 'createList', async (args) =>
    asId(
      await callMethod(await client(), await target(args.folder), 'createList', {
        boardId: args.board_id,
        name: args.name,
        rank: null,
      }),
    ),
  );
  passThrough('rename_list', 'Rename a list.', 'renameList', 'renameList', 'call', ok);
  tool('move_list', "Reorder a list on its board: 'top', 'bottom', or 'after:<list id>'.", 'moveList', async (args) =>
    moveList(await client(), await target(args.folder), args),
  );
  passThrough('delete_list', 'Delete a list. Fails while it holds unarchived cards: move or archive them first.', 'deleteList', 'deleteList', 'call', ok);

  // Cards
  tool(
    'create_card',
    'Create a card at the bottom of a list (the list must be on board_id) and return its id. due_at is unix milliseconds.',
    'createCard',
    async (args) => asId(await createCard(await client(), await target(args.folder), args)),
  );
  tool(
    'list_cards',
    'Find cards by exact board_id, list_id, assignee and label (all optional); sorted by board then rank.',
    'listCards',
    async (args) => listCards(await client(), await target(args.folder), args),
  );
  passThrough('get_card', 'Get a card with its checklist and comments.', 'getCard', 'getCard', 'view');
  tool(
    'move_card',
    "Move a card to a list on the same board at 'top', 'bottom', or 'after:<card id>'. A card stays on its board; moving across boards is not supported.",
    'moveCard',
    async (args) => moveCard(await client(), await target(args.folder), args),
  );
  tool(
    'set_card',
    'Edit a card: set any of title, description, assignee, due_at, archived. Omitted fields are left unchanged; null clears assignee or due_at. Returns the updated card.',
    'setCard',
    async (args) => {
      const { folder, ...rest } = args;
      return setCard(await client(), await target(folder), rest);
    },
  );
  passThrough('add_label', 'Add a label to a card (adding twice keeps one).', 'addLabel', 'addLabel', 'call', ok);
  passThrough('remove_label', 'Remove a label from a card (removing a missing label succeeds).', 'removeLabel', 'removeLabel', 'call', ok);
  tool('add_checklist_item', "Append a checklist item to a card and return the item's id.", 'addChecklistItem', async (args) =>
    asId(
      await callMethod(await client(), await target(args.folder), 'addChecklistItem', {
        cardId: args.card_id,
        text: args.text,
        rank: null,
      }),
    ),
  );
  passThrough('set_checklist_item_done', 'Tick (done: true) or untick a checklist item.', 'setChecklistItemDone', 'setChecklistItemDone', 'call', ok);
  passThrough('add_comment', "Comment on a card and return the comment's id.", 'addComment', 'addComment', 'call', asId);
  passThrough(
    'delete_card',
    'Delete a card (creator only) with its checklist, labels and comments. Prefer set_card archived: true to hide.',
    'deleteCard',
    'deleteCard',
    'call',
    ok,
  );

  return server;
}

async function main() {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
