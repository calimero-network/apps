import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { APP_ROUTE, PRODUCT_NAME } from '../config';
import { agentBackend, type DevAccount } from '../shared/backend';
import { readDevSession, writeDevSession } from '../devSession';
import AvatarGlyph from './AvatarGlyph';
import { SelectMenu } from './Dropdown';
import { Close, Dialog, ErrorLine, Overlay } from './modalKit';
import styled from 'styled-components';
import { tokens as t } from '../theme';

/**
 * The devserver's sign-in: pick a desk and one of its development accounts. A cluster signs
 * in with a passkey instead (SignInModal).
 */
export default function DevSignInModal({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [desks, setDesks] = useState<string[]>([]);
  const [accounts, setAccounts] = useState<DevAccount[]>([]);
  const [desk, setDesk] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void agentBackend()
      .then(async (be) => {
        const [d, a] = await Promise.all([be.desks!(), be.accounts!()]);
        if (!live) return;
        setDesks(d);
        setAccounts(a.filter((x) => x.role !== 'guest'));
        const kept = readDevSession()?.desk;
        setDesk(kept && d.includes(kept) ? kept : (d[0] ?? ''));
      })
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      live = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const pick = (account: string) => {
    writeDevSession({ desk, account });
    navigate(APP_ROUTE);
  };

  return (
    <Overlay onClick={onClose}>
      <Dialog role="dialog" aria-modal="true" aria-labelledby="dev-signin-title" onClick={(e) => e.stopPropagation()} data-testid="dev-signin">
        <Close onClick={onClose} aria-label="Close">×</Close>
        <h3 id="dev-signin-title">Sign in to {PRODUCT_NAME}</h3>
        <p className="sub">
          This is the devserver: no passkeys, no cluster. Pick a desk and the development account to work as.
        </p>
        <Body>
          {desks.length > 1 && (
            <div className="desk">
              <span>Desk</span>
              <SelectMenu ariaLabel="Desk" value={desk} options={desks} onChange={setDesk} testId="dev-desk" />
            </div>
          )}
          <div className="list">
            {accounts.map((a) => (
              <button key={a.account} type="button" onClick={() => pick(a.account)} data-testid="dev-account">
                <AvatarGlyph seed={a.account} size="md" />
                <span className="who">
                  <b>{a.account}</b>
                  <small>{a.role === 'owner' ? 'Owner' : a.role === 'admin' ? 'Admin' : 'Agent'}</small>
                </span>
                <span className="go">Sign in</span>
              </button>
            ))}
            {!accounts.length && !error && <p className="sub">Asking the devserver…</p>}
          </div>
        </Body>
        {error && <ErrorLine>{error}</ErrorLine>}
      </Dialog>
    </Overlay>
  );
}

const Body = styled.div`
  margin-top: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  .desk { display: flex; align-items: center; gap: 10px; font-size: 12px; font-weight: 600; color: ${t.color.text2}; }
  .desk > div { flex: 1; }
  .list { display: flex; flex-direction: column; gap: 6px; }
  .list button {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    text-align: left;
    font: inherit;
    padding: 10px 12px;
    border-radius: ${t.radius};
    border: 1px solid ${t.color.border};
    background: ${t.color.raised};
    color: ${t.color.text};
    cursor: pointer;
    &:hover { border-color: ${t.color.accentBorder}; background: ${t.color.hover}; }
    &:hover .go { color: ${t.color.accentText}; }
  }
  .who { display: flex; flex-direction: column; flex: 1; }
  .who b { font-size: 13.5px; }
  .who small { font-size: 12px; color: ${t.color.text3}; }
  .go { font-size: 12px; font-weight: 600; color: ${t.color.text3}; }
`;
