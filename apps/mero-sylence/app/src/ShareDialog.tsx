import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { publicLinkKey } from "@calimero-network/mero-js";
import type { ShareLinkStatus, ShareView } from "./generated/client";
import { displayName } from "./lib/people";
import {
  DEFAULT_INCLUDE,
  excerptText,
  MAX_LINES,
  noteShare,
  previewExcerpt,
  SHARE_COOLDOWN_MS,
  SHARE_LIFETIMES,
  shareRefusal,
  isOutdatedWorkspace,
  SHARES_PER_HOUR,
  sharesThisHour,
  shareUrl,
  type ShareInclude,
  type SourceLine,
  WORKSPACE_UPDATING,
} from "./lib/share";
import {
  applyShareConsent,
  coreShareLinks,
  openConsentWindow,
  type ConsentPopup,
  type CoreShareLinks,
  type ShareConsentIntent,
} from "./lib/shareLinks";
import { formatWhen, toMillis } from "./lib/transcript";
import { useSpaceNames } from "./names";
import { BASE } from "./route";
import { useMaybeSignedIn } from "./sessionContext";
import { useApprovesOnPage } from "./useShareConsent";
import { ExcerptCard } from "./SharedExcerpt";
import type { MeroSylenceClient } from "./sylenceApi";
import { Icon } from "./ui";
import "./polish.css";
import "./share.css";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const TOGGLES: { key: keyof ShareInclude; label: string }[] = [
  { key: "names", label: "Speaker names" },
  { key: "timestamps", label: "Timestamps" },
];

type Busy = "share" | "on" | "off" | `stop:${string}` | null;

/**
 * "Share N lines": a preview of exactly what the page will show, what goes in
 * it and how long it lives, then a short link to copy. The lines are stored in
 * the workspace (`shareLines`) and read through the workspace's share link
 * by anyone with the address, until someone stops the share or it expires.
 * Below, the links already shared from this meeting, each with Stop sharing.
 *
 * With public sharing off, the workspace's owner turns it on here: a passkey
 * step, or, on a session opened on Sylence's own frontend (Cloud), an
 * approval on the node's consent page: in a small window while this dialog
 * waits with the node's code, or, with the pop-up blocked, by leaving and
 * coming back (`useShareConsentReturn`). Anyone else is told the owner has to.
 *
 * Esc, ✕, Close or a click outside close; focus stays inside and goes back
 * where it was.
 */
export function ShareDialog({
  open,
  meeting,
  lines,
  nameOf,
  youName,
  workspace,
  appId,
  me,
  isOwner,
  onClose,
  core: coreProp,
  origin = window.location.origin,
  base = BASE,
}: {
  open: boolean;
  meeting: { id: string; title: string; startedAt: string | number; platform: string; recorder: string };
  /** The selected lines. */
  lines: readonly SourceLine[];
  nameOf: (label: string) => string;
  /** How the recorder's own lines read when no name was given to them; empty: "Recorder". */
  youName: string;
  workspace: { act: <T>(fn: (c: MeroSylenceClient) => Promise<T>) => Promise<T>; client?: MeroSylenceClient | null };
  appId: string;
  me: string;
  isOwner: boolean;
  onClose: () => void;
  /** Core's public links; the signed-in session's by default. */
  core?: CoreShareLinks;
  origin?: string;
  base?: string;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const pressedOutside = useRef(false);
  const returnTo = useRef<HTMLElement | null>(null);
  const signedIn = useMaybeSignedIn();
  const core = useMemo(
    () => coreProp ?? (signedIn ? coreShareLinks(signedIn.client, signedIn.passkey, signedIn.after) : null),
    [coreProp, signedIn],
  );
  const { nameOf: spaceName } = useSpaceNames();
  const [include, setInclude] = useState<ShareInclude>(DEFAULT_INCLUDE);
  const [days, setDays] = useState<number>(SHARE_LIFETIMES[0].days);
  const [status, setStatus] = useState<ShareLinkStatus | null>(null);
  const [shares, setShares] = useState<ShareView[] | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const onPage = useApprovesOnPage();
  /** Sent to the node's consent page: this page is unloading. */
  const [leaving, setLeaving] = useState(false);
  /** Waiting for the approval window: the node's code, once it answers. */
  const [approving, setApproving] = useState<{ code: string | null } | null>(null);
  const approval = useRef<{ win: Window; url: string | null; stop: AbortController } | null>(null);
  const [cooling, setCooling] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const linkInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (typeof el.showModal === "function") el.showModal();
      else el.setAttribute("open", "");
      el.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    } else if (!open && el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
      returnTo.current?.focus();
      returnTo.current = null;
    }
  }, [open]);

  // The page behind the dialog does not scroll while it is open.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = before;
    };
  }, [open]);

  const read = useCallback(
    <T,>(fn: (c: MeroSylenceClient) => Promise<T>) => (workspace.client ? fn(workspace.client) : workspace.act(fn)),
    [workspace],
  );
  const reload = useCallback(async () => {
    const [s, list] = await Promise.all([read((c) => c.shareLinkStatus()), read((c) => c.listShares({ meetingId: meeting.id }))]);
    setStatus(s);
    setShares(list);
  }, [read, meeting.id]);

  // A fresh dialog starts from the defaults and reads where sharing stands.
  useEffect(() => {
    if (!open) return;
    setInclude(DEFAULT_INCLUDE);
    setDays(SHARE_LIFETIMES[0].days);
    setMade(null);
    setLeaving(false);
    setApproving(null);
    setCopied(null);
    setError(null);
    setStatus(null);
    setShares(null);
    reload().catch((e: unknown) => {
      setOutdated(isOutdatedWorkspace(e));
      setError(shareRefusal(e));
    });
  }, [open, reload]);

  // Closing the dialog stops waiting for the approval window (and closes it).
  useEffect(() => {
    if (!open) return;
    return () => approval.current?.stop.abort();
  }, [open]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 1_600);
    return () => clearTimeout(t);
  }, [copied]);

  useEffect(() => {
    if (!made) return;
    linkInput.current?.focus();
    linkInput.current?.select();
  }, [made]);

  const run = async (what: Exclude<Busy, null>, fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setOutdated(isOutdatedWorkspace(e));
      setError(shareRefusal(e));
    } finally {
      setBusy(null);
    }
  };

  const tooMany = lines.length > MAX_LINES;
  const { title, startedAt, platform } = meeting;
  const excerpt = useMemo(
    () => (lines.length ? previewExcerpt({ meeting: { title, startedAt, platform }, lines, nameOf, include }) : null),
    [title, startedAt, platform, lines, nameOf, include],
  );

  const share = () =>
    run("share", async () => {
      if (!status?.token) return;
      if (sharesThisHour() >= SHARES_PER_HOUR) {
        setError(`You have shared ${SHARES_PER_HOUR} times this hour. Try again later.`);
        return;
      }
      const shareId = await workspace.act((c) =>
        c.shareLines({
          meetingId: meeting.id,
          seqs: lines.map((l) => l.seq),
          includeNames: include.names,
          includeTimes: include.timestamps,
          youName,
          sharedBy: spaceName(me) ?? "",
          expiresInDays: days,
        }),
      );
      noteShare();
      setMade(shareUrl({ app: appId, token: status.token, shareId }, origin, base));
      // A short rest between shares, so a double click or a held key makes one.
      setCooling(true);
      setTimeout(() => setCooling(false), SHARE_COOLDOWN_MS);
      await reload().catch(() => undefined);
    });

  /**
   * Runs `fn` with this dialog out of the top layer: a modal dialog covers
   * everything else, and the node's handoff (its code, then Continue) has to
   * show above it. Modal again afterwards, if still open.
   */
  const besideHandoff = async <T,>(fn: () => Promise<T>): Promise<T> => {
    const el = ref.current;
    let modal = false;
    try {
      modal = !!el?.open && typeof el.show === "function" && el.matches(":modal");
    } catch {
      /* no :modal (an older engine): leave it as it is */
    }
    if (modal) {
      el!.close();
      el!.show();
    }
    try {
      return await fn();
    } finally {
      if (modal && el!.open) {
        el!.close();
        el!.showModal();
      }
    }
  };

  /**
   * The node's approval window, opened by this click before any await (the
   * browser blocks a pop-up opened later). None when approvals happen here
   * with a passkey, or when the pop-up was blocked: the consent page then
   * opens in this tab.
   */
  const approvalWindow = (): ConsentPopup | undefined => {
    if (!onPage || !core) return undefined;
    const win = openConsentWindow();
    if (!win) return undefined;
    const stop = new AbortController();
    approval.current = { win, url: null, stop };
    setApproving({ code: null });
    return {
      win,
      signal: stop.signal,
      onStarted: (code, url) => {
        if (approval.current?.win === win) approval.current.url = url;
        setApproving({ code });
      },
    };
  };
  const approvalDone = (popup: ConsentPopup | undefined) => {
    if (!popup) return;
    if (!popup.win.closed) popup.win.close();
    if (approval.current?.win === popup.win) approval.current = null;
    setApproving(null);
  };
  const reopenApproval = () => {
    const a = approval.current;
    if (!a || a.win.closed) return;
    if (a.url) a.win.location.href = a.url;
    a.win.focus();
  };
  const cancelApproval = () => approval.current?.stop.abort();

  /** Applies the decision made in the approval window; says why when nothing changed. */
  const applyDecision = async (kind: ShareConsentIntent["kind"], decided: Parameters<typeof applyShareConsent>[1]) => {
    const r = await applyShareConsent(kind, decided, workspace.act);
    if (!r.done) setError(r.message);
    await reload();
  };

  const turnOn = () => {
    const popup = approvalWindow();
    return run("on", async () => {
      try {
        if (!core) throw new Error("Sign in again to turn on public sharing.");
        const link = popup ? await core.create(appId, popup) : await besideHandoff(() => core.create(appId));
        if (link === "stayed") return;
        // On the node's consent page now; the workspace records the link on return.
        if (link === "consent") return setLeaving(true);
        if ("decided" in link) return await applyDecision("createPublicLink", link.decided);
        try {
          await workspace.act((c) => c.setShareLink({ link: link.link, token: link.token, expiresAt: "0" }));
        } catch (e) {
          // Not recorded, not kept: take it back rather than leave one that answers nothing.
          await core.revoke(appId, link.link).catch(() => undefined);
          throw e;
        }
        await reload();
      } finally {
        approvalDone(popup);
      }
    });
  };

  const turnOff = () => {
    const popup = status?.token ? approvalWindow() : undefined;
    return run("off", async () => {
      try {
        if (core && status?.token && (popup || (await core.viaConsentPage()))) {
          // Revoked on the node's consent page (its own dialog says what stops): in the approval
          // window, applied here, or by leaving, and the workspace clears its link on return.
          const key = await publicLinkKey(status.token);
          const went = popup ? await core.revokeOnConsentPage(appId, key, popup) : await besideHandoff(() => core.revokeOnConsentPage(appId, key));
          if (went === "consent") setLeaving(true);
          else if (went !== "stayed") {
            setMade(null);
            await applyDecision("revokePublicLink", went.decided);
          }
          return;
        }
        if (!window.confirm("Turn off public sharing? Every shared excerpt in this workspace stops opening.")) return;
        const gone = await workspace.act((c) => c.clearShareLink());
        setMade(null);
        if (gone && core) await core.revoke(appId, gone).catch(() => undefined);
        await reload();
      } finally {
        approvalDone(popup);
      }
    });
  };

  const stop = (id: string) =>
    run(`stop:${id}`, async () => {
      await workspace.act((c) => c.stopSharing({ shareId: id }));
      if (made?.endsWith(`/${id}`)) setMade(null);
      await reload();
    });

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab") return;
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const copy = async (what: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(what);
    } catch {
      // No clipboard (an insecure origin, a refused permission): leave the link selected to copy by hand.
      if (what === "link") linkInput.current?.select();
    }
  };

  const n = lines.length;
  const enabled = status?.enabled === true && !!status.token;
  // A row's dates on one line: "4 Dec, 13:26 · until 11 Dec"; the full dates are its tooltip.
  const day = (v: string, time: boolean) => {
    const ms = toMillis(v);
    return ms ? new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", ...(time ? { hour: "2-digit", minute: "2-digit" } : {}) }).format(new Date(ms)) : "";
  };
  const who = (account: string) => (account === me ? "you" : displayName(account, null, spaceName(account)));
  const canStop = (s: ShareView) => s.createdBy === me || meeting.recorder === me || isOwner;
  const urlOf = (s: ShareView) => (status?.token ? shareUrl({ app: appId, token: status.token, shareId: s.id }, origin, base) : null);

  // Options and preview side by side, so the dialog fits without scrolling (one column on phones).
  const wide = enabled && !!excerpt && !made;
  const blocked = busy !== null || leaving;

  return (
    <dialog
      ref={ref}
      className={`dialog confirm-dialog share-dialog${wide ? " wide" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-title"
      aria-describedby="share-desc"
      data-testid="share-dialog"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => (pressedOutside.current = e.target === e.currentTarget)}
      onClick={(e) => {
        if (pressedOutside.current && e.target === e.currentTarget) onClose();
        pressedOutside.current = false;
      }}
    >
      {open && (
        <div className="dialog-body">
          <div className="confirm-head">
            <span className="share-icon" aria-hidden="true">
              <Icon name="link" size={18} />
            </span>
            <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
              <Icon name="x" />
            </button>
          </div>
          <h2 id="share-title">
            Share {n.toLocaleString()} {n === 1 ? "line" : "lines"}
          </h2>
          <p id="share-desc" className="share-lede">
            The selected lines are stored in this workspace and anyone with the link can read them, no account needed,
            until the share is stopped or expires. Call links, audio and the rest of the meeting are never included.
          </p>

          <div className="share-grid">
            <div className="share-side">
              {status === null && !error ? (
                <p className="share-status" role="status">
                  Checking whether this workspace shares…
                </p>
              ) : status && !enabled ? (
                <div className="share-off" data-testid="share-off">
                  <p className="share-off-title">Turn on public sharing first</p>
                  {isOwner ? (
                    <>
                      <p className="share-off-text">
                        A one-time step for this workspace that makes its public link. After that anyone in the workspace can
                        share lines, each share with its own address, and you can turn it off here at any time.{" "}
                        {onPage ? "You approve it on your Calimero node's page." : "You confirm it with your passkey."}
                      </p>
                      <button type="button" className="btn primary" onClick={() => void turnOn()} disabled={blocked} data-autofocus="">
                        <Icon name="key" size={14} />{" "}
                        {leaving
                          ? "Opening the approval page…"
                          : approving && busy === "on"
                            ? "Waiting for approval…"
                            : busy === "on"
                              ? "Turning on…"
                              : "Turn on public sharing"}
                      </button>
                    </>
                  ) : (
                    <p className="share-off-text">
                      Public sharing is off in this workspace. Its owner turns it on once, from this dialog; after that you can
                      share lines here.
                    </p>
                  )}
                </div>
              ) : null}

              {approving && (
                <div className="share-approving" role="status" data-testid="share-approving">
                  <p className="share-off-text">
                    Approve in the window that opened · code{" "}
                    <span className="share-approving-code" data-testid="consent-code">
                      {approving.code ?? "…"}
                    </span>
                  </p>
                  <div className="row">
                    <button type="button" className="btn small ghost" onClick={reopenApproval}>
                      Open again
                    </button>
                    <button type="button" className="btn small ghost" onClick={cancelApproval}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {enabled && !made && (
                <>
                  <fieldset className="share-include">
                    <legend>Include</legend>
                    {TOGGLES.map((t) => (
                      <label key={t.key} className="share-toggle">
                        <input
                          type="checkbox"
                          data-autofocus={t.key === "names" ? "" : undefined}
                          checked={include[t.key]}
                          onChange={(e) => setInclude((inc) => ({ ...inc, [t.key]: e.target.checked }))}
                        />
                        {t.label}
                      </label>
                    ))}
                  </fieldset>
                  <fieldset className="share-include" role="radiogroup">
                    <legend>Link works for</legend>
                    {SHARE_LIFETIMES.map((l) => (
                      <label key={l.days} className="share-toggle">
                        <input type="radio" name="share-days" checked={days === l.days} onChange={() => setDays(l.days)} />
                        {l.label}
                      </label>
                    ))}
                  </fieldset>
                </>
              )}

              {tooMany ? (
                <p className="share-status too-long" role="alert" data-testid="share-too-long">
                  A share holds at most {MAX_LINES} lines; {n.toLocaleString()} are selected. Select fewer lines.
                </p>
              ) : null}
              {outdated ? (
                <p className="share-status too-long" role="alert" data-testid="share-outdated">
                  {WORKSPACE_UPDATING}
                </p>
              ) : (
                error && (
                  <p className="share-status too-long" role="alert" data-testid="share-error">
                    {error}
                  </p>
                )
              )}

              {made && (
                <div className="share-link">
                  <input ref={linkInput} readOnly aria-label="Public link" value={made} onFocus={(e) => e.currentTarget.select()} data-testid="share-link" />
                  <button type="button" className="btn primary" onClick={() => void copy("link", made)}>
                    <Icon name={copied === "link" ? "check" : "copy"} size={14} /> {copied === "link" ? "Copied" : "Copy link"}
                  </button>
                </div>
              )}
              <p className="visually-hidden-text" role="status">
                {copied === "link" ? "Link copied" : copied === "text" ? "Text copied" : made ? "Link created" : ""}
              </p>

              {shares && shares.length > 0 && (
                <section className="share-list" aria-labelledby="share-list-title">
                  <h3 id="share-list-title">Shared from this meeting</h3>
                  <ul>
                    {shares.map((s) => {
                      const url = urlOf(s);
                      return (
                        <li key={s.id} className="share-row" data-testid="share-row">
                          <div className="share-row-text">
                            <span className="share-row-main">
                              {s.lines} {s.lines === 1 ? "line" : "lines"} · by {who(s.createdBy)}
                            </span>
                            <span className="share-row-meta" title={`${formatWhen(s.createdAt)} · ${s.expiresAt === "0" ? "until stopped" : `until ${formatWhen(s.expiresAt)}`}`}>
                              {day(s.createdAt, true)} · {s.expiresAt === "0" ? "until stopped" : `until ${day(s.expiresAt, false)}`}
                            </span>
                          </div>
                          {url && enabled && (
                            <button type="button" className="btn small ghost" onClick={() => void copy(s.id, url)} aria-label="Copy this link">
                              <Icon name={copied === s.id ? "check" : "copy"} size={14} />
                            </button>
                          )}
                          {canStop(s) && (
                            <button type="button" className="btn small ghost danger-text" onClick={() => void stop(s.id)} disabled={blocked} aria-label="Stop sharing">
                              {busy === `stop:${s.id}` ? "Stopping…" : "Stop"}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </div>
            {excerpt && !made && (
              <div className="share-preview" aria-label="Preview of the shared page" role="region" tabIndex={0}>
                <ExcerptCard excerpt={excerpt} headingLevel={2} />
              </div>
            )}
          </div>

          <div className="confirm-actions">
            {excerpt && !made && (
              <button type="button" className="btn ghost" onClick={() => void copy("text", excerptText(excerpt))}>
                <Icon name={copied === "text" ? "check" : "form"} size={14} /> {copied === "text" ? "Copied" : "Copy as text"}
              </button>
            )}
            {isOwner && enabled && (
              <button type="button" className="btn ghost danger-text" onClick={() => void turnOff()} disabled={blocked}>
                {leaving
                  ? "Opening the approval page…"
                  : approving && busy === "off"
                    ? "Waiting for approval…"
                    : busy === "off"
                      ? "Turning off…"
                      : "Turn off public sharing"}
              </button>
            )}
            <span className="spacer" />
            <button type="button" className="btn ghost" onClick={onClose}>
              {made ? "Done" : "Cancel"}
            </button>
            {enabled && !made && (
              <button
                type="button"
                className="btn primary"
                disabled={blocked || cooling || tooMany || !n}
                onClick={() => void share()}
              >
                <Icon name="link" size={14} /> {busy === "share" ? "Sharing…" : "Share"}
              </button>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
