import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ConsentNotStarted, describeError } from "@calimero-apps/connect";
import { CreateWorkspaceDialog } from "@calimero-network/mero-react";
import { lastUsedName, setOrgName } from "@calimero-apps/names";
import { reviewRelease, useResolvedSource } from "@calimero-apps/passkey";
import { createWorkspaceInNewOrg, inviteUrl, listOrgs, listWorkspaces, type OrgRow, type WorkspaceRow } from "./lib/orgs";
import { canDeleteWorkspace, deleteWorkspace, deleteWorkspaceOrg, roleName } from "./lib/manage";
import { avatarHue } from "./lib/people";
import { CreatingWorkspace, type CreateStep } from "./CreatingWorkspace";
import { DeleteWorkspaceDialog } from "./DeleteWorkspaceDialog";
import { ErrorToast } from "./ErrorToast";
import { LoadError } from "./LoadError";
import { record, describeError as devError } from "./lib/devlog";
import { forgetWorkspaceRecordings } from "./useRecording";
import type { ActiveWorkspace } from "./lib/workspaceStore";
import { APP_PACKAGE, PRODUCT } from "./session";
import { useSignedIn } from "./sessionContext";
import { Icon } from "./ui";
import { usePresence } from "./usePresence";
import { deleteConsentOptions, useWorkspaceDeletion } from "./useWorkspaceDeletion";

const CREATE_LABELS = {
  title: "Start a workspace",
  subtitle: "Your team's meetings live here. You'll be its owner and can invite people.",
  nameLabel: "Workspace name",
  namePlaceholder: "e.g. Product team",
  selfLabel: "Your name, as your team sees it",
  selfPlaceholder: "e.g. Alex",
};

/** Each account's last workspace list read here, shown while a later read fails. */
const lastLists = new Map<string, WorkspaceRow[]>();

function shortId(id: string) {
  return id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
}

/** A still panel beside the ways in: what Sylence is for, in one line, and a saved meeting drawn under it. */
function PickerShowcase() {
  return (
    <aside className="showcase" aria-label={`Why ${PRODUCT}`}>
      <span className="showcase-eyebrow">Private meeting notes</span>
      <h2 className="showcase-slogan">
        Every word remembered.
        <br />
        Only your team can listen.
      </h2>
      <ul className="showcase-points">
        <li>
          <Icon name="mic" /> Transcribed on your laptop, no bot in the call
        </li>
        <li>
          <Icon name="key" /> Sealed in a secure enclave
        </li>
        <li>
          <Icon name="users" /> Read, search and act on it together
        </li>
      </ul>
      <div className="showcase-card" aria-hidden="true">
        <div className="showcase-card-head">
          <img src="./favicon.svg" alt="" width={16} height={16} />
          <strong>Launch plan</strong>
          <span className="dim">Google Meet · 0:42</span>
          <span className="showcase-seal">
            <Icon name="key" size={11} /> Sealed
          </span>
        </div>
        <p>
          <b className="sc-who amber">Eve</b> Let&apos;s lock the launch plan today.
        </p>
        <p>
          <b className="sc-who blue">John</b> The store listing is ready.
        </p>
        <p className="todo">
          <span className="sc-check" /> Send the deck by Friday
          <b className="sc-who blue">John</b>
        </p>
      </div>
    </aside>
  );
}

/** One workspace: its own colour, name and your role; open it, or delete it from the "⋯" menu. */
function WorkspaceCard({
  workspace: w,
  orgName,
  role,
  canDelete,
  onOpen,
  onDelete,
}: {
  workspace: WorkspaceRow;
  orgName: string;
  role: string;
  canDelete: boolean;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const menuPresence = usePresence(menu);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setMenu(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [menu]);
  const name = w.name || "Unnamed workspace";
  // The org is worth naming only when it is not just the workspace's own name.
  const org = orgName && orgName !== w.name ? orgName : null;
  return (
    <li className="ws-item" style={{ "--ws-hue": avatarHue(w.appId) } as CSSProperties}>
      <button type="button" className="ws-card" onClick={onOpen}>
        <span className="ws-mark" aria-hidden="true">
          {name.slice(0, 1).toUpperCase()}
        </span>
        <span className="ws-text">
          <span className="ws-name">{name}</span>
          <span className="ws-meta">
            <span className={`ws-role ${role}`}>{roleName(role)}</span>
            {org && <span className="dim small">in {org}</span>}
          </span>
        </span>
      </button>
      {canDelete && (
        <div className="ws-more" ref={ref}>
          <button
            type="button"
            className="icon-btn"
            aria-label={`More for ${name}`}
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
          >
            <Icon name="more" />
          </button>
          {menuPresence.mounted && (
            <div className={`menu-panel glass-float ws-more-panel${menuPresence.closing ? " closing" : ""}`} role="menu">
              <button
                role="menuitem"
                className="menu-item danger-text"
                onClick={() => {
                  setMenu(false);
                  onDelete();
                }}
              >
                <Icon name="trash" /> Delete workspace
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Choose a workspace, or get one: start a new one (a new organization you
 * own), or join a team with an invite link.
 */
export function WorkspacePicker({
  onOpen,
  createOnly = false,
  deleteAppId = null,
  onDeleteClosed,
}: {
  onOpen: (w: ActiveWorkspace) => void;
  /** Only the ways to get a workspace: the extension asked for a new one. */
  createOnly?: boolean;
  /** Open the delete dialog for this workspace once the list is in (`#/w/<appId>/delete`, from the extension). */
  deleteAppId?: string | null;
  /** The delete dialog closed: cancelled, or the workspace deleted here. */
  onDeleteClosed?: () => void;
}) {
  const { client, accountId, source, passkey, after } = useSignedIn();
  const { source: release, pending: releasePending } = useResolvedSource(client, accountId, source);
  const [orgs, setOrgs] = useState<OrgRow[] | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[] | null>(() => lastLists.get(accountId) ?? null);
  const [error, setError] = useState<unknown>(null);
  /** Why the last workspace creation failed: kept until dismissed, not cleared by the list reload. */
  const [createError, setCreateError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  /** The workspace being made, and how far along: the picker is blocked until it opens or fails. */
  const [creating, setCreating] = useState<{ name: string; step: CreateStep } | null>(null);
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  /** The workspace whose delete is being confirmed, and whether it is underway. */
  const [deleting, setDeleting] = useState<{ appId: string; name: string; org: string | null; busy: boolean } | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const deletion = useWorkspaceDeletion(deleting ? { appId: deleting.appId, org: deleting.org } : null);
  const asked = useRef<string | null>(null);

  useEffect(() => {
    let live = true;
    Promise.all([listOrgs(client), listWorkspaces(client, source)])
      .then(([o, w]) => {
        if (!live) return;
        setOrgs(o);
        setWorkspaces(w);
        lastLists.set(accountId, w);
        setError(null);
      })
      .catch((e: unknown) => live && setError(e))
      .finally(after);
    return () => {
      live = false;
    };
  }, [client, source, after, accountId, tick]);

  /** The new organization and its name come from the shared dialog, which the node approved. */
  async function created({ orgId, name: title, selfName }: { orgId: string; name: string; selfName: string }) {
    setShowCreate(false);
    setCreateError(null);
    setCreating({ name: title, step: "org" });
    try {
      const made = await createWorkspaceInNewOrg(client, source, title, orgId, () => passkey(), () =>
        setCreating({ name: title, step: "install" }),
      );
      // Best effort: a member without a name still works.
      await setOrgName(client, orgId, accountId, selfName).catch(() => undefined);
      setCreating({ name: title, step: "open" });
      onOpen({ ...made, name: title });
    } catch (e) {
      setCreateError(describeError(e));
      record({ kind: "error", name: "createWorkspace", ok: false, ...devError(e) });
      setTick((t) => t + 1);
    } finally {
      setCreating(null);
      after();
    }
  }

  // The extension's "Delete" opens this page on `#/w/<appId>/delete`: the dialog, once the list is in.
  useEffect(() => {
    if (!deleteAppId || !workspaces || asked.current === deleteAppId) return;
    asked.current = deleteAppId;
    const w = workspaces.find((x) => x.appId === deleteAppId);
    if (!w) {
      setMissing(true);
      return;
    }
    setDeleteError(null);
    setDeleting({ appId: w.appId, name: w.name, org: w.org, busy: false });
  }, [deleteAppId, workspaces]);

  function closeDelete() {
    setDeleting(null);
    onDeleteClosed?.();
  }

  async function remove() {
    if (!deleting) return;
    const { appId, name } = deleting;
    const plan = deletion.plan;
    if (!plan || plan.how === "elsewhere") return;
    setDeleting({ ...deleting, busy: true });
    setDeleteError(null);
    try {
      if (plan.how === "org") {
        // The node's consent page deletes the organization, and the workspace with it; the page
        // unloads, and the app finishes on return (`finishWorkspaceDeletion`).
        await deleteWorkspaceOrg(client, { appId, name }, plan, deleteConsentOptions(name, plan.orgName));
        return;
      }
      await deleteWorkspace(client, appId);
      void forgetWorkspaceRecordings(appId);
      closeDelete();
      setTick((t) => t + 1);
    } catch (e) {
      if (!(e instanceof ConsentNotStarted)) setDeleteError(describeError(e));
      setDeleting((d) => (d ? { ...d, busy: false } : d));
    } finally {
      after();
    }
  }

  function join() {
    const url = inviteUrl(link);
    if (!url) {
      setLinkError("That doesn't look like an invite link. It starts with https:// and has invite= in it.");
      return;
    }
    // The page the link opens keeps the invite and asks to join.
    window.location.assign(url.href);
  }

  const orgName = (id: string | null) => orgs?.find((o) => o.orgId === id)?.name ?? (id ? shortId(id) : "");

  return (
    <div className="picker">
      {!createOnly && (
        <header className="page-head">
          <div>
            <h1>Your workspaces</h1>
            <p className="dim">A workspace keeps your team&apos;s meetings and action items. Only its members can read them.</p>
          </div>
        </header>
      )}

      {!createOnly && missing && (
        <div className="card" role="status" data-testid="delete-missing">
          <p className="empty">That workspace isn&apos;t in your list. It may have been deleted already.</p>
        </div>
      )}
      {!createOnly && workspaces === null && !error && <p className="empty">Loading workspaces…</p>}
      {!createOnly && error !== null && <LoadError stale={workspaces !== null} error={error} onRetry={() => setTick((t) => t + 1)} />}
      {!createOnly && workspaces && workspaces.length > 0 && (
        <ul className="ws-grid">
          {workspaces.map((w) => (
            <WorkspaceCard
              key={w.appId}
              workspace={w}
              orgName={orgName(w.org)}
              role={w.owner === accountId ? "owner" : (orgs?.find((o) => o.orgId === w.org)?.role ?? "member")}
              canDelete={canDeleteWorkspace(w, accountId, orgs?.find((o) => o.orgId === w.org)?.role)}
              onOpen={() => onOpen({ appId: w.appId, org: w.org, name: w.name })}
              onDelete={() => {
                setDeleteError(null);
                setDeleting({ appId: w.appId, name: w.name, org: w.org, busy: false });
              }}
            />
          ))}
        </ul>
      )}

      <h2 className="section-title">{!createOnly && (workspaces?.length || error !== null) ? "Or get another one" : "Get started"}</h2>
      <div className={createOnly ? "start-layout solo" : "start-layout"}>
      <div className="start-grid">
        <section className="start-card">
          <span className="start-icon">
            <Icon name="plus" size={20} />
          </span>
          <h3 className="start-title">Start a new workspace</h3>
          <p className="dim">For you and your team. You&apos;re the owner, and you invite people when you&apos;re ready.</p>
          <button
            type="button"
            className="btn primary"
            onClick={() => setShowCreate(true)}
            disabled={creating !== null}
            data-testid="start-workspace"
          >
            Start a workspace
          </button>
        </section>

        <section className="start-card">
          <span className="start-icon">
            <Icon name="link" size={20} />
          </span>
          <h3 className="start-title">Join your team</h3>
          <p className="dim">Got an invite link from a teammate? Paste it here, or just open it.</p>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              join();
            }}
          >
            <input
              aria-label="invite link"
              placeholder="https://…?invite=…"
              value={link}
              onChange={(e) => {
                setLink(e.target.value);
                setLinkError(null);
              }}
            />
            <button type="submit" className="btn" disabled={!link.trim() || creating !== null}>
              Join
            </button>
          </form>
          {linkError && <p className="err small">{linkError}</p>}
        </section>
      </div>
      {!createOnly && (
        <PickerShowcase />
      )}
      </div>

      <ErrorToast title="The workspace wasn't created" message={createError} onDismiss={() => setCreateError(null)} />

      <DeleteWorkspaceDialog
        name={deleting?.name ?? ""}
        open={deleting !== null}
        busy={deleting?.busy ?? false}
        error={deleteError ?? deletion.error}
        plan={deleting ? deletion.plan : null}
        homeUrl={deletion.homeUrl}
        onCancel={closeDelete}
        onConfirm={() => void remove()}
      />
      <CreateWorkspaceDialog
        client={client}
        passkey={passkey()}
        release={releasePending ? null : (reviewRelease(release) ?? { package: APP_PACKAGE })}
        defaultSelfName={lastUsedName()}
        open={showCreate}
        onClose={() => setShowCreate(false)}
        onCreated={created}
        labels={CREATE_LABELS}
      />
      <CreatingWorkspace creating={creating} />
    </div>
  );
}
