import { useEffect, useRef } from "react";
import { PRODUCT } from "./session";
import { Icon } from "./ui";
import "./polish.css";

export type CreateStep = "org" | "install" | "open";

const STEPS: readonly { step: CreateStep; label: string }[] = [
  { step: "org", label: "Setting up the organization" },
  { step: "install", label: `Installing ${PRODUCT}` },
  { step: "open", label: "Opening" },
];

/** A blocking overlay while a new workspace is made: it can't be dismissed, and goes when creation ends. */
export function CreatingWorkspace({ creating }: { creating: { name: string; step: CreateStep } | null }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const open = creating !== null;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      if (typeof el.showModal === "function") el.showModal();
      else el.setAttribute("open", "");
    } else if (!open && el.open) {
      if (typeof el.close === "function") el.close();
      else el.removeAttribute("open");
    }
  }, [open]);

  const at = creating ? STEPS.findIndex((s) => s.step === creating.step) : -1;

  return (
    <dialog
      ref={ref}
      className="dialog creating-dialog"
      aria-labelledby="creating-title"
      aria-busy="true"
      data-testid="creating-workspace"
      onCancel={(e) => e.preventDefault()}
    >
      {creating && (
        <div className="dialog-body">
          <h2 id="creating-title">Creating ‘{creating.name}’…</h2>
          <ol className="creating-steps" aria-label="Progress">
            {STEPS.map((s, i) => {
              const state = i < at ? "done" : i === at ? "active" : "todo";
              return (
                <li key={s.step} className={`creating-step ${state}`} aria-current={state === "active" ? "step" : undefined}>
                  <span className="creating-mark" aria-hidden="true">
                    {state === "done" ? <Icon name="check" size={12} /> : state === "active" ? <span className="btn-spinner" /> : null}
                  </span>
                  {s.label}
                </li>
              );
            })}
          </ol>
          <p className="empty">Keep this tab open. If your node asks for your passkey, approve it there.</p>
        </div>
      )}
    </dialog>
  );
}
