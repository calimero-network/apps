import { useState } from "react";
import type { Embed } from "../generated/client";
import { useToast } from "../contexts/ToastContext";
import { extractErrorMessage } from "../utils/errorMessage";
import styles from "./Toolbar.module.css";

/** The documents that show this board, each with the way to stop it. */
export default function ShownInDocuments({ embeds, onStop }: { embeds: Embed[]; onStop: (id: string) => Promise<void> }) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const stop = (id: string) => {
    setBusy(true);
    onStop(id)
      .catch((e: unknown) => showToast(extractErrorMessage(e, "Could not stop showing the board there."), "error"))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <div className={styles.optionsDivider} />
      <p className={styles.optionsGroupLabel}>Shown in documents</p>
      {embeds.map((e) => (
        <button key={e.id} className={styles.optionsItem} disabled={busy} onClick={() => stop(e.id)} data-testid="stop-embed">
          Stop showing in {e.document || "a document"}
          <span className={styles.optionsHint}>Everyone who can open it sees this board</span>
        </button>
      ))}
    </>
  );
}
