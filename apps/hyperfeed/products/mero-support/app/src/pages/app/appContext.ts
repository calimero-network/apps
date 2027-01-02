import { useOutletContext } from 'react-router-dom';
import type { UseWorkspaceReturn } from '../../hooks/useWorkspace';
import type { DevAccount } from '../../shared/backend';

/** What the console's pages get from the frame around them. */
export interface AppCtx {
  openNewTicket: () => void;
  /** The help desk's organization, desks and agents (a cluster); `null` on the devserver. */
  workspace: UseWorkspaceReturn | null;
  /** The devserver's development accounts; `null` on a cluster. */
  devAccounts: DevAccount[] | null;
  /** Opens the invite dialog (a cluster). */
  openInvite: (() => void) | null;
}

export function useAppCtx(): AppCtx {
  return useOutletContext<AppCtx>();
}
