import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Outlet, useSearchParams } from "react-router-dom";
import styled from "styled-components";
import { useToast } from "@calimero-network/mero-design";
import { CreateWorkspaceDialog, InviteDialog } from "@calimero-network/mero-react";
import { appOnlyInviteNote } from "@calimero-apps/connect";
import { lastUsedName } from "@calimero-apps/names";
import { FeedConnect, reviewRelease, useFeedSync, useNodeShieldApp } from "@calimero-apps/passkey";
import "@calimero-apps/passkey/passkey.css";
import { tokens as t } from "../../theme";
import { useWorkspace } from "../../hooks/useWorkspace";
import { useIssues } from "../../hooks/useItems";
import { useSignedIn } from "../../sessionContext";
import { useFeedApp } from "../../feed";
import { APP_PACKAGE, PRODUCT_NAME } from "../../config";
import { inviteLinkBase } from "../../workspaces";
import { finishOrgConsent } from "../../orgConsent";
import { makeAliases } from "../../hooks/useAliases";
import { assigneeValues } from "../../utils/assignee";
import { describeError } from "../../utils/errors";
import Shell from "../../components/Shell";
import NewIssueModal from "../../components/NewIssueModal";
import AddRepoDialog from "../../components/AddRepoDialog";
import NsEmptyState from "../../components/NsEmptyState";
import AliasGate from "../../components/AliasGate";
import { IconPlus, IconRepo } from "../../components/icons";
import type { AppCtx, Filters } from "./appContext";

const EMPTY_FILTERS: Filters = {
  status: "",
  priority: "",
  assignee: "",
  label: "",
};

/**
 * Tracker root: owns workspace resolution (namespace + repo), the issue data
 * hook scoped to the active repo, filter state, and every modal. Onboarding is
 * explicit: no active namespace -> full-pane empty state (with a picker if
 * namespaces exist); a namespace with no repo -> add-repo prompt; a member
 * with no name in the workspace (one made before names were asked on creating
 * or joining it) -> blocking alias gate, once per workspace.
 */
const CREATE_LABELS = {
  title: "New workspace",
  subtitle: "Name your team workspace. You will add repositories to it next.",
  nameLabel: "Workspace name",
  namePlaceholder: "e.g. Platform team",
  selfLabel: "Your name in this workspace",
  selfPlaceholder: "e.g. ronit",
};

const INVITE_LABELS = { title: "Invite to workspace" };

export default function AppPage(): React.ReactElement | null {
  const { client, target, after, source, sourcePending, passkey } = useSignedIn();
  const ws = useWorkspace();
  const feedApp = useFeedApp();
  useFeedSync(feedApp, ws.activeNs || null);
  useNodeShieldApp(ws.activeRepo, source);
  const toast = useToast();
  const [searchParams] = useSearchParams();

  // The signed-in ACCOUNT: what the contract records as `createdBy` and
  // `author`, what member names are keyed by, and what every "is this mine"
  // gate compares against.
  const currentUser = ws.selfIdentity;
  const selfMember = ws.selfIdentity;
  const myIssues = searchParams.get("assignee") === "me";

  const aliases = useMemo(
    () =>
      makeAliases(
        ws.memberNames,
        ws.setMemberName,
        ws.refetchMembers,
        ws.membersLoading,
        ws.membersLoaded,
      ),
    [
      ws.memberNames,
      ws.setMemberName,
      ws.refetchMembers,
      ws.membersLoading,
      ws.membersLoaded,
    ],
  );

  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const setFilter = useCallback((patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
  }, []);
  const clearFilters = useCallback(() => setFilters(EMPTY_FILTERS), []);

  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const effectiveAssignees = useMemo(
    () => assigneeValues(myIssues ? selfMember : filters.assignee, ws.memberNames),
    [myIssues, selfMember, filters.assignee, ws.memberNames],
  );
  const hookFilters = useMemo(
    () => ({
      status: filters.status,
      assignees: effectiveAssignees,
      label: filters.label,
    }),
    [filters.status, effectiveAssignees, filters.label],
  );

  const data = useIssues({
    client,
    appId: ws.activeRepo,
    filters: hookFilters,
    after,
  });

  // One toast per distinct problem, not one per failed read.
  //
  // `data.error` is a fresh Error object on every failure; this dedupe stops a
  // repeating failure (a burst of events, each refetch failing) from stacking up.
  //
  // Keyed on the MESSAGE rather than the object: identical text is the same
  // problem as far as anyone reading it is concerned. Cleared when the error
  // does, so the same failure recurring after a recovery is reported again.
  const lastToastRef = useRef<string | null>(null);
  useEffect(() => {
    if (!data.error) {
      lastToastRef.current = null;
      return;
    }
    const description = describeError(data.error);
    if (description === lastToastRef.current) return;
    lastToastRef.current = description;
    toast.show({ variant: "error", description });
  }, [data.error, toast]);

  // Back from the node's consent page: say what came of the change.
  const consentChecked = useRef(false);
  useEffect(() => {
    if (consentChecked.current) return;
    consentChecked.current = true;
    void finishOrgConsent(client).then((notice) => {
      if (notice) toast.show({ variant: notice.variant, description: notice.description });
    });
  }, [client, toast]);

  const [showNew, setShowNew] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [showCreateNs, setShowCreateNs] = useState(false);
  const [showAddRepo, setShowAddRepo] = useState(false);

  const openNewIssue = useCallback(() => setShowNew(true), []);
  const openInvite = useCallback(() => setShowInvite(true), []);

  // `C` opens New issue; `/` focuses search. `Esc` closes an open New-issue
  // modal. Ignore while typing or when any other modal/gate is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const anyModal = showNew || showInvite || showCreateNs || showAddRepo;
      if (e.key === "Escape" && showNew) {
        setShowNew(false);
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if ((e.key === "c" || e.key === "C") && !anyModal && !typing) {
        e.preventDefault();
        setShowNew(true);
      }
      if (e.key === "/" && !anyModal && !typing) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showNew, showInvite, showCreateNs, showAddRepo]);

  const createIssue = useCallback(
    async (
      title: string,
      summary: string,
      impact: string,
      repro: string,
      resolutionCriteria: string,
      priority: string,
      labels: string[],
    ) => {
      try {
        await data.createIssue(
          title,
          summary,
          impact,
          repro,
          resolutionCriteria,
          priority,
          labels,
        );
      } catch (err) {
        toast.show({ variant: "error", description: describeError(err) });
        throw err;
      }
    },
    [data, toast],
  );

  const totalIssues = Object.values(data.counts).reduce((a, b) => a + b, 0);
  const membersCount = Math.max(ws.members.length, 1);
  const activeRepoName =
    ws.repos.find((r) => r.contextId === ws.activeRepo)?.name ?? null;

  const ctx: AppCtx = {
    feedApp,
    data,
    currentUser,
    members: ws.members,
    aliases,
    filters,
    myIssues,
    repoUrl: ws.repoUrl,
    searchQuery,
    setSearchQuery,
    setFilter,
    clearFilters,
    openNewIssue,
    openInvite,
    ws,
  };

  const sidebar = {
    totalIssues,
    membersCount,
    currentUser,
    currentUserLabel: selfMember ? aliases.resolve(selfMember) : "",
    currentUserHasAlias: selfMember ? aliases.hasAlias(selfMember) : false,
    namespaces: ws.namespaces,
    activeNs: ws.activeNs,
    onSelectNamespace: ws.selectNamespace,
    onNewNamespace: () => setShowCreateNs(true),
    repos: ws.repos,
    activeRepo: ws.activeRepo,
    onSelectRepo: ws.selectRepo,
    onAddRepo: () => setShowAddRepo(true),
    canAddRepo: ws.roles.canAddRepo,
  };

  // Shared modals rendered regardless of which pane is up, so the empty-state
  // and the workspace both drive the same dialogs.
  const dialogs = (
    <>
      <FeedConnect
        {...feedApp}
        target={target}
        appName="Issue Tracker"
        noun={["board", "boards"]}
        env={import.meta.env}
      />
      <CreateWorkspaceDialog
        client={client}
        passkey={passkey()}
        release={sourcePending ? null : (reviewRelease(source) ?? { package: APP_PACKAGE })}
        defaultSelfName={lastUsedName()}
        open={showCreateNs}
        onClose={() => setShowCreateNs(false)}
        onCreated={async (created) => {
          setShowCreateNs(false);
          const notice = await ws.workspaceCreated(created);
          if (notice) toast.show({ variant: "warning", description: notice });
        }}
        labels={CREATE_LABELS}
      />

      {ws.activeNs && (
        <InviteDialog
          client={client}
          passkey={passkey()}
          org={ws.activeNs}
          teams={ws.inviteTeams}
          appName={PRODUCT_NAME}
          inviterName={(selfMember && aliases.resolve(selfMember)) || undefined}
          labels={{
            ...INVITE_LABELS,
            ...(ws.roles.appOnly && { note: appOnlyInviteNote(PRODUCT_NAME) }),
          }}
          linkBase={inviteLinkBase(ws.activeNs)}
          open={showInvite && ws.membersLoaded}
          onClose={() => setShowInvite(false)}
        />
      )}

      {showAddRepo && (
        <AddRepoDialog
          onAdd={ws.addRepo}
          releasePending={ws.sourcePending}
          onClose={() => setShowAddRepo(false)}
        />
      )}
    </>
  );

  // Moving to the frontend of the release the open repo runs.
  if (ws.leaving) return null;

  // The workspace list has not answered yet: hold off rather than flash the
  // picker.
  if (!ws.activeNs && ws.namespacesPending) return null;

  // No active namespace (none yet, or a stale/invalid prior choice): never
  // silently enter one, and never fall through to the Shell either - that
  // flashed the repo UI over an empty workspace. Onboarding also offers a
  // picker when namespaces exist.
  if (!ws.activeNs) {
    return (
      <>
        <NsEmptyState
          namespaces={ws.namespaces}
          onSelect={ws.selectNamespace}
          onCreate={() => setShowCreateNs(true)}
          failed={ws.namespacesFailed}
          onRetry={ws.retryNamespaces}
          loadOtherOrgs={ws.loadOtherOrgs}
          onConnect={ws.connectOrg}
          releasePending={ws.sourcePending}
        />
        {dialogs}
      </>
    );
  }

  const aliasGate = (
    <AliasGate
      namespaceId={ws.activeNs}
      identity={ws.selfIdentity}
      orgName={ws.memberNames.get(ws.selfIdentity) ?? ""}
      membersLoaded={ws.membersLoaded}
      onSave={ws.setMemberName}
    />
  );

  return (
    <Shell
      sidebar={sidebar}
      repoName={activeRepoName}
      repoUrl={ws.repoUrl}
      onNewIssue={openNewIssue}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      searchInputRef={searchInputRef}
    >
      {ws.activeRepo ? (
        <Ready data-testid="workspace-ready">
          <Outlet context={ctx} />
        </Ready>
      ) : (
        <RepoGate>
          <div className="panel">
            <span className="mark">
              <IconRepo />
            </span>
            <h2>No repository yet</h2>
            <p>
              Add a repository to this workspace to start tracking its issues.
            </p>
            {ws.roles.canAddRepo ? (
              <button
                className="primary"
                data-testid="repo-add-cta"
                onClick={() => setShowAddRepo(true)}
              >
                <IconPlus size={13} /> Add a repository
              </button>
            ) : (
              // Honest dead end rather than a button that 403s: the person
              // cannot fix this themselves, so say who can.
              <p className="gated" data-testid="repo-add-denied">
                Ask a workspace admin to add one, or to give you permission to
                add repositories.
              </p>
            )}
          </div>
        </RepoGate>
      )}

      {aliasGate}
      {dialogs}
      {showNew && (
        <NewIssueModal
          repoName={activeRepoName}
          onCreate={createIssue}
          onClose={() => setShowNew(false)}
        />
      )}
    </Shell>
  );
}

// Fills the main column and carries the workspace-ready marker the e2e harness
// waits on. Each routed view lays out its own frosted panels and cards on the
// page ground, under the floating header.
//
// ⚠️ No backdrop-filter, filter or transform here: any of them makes this pane
// the containing block for the position: fixed overlays the routed views
// render (delete confirm, set alias), shrinking them to the pane.
const Ready = styled.div`
  display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; min-width: 0;
`;
const RepoGate = styled.div`
  flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px;
  .panel {
    max-width: 420px; text-align: center; padding: 36px 32px;
    background: ${t.color.glass}; border: 1px solid ${t.color.edge}; border-radius: ${t.radiusModal};
    -webkit-backdrop-filter: ${t.blur}; backdrop-filter: ${t.blur}; box-shadow: ${t.shadow};
    .mark {
      display: inline-grid; place-items: center; width: 48px; height: 48px; margin-bottom: 16px;
      border-radius: 16px; background: ${t.color.panel}; color: ${t.color.accentText}; box-shadow: ${t.shadowCard};
    }
    h2 { font-size: 21px; font-weight: 700; letter-spacing: -0.03em; margin: 0 0 8px; }
    p { font-size: 13.5px; color: ${t.color.text2}; margin: 0 0 22px; line-height: 1.55; }
    p.gated { margin: 0; font-style: italic; }
    .primary {
      display: inline-flex; align-items: center; gap: 6px;
      background: ${t.color.accent}; color: ${t.color.onAccent}; border: 1px solid transparent;
      border-radius: ${t.radiusPill}; font-family: inherit; font-size: 13.5px; font-weight: 600; min-height: 40px; padding: 0 20px; cursor: pointer;
      box-shadow: 0 10px 24px -12px rgba(14, 18, 34, 0.6);
      &:hover { background: ${t.color.accentHover}; }
    }
  }
`;
