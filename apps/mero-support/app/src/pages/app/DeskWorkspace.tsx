/**
 * One open desk: the live desk state (DeskProvider), the frame around the routed page (Shell:
 * the sidebar with its views and counts, the top bar), New ticket, and the keyboard shortcuts.
 * The cluster (AppPage) and the devserver (DevAppPage) both open a desk through this.
 */
import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import styled from 'styled-components';
import { Outlet } from 'react-router-dom';

import { tokens as t } from '../../theme';
import type { AgentBackend, DevAccount } from '../../shared/backend';
import type { UseWorkspaceReturn } from '../../hooks/useWorkspace';
import { DeskProvider, useDesk } from '../../desk/DeskProvider';
import Shell from '../../components/Shell';
import type { AppCtx } from './appContext';
import NewTicketModal from './NewTicketModal';

export interface DeskWorkspaceProps {
  be: AgentBackend;
  deskName: string;
  memberNames?: Map<string, string>;
  /** The switcher under the brand. */
  context: React.ReactNode;
  onSignOut: () => void;
  footerExtra?: React.ReactNode;
  shield?: React.ReactNode;
  workspace: UseWorkspaceReturn | null;
  devAccounts: DevAccount[] | null;
  openInvite: (() => void) | null;
  /** Another dialog is open: the shortcuts stand down. */
  modalOpen?: boolean;
  children?: React.ReactNode;
}

export default function DeskWorkspace(props: DeskWorkspaceProps): React.ReactElement {
  return (
    <DeskProvider
      be={props.be}
      deskName={props.deskName}
      memberNames={props.memberNames}
      onAgentsChanged={props.workspace?.refetchMembers}
    >
      <Frame {...props} />
    </DeskProvider>
  );
}

function Frame({
  context,
  onSignOut,
  footerExtra,
  shield,
  workspace,
  devAccounts,
  openInvite,
  modalOpen = false,
  children,
}: DeskWorkspaceProps): React.ReactElement {
  const desk = useDesk();
  const { settings, settingsError, counts, here, live, nameOf, hasName, available, setAvailable, deskName, reloadSettings } = desk;
  const [newTicket, setNewTicket] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const openNewTicket = useCallback(() => setNewTicket(true), []);

  // `N` opens New ticket, `/` focuses search; not while typing or with a dialog open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (newTicket || modalOpen || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        setNewTicket(true);
      } else if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [newTicket, modalOpen]);

  const me = settings?.me ?? workspace?.self ?? '';
  const ctx: AppCtx = { openNewTicket, workspace, devAccounts, openInvite };
  const agentsHere = [...here.keys()].filter((a) => a !== me).length;
  const members = workspace ? Math.max(1, workspace.members.length) : (devAccounts?.length ?? 1);

  return (
    <Shell
      sidebar={{
        context,
        counts,
        agentsHere,
        live,
        members,
        me: { account: me, label: me ? nameOf(me) : '', hasName: me ? hasName(me) : false },
        onSignOut,
        footerExtra,
      }}
      topbar={{
        onNewTicket: openNewTicket,
        deskName,
        available,
        onAvailable: (on) => void setAvailable(on),
        shield,
        searchInputRef: searchRef,
      }}
    >
      {settingsError && !settings ? (
        <Refused data-testid="desk-refused">
          <div className="panel">
            <h2>This desk did not open</h2>
            <p>{settingsError}</p>
            <button type="button" className="primary" onClick={() => void reloadSettings()}>
              Try again
            </button>
          </div>
        </Refused>
      ) : (
        <Ready data-testid="workspace-ready">{settings && (
          // The pages load when first opened (App.tsx): the frame stays while one does.
          <Suspense fallback={null}>
            <Outlet context={ctx} />
          </Suspense>
        )}</Ready>
      )}
      {children}
      {newTicket && <NewTicketModal onClose={() => setNewTicket(false)} />}
    </Shell>
  );
}

const Ready = styled.div`
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
`;
const Refused = styled.div`
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  .panel {
    max-width: 440px;
    text-align: center;
    padding: 36px 32px;
    background: ${t.color.glass};
    border: 1px solid ${t.color.edge};
    border-radius: ${t.radiusModal};
    box-shadow: ${t.shadow};
  }
  h2 { font-size: 21px; font-weight: 700; letter-spacing: -0.03em; margin: 0 0 8px; }
  p { font-size: 13.5px; color: ${t.color.text2}; margin: 0 0 22px; line-height: 1.55; word-break: break-word; }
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
`;
