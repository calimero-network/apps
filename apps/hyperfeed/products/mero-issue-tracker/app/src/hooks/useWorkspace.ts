/**
 * The active workspace (an org) and project (an app instance in it), the
 * people in the workspace, and the active project's URL.
 *
 * v1 resolved these from a node: the installed application, its namespaces,
 * their contexts, group members and aliases, kept live by the node's sync
 * stream. On Calimero 1.0 the account's orgs come from `/me`, a workspace's
 * projects from `listApps` (this app's bundle in dev, its package in production)
 * filtered by org, and members and their names from `getOrg`. Nothing has to
 * replicate before it shows, so v1's "syncing" and "warming up" states are gone;
 * org-level changes (a new project, a new member) are re-read when the window
 * regains focus.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { describeError, openAtPending, otherOrgs, takeOpenAt, type OtherOrg } from '@calimero-apps/connect';
import { setOrgName } from '@calimero-apps/names';
import { useInstanceRelease } from '@calimero-apps/passkey';

import { type UseMemberRolesReturn } from '@calimero-apps/workspace';
import { APP_ROUTE } from '../config';
import { useSignedIn } from '../sessionContext';
import { MeroIssueTrackerClient } from '../generated/client';
import { toProject } from '../tracker';
import {
  addProject as addProjectTo,
  findOrg,
  finishWorkspace,
  leaveWorkspace,
  leaveWorkspaceOrg,
  listProjects,
  listWorkspaces,
  readMembers,
  type OrgMembers,
  type ProjectEntry,
  type Workspace,
} from '../workspaces';
import { useMemberRoles } from './useMemberRoles';
import {
  JOINED_EVENT,
  readActiveNs,
  readActiveProject,
  writeActiveNs,
  writeActiveProject,
} from './workspacePersistence';

export type { ProjectEntry, Workspace };

export interface UseWorkspaceReturn {
  /** The account's other orgs, where this app may be added ("Connect to an existing organization"). */
  loadOtherOrgs: () => Promise<OtherOrg[]>;
  /** Adds this app (a first instance) to `org` and selects it. Throws on failure. */
  connectOrg: (org: OtherOrg) => Promise<void>;
  /** The workspace list has not answered yet: an empty list is not "no workspaces". */
  namespacesPending: boolean;
  /** The workspace list failed: an empty list is not "no workspaces" either. */
  namespacesFailed: boolean;
  retryNamespaces: () => void;

  namespaces: Workspace[];
  activeNs: string | null;
  selectNamespace: (id: string) => void;
  /** Finishes a workspace the node approved (its team, your name in it) and opens it. Answers a notice to show, or `null`. */
  workspaceCreated: (created: { orgId: string; selfName: string }) => Promise<string | null>;
  /** The newest release is still being read: creates (workspace, project, connect) wait for it. */
  sourcePending: boolean;
  /** The teams an invite to the open workspace names: this app's, where it has one. */
  inviteTeams: string[];
  /**
   * The signed-in account leaves the open workspace (a passkey step-up): in
   * an org that keeps its apps apart, Hyperfeed Issues only; when that was
   * their last app there and `alsoOrg()` agrees, the organization too.
   * Elsewhere the organization. The workspace is closed afterwards. Throws
   * on failure.
   */
  leaveWorkspace: (alsoOrg: () => boolean) => Promise<{ left: 'app' | 'org'; lastApp: boolean }>;

  projects: ProjectEntry[];
  activeProject: string | null;
  /** The open project runs another release: this page is moving to its frontend. */
  leaving: boolean;
  selectProject: (id: string) => void;
  addProject: (name: string, link: string) => Promise<string | null>;
  addProjectError: Error | null;
  projectsLoading: boolean;

  /** The signed-in ACCOUNT: what `createdBy` and `author` name. */
  selfIdentity: string;
  /** Everyone who has this app in the workspace (its app team, else the org), people only. */
  members: string[];
  memberNames: Map<string, string>;
  roles: UseMemberRolesReturn;
  membersLoading: boolean;
  membersLoaded: boolean;
  setMemberName: (name: string) => Promise<void>;
  refetchMembers: () => Promise<void>;

  /** The active project's URL (shared state), '' when unset. */
  link: string;
  setLink: (url: string) => Promise<void>;
}

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(describeError(e));
}

export function useWorkspace(): UseWorkspaceReturn {
  const { client, accountId, source, sourcePending, passkey, after } = useSignedIn();
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  // ── workspaces ────────────────────────────────────────────────────────────
  const [namespaces, setNamespaces] = useState<Workspace[]>([]);
  const [namespacesPending, setNamespacesPending] = useState(true);
  const [namespacesFailed, setNamespacesFailed] = useState(false);
  const [activeNs, setActiveNs] = useState<string | null>(null);
  const activeRef = useRef<string | null>(null);
  activeRef.current = activeNs;

  const loadNamespaces = useCallback(async (): Promise<Workspace[] | null> => {
    try {
      const list = await listWorkspaces(client, source);
      setNamespaces(list);
      setNamespacesFailed(false);
      // Out of the open workspace (removed, or left elsewhere): close it and
      // go back to the workspace list, rather than failing every read in it.
      const open = activeRef.current;
      if (open && !list.some((n) => n.namespaceId === open)) {
        writeActiveNs(null);
        activeRef.current = null;
        setActiveNs(null);
      }
      return list;
    } catch {
      setNamespacesFailed(true);
      return null;
    } finally {
      setNamespacesPending(false);
      after();
    }
  }, [client, source, after]);

  // The workspace chosen last time, if this account is still in it. Never one
  // picked silently: with none, the onboarding screen offers the list.
  // A Hyperfeed row's place wins over it, and is found first, so the last
  // workspace does not flash by: the row's project, at its issue.
  const start = useCallback(
    async (live: () => boolean = () => true) => {
      const at = openAtPending();
      const org = at && (await findOrg(client, source, at.app).catch(() => null));
      const list = await loadNamespaces();
      // Kept while the list cannot be read: a retry still opens it.
      if (!list || !live()) return;
      if (at) takeOpenAt();
      if (at && org && list.some((n) => n.namespaceId === org)) {
        const { app, item } = at;
        writeActiveProject(org, app);
        writeActiveNs(org);
        setActiveNs(org);
        navigateRef.current(`${APP_ROUTE}/${item ? `issues/${encodeURIComponent(item)}` : ''}`, { replace: true });
        return;
      }
      const remembered = readActiveNs();
      setActiveNs((current) => current ?? (list.some((n) => n.namespaceId === remembered) ? remembered : null));
    },
    [client, source, loadNamespaces],
  );
  useEffect(() => {
    let live = true;
    void start(() => live);
    return () => {
      live = false;
    };
  }, [start]);

  const selectNamespace = useCallback((id: string) => {
    writeActiveNs(id);
    setActiveNs(id);
  }, []);

  // An invitation just redeemed: re-read the list and open that workspace.
  useEffect(() => {
    const onJoined = (e: Event) => {
      const org = (e as CustomEvent<string>).detail;
      void loadNamespaces().then(() => selectNamespace(org));
    };
    window.addEventListener(JOINED_EVENT, onJoined);
    return () => window.removeEventListener(JOINED_EVENT, onJoined);
  }, [loadNamespaces, selectNamespace]);

  const workspaceCreated = useCallback(
    async ({ orgId, selfName }: { orgId: string; selfName: string }): Promise<string | null> => {
      const { warning } = await finishWorkspace(client, orgId, passkey, source);
      // Your name in the new workspace, before it opens so the name gate never
      // shows. Best effort: the gate asks for it on entering if this fails.
      if (selfName.trim()) await setOrgName(client, orgId, accountId, selfName).catch(() => {});
      await loadNamespaces();
      selectNamespace(orgId);
      after();
      return warning;
    },
    [client, source, accountId, passkey, loadNamespaces, selectNamespace, after],
  );


  // "Connect to an existing organization": this app goes into an org the
  // account has for another app only on this explicit choice, with a first one.
  const loadOtherOrgs = useCallback(async () => {
    try {
      return await otherOrgs(client, source);
    } finally {
      after();
    }
  }, [client, source, after]);
  const connectOrg = useCallback(
    async (org: OtherOrg) => {
      try {
        await addProjectTo(client, source, org.orgId, 'Issues', '', passkey, after);
      } finally {
        after();
      }
      await loadNamespaces();
      selectNamespace(org.orgId);
    },
    [client, source, passkey, after, loadNamespaces, selectNamespace],
  );

  // ── projects ─────────────────────────────────────────────────────────────────
  const [projects, setProjects] = useState<ProjectEntry[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [activeProject, setActiveProject] = useState<string | null>(null);
  // A project is an app instance, served the frontend of the release it runs.
  // The one picked is stored (`writeActiveProject`), else it is the list's
  // first, so the other release reopens it.
  const leaving = useInstanceRelease(client, activeProject);
  const [addProjectError, setAddProjectError] = useState<Error | null>(null);

  const loadProjects = useCallback(async () => {
    if (!activeNs) {
      setProjects([]);
      setActiveProject(null);
      return;
    }
    setProjectsLoading(true);
    try {
      const list = await listProjects(client, source, activeNs);
      setProjects(list);
      setActiveProject((current) => {
        if (current && list.some((r) => r.contextId === current)) return current;
        const remembered = readActiveProject(activeNs);
        if (remembered && list.some((r) => r.contextId === remembered)) return remembered;
        return list[0]?.contextId ?? null;
      });
    } catch {
      // Kept as it was: the next focus tries again.
    } finally {
      setProjectsLoading(false);
      after();
    }
  }, [client, source, activeNs, after]);

  useEffect(() => {
    setActiveProject(null);
    setProjects([]);
    void loadProjects();
    // Only on a workspace change; `loadProjects` changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNs]);

  const selectProject = useCallback(
    (id: string) => {
      if (activeNs) writeActiveProject(activeNs, id);
      setActiveProject(id);
    },
    [activeNs],
  );

  const addProject = useCallback(
    async (name: string, link: string): Promise<string | null> => {
      if (!activeNs) return null;
      setAddProjectError(null);
      try {
        const id = await addProjectTo(client, source, activeNs, name, link, passkey, after);
        await loadProjects();
        selectProject(id);
        return id;
      } catch (e) {
        setAddProjectError(asError(e));
        throw e;
      } finally {
        after();
      }
    },
    [client, source, passkey, activeNs, loadProjects, selectProject, after],
  );

  // ── members ───────────────────────────────────────────────────────────────
  const [org, setOrg] = useState<OrgMembers | null>(null);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const orgFor = useRef<string | null>(null);

  const refetchMembers = useCallback(async () => {
    if (!activeNs) return;
    setMembersLoading(true);
    try {
      const next = await readMembers(client, activeNs, source);
      if (orgFor.current === activeNs) setOrg(next);
    } catch {
      /* the last answer stays; the next focus tries again */
    } finally {
      setMembersLoading(false);
      setMembersLoaded(true);
      after();
    }
  }, [client, activeNs, source, after]);

  useEffect(() => {
    orgFor.current = activeNs;
    setOrg(null);
    setMembersLoaded(false);
    void refetchMembers();
  }, [activeNs, refetchMembers]);

  const roles = useMemberRoles({
    client,
    org: activeNs,
    self: accountId,
    state: org,
    refetch: refetchMembers,
    passkey,
    after,
    source,
  });

  const setMemberName = useCallback(
    async (name: string) => {
      if (!activeNs) return;
      try {
        await setOrgName(client, activeNs, accountId, name);
      } finally {
        after();
      }
      await refetchMembers();
    },
    [client, activeNs, accountId, refetchMembers, after],
  );

  // ── the active project's URL ─────────────────────────────────────────────────
  const [link, setLinkState] = useState('');
  const board = useMemo(
    () => (activeProject ? new MeroIssueTrackerClient(client, activeProject, { after }) : null),
    [client, activeProject, after],
  );
  useEffect(() => {
    setLinkState('');
    if (!board) return;
    let live = true;
    board
      .getProject()
      .then(toProject)
      .then((info) => {
        if (live) setLinkState(info.link);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [board]);
  const setLink = useCallback(
    async (url: string) => {
      if (!board) return;
      await board.setLink({ url });
      setLinkState(url);
    },
    [board],
  );

  const leave = useCallback(
    async (alsoOrg: () => boolean) => {
      if (!activeNs) throw new Error('No workspace is open.');
      const org = activeNs;
      try {
        const left = await leaveWorkspace(client, org, source, passkey, accountId);
        if (left.left === 'app' && left.lastApp && alsoOrg()) {
          await leaveWorkspaceOrg(client, org, passkey, accountId);
        }
        writeActiveNs(null);
        setActiveNs(null);
        await loadNamespaces();
        return left;
      } finally {
        after();
      }
    },
    [client, activeNs, source, passkey, accountId, loadNamespaces, after],
  );

  // Org-level changes have no event stream: re-read on focus.
  useEffect(() => {
    const onFocus = () => {
      void loadNamespaces();
      void loadProjects();
      void refetchMembers();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadNamespaces, loadProjects, refetchMembers]);

  const members = useMemo(
    () => (org?.people ?? []).filter((a) => a !== accountId).sort(),
    [org, accountId],
  );

  return {
    loadOtherOrgs,
    connectOrg,
    namespacesPending,
    namespacesFailed,
    retryNamespaces: () => void start(),
    namespaces,
    activeNs,
    selectNamespace,
    workspaceCreated,
    sourcePending,
    inviteTeams: org?.appTeam ? [org.appTeam] : [],
    leaveWorkspace: leave,
    projects,
    activeProject,
    leaving,
    selectProject,
    addProject,
    addProjectError,
    projectsLoading,
    selfIdentity: accountId,
    members: [accountId, ...members],
    memberNames: org?.names ?? new Map(),
    roles,
    membersLoading,
    membersLoaded,
    setMemberName,
    refetchMembers,
    link,
    setLink,
  };
}
