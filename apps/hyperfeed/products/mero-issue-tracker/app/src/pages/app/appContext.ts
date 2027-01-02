import type { FeedApp } from '../../feed';
import { useOutletContext } from 'react-router-dom';
import type { UseIssuesReturn } from '../../hooks/useItems';
import type { UseWorkspaceReturn } from '../../hooks/useWorkspace';
import type { UseAliasesReturn } from '../../hooks/useAliases';

export interface Filters {
  status: string;
  kind: string;
  priority: string;
  assignee: string;
  label: string;
}

/** Everything the routed tracker views read, passed down via <Outlet context>. */
export interface AppCtx {
  /** Sending what needs you to your Hyperfeed feed (`feed.ts`). */
  feedApp?: FeedApp;
  data: UseIssuesReturn;
  currentUser: string;
  members: string[];
  aliases: UseAliasesReturn;
  filters: Filters;
  /** True when the `?assignee=me` view is active (filters by current user). */
  myIssues: boolean;
  /** The open project's link (a repository, a website, a document), or '' when it has none. */
  link: string;
  /** Free-text search query (client-side only, composed with `filters`). */
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  setFilter: (patch: Partial<Filters>) => void;
  clearFilters: () => void;
  openNewIssue: () => void;
  openInvite: () => void;
  ws: UseWorkspaceReturn;
}

export function useAppCtx(): AppCtx {
  return useOutletContext<AppCtx>();
}
