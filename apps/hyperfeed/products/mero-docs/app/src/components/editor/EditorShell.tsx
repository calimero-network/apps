// Visual editor skeleton, now backed by BlockNote (replacing Tiptap).
//
// The prop contract is UNCHANGED from the Tiptap shell so the save
// orchestrator (DocumentEditor) and the e2e driver don't care which
// editor library is underneath:
//   - `initialContent` / `onContentChange` carry an OPAQUE string. With
//     BlockNote that string is `JSON.stringify(editor.document)` (a
//     serialized Block[]) instead of HTML - DocumentEditor only ever
//     compares the string, so its autosave / seq-guard / SSE-reconcile
//     logic transfers verbatim.
//   - `readOnly`, `saveStatus`, `lastSavedAt`, `isAppReady`, `isLoading`
//     behave exactly as before.
//
// The one delicate piece is remote-content application. Tiptap let us
// inject remote edits with `setContent(html, { emitUpdate: false })`.
// BlockNote's `replaceBlocks` ALWAYS fires `onChange` (no suppress flag
// exists - verified against source), so an SSE refresh would otherwise
// masquerade as a local keystroke and trigger a spurious autosave (and,
// worse, a feedback loop between two collaborators). We guard every
// programmatic replace with `applyingRemoteRef`: set it, replaceBlocks,
// the resulting synchronous onChange sees the flag and skips the save,
// then we clear it. ProseMirror dispatches transactions synchronously,
// so the flag is reliably down again before any real user edit.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BlockNoteView } from '@blocknote/mantine';
import { createExtension } from '@blocknote/core';
import {
  FormattingToolbarController,
  LinkToolbarController,
  SideMenuController,
  useCreateBlockNote,
} from '@blocknote/react';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';
import { TooltipProvider } from '@/components/ui/tooltip';
import { EditorStatusBar } from './EditorStatusBar';
import { EditorHeader, type TitleBinding } from './EditorHeader';
import type { Peer } from './PeerAvatars';
import { useTheme } from '@/components/theme/ThemeProvider';
import { schema, type DriveEditor } from './blocknote/schema';
import { EmbedPagesContext, FilesContext, ShowPlaceContext } from './blocknote/filesContext';
import type { PickEmbed, PickFiles } from './blocknote/slashMenu';
import { pastedBlocks } from './blocknote/pastedBlocks';
import { toolbarOffset } from './blocknote/toolbarOffset';
import { flip, offset, shift } from '@floating-ui/react';
import type { AddFiles } from '@/hooks/useAddFiles';
import type { EmbedPages } from '@/hooks/useEmbedPages';
import type { PasteEmbed } from '@/hooks/usePasteEmbed';
import type { ShowPlace } from '@/hooks/useShowPlace';
import { IMAGE_TYPES } from '@/lib/images';
import { presencePlugin } from './presence/presencePlugin';
import { blockDecorations, setSectionWash } from './blocknote/blockDecorations';
import {
  BlockSideMenu,
  SectionLinksContext,
  sectionName,
  type SectionLinks,
} from './blocknote/BlockMenu';
import { SectionBanner } from './SectionBanner';
import { DocAwareLinkToolbar, DocLinkHover } from './DocLinkHover';
import { DocLinkNav } from './blocknote/DocLinkNav';
import { DocLinkPicker } from './blocknote/DocLinkPicker';
import { EditorSlashMenu } from './blocknote/EditorSlashMenu';
import { EmojiPicker } from './blocknote/EmojiPicker';
import { BlockFormattingToolbar } from './blocknote/BlockFormattingToolbar';
import {
  followDocLink,
  insertDocLink,
  openClickedLink,
  pastedDocLink,
  type EditorLinkNav,
} from './blocknote/docLinks';
import { useSectionFocus } from '@/hooks/useSectionFocus';
import {
  serializeBlocks,
  parseStoredContent,
  blocksToPlainText,
  countWords,
  countCharacters,
} from './blocknote/content';
import type { SaveStatus } from './types';

const NO_PAGES: EmbedPages = {};

export interface EditorShellProps {
  documentName: string;
  /** Optional - when undefined the title renders as static text in
   *  the header (read-only mode). */
  title?: TitleBinding;
  onBack?: () => void;
  folderName?: string;
  onUndo?: () => void;
  onRedo?: () => void;
  onDelete?: () => void;
  onCopyLink?: () => void;
  /** Called with the serialized document (JSON Block[] string) on every
   *  local edit. Caller debounces and persists. NOT called for remote
   *  content applied via the `initialContent` prop. */
  onContentChange?: (content: string) => void;
  /** Initial / remote content as a serialized Block[] JSON string. An
   *  empty / non-JSON value opens a fresh empty document. Changes after
   *  mount are applied as remote edits (guarded, no autosave echo). */
  initialContent?: string;
  saveStatus?: SaveStatus;
  lastSavedAt?: Date | null;
  isAppReady?: boolean;
  /** True only once the connection is known to be down; see EditorStatusBar. */
  isOffline?: boolean;
  isLoading?: boolean;
  /** Handed the live editor once, so presence can read and decorate it. */
  onEditorReady?: (editor: DriveEditor) => void;
  /** View-only mode: BlockNote becomes non-editable and the header
   *  renders the title as plain text. Callers should ALSO gate the
   *  mutation callbacks at the binding level (defense in depth). */
  readOnly?: boolean;
  /** Everyone else with this document open. */
  peers?: Peer[];
  /** Backs the block menu's Copy link to section. */
  sectionLinks?: SectionLinks;
  /** The block a `#b=` link opened the document at, by the editor's id. */
  focusBlock?: string;
  /** The navigation that carried `focusBlock`; a new one focuses again. */
  focusKey?: string;
  /** The document's tag row, above the first line and outside the body. */
  tags?: React.ReactNode;
  commentsOpen?: boolean;
  commentCount?: number;
  onToggleComments?: () => void;
  detailsOpen?: boolean;
  onToggleDetails?: () => void;
  onArchive?: () => void;
  onUnarchive?: () => void;
  /** A status bar under the header, such as the archived banner. */
  notice?: React.ReactNode;
  /** The docs context pictures and files are stored in and read through. */
  filesContextId?: string | null;
  /** Offers the / menu's Media items and takes pasted or dropped files. */
  onAddFiles?: AddFiles;
  /** The other apps' pages, where an embed is opened. */
  embedPages?: EmbedPages;
  pickEmbed?: PickEmbed;
  /** Takes a pasted link that shows a sheet or a board. */
  pasteEmbed?: PasteEmbed;
  /** Shows a sheet or a board from its address, for who can edit. */
  showPlace?: ShowPlace;
}

export const EditorShell: React.FC<EditorShellProps> = ({
  documentName,
  title,
  onBack,
  folderName,
  onUndo,
  onRedo,
  onDelete,
  onCopyLink,
  onContentChange,
  initialContent,
  saveStatus = 'saved',
  lastSavedAt = null,
  isAppReady = true,
  isOffline = false,
  isLoading = false,
  readOnly = false,
  onEditorReady,
  peers,
  sectionLinks,
  focusBlock,
  focusKey,
  tags,
  commentsOpen,
  commentCount,
  onToggleComments,
  detailsOpen,
  onToggleDetails,
  onArchive,
  onUnarchive,
  notice,
  filesContextId = null,
  onAddFiles,
  embedPages = NO_PAGES,
  pickEmbed,
  pasteEmbed,
  showPlace,
}) => {
  const { theme } = useTheme();

  // BlockNote reads `initialContent` ONCE at creation. DocumentEditor
  // mounts this shell before the doc has loaded (initialContent
  // undefined → empty doc); the real content arrives later and is
  // applied by the remote-apply effect below. Parsed once at mount.
  const initialBlocks = useMemo(
    () => parseStoredContent(initialContent),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once at creation; later changes go through the replace effect
    [],
  );

  const presence = useMemo(
    () =>
      createExtension({
        key: 'calimeroPresence',
        prosemirrorPlugins: [presencePlugin()],
      }),
    [],
  );
  const blockAttrs = useMemo(
    () =>
      createExtension({
        key: 'calimeroBlockAttrs',
        prosemirrorPlugins: [blockDecorations()],
      }),
    [],
  );
  const pasteGuard = useMemo(
    () =>
      createExtension({
        key: 'calimeroPastedBlocks',
        prosemirrorPlugins: [pastedBlocks()],
      }),
    [],
  );

  // The editor's link and paste handlers are fixed at creation; DocLinkNav keeps this current.
  const linkNavRef = useRef<EditorLinkNav>(null!);
  const addFilesRef = useRef<AddFiles | undefined>(undefined);
  addFilesRef.current = onAddFiles;
  const pasteEmbedRef = useRef<PasteEmbed | undefined>(undefined);
  pasteEmbedRef.current = pasteEmbed;

  const editor = useCreateBlockNote({
    schema,
    initialContent: initialBlocks,
    extensions: [presence, blockAttrs, pasteGuard],
    links: { onClick: (event) => openClickedLink(event, linkNavRef.current) },
    pasteHandler: ({ event, editor: target, defaultPasteHandler }) => {
      const files = [...(event.clipboardData?.files ?? [])];
      if (files.length > 0) {
        void addFilesRef.current?.(
          files,
          target.getTextCursorPosition().block.id,
        );
        return true;
      }
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (pasteEmbedRef.current?.(text)) return true;
      const link = pastedDocLink(text, linkNavRef.current);
      if (!link) return defaultPasteHandler();
      insertDocLink(target as DriveEditor, link);
      return true;
    },
  });

  useEffect(() => {
    if (editor) onEditorReady?.(editor);
  }, [editor, onEditorReady]);

  const pickFiles = useMemo<PickFiles | undefined>(
    () =>
      onAddFiles
        ? (what) => {
            const near = editor.getTextCursorPosition().block.id;
            const input = document.createElement('input');
            input.type = 'file';
            if (what !== 'file') input.accept = IMAGE_TYPES.join(',');
            input.multiple = true;
            input.onchange = () =>
              void onAddFiles([...(input.files ?? [])], near, { keepOriginal: what === 'original' });
            input.click();
          }
        : undefined,
    [onAddFiles, editor],
  );
  // Dropped files never reach BlockNote, whose handler would add any file as a block.
  const onFileDrag = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (e.type !== 'drop') return;
    e.stopPropagation();
    const near = (e.target as Element).closest?.(
      '[data-node-type="blockOuter"]',
    );
    void addFilesRef.current?.(
      [...e.dataTransfer.files],
      near?.getAttribute('data-id') ?? '',
    );
  }, []);

  const toolbarFloating = useMemo(
    () => ({
      useFloatingOptions: {
        middleware: [
          offset(({ rects }) => toolbarOffset(editor, rects.floating.height)),
          shift(),
          flip(),
        ],
      },
    }),
    [editor],
  );

  const [wordCount, setWordCount] = useState(0);
  const [charCount, setCharCount] = useState(0);
  // Bumps on every document change, local or a peer's, so section focus can look again.
  const [docRevision, setDocRevision] = useState(0);

  // True only while we are programmatically applying remote content, so
  // the resulting onChange does NOT round-trip back out as a local save.
  const applyingRemoteRef = useRef(false);
  // The serialized content the editor is known to hold (last loaded /
  // applied / emitted). Two jobs:
  //   - onChange emits a save ONLY when the document genuinely differs
  //     from this, so spurious onChange events (and the initial document)
  //     never trigger a write.
  //   - the remote-apply effect skips a no-op replace when the incoming
  //     snapshot already matches (e.g. our own save echoing back via SSE),
  //     which would otherwise reset the cursor.
  const lastContentRef = useRef<string | undefined>(undefined);

  // Prime counts + the content baseline ONCE per editor instance. Kept
  // in its own effect (deps: [editor]) - NOT folded into the onChange
  // subscription below - so that a change in `onContentChange` identity
  // can't re-run the prime and reset `lastContentRef`, which would drop
  // the baseline for an in-progress edit. CRITICAL: priming must NOT
  // emit onContentChange - the shell is mounted with an empty editor
  // while the doc loads, and emitting here would schedule a save of
  // empty content that could land after the real content arrives and
  // wipe the document.
  useEffect(() => {
    if (!editor) return;
    const text = blocksToPlainText(editor.document);
    setWordCount(countWords(text));
    setCharCount(countCharacters(text));
    lastContentRef.current = serializeBlocks(editor.document);
  }, [editor]);

  // Subscribe to content changes. Counts always refresh; the autosave
  // callback fires only for genuine local edits that move the document
  // off `lastContentRef` (so the initial prime and remote applies never
  // emit). Re-subscribes if `onContentChange` identity changes, but does
  // NOT touch `lastContentRef` (the prime effect owns the baseline).
  useEffect(() => {
    if (!editor) return;
    const handler = () => {
      const doc = editor.document;
      const text = blocksToPlainText(doc);
      setWordCount(countWords(text));
      setCharCount(countCharacters(text));
      setDocRevision((value) => value + 1);
      if (applyingRemoteRef.current) return;
      const serialized = serializeBlocks(doc);
      if (serialized === lastContentRef.current) return; // no real change
      lastContentRef.current = serialized;
      onContentChange?.(serialized);
    };
    return editor.onChange(handler);
  }, [editor, onContentChange]);

  // Apply remote / late-arriving content. The onChange that replaceBlocks
  // triggers must NOT round-trip back out as a local save. TWO independent
  // guards make this robust regardless of whether BlockNote dispatches the
  // transaction synchronously or (in some future version) asynchronously:
  //   1. `applyingRemoteRef` short-circuits onChange for the duration of
  //      the apply - covers the synchronous case and the intermediate
  //      transaction states. Cleared in `finally`, so a throw can't strand
  //      it true.
  //   2. `lastContentRef` is set to the applied content, so once the doc
  //      settles its serialization equals `lastContentRef` and onChange's
  //      equality check drops it - covers any onChange that fires AFTER
  //      the flag is cleared (i.e. an async dispatch). Belt and suspenders.
  useEffect(() => {
    if (!editor || initialContent === undefined) return;
    if (initialContent === lastContentRef.current) return;
    const blocks = parseStoredContent(initialContent);
    if (!blocks) {
      // Empty / legacy / non-JSON content. The freshly created editor is
      // already an empty document, so don't replace (which would emit a
      // spurious normalize-save); just baseline the ref so genuine edits
      // still emit.
      lastContentRef.current = serializeBlocks(editor.document);
      return;
    }
    if (serializeBlocks(editor.document) === initialContent) {
      lastContentRef.current = initialContent;
      return;
    }
    // Best-effort caret preservation across the whole-doc replace: capture
    // the cursor's block (by id + index) so a remote edit landing while you
    // are idle doesn't drop the caret to the top. replaceBlocks regenerates
    // ids from serialized JSON, so we restore by id if it survived, else by
    // the same index clamped to the new doc. (The real fix is the Yjs path,
    // which applies incremental steps and never needs this.)
    let priorBlockId: string | undefined;
    let priorIndex = -1;
    try {
      priorBlockId = editor.getTextCursorPosition()?.block?.id;
      if (priorBlockId) {
        priorIndex = editor.document.findIndex((b) => b.id === priorBlockId);
      }
    } catch {
      /* no active selection to preserve */
    }
    applyingRemoteRef.current = true;
    try {
      // Loaded content is not an edit the user made, so it is not undoable.
      editor.transact((tr) => {
        tr.setMeta('addToHistory', false);
        editor.replaceBlocks(editor.document, blocks);
      });
      lastContentRef.current = initialContent; // guard (2): equality drop
      const doc = editor.document;
      if (doc.length > 0) {
        const target =
          (priorBlockId &&
            doc.some((b) => b.id === priorBlockId) &&
            priorBlockId) ||
          (priorIndex >= 0
            ? doc[Math.min(priorIndex, doc.length - 1)]?.id
            : undefined);
        if (target) {
          try {
            editor.setTextCursorPosition(target, 'end');
          } catch {
            /* block no longer focusable - leave default caret */
          }
        }
      }
    } finally {
      applyingRemoteRef.current = false; // guard (1): cleared even on throw
    }
  }, [editor, initialContent]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sectionOf = useCallback(
    (id: string) => sectionName(editor.getBlock(id) ?? { type: 'paragraph' }),
    [editor],
  );
  const wash = useCallback(
    (id: string | null) => {
      if (editor.prosemirrorView) setSectionWash(editor.prosemirrorView, id);
    },
    [editor],
  );
  // Declared after the content effect, so the loaded blocks are in the DOM when it runs.
  const section = useSectionFocus({
    block: focusBlock,
    navKey: focusKey,
    ready: !isLoading && initialContent !== undefined,
    revision: docRevision,
    scrollRef,
    sectionOf,
    wash,
  });

  if (isLoading) {
    return (
      <div className="flex min-w-0 flex-1 items-center justify-center h-full bg-background">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-primary-ink mx-auto mb-4"></div>
          <p className="text-muted-foreground">Loading document…</p>
        </div>
      </div>
    );
  }

  return (
    <TooltipProvider>
      <div className="flex min-w-0 flex-1 flex-col h-full bg-background">
        <EditorHeader
          documentName={documentName}
          title={readOnly ? undefined : title}
          onDelete={onDelete}
          onBack={onBack}
          folderName={folderName}
          onUndo={readOnly ? undefined : onUndo}
          onRedo={readOnly ? undefined : onRedo}
          onCopyLink={onCopyLink}
          commentsOpen={commentsOpen}
          commentCount={commentCount}
          onToggleComments={onToggleComments}
          detailsOpen={detailsOpen}
          onToggleDetails={onToggleDetails}
          onArchive={onArchive}
          onUnarchive={onUnarchive}
          peers={peers}
        />

        {notice}

        {section.banner && (
          <SectionBanner
            variant={section.banner.variant}
            section={section.banner.section}
            onTop={section.goTop}
            onDismiss={section.dismiss}
          />
        )}

        <div className="flex-1 flex flex-col overflow-hidden">
          <div ref={scrollRef} className="flex-1 overflow-y-auto bg-card">
            <div
              data-testid="doc-editor"
              className="max-w-4xl mx-auto px-12 py-6 md:px-16 lg:px-24"
            >
              {tags}
              <SectionLinksContext.Provider value={sectionLinks ?? null}>
                <DocLinkHover>
                  {/* BlockNote handles primary clicks only while editable; the rest land here. */}
                  <div
                    onClick={(e) =>
                      readOnly && followDocLink(e.nativeEvent, linkNavRef.current)
                    }
                    onAuxClick={(e) =>
                      followDocLink(e.nativeEvent, linkNavRef.current)
                    }
                    onDragOverCapture={onFileDrag}
                    onDropCapture={onFileDrag}
                  >
                    <FilesContext.Provider value={filesContextId}>
                      <EmbedPagesContext.Provider value={embedPages}>
                        <ShowPlaceContext.Provider value={showPlace}>
                          <BlockNoteView
                            editor={editor}
                            editable={!readOnly}
                            theme={theme}
                            sideMenu={false}
                            linkToolbar={false}
                            slashMenu={false}
                            emojiPicker={false}
                            formattingToolbar={false}
                            filePanel={false}
                          >
                            <SideMenuController sideMenu={BlockSideMenu} />
                            <FormattingToolbarController
                              formattingToolbar={BlockFormattingToolbar}
                              floatingUIOptions={toolbarFloating}
                            />
                            <LinkToolbarController
                              linkToolbar={DocAwareLinkToolbar}
                            />
                            <DocLinkNav navRef={linkNavRef} />
                            <DocLinkPicker editor={editor} />
                            <EditorSlashMenu
                              editor={editor}
                              pickFiles={pickFiles}
                              pickEmbed={pickEmbed}
                            />
                            <EmojiPicker />
                          </BlockNoteView>
                        </ShowPlaceContext.Provider>
                      </EmbedPagesContext.Provider>
                    </FilesContext.Provider>
                  </div>
                </DocLinkHover>
              </SectionLinksContext.Provider>
            </div>
          </div>

          <EditorStatusBar
            documentName={documentName}
            wordCount={wordCount}
            charCount={charCount}
            saveStatus={saveStatus}
            lastSavedAt={lastSavedAt}
            isAppReady={isAppReady}
            isOffline={isOffline}
            readOnly={readOnly}
          />
        </div>
      </div>
    </TooltipProvider>
  );
};
