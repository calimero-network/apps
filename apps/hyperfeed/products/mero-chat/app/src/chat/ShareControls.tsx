import { useContext } from "react";
import { ShareControls as SharedControls, usePublicLinks } from "@calimero-apps/share-links";
import "@calimero-apps/share-links/share-links.css";
import { revokeFileShares, shareFile } from "../api/blobs";
import { readPublicLinks, setPublicLinks } from "../api/publicLinks";
import { useToast } from "../contexts/ToastContext";
import { ChannelRoleContext } from "./ChannelRoleContext";

const PUBLIC_LINKS_NOTE =
  "Link copied. It works only while the deployer allows public file links; otherwise it answers 404.";

interface ShareControlsProps {
  blobId: string;
  contextId: string;
  compact?: boolean;
}

export default function ShareControls({
  blobId,
  contextId,
  compact = false,
}: ShareControlsProps) {
  const role = useContext(ChannelRoleContext);
  const admin = role === "Admin";
  const links = usePublicLinks(contextId, readPublicLinks);
  const { addToast } = useToast();
  const turnOn = () =>
    setPublicLinks(contextId, true).then(links.reload, (e) =>
      addToast({
        title: "Public links",
        message: e instanceof Error ? e.message : String(e),
        type: "channel",
        duration: 6000,
      }),
    );

  return (
    <SharedControls
      mint={async () => (await shareFile(blobId, contextId)).url}
      revoke={() => revokeFileShares(blobId, contextId)}
      copiedNote={PUBLIC_LINKS_NOTE}
      revokeLabel={admin ? "Revoke all links" : "Withdraw my links"}
      revokedNote={
        admin
          ? "All links to this file revoked."
          : "Your links to this file withdrawn."
      }
      revokeDisabled={role === null}
      compact={compact}
      publicLinks={{ state: links, onTurnOn: turnOn, place: "conversation" }}
    />
  );
}
