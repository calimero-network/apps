import { useEffect, useState, type ReactNode } from "react";
import type { CloudAiUsage, MeetingView, StorageUsage } from "./generated/client";
import { billing as defaultBilling, type BillingClient } from "./lib/billing";
import { CLOUD_AI_READY } from "./lib/analyzeWith";
import { listStoredModels } from "./lib/storedModels";
import { LOCAL_RUN_KINDS, LOCAL_RUN_NAMES, activityOf, bytesOf, hoursOf, readLocalRuns, type LocalRuns } from "./lib/usage";
import { Icon } from "./ui";

/** Recordings one account keeps (the contract's `MAX_RECORDINGS_PER_ACCOUNT`). */
export const MAX_RECORDINGS = 100;

/** What Usage reads from the open workspace. */
export type UsageClient = {
  storageUsage(): Promise<StorageUsage>;
  cloudAiUsage(): Promise<CloudAiUsage>;
  listMeetings(): Promise<MeetingView[]>;
};

type Estimate = { usage?: number; quota?: number };

const defaultEstimate = (): Promise<Estimate | undefined> =>
  globalThis.navigator?.storage?.estimate?.() ?? Promise.resolve(undefined);

const count = (n: number) => n.toLocaleString("en-US");

const day = (ms: string) => {
  const d = new Date(Number(ms));
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

/** Workspace figures: `undefined` while loading, `null` when unread. */
interface FromWorkspace {
  storage?: StorageUsage | null;
  cloud?: CloudAiUsage | null;
  meetings?: MeetingView[] | null;
}

const settled = <T,>(r: PromiseSettledResult<T>): T | null => (r.status === "fulfilled" ? r.value : null);

function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <div className="usage-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <span style={{ width: `${share * 100}%` }} />
    </div>
  );
}

function Block({ id, icon, title, note, children }: { id: string; icon: "download" | "sparkle" | "monitor" | "wave"; title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <article className="usage-block" aria-labelledby={`usage-${id}`} data-testid={`usage-${id}`}>
      <header>
        <span className="usage-icon" aria-hidden="true">
          <Icon name={icon} size={14} />
        </span>
        <h3 id={`usage-${id}`}>{title}</h3>
        {note}
      </header>
      {children}
    </article>
  );
}

function Row({ label, children, meter }: { label: string; children: ReactNode; meter?: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {children}
        {meter}
      </dd>
    </div>
  );
}

const loading = <span className="dim">…</span>;
const unread = <span className="dim">—</span>;

/**
 * Usage, on the Profile page: what this account keeps and runs. Storage (recordings kept, their size, the
 * models and everything else this browser keeps for the site), Cloud AI (calls left and the requests in the
 * node's 30-day window), Local AI (runs on this device, counted in this browser only) and the open workspace's
 * activity. Without an open workspace, only this device's figures.
 */
export function Usage({
  client,
  billingClient = defaultBilling(),
  cloudReady = CLOUD_AI_READY,
  store,
  estimate = defaultEstimate,
  localRuns = readLocalRuns,
}: {
  /** The open workspace; `null` when none is. */
  client: UsageClient | null;
  billingClient?: BillingClient | null;
  cloudReady?: boolean;
  store?: CacheStorage;
  estimate?: () => Promise<Estimate | undefined>;
  localRuns?: () => LocalRuns;
}) {
  const [ws, setWs] = useState<FromWorkspace>({});
  const [models, setModels] = useState<number | null>(null);
  const [browser, setBrowser] = useState<Estimate | null | undefined>(undefined);
  const [callsLeft, setCallsLeft] = useState<number | null | undefined>(undefined);
  const [runs] = useState(localRuns);
  const showCalls = !!billingClient && cloudReady;

  useEffect(() => {
    let live = true;
    void listStoredModels(store ?? globalThis.caches).then((list) => live && setModels(list.reduce((n, m) => n + m.bytes, 0)));
    estimate()
      .then((e) => live && setBrowser(e ?? null))
      .catch(() => live && setBrowser(null));
    return () => {
      live = false;
    };
  }, [store, estimate]);

  useEffect(() => {
    if (!showCalls) return;
    let live = true;
    billingClient
      .balance()
      .then((b) => live && setCallsLeft(b.credits))
      .catch(() => live && setCallsLeft(null));
    return () => {
      live = false;
    };
  }, [billingClient, showCalls]);

  useEffect(() => {
    if (!client) return;
    let live = true;
    setWs({});
    void Promise.allSettled([client.storageUsage(), client.cloudAiUsage(), client.listMeetings()]).then(([s, c, m]) => {
      if (live) setWs({ storage: settled(s), cloud: settled(c), meetings: settled(m) });
    });
    return () => {
      live = false;
    };
  }, [client]);

  const value = <T,>(v: T | null | undefined, show: (v: T) => ReactNode) => (v === undefined ? loading : v === null ? unread : show(v));
  const activity = ws.meetings ? activityOf(ws.meetings) : ws.meetings;
  const localTotal = LOCAL_RUN_KINDS.reduce((n, k) => n + runs[k], 0);
  const noWorkspace = <p className="dim small usage-none">Open a workspace to see these.</p>;

  return (
    <section className="card usage" data-testid="usage" aria-labelledby="usage-title">
      <div className="stored-head">
        <h2 id="usage-title">Usage</h2>
      </div>
      <div className="usage-grid">
        <Block id="storage" icon="download" title="Storage">
          <dl className="usage-facts">
            {client && (
              <>
                <Row
                  label="Recordings kept"
                  meter={ws.storage && <Meter value={ws.storage.recordings} max={MAX_RECORDINGS} label="Recordings kept" />}
                >
                  {value(ws.storage, (s) => (
                    <>
                      {count(s.recordings)} <span className="dim">of {MAX_RECORDINGS}</span>
                    </>
                  ))}
                </Row>
                <Row label="Recording size">{value(ws.storage, (s) => bytesOf(Number(s.bytes)))}</Row>
              </>
            )}
            <Row label="Downloaded models">{models === null ? loading : bytesOf(models)}</Row>
            <Row label="Browser storage for this site">
              {value(browser, (e) =>
                e.usage === undefined ? (
                  unread
                ) : (
                  <>
                    {bytesOf(e.usage)}
                    {e.quota ? <span className="dim"> of {bytesOf(e.quota)}</span> : null}
                  </>
                ),
              )}
            </Row>
          </dl>
        </Block>

        <Block id="cloud" icon="sparkle" title="Cloud AI" note={cloudReady ? undefined : <span className="soon-tag">Coming soon</span>}>
          {client || showCalls ? (
            <>
              <dl className="usage-facts">
                {showCalls && <Row label="Calls left">{value(callsLeft, count)}</Row>}
                {client && (
                  <Row
                    label="Requests this period"
                    meter={ws.cloud && <Meter value={ws.cloud.requests} max={ws.cloud.max} label="Cloud AI requests this period" />}
                  >
                    {value(ws.cloud, (c) => (
                      <>
                        {count(c.requests)} <span className="dim">of {count(c.max)}</span>
                      </>
                    ))}
                  </Row>
                )}
              </dl>
              {client && ws.cloud && (
                <p className="dim small usage-window" data-testid="usage-window">
                  {day(ws.cloud.windowStart)} – {day(ws.cloud.windowEnd)}. The count starts again on {day(ws.cloud.windowEnd)}.
                </p>
              )}
            </>
          ) : (
            noWorkspace
          )}
        </Block>

        <Block id="local" icon="monitor" title="Local AI" note={<span className="dim small usage-note">on this device</span>}>
          <dl className="usage-facts">
            {LOCAL_RUN_KINDS.map((k) => (
              <Row key={k} label={LOCAL_RUN_NAMES[k]}>
                {count(runs[k])}
              </Row>
            ))}
          </dl>
          {localTotal === 0 && <p className="dim small usage-none">Nothing run on this device yet.</p>}
        </Block>

        <Block id="activity" icon="wave" title="Activity" note={client ? <span className="dim small usage-note">this workspace</span> : undefined}>
          {client ? (
            <dl className="usage-facts">
              <Row label="Meetings">{value(activity, (a) => count(a.meetings))}</Row>
              <Row label="Hours">{value(activity, (a) => hoursOf(a.durationMs))}</Row>
              <Row label="Words">{value(activity, (a) => count(a.words))}</Row>
              <Row label="Open actions">{value(activity, (a) => count(a.openActions))}</Row>
            </dl>
          ) : (
            noWorkspace
          )}
        </Block>
      </div>
    </section>
  );
}
