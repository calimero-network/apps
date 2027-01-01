import { useState } from 'react';
import { shortAccount } from '../lib/names';
import { asDate } from '../lib/itemView';

import {
  type DeviceRecord,
  type VaultSession,
  confirmationCode,
  deviceId,
} from '@calimero-network/mero-pass';
import shell from '../styles/shell.module.css';
import { describeError } from '../lib/errors';

/**
 * Requests from new devices for this vault's key, for a device that may
 * answer them: another browser of the same account, or an admin.
 *
 * The code is the check: the requesting browser shows the same one, so an
 * approver compares the two instead of trusting a label anyone could choose.
 * An agent (mero-bot) prints its code where it runs; only an admin sees its
 * request, because only an admin's approval lets it in.
 */
export default function DeviceApprovals({
  session,
  requests,
  me,
  nameOf,
  onChanged,
}: {
  session: VaultSession;
  requests: DeviceRecord[];
  me: string | undefined;
  /** The team name of an account (`useMemberNames`), so a request says whose. */
  nameOf?: (account: string) => string | undefined;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (requests.length === 0) return null;

  const act = async (d: DeviceRecord, fn: () => Promise<unknown>) => {
    setBusy(d.fingerprint);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className={shell.attention} data-testid="device-approvals">
      <h3 className={shell.sectionLabel}>Devices asking for this vault</h3>
      <p className={shell.sectionHint}>
        Approve only a device you recognise, showing the same 12 digits.
        Approving gives it every key of this vault, old ones included.
        {requests.some((d) => d.kind === 'agent') &&
          ' An agent can then read every secret here: give one a vault that holds only what it should use.'}
      </p>
      {error && <p className={shell.error}>{error}</p>}
      {requests.map((d) => (
        <div
          key={deviceId(d)}
          className={shell.row}
          data-testid="device-request"
        >
          <div className={shell.rowMain}>
            <div className={shell.rowName}>
              {d.label || (d.kind === 'agent' ? 'Agent' : 'Browser')}{' '}
              {d.kind === 'agent' && (
                <span className={shell.badge} data-testid="agent-badge">
                  agent
                </span>
              )}{' '}
              <span className={shell.badge}>
                code{' '}
                <span className={shell.mono}>
                  {confirmationCode(d.fingerprint)}
                </span>
              </span>
            </div>
            <div className={shell.rowSub}>
              {d.account === me
                ? 'your account'
                : (nameOf?.(d.account) ??
                  `account ${shortAccount(d.account)}`)}{' '}
              · registered {asDate(d.added_at).toLocaleString()}
            </div>
          </div>
          <div className={shell.rowActions}>
            <button
              type="button"
              className={shell.btn}
              disabled={busy !== null}
              onClick={() => void act(d, () => session.approve(d))}
              data-testid="approve-device"
            >
              Approve
            </button>
            <button
              type="button"
              className={shell.btnGhost}
              disabled={busy !== null}
              onClick={() => void act(d, () => session.deny(d))}
            >
              Deny
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
