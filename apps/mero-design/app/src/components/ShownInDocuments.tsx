import { useState } from "react";
import { DESIGN_PACKAGE, shownLink } from "@calimero-apps/connect";
import { useToast } from "../contexts/ToastContext";
import type { BoardEmbeds } from "../hooks/useBoardEmbeds";
import { extractErrorMessage } from "../utils/errorMessage";
import { nodeBasename } from "../utils/servedByNode";
import styles from "./Toolbar.module.css";

const COPY_NOTE =
  "Anyone in this organization with the link can show the board in a document, and everyone who can open that document sees it.";

interface Props extends Pick<BoardEmbeds, "embeds" | "stop" | "links" | "makeLink" | "revokeLink"> {
  board: string;
  me: string | null;
  /** Whether this account owns the board, and so may revoke anyone's link. */
  owned: boolean;
  /** The board is empty: there is nothing to show. */
  nothing: boolean;
  nameOf: (account: string) => string;
}

/** Copying a link that shows this board in a document, and each way to take it back. */
export default function ShownInDocuments({ board, me, owned, nothing, nameOf, embeds, stop, links, makeLink, revokeLink }: Props) {
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);
  const run = (task: () => Promise<void>, failed: string) => {
    setBusy(true);
    task()
      .catch((e: unknown) => showToast(extractErrorMessage(e, failed), "error"))
      .finally(() => setBusy(false));
  };
  const copy = async () => {
    const ticket = await makeLink();
    const page = window.location.origin + nodeBasename();
    await navigator.clipboard.writeText(shownLink(page, DESIGN_PACKAGE, { app: board, item: "", ticket }));
    showToast("Link copied. Paste it on an empty line of a Hyperfeed Docs document.", "success");
  };
  return (
    <>
      <div className={styles.optionsDivider} />
      <p className={styles.optionsGroupLabel}>Shown in documents</p>
      <button
        className={styles.optionsItem}
        disabled={busy || nothing}
        onClick={() => run(copy, "Could not copy the link.")}
        data-testid="copy-embed-link"
      >
        Copy link for a document
        <span className={styles.optionsHint}>{nothing ? "This board is empty" : COPY_NOTE}</span>
      </button>
      {links
        .filter((l) => owned || l.by === me)
        .map((l) => (
          <button
            key={l.id}
            className={styles.optionsItem}
            disabled={busy}
            onClick={() => run(() => revokeLink(l.id), "Could not revoke the link.")}
            data-testid="revoke-embed-link"
          >
            {l.by === me ? "Revoke my link" : `Revoke the link of ${nameOf(l.by)}`}
            <span className={styles.optionsHint}>Documents it was used in stop showing this board</span>
          </button>
        ))}
      {embeds.map((e) => (
        <button
          key={e.id}
          className={styles.optionsItem}
          disabled={busy}
          onClick={() => run(() => stop(e.id), "Could not stop showing the board there.")}
          data-testid="stop-embed"
        >
          Stop showing in {e.document || "a document"}
          <span className={styles.optionsHint}>Everyone who can open it sees this board</span>
        </button>
      ))}
    </>
  );
}
