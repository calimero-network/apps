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
  type EmbedAnswer,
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
  /** What `pick` is, as `placeKey` writes it, once the page has gone to the place its address names. */
  place?: string | null;
  /** Why what the address names can't be shown, once that is known. */
  refusal?: string | null;
  /** Called once with the document's organization, for the page to go there. */
  onOffer?: (offer: EmbedOffer) => void;
  /** `import.meta.env`: a development page finds Docs in `VITE_CALIMERO_APP_ORIGINS`. */
  env?: object;
}

/** How long the page may take to open what a pasted address names, once signed in. */
export const PLACE_MS = 60_000;
const ELSEWHERE = "It is in another organization, so it can't be shown here.";
const OPENING = "Opening what the document asks for…";
const TOO_SLOW = "It took too long to open.";

type Step = { at: "asking" } | { at: "nobody" } | { at: "choose"; asked: Asked<EmbedOffer> } | { at: "done" };

/**
 * The bar over an app's page while the person picks what of it a Hyperfeed Docs
 * document shows, in a tab that document opened (`captureEmbed`). Nothing in any
 * other tab.
 *
 * When the document offers the very place its address named (`offer.at`), the
 * person already chose it by pasting that address: it is sent as soon as the
 * page has it open, and the tab closes. An address alone never does this. It
 * takes an offer, which only a page of Docs' that opened this tab can make. An
 * address someone else left in the document (`offer.ask`) is asked about first.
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

function PickerBar({ target, org, pick, hint, place = null, refusal = null, onOffer, env, onClose }: DocsPickerProps & { onClose: () => void }) {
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

  const named = step.at === "choose" ? step.asked.offer.at : undefined;
  const pasted = step.at === "choose" && named !== undefined && !step.asked.offer.ask ? step.asked : null;
  const answered = useRef(false);
  const once = () => !answered.current && (answered.current = true);
  const answer = (to: Asked<EmbedOffer>, said: EmbedAnswer) => {
    to.done(said);
    onClose();
  };
  useEffect(() => {
    if (!pasted) return;
    const refused = refusal ?? (org !== null && org !== pasted.offer.org ? ELSEWHERE : null);
    if (refused) {
      if (once()) answer(pasted, { failed: refused });
    } else if (pick && org !== null && place === pasted.offer.at && once()) {
      pick.send(pasted.offer).then(
        (name) => answer(pasted, { name }),
        (e: unknown) => answer(pasted, { failed: describeError(e) }),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest only answers and closes the tab
  }, [pasted, org, pick, place, refusal]);
  useEffect(() => {
    if (!pasted) return;
    const late = setTimeout(() => once() && answer(pasted, { failed: TOO_SLOW }), PLACE_MS);
    return () => clearTimeout(late);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- likewise
  }, [pasted]);

  const elsewhere = !pasted && step.at === "choose" && org !== null && org !== step.asked.offer.org;
  // Asked about one place: nothing else the page has open is sent for it.
  const there = named === undefined || place === named;
  const ready = step.at === "choose" && !pasted && !elsewhere && there ? pick : null;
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
          {pasted && "Getting what you pasted. This closes by itself."}
          {step.at === "choose" && !pasted && !elsewhere && !ready && (named === undefined ? hint : (refusal ?? OPENING))}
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
        {step.at === "choose" && !pasted && (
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
