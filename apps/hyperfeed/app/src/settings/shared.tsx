import { useMemo, useState } from "react";
import type { AgentMode } from "../backend";
import { messageOf } from "../useFeed";
import { Badge } from "../feed/Badge";
import { appKeyForPackage, appLook, CORE_PACKAGES } from "../apps";

export const AGENT_OPTIONS: { id: AgentMode; label: string }[] = [
  { id: "act", label: "Act" },
  { id: "ask", label: "Ask first" },
  { id: "read", label: "Read only" },
  { id: "off", label: "Off" },
];

/**
 * The core apps you have, by key, and the packages of those you do not, offered
 * for install. `here` is null until your node says (and in the demo).
 */
export function useCoreApps(installed: string[] | null): { here: string[] | null; missing: string[] } {
  return useMemo(() => {
    if (!installed) return { here: null, missing: [] };
    const has = (pkg: string) => installed.includes(appKeyForPackage(pkg, ""));
    return { here: CORE_PACKAGES.filter(has).map((pkg) => appKeyForPackage(pkg, "")), missing: CORE_PACKAGES.filter((pkg) => !has(pkg)) };
  }, [installed]);
}

/**
 * What a control was just set to, shown until the contract's answer is read
 * back. Without it a checkbox snaps back to its old state for the length of
 * the round trip, which reads as the click not having worked.
 */
export function usePending() {
  const [pending, setPending] = useState<Record<string, string | boolean>>({});
  const write = async (key: string, value: string | boolean, call: () => Promise<void>) => {
    setPending((p) => ({ ...p, [key]: value }));
    try {
      await call();
    } finally {
      setPending((p) => {
        const next = { ...p };
        delete next[key];
        return next;
      });
    }
  };
  return { pending, write };
}

/** A core app not on your node: Install, in place of what the agent may do there. */
export function InstallRow({ pkg, install }: { pkg: string; install: ((pkg: string) => Promise<void>) | null }) {
  const app = appKeyForPackage(pkg, "");
  return (
    <tr className="not-installed">
      <th scope="row">
        <span className="app-cell">
          <Badge app={app} size="sm" />
          {appLook(app).name}
        </span>
      </th>
      <td colSpan={2}>
        <InstallControl pkg={pkg} install={install} />
      </td>
    </tr>
  );
}

/** Install a core app, and "Not on your node" beside it, or why the install failed. */
export function InstallControl({ pkg, install }: { pkg: string; install: ((pkg: string) => Promise<void>) | null }) {
  const look = appLook(appKeyForPackage(pkg, ""));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className="install-cell">
      <button
        type="button"
        className="ghost small"
        disabled={!install || busy}
        aria-label={`Install ${look.name}`}
        onClick={async () => {
          if (!install) return;
          setBusy(true);
          setFailed(null);
          try {
            await install(pkg);
          } catch (e) {
            setFailed(messageOf(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Installing…" : "Install"}
      </button>
      {failed ? (
        <span className="error-text" role="alert">
          {failed}
        </span>
      ) : (
        <span className="muted small-text">Not on your node</span>
      )}
    </span>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  options: { id: T; label: string }[];
  disabled: boolean;
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          className={value === o.id ? "on" : ""}
          disabled={disabled}
          onClick={() => value !== o.id && onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
