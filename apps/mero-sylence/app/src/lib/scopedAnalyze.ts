/**
 * `analyzeWithAi` for one section (`only`), on workspaces of any age.
 *
 * The page is served at the newest release, but each workspace keeps the contract
 * it was created or last updated with. A contract from before `only` refuses the
 * field (`BadArgs`: "unknown field `only`"); there, the call is sent again without
 * it, and that contract runs every section at once, as it always did. The answer
 * says which happened, so a caller waits for what the contract will really send.
 * Which workspaces refused is remembered (by client) until the page reloads.
 */
import type { AnalyzeWithAiArgs } from "../generated/client";
import type { Workspace } from "../useWorkspace";

/** The sections `analyzeWithAi` can run alone. */
export type AnalyzeSection = "summary" | "actions" | "people";

/** Workspaces (their clients) whose contract has no `only`. */
const noOnly = new WeakSet<object>();

/** The contract refused `only` as a field it does not know: a contract from before it. */
export function refusesOnly(e: unknown): boolean {
  if (!e || typeof e !== "object") return false;
  const { appCode, code, message, fields } = e as { appCode?: unknown; code?: unknown; message?: unknown; fields?: unknown };
  const text = [typeof message === "string" ? message : "", fields ? JSON.stringify(fields) : ""].join(" ");
  const badArgs = appCode === "BadArgs" || code === "BadArgs" || /BadArgs/.test(text);
  return badArgs && /unknown field `?only`?/i.test(text);
}

/** What one scoped `analyzeWithAi` did: how many requests it queued, and whether the contract ran `only` alone. */
export interface ScopedAnalyze {
  queued: number;
  /** `false`: an older contract ran every section (summary, action items and people). */
  scoped: boolean;
}

/**
 * Calls `analyzeWithAi` with `only` when the workspace's contract takes it; else
 * without, once (the contract then writes every section). Any other error is thrown.
 */
export async function analyzeSection(
  act: Workspace["act"],
  args: Omit<AnalyzeWithAiArgs, "only"> & { only: AnalyzeSection },
): Promise<ScopedAnalyze> {
  return act(async (c) => {
    if (!noOnly.has(c)) {
      try {
        return { queued: await c.analyzeWithAi(args), scoped: true };
      } catch (e) {
        if (!refusesOnly(e)) throw e;
        noOnly.add(c);
      }
    }
    const { only: _only, ...every } = args;
    return { queued: await c.analyzeWithAi(every), scoped: false };
  });
}
