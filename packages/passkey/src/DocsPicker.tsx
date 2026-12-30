import { useEffect, useRef, useState } from "react";
import {
  DOCS_PACKAGE,
  appOrigins,
  askForEmbed,
  describeError,
  devOrigins,
  dropEmbed,
  embedPending,
  type Asked,
  type EmbedOffer,
  type Target,
} from "@calimero-apps/connect";

/** What would be shown in the document now, and how it is sent there. */
export interface DocsPick {
  /** Named on the bar: "A1:D12 of Budget". */
  what: string;
  /** Sends it for the place offered; answers the name the document shows. */
  send: (offer: EmbedOffer) => Promise<string>;
}

export interface DocsPickerProps {
  target: Target | null;
  /** The organization of what is open; only what is in the document's own can be shown there. */
  org: string | null;
  /** `null` while nothing that can be shown is open or selected: `hint` says what to do. */
  pick: DocsPick | null;
  hint: string;
  /** Called once with the document's organization, for the page to go there. */
  onOffer?: (offer: EmbedOffer) => void;
  /** `import.meta.env`: a development page finds Docs in `VITE_CALIMERO_APP_ORIGINS`. */
  env?: object;
}

type Step = { at: "asking" } | { at: "nobody" } | { at: "choose"; asked: Asked<EmbedOffer> } | { at: "done" };

/**
 * The bar over an app's page while the person picks what of it a Hyperfeed Docs
 * document shows, in a tab that document opened (`captureEmbed`). Nothing in any
 * other tab.
 */
export function DocsPicker(props: DocsPickerProps) {
  const [open, setOpen] = useState(embedPending);
  if (!open) return null;
  return (
    <PickerBar
      {...props}
      onClose={() => {
        dropEmbed();
        setOpen(false);
        // Docs opened this tab, so the browser lets it close itself.
        window.close();
      }}
    />
  );
}

function PickerBar({ target, org, pick, hint, onOffer, env, onClose }: DocsPickerProps & { onClose: () => void }) {
  const [step, setStep] = useState<Step>({ at: "asking" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(false);
  const offered = useRef(onOffer);
  offered.current = onOffer;

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const dev = devOrigins((env as { VITE_CALIMERO_APP_ORIGINS?: unknown } | undefined)?.VITE_CALIMERO_APP_ORIGINS);
    const origins = appOrigins(DOCS_PACKAGE, window.location.href, target, dev);
    void askForEmbed(window.opener as Window | null, origins).then((got) => {
      setStep(got ? { at: "choose", asked: got } : { at: "nobody" });
      if (got) offered.current?.(got.offer);
    });
  }, [env, target]);

  const send = async ({ offer, done }: Asked<EmbedOffer>, { send: sendTo }: DocsPick) => {
    setBusy(true);
    setError(null);
    try {
      done({ name: await sendTo(offer) });
      setStep({ at: "done" });
      onClose();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const elsewhere = step.at === "choose" && org !== null && org !== step.asked.offer.org;
  const ready = step.at === "choose" && !elsewhere ? pick : null;
  return (
    <div className="cp-consent cp-docs-picker" role="region" aria-label="Show in Hyperfeed Docs" data-testid="docs-picker">
      <div className="cp-docs-picker__words">
        <p className="cp-docs-picker__title">
          {step.at === "choose" ? `Show in ${step.asked.offer.document || "your document"}` : "Show in Hyperfeed Docs"}
        </p>
        <p className="cp-docs-picker__text" role={step.at === "nobody" ? "alert" : "status"}>
          {step.at === "asking" && "Asking Hyperfeed Docs which document this is for…"}
          {step.at === "nobody" && "Hyperfeed Docs did not answer. Keep the document open, and add it from there again."}
          {step.at === "done" && "Added. Go back to your document."}
          {elsewhere && "This is in another organization. Open something in the document's own organization."}
          {step.at === "choose" && !elsewhere && !pick && hint}
          {ready && (
            <>
              <strong>{ready.what}</strong>. Everyone who can open the document sees it, even without access here.
            </>
          )}
        </p>
        {error && (
          <p className="cp-connect__error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="cp-docs-picker__actions">
        <button type="button" className="cp-consent__secondary" onClick={onClose} disabled={busy}>
          {step.at === "choose" ? "Cancel" : "Close"}
        </button>
        {step.at === "choose" && (
          <button
            type="button"
            className="cp-consent__primary"
            data-testid="docs-picker-confirm"
            disabled={busy || !ready}
            onClick={() => ready && void send(step.asked, ready)}
          >
            {busy ? "Adding…" : "Add to document"}
          </button>
        )}
      </div>
    </div>
  );
}
