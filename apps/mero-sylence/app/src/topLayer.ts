/**
 * A `<dialog>` opened with `showModal()` sits in the browser's top layer and
 * makes the rest of the page inert: nothing outside it shows above it or takes
 * a click, whatever its z-index. The node's handoff (its code, then Continue)
 * is mounted on `document.body`, so it is hidden and dead behind such a dialog.
 */

function isModal(el: HTMLDialogElement): boolean {
  try {
    return el.open && el.matches(":modal");
  } catch {
    return false; // no :modal (an older engine): leave it as it is
  }
}

/** The page's open modal dialogs. */
export function openModalDialogs(doc: Document = document): HTMLDialogElement[] {
  return Array.from(doc.querySelectorAll<HTMLDialogElement>("dialog[open]")).filter(isModal);
}

/**
 * Runs `fn` with `dialogs` (by default every open modal dialog) out of the top
 * layer: still open and in place, but no longer covering the page, so what
 * `fn` shows (the node's handoff) is on top and takes clicks. Each one still
 * open afterwards is modal again, focus back inside it.
 */
export async function besideTopLayer<T>(fn: () => Promise<T>, dialogs: HTMLDialogElement[] = openModalDialogs()): Promise<T> {
  const moved = dialogs.filter((el) => isModal(el) && typeof el.show === "function");
  for (const el of moved) {
    el.close();
    el.show();
  }
  try {
    return await fn();
  } finally {
    for (const el of moved) {
      if (el.isConnected && el.open) {
        el.close();
        el.showModal();
      }
    }
  }
}
