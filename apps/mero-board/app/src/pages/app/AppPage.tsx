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
import { reviewRelease, useNodeShieldApp } from "@calimero-apps/passkey";
import { tokens as t } from "../../theme";
import { useWorkspace } from "../../hooks/useWorkspace";
import { useSignedIn } from "../../sessionContext";
import { APP_PACKAGE, PRODUCT_NAME } from "../../config";
import { inviteLinkBase } from "../../workspaces";
import { finishOrgConsent } from "../../orgConsent";
import { makeAliases } from "../../hooks/useAliases";
import Shell from "../../components/Shell";
import AddFolderDialog from "../../components/AddFolderDialog";
import NsEmptyState from "../../components/NsEmptyState";
import AliasGate from "../../components/AliasGate";
import { IconPlus, IconFolder } from "../../components/icons";
import type { AppCtx } from "./appContext";

/**
 * Board root: owns workspace resolution (namespace + folder) and every
 * workspace-level modal; the routed views read the active folder's boards. Onboarding is
 * explicit: no active namespace -> full-pane empty state (with a picker if
 * namespaces exist); a namespace with no folder -> add-folder prompt; a member
 * with no name in the workspace (one made before names were asked on creating
 * or joining it) -> blocking alias gate, once per workspace.
 */
const CREATE_LABELS = {
  title: "New workspace",
  subtitle: "Name your team workspace. You will add folders to it next.",
  nameLabel: "Workspace name",
  namePlaceholder: "e.g. Platform team",
  selfLabel: "Your name in this workspace",
  selfPlaceholder: "e.g. ronit",
};

const INVITE_LABELS = { title: "Invite to workspace" };

export default function AppPage(): React.ReactElement | null {
  const { client, source, sourcePending, passkey } = useSignedIn();
  const ws = useWorkspace();
  useNodeShieldApp(ws.activeFolder, source);
  const toast = useToast();

  // The signed-in ACCOUNT: what the contract records as `createdBy` and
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
      ),
    [
      ws.memberNames,
      ws.setMemberName,
      ws.refetchMembers,
      ws.membersLoading,
      ws.membersLoaded,
    ],
  );

  // Back from the node's consent page: say what came of the change.
  const consentChecked = useRef(false);
  useEffect(() => {
    if (consentChecked.current) return;
    consentChecked.current = true;
    void finishOrgConsent(client).then((notice) => {
      if (notice) toast.show({ variant: notice.variant, description: notice.description });
    });
  }, [client, toast]);

  const [showInvite, setShowInvite] = useState(false);
  const [showCreateNs, setShowCreateNs] = useState(false);
  const [showAddFolder, setShowAddFolder] = useState(false);

  const openInvite = useCallback(() => setShowInvite(true), []);

  const membersCount = Math.max(ws.members.length, 1);
  const activeFolderName =
    ws.folders.find((r) => r.contextId === ws.activeFolder)?.name ?? null;

  const ctx: AppCtx = {
    currentUser,
    members: ws.members,
    aliases,
    openInvite,
    ws,
  };

  const sidebar = {
    membersCount,
    currentUser,
    currentUserLabel: selfMember ? aliases.resolve(selfMember) : "",
    currentUserHasAlias: selfMember ? aliases.hasAlias(selfMember) : false,
    namespaces: ws.namespaces,
    activeNs: ws.activeNs,
    onSelectNamespace: ws.selectNamespace,
    onNewNamespace: () => setShowCreateNs(true),
    folders: ws.folders,
    activeFolder: ws.activeFolder,
    onSelectFolder: ws.selectFolder,
    onAddFolder: () => setShowAddFolder(true),
    canAddFolder: ws.roles.canAddFolder,
  };

  // Shared modals rendered regardless of which pane is up, so the empty-state
  // and the workspace both drive the same dialogs.
  const dialogs = (
    <>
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

      {showAddFolder && (
        <AddFolderDialog
          onAdd={ws.addFolder}
          releasePending={ws.sourcePending}
          onClose={() => setShowAddFolder(false)}
        />
      )}
    </>
  );

  // Moving to the frontend of the release the open folder runs.
  if (ws.leaving) return null;

  // The workspace list has not answered yet: hold off rather than flash the
  // picker.
  if (!ws.activeNs && ws.namespacesPending) return null;

  // No active namespace (none yet, or a stale/invalid prior choice): never
  // silently enter one, and never fall through to the Shell either - that
  // flashed the folder UI over an empty workspace. Onboarding also offers a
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
    <Shell sidebar={sidebar} folderName={activeFolderName}>
      {ws.activeFolder ? (
        <Ready data-testid="workspace-ready">
          <Outlet context={ctx} />
        </Ready>
      ) : (
        <FolderGate>
          <div className="panel">
            <span className="mark">
              <IconFolder />
            </span>
            <h2>No folder yet</h2>
            <p>
              Add a folder to this workspace to start its boards.
            </p>
            {ws.roles.canAddFolder ? (
              <button
                className="primary"
                data-testid="folder-add-cta"
                onClick={() => setShowAddFolder(true)}
              >
                <IconPlus size={13} /> Add a folder
              </button>
            ) : (
              // Honest dead end rather than a button that 403s: the person
              // cannot fix this themselves, so say who can.
              <p className="gated" data-testid="folder-add-denied">
                Ask a workspace admin to add one, or to give you permission to
                add folders.
              </p>
            )}
          </div>
        </FolderGate>
      )}

      {aliasGate}
      {dialogs}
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
const FolderGate = styled.div`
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
