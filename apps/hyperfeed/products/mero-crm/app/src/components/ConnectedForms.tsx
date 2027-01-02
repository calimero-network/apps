import { useEffect, useState } from 'react';

import { MeroCrmClient, type ConnectedForms as Forms } from '../generated/client';
import type { UseCrmReturn } from '../hooks/useCrm';
import { useSignedIn } from '../sessionContext';
import { describeAppError } from '@calimero-apps/connect';
import { Button, Panel, Row } from './ui';

/** The Hyperfeed Forms workspaces that add deals to this pipeline, and how to stop one. Nothing when there is none. */
export default function ConnectedForms({
  pipeline,
  data,
  nameOf,
}: {
  pipeline: string;
  data: Pick<UseCrmReturn, 'act' | 'version'>;
  nameOf: (account: string) => string;
}): React.ReactElement | null {
  const [all, setAll] = useState<Forms[]>([]);
  const [error, setError] = useState<string | null>(null);
  const { client, after } = useSignedIn();
  const { act, version } = data;
  useEffect(() => {
    let live = true;
    new MeroCrmClient(client, pipeline, { after }).connectedForms().then(
      (found) => live && setAll(found),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [client, pipeline, after, version]);
  if (all.length === 0) return null;
  return (
    <Panel data-testid="connected-forms">
      <h3>Hyperfeed Forms</h3>
      <p className="help">Responses to these workspaces&apos; forms become contacts and deals in this pipeline.</p>
      {all.map((f) => (
        <Row key={f.app} data-testid="connected-form">
          <span>
            <strong>{f.name || 'Forms workspace'}</strong>, connected by {nameOf(f.connectedBy)}
          </span>
          <Button onClick={() => void act((c) => c.disconnectForms({ app: f.app })).catch((e: unknown) => setError(describeAppError(e)))}>
            Disconnect
          </Button>
        </Row>
      ))}
      {error && <p role="alert">{error}</p>}
    </Panel>
  );
}
