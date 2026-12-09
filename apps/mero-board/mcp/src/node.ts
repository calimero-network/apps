/**
 * The cluster side: one `CalimeroClient` per process, the workspace and
 * folder resolution, and the contract's methods by their ABI (camelCase) names.
 */
import { createClient, type Target } from '@calimero-apps/connect';
import { AppError, CalimeroClient, CalimeroError, TrapError } from '@calimero-network/mero-js';

import type { Config } from './config.ts';

/** What the server uses of the client: its generated route methods (a fake in tests). */
export interface Client {
  apps: Pick<CalimeroClient['apps'], 'call' | 'view' | 'list' | 'create'>;
  auth: Pick<CalimeroClient['auth'], 'me'>;
}

export interface ResolvedTarget {
  /** The folder: an app instance id. */
  appId: string;
}

/** A folder: an instance of this app in the workspace's organization. */
export interface WorkspaceFolder {
  appId: string;
  name: string;
}

/**
 * A client for the configured cluster, acting with the API key. Made through
 * `@calimero-apps/connect`'s `createClient`, so every node is attested under the
 * same `policyFor` the apps' frontends use before anything is sent.
 */
export async function connect(cfg: Config): Promise<Client> {
  const client = await createClient(connectTarget(cfg.target));
  client.useApiKey(cfg.apiKey);
  return client;
}

/** The configured target as `@calimero-apps/connect` names it. */
export function connectTarget(t: Config['target']): Target {
  if (t.kind === 'local') return { kind: 'local', nodes: [...t.nodes] };
  if (t.kind === 'node') {
    // An attested node reached by URL: no directory, the first node's host names it.
    return {
      kind: 'cloud',
      cluster: new URL(t.nodes[0] as string).host,
      direct: true,
      nodes: [...t.nodes],
      minReleaseVersion: t.minReleaseVersion,
    };
  }
  return {
    kind: 'cloud',
    cluster: t.cluster,
    minReleaseVersion: t.minReleaseVersion,
    ...(t.zone ? { zone: t.zone } : {}),
    ...(t.directory ? { directory: t.directory } : {}),
  };
}

/** The node's refusal as one line an agent can act on. */
export function describe(err: unknown): string {
  if (err instanceof AppError) {
    const fields = Object.keys(err.fields).length ? ` ${JSON.stringify(err.fields)}` : '';
    return `${err.appCode}${fields}`;
  }
  if (err instanceof TrapError) return `the app aborted the call (${err.kind || 'trap'})`;
  if (err instanceof CalimeroError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/** A call: through the app's log. Answers the method's result. */
export async function callMethod<T = unknown>(
  client: Client,
  target: ResolvedTarget,
  method: string,
  args: Record<string, unknown>,
): Promise<T> {
  return (await client.apps.call({ app: target.appId, method, args })).result as T;
}

/** A view: answered by a node without writing. */
export async function viewMethod<T = unknown>(
  client: Client,
  target: ResolvedTarget,
  method: string,
  args: Record<string, unknown>,
): Promise<T> {
  return (await client.apps.view({ app: target.appId, method, args })).result as T;
}

/** The workspace (organization) BOARD_WORKSPACE names, by id or name, among the account's. */
export async function findWorkspace(client: Client, cfg: Config): Promise<{ orgId: string; name: string }> {
  const wanted = cfg.workspaceRaw;
  if (!wanted) throw new Error('BOARD_WORKSPACE is not set.');
  const me = (await client.auth.me()) as { orgs?: Array<{ orgId: string; name: string }> };
  const orgs = me.orgs ?? [];
  const match = orgs.find((o) => o.orgId === wanted || o.name === wanted);
  if (!match) {
    const available = orgs.map((o) => o.name || o.orgId).join(', ') || '(none)';
    throw new Error(`Workspace "${wanted}" not found. Available workspaces: ${available}`);
  }
  return match;
}

/** The folders of `org`: instances of this app (its package, or the dev bundle) in that org, by name. */
export async function listWorkspaceFolders(client: Client, cfg: Config, org: string): Promise<WorkspaceFolder[]> {
  const filter = typeof cfg.source === 'string' ? { bundle: cfg.source } : { package: cfg.source.package };
  const { apps } = await client.apps.list(filter);
  return apps
    .filter((a) => a.org === org)
    .map((a) => ({ appId: a.appId, name: a.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Picks a folder: an explicit `wanted` name (folder param or BOARD_FOLDER),
 * else the workspace's only folder, else an error listing what's available.
 */
export function pickFolder(folders: WorkspaceFolder[], wanted?: string): WorkspaceFolder {
  if (wanted) {
    const match = folders.find((f) => f.name === wanted);
    if (match) return match;
    const available = folders.map((f) => f.name).join(', ') || '(none)';
    throw new Error(`Folder "${wanted}" not found. Available folders: ${available}`);
  }
  if (folders.length === 1) return folders[0] as WorkspaceFolder;
  if (folders.length === 0) {
    throw new Error('No folders found in this workspace. Add one with add_folder or in the app.');
  }
  const available = folders.map((f) => f.name).join(', ');
  throw new Error(`Multiple folders exist; pass "folder" or set BOARD_FOLDER. Available folders: ${available}`);
}

/** A cached folder list; `invalidate()` drops the cached list so the next call re-lists. */
export type FolderLister = (() => Promise<WorkspaceFolder[]>) & { invalidate: () => void };

/**
 * The configured workspace's folders, cached for the process lifetime but only
 * on success: a rejected promise must not stick, or one transient startup
 * failure (cluster not up yet, network blip) bricks every later call.
 * `invalidate()` forgets the folder list (not the workspace), for after a
 * folder is added here or elsewhere.
 */
export function createFolderLister(cfg: Config, getClient: () => Promise<Client>): FolderLister {
  let workspaceCached: Promise<string> | null = null;
  const workspace = () =>
    (workspaceCached ??= getClient()
      .then((client) => findWorkspace(client, cfg))
      .then((org) => org.orgId)
      .catch((err) => {
        workspaceCached = null;
        throw err;
      }));

  let foldersCached: Promise<WorkspaceFolder[]> | null = null;
  const list = () =>
    (foldersCached ??= (async () => {
      const org = await workspace();
      return listWorkspaceFolders(await getClient(), cfg, org);
    })().catch((err) => {
      foldersCached = null;
      throw err;
    }));
  return Object.assign(list, {
    invalidate: () => {
      foldersCached = null;
    },
  });
}

/** A per-call target resolver; `invalidate()` forgets every cached folder and target. */
export type TargetResolver = ((folderParam?: string) => Promise<ResolvedTarget>) & { invalidate: () => void };

/**
 * The folder a tool call targets: BOARD_APP pins one (the `folder` param is
 * then ignored); otherwise `folder`, BOARD_FOLDER, or the workspace's only
 * folder. Cached per folder name, only on success. A named folder missing from
 * the cached list triggers ONE fresh listing before the miss is reported, so a
 * folder added in the app (or by another process) is found without a restart.
 */
export function createTargetResolver(cfg: Config, listFolders: FolderLister): TargetResolver {
  if (cfg.appRaw) {
    const pinned = cfg.appRaw;
    const resolvePinned = async (folderParam?: string) => {
      // stderr only - stdout is reserved for the MCP protocol stream.
      if (folderParam) console.error(`[board-mcp] folder "${folderParam}" ignored - BOARD_APP pins one folder.`);
      return { appId: pinned };
    };
    return Object.assign(resolvePinned, { invalidate: () => {} });
  }

  const targetCache = new Map<string, Promise<ResolvedTarget>>();
  const pick = async (wanted: string | undefined): Promise<WorkspaceFolder> => {
    const folders = await listFolders();
    if (!wanted || folders.some((f) => f.name === wanted)) return pickFolder(folders, wanted);
    // A miss on a named folder: the cached list may predate it. Re-list once.
    listFolders.invalidate();
    return pickFolder(await listFolders(), wanted);
  };
  const resolve = (folderParam?: string) => {
    const key = folderParam ?? '';
    let cached = targetCache.get(key);
    if (!cached) {
      cached = (async () => {
        const folder = await pick(folderParam?.trim() || cfg.folderDefault);
        return { appId: folder.appId };
      })().catch((err) => {
        targetCache.delete(key);
        throw err;
      });
      targetCache.set(key, cached);
    }
    return cached;
  };
  return Object.assign(resolve, {
    invalidate: () => {
      targetCache.clear();
      listFolders.invalidate();
    },
  });
}
