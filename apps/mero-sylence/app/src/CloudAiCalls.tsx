import { useEffect, useState } from "react";
import { UpgradePrompt, unitsLabel } from "@calimero-apps/billing";
import "@calimero-apps/billing/billing.css";
import { BILLING_HASH, CALL_UNITS, type BillingClient } from "./lib/billing";
import { Icon } from "./ui";
import "./billing.css";

/** Where a meeting's Cloud AI run stands on the workspace's calls. */
export type CallsState =
  /** Billing off, not set up, or unreadable: nothing to show, nothing locked. */
  | { kind: "off" }
  | { kind: "loading" }
  /** The meeting's transcript used its call already: re-running on the same content is free. */
  | { kind: "covered" }
  | { kind: "has"; left: number }
  /** No call left and the meeting has none: Cloud AI is locked. */
  | { kind: "out" };

/** The workspace's calls for a Cloud AI run of `meetingId` (any meeting when none), read while `on`. */
export function useCloudAiCalls(client: BillingClient | null, meetingId: string | null, on = true): CallsState {
  const [state, setState] = useState<CallsState>(client && on ? { kind: "loading" } : { kind: "off" });
  useEffect(() => {
    if (!client || !on) {
      setState({ kind: "off" });
      return;
    }
    let live = true;
    setState({ kind: "loading" });
    void (async () => {
      try {
        const balance = await client.balance();
        if (!balance.configured) return live && setState({ kind: "off" });
        if (meetingId && (await client.covers(meetingId).catch(() => false))) return live && setState({ kind: "covered" });
        if (live) setState(balance.credits > 0 ? { kind: "has", left: balance.credits } : { kind: "out" });
      } catch {
        if (live) setState({ kind: "off" });
      }
    })();
    return () => {
      live = false;
    };
  }, [client, meetingId, on]);
  return state;
}

/**
 * Under a Cloud AI choice: the calls left and what this run takes, or a lock and the way
 * to buy when the workspace is out. Nothing with billing off or not set up.
 */
export function CloudAiCalls({ state, pickLocal = "pick Local model" }: { state: CallsState; pickLocal?: string }) {
  if (state.kind === "off" || state.kind === "loading") return null;
  if (state.kind === "out") {
    return (
      <div className="cloud-calls" data-testid="cloud-ai-locked">
        <UpgradePrompt
          compact
          title="Out of Cloud AI calls"
          action={
            <a className="btn small" href={BILLING_HASH}>
              <Icon name="card" size={14} /> Buy calls
            </a>
          }
        >
          {`This workspace has used its calls. Buy more, or ${pickLocal}: it's free.`}
        </UpgradePrompt>
      </div>
    );
  }
  const text =
    state.kind === "covered"
      ? "This meeting already used its call: re-running on the same content is free."
      : `Uses 1 of this workspace's ${unitsLabel(state.left, CALL_UNITS, "en-US")}.`;
  return (
    <p className="cloud-calls dim small" data-testid="cloud-ai-calls">
      <Icon name={state.kind === "covered" ? "check" : "sparkle"} size={12} /> {text}
    </p>
  );
}
