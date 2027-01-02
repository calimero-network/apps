/**
 * The active help desk's organization and desk (an app instance in it), and
 * the agents in the organization: Hyperfeed CRM's workspace hook, with its
 * pipelines as desks.
 *
 * The account's orgs come from `/me`, an org's desks from `listApps` (this
 * app's bundle in dev, its package in production) filtered by org, and agents
 * and their names from `getOrg`. Org-level changes (a new desk, a new agent)
 * are re-read when the window regains focus.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { describeError, otherOrgs, type OtherOrg } from '@calimero-apps/connect';
import { setOrgName } from '@calimero-apps/names';
import { useInstanceRelease } from '@calimero-apps/passkey';

import { useSignedIn } from '../sessionContext';
import {
  addDesk as addDeskTo,
  findOrg,
  finishOrganization,
  leaveHelpDesk,
  leaveHelpDeskOrg,
  listDesks,
  listOrganizations,
  readMembers,
  removeAgent,
  type DeskEntry,
  type OrgMembers,
  type Organization,
} from '../workspaces';
import {
  JOINED_EVENT,
  readActiveDesk,
  readActiveOrg,
  takeLegacyDesk,
  writeActiveDesk,
  writeActiveOrg,
} from './workspacePersistence';

export type { DeskEntry, Organization };

/** The name a desk gets when the welcome panel makes the first one. */
export const FIRST_DESK_NAME = 'Support';

export interface UseWorkspaceReturn {
  /** The account's other orgs, where a desk may be added ("Connect an existing organization"). */
  loadOtherOrgs: () => Promise<OtherOrg[]>;
  /** Adds a first desk to `org` and opens it. Throws on failure. */
  connectOrg: (org: OtherOrg) => Promise<void>;
  /** The organization list has not answered yet: an empty list is not "no organizations". */
  orgsPending: boolean;
  /** The organization list failed: an empty list is not "no organizations" either. */
  orgsFailed: boolean;
  retryOrgs: () => void;

  orgs: Organization[];
  activeOrg: string | null;
  selectOrg: (id: string) => void;
  /**
   * Finishes an organization the node approved (its team, your name in it),
   * makes its first desk and opens it. Answers a notice to show, or `null`.
   */
  orgCreated: (created: { orgId: string; selfName: string }) => Promise<string | null>;
  /** The newest release is still being read: creates (organization, desk, connect) wait for it. */
  sourcePending: boolean;
  /** The teams an invite to the open organization names: this app's, where it has one. */
  inviteTeams: string[];
  /** The signed-in account leaves the open help desk; the organization too when `alsoOrg()` agrees. */
  leave: (alsoOrg: () => boolean) => Promise<{ left: 'app' | 'org'; lastApp: boolean }>;
  /** Takes an agent out of the help desk (owners and admins). */
  remove: (account: string) => Promise<'app' | 'org'>;

  desks: DeskEntry[];
  activeDesk: string | null;
  /** The open desk runs another release: this page is moving to its frontend. */
  leaving: boolean;
  selectDesk: (id: string) => void;
  addDesk: (name: string) => Promise<string | null>;
  desksLoading: boolean;
  /** The open organization's desks have been read at least once. */
  desksLoaded: boolean;

  /** The signed-in account. */
  self: string;
  /** Everyone who has this app in the organization (its app team, else the org), you first. */
  members: string[];
  memberNames: Map<string, string>;
  /** account -> org role. */
  roles: Map<string, string>;
  /** Owner or admin of the open organization. */
  isAdmin: boolean;
  appOnly: boolean;
  membersLoaded: boolean;
  setMemberName: (name: string) => Promise<void>;
  refetchMembers: () => Promise<void>;
}

function asError(e: unknown): Error {
  return e instanceof Error ? e : new Error(describeError(e));
}

export function useWorkspace(): UseWorkspaceReturn {
  const { client, accountId, source, sourcePending, passkey, after } = useSignedIn();

  // ── organizations ─────────────────────────────────────────────────────────
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [orgsPending, setOrgsPending] = useState(true);
  const [orgsFailed, setOrgsFailed] = useState(false);
  const [activeOrg, setActiveOrg] = useState<string | null>(null);
  const activeRef = useRef<string | null>(null);
  activeRef.current = activeOrg;

  const loadOrgs = useCallback(async (): Promise<Organization[] | null> => {
    try {
      const list = await listOrganizations(client, source);
      setOrgs(list);
      setOrgsFailed(false);
      // Out of the open organization (removed, or left elsewhere): close it.
      const open = activeRef.current;
      if (open && !list.some((n) => n.orgId === open)) {
        writeActiveOrg(null);
        activeRef.current = null;
        setActiveOrg(null);
      }
      return list;
    } catch {
      setOrgsFailed(true);
      return null;
    } finally {
      setOrgsPending(false);
      after();
    }
  }, [client, source, after]);

  // The organization chosen last time, if this account is still in it, else
  // the one holding the desk a link (`?app=`) or the old console named. Never
  // one picked silently: with none, the welcome panel offers the list.
  const start = useCallback(
    async (live: () => boolean = () => true) => {
      const legacy = takeLegacyDesk();
      const legacyOrg = legacy ? await findOrg(client, source, legacy).catch(() => null) : null;
      const list = await loadOrgs();
      if (!list || !live()) return;
      if (legacy && legacyOrg && list.some((n) => n.orgId === legacyOrg)) {
        writeActiveDesk(legacyOrg, legacy);
        writeActiveOrg(legacyOrg);
        setActiveOrg(legacyOrg);
        return;
      }
      const remembered = readActiveOrg();
      setActiveOrg((current) => current ?? (list.some((n) => n.orgId === remembered) ? remembered : null));
    },
    [client, source, loadOrgs],
  );
  useEffect(() => {
    let live = true;
    void start(() => live);
    return () => {
      live = false;
    };
  }, [start]);

  const selectOrg = useCallback((id: string) => {
    writeActiveOrg(id);
    setActiveOrg(id);
  }, []);

  // An invitation just redeemed: re-read the list and open that organization.
  useEffect(() => {
    const onJoined = (e: Event) => {
      const org = (e as CustomEvent<string>).detail;
      void loadOrgs().then(() => selectOrg(org));
    };
    window.addEventListener(JOINED_EVENT, onJoined);
    return () => window.removeEventListener(JOINED_EVENT, onJoined);
  }, [loadOrgs, selectOrg]);

  // ── desks ─────────────────────────────────────────────────────────────────
  const [desks, setDesks] = useState<DeskEntry[]>([]);
  const [desksLoading, setDesksLoading] = useState(false);
  const [desksLoaded, setDesksLoaded] = useState(false);
  const [activeDesk, setActiveDesk] = useState<string | null>(null);
  // A desk is an app instance, served the frontend of the release it runs.
  const leaving = useInstanceRelease(client, activeDesk);

  const loadDesks = useCallback(async () => {
    if (!activeOrg) {
      setDesks([]);
      setActiveDesk(null);
      return;
    }
    setDesksLoading(true);
    try {
      const list = await listDesks(client, source, activeOrg);
      setDesks(list);
      setActiveDesk((current) => {
        if (current && list.some((r) => r.appId === current)) return current;
        const remembered = readActiveDesk(activeOrg);
        if (remembered && list.some((r) => r.appId === remembered)) return remembered;
        return list[0]?.appId ?? null;
      });
    } catch {
      // Kept as it was: the next focus tries again.
    } finally {
      setDesksLoading(false);
      setDesksLoaded(true);
      after();
    }
  }, [client, source, activeOrg, after]);

  useEffect(() => {
    setActiveDesk(null);
    setDesks([]);
    setDesksLoaded(false);
    void loadDesks();
    // Only on an organization change; `loadDesks` changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrg]);

  const selectDesk = useCallback(
    (id: string) => {
      if (activeOrg) writeActiveDesk(activeOrg, id);
      setActiveDesk(id);
    },
    [activeOrg],
  );

  const addDeskIn = useCallback(
    async (org: string, name: string): Promise<string> => {
      try {
        const id = await addDeskTo(client, source, org, name, passkey);
        writeActiveDesk(org, id);
        return id;
      } catch (e) {
        throw asError(e);
      } finally {
        after();
      }
    },
    [client, source, passkey, after],
  );

  const addDesk = useCallback(
    async (name: string): Promise<string | null> => {
      if (!activeOrg) return null;
      const id = await addDeskIn(activeOrg, name);
      await loadDesks();
      selectDesk(id);
      return id;
    },
    [activeOrg, addDeskIn, loadDesks, selectDesk],
  );

  const orgCreated = useCallback(
    async ({ orgId, selfName }: { orgId: string; selfName: string }): Promise<string | null> => {
      const { warning } = await finishOrganization(client, orgId, passkey, source);
      // Your name in the organization: agents and customers see it.
      if (selfName.trim()) await setOrgName(client, orgId, accountId, selfName).catch(() => {});
      // The first desk, so the new help desk opens on a working inbox.
      let deskError: string | null = null;
      try {
        await addDeskIn(orgId, FIRST_DESK_NAME);
      } catch (e) {
        deskError = `The organization was created, but its first desk was not: ${describeError(e)}. Add one from the sidebar.`;
      }
      await loadOrgs();
      selectOrg(orgId);
      after();
      return deskError ?? warning;
    },
    [client, source, accountId, passkey, addDeskIn, loadOrgs, selectOrg, after],
  );

  // "Connect an existing organization": a desk goes into an org the account
  // has for another app only on this explicit choice.
  const loadOtherOrgs = useCallback(async () => {
    try {
      return await otherOrgs(client, source);
    } finally {
      after();
    }
  }, [client, source, after]);
  const connectOrg = useCallback(
    async (org: OtherOrg) => {
      await addDeskIn(org.orgId, FIRST_DESK_NAME);
      await loadOrgs();
      selectOrg(org.orgId);
    },
    [addDeskIn, loadOrgs, selectOrg],
  );

  // ── agents ────────────────────────────────────────────────────────────────
  const [org, setOrg] = useState<OrgMembers | null>(null);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const orgFor = useRef<string | null>(null);

  const refetchMembers = useCallback(async () => {
    if (!activeOrg) return;
    try {
      const next = await readMembers(client, activeOrg, source);
      if (orgFor.current === activeOrg) setOrg(next);
    } catch {
      /* the last answer stays; the next focus tries again */
    } finally {
      setMembersLoaded(true);
      after();
    }
  }, [client, activeOrg, source, after]);

  useEffect(() => {
    orgFor.current = activeOrg;
    setOrg(null);
    setMembersLoaded(false);
    void refetchMembers();
  }, [activeOrg, refetchMembers]);

  const setMemberName = useCallback(
    async (name: string) => {
      if (!activeOrg) return;
      try {
        await setOrgName(client, activeOrg, accountId, name);
      } finally {
        after();
      }
      await refetchMembers();
    },
    [client, activeOrg, accountId, refetchMembers, after],
  );

  const leave = useCallback(
    async (alsoOrg: () => boolean) => {
      if (!activeOrg) throw new Error('No help desk is open.');
      const open = activeOrg;
      try {
        const left = await leaveHelpDesk(client, open, source, passkey, accountId);
        if (left.left === 'app' && left.lastApp && alsoOrg()) {
          await leaveHelpDeskOrg(client, open, passkey, accountId);
        }
        writeActiveOrg(null);
        setActiveOrg(null);
        await loadOrgs();
        return left;
      } finally {
        after();
      }
    },
    [client, activeOrg, source, passkey, accountId, loadOrgs, after],
  );

  const remove = useCallback(
    async (account: string) => {
      if (!activeOrg) throw new Error('No help desk is open.');
      try {
        const how = await removeAgent(client, activeOrg, source, account, passkey);
        await refetchMembers();
        return how;
      } finally {
        after();
      }
    },
    [client, activeOrg, source, passkey, refetchMembers, after],
  );

  // Org-level changes have no event stream: re-read on focus.
  useEffect(() => {
    const onFocus = () => {
      void loadOrgs();
      void loadDesks();
      void refetchMembers();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [loadOrgs, loadDesks, refetchMembers]);

  const others = useMemo(() => (org?.people ?? []).filter((a) => a !== accountId).sort(), [org, accountId]);
  const myRole = org?.roles.get(accountId) ?? orgs.find((o) => o.orgId === activeOrg)?.role ?? '';

  return {
    loadOtherOrgs,
    connectOrg,
    orgsPending,
    orgsFailed,
    retryOrgs: () => void start(),
    orgs,
    activeOrg,
    selectOrg,
    orgCreated,
    sourcePending,
    inviteTeams: org?.appTeam ? [org.appTeam] : [],
    leave,
    remove,
    desks,
    activeDesk,
    leaving,
    selectDesk,
    addDesk,
    desksLoading,
    desksLoaded,
    self: accountId,
    members: [accountId, ...others],
    memberNames: org?.names ?? new Map(),
    roles: org?.roles ?? new Map(),
    isAdmin: myRole === 'owner' || myRole === 'admin',
    appOnly: org?.appOnly ?? false,
    membersLoaded,
    setMemberName,
    refetchMembers,
  };
}
