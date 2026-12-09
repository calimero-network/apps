import { useState } from "react";
import { styled } from "styled-components";
import { revokeAllShares } from "../api/blobs";
import type { Role } from "../api/clientApi";

const Row = styled.div`
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 2px 12px;
  font-size: 11px;
`;

const TextButton = styled.button`
  border: none;
  background: none;
  cursor: pointer;
  padding: 0;
  font-size: 11px;
  color: var(--glass-bad-ink);
`;

const Note = styled.span<{ $bad?: boolean }>`
  color: ${({ $bad }) => ($bad ? "var(--glass-bad-ink)" : "var(--glass-muted)")};
`;

type Outcome = { kind: "ok" | "error"; text: string } | null;

/** Admins' fallback for a member removed from the org, which the app gets no hook for. */
export default function RevokeAllLinks({
  contextId,
  role,
}: {
  contextId: string;
  role: Role;
}) {
  const [outcome, setOutcome] = useState<Outcome>(null);
  if (role !== "Admin") return null;

  const revoke = async () => {
    try {
      await revokeAllShares(contextId);
      setOutcome({ kind: "ok", text: "All share links revoked." });
    } catch (e) {
      setOutcome({
        kind: "error",
        text: e instanceof Error ? e.message : String(e),
      });
    }
  };

  return (
    <Row>
      {outcome && (
        <Note
          $bad={outcome.kind === "error"}
          role={outcome.kind === "error" ? "alert" : "status"}
        >
          {outcome.text}
        </Note>
      )}
      <TextButton
        type="button"
        aria-label="Revoke all links"
        title="Revoke every share link of this conversation"
        onClick={revoke}
      >
        Revoke all links
      </TextButton>
    </Row>
  );
}
