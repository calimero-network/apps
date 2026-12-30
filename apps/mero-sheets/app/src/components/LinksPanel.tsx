/**
 * LinksPanel — ranges this workbook pushes to other workbooks in the
 * workspace, and sheets pushed here from them. A link arrives as a read-only
 * sheet the other workbook's formulas can use, and is pushed again whenever a
 * cell on its sheet changes. Also the copied links that show ranges in documents.
 */
import React, { useEffect, useState } from 'react';
import styled from 'styled-components';
import { C } from '../theme';
import { closeButton, overlay, sheetHeader, sideSheet } from './glass';

/** `canStop`: whoever linked it, or an owner, may stop it. */
export interface LinkOut { id: string; name: string; where: string | null; target: string; canStop: boolean }
export interface LinkIn { sheetId: string; name: string; from: string }

/** A copied link that shows a range in documents. `canRevoke`: whoever copied it, or an owner. */
export interface CopiedLink { id: string; name: string; where: string | null; by: string; canRevoke: boolean }

/** What copying a link allows, said wherever one is copied. */
export const COPY_LINK_NOTE = 'Anyone in this organization with the link can show it in a document, and everyone who can open that document sees it.';

export default function LinksPanel({
  selection, shown, workbooks, outgoing, incoming, copied, canEdit, onPublish, onPush, onUnpublish, onUnlink, onCopyLink, onRevoke, onClose,
}: {
  selection: string | null;
  /** What a copied link would show; none when nothing here can be. */
  shown: string | null;
  /** Other workbooks in the workspace. */
  workbooks: { contextId: string; name: string }[];
  outgoing: LinkOut[];
  incoming: LinkIn[];
  copied: CopiedLink[];
  canEdit: boolean;
  onPublish: (target: string, name: string) => Promise<void>;
  onPush: (id: string) => Promise<void>;
  onUnpublish: (id: string) => Promise<void>;
  onUnlink: (sheetId: string) => Promise<void>;
  onCopyLink: () => Promise<void>;
  onRevoke: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const [target, setTarget] = useState(workbooks[0]?.contextId ?? '');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = async (fn: () => Promise<void>, done?: string) => {
    setBusy(true);
    setNote(null);
    try { await fn(); if (done) setNote(done); } catch (err) { setNote(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };

  return (
    <Overlay onClick={onClose} role="presentation">
      <Panel role="dialog" aria-modal="true" aria-label="Links" onClick={(e) => e.stopPropagation()}>
        <Header>
          <span className="title">Links</span>
          <CloseBtn onClick={onClose} aria-label="Close links">×</CloseBtn>
        </Header>
        {canEdit && (
          <Form>
            <p>
              {selection ? <>Send <code>{selection}</code> to another workbook, where it appears as a read-only sheet that stays up to date.</> : 'Select a range to link.'}
            </p>
            {workbooks.length === 0 ? (
              <p className="muted">There is no other workbook in this workspace yet.</p>
            ) : (
              <>
                <div className="row">
                  <select aria-label="Workbook" value={target} onChange={(e) => setTarget(e.target.value)} data-testid="field-link-target">
                    {workbooks.map((w) => <option key={w.contextId} value={w.contextId}>{w.name}</option>)}
                  </select>
                  <input aria-label="Sheet name there" placeholder="Sheet name there" maxLength={50} value={name}
                    onChange={(e) => setName(e.target.value)} data-testid="field-link-name" />
                </div>
                <button type="button" disabled={!selection || !name.trim() || !target || busy} data-testid="action-publish"
                  onClick={() => void run(async () => { await onPublish(target, name.trim()); setName(''); }, 'Linked. It appears in that workbook now, and follows this range as you edit it.')}>
                  Link
                </button>
              </>
            )}
          </Form>
        )}
        {canEdit && shown && (
          <Form>
            <p>Show <code>{shown}</code> in a Hyperfeed Docs document: copy a link and paste it there. {COPY_LINK_NOTE}</p>
            <button type="button" disabled={busy} data-testid="action-copy-link"
              onClick={() => void run(onCopyLink, 'Link copied. Paste it on an empty line of a document.')}>
              Copy link
            </button>
          </Form>
        )}
        {note && <Note role="status">{note}</Note>}
        <Body>
          <h4>From this workbook</h4>
          {outgoing.length === 0 && <Empty>No links yet.</Empty>}
          {outgoing.map((l) => (
            <Item key={l.id} data-testid="item-Publication">
              <div><strong>{l.name}</strong> → {l.target}</div>
              <div className="meta">{l.where ?? '(range removed)'}</div>
              {canEdit && (
                <div className="actions">
                  <button type="button" disabled={busy} onClick={() => void run(() => onPush(l.id), 'Pushed.')}>Push now</button>
                  {l.canStop && (
                    <button type="button" disabled={busy} onClick={() => void run(() => onUnpublish(l.id))}>Stop</button>
                  )}
                </div>
              )}
            </Item>
          ))}
          {copied.length > 0 && <h4>Copied links</h4>}
          {copied.map((l) => (
            <Item key={l.id} data-testid="item-EmbedLink">
              <div><strong>{l.name}</strong> copied by {l.by}</div>
              <div className="meta">{l.where ?? '(range removed)'}</div>
              {l.canRevoke && (
                <div className="actions">
                  <button type="button" disabled={busy}
                    onClick={() => void run(() => onRevoke(l.id), 'Revoked. The documents it was used in no longer show it.')}>Revoke</button>
                </div>
              )}
            </Item>
          ))}
          <h4>Into this workbook</h4>
          {incoming.length === 0 && <Empty>No linked sheets.</Empty>}
          {incoming.map((l) => (
            <Item key={l.sheetId} data-testid="item-Link">
              <div><strong>{l.name}</strong> ← {l.from}</div>
              {canEdit && (
                <div className="actions">
                  <button type="button" disabled={busy} onClick={() => void run(() => onUnlink(l.sheetId))}>Remove</button>
                </div>
              )}
            </Item>
          ))}
        </Body>
      </Panel>
    </Overlay>
  );
}

const Overlay = styled.div`
  ${overlay}
  z-index: 200;
  display: flex; justify-content: flex-end;
`;
const Panel = styled.div`
  ${sideSheet}
  --sheet-w: 440px;
`;
const Header = styled.div`
  ${sheetHeader}
`;
const CloseBtn = styled.button`
  ${closeButton}
`;
const Form = styled.div`
  padding: 12px 18px; border-bottom: 1px solid ${C.line};
  p { margin: 0 0 8px; font-size: 12.5px; color: ${C.muted}; line-height: 1.45; }
  .muted { color: ${C.mutedSoft}; }
  code { font-family: ui-monospace, 'SF Mono', Menlo, monospace; color: ${C.greenDeep}; }
  .row { display: flex; gap: 8px; margin-bottom: 8px; }
  select, input { flex: 1; min-width: 0; padding: 7px 9px; font-size: 13px; color: ${C.ink}; background: var(--glass-sunken); border: 1px solid var(--glass-line); border-radius: 8px; }
  button { padding: 7px 16px; font-size: 13px; font-weight: 600; border-radius: var(--glass-radius-control); cursor: pointer; color: var(--glass-on-primary); background: var(--glass-primary); border: none; }
  button:disabled { opacity: 0.5; cursor: default; }
`;
const Note = styled.p`margin: 0; padding: 8px 18px; font-size: 12.5px; color: ${C.muted}; border-bottom: 1px solid ${C.line};`;
const Body = styled.div`
  flex: 1; overflow-y: auto; padding: 4px 18px 24px;
  h4 { margin: 16px 0 6px; font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.05em; color: ${C.mutedSoft}; }
`;
const Empty = styled.p`margin: 6px 0; font-size: 13px; color: ${C.muted};`;
const Item = styled.div`
  padding: 8px 0; border-bottom: 1px solid ${C.line}; font-size: 13px; color: ${C.ink};
  .meta { font-size: 11.5px; color: ${C.mutedSoft}; font-family: ui-monospace, 'SF Mono', Menlo, monospace; }
  .actions { display: flex; gap: 12px; margin-top: 4px; }
  .actions button { font-size: 12px; color: ${C.greenDeep}; background: none; border: none; cursor: pointer; padding: 0; }
`;
