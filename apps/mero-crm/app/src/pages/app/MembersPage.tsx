import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import styled from 'styled-components';
import {
  LAST_ADMIN_REASON,
  RemoveMemberButton,
  canRemoveMember,
  countAdmins,
} from '@calimero-apps/members';
import '@calimero-apps/members/members.css';
import { ConsentNotStarted } from '@calimero-apps/connect';
import { PRODUCT_NAME } from '../../config';
import { tokens as t } from '../../theme';
import { truncateKey } from '../../utils/display';
import { describeError } from '../../utils/errors';
import AvatarGlyph from '../../components/AvatarGlyph';
import SetAliasModal from '../../components/SetAliasModal';
import MemberRoleControl from '../../components/MemberRoleControl';
import { effectiveFor } from '../../hooks/useMemberRoles';
import {
  CAP,
  ROLE_ADMIN,
  ROLE_MEMBER,
  canInvite,
  defaultIsUsable,
  describeCapabilities,
  isAdminRole,
  normaliseRole,
} from '../../utils/roles';
import { useAppCtx } from './appContext';

/**
 * Workspace members: who is in the namespace, what role they hold, and — the
 * part that actually matters — what each of them can DO.
 *
 * ── Why this page was rebuilt around the ACCOUNT ─────────────────────────────
 *
 * It used to render `[currentUser, ...members]`. `members` are ACCOUNTS (that is
 * what `listGroupMembers` keys rows by) while `currentUser` is the context
 * EXECUTOR key. Since rc.27 both are 64 hex and neither the client nor the node
 * objects to the wrong one, so the two never collided loudly — they just
 * produced a phantom extra row for the signed-in person, always rendered as a
 * truncated key because names are stored against the account, and never marked
 * "You" on their real row.
 *
 * Attaching a Role control to that list would have written promotions against a
 * principal that exists nowhere in the roster. So every row here is an account,
 * and the executor key does not appear on this page at all.
 *
 * ── Why a role badge alone would be a lie ────────────────────────────────────
 *
 * `Admin` bypasses the capability bitmask; `Member` is subject to it, via a
 * per-member override or, failing that, the group default. A page that showed
 * only the role would happily display "Member" for someone who can do nothing
 * whatsoever, which is exactly the state an unrepaired namespace leaves people
 * in. So each row states its effective permissions, read back from the node.
 */
export default function MembersPage(): React.ReactElement {
  const { members, aliases, openInvite, ws } = useAppCtx();
  const roles = ws.roles;
  const selfAccount = ws.selfIdentity ?? '';
  const [showAliasModal, setShowAliasModal] = useState(false);
  const [firstJoin, setFirstJoin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyAccount, setBusyAccount] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [leavingWs, setLeavingWs] = useState(false);

  // Accounts only. `selfAccount` is included explicitly because the roster can
  // lag a fresh join by a refetch, and a person missing from their own member
  // list is alarming in a way the truth does not warrant.
  const accounts = useMemo(
    () => Array.from(new Set([selfAccount, ...members].filter(Boolean))),
    [selfAccount, members],
  );

  // Refresh the roster whenever this page is opened.
  //
  // The list is otherwise only refetched when a GroupMembership event arrives,
  // and an invited teammate who joins while you are looking at the board then
  // never appears here until you reload the whole app — the inviter's own
  // Members page kept showing one member while the node's roster already had
  // two. It is also what the Role control is gated on, so a stale list reads as
  // "promoting people does not work" rather than as "this list is old".
  //
  // Held in a ref because both callbacks are recreated on every render; this
  // must run on open and on workspace change, not on every paint.
  // `roles.refetch` refreshes the roster too — role comes FROM the roster — so
  // this is one call, not two.
  const refreshRef = useRef<() => void>(() => {});
  refreshRef.current = () => { void roles.refetch(); };
  useEffect(() => { refreshRef.current(); }, [ws.activeNs]);

  // One-shot nudge: once names have settled, prompt for one if this member has
  // none. Keyed by ACCOUNT, which is what member names are stored against.
  const promptedRef = useRef(false);
  useEffect(() => {
    if (promptedRef.current || !aliases.loaded || !selfAccount) return;
    promptedRef.current = true;
    if (!aliases.hasAlias(selfAccount)) {
      setFirstJoin(true);
      setShowAliasModal(true);
    }
  }, [aliases, selfAccount]);

  // Declining the node's approval page changes nothing, and is not an error.
  const report = useCallback((err: unknown) => {
    if (!(err instanceof ConsentNotStarted)) setError(describeError(err));
  }, []);

  const run = useCallback(async (account: string, op: () => Promise<void>) => {
    setBusyAccount(account);
    setError(null);
    try {
      await op();
    } catch (err) {
      // Surfaced, never swallowed: the common failure is the node REFUSING a
      // promotion from someone without MANAGE_MEMBERS, and a silent failure
      // there is indistinguishable from success in the promoter's browser.
      report(err);
    } finally {
      setBusyAccount(null);
    }
  }, [report]);

  // The last-admin guard counts the roster's own answer. Removing or demoting
  // the only admin leaves nobody who could appoint one again, so neither is
  // offered — not even to a Member who holds MANAGE_MEMBERS.
  const adminCount = countAdmins(Array.from(roles.roles.values(), (role) => ({ role })));

  const selfCanInvite = canInvite({
    role: roles.roles.get(selfAccount),
    override: roles.overrides.get(selfAccount),
    groupDefault: roles.defaultCapabilities,
  });

  // The owner keeps the workspace (core refuses the owner's own removal);
  // anyone else may leave it. In an org that keeps its apps apart that is
  // Hyperfeed CRM only, and the organization is offered once it was their last app.
  const canLeave = !!selfAccount && !!ws.activeNs && roles.orgRoles.get(selfAccount) !== 'owner';
  const leave = () => {
    const prompt = roles.appOnly
      ? `Leave ${PRODUCT_NAME} in this workspace? You stay in the organization and its other apps.`
      : 'Leave this workspace? You will need a new invitation to come back.';
    if (!window.confirm(prompt)) return;
    setLeavingWs(true);
    setError(null);
    void ws
      .leaveWorkspace(() =>
        window.confirm(`${PRODUCT_NAME} was your last app in this organization. Leave the organization too?`),
      )
      .catch(report)
      .finally(() => setLeavingWs(false));
  };

  // Only offered once the default has actually been READ (null means we could
  // not read it, and offering to repair an unknown is how you overwrite a
  // deliberate setting).
  const defaultNeedsRepair =
    roles.defaultCapabilities !== null && !defaultIsUsable(roles.defaultCapabilities);

  return (
    <Wrap>
      <Head>
        <h2>Members</h2>
        <div className="actions">
          <button
            className="secondary"
            data-testid="set-alias-btn"
            onClick={() => { setFirstJoin(false); setShowAliasModal(true); }}
          >
            Set my alias
          </button>
          <button
            className="primary"
            data-testid="open-invite-btn"
            onClick={openInvite}
            disabled={!selfCanInvite}
            title={selfCanInvite ? undefined : 'You do not have permission to invite people to this workspace.'}
          >
            Invite
          </button>
          {canLeave && (
            <button
              className="secondary"
              data-testid="leave-workspace-btn"
              disabled={leavingWs}
              onClick={leave}
            >
              {leavingWs ? 'Leaving…' : 'Leave workspace'}
            </button>
          )}
        </div>
      </Head>

      {defaultNeedsRepair && (
        <Notice data-testid="default-caps-notice">
          <div>
            <strong>New members join without permissions.</strong>
            <p>
              Anyone invited to this workspace will be able to open it but not add a
              pipeline or invite anyone else. This happens when the permission
              defaults could not be set when the workspace was created.
            </p>
          </div>
          {roles.canManageMembers && (
            <button
              className="fix"
              data-testid="repair-default-caps"
              disabled={repairing}
              onClick={() => {
                setRepairing(true);
                setError(null);
                void roles
                  .repairDefaultCapabilities()
                  .catch(report)
                  .finally(() => setRepairing(false));
              }}
            >
              {repairing ? 'Fixing…' : 'Fix defaults'}
            </button>
          )}
        </Notice>
      )}

      {error && <ErrorBanner data-testid="members-error">{error}</ErrorBanner>}

      {/* The workspace these rows belong to. Rendered because every row's
          meaning is relative to it — a role is held IN a namespace — and so a
          test (or a bug report screenshot) can say which one it was looking at
          without reaching into localStorage, where the id is only persisted on
          an explicit selection and is absent on the desktop hand-off path. */}
      <Table data-testid="members-table" data-namespace={ws.activeNs ?? ''}>
        <Row className="head">
          <span>Member</span><span>Account</span><span>Role</span><span>Can</span>
        </Row>
        {accounts.map((account) => {
          const you = account === selfAccount;
          const hasAlias = aliases.hasAlias(account);
          const label = you ? 'You' : aliases.resolve(account);
          const role = roles.roles.get(account);
          const effective = effectiveFor(account, roles);
          const allowed = describeCapabilities(effective);
          return (
            <Row key={account} data-testid="member-row" data-account={account}>
              <span className="user">
                <AvatarGlyph
                  seed={hasAlias ? aliases.resolve(account) : account}
                  size="md"
                  keyFallback={!you && !hasAlias}
                />
                <span className={`alias${!you && !hasAlias ? ' faded' : ''}`}>{label}</span>
                {you && <span className="you-badge">You</span>}
              </span>
              <span className="key">{truncateKey(account)}</span>
              <span>
                <MemberRoleControl
                  account={account}
                  role={normaliseRole(role)}
                  isSelf={you}
                  canManage={roles.canManageMembers}
                  busy={busyAccount === account}
                  lockReason={
                    roles.orgRoles.get(account) === 'owner'
                      ? 'The workspace owner keeps that role.'
                      : isAdminRole(role) && adminCount <= 1
                        ? LAST_ADMIN_REASON
                        : undefined
                  }
                  onChange={(next) => run(account, () => roles.setRole(account, next))}
                />
              </span>
              <span className="caps" data-testid="member-caps">
                {allowed.length > 0 ? (
                  allowed.map((c) => <em key={c}>{c}</em>)
                ) : (
                  <em className="none">Nothing yet</em>
                )}
                {/* Toggles only make sense for a Member: an Admin bypasses the
                    bitmask, so a switch here would appear to change something
                    and change nothing. */}
                {roles.canManageMembers && !isAdminRole(role) && (
                  <span className="toggles">
                    <CapToggle
                      label="Add pipelines"
                      bit={CAP.CAN_CREATE_CONTEXT}
                      effective={effective}
                      disabled={busyAccount === account}
                      onToggle={(next) => run(account, () => roles.setCapabilities(account, next))}
                    />
                    <CapToggle
                      label="Invite"
                      bit={CAP.CAN_INVITE_MEMBERS}
                      effective={effective}
                      disabled={busyAccount === account}
                      onToggle={(next) => run(account, () => roles.setCapabilities(account, next))}
                    />
                  </span>
                )}
                {canRemoveMember({
                  canManage: roles.canManageMembers,
                  isSelf: you,
                  role,
                  adminCount,
                }).allowed && roles.orgRoles.get(account) !== 'owner' && (
                  <RemoveMemberButton
                    label={label}
                    disabled={busyAccount === account}
                    prompt={
                      roles.appOnly
                        ? `Remove ${label} from ${PRODUCT_NAME}? They stay in the organization and its other apps.`
                        : `Remove ${label} from this workspace?`
                    }
                    onConfirm={() => run(account, () => roles.removeMember(account))}
                  />
                )}
              </span>
            </Row>
          );
        })}
      </Table>

      <Foot>
        {roles.defaultCapabilities !== null && (
          <span data-testid="default-caps-summary">
            New members get: {describeCapabilities(roles.defaultCapabilities).join(', ') || 'nothing'}.
          </span>
        )}
        <span>
          {ROLE_ADMIN}s can do everything in this workspace; {ROLE_MEMBER}s get the
          permissions above.
        </span>
      </Foot>

      {showAliasModal && selfAccount && (
        <SetAliasModal
          firstJoin={firstJoin}
          onSave={(alias) => aliases.setAlias(alias, selfAccount)}
          onClose={() => setShowAliasModal(false)}
        />
      )}
    </Wrap>
  );
}

/**
 * One permission switch, writing an explicit per-member override.
 *
 * The new mask is computed from the member's EFFECTIVE permissions, not from
 * their stored override — the override is normally `0`, meaning "inherit the
 * default", and `0 | bit` would quietly strip every other permission they had.
 */
function CapToggle({
  label,
  bit,
  effective,
  disabled,
  onToggle,
}: {
  label: string;
  bit: number;
  effective: number;
  disabled: boolean;
  onToggle: (nextMask: number) => void;
}): React.ReactElement {
  const on = (effective & bit) === bit;
  return (
    <button
      type="button"
      className={`toggle${on ? ' on' : ''}`}
      data-testid={`cap-toggle-${bit}`}
      aria-pressed={on}
      disabled={disabled}
      onClick={() => onToggle(on ? effective & ~bit : effective | bit)}
    >
      {on ? '✓' : '+'} {label}
    </button>
  );
}

const Wrap = styled.div`
  padding: 20px 24px 56px; overflow-y: auto; flex: 1; min-width: 0;
  @media (max-width: 720px) { padding: 14px 12px 40px; }
`;
const Head = styled.div`
  display: flex; align-items: center; margin-bottom: 16px; gap: 8px; flex-wrap: wrap;
  h2 { font-size: 20px; font-weight: 700; letter-spacing: -0.03em; margin: 0; }
  .actions { margin-left: auto; display: flex; gap: 8px; }
  button {
    font-family: inherit; border-radius: ${t.radiusControl}; font-size: 13px; font-weight: 600;
    min-height: 36px; padding: 0 16px; border: 1px solid ${t.color.borderStrong}; cursor: pointer;
  }
  .secondary { background: ${t.color.raised}; color: ${t.color.text}; &:hover:not(:disabled) { background: ${t.color.hover}; } &:disabled { opacity: 0.5; cursor: default; } }
  .primary {
    background: ${t.color.accent}; color: ${t.color.onAccent}; border-color: transparent;
    box-shadow: none;
    &:hover:not(:disabled) { background: ${t.color.accentHover}; }
    &:disabled { opacity: 0.45; cursor: not-allowed; }
  }
`;
const Notice = styled.div`
  display: flex; gap: 14px; align-items: flex-start; flex-wrap: wrap; margin-bottom: 14px;
  padding: 14px 16px; border-radius: 14px;
  border: 1px solid ${t.color.accentBorder}; background: ${t.color.accentDim};
  strong { font-size: 13.5px; font-weight: 650; display: block; margin-bottom: 3px; }
  p { margin: 0; font-size: 13px; line-height: 1.55; color: ${t.color.text2}; }
  > div { flex: 1 1 240px; }
  .fix {
    margin-left: auto; flex: none; align-self: center; cursor: pointer; font-family: inherit;
    background: ${t.color.accent}; color: ${t.color.onAccent}; border: 1px solid transparent;
    border-radius: ${t.radiusControl}; font-size: 13px; font-weight: 600; min-height: 36px; padding: 0 16px;
    &:disabled { opacity: 0.6; cursor: default; }
  }
`;
const ErrorBanner = styled.div`
  margin-bottom: 14px; padding: 12px 16px; border-radius: 14px; font-size: 13px;
  border: 1px solid ${t.color.dangerBorder}; color: ${t.color.danger};
  background: ${t.color.badBg};
`;
/* A frosted card of rows. Its blur traps nothing: the alias dialog renders
   as its sibling, not inside it. */
const Table = styled.div`
  width: 100%; border: 1px solid ${t.color.edge}; border-radius: ${t.radiusLg};
  overflow: hidden; background: ${t.color.glass}; box-shadow: ${t.shadow};
  -webkit-backdrop-filter: ${t.blur}; backdrop-filter: ${t.blur};
`;
const Row = styled.div`
  display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) 130px minmax(0, 1.6fr);
  align-items: center; gap: 12px; padding: 14px 20px;
  border-bottom: 1px solid ${t.color.border};
  &:last-child { border-bottom: none; }
  &.head { padding-top: 12px; padding-bottom: 10px; }
  &.head span { font-size: 11px; letter-spacing: 0.04em; text-transform: uppercase; color: ${t.color.text3}; font-weight: 600; }
  .user { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .alias { font-size: 13.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .alias.faded { color: ${t.color.text3}; font-family: ${t.font.mono}; font-size: 12px; font-weight: 400; }
  .key { font-family: ${t.font.mono}; font-size: 12px; color: ${t.color.text2}; overflow: hidden; text-overflow: ellipsis; }
  .you-badge {
    font-size: 11px; color: ${t.color.accentText}; background: ${t.color.accentDim};
    border-radius: var(--glass-radius-control); padding: 2px 8px; font-weight: 650;
  }
  .caps { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .caps em {
    font-style: normal; font-size: 11.5px; padding: 3px 9px; border-radius: var(--glass-radius-control);
    background: ${t.color.raised2}; color: ${t.color.text2};
  }
  .caps em.none { color: ${t.color.text3}; font-style: italic; }
  .toggles { display: inline-flex; flex-wrap: wrap; gap: 6px; margin-left: 4px; }
  .toggle {
    font-family: inherit; font-size: 11.5px; padding: 3px 9px; border-radius: var(--glass-radius-control); cursor: pointer;
    border: 1px dashed ${t.color.borderStrong}; background: transparent; color: ${t.color.text3};
    &:hover:not(:disabled) { color: ${t.color.text}; border-color: ${t.color.text3}; }
    &.on { border-style: solid; border-color: ${t.color.accentBorder}; color: ${t.color.accentText}; }
    &:disabled { opacity: 0.5; cursor: default; }
  }
  /* A phone stacks each member into a small card instead of four columns. */
  @media (max-width: 720px) {
    grid-template-columns: minmax(0, 1fr) auto; gap: 8px 12px; padding: 14px 16px;
    &.head { display: none; }
    .key { grid-column: 1; grid-row: 2; }
    .caps { grid-column: 1 / -1; }
  }
`;
const Foot = styled.div`
  display: flex; flex-direction: column; gap: 4px; margin-top: 14px; padding: 0 4px;
  font-size: 12.5px; color: ${t.color.text3}; line-height: 1.55;
`;
