import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { resolveName, type TeamNameLookup } from "../hooks/useMemberNames";
import { countRender } from "../utils/renderCount";
import { useShallow } from "zustand/react/shallow";
import { useCanvasStore, type Background } from "../store/canvasStore";
import { fileToDataUrl } from "../utils/export";
import SnapshotShare from "./SnapshotShare";
import ShownInDocuments from "./ShownInDocuments";
import type { Embed } from "../generated/client";
import { getImageDimensions } from "../utils/image";
import { getKeepOriginal, setKeepOriginal } from "../utils/boardImage";
import { useOptionalShell } from "./shell/shellContext";
import { initialsOf } from "../utils/artwork";
import styles from "./Toolbar.module.css";
import type { Member, CursorState } from "../types";
import { validateSnapshot, type ProjectSnapshot } from "../utils/projectFile";
import { useToast } from "../contexts/ToastContext";
import { redoOnBoard, undoOnBoard } from "../api/history";
import { createMutationReporter } from "../utils/mutationErrors";
import ConfirmDialog from "./ConfirmDialog";
import { STARTERS, type StarterId } from "../starter/starters";

/* ── SVG tool icons ────────────────────────────────────────────── */
const IconCursor = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
    <path d="M3.5 1.5v11l2.8-2.8 2 4 1.6-.8-2-4H11z"/>
  </svg>
);
const IconHand = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 7V3.5a1 1 0 0 1 2 0V7m0 0V3a1 1 0 0 1 2 0v4m0 0V4.5a1 1 0 0 1 2 0V9c0 2.5-1.5 5-4 5s-4-2-4-4V6a1 1 0 0 1 2 0v1"/>
  </svg>
);
const IconRect = () => (
  <svg viewBox="0 0 16 16" width="14" height="14">
    <rect x="2" y="3" width="12" height="10" rx="1" fill="none" stroke="currentColor" strokeWidth="1.5"/>
  </svg>
);
const IconCircle = () => (
  <svg viewBox="0 0 16 16" width="14" height="14">
    <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5"/>
  </svg>
);
const IconLine = () => (
  <svg viewBox="0 0 16 16" width="14" height="14">
    <line x1="3" y1="13" x2="13" y2="3" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
  </svg>
);
const IconArrow = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="3" y1="13" x2="12" y2="4"/>
    <polyline points="7,4 12,4 12,9"/>
  </svg>
);
const IconPen = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M11.5 2L14 4.5 5.5 13H3v-2.5z"/>
    <line x1="9.5" y1="4" x2="12" y2="6.5"/>
  </svg>
);
const IconText = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor">
    <path d="M3 3h10v2.5H9.5V13h-3V5.5H3z"/>
  </svg>
);
const IconImage = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
    <rect x="1.5" y="3" width="13" height="10" rx="1"/>
    <circle cx="5.5" cy="6.5" r="1.2" fill="currentColor" stroke="none"/>
    <polyline points="1.5,11 5,7.5 7.5,10 10.5,7 14.5,11"/>
  </svg>
);
const IconComment = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 2.5h12v8H9.5L7 13V10.5H2z"/>
  </svg>
);
const IconRounded = () => (
  <svg viewBox="0 0 16 16" width="14" height="14">
    <rect x="2" y="3" width="12" height="10" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.5"/>
  </svg>
);
const IconTriangle = () => (
  <svg viewBox="0 0 16 16" width="14" height="14">
    <path d="M8 2.5 14 13H2z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/>
  </svg>
);
const IconDiamond = () => (
  <svg viewBox="0 0 16 16" width="14" height="14">
    <path d="M8 1.8 14.2 8 8 14.2 1.8 8z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"/>
  </svg>
);
const IconStar = () => (
  <svg viewBox="0 0 16 16" width="14" height="14">
    <path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/>
  </svg>
);
const IconCloud = () => (
  <svg viewBox="0 0 16 16" width="14" height="14">
    <path d="M4.5 12.5a3 3 0 0 1-.4-6 3.8 3.8 0 0 1 7.3-1 2.9 2.9 0 0 1 .6 5.7 2.4 2.4 0 0 1-2.2 1.3z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/>
  </svg>
);
const IconSticky = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
    <path d="M2.5 2.5h11v7l-4 4h-7z"/>
    <path d="M13.5 9.5h-4v4"/>
  </svg>
);
const IconSliders = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6"/>
    <circle cx="10" cy="4.5" r="1.5"/>
    <circle cx="6" cy="11.5" r="1.5"/>
  </svg>
);
const IconChevron = () => (
  <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 6l4 4 4-4"/>
  </svg>
);
const IconMembers = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="6" cy="5" r="2.5"/>
    <path d="M1 13c0-2.5 2-4 5-4s5 1.5 5 4"/>
    <circle cx="12" cy="5" r="1.8"/>
    <path d="M12 9.5c1.5.3 2.5 1.5 2.5 3.5"/>
  </svg>
);

/**
 * Tools, in the groups the bar shows them in. The letters are live shortcuts
 * (see TOOL_KEYS in FabricCanvas) — keep the two in step.
 */
const TOOL_GROUPS = [
  [
    { id: "select"   as const, title: "Select (V)", Icon: IconCursor },
    { id: "hand"     as const, title: "Hand / Pan (H)", Icon: IconHand },
  ],
  [
    { id: "rect"     as const, title: "Rectangle (R)", Icon: IconRect },
    { id: "rounded"  as const, title: "Rounded rectangle (U)", Icon: IconRounded },
    { id: "circle"   as const, title: "Circle (O)", Icon: IconCircle },
    { id: "triangle" as const, title: "Triangle (G)", Icon: IconTriangle },
    { id: "diamond"  as const, title: "Diamond (D)", Icon: IconDiamond },
    { id: "star"     as const, title: "Star (X)", Icon: IconStar },
    { id: "cloud"    as const, title: "Cloud (C)", Icon: IconCloud },
  ],
  [
    { id: "line"     as const, title: "Line (L)", Icon: IconLine },
    { id: "arrow"    as const, title: "Arrow (A)", Icon: IconArrow },
    { id: "path"     as const, title: "Pen (P)", Icon: IconPen },
  ],
  [
    { id: "text"     as const, title: "Text (T)", Icon: IconText },
    { id: "sticky"   as const, title: "Sticky note (S)", Icon: IconSticky },
  ],
];

const BG_OPTIONS: { value: Background; label: string; testId: string }[] = [
  { value: "#ffffff", label: "White", testId: "bg-w" },
  { value: "#808080", label: "Gray",  testId: "bg-g" },
  { value: "#111111", label: "Black", testId: "bg-b" },
];

const CURSOR_COLORS = [
  "#e74c3c", "#2ecc71", "#3498db", "#9b59b6",
  "#f39c12", "#1abc9c", "#e67e22", "#e91e63",
];
function colorForIdentity(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return CURSOR_COLORS[Math.abs(h) % CURSOR_COLORS.length];
}
interface Props {
  contextId: string;
  onExportPng: () => void;
  onExportSvg: () => void;
  /** The board as PNG bytes, for a shared snapshot; editors only. */
  renderSnapshot?: () => Uint8Array;
  /** The documents that show this board. */
  embeds?: Embed[];
  onStopEmbed?: (id: string) => Promise<void>;
  onPreview: () => void;
  /** Starts presentation mode over the board's screens. */
  onPresent?: () => void;
  addingComment?: boolean;
  onToggleComment?: () => void;
  onImageUpload: (file: File, dataUrl: string, width: number, height: number) => void;
  members?: CursorState[];
  /** Board roster, for resolving identities to usernames (item 8). */
  memberList?: Member[];
  /** Team-wide names, for members with no board username. */
  teamName?: TeamNameLookup;
  onSaveProject?: () => void;
  onImportProject?: (snapshot: ProjectSnapshot) => void | Promise<void>;
  /** Loads one of the bundled starter projects into this board and persists it. */
  onOpenStarter?: (id: StarterId) => void | Promise<void>;
  /** Drives the confirm step: replacing a board that already has work needs one. */
  boardHasContent?: boolean;
  /** Viewer (no editor/admin role): hide creation tools + commenting. */
  readOnly?: boolean;
  /** Project import replaces the whole board (admin-gated clear + add), so it
   *  is offered only to the board admin/owner. */
  canImport?: boolean;
}

export default function Toolbar({
  contextId,
  onExportPng, onExportSvg, renderSnapshot, embeds, onStopEmbed,
  onPreview,
  onPresent,
  onImageUpload,
  addingComment = false,
  onToggleComment,
  members = [],
  memberList = [],
  teamName,
  onSaveProject,
  onImportProject,
  readOnly = false,
  canImport = false,
  onOpenStarter,
  boardHasContent = false,
}: Props) {
  countRender("Toolbar");
  // Selector: the toolbar shows a tool, a background and whether there is
  // anything to undo or redo, and has no reason to re-render when an element
  // moves or the selection changes. Booleans, not the stacks: every local edit
  // replaces the undo stack.
  const { activeTool, setTool, background, setBackground, canUndo, canRedo } = useCanvasStore(
    useShallow((s) => ({
      activeTool: s.activeTool,
      setTool: s.setTool,
      background: s.background,
      setBackground: s.setBackground,
      canUndo: s.undoStack.length > 0,
      canRedo: s.redoStack.length > 0,
    })),
  );
  // Loading the starter clears the board, so an occupied board asks once. Kept as
  // in-menu state rather than window.confirm: a native dialog cannot be driven in
  // the Tauri webview e2e project.
  const [starterArmed, setStarterArmed] = useState<StarterId | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importFileInputRef = useRef<HTMLInputElement>(null);
  const optionsRef = useRef<HTMLDivElement>(null);
  const [membersOpen, setMembersOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [keepOriginal, setKeepOriginalState] = useState(getKeepOriginal);
  const [pendingImport, setPendingImport] = useState<{ name: string; snapshot: ProjectSnapshot } | null>(null);
  const { showToast } = useToast();
  const reportFailure = createMutationReporter((m) => showToast(m, "error"));
  // The shell's top bar holds who is here and Present, beside Invite. Outside
  // the shell (a unit test) they stay in this bar.
  const boardSlot = useOptionalShell()?.boardSlot ?? null;
  const membersRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!membersOpen) return;
    function onOutside(e: MouseEvent) {
      if (membersRef.current && !membersRef.current.contains(e.target as Node)) setMembersOpen(false);
    }
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [membersOpen]);

  // Close options on outside click
  useEffect(() => {
    function onOutside(e: MouseEvent) {
      if (optionsRef.current && !optionsRef.current.contains(e.target as Node)) {
        setOptionsOpen(false);
      }
    }
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    const dataUrl = await fileToDataUrl(file);
    const { width, height } = await getImageDimensions(dataUrl);
    onImageUpload(file, dataUrl, width, height);
  }

  async function handleImportFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Import replaces the whole board (admin-only clear + add); never run it for
    // a non-admin, even if this input is reached outside the gated button.
    if (!file || !onImportProject || !canImport) return;
    e.target.value = "";
    // Toasts, not the options menu: picking the file closed the menu, so an
    // error written there was never seen.
    const text = await file.text().catch(() => "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      showToast(`“${file.name}” is not a Hyperfeed Design project file`, "error");
      return;
    }
    if (!validateSnapshot(parsed)) {
      showToast(`“${file.name}” is from an unsupported version or is not a project file`, "error");
      return;
    }
    // Not window.confirm: the desktop webview answers it with `false` without
    // showing anything (see ConfirmDialog).
    setPendingImport({ name: file.name, snapshot: parsed });
  }

  // Who is on the board right now, and Present: the board's part of the top bar.
  const shown = members.slice(0, 3);
  const presence = (
    <>
      <div className={styles.membersWrap} ref={membersRef}>
        <button
          className={styles.membersBtn}
          onClick={() => setMembersOpen((v) => !v)}
          title="Online members"
          aria-label={members.length > 0 ? `${members.length} online` : "Online members"}
          aria-expanded={membersOpen}
          data-testid="online-members"
        >
          {shown.length === 0 ? (
            <IconMembers />
          ) : (
            <span className={styles.avatarStack}>
              {shown.map((m) => (
                <span
                  key={m.identity}
                  className={styles.avatar}
                  style={{ background: colorForIdentity(m.identity) }}
                  aria-hidden="true"
                >
                  {initialsOf(resolveName(memberList, m.account ?? m.identity, teamName))}
                </span>
              ))}
              {members.length > shown.length && (
                <span className={`${styles.avatar} ${styles.avatarMore}`} aria-hidden="true">+{members.length - shown.length}</span>
              )}
            </span>
          )}
        </button>
        {membersOpen && (
          <div className={styles.membersDropdown}>
            <p className={styles.membersTitle}>Online now</p>
            {members.length === 0 ? (
              <p className={styles.membersEmpty}>Only you</p>
            ) : (
              members.map((m) => (
                <div key={m.identity} className={styles.memberRow}>
                  <span
                    className={styles.memberDot}
                    style={{ background: colorForIdentity(m.identity) }}
                  />
                  <span className={styles.memberLabel}>{resolveName(memberList, m.account ?? m.identity, teamName)}</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
      {onPresent && (
        <button
          className={`${styles.previewBtn} ${styles.presentBtn}`}
          onClick={onPresent}
          title="Present the board's screens as a slideshow (Esc to exit)"
          data-testid="toolbar-present"
          aria-label="Present"
        >
          ▶<span className={styles.presentLabel}> Present</span>
        </button>
      )}
    </>
  );

  return (
    <div className={styles.bar}>
      <div className={styles.tools}>
        {TOOL_GROUPS.map((group, gi) => (
          <div key={gi} className={styles.toolGroup}>
            {group.map(({ id, title, Icon }) => {
              // Viewers keep navigation (select/hand) but lose every creation tool.
              const navOnly = id === "select" || id === "hand";
              return (
                <button
                  key={id}
                  className={`${styles.tool} ${activeTool === id ? styles.active : ""}`}
                  title={title}
                  aria-label={title}
                  aria-pressed={activeTool === id}
                  onClick={() => setTool(id)}
                  data-testid={`tool-${id}`}
                  disabled={readOnly && !navOnly}
                >
                  <Icon />
                </button>
              );
            })}
          </div>
        ))}
        <button
          className={`${styles.tool} ${activeTool === "image" ? styles.active : ""}`}
          title="Image (I)"
          data-testid="tool-image"
          onClick={() => { setTool("image"); fileInputRef.current?.click(); }}
          disabled={readOnly}
        >
          <IconImage />
        </button>
      </div>

      <div className={styles.divider} />

      {/* Options dropdown */}
      <div className={styles.optionsWrap} ref={optionsRef}>
        <button
          className={`${styles.exportBtn} ${optionsOpen ? styles.exportBtnActive : ""}`}
          onClick={() => setOptionsOpen((v) => !v)}
          data-testid="options-btn"
          title="Options"
        >
          <IconSliders />
          <span className={styles.optionsLabel}>Options</span>
          <IconChevron />
        </button>
        {optionsOpen && (
          <div className={styles.optionsDropdown} data-testid="options-dropdown">
            <p className={styles.optionsGroupLabel}>Background</p>
            <div className={styles.optionsBgRow}>
              {BG_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  className={`${styles.bgBtn} ${background === o.value ? styles.bgActive : ""}`}
                  style={{ background: o.value, boxShadow: o.value === "#ffffff" ? "inset 0 0 0 1px #ccc" : undefined }}
                  title={`Background: ${o.label}`}
                  data-testid={o.testId}
                  onClick={() => { setBackground(o.value); setOptionsOpen(false); }}
                />
              ))}
            </div>
            <div className={styles.optionsDivider} />
            <p className={styles.optionsGroupLabel}>Images</p>
            <button
              className={styles.optionsItem}
              role="menuitemcheckbox"
              aria-checked={keepOriginal}
              onClick={() => { setKeepOriginal(!keepOriginal); setKeepOriginalState(!keepOriginal); }}
              data-testid="keep-original-images"
            >
              Keep original quality
              <span className={styles.optionsHint}>{keepOriginal ? "On: uploads the file as picked" : "Off: shrunk before upload"}</span>
            </button>
            <div className={styles.optionsDivider} />
            <p className={styles.optionsGroupLabel}>Export</p>
            <button className={styles.optionsItem} onClick={() => { onExportPng(); setOptionsOpen(false); }} data-testid="export-png">Export PNG</button>
            <button className={styles.optionsItem} onClick={() => { onExportSvg(); setOptionsOpen(false); }} data-testid="export-svg">Export SVG</button>
            {!readOnly && renderSnapshot && (
              <>
                <div className={styles.optionsDivider} />
                <p className={styles.optionsGroupLabel}>Share snapshot</p>
                <div className={styles.optionsShare} data-testid="snapshot-share">
                  <SnapshotShare contextId={contextId} renderPng={renderSnapshot} />
                </div>
              </>
            )}
            {!readOnly && embeds && embeds.length > 0 && onStopEmbed && <ShownInDocuments embeds={embeds} onStop={onStopEmbed} />}
            {onSaveProject && (
              <>
                <div className={styles.optionsDivider} />
                <p className={styles.optionsGroupLabel}>File</p>
                <button className={styles.optionsItem} onClick={() => { onSaveProject(); setOptionsOpen(false); }} data-testid="save-project">Save (.mero-design)</button>
                {canImport && (
                  <button className={styles.optionsItem} onClick={() => { importFileInputRef.current?.click(); setOptionsOpen(false); }} data-testid="open-project">Open (.mero-design)</button>
                )}
                {canImport && onOpenStarter && (
                  <>
                    <p className={styles.optionsGroupLabel}>Starter projects</p>
                    {STARTERS.map((starter) => {
                      const armed = starterArmed === starter.id;
                      return (
                        <button
                          key={starter.id}
                          className={styles.optionsItem}
                          title={starter.hint}
                          data-testid={armed ? `${starter.testId}-confirm` : starter.testId}
                          onClick={() => {
                            if (boardHasContent && !armed) {
                              setStarterArmed(starter.id);
                              return;
                            }
                            setStarterArmed(null);
                            setOptionsOpen(false);
                            void onOpenStarter(starter.id);
                          }}
                        >
                          {armed ? `Replace board with “${starter.label}” — confirm` : starter.label}
                          <span className={styles.optionsHint}>{starter.hint}</span>
                        </button>
                      );
                    })}
                  </>
                )}
              </>
            )}
            <div className={styles.optionsDivider} />
            <p className={styles.optionsGroupLabel}>History</p>
            <button
              className={styles.optionsItem}
              onClick={() => { void undoOnBoard(contextId, reportFailure); setOptionsOpen(false); }}
              data-testid="undo-btn"
              disabled={readOnly || !canUndo}
            >Undo (Ctrl+Z)</button>
            <button
              className={styles.optionsItem}
              onClick={() => { void redoOnBoard(contextId, reportFailure); setOptionsOpen(false); }}
              data-testid="redo-btn"
              disabled={readOnly || !canRedo}
            >Redo (Ctrl+Y)</button>
          </div>
        )}
      </div>

      <div className={styles.spacer} />

      {readOnly && (
        <span
          data-testid="view-only-badge"
          title="You have view-only access to this board"
          style={{
            marginRight: 8, padding: "2px 8px", borderRadius: 4,
            fontSize: 12, fontWeight: 600, color: "#92400e",
            background: "#fef3c7", whiteSpace: "nowrap",
          }}
        >
          View only
        </span>
      )}
      {onToggleComment && !readOnly && (
        <button
          className={`${styles.iconBtn} ${addingComment ? styles.iconBtnActive : ""}`}
          onClick={onToggleComment}
          title="Add comment (click canvas to place)"
          style={{ marginRight: 4 }}
        >
          <IconComment />
        </button>
      )}
      <button className={`${styles.previewBtn} ${styles.hideNarrow}`} onClick={onPreview} title="Preview canvas (Esc to exit)">
        Preview
      </button>
      {boardSlot ? createPortal(presence, boardSlot) : presence}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.svg"
        style={{ display: "none" }}
        onChange={handleFileChange}
        data-testid="image-file-input"
      />
      {pendingImport && onImportProject && (
        <ConfirmDialog
          title="Open project?"
          message={`“${pendingImport.name}” will replace every element and comment on this board for everyone in it. This cannot be undone.`}
          confirmLabel="Replace board"
          destructive
          onCancel={() => setPendingImport(null)}
          onConfirm={() => {
            const { snapshot } = pendingImport;
            setPendingImport(null);
            void onImportProject(snapshot);
          }}
        />
      )}
      {canImport && (
        <input
          ref={importFileInputRef}
          type="file"
          accept=".merodesign,application/json"
          style={{ display: "none" }}
          onChange={handleImportFileChange}
          data-testid="import-file-input"
        />
      )}
    </div>
  );
}
