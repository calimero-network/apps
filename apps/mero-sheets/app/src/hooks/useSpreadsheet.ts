/**
 * useSpreadsheet — live data hook for the mero-sheets spreadsheet app.
 *
 * Reads and writes the open workbook (an app instance) through the typed
 * generated client (`api/spreadsheet/workbook`), and follows its events (`useAppEvents`) so everyone's
 * changes show live.
 *
 * Pattern:
 *  - useMemo creates the typed client once signed in with a workbook open.
 *  - refresh() fetches the whole workbook (get_all_cells) into a warm snapshot, then
 *    derives the active sheet's computed cells locally via the WASM recalc engine.
 *  - useAppEvents re-reads what each app event changed (this user's and everyone
 *    else's; see spreadsheet/events.ts), which reconciles the warm snapshot and
 *    retires confirmed overlay entries.
 *  - Cell writes (setCell/clearCell/setCellFormat/applyCellOps) paint optimistically
 *    through the pending overlay and rely on the subscription refresh to reconcile —
 *    they do NOT call refresh() directly. initProject/createSheet still call refresh()
 *    after the write (the caller opens the new sheet); renameSheet/deleteSheet rely on
 *    their events too, and refresh only while the stream is down.
 *  - The node stores cells by row and column id, and formulas with references by
 *    id (see logic/crates/recalc/src/layout.rs). This hook is the boundary: callers
 *    see positions and formulas as typed, and it places cells and converts
 *    formulas through the engine, which holds every sheet's layout.
 */
import type { EmbedOffer } from '@calimero-apps/connect';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { accessLost, useAppEvents } from './useAppEvents';
import { useMaybeSignedIn } from '../sessionContext';
import { read, u64, workbook } from '../api/spreadsheet/workbook';
import type {
  Sheet, FunctionDef, Member, Project, NamedRange, SheetLayout, ActivityEntry, Comment,
  NotedCell, NoteChange, Protection, SheetView, CellStyle, Rule, RuleInput, Chart, Attachment, Publication, EmbedLink,
} from '../api/spreadsheet/types';
import type { AxisOp as AxisOpWire, CellOp as CellOpWire } from '../api/spreadsheet/types';
import { chunkOps, MAX_OPS_PER_APPLY, type CellOp } from '../spreadsheet/ops';
import { alertsIn, isNoop, mentionsIn, mergePlans, planFor, type Alert, type Mention, type RefreshPlan } from '../spreadsheet/events';
import type { NoteOp, Span } from '../spreadsheet/notes';
import type { SyncInfo } from '../spreadsheet/sync';
import { newAxisId, positionOf, positionsBetween, type AxisEntry } from '../spreadsheet/axis';
import { applicable, invert, pushBounded, type CellState, type UndoEntry } from '../spreadsheet/undo';
import { rangeRef, type Rect } from '../spreadsheet/refs';
import {
  initEngine, engineReady, evaluate as engineEvaluate, functionCatalog,
  setStructure, visibleOrder, toStored, toDisplay,
} from '../engine/engine';
import {
  snapshotFromCells, retireOverlay, deriveSheetCells, diffComputed, cellKey,
  type GridCell, type Snapshot, type Overlay, type Placement,
} from '../engine/derive';

/** A cell as callers see it: placed at a position, formula in display form. */
export type Cell = GridCell;

/** Rows or columns. */
export type Axis = 'row' | 'col';

/** What a rule does, without where: `addRule` takes the range. */
export type RuleSpec = Pick<RuleInput, 'kind' | 'condition' | 'args' | 'style' | 'strict' | 'recipients'>;

/** A sheet's frozen panes and resized rows and columns, by position. */
export interface SheetViewAt {
  frozenRows: number;
  frozenCols: number;
  rowSizes: ReadonlyMap<number, number>;
  colSizes: ReadonlyMap<number, number>;
}

/** A cell op by id, raw value in stored form. */
type IdOp =
  | { kind: 'Set'; row_id: string; col_id: string; raw_value: string }
  | { kind: 'Format'; row_id: string; col_id: string; format: string }
  | { kind: 'Clear'; row_id: string; col_id: string };

/** How long events are gathered before one round of reads. */
const EVENT_COALESCE_MS = 60;

/** The largest file a cell takes (the contract's `MAX_ATTACHMENT_BYTES`). */
export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
/** The most one call body carries: an attachment is sent in parts this size. */
export const ATTACHMENT_PART_BYTES = 16 * 1024 * 1024;

/** The parts `file` is sent in (`attachmentPart`), in order. */
export function attachmentParts(file: Blob): Blob[] {
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('A file can be up to 50 MB.');
  if (file.size === 0) throw new Error('This file is empty.');
  const parts: Blob[] = [];
  for (let at = 0; at < file.size; at += ATTACHMENT_PART_BYTES) parts.push(file.slice(at, at + ATTACHMENT_PART_BYTES));
  return parts;
}

// Re-export domain types so components import from one place
export type { Sheet, FunctionDef, Member, Project, NamedRange, ActivityEntry, Comment, NotedCell, Protection, Rule, RuleInput, Chart, Attachment, Publication };

// ── Hook interfaces ──────────────────────────────────────────────────────────

export interface UseSpreadsheetArgs {
  /** The open workbook: an app instance id. */
  contextId: string | null;
  /** The sheet currently displayed — refresh() fetches only this sheet's cells. */
  activeSheetId: string | null;
}

export interface UseSpreadsheetReturn {
  sheets: Sheet[];
  cells: Cell[];
  functions: FunctionDef[];
  /**
   * Everyone who has named themselves in this spreadsheet. Keyed by the same id
   * a live cursor carries (see useSheetPresence), so it can be labelled.
   */
  members: Member[];
  /**
   * The project's own title, read from the contract. `init_project` has always
   * written it; until `get_project` existed nothing could read it back, which is
   * why the picker fell back to per-browser names nobody else could see.
   */
  project: Project | null;
  /**
   * The id this account is known by in the workbook, straight from the
   * contract (`whoami`): its account id.
   */
  selfId: string | null;
  /** True once `members` has been fetched at least once for this context. */
  membersLoaded: boolean;
  loading: boolean;
  /** True once the first refresh for the current context has completed. */
  loaded: boolean;
  /** True once `loaded` and the engine places cells: until then `refOf` guesses. */
  placed: boolean;
  /** True while ≥1 state-changing mutation is in flight (serialization queue non-empty). */
  mutating: boolean;
  error: Error | null;
  /** True when signed in with a workbook open, and the client is ready. */
  ready: boolean;
  // Project init (called once by the workspace creator after bootstrap)
  initProject: (name: string) => Promise<void>;
  /** Announce (or rename) this device under a chosen nickname. */
  joinAs: (nickname: string) => Promise<void>;
  // Sheet mutations
  /** Make a sheet; resolves to its id. */
  createSheet: (name: string) => Promise<string | null>;
  renameSheet: (sheetId: string, newName: string) => Promise<void>;
  deleteSheet: (sheetId: string) => Promise<void>;
  // Cell mutations
  setCell: (sheetId: string, row: number, col: number, rawValue: string) => Promise<void>;
  clearCell: (sheetId: string, row: number, col: number) => Promise<void>;
  setCellFormat: (sheetId: string, row: number, col: number, format: string) => Promise<void>;
  applyCellOps: (sheetId: string, ops: CellOp[]) => Promise<void>;
  /** Insert `count` rows or columns before position `at`: one write each. */
  insertAxis: (sheetId: string, axis: Axis, at: number, count: number) => Promise<void>;
  /** Delete the rows or columns at these positions. */
  deleteAxis: (sheetId: string, axis: Axis, positions: number[]) => Promise<void>;
  /** Named ranges, targets in display form (`[sheet-id]!A1:B4`). */
  namedRanges: NamedRange[];
  /** Live comments, oldest first. */
  comments: Comment[];
  addComment: (sheetId: string, row: number, col: number, text: string, parent?: string) => Promise<void>;
  editComment: (id: string, text: string) => Promise<void>;
  resolveComment: (id: string, resolved: boolean) => Promise<void>;
  deleteComment: (id: string) => Promise<void>;
  /** Comments by others that mention this user, newest last, until dismissed. */
  mentions: Mention[];
  dismissMention: (commentId: string) => void;
  /** Cells with a note, with the start of each. */
  notedCells: NotedCell[];
  /** A cell's note as formatted runs (empty when it has none). */
  loadNote: (sheetId: string, rowId: string, colId: string) => Promise<Span[]>;
  /** One note edit: text and formatting, as a delta. */
  editNote: (sheetId: string, rowId: string, colId: string, ops: NoteOp[]) => Promise<void>;
  /** This account's private sheets: listed to nobody else, and able to read the shared ones. */
  privateSheets: Sheet[];
  createPrivateSheet: (name: string) => Promise<string | null>;
  renamePrivateSheet: (sheetId: string, name: string) => Promise<void>;
  deletePrivateSheet: (sheetId: string) => Promise<void>;
  /** A sheet's cell styles by `"row-col"` position. */
  stylesOf: (sheetId: string) => ReadonlyMap<string, Readonly<Record<string, string>>>;
  /** Set one style field over a range (empty value clears it). */
  applyStyle: (sheetId: string, rect: Rect, field: string, value: string) => Promise<void>;
  /** Give each cell of a range the style of the cell in row `sourceRow(row)` (a sort). */
  moveStyles: (sheetId: string, rect: Rect, sourceRow: (row: number) => number) => Promise<void>;
  /** Clear every style field over a range. */
  clearStyles: (sheetId: string, rect: Rect) => Promise<void>;
  /** Conditional formats, colour scales and validations. */
  rules: Rule[];
  /** Add a rule over a range; the rest of `rule` is what it does. */
  addRule: (sheetId: string, rect: Rect, rule: RuleSpec) => Promise<void>;
  removeRule: (id: string) => Promise<void>;
  /** Ranges this workbook pushes to other workbooks. */
  publications: Publication[];
  /** Link a range to another workbook (its context id), shown there as a read-only sheet. */
  publishRange: (sheetId: string, rect: Rect, targetContext: string, name: string) => Promise<void>;
  /** Show a range in the document that asked for one. */
  publishEmbed: (sheetId: string, rect: Rect, offer: EmbedOffer, name: string) => Promise<void>;
  /** Copied links that show ranges in documents. */
  embedLinks: EmbedLink[];
  /** A link that shows a range in documents: its ticket, and the place it opens. */
  makeEmbedLink: (sheetId: string, rect: Rect, name: string) => Promise<{ item: string; ticket: string }>;
  revokeEmbedLink: (id: string) => Promise<void>;
  pushPublication: (id: string) => Promise<void>;
  unpublish: (id: string) => Promise<void>;
  /** Remove a linked sheet here (later pushes of it are ignored). */
  unlink: (sheetId: string) => Promise<void>;
  /** Always null on Calimero 1.0: one log orders every write, so there is no peer sync to report. */
  sync: SyncInfo | null;
  /** Whether the workbook's event stream is up. */
  connected: boolean;
  /** The node no longer lets this account reach the workbook: close it. */
  lost: boolean;
  /** Alerts that name this user, newest last, until dismissed. */
  alerts: Alert[];
  dismissAlert: (index: number) => void;
  /** Files attached to cells. */
  attachments: Attachment[];
  /** Upload a file as a blob of this workbook (app instance) and attach it to a cell. */
  attachFile: (sheetId: string, row: number, col: number, file: File) => Promise<void>;
  removeAttachment: (id: string) => Promise<void>;
  /** An attachment's bytes, from the workbook's blobs. */
  /** The bytes of attachment `id`. */
  fetchAttachment: (id: string) => Promise<ArrayBuffer>;
  /** Charts, shared. */
  charts: Chart[];
  addChart: (sheetId: string, rect: Rect, kind: 'bar' | 'line', title: string) => Promise<void>;
  removeChart: (id: string) => Promise<void>;
  /** A sheet's frozen panes and resized rows and columns, by position. */
  viewOf: (sheetId: string) => SheetViewAt;
  /** Resize these rows or columns (by position) to `size` pixels. */
  setAxisSize: (sheetId: string, axis: Axis, positions: number[], size: number) => Promise<void>;
  /** Freeze the first `rows` rows and `cols` columns (0 unfreezes). */
  setFrozen: (sheetId: string, rows: number, cols: number) => Promise<void>;
  /** Protected ranges, by corner ids. */
  protections: Protection[];
  /** Set a member's workbook role (owners only). */
  setRole: (memberId: string, role: string) => Promise<void>;
  /** Protect a range (`null` for the whole sheet); `editors` may still edit it. */
  protectRange: (sheetId: string, rect: Rect | null, description: string, editors: string[]) => Promise<void>;
  updateProtection: (id: string, description: string, editors: string[]) => Promise<void>;
  removeProtection: (id: string) => Promise<void>;
  /** Why the node last refused a write (a protected range, a role), until dismissed. */
  writeError: unknown;
  dismissWriteError: () => void;
  /** The activity log for the last `days` days, newest first. */
  loadActivity: (days: number) => Promise<ActivityEntry[]>;
  /** Where a cell id sits now (`null` when its row/column is gone). */
  refOf: (sheetId: string, rowId: string, colId: string) => { row: number; col: number } | null;
  /** The ids at a position (`null` past the sheet's edge). */
  idsOf: (sheetId: string, row: number, col: number) => { row_id: string; col_id: string } | null;
  /** A stored raw value as shown: formulas by position, not id. */
  displayRaw: (sheetId: string, raw: string) => string;
  /** Undo / redo this user's own edits (see spreadsheet/undo.ts). */
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  canUndo: boolean;
  canRedo: boolean;
  defineName: (name: string, sheetId: string, rect: Rect) => Promise<void>;
  deleteName: (name: string) => Promise<void>;
  // Export
  exportAll: () => Promise<Sheet[]>;
  /** One sheet's cells, placed and computed from the warm store — used by download. */
  getSheetCells: (sheetId: string) => Cell[];
  // Function search (local filter)
  searchFunctions: (prefix: string) => FunctionDef[];
  refresh: () => Promise<void>;
}

// ── Hook ────────────────────────────────────────────────────────────────────

export function useSpreadsheet({
  contextId,
  activeSheetId,
}: UseSpreadsheetArgs): UseSpreadsheetReturn {
  const signedIn = useMaybeSignedIn();
  const calimero = signedIn?.client ?? null;
  const after = signedIn?.after;
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [cells, setCells] = useState<Cell[]>([]);
  const [functions, setFunctions] = useState<FunctionDef[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [project, setProject] = useState<Project | null>(null);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // False until the first refresh for the current client resolves. Distinguishes
  // "not fetched yet" from "fetched and genuinely empty" — callers must not treat
  // an empty `sheets`/`cells` as authoritative until `loaded` is true.
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [pendingMutations, setPendingMutations] = useState(0);

  const snapshotRef = useRef<Snapshot>(new Map());
  const overlayRef = useRef<Overlay>(new Map());
  // The workbook structure, as the node stores it, mirrored into the engine.
  const layoutsRef = useRef<SheetLayout[]>([]);
  const namesRef = useRef<NamedRange[]>([]);
  const [names, setNames] = useState<NamedRange[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [notedCells, setNotedCells] = useState<NotedCell[]>([]);
  const [protections, setProtections] = useState<Protection[]>([]);
  const [sheetViews, setSheetViews] = useState<SheetView[]>([]);
  const [styles, setStyles] = useState<CellStyle[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [charts, setCharts] = useState<Chart[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [publications, setPublications] = useState<Publication[]>([]);
  const [embedLinks, setEmbedLinks] = useState<EmbedLink[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  // No peer-sync phases on 1.0: one log orders every write.
  const sync: SyncInfo | null = null;
  // Why the node last refused a write, until dismissed.
  const [writeError, setWriteError] = useState<unknown>(null);
  // Bumps whenever rows or columns move, for anything that maps ids to positions.
  const [layoutTick, setLayoutTick] = useState(0);
  const applyStructureTo = useCallback((layouts: SheetLayout[], named: NamedRange[]) => {
    layoutsRef.current = layouts;
    namesRef.current = named;
    setStructure(layouts, named);
    setNames(named);
    setLayoutTick((t) => t + 1);
  }, []);
  const [engineTick, setEngineTick] = useState(0); // bump to re-derive after init
  const [engineSettled, setEngineSettled] = useState(false);

  useEffect(() => {
    void initEngine()
      .then(() => setEngineTick((t) => t + 1))
      .finally(() => setEngineSettled(true));
  }, []);

  // Memoized typed client — null until signed in with a workbook open.
  // The workbook: its generated client (`MeroSheetsClient`) and the link relay.
  const links = useMemo(
    () => (calimero && contextId ? workbook(calimero, contextId, after) : null),
    [calimero, contextId, after],
  );
  const client = links?.sheets ?? null;

  // Serialize state-changing rpc.execute calls. The node commits each mutation
  // as a full-state snapshot, so two mutations issued concurrently (e.g. a
  // sheet rename racing the setCell of a paste) clobber each other — the last to commit wins and silently drops the
  // other's write. Chaining every mutation through one promise guarantees they
  // apply strictly one at a time. Reads (refresh) stay off the queue.
  const mutationQueue = useRef<Promise<unknown>>(Promise.resolve());
  // A write the node refuses because this account no longer reaches the
  // workbook (taken out of the app): the open event stream does not end on
  // its own then, it only stops delivering, so the refusal is what tells.
  const [writeLost, setWriteLost] = useState(false);
  useEffect(() => setWriteLost(false), [contextId]);
  const enqueue = useCallback(<T,>(op: () => Promise<T>): Promise<T> => {
    setPendingMutations((n) => n + 1);
    const next = mutationQueue.current.then(op, op);
    mutationQueue.current = next.then(
      () => undefined,
      () => undefined,
    );
    next.then(
      () => setPendingMutations((n) => n - 1),
      (err: unknown) => {
        setPendingMutations((n) => n - 1);
        if (accessLost(err)) setWriteLost(true);
      },
    );
    return next;
  }, []);

  // ── Refresh: fetch all sheets, their cells, and the roster ────────────────

  // The active sheet is read through a ref so `refresh`'s identity stays stable
  // across tab switches — switching sheets refetches only cells (the effect
  // below), never the sheet list / roster.
  const activeSheetIdRef = useRef(activeSheetId);
  activeSheetIdRef.current = activeSheetId;

  // The full sheet list read through a ref so the engine's `sheet_ids` matches the
  // node's exactly (the node builds sheet_ids from its whole sheet list, including
  // sheets with no cells yet). Missing an existing-but-empty sheet id would make
  // the client's engine return #REF! for cross-sheet refs the node computed fine.
  const sheetsRef = useRef(sheets);
  sheetsRef.current = sheets;
  // This node's private sheets: never synced, read and written on their own.
  const [privateSheets, setPrivateSheets] = useState<Sheet[]>([]);
  const privateIdsRef = useRef(new Set<string>());
  privateIdsRef.current = new Set(privateSheets.map((s) => s.id));

  // Derive the active sheet's cells from the warm store ⊕ overlay and paint them.
  // Before the engine is ready, fall back to the node computed values captured in
  // the snapshot (pre-WASM initial paint — no flash of raw formulas).
  const placement = (sheetId: string): Placement => ({
    order: visibleOrder(sheetId),
    toDisplay: (stored) => toDisplay(stored, sheetId),
  });

  // One sheet's cells, placed and computed. Before the engine is ready, the
  // node's computed values captured in the snapshot, at their implicit positions
  // (pre-WASM initial paint — no flash of raw formulas).
  const sheetCells = useCallback((sheetId: string): Cell[] => {
    if (!engineReady()) {
      return [...snapshotRef.current.values()]
        .filter((c) => c.sheet_id === sheetId && /^\d+$/.test(c.row_id) && /^\d+$/.test(c.col_id))
        .map((c) => ({ ...c, row: Number(c.row_id), col: Number(c.col_id) }));
    }
    const sheetIds = [...new Set([
      ...sheetsRef.current.map((s) => s.id),
      ...privateIdsRef.current,
      ...[...snapshotRef.current.values()].map((c) => c.sheet_id),
      ...[...overlayRef.current.values()].map((e) => e.sheet_id),
    ])];
    return deriveSheetCells(
      snapshotRef.current, overlayRef.current, sheetIds, sheetId, engineEvaluate, placement(sheetId),
    );
  }, []);

  // Derive the active sheet's cells from the warm store ⊕ overlay and paint them.
  const deriveAndSet = useCallback(() => {
    const active = activeSheetIdRef.current;
    if (!active) { setCells([]); return; }
    const derived = sheetCells(active);
    setCells(derived);
    // A private sheet has no node-computed values to agree with.
    if (import.meta.env.DEV && engineReady() && !privateIdsRef.current.has(active)) {
      const nodeActive = [...snapshotRef.current.values()].filter((c) => c.sheet_id === active);
      const bad = diffComputed(nodeActive, derived, visibleOrder(active));
      if (bad.length) console.error('[recalc] WASM/node computed-value disagreement at', bad, '— stale wasm artifact or engine-input mismatch');
    }
  }, [sheetCells]);

  // Apply local edits (by id, raw in stored form) to the overlay and repaint
  // immediately, before the node write.
  const applyOverlay = useCallback(
    (sheetId: string, edits: { row_id: string; col_id: string; raw_value?: string; format?: string; clear?: boolean }[]) => {
      for (const e of edits) {
        const key = cellKey(sheetId, e.row_id, e.col_id);
        const prev = overlayRef.current.get(key)
          ?? snapshotRef.current.get(key)
          ?? { raw_value: '', format: '' };
        overlayRef.current.set(key, {
          sheet_id: sheetId,
          row_id: e.row_id,
          col_id: e.col_id,
          raw_value: e.clear ? '' : e.raw_value ?? prev.raw_value,
          format: e.clear ? '' : e.format ?? prev.format,
        });
      }
      deriveAndSet();
    },
    [deriveAndSet],
  );

  /** The row and column id at a position, or null past the sheet's edge. */
  const idsAt = (sheetId: string, row: number, col: number) => {
    const order = visibleOrder(sheetId);
    const row_id = order.rows[row];
    const col_id = order.cols[col];
    return row_id !== undefined && col_id !== undefined ? { row_id, col_id } : null;
  };

  const refresh = useCallback(async () => {
    if (!client || !links) return;
    setLoading(true);
    setError(null);
    try {
      const [
        fetchedSheets, allCells,
        fetchedMembers, fetchedProject, me, layouts, named, fetchedComments, noted, prots,
        mine, privateCells, views, fetchedStyles, fetchedRules, fetchedCharts, files, pubs, copied,
      ] = await Promise.all([
        read<Sheet[]>(client.listSheets()),
        read<Cell[]>(client.getAllCells()),
        read<Member[]>(client.getMembers()),
        read<Project>(client.getProject()),
        read<string>(client.whoami()),
        read<SheetLayout[]>(client.getLayouts()),
        read<NamedRange[]>(client.getNamedRanges()),
        read<Comment[]>(client.getComments()),
        read<NotedCell[]>(client.getNotedCells()),
        read<Protection[]>(client.getProtections()),
        read<Sheet[]>(client.getPrivateSheets()),
        read<Cell[]>(client.getPrivateCells()),
        read<SheetView[]>(client.getSheetViews()),
        read<CellStyle[]>(client.getStyles()),
        read<Rule[]>(client.getRules()),
        read<Chart[]>(client.getCharts()),
        read<Attachment[]>(client.getAttachments()),
        links.getPublications(),
        read<EmbedLink[] | null>(client.getEmbedLinks()),
      ]);
      setPublications(pubs);
      setEmbedLinks(copied ?? []);
      setCharts(fetchedCharts);
      setAttachments(files);
      setSheetViews(views);
      setStyles(fetchedStyles);
      setRules(fetchedRules);
      setPrivateSheets(mine);
      privateIdsRef.current = new Set(mine.map((x) => x.id));
      applyStructureTo(layouts, named);
      setProtections(prots);
      setComments(fetchedComments);
      setNotedCells(noted);
      snapshotRef.current = snapshotFromCells([...allCells, ...privateCells]);
      overlayRef.current = retireOverlay(overlayRef.current, snapshotRef.current);
      setSheets(fetchedSheets.sort((a, b) => a.position - b.position));
      setMembers(fetchedMembers);
      setProject(fetchedProject);
      setSelfId(me);
      deriveAndSet();
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setLoading(false);
      setLoaded(true);
      setMembersLoaded(true);
    }
  }, [client, deriveAndSet, applyStructureTo, links]);

  // Reset the loaded flag whenever the client changes (new context) so callers
  // wait for that context's first fetch before acting on empty state.
  useEffect(() => {
    setLoaded(false);
    // The roster and the identity belong to the PREVIOUS context. Leaving them
    // in place would show the last spreadsheet's collaborators next to this
    // one's cursors for as long as the first fetch takes, and — worse — mark the
    // wrong row as "you".
    setMembersLoaded(false);
    setMembers([]);
    setProject(null);
    setSelfId(null);
  }, [client]);

  // Full reload when the context (client) changes.
  useEffect(() => { void refresh(); }, [refresh]);

  // Tab switch / engine init: re-derive the active sheet from the warm store.
  // No node round-trip — all sheets' inputs are already in snapshotRef.
  useEffect(() => {
    deriveAndSet();
  }, [activeSheetId, engineTick, deriveAndSet]);

  // The function help comes from the engine, so it lists exactly what evaluates.
  useEffect(() => {
    if (engineReady()) setFunctions(functionCatalog());
  }, [engineTick]);

  // Re-read only what an event changed (see spreadsheet/events.ts): a cell
  // write re-reads that sheet, a rename the sheet list, a new member the
  // roster. The active sheet is re-read alongside, so its node-computed values
  // (the pre-engine paint, and the dev agreement check) stay current when a
  // sheet it references changes.
  const applyPlan = useCallback(async (plan: Extract<RefreshPlan, { full: false }>) => {
    if (!client || !links) return;
    const sheetIds = new Set(plan.sheets);
    const active = activeSheetIdRef.current;
    // A private sheet is not on the node's shared list: re-reading it there
    // would find it empty and wipe it.
    if (sheetIds.size > 0 && active && !privateIdsRef.current.has(active)) sheetIds.add(active);
    const ids = [...sheetIds];
    const [bySheet, fetchedSheets, fetchedMembers, layouts, named, fetchedComments, noted, prots, views, fetchedStyles, fetchedRules, fetchedCharts, files, pubs, copied] = await Promise.all([
      Promise.all(ids.map((id) => read<Cell[]>(client.getCells({ sheetId: id })))),
      plan.sheetList ? read<Sheet[]>(client.listSheets()) : null,
      plan.members ? read<Member[]>(client.getMembers()) : null,
      plan.layouts ? read<SheetLayout[]>(client.getLayouts()) : null,
      plan.names ? read<NamedRange[]>(client.getNamedRanges()) : null,
      plan.comments ? read<Comment[]>(client.getComments()) : null,
      plan.notes ? read<NotedCell[]>(client.getNotedCells()) : null,
      plan.protections ? read<Protection[]>(client.getProtections()) : null,
      plan.views ? read<SheetView[]>(client.getSheetViews()) : null,
      plan.styles ? read<CellStyle[]>(client.getStyles()) : null,
      plan.rules ? read<Rule[]>(client.getRules()) : null,
      plan.charts ? read<Chart[]>(client.getCharts()) : null,
      plan.attachments ? read<Attachment[]>(client.getAttachments()) : null,
      plan.publications ? links.getPublications() : null,
      plan.publications ? read<EmbedLink[] | null>(client.getEmbedLinks()) : null,
    ]);
    if (pubs) setPublications(pubs);
    if (copied) setEmbedLinks(copied);
    if (files) setAttachments(files);
    if (fetchedCharts) setCharts(fetchedCharts);
    if (fetchedStyles) setStyles(fetchedStyles);
    if (fetchedRules) setRules(fetchedRules);
    if (views) setSheetViews(views);
    if (prots) setProtections(prots);
    if (fetchedComments) setComments(fetchedComments);
    if (noted) setNotedCells(noted);
    if (layouts || named) applyStructureTo(layouts ?? layoutsRef.current, named ?? namesRef.current);
    if (ids.length > 0) {
      const next = new Map(snapshotRef.current);
      for (const [key, c] of next) if (sheetIds.has(c.sheet_id)) next.delete(key);
      for (const c of bySheet.flat()) next.set(cellKey(c.sheet_id, c.row_id, c.col_id), c);
      snapshotRef.current = next;
      overlayRef.current = retireOverlay(overlayRef.current, next);
    }
    if (fetchedSheets) setSheets(fetchedSheets.sort((a, b) => a.position - b.position));
    if (fetchedMembers) setMembers(fetchedMembers);
    deriveAndSet();
  }, [client, deriveAndSet, applyStructureTo, links]);

  // Events are coalesced for a moment and read in one round; one round runs
  // at a time, and whatever arrives meanwhile is merged into the next.
  const pendingPlan = useRef<RefreshPlan | null>(null);
  const planTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const planRunning = useRef(false);
  const runPlan = useCallback(async () => {
    planTimer.current = null;
    if (planRunning.current) return;
    const plan = pendingPlan.current;
    pendingPlan.current = null;
    if (!plan || isNoop(plan)) return;
    planRunning.current = true;
    try {
      if (plan.full) await refresh();
      else await applyPlan(plan).catch(() => refresh());
    } finally {
      planRunning.current = false;
      if (pendingPlan.current && !planTimer.current) {
        planTimer.current = setTimeout(() => void runPlan(), 0);
      }
    }
  }, [refresh, applyPlan]);
  const schedule = useCallback((plan: RefreshPlan | null) => {
    pendingPlan.current = mergePlans(pendingPlan.current, plan);
    if (pendingPlan.current && !planTimer.current) {
      planTimer.current = setTimeout(() => void runPlan(), EVENT_COALESCE_MS);
    }
  }, [runPlan]);
  useEffect(() => () => {
    if (planTimer.current) clearTimeout(planTimer.current);
    planTimer.current = null;
    pendingPlan.current = null;
  }, [client]);

  const selfIdRef = useRef(selfId);
  selfIdRef.current = selfId;
  // Every app event re-reads what it changed; after the stream comes back, a
  // full read covers whatever happened while it was down.
  const { connected, lost: streamLost } = useAppEvents(calimero, contextId, (event) => {
    schedule(planFor(event));
    const me = selfIdRef.current;
    const forMe = mentionsIn(event).filter((m) => me && m.author !== me && m.mentions.includes(me));
    if (forMe.length) setMentions((prev) => [...prev, ...forMe.filter((m) => !prev.some((p) => p.commentId === m.commentId))]);
    const told = alertsIn(event).filter((a) => me && a.recipients.includes(me));
    if (told.length) setAlerts((prev) => [...prev, ...told]);
  }, () => schedule({ full: true }));
  useEffect(() => { setMentions([]); setComments([]); setNotedCells([]); setProtections([]); setWriteError(null); setPrivateSheets([]); setSheetViews([]); setStyles([]); setRules([]); setCharts([]); setAttachments([]); setPublications([]); setAlerts([]); }, [client]);

  // ── Mutations ─────────────────────────────────────────────────────────────

  const initProject = useCallback(async (name: string) => {
    if (!client) return;
    // A freshly-initialised project has zero sheets. The grid's formula bar is
    // disabled until an active sheet exists (`activeSheetId`), so without a
    // sheet the workspace opens read-only and you can't type in any cell.
    // Create a default blank sheet so the workspace is immediately editable;
    // it replicates to invited collaborators (the "default blank sheet within
    // 5s" contract).
    await enqueue(async () => {
      await read<string>(client.initProject({ name }));
      await read<string>(client.createSheet({ name: 'Sheet 1' }));
    });
    await refresh();
  }, [client, refresh, enqueue]);

  const joinAs = useCallback(async (nickname: string) => {
    if (!client) return;
    await enqueue(() => client.join({ nickname }));
    await refresh();
  }, [client, refresh, enqueue]);

  const createSheet = useCallback(async (name: string): Promise<string | null> => {
    if (!client) return null;
    const id = await enqueue(() => read<string>(client.createSheet({ name })));
    await refresh();
    return id;
  }, [client, refresh, enqueue]);

  // A rename or a delete comes back on the event stream, which re-reads the
  // sheet list (and a deleted sheet's cells) only: no whole-workbook read
  // here unless the stream is down.
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  const renameSheet = useCallback(async (sheetId: string, newName: string) => {
    if (!client) return;
    await enqueue(() => client.renameSheet({ sheetId, newName }));
    if (!connectedRef.current) await refresh();
  }, [client, refresh, enqueue]);

  // A large sheet goes over several calls: each removes a bounded slice and
  // answers `false` until the sheet itself is gone.
  const deleteSheet = useCallback(async (sheetId: string) => {
    if (!client) return;
    while (!(await enqueue(() => client.deleteSheet({ sheetId })))) {
      // the next slice
    }
    if (!connectedRef.current) await refresh();
  }, [client, refresh, enqueue]);

  // ── Undo ──────────────────────────────────────────────────────────────
  const undoStack = useRef<UndoEntry[]>([]);
  const redoStack = useRef<UndoEntry[]>([]);
  const [depth, setDepth] = useState({ undo: 0, redo: 0 });
  const syncDepth = () => setDepth({ undo: undoStack.current.length, redo: redoStack.current.length });
  const record = useCallback((entry: UndoEntry) => {
    undoStack.current = pushBounded(undoStack.current, entry);
    redoStack.current = [];
    setDepth({ undo: undoStack.current.length, redo: 0 });
  }, []);
  /** Take back a step the node refused, so undo does not replay it. */
  const unrecord = useCallback((entry: UndoEntry) => {
    undoStack.current = undoStack.current.filter((e) => e !== entry);
    setDepth({ undo: undoStack.current.length, redo: redoStack.current.length });
  }, []);
  useEffect(() => {
    undoStack.current = [];
    redoStack.current = [];
    syncDepth();
  }, [client]);

  /** A cell's current raw value (stored form) and format, overlay first. */
  const stateAt = (sheetId: string, rowId: string, colId: string): CellState => {
    const key = cellKey(sheetId, rowId, colId);
    const e = overlayRef.current.get(key) ?? snapshotRef.current.get(key);
    return { raw_value: e?.raw_value ?? '', format: e?.format ?? '' };
  };

  /** Re-read this node's private sheets and their cells into the store. */
  const reloadPrivate = useCallback(async () => {
    if (!client) return;
    const [mine, cells] = await Promise.all([read<Sheet[]>(client.getPrivateSheets()), read<Cell[]>(client.getPrivateCells())]);
    const ids = new Set(mine.map((x) => x.id));
    const next = new Map(snapshotRef.current);
    for (const [key, c] of next) if (privateIdsRef.current.has(c.sheet_id) || ids.has(c.sheet_id)) next.delete(key);
    for (const c of cells) next.set(cellKey(c.sheet_id, c.row_id, c.col_id), c);
    snapshotRef.current = next;
    overlayRef.current = retireOverlay(overlayRef.current, next);
    privateIdsRef.current = ids;
    setPrivateSheets(mine);
    deriveAndSet();
  }, [client, deriveAndSet]);

  // Every cell write goes through here, by id with raw values in stored form:
  // paint through the overlay, optionally record the undo step, then send in
  // node-sized commits under one queue slot.
  const writeCells = useCallback(
    async (sheetId: string, ops: IdOp[], track: boolean) => {
      if (!client || ops.length === 0) return;
      const isPrivate = privateIdsRef.current.has(sheetId);
      // Others cannot see a private sheet, so a shared cell may not use one.
      if (!isPrivate && ops.some((op) => op.kind === 'Set' && [...privateIdsRef.current].some((id) => op.raw_value.includes(id)))) {
        setWriteError(new Error('A shared cell cannot use a private sheet: nobody else can see it'));
        return;
      }
      let entry: UndoEntry | null = null;
      if (track) {
        const changes = new Map<string, { row_id: string; col_id: string; before: CellState; after: CellState }>();
        for (const op of ops) {
          const key = cellKey(sheetId, op.row_id, op.col_id);
          const prev = changes.get(key)
            ?? { row_id: op.row_id, col_id: op.col_id, before: stateAt(sheetId, op.row_id, op.col_id), after: stateAt(sheetId, op.row_id, op.col_id) };
          const after = op.kind === 'Set' ? { ...prev.after, raw_value: op.raw_value }
            : op.kind === 'Format' ? { ...prev.after, format: op.format }
            : { raw_value: '', format: '' };
          changes.set(key, { ...prev, after });
        }
        entry = { kind: 'cells', sheetId, changes: [...changes.values()] };
        record(entry);
      }
      applyOverlay(sheetId, ops.map((op) =>
        op.kind === 'Set' ? { row_id: op.row_id, col_id: op.col_id, raw_value: op.raw_value }
        : op.kind === 'Format' ? { row_id: op.row_id, col_id: op.col_id, format: op.format }
        : { row_id: op.row_id, col_id: op.col_id, clear: true },
      ));
      const wire = ops.map((op): CellOpWire =>
        op.kind === 'Set'
          ? { name: 'Set', payload: { row_id: op.row_id, col_id: op.col_id, raw_value: op.raw_value } }
          : op.kind === 'Format'
            ? { name: 'Format', payload: { row_id: op.row_id, col_id: op.col_id, format: op.format } }
            : { name: 'Clear', payload: { row_id: op.row_id, col_id: op.col_id } });
      try {
        await enqueue(async () => {
          for (const chunk of chunkOps(wire)) {
            if (isPrivate) await client.applyPrivateCellOps({ sheetId, ops: chunk });
            else await client.applyCellOps({ sheetId, ops: chunk });
          }
        });
        // No event announces a private write: read the private cells back.
        if (isPrivate) await reloadPrivate();
      } catch (err) {
        // The node refused (a protected range, a viewer's role): show what it
        // holds again, and say why.
        for (const op of ops) overlayRef.current.delete(cellKey(sheetId, op.row_id, op.col_id));
        if (entry) unrecord(entry);
        deriveAndSet();
        setWriteError(err);
      }
      // No refresh() here — the subscription refresh reconciles + retires.
    },
    [client, applyOverlay, enqueue, record, unrecord, deriveAndSet, reloadPrivate],
  );

  const setCell = useCallback(
    async (sheetId: string, row: number, col: number, rawValue: string) => {
      const at = idsAt(sheetId, row, col);
      if (at) await writeCells(sheetId, [{ kind: 'Set', ...at, raw_value: toStored(rawValue, sheetId) }], true);
    },
    [writeCells],
  );

  const clearCell = useCallback(async (sheetId: string, row: number, col: number) => {
    const at = idsAt(sheetId, row, col);
    if (at) await writeCells(sheetId, [{ kind: 'Clear', ...at }], true);
  }, [writeCells]);

  const setCellFormat = useCallback(
    async (sheetId: string, row: number, col: number, format: string) => {
      const at = idsAt(sheetId, row, col);
      if (at) await writeCells(sheetId, [{ kind: 'Format', ...at, format }], true);
    },
    [writeCells],
  );

  const applyCellOps = useCallback(
    async (sheetId: string, ops: CellOp[]) => {
      // Positions and typed formulas → ids and stored formulas, once.
      const byId = ops.flatMap((op): IdOp[] => {
        const at = idsAt(sheetId, op.row, op.col);
        if (!at) return [];
        return [op.kind === 'Set'
          ? { kind: 'Set', ...at, raw_value: toStored(op.raw_value, sheetId) }
          : op.kind === 'Format'
            ? { kind: 'Format', ...at, format: op.format }
            : { kind: 'Clear', ...at }];
      });
      await writeCells(sheetId, byId, true);
    },
    [writeCells],
  );

  // ── Rows and columns ─────────────────────────────────────────────────────

  /** A sheet's entries on one axis, as the engine holds them. */
  const axisEntries = (sheetId: string, axis: Axis): AxisEntry[] => {
    const l = layoutsRef.current.find((x) => x.sheet_id === sheetId);
    return (axis === 'row' ? l?.rows : l?.cols) ?? [];
  };

  /** Add entries to the local structure at once, then send the ops. */
  const commitAxis = useCallback(
    async (sheetId: string, axis: Axis, added: AxisEntry[], ops: AxisOpWire[], track: boolean) => {
      if (!client || ops.length === 0) return;
      const entry: UndoEntry | null = track
        ? { kind: 'axis', sheetId, axis, ids: added.map((e) => e.id), inserted: !added[0]?.deleted }
        : null;
      if (entry) record(entry);
      const before = layoutsRef.current;
      const layouts = layoutsRef.current.some((l) => l.sheet_id === sheetId)
        ? layoutsRef.current
        : [...layoutsRef.current, { sheet_id: sheetId, rows: [], cols: [] }];
      applyStructureTo(
        layouts.map((l) => {
          if (l.sheet_id !== sheetId) return l;
          const key = axis === 'row' ? 'rows' : 'cols';
          const kept = l[key].filter((e) => !added.some((a) => a.id === e.id));
          return { ...l, [key]: [...kept, ...added] };
        }),
        namesRef.current,
      );
      deriveAndSet();
      try {
        await enqueue(async () => {
          for (let i = 0; i < ops.length; i += MAX_OPS_PER_APPLY) {
            await client.applyAxisOps({ sheetId, ops: ops.slice(i, i + MAX_OPS_PER_APPLY) });
          }
        });
      } catch (err) {
        applyStructureTo(before, namesRef.current);
        if (entry) unrecord(entry);
        deriveAndSet();
        setWriteError(err);
      }
    },
    [client, enqueue, deriveAndSet, applyStructureTo, record, unrecord],
  );

  const insertAxis = useCallback(
    async (sheetId: string, axis: Axis, at: number, count: number) => {
      const order = visibleOrder(sheetId);
      const ids = axis === 'row' ? order.rows : order.cols;
      const entries = axisEntries(sheetId, axis);
      const before = at > 0 ? positionOf(ids[at - 1], entries) ?? '' : '';
      const after = at < ids.length ? positionOf(ids[at], entries) : null;
      const added = positionsBetween(before, after, count)
        .map((pos) => ({ id: newAxisId(), pos, deleted: false }));
      const ops = added.map(({ id, pos }): AxisOpWire =>
        axis === 'row' ? { name: 'InsertRow', payload: { id, pos } } : { name: 'InsertCol', payload: { id, pos } });
      await commitAxis(sheetId, axis, added, ops, true);
    },
    [commitAxis],
  );

  const deleteAxis = useCallback(
    async (sheetId: string, axis: Axis, positions: number[]) => {
      const order = visibleOrder(sheetId);
      const ids = axis === 'row' ? order.rows : order.cols;
      const entries = axisEntries(sheetId, axis);
      const added = [...new Set(positions)].flatMap((p) => {
        const id = ids[p];
        const pos = id === undefined ? null : positionOf(id, entries);
        return id === undefined || pos === null ? [] : [{ id, pos, deleted: true }];
      });
      const ops = added.map(({ id }): AxisOpWire =>
        axis === 'row' ? { name: 'DeleteRow', payload: { id } } : { name: 'DeleteCol', payload: { id } });
      await commitAxis(sheetId, axis, added, ops, true);
    },
    [commitAxis],
  );

  /** Delete (`deleted`) or restore rows/columns by id, as an undo or redo. */
  const setAxisDeleted = useCallback(
    async (sheetId: string, axis: Axis, ids: string[], deleted: boolean) => {
      const entries = axisEntries(sheetId, axis);
      const changed = ids.flatMap((id) => {
        const pos = positionOf(id, entries);
        return pos === null ? [] : [{ id, pos, deleted }];
      });
      const ops = changed.map(({ id }): AxisOpWire => deleted
        ? (axis === 'row' ? { name: 'DeleteRow', payload: { id } } : { name: 'DeleteCol', payload: { id } })
        : (axis === 'row' ? { name: 'RestoreRow', payload: { id } } : { name: 'RestoreCol', payload: { id } }));
      await commitAxis(sheetId, axis, changed, ops, false);
    },
    [commitAxis],
  );

  /**
   * Take `entry` back to its "before" side, where nobody else has changed it
   * since, and return the step that was actually taken (for the other stack).
   */
  const applyEntry = useCallback(async (entry: UndoEntry): Promise<UndoEntry> => {
    if (entry.kind === 'axis') {
      await setAxisDeleted(entry.sheetId, entry.axis, entry.ids, entry.inserted);
      return invert(entry);
    }
    const changes = applicable(entry.changes, (r, c) => stateAt(entry.sheetId, r, c));
    const ops = changes.flatMap((c): IdOp[] =>
      c.before.raw_value === '' && c.before.format === ''
        ? [{ kind: 'Clear', row_id: c.row_id, col_id: c.col_id }]
        : [
            { kind: 'Set', row_id: c.row_id, col_id: c.col_id, raw_value: c.before.raw_value },
            { kind: 'Format', row_id: c.row_id, col_id: c.col_id, format: c.before.format },
          ]);
    await writeCells(entry.sheetId, ops, false);
    return invert({ ...entry, changes });
  }, [setAxisDeleted, writeCells]);

  const undo = useCallback(async () => {
    const entry = undoStack.current[undoStack.current.length - 1];
    if (!entry) return;
    undoStack.current = undoStack.current.slice(0, -1);
    redoStack.current = pushBounded(redoStack.current, await applyEntry(entry));
    syncDepth();
  }, [applyEntry]);

  const redo = useCallback(async () => {
    const entry = redoStack.current[redoStack.current.length - 1];
    if (!entry) return;
    redoStack.current = redoStack.current.slice(0, -1);
    undoStack.current = pushBounded(undoStack.current, await applyEntry(entry));
    syncDepth();
  }, [applyEntry]);

  // ── Named ranges ─────────────────────────────────────────────────────────

  const defineName = useCallback(
    async (name: string, sheetId: string, rect: Rect) => {
      if (!client) return;
      const display = `=[${sheetId}]!${rangeRef({ row: rect.top, col: rect.left }, { row: rect.bottom, col: rect.right })}`;
      const target = toStored(display, sheetId).slice(1);
      await enqueue(() => client.setNamedRange({ name, target }));
      applyStructureTo(layoutsRef.current, [
        ...namesRef.current.filter((n) => n.name.toUpperCase() !== name.toUpperCase()),
        { name, target },
      ]);
      deriveAndSet();
    },
    [client, enqueue, applyStructureTo, deriveAndSet],
  );

  const deleteName = useCallback(
    async (name: string) => {
      if (!client) return;
      await enqueue(() => client.deleteNamedRange({ name }));
      applyStructureTo(layoutsRef.current, namesRef.current.filter((n) => n.name.toUpperCase() !== name.toUpperCase()));
      deriveAndSet();
    },
    [client, enqueue, applyStructureTo, deriveAndSet],
  );

  // Targets in display form, for the names list. Computed each render: a
  // handful of names, and the conversion depends on the engine having loaded.
  const namedRanges = names.map((n) => {
    const sheet = /^\[([^\]]+)\]!/.exec(n.target)?.[1] ?? activeSheetId ?? '';
    return { name: n.name, target: toDisplay(`=${n.target}`, sheet).slice(1) };
  });

  const exportAll = useCallback(async (): Promise<Sheet[]> => {
    if (!client) return sheets;
    return read<Sheet[]>(client.exportAll());
  }, [client, sheets]);

  const getSheetCells = useCallback((sheetId: string) => sheetCells(sheetId), [sheetCells]);

  const addComment = useCallback(
    async (sheetId: string, row: number, col: number, text: string, parent = '') => {
      const at = idsAt(sheetId, row, col);
      if (!client || !at) return;
      await enqueue(() => read<string>(client.addComment({ sheetId, rowId: at.row_id, colId: at.col_id, text, parent })));
      setComments(await read<Comment[]>(client.getComments()));
    },
    [client, enqueue],
  );
  const commentAction = useCallback(
    async (write: () => Promise<unknown>) => {
      if (!client) return;
      await enqueue(write);
      setComments(await read<Comment[]>(client.getComments()));
    },
    [client, enqueue],
  );
  const editComment = useCallback(
    (id: string, text: string) => commentAction(() => client!.editComment({ id, text })),
    [client, commentAction],
  );
  const resolveComment = useCallback(
    (id: string, resolved: boolean) => commentAction(() => client!.setCommentResolved({ id, resolved })),
    [client, commentAction],
  );
  const deleteComment = useCallback(
    (id: string) => commentAction(() => client!.deleteComment({ id })),
    [client, commentAction],
  );
  const dismissMention = useCallback(
    (commentId: string) => setMentions((prev) => prev.filter((m) => m.commentId !== commentId)),
    [],
  );

  const loadNote = useCallback(
    async (sheetId: string, rowId: string, colId: string): Promise<Span[]> => {
      if (!client) return [];
      const spans = await read<Span[]>(client.getNote({ sheetId, rowId, colId }));
      // An unformatted run comes without `attributes` (the contract skips an
      // empty map), whatever the generated type says.
      return spans.map((s) => ({ text: s.text, attributes: s.attributes ?? {} }));
    },
    [client],
  );
  const editNote = useCallback(
    async (sheetId: string, rowId: string, colId: string, ops: NoteOp[]) => {
      if (!client || ops.length === 0) return;
      // The editor's ops leave `attributes` out where the generated type sends
      // `null`; serde reads a missing Option as None, so they go as they are.
      const wire = ops as unknown as NoteChange[];
      await enqueue(() => client.editNote({ sheetId, rowId, colId, ops: wire }));
      setNotedCells(await read<NotedCell[]>(client.getNotedCells()));
    },
    [client, enqueue],
  );

  // Roles and protections change rarely: write, then re-read the one list.
  const setRole = useCallback(
    async (memberId: string, role: string) => {
      if (!client) return;
      await enqueue(() => client.setRole({ memberId, role }));
      setMembers(await read<Member[]>(client.getMembers()));
    },
    [client, enqueue],
  );
  const protectionAction = useCallback(
    async (write: () => Promise<unknown>) => {
      if (!client) return;
      await enqueue(write);
      setProtections(await read<Protection[]>(client.getProtections()));
    },
    [client, enqueue],
  );
  const protectRange = useCallback(
    async (sheetId: string, rect: Rect | null, description: string, editors: string[]) => {
      const tl = rect ? idsAt(sheetId, rect.top, rect.left) : null;
      const br = rect ? idsAt(sheetId, rect.bottom, rect.right) : null;
      if (rect && (!tl || !br)) return;
      await protectionAction(() => client!.protectRange({
        sheetId,
        topRowId: tl?.row_id ?? '',
        leftColId: tl?.col_id ?? '',
        bottomRowId: br?.row_id ?? '',
        rightColId: br?.col_id ?? '',
        description,
        editors,
      }));
    },
    [client, protectionAction],
  );
  const updateProtection = useCallback(
    (id: string, description: string, editors: string[]) =>
      protectionAction(() => client!.updateProtection({ id, description, editors })),
    [client, protectionAction],
  );
  const removeProtection = useCallback(
    (id: string) => protectionAction(() => client!.removeProtection({ id })),
    [client, protectionAction],
  );
  const dismissWriteError = useCallback(() => setWriteError(null), []);

  // Styles: stored by id, shown by position.
  const stylesOf = useCallback((sheetId: string) => {
    const out = new Map<string, Readonly<Record<string, string>>>();
    const mine = styles.filter((s) => s.sheet_id === sheetId);
    if (mine.length === 0) return out;
    const order = visibleOrder(sheetId);
    const rowAt = new Map(order.rows.map((id, i) => [id, i]));
    const colAt = new Map(order.cols.map((id, i) => [id, i]));
    for (const s of mine) {
      const r = rowAt.get(s.row_id);
      const c = colAt.get(s.col_id);
      if (r !== undefined && c !== undefined) out.set(`${r}-${c}`, s.style);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styles, layoutTick, engineTick]);

  /** Send style ops for a range: shown at once, put back if the node refuses. */
  const writeStyles = useCallback(
    async (
      sheetId: string,
      rect: Rect,
      fieldsFor: (
        current: Readonly<Record<string, string>>,
        row: number,
        styleAt: (row: number, col: number) => Readonly<Record<string, string>>,
        col: number,
      ) => Record<string, string>,
    ) => {
      if (!client) return;
      if (privateIdsRef.current.has(sheetId)) {
        setWriteError(new Error('A private sheet keeps plain cells: no styles'));
        return;
      }
      const order = visibleOrder(sheetId);
      const current = new Map(styles.filter((s) => s.sheet_id === sheetId).map((s) => [`${s.row_id}|${s.col_id}`, s.style]));
      const styleAt = (r: number, c: number) => current.get(`${order.rows[r]}|${order.cols[c]}`) ?? {};
      const ops: { row_id: string; col_id: string; field: string; value: string }[] = [];
      const next = new Map(current);
      for (let r = rect.top; r <= rect.bottom; r++) {
        for (let c = rect.left; c <= rect.right; c++) {
          const row_id = order.rows[r];
          const col_id = order.cols[c];
          if (row_id === undefined || col_id === undefined) continue;
          const key = `${row_id}|${col_id}`;
          const style = { ...(current.get(key) ?? {}) };
          for (const [field, value] of Object.entries(fieldsFor(current.get(key) ?? {}, r, styleAt, c))) {
            ops.push({ row_id, col_id, field, value });
            if (value) style[field] = value; else delete style[field];
          }
          next.set(key, style);
        }
      }
      if (ops.length === 0) return;
      const before = styles;
      setStyles([
        ...styles.filter((s) => s.sheet_id !== sheetId),
        ...[...next].filter(([, st]) => Object.keys(st).length > 0).map(([key, style]) => {
          const [row_id, col_id] = key.split('|');
          return { sheet_id: sheetId, row_id, col_id, style };
        }),
      ]);
      try {
        await enqueue(async () => {
          for (let i = 0; i < ops.length; i += MAX_OPS_PER_APPLY) {
            await client.applyStyleOps({ sheetId, ops: ops.slice(i, i + MAX_OPS_PER_APPLY) });
          }
        });
      } catch (err) {
        setStyles(before);
        setWriteError(err);
      }
    },
    [client, enqueue, styles],
  );
  const applyStyle = useCallback(
    (sheetId: string, rect: Rect, field: string, value: string) =>
      writeStyles(sheetId, rect, () => ({ [field]: value })),
    [writeStyles],
  );
  /** Give each cell of `rect` the style of the cell in row `sourceRow(row)` (a sort). */
  const moveStyles = useCallback(
    (sheetId: string, rect: Rect, sourceRow: (row: number) => number) =>
      writeStyles(sheetId, rect, (current, row, styleAt, col) => {
        const want = styleAt(sourceRow(row), col);
        const out: Record<string, string> = {};
        for (const f of new Set([...Object.keys(current), ...Object.keys(want)])) {
          if ((current[f] ?? '') !== (want[f] ?? '')) out[f] = want[f] ?? '';
        }
        return out;
      }),
    [writeStyles],
  );
  const clearStyles = useCallback(
    (sheetId: string, rect: Rect) =>
      writeStyles(sheetId, rect, (current) => Object.fromEntries(Object.keys(current).map((f) => [f, '']))),
    [writeStyles],
  );

  const addRule = useCallback(
    async (sheetId: string, rect: Rect, spec: RuleSpec) => {
      const tl = idsAt(sheetId, rect.top, rect.left);
      const br = idsAt(sheetId, rect.bottom, rect.right);
      if (!client || !tl || !br) return;
      await enqueue(() => read<string>(client.addRule({
        rule: {
          sheet_id: sheetId,
          top_row_id: tl.row_id, left_col_id: tl.col_id,
          bottom_row_id: br.row_id, right_col_id: br.col_id,
          ...spec,
        },
      })));
      setRules(await read<Rule[]>(client.getRules()));
    },
    [client, enqueue],
  );
  const removeRule = useCallback(
    async (id: string) => {
      if (!client) return;
      await enqueue(() => client.removeRule({ id }));
      setRules(await read<Rule[]>(client.getRules()));
    },
    [client, enqueue],
  );

  const publishRange = useCallback(
    async (sheetId: string, rect: Rect, targetContext: string, name: string) => {
      const tl = idsAt(sheetId, rect.top, rect.left);
      const br = idsAt(sheetId, rect.bottom, rect.right);
      if (!links || !tl || !br) return;
      await enqueue(() => links.publishRange({
        sheetId, topRowId: tl.row_id, leftColId: tl.col_id,
        bottomRowId: br.row_id, rightColId: br.col_id, targetContext, name,
      }));
      setPublications(await links.getPublications());
    },
    [links, enqueue],
  );
  const publishEmbed = useCallback(
    async (sheetId: string, rect: Rect, { docs, embed }: EmbedOffer, name: string) => {
      const tl = idsAt(sheetId, rect.top, rect.left);
      const br = idsAt(sheetId, rect.bottom, rect.right);
      if (!links || !tl || !br) throw new Error('This spreadsheet is still opening. Try again.');
      await enqueue(() => links.publishEmbed({
        sheetId, topRowId: tl.row_id, leftColId: tl.col_id,
        bottomRowId: br.row_id, rightColId: br.col_id, docs, embed, name,
      }));
      setPublications(await links.getPublications());
    },
    [links, enqueue],
  );
  const makeEmbedLink = useCallback(
    async (sheetId: string, rect: Rect, name: string) => {
      const tl = idsAt(sheetId, rect.top, rect.left);
      const br = idsAt(sheetId, rect.bottom, rect.right);
      if (!client || !tl || !br) throw new Error('This spreadsheet is still opening. Try again.');
      const ticket = await enqueue(() => read<string>(client.makeEmbedLink({
        sheetId, topRowId: tl.row_id, leftColId: tl.col_id, bottomRowId: br.row_id, rightColId: br.col_id, name,
      })));
      setEmbedLinks(await read<EmbedLink[]>(client.getEmbedLinks()));
      return { item: `${sheetId}:${tl.row_id}:${tl.col_id}`, ticket };
    },
    [client, enqueue],
  );
  const revokeEmbedLink = useCallback(
    async (id: string) => {
      if (!client || !links) return;
      await enqueue(() => client.revokeEmbedLink({ id }));
      setEmbedLinks(await read<EmbedLink[]>(client.getEmbedLinks()));
      setPublications(await links.getPublications());
    },
    [client, links, enqueue],
  );
  const pushPublication = useCallback(
    async (id: string) => { if (links) await enqueue(() => links.relay(id)); },
    [links, enqueue],
  );
  const unpublish = useCallback(
    async (id: string) => {
      if (!links) return;
      await enqueue(() => links.unpublish(id));
      setPublications(await links.getPublications());
    },
    [links, enqueue],
  );
  const unlink = useCallback(
    async (sheetId: string) => {
      if (!client) return;
      await enqueue(() => client.unlink({ id: sheetId }));
      await refresh();
    },
    [client, enqueue, refresh],
  );
  const dismissAlert = useCallback((index: number) => setAlerts((prev) => prev.filter((_, i) => i !== index)), []);

  const attachFile = useCallback(
    async (sheetId: string, row: number, col: number, file: File) => {
      const at = idsAt(sheetId, row, col);
      if (!client || !calimero || !contextId || !at) return;
      // Files of this workbook's app instance, sent in parts of at most one
      // call body each: every member of the workspace reads them.
      const cell = { sheetId, rowId: at.row_id, colId: at.col_id };
      const parts = attachmentParts(file);
      try {
        for (const [index, part] of parts.entries()) {
          await calimero.callWithBody(contextId, 'attachmentPart', { ...cell, index }, part);
        }
      } finally {
        after?.();
      }
      await enqueue(() => client.addAttachment({ ...cell, name: file.name, mime: file.type, parts: parts.length }));
      setAttachments(await read<Attachment[]>(client.getAttachments()));
    },
    [client, calimero, contextId, enqueue, after],
  );
  const removeAttachment = useCallback(
    async (id: string) => {
      if (!client) return;
      await enqueue(() => client.removeAttachment({ id }));
      setAttachments(await read<Attachment[]>(client.getAttachments()));
    },
    [client, enqueue],
  );
  const fetchAttachment = useCallback(
    async (id: string) => {
      if (!calimero || !contextId) throw new Error('Not connected');
      try {
        const chunks: Uint8Array[] = [];
        for await (const chunk of calimero.viewStream(contextId, 'attachment', { id })) chunks.push(chunk);
        return await new Blob(chunks).arrayBuffer();
      } finally {
        after?.();
      }
    },
    [calimero, contextId, after],
  );

  const addChart = useCallback(
    async (sheetId: string, rect: Rect, kind: 'bar' | 'line', title: string) => {
      const tl = idsAt(sheetId, rect.top, rect.left);
      const br = idsAt(sheetId, rect.bottom, rect.right);
      if (!client || !tl || !br) return;
      await enqueue(() => read<string>(client.addChart({
        chart: {
          sheet_id: sheetId, top_row_id: tl.row_id, left_col_id: tl.col_id,
          bottom_row_id: br.row_id, right_col_id: br.col_id, kind, title,
        },
      })));
      setCharts(await read<Chart[]>(client.getCharts()));
    },
    [client, enqueue],
  );
  const removeChart = useCallback(
    async (id: string) => {
      if (!client) return;
      await enqueue(() => client.removeChart({ id }));
      setCharts(await read<Chart[]>(client.getCharts()));
    },
    [client, enqueue],
  );

  // Sheet views: stored by id, shown by position.
  const viewOf = useCallback((sheetId: string): SheetViewAt => {
    const v = sheetViews.find((x) => x.sheet_id === sheetId);
    const rows = new Map<number, number>();
    const cols = new Map<number, number>();
    if (v && v.sizes.length > 0) {
      const order = visibleOrder(sheetId);
      const rowAt = new Map(order.rows.map((id, i) => [id, i]));
      const colAt = new Map(order.cols.map((id, i) => [id, i]));
      for (const s of v.sizes) {
        const at = s.axis === 'row' ? rowAt.get(s.id) : colAt.get(s.id);
        if (at !== undefined) (s.axis === 'row' ? rows : cols).set(at, s.size);
      }
    }
    return { frozenRows: v?.frozen_rows ?? 0, frozenCols: v?.frozen_cols ?? 0, rowSizes: rows, colSizes: cols };
    // `layoutTick` / `engineTick`: positions move when rows or columns do, and
    // when the engine arrives with the real layout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheetViews, layoutTick, engineTick]);

  // Optimistic: show the change at once, put it back if the node refuses.
  const changeView = useCallback(
    async (sheetId: string, change: (v: SheetView) => SheetView, write: () => Promise<unknown>) => {
      if (!client) return;
      const before = sheetViews;
      const current = before.find((x) => x.sheet_id === sheetId)
        ?? { sheet_id: sheetId, frozen_rows: 0, frozen_cols: 0, sizes: [] };
      setSheetViews([...before.filter((x) => x.sheet_id !== sheetId), change(current)]);
      try {
        await enqueue(write);
      } catch (err) {
        setSheetViews(before);
        setWriteError(err);
      }
    },
    [client, enqueue, sheetViews],
  );
  const setAxisSize = useCallback(
    async (sheetId: string, axis: Axis, positions: number[], size: number) => {
      const order = visibleOrder(sheetId);
      const ids = positions.map((p) => (axis === 'row' ? order.rows : order.cols)[p]).filter((id): id is string => !!id);
      const key = axis === 'row' ? 'row' : 'col';
      const sizes = ids.map((id) => ({ axis: key, id, size: Math.round(size) }));
      if (sizes.length === 0) return;
      await changeView(
        sheetId,
        (v) => ({ ...v, sizes: [...v.sizes.filter((s) => !(s.axis === key && ids.includes(s.id))), ...sizes] }),
        async () => {
          for (let i = 0; i < sizes.length; i += MAX_OPS_PER_APPLY) {
            await client!.setSizes({ sheetId, sizes: sizes.slice(i, i + MAX_OPS_PER_APPLY) });
          }
        },
      );
    },
    [client, changeView],
  );
  const setFrozen = useCallback(
    (sheetId: string, rows: number, cols: number) =>
      changeView(sheetId, (v) => ({ ...v, frozen_rows: rows, frozen_cols: cols }),
        () => client!.setFrozen({ sheetId, rows, cols })),
    [client, changeView],
  );

  const createPrivateSheet = useCallback(async (name: string): Promise<string | null> => {
    if (!client) return null;
    const id = await enqueue(() => read<string>(client.createPrivateSheet({ name })));
    await reloadPrivate();
    return id;
  }, [client, enqueue, reloadPrivate]);
  const renamePrivateSheet = useCallback(async (sheetId: string, name: string) => {
    if (!client) return;
    await enqueue(() => client.renamePrivateSheet({ sheetId, name }));
    await reloadPrivate();
  }, [client, enqueue, reloadPrivate]);
  const deletePrivateSheet = useCallback(async (sheetId: string) => {
    if (!client) return;
    await enqueue(() => client.deletePrivateSheet({ sheetId }));
    await reloadPrivate();
  }, [client, enqueue, reloadPrivate]);

  const loadActivity = useCallback(async (days: number): Promise<ActivityEntry[]> => {
    if (!client) return [];
    // Nanoseconds; a float's precision loss here is well under a second.
    const since = (Date.now() - days * 86_400_000) * 1_000_000;
    return read<ActivityEntry[]>(client.getActivity({ since: u64(since), limit: 300 }));
  }, [client]);

  const refOf = useCallback((sheetId: string, rowId: string, colId: string) => {
    const order = visibleOrder(sheetId);
    const row = order.rows.indexOf(rowId);
    const col = order.cols.indexOf(colId);
    return row < 0 || col < 0 ? null : { row, col };
  }, []);

  const searchFunctions = useCallback(
    (prefix: string): FunctionDef[] => {
      if (!prefix) return functions;
      const upper = prefix.toUpperCase();
      return functions.filter((f) => f.name.startsWith(upper));
    },
    [functions],
  );

  return {
    sheets,
    cells,
    functions,
    members,
    membersLoaded,
    project,
    selfId,
    loading,
    loaded,
    placed: loaded && engineSettled,
    mutating: pendingMutations > 0,
    error,
    ready: client !== null,
    initProject,
    joinAs,
    createSheet,
    renameSheet,
    deleteSheet,
    setCell,
    clearCell,
    setCellFormat,
    applyCellOps,
    insertAxis,
    deleteAxis,
    namedRanges,
    undo,
    redo,
    canUndo: depth.undo > 0,
    canRedo: depth.redo > 0,
    defineName,
    deleteName,
    exportAll,
    getSheetCells,
    comments,
    addComment,
    editComment,
    resolveComment,
    deleteComment,
    mentions,
    dismissMention,
    notedCells,
    loadNote,
    editNote,
    stylesOf,
    applyStyle,
    moveStyles,
    clearStyles,
    rules,
    publications,
    publishRange,
    publishEmbed,
    embedLinks,
    makeEmbedLink,
    revokeEmbedLink,
    pushPublication,
    unpublish,
    unlink,
    alerts,
    dismissAlert,
    sync,
    connected,
    lost: streamLost || writeLost,
    attachments,
    attachFile,
    removeAttachment,
    fetchAttachment,
    charts,
    addChart,
    removeChart,
    addRule,
    removeRule,
    viewOf,
    setAxisSize,
    setFrozen,
    privateSheets,
    createPrivateSheet,
    renamePrivateSheet,
    deletePrivateSheet,
    protections,
    setRole,
    protectRange,
    updateProtection,
    removeProtection,
    writeError,
    dismissWriteError,
    loadActivity,
    refOf,
    idsOf: idsAt,
    displayRaw: (sheetId: string, raw: string) => toDisplay(raw, sheetId),
    searchFunctions,
    refresh,
  };
}
