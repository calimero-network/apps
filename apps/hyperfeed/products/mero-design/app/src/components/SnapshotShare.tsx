import { ShareControls, usePublicLinks } from "@calimero-apps/share-links";
import "@calimero-apps/share-links/share-links.css";
import { readPublicLinks, setPublicLinks } from "../api/publicLinks";
import { revokeSnapshotShares, shareSnapshot } from "../api/rpc";
import { useToast } from "../contexts/ToastContext";

const PUBLIC_LINKS_NOTE =
  "Snapshot link copied. It opens for a week, and only while the deployer allows public file links.";

interface Props {
  contextId: string;
  /** The board as PNG bytes, as it looks now. */
  renderPng: () => Uint8Array;
}

/** Copy a public link to a read-only snapshot of the board, or revoke the ones you made. */
export default function SnapshotShare({ contextId, renderPng }: Props) {
  const links = usePublicLinks(contextId, readPublicLinks);
  const { showToast } = useToast();
  const turnOn = () =>
    setPublicLinks(contextId, true).then(links.reload, (e) => showToast(e instanceof Error ? e.message : String(e)));

  return (
    <ShareControls
      mint={() => shareSnapshot(renderPng(), contextId)}
      revoke={() => revokeSnapshotShares(contextId)}
      copiedNote={PUBLIC_LINKS_NOTE}
      revokeLabel="Revoke my links"
      revokedNote="Your snapshot links are revoked."
      publicLinks={{ state: links, onTurnOn: turnOn }}
    />
  );
}
