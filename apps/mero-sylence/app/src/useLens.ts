import { useCallback, useRef } from "react";
import type { Brief, Review } from "./generated/client";
import type { LensCall } from "./lib/lens";
import { useLensRun, useLensRuns } from "./LensRuns";

export { classifierOn, readWholeTranscript, type LensState } from "./LensRuns";

/**
 * A collection's interview review, as the page sees it: the run itself lives
 * in {@link LensRunsProvider}, so leaving the Results tab or the collection
 * only hides it. Grading needs a stronger model than this laptop runs, so
 * reviews use Cloud AI; tone is still read here with the emotion model.
 */
export function useLens({
  folderId,
  name,
  brief,
  calls,
  reviews,
  memberNames,
}: {
  folderId: string;
  /** The collection's name, for the workspace bar and the queue. */
  name: string;
  brief: Brief;
  calls: readonly LensCall[];
  reviews: readonly Review[];
  memberNames: readonly string[];
}) {
  const { start } = useLensRuns();
  const { state, cancel } = useLensRun(folderId);
  const latest = useRef({ name, brief, calls, reviews, memberNames });
  latest.current = { name, brief, calls, reviews, memberNames };

  const run = useCallback(
    async (force = false, only?: string) => {
      start(folderId, { ...latest.current, force, only });
    },
    [folderId, start],
  );

  return { state, run, cancel };
}
