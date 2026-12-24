/**
 * Agents: everyone who works this help desk, the name each goes by, who is taking chats
 * now, and inviting, removing and leaving. On the devserver, its development accounts.
 */
import React, { useState } from 'react';
import styled from 'styled-components';
import { RemoveMemberButton } from '@calimero-apps/members';
import '@calimero-apps/members/members.css';
import { ConsentNotStarted } from '@calimero-apps/connect';
import { useToast } from '@calimero-network/mero-design';

import { tokens as t } from '../../theme';
import { PRODUCT_NAME } from '../../config';
import { useDesk } from '../../desk/DeskProvider';
import { truncateKey } from '../../utils/display';
import { describeError } from '../../utils/errors';
import AvatarGlyph from '../../components/AvatarGlyph';
import { IconPlus } from '../../components/icons';
import { Button, Input, Page, Panel } from '../../components/ui';
import { useAppCtx } from './appContext';
import { Intro } from './KnowledgePage';
import { Pill } from './pills';

const ROLE_LABEL: Record<string, string> = { owner: 'Owner', admin: 'Admin', member: 'Agent' };

export default function MembersPage(): React.ReactElement {
  const { settings, nameOf, hasName, here, be, reloadSettings } = useDesk();
  const { workspace: ws, devAccounts, openInvite } = useAppCtx();
  const toast = useToast();
  const me = settings?.me ?? ws?.self ?? '';
  const [name, setName] = useState<string | null>(null);
  const [leavingNow, setLeavingNow] = useState(false);

  const accounts = ws ? ws.members : (devAccounts ?? []).map((a) => a.account);
  const roleOf = (a: string) =>
    ws ? ws.roles.get(a) ?? 'member' : (devAccounts?.find((d) => d.account === a)?.role ?? 'member');
  const available = new Set(settings?.available ?? []);
  const online = new Set(here.keys());

  const report = (e: unknown) => {
    if (!(e instanceof ConsentNotStarted)) toast.show({ variant: 'error', description: describeError(e) });
  };

  const saveName = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (name == null) return;
    try {
      if (ws) await ws.setMemberName(name);
      else await be.call('setMyName', { name });
      await reloadSettings();
      setName(null);
      toast.show({ variant: 'success', description: 'Saved' });
    } catch (err) {
      report(err);
    }
  };

  const leave = () => {
    if (!ws) return;
    const prompt = ws.appOnly
      ? `Leave ${PRODUCT_NAME} in this organization? You stay in the organization and its other apps.`
      : 'Leave this help desk? You will need a new invitation to come back.';
    if (!window.confirm(prompt)) return;
    setLeavingNow(true);
    void ws
      .leave(() => window.confirm(`${PRODUCT_NAME} was your last app in this organization. Leave the organization too?`))
      .catch(report)
      .finally(() => setLeavingNow(false));
  };

  const myRole = roleOf(me);

  return (
    <Page>
      <Intro>
        <div>
          <h1>Agents</h1>
          <p>
            Everyone here works the same inbox. New chats go round robin to the agents marked available; customers see
            each agent's name on their replies.
          </p>
        </div>
        {openInvite && (
          <Button $variant="primary" type="button" onClick={openInvite} data-testid="open-invite-btn" disabled={!ws?.isAdmin} title={ws?.isAdmin ? undefined : 'Only owners and admins invite agents.'}>
            <IconPlus /> Invite agents
          </Button>
        )}
      </Intro>

      <Panel as="form" onSubmit={saveName}>
        <h3>Your name</h3>
        <p className="help">What teammates see instead of your key, and customers see on your replies.</p>
        <Row>
          <Input
            value={name ?? (settings?.names[me] || '')}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Sam"
            data-testid="my-name"
          />
          <Button type="submit" disabled={name == null}>
            Save
          </Button>
        </Row>
      </Panel>

      <Table data-testid="members-table">
        <div className="head">
          <span>Agent</span>
          <span>Role</span>
          <span>Status</span>
          <span />
        </div>
        {accounts.map((a) => {
          const you = a === me;
          const role = roleOf(a);
          const named = hasName(a);
          const canRemove = Boolean(ws?.isAdmin) && !you && role !== 'owner';
          return (
            <div className="row" key={a} data-testid="member-row" data-account={a}>
              <span className="user">
                <AvatarGlyph seed={named ? nameOf(a) : a} size="md" keyFallback={!named} />
                <span className="who">
                  <b>
                    {named ? nameOf(a) : truncateKey(a)}
                    {you && <span className="you">you</span>}
                  </b>
                  <small title={a}>{truncateKey(a)}</small>
                </span>
              </span>
              <span>
                <Pill $tone={role === 'owner' || role === 'admin' ? 'open' : undefined}>{ROLE_LABEL[role] ?? role}</Pill>
              </span>
              <span className="status">
                {available.has(a) ? (
                  <>
                    <i className="dot on" /> Taking chats
                  </>
                ) : online.has(a) || you ? (
                  <>
                    <i className="dot here" /> Online
                  </>
                ) : (
                  <>
                    <i className="dot" /> Away
                  </>
                )}
              </span>
              <span className="act">
                {ws && canRemove && (
                  <RemoveMemberButton
                    label={nameOf(a)}
                    prompt={`Remove ${nameOf(a)} from ${PRODUCT_NAME}?`}
                    onConfirm={() =>
                      ws
                        .remove(a)
                        .then(() => toast.show({ variant: 'success', description: `${nameOf(a)} was removed` }))
                        .catch(report)
                    }
                  />
                )}
              </span>
            </div>
          );
        })}
      </Table>

      {ws && myRole !== 'owner' && (
        <Panel>
          <h3>Leave</h3>
          <p className="help">You lose access to its conversations until someone invites you again.</p>
          <Button $variant="danger" type="button" onClick={leave} disabled={leavingNow} data-testid="leave-btn">
            {leavingNow ? 'Leaving…' : 'Leave this help desk'}
          </Button>
        </Panel>
      )}
      {devAccounts && (
        <Panel>
          <p className="help">
            The devserver signs in as one of its development accounts; on a cluster, agents join from invite links with a
            passkey.
          </p>
        </Panel>
      )}
    </Page>
  );
}

const Row = styled.div`
  display: flex;
  gap: 8px;
  max-width: 460px;
`;
const Table = styled.div`
  background: ${t.color.panel};
  border: 1px solid ${t.color.edge};
  border-radius: ${t.radiusLg};
  box-shadow: ${t.shadow};
  overflow: hidden;
  .head, .row {
    display: grid;
    grid-template-columns: minmax(0, 1.6fr) 110px 140px minmax(120px, auto);
    align-items: center;
    gap: 12px;
    padding: 12px 18px;
  }
  .head {
    font-size: 11.5px;
    font-weight: 650;
    color: ${t.color.text3};
    background: ${t.color.raised2};
    border-bottom: 1px solid ${t.color.border};
  }
  .row + .row { border-top: 1px solid ${t.color.border}; }
  .user { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .who { display: flex; flex-direction: column; min-width: 0; }
  .who b { font-size: 13.5px; font-weight: 650; display: flex; align-items: center; gap: 6px; }
  .who small { font-size: 11.5px; color: ${t.color.text3}; font-family: ${t.font.mono}; }
  .you {
    font-size: 10.5px;
    font-weight: 650;
    color: ${t.color.accentText};
    background: ${t.color.accentDim};
    border-radius: 999px;
    padding: 0 7px;
  }
  .status { display: inline-flex; align-items: center; gap: 7px; font-size: 12.5px; color: ${t.color.text2}; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: ${t.color.text3}; opacity: 0.5; }
  .dot.on { background: ${t.color.done}; opacity: 1; }
  .dot.here { background: ${t.color.accentText}; opacity: 1; }
  .act { display: flex; justify-content: flex-end; }
  @media (max-width: 720px) {
    .head { display: none; }
    .row { grid-template-columns: minmax(0, 1fr) auto; }
    .status { display: none; }
  }
`;
