import { ShareControls, publicViewUrl, usePublicLinks } from "@calimero-apps/share-links";
import "@calimero-apps/share-links/share-links.css";
import { useApi } from "../api/useApi";
import { readPublicLinks, setPublicLinks } from "../api/publicLinks";
import { useSignedIn } from "../api/sessionContext";
import { useToast } from "../contexts/ToastContext";
import { canvasToPngBytes } from "../utils/raster";
import styles from "./SnapshotShareDialog.module.css";

const PUBLIC_LINKS_NOTE =
  "Snapshot link copied. It opens for a week, and only while the deployer allows public file links.";

interface Props {
  ctxId: string;
  /** The flattened canvas, as it looks now. */
  render: () => HTMLCanvasElement;
  onClose: () => void;
}

/** Copy a public link to a read-only snapshot of the document, or revoke the ones you made. */
export default function SnapshotShareDialog({ ctxId, render, onClose }: Props) {
  const api = useApi();
  const { client, passkey } = useSignedIn();
  const { showToast } = useToast();
  const links = usePublicLinks(ctxId, (app) => readPublicLinks(client, app));
  const turnOn = () =>
    setPublicLinks(client, ctxId, true, passkey).then(links.reload, (e) =>
      showToast(e instanceof Error ? e.message : String(e)),
    );

  const mint = async () => {
    const { blobId } = await api.uploadBlob(await canvasToPngBytes(render()), ctxId);
    const link = await api.app(ctxId).shareSnapshot({ file: blobId });
    return publicViewUrl(api.client.nodeUrl, ctxId, "getShared", { token: link.token });
  };

  return (
    <div className="mp-overlay" onClick={onClose}>
      <div className={`mp-modal ${styles.modal}`} onClick={(e) => e.stopPropagation()}>
        <div className={styles.header}>
          <h2 className={styles.title}>Share snapshot</h2>
          <button className={styles.close} onClick={onClose} aria-label="Close">✕</button>
        </div>
        <p className={styles.hint}>
          Anyone with the link sees the document as it looks now, read-only. Later edits do not change it.
        </p>
        <ShareControls
          mint={mint}
          revoke={async () => {
            await api.app(ctxId).revokeShares({ shareId: null });
          }}
          copiedNote={PUBLIC_LINKS_NOTE}
          revokeLabel="Revoke my links"
          revokedNote="Your snapshot links are revoked."
          publicLinks={{ state: links, onTurnOn: turnOn }}
        />
      </div>
    </div>
  );
}
