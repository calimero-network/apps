/**
 * The console on the devserver: the desk and development account picked at sign-in, with
 * switchers for both in the sidebar (handy for trying a conversation from two agents' side).
 */
import React, { useEffect, useMemo, useState } from 'react';
import styled from 'styled-components';
import { useNavigate } from 'react-router-dom';

import { tokens as t } from '../../theme';
import { agentBackend, type AgentBackend, type DevAccount } from '../../shared/backend';
import { clearDevSession, readDevSession, writeDevSession } from '../../devSession';
import { SelectMenu } from '../../components/Dropdown';
import { Switcher } from '../../components/Sidebar';
import DeskWorkspace from './DeskWorkspace';

interface Loaded {
  desks: string[];
  accounts: DevAccount[];
}

export default function DevAppPage(): React.ReactElement | null {
  const navigate = useNavigate();
  const session = readDevSession();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [desk, setDesk] = useState(session?.desk ?? '');
  const [account, setAccount] = useState(session?.account ?? '');

  useEffect(() => {
    void agentBackend()
      .then(async (b) => {
        const [desks, accounts] = await Promise.all([b.desks!(), b.accounts!()]);
        setLoaded({ desks, accounts: accounts.filter((a) => a.role !== 'guest') });
        setDesk((d) => (desks.includes(d) ? d : (desks[0] ?? '')));
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  // One backend per desk and account: switching either opens the desk afresh.
  const [be, setBe] = useState<AgentBackend | null>(null);
  useEffect(() => {
    if (!loaded || !desk || !account) return;
    let live = true;
    void agentBackend().then((b) => {
      b.use(desk, account);
      if (live) setBe(b);
    });
    writeDevSession({ desk, account });
    return () => {
      live = false;
    };
  }, [loaded, desk, account]);

  const context = useMemo(
    () =>
      loaded && (
        <Switcher>
          <span className="label">Desk</span>
          <div className="ctl">
            <SelectMenu testId="dev-desk-select" ariaLabel="Desk" value={desk} options={loaded.desks} onChange={setDesk} />
          </div>
          <div className="label-gap" />
          <span className="label">Working as</span>
          <div className="ctl">
            <SelectMenu
              testId="dev-account-select"
              ariaLabel="Development account"
              value={account}
              options={loaded.accounts.map((a) => ({ value: a.account, label: `${a.account} · ${a.role}` }))}
              onChange={setAccount}
            />
          </div>
        </Switcher>
      ),
    [loaded, desk, account],
  );

  if (error) {
    return (
      <Center>
        <div>
          <strong>The devserver did not answer</strong>
          {error}
        </div>
      </Center>
    );
  }
  if (!loaded || !be || be.desk !== desk || be.me !== account) return <Center>Opening the desk…</Center>;

  return (
    <DeskWorkspace
      key={`${desk}/${account}`}
      be={be}
      deskName={desk}
      context={context}
      onSignOut={() => {
        clearDevSession();
        navigate('/', { replace: true });
      }}
      workspace={null}
      devAccounts={loaded.accounts}
      openInvite={null}
    />
  );
}

const Center = styled.div`
  min-height: 100vh;
  display: grid;
  place-items: center;
  color: ${t.color.text3};
  font-size: 13px;
  text-align: center;
  line-height: 1.6;
  strong { display: block; color: ${t.color.text}; font-size: 15px; }
`;
