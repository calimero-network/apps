import { useMemo, useState, type ReactNode } from "react";
import type { Workspace } from "../useWorkspace";

/**
 * A fake workspace that re-reads after each write, as the real one does once
 * the write's event arrives: `act` bumps `version`.
 */
export function Live({ workspace, children }: { workspace: Workspace; children: (ws: Workspace) => ReactNode }) {
  const [version, setVersion] = useState(0);
  const live = useMemo<Workspace>(
    () => ({
      ...workspace,
      version,
      act: async (fn) => {
        try {
          return await workspace.act(fn);
        } finally {
          setVersion((v) => v + 1);
        }
      },
    }),
    [workspace, version],
  );
  return <>{children(live)}</>;
}
