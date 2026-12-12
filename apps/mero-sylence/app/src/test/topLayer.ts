/**
 * jsdom has `<dialog>` but no top layer: no `showModal()`, `show()`, `close()`
 * or `:modal`. This models them the way a browser does, enough to tell whether
 * something on the page is covered by a modal dialog (and so unclickable).
 */
const modal = new WeakSet<HTMLDialogElement>();

export function installTopLayer(): () => void {
  const proto = HTMLDialogElement.prototype;
  const saved = {
    showModal: Object.getOwnPropertyDescriptor(proto, "showModal"),
    show: Object.getOwnPropertyDescriptor(proto, "show"),
    close: Object.getOwnPropertyDescriptor(proto, "close"),
    matches: Object.getOwnPropertyDescriptor(proto, "matches"),
  };
  const matches = Element.prototype.matches;
  Object.assign(proto, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
      modal.add(this);
    },
    show(this: HTMLDialogElement) {
      this.setAttribute("open", "");
      modal.delete(this);
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
      modal.delete(this);
    },
    matches(this: HTMLDialogElement, selector: string) {
      if (selector === ":modal") return this.open && modal.has(this);
      return matches.call(this, selector);
    },
  });
  return () => {
    for (const [key, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(proto, key, d);
      else delete (proto as unknown as Record<string, unknown>)[key];
    }
  };
}

/**
 * The open modal dialog that covers `el` (one it is not inside), as a browser
 * makes everything outside the top layer inert; `null` when nothing does.
 */
export function coveringModal(el: Element): HTMLDialogElement | null {
  const dialogs = Array.from(el.ownerDocument.querySelectorAll<HTMLDialogElement>("dialog[open]"));
  return dialogs.find((d) => modal.has(d) && !d.contains(el)) ?? null;
}
