import { ShareControls } from "@calimero-apps/share-links";
import "@calimero-apps/share-links/share-links.css";
import { revokeSnapshotShares, shareSnapshot } from "../api/rpc";

const PUBLIC_LINKS_NOTE =
  "Snapshot link copied. It opens for a week, and only while the deployer allows public file links.";

interface Props {
  contextId: string;
  /** The board as PNG bytes, as it looks now. */
  renderPng: () => Uint8Array;
}

/** Copy a public link to a read-only snapshot of the board, or revoke the ones you made. */
export default function SnapshotShare({ contextId, renderPng }: Props) {
  return (
    <ShareControls
      mint={() => shareSnapshot(renderPng(), contextId)}
      revoke={() => revokeSnapshotShares(contextId)}
      copiedNote={PUBLIC_LINKS_NOTE}
      revokeLabel="Revoke my links"
      revokedNote="Your snapshot links are revoked."
    />
  );
}
