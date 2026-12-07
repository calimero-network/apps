import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ModelDownloadDialog } from "./ModelDownloadDialog";
import { modelToDownload, type ModelToDownload } from "./lib/modelDownloads";
import { missingModels } from "./lib/storedModels";

/** Which of the repos still need downloading; a test passes its own. */
export type MissingModels = (repos: readonly string[]) => Promise<string[]>;

export interface ModelConsent {
  /**
   * Resolves true when every model in `repos` is in this browser already (no
   * dialog), or once the person approves downloading the rest; false on Cancel.
   */
  confirm: (repos: readonly string[]) => Promise<boolean>;
  /** The dialog, rendered by the component that asks. */
  dialog: ReactNode;
}

/** Asks before a model download: see {@link ModelDownloadDialog}. */
export function useModelConsent(missing: MissingModels = missingModels): ModelConsent {
  const [asking, setAsking] = useState<readonly ModelToDownload[] | null>(null);
  const answer = useRef<((ok: boolean) => void) | null>(null);
  const check = useRef(missing);
  check.current = missing;

  const settle = useCallback((ok: boolean) => {
    const resolve = answer.current;
    answer.current = null;
    setAsking(null);
    resolve?.(ok);
  }, []);

  // Unmounted while asking: nothing starts.
  useEffect(() => () => answer.current?.(false), []);

  const confirm = useCallback(async (repos: readonly string[]) => {
    const need = await check.current(repos).catch(() => [...repos]);
    if (!need.length) return true;
    answer.current?.(false);
    return new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setAsking(need.map(modelToDownload));
    });
  }, []);

  const dialog = <ModelDownloadDialog open={asking !== null} models={asking ?? []} onCancel={() => settle(false)} onConfirm={() => settle(true)} />;
  return { confirm, dialog };
}
