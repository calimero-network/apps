import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Outlet } from "react-router-dom";
import styled from "styled-components";
import { useToast } from "@calimero-network/mero-design";
import { CreateWorkspaceDialog, InviteDialog } from "@calimero-network/mero-react";
import { appOnlyInviteNote } from "@calimero-apps/connect";
import { lastUsedName } from "@calimero-apps/names";
import { FeedConnect, reviewRelease, useFeedSync, useNodeShieldApp } from "@calimero-apps/passkey";
import "@calimero-apps/passkey/passkey.css";
import { tokens as t } from "../../theme";
import { useWorkspace } from "../../hooks/useWorkspace";
import { useCrm } from "../../hooks/useCrm";
import { useFeedApp } from "../../feed";
import { useSignedIn } from "../../sessionContext";
import { APP_PACKAGE, PRODUCT_NAME } from "../../config";
import { inviteLinkBase } from "../../workspaces";
import { finishOrgConsent } from "../../orgConsent";
import { makeAliases } from "../../hooks/useAliases";
import { describeError } from "../../utils/errors";
import Shell from "../../components/Shell";
import FormsConnect from "../../components/FormsConnect";
import NewDealModal, { type NewDealInput } from "../../components/NewDealModal";
import AddPipelineDialog from "../../components/AddPipelineDialog";
import NsEmptyState from "../../components/NsEmptyState";
import AliasGate from "../../components/AliasGate";
import type { AppCtx, NewDealDefaults } from "./appContext";
import { optU64, u64 } from '../../crm';

/**
 * CRM root: owns workspace resolution (namespace + pipeline), the pipeline
 * data hook scoped to the active pipeline, the owner filter, and every modal. Onboarding is
 * explicit: no active namespace -> full-pane empty state (with a picker if
 * namespaces exist); a namespace with no pipeline -> add-pipeline prompt; a member
 * with no name in the workspace (one made before names were asked on creating
 * or joining it) -> blocking alias gate, once per workspace.
 */
const CREATE_LABELS = {
  title: "New workspace",
  subtitle: "Name your team workspace. You will add pipelines to it next.",
  nameLabel: "Workspace name",
  namePlaceholder: "e.g. Platform team",
  selfLabel: "Your name in this workspace",
  selfPlaceholder: "e.g. ronit",
};

const INVITE_LABELS = { title: "Invite to workspace" };

export default function AppPage(): React.ReactElement | null {
  const { client, target, source, sourcePending, passkey, after } = useSignedIn();
  const ws = useWorkspace();
  const feedApp = useFeedApp();
  useFeedSync(feedApp, ws.activeNs || null);
  useNodeShieldApp(ws.activePipeline, source);
  const toast = useToast();

  // The signed-in ACCOUNT: what the contract records as `created_by` and
  // `author`, what member names are keyed by, and what every "is this mine"
  // gate compares against.
  const currentUser = ws.selfIdentity;
  const selfMember = ws.selfIdentity;

  const aliases = useMemo(
    () =>
      makeAliases(
        ws.memberNames,
        ws.setMemberName,
        ws.refetchMembers,
        ws.membersLoading,
        ws.membersLoaded,
        ws.members,
      ),
    [
      ws.memberNames,
      ws.setMemberName,
      ws.refetchMembers,
      ws.membersLoading,
      ws.membersLoaded,
      ws.members,
    ],
  );

  const [ownerFilter, setOwnerFilter] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);

  const data = useCrm({ client, appId: ws.activePipeline, after });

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

  const [newDeal, setNewDeal] = useState<NewDealDefaults | null>(null);
  const [showInvite, setShowInvite] = useState(false);
  const [showCreateNs, setShowCreateNs] = useState(false);
  const [showAddPipeline, setShowAddPipeline] = useState(false);
  const showNew = newDeal !== null;

  const openNewDeal = useCallback(
    (defaults?: NewDealDefaults) => setNewDeal(defaults ?? {}),
    [],
  );
  const openInvite = useCallback(() => setShowInvite(true), []);

  // `N` opens New deal; `/` focuses search. Ignored while typing or when any
  // other modal/gate is open (the modals own their own Escape).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const anyModal = showNew || showInvite || showCreateNs || showAddPipeline;
      const tag = (e.target as HTMLElement)?.tagName;
      const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (anyModal || typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setNewDeal({});
      }
      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showNew, showInvite, showCreateNs, showAddPipeline]);

  const myName = selfMember ? aliases.resolve(selfMember) : "";
  // `owner` stores the member's ACCOUNT and is named at display time
  // (`aliases.ownerName`), so a member who sets a name later is not frozen
  // as a truncated key on every deal they were given.
  const ownerOptions = useMemo(() => {
    const owners = new Set<string>(ws.members);
    if (selfMember) owners.add(selfMember);
    const labels = new Set([...owners].map(aliases.ownerName));
    // Owners already on deals stay pickable even if that member left; an old
    // deal that stored a member's name is that member, already listed.
    for (const d of data.deals) {
      if (d.owner && !owners.has(d.owner) && !labels.has(aliases.ownerName(d.owner))) {
        owners.add(d.owner);
        labels.add(aliases.ownerName(d.owner));
      }
    }
    return [...owners].sort((a, b) => aliases.ownerName(a).localeCompare(aliases.ownerName(b)));
  }, [ws.members, selfMember, aliases, data.deals]);
  /** The owner filter holds a label, so it matches old (named) and new (account) owners alike. */
  const ownerLabels = useMemo(() => [...new Set(ownerOptions.map(aliases.ownerName))], [ownerOptions, aliases]);

  const createDeal = useCallback(
    async (input: NewDealInput) => {
      try {
        await data.act(async (c) => {
          let contactId = input.contactId;
          if (input.newContact) {
            contactId = await c.createContact({
              name: input.newContact.name,
              email: input.newContact.email,
              phone: "",
              organization: input.organization,
              jobTitle: "",
            });
          }
          return c.createDeal({
            title: input.title,
            value: u64(input.value),
            organization: input.organization,
            contactId,
            stageId: input.stageId,
            owner: input.owner,
            expectedClose: optU64(input.expectedClose),
            source: input.source,
          });
        });
      } catch (err) {
        toast.show({ variant: "error", description: describeError(err) });
        throw err;
      }
    },
    [data, toast],
  );

  const openDeals = data.deals.filter((d) => d.status === "open").length;
  const overdueActivities = data.activities.filter(
    (a) =>
      !a.done &&
      a.due_at < new Date().setHours(0, 0, 0, 0) &&
      (!ownerFilter || aliases.ownerName(a.owner) === ownerFilter),
  ).length;
  const membersCount = Math.max(ws.members.length, 1);
  const activePipelineName =
    ws.pipelines.find((r) => r.contextId === ws.activePipeline)?.name ?? null;

  const ctx: AppCtx = {
    data,
    currentUser,
    myName,
    myOwner: selfMember,
    ownerOptions,
    members: ws.members,
    aliases,
    ownerFilter,
    setOwnerFilter,
    searchQuery,
    setSearchQuery,
    openNewDeal,
    openInvite,
    ws,
    feedApp,
  };

  const sidebar = {
    openDeals,
    overdueActivities,
    contactsCount: data.contacts.length,
    membersCount,
    currentUser,
    currentUserLabel: selfMember ? aliases.resolve(selfMember) : "",
    currentUserHasAlias: selfMember ? aliases.hasAlias(selfMember) : false,
    namespaces: ws.namespaces,
    activeNs: ws.activeNs,
    onSelectNamespace: ws.selectNamespace,
    onNewNamespace: () => setShowCreateNs(true),
    pipelines: ws.pipelines,
    activePipeline: ws.activePipeline,
    onSelectPipeline: ws.selectPipeline,
    onAddPipeline: () => setShowAddPipeline(true),
    canAddPipeline: ws.roles.canAddPipeline,
  };

  // Shared modals rendered regardless of which pane is up, so the empty-state
  // and the workspace both drive the same dialogs.
  const dialogs = (
    <>
      <FeedConnect
        {...feedApp}
        target={target}
        appName="CRM"
        noun={["pipeline", "pipelines"]}
        env={import.meta.env}
      />
      <FormsConnect />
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
          inviterName={myName || undefined}
          labels={{
            ...INVITE_LABELS,
            ...(ws.roles.appOnly && { note: appOnlyInviteNote(PRODUCT_NAME) }),
          }}
          linkBase={inviteLinkBase(ws.activeNs)}
          open={showInvite && ws.membersLoaded}
          onClose={() => setShowInvite(false)}
        />
      )}

      {showAddPipeline && (
        <AddPipelineDialog
          onAdd={ws.addPipeline}
          releasePending={ws.sourcePending}
          onClose={() => setShowAddPipeline(false)}
        />
      )}
    </>
  );

  // Moving to the frontend of the release the open pipeline runs.
  if (ws.leaving) return null;

  // The workspace list has not answered yet: hold off rather than flash the
  // picker.
  if (!ws.activeNs && ws.namespacesPending) return null;

  // No active namespace (none yet, or a stale/invalid prior choice): never
  // silently enter one, and never fall through to the Shell either - that
  // flashed the pipeline UI over an empty workspace. Onboarding also offers a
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
      pipelineName={activePipelineName}
      onNewDeal={() => openNewDeal()}
      ownerFilter={ownerFilter}
      ownerOptions={ownerLabels}
      myName={myName}
      onOwnerFilterChange={setOwnerFilter}
      searchQuery={searchQuery}
      onSearchChange={setSearchQuery}
      searchInputRef={searchInputRef}
    >
      {ws.activePipeline ? (
        <Ready data-testid="workspace-ready">
          <Outlet context={ctx} />
        </Ready>
      ) : (
        <PipelineGate>
          <div className="panel">
            <h2>No pipeline yet</h2>
            <p>Add a pipeline to this workspace to start tracking its deals.</p>
            {ws.roles.canAddPipeline ? (
              <button
                className="primary"
                data-testid="pipeline-add-cta"
                onClick={() => setShowAddPipeline(true)}
              >
                Add a pipeline
              </button>
            ) : (
              // Honest dead end rather than a button that 403s: the person
              // cannot fix this themselves, so say who can.
              <p className="gated" data-testid="pipeline-add-denied">
                Ask a workspace admin to add one, or to give you permission to
                add pipelines.
              </p>
            )}
          </div>
        </PipelineGate>
      )}

      {aliasGate}
      {dialogs}
      {newDeal && data.stages.length > 0 && (
        <NewDealModal
          stages={data.stages}
          contacts={data.contacts}
          owners={ownerOptions}
          ownerName={aliases.ownerName}
          defaultOwner={selfMember}
          defaultStageId={newDeal.stageId}
          defaultContactId={newDeal.contactId}
          currency={data.settings.currency}
          onCreate={createDeal}
          onClose={() => setNewDeal(null)}
        />
      )}
    </Shell>
  );
}

// Fills the main column and carries the workspace-ready marker the e2e harness
// waits on.
const Ready = styled.div`
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
`;
const PipelineGate = styled.div`
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  .panel {
    max-width: 420px;
    text-align: center;
    padding: 36px 32px;
    background: ${t.color.glass};
    border: 1px solid ${t.color.edge};
    border-radius: ${t.radiusModal};
    -webkit-backdrop-filter: ${t.blur};
    backdrop-filter: ${t.blur};
    box-shadow: ${t.shadow};
    h2 {
      font-size: 21px;
      font-weight: 700;
      letter-spacing: -0.03em;
      margin: 0 0 8px;
    }
    p {
      font-size: 13.5px;
      color: ${t.color.text2};
      margin: 0 0 22px;
      line-height: 1.55;
    }
    p.gated {
      margin: 0;
      font-style: italic;
    }
    .primary {
      background: ${t.color.accent};
      color: ${t.color.onAccent};
      border: 1px solid transparent;
      border-radius: ${t.radiusControl};
      font-family: inherit;
      font-size: 13.5px;
      font-weight: 600;
      min-height: 40px;
      padding: 0 20px;
      cursor: pointer;
      box-shadow: none;
      &:hover {
        background: ${t.color.accentHover};
      }
    }
  }
`;
