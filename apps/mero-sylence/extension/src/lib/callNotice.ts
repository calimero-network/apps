/**
 * Telling the call it is being recorded: when recording starts, the extension
 * posts one short message in the call's own chat (Google Meet, Microsoft Teams
 * and Zoom in the browser), so everyone in it knows, not only the recorder.
 *
 * `postCallNotice` runs inside the call tab through
 * `chrome.scripting.executeScript({ func })`, which sends the function's
 * source, not its closure: it must use nothing from outside its own body.
 */
import type { Platform } from "./platform";

export const CALIMERO_LINK = "https://calimero.network";

/** The message posted in the call's chat. `sylence` is the Sylence page, when it is the public one. */
export function callNoticeText(sylence: string | null): string {
  const links = [sylence ? `Sylence: ${sylence}` : null, `Calimero: ${CALIMERO_LINK}`].filter(Boolean).join(" · ");
  return (
    "This call is being recorded and transcribed with Sylence. " +
    "The words are transcribed on the recorder's own laptop, and the recording and notes are kept encrypted " +
    "in a secure enclave on Calimero, readable only by the recorder's team. " +
    "Nothing is sold or shared with third parties. " +
    links
  );
}

/** What happened in the tab. */
/** `no-chat`: no chat button on the page; `no-chat-box`: the chat opened (or was open) but no message box appeared. */
export type NoticeResult = "posted" | "no-chat" | "no-chat-box" | "not-sent" | "unsupported";

/**
 * The outcome, and, when asked for (developer mode) and the note was not
 * posted, what the page showed: which selector found the chat button, whether
 * the chat panel was found, and the editable boxes seen (tag, role, label or
 * placeholder, cut short). Never what is typed in a box or said in the chat.
 */
export interface NoticeReport {
  result: NoticeResult;
  probe?: string;
}

/**
 * Opens the call's chat if it is closed, types `text`, sends it, and closes
 * the chat again if it opened it. Waits up to `waitMs` for each part of the
 * page. Self-contained (see the file's comment).
 *
 * Every lookup works in any UI language: call pages translate every label,
 * so labels (English) are only the last fallback. In order: attributes the
 * page keys its controls by (`data-panel-id`, `jsname`, `data-tid`, ids and
 * class names), structure (the chat button's `aria-controls` panel, the box
 * that appeared when the chat opened, the button in the box's own row), and
 * icon names (Meet's material icons render their name, `chat` or `send`, as
 * text in every language).
 *
 * Meet's hooks as open-source Meet tools use them in 2025–2026:
 * - Vexa-ai/vexa, core/meetings/modules/gmeet-capture/src/gmeet-chat.ts:
 *   chat button `button[data-panel-id="2"]`, then its `chat` icon; composer by
 *   structure, never by label, and never reCAPTCHA's hidden textarea; send
 *   button by its `send` icon in the composer's row, else Enter.
 * - groot007/google-meet-randomizer, packages/shared/lib/utils/selectors.ts:
 *   `[jsname="A5il2e"][data-panel-id="2"]`, `#bfTqV`, `button[jsname="SoqoBf"]`.
 * Zoom's web client: steveseguin/social_stream, sources/zoom.js
 * (`textarea.chat-box__chat-textarea`, `.chat-rtf-box__chat-textarea-wrapper`).
 */
export async function postCallNotice(platform: Platform, text: string, waitMs = 8_000, diagnose = false): Promise<NoticeReport> {
  type Page = {
    /** The chat button: attributes, icon names, then English labels. */
    toggle: string[];
    toggleIcons: string[];
    toggleLabels: string[];
    /** Where the chat panel is, when the chat button doesn't say (`aria-controls`). */
    panel: string[];
    /** The message box by attributes the page keys it by, then by English labels. */
    input: string[];
    inputLabels: string[];
    /** The send button by attributes, then English labels; else the button in the box's row with a send icon. */
    send: string[];
    sendLabels: string[];
  };
  const PAGES: Record<string, Page | undefined> = {
    meet: {
      toggle: ['button[jsname="A5il2e"][data-panel-id="2"]', 'button[data-panel-id="2"]', '[role="button"][data-panel-id="2"]'],
      toggleIcons: ["chat", "chat_bubble", "chat_bubble_outline"],
      toggleLabels: ['button[aria-label*="Chat with everyone" i]', 'button[aria-label^="Chat" i]'],
      panel: ["aside", '[role="complementary"]'],
      input: ["textarea#bfTqV"],
      inputLabels: [
        'textarea[aria-label*="Send a message" i]',
        'textarea[aria-label*="message" i]',
        'textarea[placeholder*="message" i]',
        'div[contenteditable="true"][aria-label*="message" i]',
      ],
      send: ['button[jsname="SoqoBf"]'],
      sendLabels: ['button[aria-label*="Send a message" i]', 'button[aria-label="Send" i]'],
    },
    teams: {
      toggle: ['[data-tid="chat-button"]', "button#chat-button"],
      toggleIcons: [],
      toggleLabels: ['button[aria-label^="Chat" i]'],
      panel: ['[role="complementary"]', '[role="region"]'],
      input: ['[data-tid="ckeditor"][contenteditable="true"]'],
      inputLabels: ['div[contenteditable="true"][aria-label*="message" i]'],
      send: ['[data-tid="newMessageCommands-send"]'],
      sendLabels: ['button[aria-label*="Send" i]'],
    },
    zoom: {
      toggle: [".footer-button__chat-icon"],
      toggleIcons: [],
      toggleLabels: ['button[aria-label*="open the chat" i]', 'button[aria-label^="Chat" i]'],
      panel: ['[class*="chat-container"]', '[role="complementary"]'],
      input: [
        "textarea.chat-box__chat-textarea",
        '.chat-box__chat-textarea [contenteditable="true"]',
        '.chat-rtf-box__chat-textarea-wrapper [contenteditable="true"]',
      ],
      inputLabels: ['textarea[aria-label*="chat" i]', 'div[contenteditable="true"][aria-label*="message" i]'],
      send: [".chat-rtf-box__send"],
      sendLabels: ['button[aria-label*="send" i]'],
    },
  };
  const page = PAGES[platform];
  if (!page) return { result: "unsupported" };

  type Hit = { el: HTMLElement; via: string };
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  // Not hidden by the element or any of its parents (a closed panel stays in
  // the page with `hidden`, `aria-hidden`, `inert` or `display: none`).
  const visible = (el: Element) => {
    for (let cur: Element | null = el; cur; cur = cur.parentElement) {
      if ((cur as HTMLElement).hidden || cur.hasAttribute("inert") || cur.getAttribute("aria-hidden") === "true") return false;
      if ((cur as HTMLElement).style?.display === "none") return false;
    }
    return true;
  };
  // On screen first: a call page keeps hidden copies of its toolbar (narrow
  // layouts, overflow menus), and clicking one of those opens nothing.
  const shown = (el: Element) => typeof el.getClientRects === "function" && el.getClientRects().length > 0;
  const pick = (els: HTMLElement[]): HTMLElement | null => els.find((el) => visible(el) && shown(el)) ?? els.find(visible) ?? null;
  const all = (selector: string, root: ParentNode = document): HTMLElement[] => {
    try {
      return Array.from(root.querySelectorAll<HTMLElement>(selector));
    } catch {
      return []; // a selector this browser can't parse (`:has` on an old one)
    }
  };
  const bySelectors = (selectors: string[], kind: string): Hit | null => {
    for (const s of selectors) {
      const el = pick(all(s));
      if (el) return { el, via: `${kind} ${s}` };
    }
    return null;
  };
  const disabled = (el: Element) => (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true";
  // The icon a button shows: Meet's material icons render their name as text (`<i>chat</i>`).
  const iconOf = (el: Element): string[] =>
    all("i, [class*='icon' i], [class*='symbols' i]", el)
      .map((i) => (i.textContent ?? "").trim().toLowerCase())
      .filter((t) => /^[a-z_]+$/.test(t));
  const buttons = (root: ParentNode = document) => all('button, [role="button"]', root);

  const findToggle = (): Hit | null => {
    const byAttr = bySelectors(page.toggle, "attr");
    if (byAttr) return byAttr;
    if (page.toggleIcons.length) {
      const el = pick(buttons().filter((b) => iconOf(b).some((i) => page.toggleIcons.includes(i))));
      if (el) return { el, via: `icon ${iconOf(el).join(",")}` };
    }
    return bySelectors(page.toggleLabels, "label");
  };
  /** The chat button says the chat is open (`aria-pressed` / `aria-expanded`). */
  const isOpen = (toggle: Hit | null) =>
    !!toggle && (toggle.el.getAttribute("aria-pressed") === "true" || toggle.el.getAttribute("aria-expanded") === "true");
  const findPanel = (toggle: Hit | null): Hit | null => {
    const id = toggle?.el.getAttribute("aria-controls");
    const controlled = id ? document.getElementById(id) : null;
    if (controlled && visible(controlled)) return { el: controlled, via: "aria-controls" };
    return bySelectors(page.panel, "panel");
  };
  // Boxes a person could type a chat line into: never a one-line `<input>`
  // (the people panel's search), never reCAPTCHA's hidden textarea, which Meet's
  // call page carries even with the chat closed.
  const recaptcha = (el: Element) => {
    for (let cur: Element | null = el; cur; cur = cur.parentElement) {
      if (/recaptcha/i.test(`${cur.id} ${cur.getAttribute("name") ?? ""} ${cur.getAttribute("class") ?? ""}`)) return true;
    }
    return false;
  };
  const editables = (root: ParentNode = document) =>
    [...new Set(all('textarea, [contenteditable="true"], [role="textbox"]', root))].filter(
      (el) =>
        !(el instanceof HTMLInputElement) &&
        !el.parentElement?.closest('[contenteditable="true"]') &&
        visible(el) &&
        !disabled(el) &&
        !recaptcha(el),
    );
  const firstEditable = (els: HTMLElement[]) => els.find(shown) ?? els[0] ?? null;

  /**
   * The message box: by attribute; then, with the chat known to be open, by
   * structure (the chat panel's box, the box that appeared when the chat
   * opened, the page's only box); then by English label.
   */
  const findInput = (toggle: Hit | null, open: boolean, before: Set<HTMLElement> | null): Hit | null => {
    const byAttr = bySelectors(page.input, "attr");
    if (byAttr) return byAttr;
    if (open) {
      const panel = findPanel(toggle);
      const inPanel = panel ? firstEditable(editables(panel.el)) : null;
      if (inPanel) return { el: inPanel, via: `structure ${panel!.via}` };
      const boxes = editables();
      const appeared = before ? firstEditable(boxes.filter((el) => !before.has(el))) : null;
      if (appeared) return { el: appeared, via: "structure appeared-on-open" };
      if (boxes.length === 1) return { el: boxes[0]!, via: "structure only-box" };
    }
    return bySelectors(page.inputLabels, "label");
  };
  /** The send button: by attribute; then the button with a send icon (or the only button) in the box's own row; then by English label. */
  const findSend = (input: HTMLElement): Hit | null => {
    const byAttr = bySelectors(page.send, "attr");
    if (byAttr) return byAttr;
    for (let row = input.parentElement, i = 0; row && i < 5; row = row.parentElement, i++) {
      const near = buttons(row).filter(visible);
      if (!near.length) continue;
      const byIcon = near.find((b) => iconOf(b).includes("send"));
      if (byIcon) return { el: byIcon, via: "icon send" };
      // The row's only button, unless its icon says it is something else (emoji, attach).
      if (near.length === 1 && iconOf(near[0]!).every((i) => i === "send")) return { el: near[0]!, via: "structure only-button-of-row" };
      break;
    }
    return bySelectors(page.sendLabels, "label");
  };
  const waitFor = async <T>(look: () => T | null, ms = waitMs): Promise<T | null> => {
    const until = Date.now() + ms;
    for (;;) {
      const found = look();
      if (found || Date.now() >= until) return found;
      await sleep(100);
    }
  };
  // For the developer log: what the page showed. Labels of the page's own
  // controls only, cut short; never a box's contents.
  const probe = (toggle: Hit | null, input: Hit | null, send: string | null): string => {
    const cut = (s: string | null) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 30);
    const panel = findPanel(toggle);
    const boxes = all('textarea, [contenteditable="true"], [role="textbox"]')
      .slice(0, 6)
      .map((el) => {
        const label = cut(el.getAttribute("aria-label") || el.getAttribute("placeholder"));
        const flags = [visible(el) ? "" : "hidden", recaptcha(el) ? "recaptcha" : "", disabled(el) ? "disabled" : ""].filter(Boolean);
        return `${el.tagName.toLowerCase()}${el.getAttribute("role") ? `[role=${el.getAttribute("role")}]` : ""}${label ? ` "${label}"` : ""}${flags.length ? ` (${flags.join(",")})` : ""}`;
      });
    return [
      `toggle=${toggle ? `${toggle.via}${toggle.el.getAttribute("aria-pressed") ? ` pressed=${toggle.el.getAttribute("aria-pressed")}` : ""}` : "none"}`,
      `panel=${panel ? panel.via : "none"}`,
      `input=${input ? input.via : "none"}`,
      `send=${send ?? "none"}`,
      `boxes=${boxes.length ? boxes.join("; ") : "none"}`,
    ].join(" ");
  };
  const report = (result: NoticeResult, toggle: Hit | null, input: Hit | null, send: string | null = null): NoticeReport =>
    diagnose && result !== "posted" ? { result, probe: probe(toggle, input, send) } : { result };

  const toggle = findToggle();
  // The chat button this call clicked to open the chat: clicked again to close it.
  let opened: HTMLElement | null = null;
  let input = findInput(toggle, isOpen(toggle), null);
  if (!input) {
    if (!toggle) return report("no-chat", null, null);
    const before = new Set(editables());
    // A chat button that says the chat is open is still mounting it: clicking would close it.
    if (!isOpen(toggle)) {
      toggle.el.click();
      opened = toggle.el;
    }
    input = await waitFor(() => findInput(toggle, true, before));
    if (!input) {
      opened?.click();
      return report("no-chat-box", toggle, null);
    }
  }
  const box = input.el;

  box.focus();
  if (box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement) {
    // Set it the way typing does, so the page's own framework sees the change.
    const proto = box instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(box, text);
  } else {
    box.textContent = text;
  }
  box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  box.dispatchEvent(new Event("change", { bubbles: true }));

  // The send button turns on once the box has text.
  const send = await waitFor(() => {
    const hit = findSend(box);
    return hit && !disabled(hit.el) ? hit : null;
  }, Math.min(waitMs, 2_000));
  let how: string;
  if (send) {
    send.el.click();
    how = send.via;
  } else {
    // A whole key press, as a keyboard sends it: some pages send on keydown, some on keypress.
    const key = { key: "Enter", code: "Enter", keyCode: 13, which: 13, charCode: 13, bubbles: true, cancelable: true };
    for (const type of ["keydown", "keypress", "keyup"]) box.dispatchEvent(new KeyboardEvent(type, key));
    how = "enter";
  }

  await sleep(300);
  const left = box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement ? box.value : box.textContent;
  const sent = !(left ?? "").includes(text.slice(0, 40));

  if (opened) (opened.isConnected ? opened : (findToggle()?.el ?? opened)).click();
  return report(sent ? "posted" : "not-sent", toggle, input, how);
}
