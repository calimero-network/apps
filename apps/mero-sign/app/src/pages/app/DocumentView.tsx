import { useEffect, useState } from 'react';
import { CheckCircle2, Clock } from 'lucide-react';

import type { ClientApi, Document as DocumentRow } from '../../api/clientApi';
import { PermissionLevel } from '../../api/clientApi';
import PDFViewer from '../../components/PDFViewer';
import type { DocumentSignature, SignerChange } from '../../lib/meroSign';
import {
  participantName,
  rankOf,
  shortId,
  type RosterEntry,
} from '../../lib/participants';
import { pdfService } from '../../services/pdfService';
import { useOpenDocument } from '../../lib/useOpenDocument';
import styles from './AgreementPage.module.css';

interface DocumentViewProps {
  api: ClientApi;
  contextId: string;
  doc: DocumentRow;
  roster: RosterEntry[];
  selfAccountId: string;
  nameOf: (account: string) => string | undefined;
  onClose: () => void;
  /** A signature was saved, or who signs changed: the list is stale. */
  onChanged: () => void;
}

/** One document over the agreement: its pages, and who signs it. */
export function DocumentView({
  api,
  contextId,
  doc,
  roster,
  selfAccountId,
  nameOf,
  onClose,
  onChanged,
}: DocumentViewProps) {
  const personName = (id: string) => participantName(id, nameOf);
  const open = useOpenDocument(api, contextId, doc, personName);
  const [showOriginal, setShowOriginal] = useState(false);

  // ⚠️ A SECOND WAY OUT, that does not depend on the viewer rendering one.
  // `PDFViewer` early-returns for loading, error and no-file; Escape and a
  // backdrop click are the escapes that cannot be forgotten by a future branch.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const me = roster.find((p) => p.id === selfAccountId);
  const maySign = !!me && rankOf(me.level) >= rankOf(PermissionLevel.Sign);
  const canSign =
    maySign &&
    open.verified &&
    doc.status !== 'FullySigned' &&
    !doc.signedBy.includes(selfAccountId);
  const mayChoose =
    maySign &&
    (me.level === PermissionLevel.Admin || doc.uploadedBy === selfAccountId);
  const { original } = open;
  const shown = (!showOriginal && open.signed) || original;

  return (
    <div
      className={styles.viewerScrim}
      onClick={onClose}
      data-testid="document-backdrop"
    >
      <div
        className={styles.viewerPanel}
        role="dialog"
        aria-modal="true"
        aria-label={doc.name}
        // Clicks inside the panel are not a click on the backdrop.
        onClick={(e) => e.stopPropagation()}
      >
        {/* ⚠️ THE VIEWER IS NOT MOUNTED UNTIL THERE ARE BYTES. `PDFViewer`
            renders "No PDF selected. Please upload a PDF to get started." for
            a null `file`, which would flash on every open and sit under the
            real error after a failure. */}
        {open.error ? (
          <div className={styles.viewerState}>
            <p className={styles.error} data-testid="document-error">
              {open.error}
            </p>
            <button className={styles.btnGhost} onClick={onClose}>
              Close
            </button>
          </div>
        ) : !original || !shown ? (
          <div className={styles.viewerState}>
            <span className={styles.spinnerLarge} />
            <p className={styles.empty} data-testid="document-loading">
              Loading {doc.name}…
            </p>
          </div>
        ) : (
          <>
            {open.warning && (
              <p
                className={`${styles.error} ${styles.integrity}`}
                data-testid="integrity-warning"
              >
                {open.warning}
              </p>
            )}
            <div className={styles.viewerBody}>
              <div className={styles.viewerMain}>
                <PDFViewer
                  file={shown}
                  onClose={onClose}
                  title={doc.name}
                  showClose
                  maxHeight="100%"
                  contextId={contextId}
                  documentId={doc.id}
                  documentHash={doc.hash}
                  canSign={canSign}
                  onDownloadOriginal={() =>
                    pdfService.downloadPDF(original, doc.name)
                  }
                  onDownloadSigned={
                    open.signed
                      ? async () =>
                          pdfService.downloadPDF(
                            await open.copyToKeep({
                              name: doc.name,
                              hash: doc.hash,
                              requiredSigners: doc.requiredSigners,
                              changes: open.changes,
                              nameOf,
                            }),
                            `signed-${doc.name}`,
                          )
                      : undefined
                  }
                  onDocumentSaved={onChanged}
                />
              </div>
              <Signers
                api={api}
                contextId={contextId}
                doc={doc}
                signatures={open.signatures}
                changes={open.changes}
                roster={mayChoose ? roster : null}
                personName={personName}
                original={
                  open.signed
                    ? { shown: showOriginal, show: setShowOriginal }
                    : null
                }
                onChanged={onChanged}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface SignersProps {
  api: ClientApi;
  contextId: string;
  doc: DocumentRow;
  signatures: DocumentSignature[];
  changes: SignerChange[];
  /** The agreement's people, for a reader who may choose the signers. */
  roster: RosterEntry[] | null;
  personName: (id: string) => string;
  /** Whether the pages show the file without signatures, once it has some. */
  original: { shown: boolean; show: (original: boolean) => void } | null;
  onChanged: () => void;
}

const when = (ms: number) => new Date(ms).toLocaleString();

/** Who signs a document, who has, and what file they signed. */
function Signers({
  api,
  contextId,
  doc,
  signatures,
  changes,
  roster,
  personName,
  original,
  onChanged,
}: SignersProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = doc.requiredSigners.filter(
    (id) => !doc.signedBy.includes(id),
  );
  const addable = (roster ?? []).filter(
    (p) =>
      rankOf(p.level) >= rankOf(PermissionLevel.Sign) &&
      !doc.requiredSigners.includes(p.id),
  );

  const change = async (
    method: 'addSigner' | 'removeSigner',
    account: string,
  ) => {
    setBusy(true);
    setError(null);
    const res = await api[method](contextId, doc.id, account);
    setBusy(false);
    if (res.error) setError(res.error.message);
    else onChanged();
  };

  return (
    <details
      className={styles.signers}
      open={window.innerWidth > 900}
      data-testid="signers"
    >
      <summary className={styles.signersTitle}>
        Signed by {doc.requiredSigners.length - waiting.length} of{' '}
        {doc.requiredSigners.length}
      </summary>
      {original && (
        <label className={styles.signersToggle}>
          <input
            type="checkbox"
            checked={original.shown}
            onChange={(e) => original.show(e.target.checked)}
            data-testid="show-original"
          />
          Show the original, without signatures
        </label>
      )}
      <ul className={styles.signerList}>
        {signatures.map((s) => (
          <li key={s.signer} data-testid="signature-row">
            <CheckCircle2 size={16} className={styles.signerDone} />
            <span>
              <strong>{personName(s.signer)}</strong>
              {personName(s.signer) !== shortId(s.signer) && (
                <span className={styles.signerSub} title={s.signer}>
                  {shortId(s.signer)}
                </span>
              )}
              <span className={styles.signerSub}>
                Signed {when(s.signed_at)}
              </span>
              {!doc.requiredSigners.includes(s.signer) && (
                <span className={styles.signerSub}>
                  Not one of the required signers
                </span>
              )}
            </span>
          </li>
        ))}
        {waiting.map((id) => (
          <li key={id} data-testid="waiting-row">
            <Clock size={16} />
            <span>
              <strong>{personName(id)}</strong>
              <span className={styles.signerSub}>Has not signed yet</span>
            </span>
            {roster && doc.requiredSigners.length > 1 && (
              <button
                className={`${styles.smallBtn} ${styles.smallBtnDanger}`}
                disabled={busy}
                onClick={() => void change('removeSigner', id)}
              >
                Remove
              </button>
            )}
          </li>
        ))}
      </ul>
      {addable.length > 0 && (
        <select
          className={`${styles.input} ${styles.signerAdd}`}
          value=""
          disabled={busy}
          aria-label="Ask someone else to sign"
          onChange={(e) => void change('addSigner', e.target.value)}
          data-testid="add-signer"
        >
          <option value="">Ask someone else to sign…</option>
          {addable.map((p) => (
            <option key={p.id} value={p.id}>
              {personName(p.id)}
            </option>
          ))}
        </select>
      )}
      {error && <p className={styles.error}>{error}</p>}
      {changes.length > 0 && (
        <>
          <h3 className={styles.signersHead}>Changes to who signs</h3>
          <ul className={styles.signerNotes}>
            {changes.map((c, i) => (
              <li key={i}>
                {personName(c.changed_by)} {c.added ? 'added' : 'removed'}{' '}
                {personName(c.user_id)}, {when(c.changed_at)}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3 className={styles.signersHead}>Document fingerprint</h3>
      <p className={styles.signerNotes}>
        Everyone signs the file as it was uploaded. Its SHA-256:
        <code className={styles.fingerprint}>{doc.hash}</code>
      </p>
    </details>
  );
}
