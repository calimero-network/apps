import { useState, type SyntheticEvent } from "react";
import { clusterName } from "@calimero-apps/connect";
import { lastUsedName } from "@calimero-apps/names";
import { NodeShield } from "@calimero-apps/passkey";

import { roleName } from "./lib/manage";
import { saveNameToWorkspaces, type SavedName } from "./lib/orgs";
import { MAX_NAME_LENGTH, nameProblem } from "./lib/people";
import { useOrg, useSpaceNames } from "./names";
import { useSessionApi, useSignedIn } from "./sessionContext";
import { ExportWorkspace } from "./ExportWorkspace";
import { PlanCredits } from "./PlanCredits";
import { StoredModels } from "./StoredModels";
import { Usage, type UsageClient } from "./Usage";
import { Avatar, Icon } from "./ui";
import type { Workspace } from "./useWorkspace";

/** Where this session's node is, in words. */
function whereSignedIn(session: ReturnType<typeof useSessionApi>["api"]["session"]): { label: string; detail: string } {
  if (session.status !== "signed-in") return { label: "Not signed in", detail: "" };
  const t = session.target;
  if (t.kind === "local") return { label: "Local node", detail: t.nodes[0] ?? "" };
  const cluster = clusterName(t);
  return { label: "Calimero Cloud", detail: cluster ?? t.cluster };
}

/** The way back from Profile: the open workspace by name, or the picker. */
function backLabel(workspaceName: string | null): string {
  if (workspaceName === null) return "Your workspaces";
  return workspaceName ? `Back to ${workspaceName}` : "Back to your workspace";
}

/** "A", "A and B", "A, B and 2 more". */
function listOf(names: string[]): string {
  if (names.length <= 2) return names.join(" and ");
  const shown = names.slice(0, 2).join(", ");
  return names.length === 3 ? `${shown} and ${names[2]}` : `${shown} and ${names.length - 2} more`;
}

/** What to tell the person once a save came back. */
function outcome(r: SavedName): { ok: boolean; text: string } {
  if (r.failed.length === 0 && r.saved.length === 0) {
    return { ok: true, text: "Saved on this browser. It is used when you create a workspace." };
  }
  if (r.failed.length === 0) return { ok: true, text: `Saved in ${listOf(r.saved)}.` };
  if (r.saved.length === 0) return { ok: false, text: "Your name wasn't saved. Try again." };
  return { ok: false, text: `Saved in ${listOf(r.saved)}, but not in ${listOf(r.failed)}. Try again.` };
}

/**
 * Your name: what teammates see in every Sylence workspace you are in, and
 * what the extension calls you when you record. Saved to the org of each of
 * your workspaces, and kept in this browser for the next one you create.
 */
function NameSection({ workspaceName }: { workspaceName: string | null }) {
  const { accountId, client, source } = useSignedIn();
  const { org, reload } = useOrg();
  const { nameOf } = useSpaceNames();
  const [saved, setSaved] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const name = saved ?? nameOf(accountId);

  function start() {
    setEditing(name ?? lastUsedName());
    setProblem(null);
    setMessage(null);
  }

  function cancel() {
    setEditing(null);
    setProblem(null);
  }

  async function save(e: SyntheticEvent) {
    e.preventDefault();
    if (editing === null || busy) return;
    const wrong = nameProblem(editing);
    setProblem(wrong);
    if (wrong) return;
    const clean = editing.trim();
    setBusy(true);
    setMessage(null);
    try {
      const result = await saveNameToWorkspaces(client, source, accountId, clean, { org, name: workspaceName });
      const said = outcome(result);
      setMessage(said);
      if (said.ok || result.saved.length > 0) {
        setSaved(clean);
        setEditing(null);
        reload();
      }
    } catch {
      setMessage({ ok: false, text: "Your name wasn't saved. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card profile-card">
      {name ? (
        <Avatar account={accountId} size={64} />
      ) : (
        <span className="profile-icon large" aria-hidden="true">
          <Icon name="user" size={30} />
        </span>
      )}
      <div className="profile-who">
        {editing === null ? (
          <>
            <h2 className="profile-name">{name ?? <span className="dim">No name set yet</span>}</h2>
            <p className="small dim">Shown to your teammates in every Sylence workspace you are in, and used by the extension when you record.</p>
            <button type="button" className="btn small ghost" onClick={start}>
              <Icon name="pen" /> {name ? "Edit" : "Set your name"}
            </button>
          </>
        ) : (
          <form className="profile-name-form" onSubmit={(e) => void save(e)} noValidate>
            <label className="small dim" htmlFor="profile-name-input">
              Your name, up to {MAX_NAME_LENGTH} characters
            </label>
            <div className="row">
              <input
                id="profile-name-input"
                autoFocus
                autoComplete="name"
                value={editing}
                disabled={busy}
                aria-invalid={problem ? true : undefined}
                aria-describedby={problem ? "profile-name-problem" : undefined}
                onChange={(e) => {
                  setEditing(e.target.value);
                  if (problem) setProblem(nameProblem(e.target.value));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") cancel();
                }}
              />
              <button type="submit" className="btn small primary" disabled={busy}>
                {busy ? "Saving…" : "Save"}
              </button>
              <button type="button" className="btn small ghost" onClick={cancel} disabled={busy}>
                Cancel
              </button>
            </div>
            {problem && (
              <p id="profile-name-problem" className="err" role="alert">
                {problem}
              </p>
            )}
          </form>
        )}
        {message &&
          (message.ok ? (
            <p className="small dim profile-name-saved" role="status">
              <Icon name="check" /> {message.text}
            </p>
          ) : (
            <p className="err" role="alert">
              {message.text}
            </p>
          ))}
      </div>
    </section>
  );
}

/** You: your name, account, how and where you signed in, your role here, and the node's security details. */
export function ProfilePage({
  workspaceName,
  onBack,
  onSwitchWorkspace,
  onLogout,
  usageClient = null,
  workspace,
}: {
  /** `null` when no workspace is open. */
  workspaceName: string | null;
  /** The open workspace, for "Export workspace". */
  workspace?: Pick<Workspace, "client" | "blobs">;
  /** Back to the open workspace, or to the workspace picker when none is open. */
  onBack?: () => void;
  onSwitchWorkspace?: () => void;
  onLogout: () => void;
  /** The open workspace, for its figures in Usage. */
  usageClient?: UsageClient | null;
}) {
  const { accountId } = useSignedIn();
  const { api } = useSessionApi();
  const { members } = useOrg();
  const { nameOf } = useSpaceNames();
  const [copied, setCopied] = useState(false);
  const where = whereSignedIn(api.session);

  return (
    <div className="profile-page">
      {onBack && (
        <button type="button" className="btn ghost back" onClick={onBack}>
          <Icon name="left" /> {backLabel(workspaceName)}
        </button>
      )}
      <header className="page-head">
        <div>
          <h1>Profile</h1>
          <p className="dim">Your account, and how you are signed in.</p>
        </div>
      </header>

      <NameSection workspaceName={workspaceName} />

      <section className="card">
        <h2>Account</h2>
        <dl className="facts">
          <div>
            <dt>Signed in with</dt>
            <dd>
              <Icon name="key" /> Passkey
            </dd>
          </div>
          <div>
            <dt>Signed in to</dt>
            <dd>
              {where.label}
              {where.detail && <span className="mono dim"> · {where.detail}</span>}
            </dd>
          </div>
          {workspaceName !== null && (
            <div>
              <dt>Workspace</dt>
              <dd>
                {workspaceName || "Unnamed workspace"}
                {members && <span className="role-badge">{roleName(members.roles.get(accountId))}</span>}
              </dd>
            </div>
          )}
        </dl>
        <div className="row profile-actions">
          {onSwitchWorkspace && (
            <button type="button" className="btn" onClick={onSwitchWorkspace}>
              Switch workspace
            </button>
          )}
          <button type="button" className="btn danger-ghost" onClick={onLogout}>
            Log out
          </button>
        </div>
      </section>

      <PlanCredits />

      <Usage client={usageClient} />

      {workspace && workspaceName !== null && (
        <ExportWorkspace client={workspace.client} blobs={workspace.blobs} workspaceName={workspaceName} me={accountId} nameOf={nameOf} />
      )}

      <StoredModels />

      <details className="card advanced-details" data-testid="profile-advanced">
        <summary>
          <span>Advanced</span>
          <Icon name="down" />
        </summary>
        <dl className="facts">
          <div>
            <dt>Identity ID</dt>
            <dd className="fact-id">
              <span className="mono wrap-anywhere">{accountId}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label="Copy identity ID"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(accountId)
                    .then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    })
                    .catch(() => undefined);
                }}
              >
                <Icon name={copied ? "check" : "copy"} />
              </button>
            </dd>
          </div>
          <div>
            <dt>Node security</dt>
            <dd className="shield-slot">
              <NodeShield />
            </dd>
          </div>
        </dl>
      </details>
    </div>
  );
}
