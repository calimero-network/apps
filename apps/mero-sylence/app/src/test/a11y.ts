/** The text of the elements `el`'s `aria-describedby` names: its accessible description. */
export function describedBy(el: Element): string {
  return (el.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => el.ownerDocument.getElementById(id)?.textContent?.trim() ?? "")
    .join(" ");
}
