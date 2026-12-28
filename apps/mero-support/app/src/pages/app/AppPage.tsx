/**
 * The console on a cluster: which help desk is open (organization, then desk), onboarding, and
 * the dialogs around it. Onboarding is explicit and creates what a new account needs:
 *
 *  - no organization open -> the welcome panel: "Create your help desk" makes the organization
 *    (your name in it asked in the same dialog) and its first desk, then opens it; existing
 *    desks are offered in a picker, and an organization from another app can be connected;
 *  - an organization without a desk -> a prompt to add one;
 *  - an organization with no name for you (made before names were asked) -> the name gate.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import styled from 'styled-components';
import { useToast } from '@calimero-network/mero-design';
import { CreateWorkspaceDialog, InviteDialog } from '@calimero-network/mero-react';
import { appOnlyInviteNote } from '@calimero-apps/connect';
import { lastUsedName } from '@calimero-apps/names';
import { ManageInHomeLink, NodeShield, reviewRelease, useNodeShieldApp } from '@calimero-apps/passkey';
import '@calimero-apps/passkey/passkey.css';

import { tokens as t } from '../../theme';
import { APP_PACKAGE, PRODUCT_NAME } from '../../config';
import { useWorkspace } from '../../hooks/useWorkspace';
import { useSessionApi, useSignedIn } from '../../sessionContext';
import { inviteLinkBase } from '../../workspaces';
import { finishOrgConsent } from '../../orgConsent';
import { agentBackendFor } from '../../shared/backend';
import { useSignOut } from '../../auth/signOut';
import NsEmptyState from '../../components/NsEmptyState';
import AliasGate from '../../components/AliasGate';
import AddDeskDialog from '../../components/AddDeskDialog';
import { SelectMenu } from '../../components/Dropdown';
import { Switcher } from '../../components/Sidebar';
import { IconPlus } from '../../components/icons';
import DeskWorkspace from './DeskWorkspace';

const CREATE_LABELS = {
  // The review step's button and the dialog's own sentences say "Create help desk", not the
  // shared dialog's default "Create workspace".
  noun: 'help desk',
  title: 'Create your help desk',
  subtitle: 'Name your organization: your team, as customers know it. Its first desk is made with it.',
  nameLabel: 'Organization name',
  namePlaceholder: 'e.g. Acme',
  selfLabel: 'Your name',
  selfPlaceholder: 'what customers see, e.g. Sam',
  // The review names what works without an account in this sentence, over the list of the desk's
  // public methods: each one that shows a visitor's data shows them only their own.
  publicAccess: 'Website visitors can read published help articles and use their own chats and tickets without an account.',
};

export default function AppPage(): React.ReactElement | null {
  const { client, source, sourcePending, passkey, after, accountId } = useSignedIn();
  const { api } = useSessionApi();
  const ws = useWorkspace();
  useNodeShieldApp(ws.activeDesk, source);
  const toast = useToast();
  const signOut = useSignOut();

  const [showCreate, setShowCreate] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [showAddDesk, setShowAddDesk] = useState(false);

  // Back from the node's consent page: say what came of the change.
  const consentChecked = useRef(false);
  useEffect(() => {
    if (consentChecked.current) return;
    consentChecked.current = true;
    void finishOrgConsent(client).then((notice) => {
      if (notice) toast.show({ variant: notice.variant, description: notice.description });
    });
  }, [client, toast]);

  // The desk's backend: the page's own signed-in client, scoped to the open desk.
  const be = useMemo(() => {
    const b = agentBackendFor(client, { me: accountId, sync: after });
    if (ws.activeDesk) b.use(ws.activeDesk);
    return b;
  }, [client, accountId, after, ws.activeDesk]);

  const myName = ws.memberNames.get(ws.self) ?? '';

  const dialogs = (
    <>
      <CreateWorkspaceDialog
        client={client}
        passkey={passkey()}
        release={sourcePending ? null : (reviewRelease(source) ?? { package: APP_PACKAGE })}
        defaultSelfName={lastUsedName()}
        open={showCreate}
        onClose={() => setShowCreate(false)}
        onCreated={async (created) => {
          setShowCreate(false);
          const notice = await ws.orgCreated(created);
          if (notice) toast.show({ variant: 'warning', description: notice });
        }}
        labels={CREATE_LABELS}
      />
      {ws.activeOrg && (
        <InviteDialog
          client={client}
          passkey={passkey()}
          org={ws.activeOrg}
          teams={ws.inviteTeams}
          appName={PRODUCT_NAME}
          inviterName={myName || undefined}
          labels={{ title: 'Invite agents', ...(ws.appOnly && { note: appOnlyInviteNote(PRODUCT_NAME) }) }}
          linkBase={inviteLinkBase(ws.activeOrg)}
          open={showInvite && ws.membersLoaded}
          onClose={() => setShowInvite(false)}
        />
      )}
      {showAddDesk && <AddDeskDialog onAdd={ws.addDesk} releasePending={ws.sourcePending} onClose={() => setShowAddDesk(false)} />}
    </>
  );

  // Moving to the frontend of the release the open desk runs.
  if (ws.leaving) return null;
  // The organization list has not answered yet: hold off rather than flash the welcome.
  if (!ws.activeOrg && ws.orgsPending) return <Loading>Opening your help desk…</Loading>;

  if (!ws.activeOrg) {
    return (
      <>
        <NsEmptyState
          orgs={ws.orgs}
          onSelect={ws.selectOrg}
          onCreate={() => setShowCreate(true)}
          failed={ws.orgsFailed}
          onRetry={ws.retryOrgs}
          loadOtherOrgs={ws.loadOtherOrgs}
          onConnect={ws.connectOrg}
          releasePending={ws.sourcePending}
        />
        {dialogs}
      </>
    );
  }

  const nameGate = (
    <AliasGate
      namespaceId={ws.activeOrg}
      identity={ws.self}
      orgName={myName}
      membersLoaded={ws.membersLoaded}
      onSave={ws.setMemberName}
    />
  );

  const deskName = ws.desks.find((d) => d.appId === ws.activeDesk)?.name ?? null;

  const context = (
    <Switcher>
      <span className="label">Organization</span>
      <div className="ctl">
        <SelectMenu
          testId="org-select"
          ariaLabel="Organization"
          value={ws.activeOrg}
          options={ws.orgs.map((o) => ({ value: o.orgId, label: o.name || o.orgId.slice(0, 8) }))}
          onChange={(v) => v && ws.selectOrg(v)}
        />
      </div>
      <div className="actions">
        <button type="button" onClick={() => setShowInvite(true)} data-testid="sidebar-invite">
          Invite
        </button>
        <button type="button" onClick={() => setShowCreate(true)} data-testid="sidebar-new-org">
          <IconPlus size={12} /> New
        </button>
      </div>
      <div className="desks">
        <div className="desks-head">
          <span className="label">Desks</span>
          <button
            type="button"
            className="desk-add"
            aria-label="New desk"
            title={ws.isAdmin ? 'New desk' : 'Only owners and admins add desks'}
            disabled={!ws.isAdmin}
            onClick={() => setShowAddDesk(true)}
            data-testid="desk-add-btn"
          >
            <IconPlus size={12} />
          </button>
        </div>
        <div className="desk-list">
          {ws.desks.length === 0 && <span className="desk-empty">{ws.desksLoading ? 'Loading…' : 'No desk yet'}</span>}
          {ws.desks.map((d) => (
            <button
              key={d.appId}
              type="button"
              className={`desk-item${d.appId === ws.activeDesk ? ' active' : ''}`}
              onClick={() => ws.selectDesk(d.appId)}
              data-testid="desk-item"
            >
              <span className="desk-dot" />
              <span className="desk-name">{d.name || d.appId.slice(0, 8)}</span>
            </button>
          ))}
        </div>
      </div>
    </Switcher>
  );

  if (!ws.activeDesk) {
    return (
      <Gate>
        <div className="panel" data-testid="desk-gate">
          {ws.desksLoading || !ws.desksLoaded ? (
            <p>Opening your desk…</p>
          ) : (
            <>
              <h2>No desk yet</h2>
              <p>A desk is the inbox your customers write to, with its widget, knowledge base and reports.</p>
              {ws.isAdmin ? (
                <button className="primary" type="button" data-testid="desk-add-cta" onClick={() => setShowAddDesk(true)}>
                  Create a desk
                </button>
              ) : (
                <p className="gated">Ask an owner or admin of this organization to add one.</p>
              )}
              <button className="link" type="button" onClick={signOut}>
                Log out
              </button>
            </>
          )}
        </div>
        {nameGate}
        {dialogs}
      </Gate>
    );
  }

  return (
    <DeskWorkspace
      key={ws.activeDesk}
      be={be}
      deskName={deskName ?? 'Support'}
      memberNames={ws.memberNames}
      context={context}
      onSignOut={signOut}
      footerExtra={<ManageInHomeLink session={api.session} org={ws.activeOrg} className="home-link" />}
      shield={<NodeShield compactBelow={1240} />}
      workspace={ws}
      devAccounts={null}
      openInvite={() => setShowInvite(true)}
      modalOpen={showCreate || showInvite || showAddDesk}
    >
      {nameGate}
      {dialogs}
    </DeskWorkspace>
  );
}

const Loading = styled.div`
  min-height: 100vh;
  display: grid;
  place-items: center;
  color: ${t.color.text3};
  font-size: 13px;
`;
const Gate = styled.div`
  min-height: 100vh;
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
    box-shadow: ${t.shadow};
  }
  h2 { font-size: 21px; font-weight: 700; letter-spacing: -0.03em; margin: 0 0 8px; }
  p { font-size: 13.5px; color: ${t.color.text2}; margin: 0 0 22px; line-height: 1.55; }
  p.gated { font-style: italic; }
  .primary {
    background: ${t.color.accent};
    color: ${t.color.onAccent};
    border: 1px solid transparent;
    border-radius: ${t.radiusControl};
    font: inherit;
    font-size: 13.5px;
    font-weight: 600;
    min-height: 40px;
    padding: 0 20px;
    cursor: pointer;
    &:hover { background: ${t.color.accentHover}; }
  }
  .link {
    display: block;
    margin: 14px auto 0;
    background: none;
    border: none;
    font: inherit;
    font-size: 12.5px;
    color: ${t.color.text3};
    cursor: pointer;
    &:hover { color: ${t.color.text}; }
  }
`;
