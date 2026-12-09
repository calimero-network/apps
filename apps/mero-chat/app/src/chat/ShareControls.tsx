import { useState } from "react";
import { styled } from "styled-components";
import { getContextIdentity } from "../api/calimero";
import { revokeFileShares, shareFile } from "../api/blobs";
import { useMyChannelRole } from "../hooks/useMyChannelRole";

const PUBLIC_LINKS_NOTE =
  "Link copied. It works only while the deployer allows public file links; otherwise it answers 404.";

const Row = styled.div`
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
`;

const TextButton = styled.button<{ $danger?: boolean }>`
  border: none;
  background: none;
  cursor: pointer;
  padding: 0;
  font-size: 12px;
  color: ${({ $danger }) => ($danger ? "var(--glass-bad-ink)" : "var(--glass-accent)")};
`;

const Note = styled.span<{ $bad?: boolean }>`
  flex-basis: 100%;
  font-size: 11px;
  color: ${({ $bad }) => ($bad ? "var(--glass-bad-ink)" : "var(--glass-muted)")};
`;

type Outcome = { kind: "ok" | "error"; text: string } | null;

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
  const [outcome, setOutcome] = useState<Outcome>(null);
  const admin =
    useMyChannelRole(contextId, getContextIdentity() ?? undefined) === "Admin";
  const revokeLabel = admin ? "Revoke all links" : "Withdraw my links";

  const run = async (work: () => Promise<string>) => {
    try {
      setOutcome({ kind: "ok", text: await work() });
    } catch (e) {
      setOutcome({
        kind: "error",
        text: e instanceof Error ? e.message : String(e),
      });
    }
  };

  const copy = () =>
    run(async () => {
      const { url } = await shareFile(blobId, contextId);
      await navigator.clipboard.writeText(url);
      return PUBLIC_LINKS_NOTE;
    });

  const revoke = () =>
    run(async () => {
      await revokeFileShares(blobId, contextId);
      return admin
        ? "All links to this file revoked."
        : "Your links to this file withdrawn.";
    });

  return (
    <Row onClick={(e) => e.stopPropagation()}>
      <TextButton
        type="button"
        aria-label="Copy share link"
        title="Copy share link"
        onClick={copy}
      >
        {compact ? "Link" : "Copy share link"}
      </TextButton>
      <TextButton
        type="button"
        $danger
        aria-label={revokeLabel}
        title={revokeLabel}
        onClick={revoke}
      >
        {revokeLabel}
      </TextButton>
      {outcome && (
        <Note
          $bad={outcome.kind === "error"}
          role={outcome.kind === "error" ? "alert" : "status"}
        >
          {outcome.text}
        </Note>
      )}
    </Row>
  );
}
