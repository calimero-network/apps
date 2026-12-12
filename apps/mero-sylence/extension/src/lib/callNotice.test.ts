/**
 * The recording notice, posted in the call's own chat: the message, and the
 * function that types it into Meet, Teams or Zoom (run in the call tab).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callNoticeText, postCallNotice } from "./callNotice";

describe("the notice's words", () => {
  it("says it is recorded, where it is kept, and that nothing goes to third parties", () => {
    const text = callNoticeText("https://abc.apps.calimero.network/1.0.0/");
    expect(text).toMatch(/being recorded and transcribed with Sylence/);
    expect(text).toMatch(/secure enclave/);
    expect(text).toMatch(/third parties/);
    expect(text).toContain("Sylence: https://abc.apps.calimero.network/1.0.0/");
    expect(text).toContain("Calimero: https://calimero.network");
  });

  it("leaves out the Sylence link when there is no public page", () => {
    expect(callNoticeText(null)).not.toContain("Sylence:");
  });
});

/** Meet's chat: a toggle that opens the panel; the panel's box and Send, which empties the box like Meet does. */
function meet(open: boolean): { posted: string[]; toggles: () => number } {
  const posted: string[] = [];
  let toggles = 0;
  document.body.innerHTML = `<button aria-label="Chat with everyone"></button><div id="panel"></div>`;
  const panel = document.getElementById("panel")!;
  const show = () => {
    panel.innerHTML = `<textarea aria-label="Send a message"></textarea><button aria-label="Send a message"></button>`;
    const box = panel.querySelector("textarea")!;
    panel.querySelector("button")!.addEventListener("click", () => {
      posted.push(box.value);
      box.value = "";
    });
  };
  document.querySelector('[aria-label="Chat with everyone"]')!.addEventListener("click", () => {
    toggles++;
    if (panel.innerHTML) panel.innerHTML = "";
    else setTimeout(show, 200);
  });
  if (open) show();
  return { posted, toggles: () => toggles };
}

describe("posting it in the call's chat", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("Meet, chat closed: opens it, sends the note, and closes it again", async () => {
    const m = meet(false);
    await expect(postCallNotice("meet", "Recorded with Sylence", 2_000)).resolves.toEqual({ result: "posted" });
    expect(m.posted).toEqual(["Recorded with Sylence"]);
    expect(m.toggles()).toBe(2);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("Meet, chat already open: sends the note and leaves the chat open", async () => {
    const m = meet(true);
    await expect(postCallNotice("meet", "Recorded with Sylence", 2_000)).resolves.toEqual({ result: "posted" });
    expect(m.posted).toEqual(["Recorded with Sylence"]);
    expect(m.toggles()).toBe(0);
    expect(document.querySelector("textarea")).not.toBeNull();
  });

  it("Teams: types into its message editor and presses Send", async () => {
    const posted: string[] = [];
    document.body.innerHTML = `<div data-tid="ckeditor" contenteditable="true"></div><button data-tid="newMessageCommands-send"></button>`;
    const box = document.querySelector<HTMLElement>('[data-tid="ckeditor"]')!;
    document.querySelector("button")!.addEventListener("click", () => {
      posted.push(box.textContent ?? "");
      box.textContent = "";
    });
    await expect(postCallNotice("teams", "Recorded with Sylence", 1_000)).resolves.toEqual({ result: "posted" });
    expect(posted).toEqual(["Recorded with Sylence"]);
  });

  it("a page with no chat to find says so and changes nothing", async () => {
    document.body.innerHTML = `<div>No chat here</div>`;
    await expect(postCallNotice("meet", "Recorded with Sylence", 300)).resolves.toMatchObject({ result: "no-chat" });
  });

  it("Meet: clicks the chat button on screen, not a hidden copy of the toolbar's", async () => {
    const m = meet(false);
    const hidden = document.createElement("button");
    hidden.setAttribute("aria-label", "Chat with everyone");
    let hiddenClicks = 0;
    hidden.addEventListener("click", () => hiddenClicks++);
    document.body.prepend(hidden);
    const real = document.querySelectorAll<HTMLElement>('[aria-label="Chat with everyone"]')[1]!;
    const onScreen = [{ width: 40, height: 40 }] as unknown as DOMRectList;
    real.getClientRects = () => onScreen;
    await expect(postCallNotice("meet", "Recorded with Sylence", 2_000)).resolves.toEqual({ result: "posted" });
    expect(hiddenClicks).toBe(0);
    expect(m.posted).toEqual(["Recorded with Sylence"]);
  });

  it("Meet: a chat that opens with no message box says which part was missing", async () => {
    document.body.innerHTML = `<button aria-label="Chat with everyone"></button>`;
    await expect(postCallNotice("meet", "Recorded with Sylence", 300)).resolves.toMatchObject({ result: "no-chat-box" });
  });

  it("a site that is not a call is not touched", async () => {
    await expect(postCallNotice("other", "Recorded with Sylence", 300)).resolves.toMatchObject({ result: "unsupported" });
  });

  it("uses nothing from outside its own body (it is sent to the tab as source)", () => {
    const src = postCallNotice.toString();
    expect(src).not.toMatch(/\b(import|require)\b/);
    expect(src).not.toMatch(/callNoticeText|CALIMERO_LINK/);
  });
});

/**
 * Meet as it is built in any UI language, from the hooks open-source Meet tools
 * read (see callNotice.ts): a toolbar whose buttons show material icons by name,
 * the chat button keyed `data-panel-id="2"`, a side panel that fills when the
 * chat opens, and reCAPTCHA's own textarea on the page. Every label is the UI
 * language's; the panel has no landmark role.
 */
interface MeetUi {
  /** The chat button's label. */
  chat: string;
  /** The message box's label and placeholder; null: the box has none. */
  box: string | null;
  /** How the chat button can be told apart: its `data-panel-id`, only its icon, or `aria-controls` too. */
  toggle: "panel-id" | "icon" | "controls";
  /** A textarea, or a contenteditable textbox. */
  editor: "textarea" | "contenteditable";
  /** The send button: Meet's `jsname`, only a send icon, or none (Enter sends). */
  send: "jsname" | "icon" | "none";
  /** The chat button says the chat is already open while the panel mounts. */
  pressed?: boolean;
}

function meetIn(ui: MeetUi) {
  const posted: string[] = [];
  const keys: string[] = [];
  let toggles = 0;
  let otherClicks = 0;
  const label = ui.box === null ? "" : ` aria-label="${ui.box}" placeholder="${ui.box}"`;
  const chatAttrs = [
    ui.toggle !== "icon" ? 'data-panel-id="2"' : "",
    ui.toggle === "controls" ? 'aria-controls="side-2"' : "",
    `aria-label="${ui.chat}"`,
    `aria-pressed="${ui.pressed ? "true" : "false"}"`,
  ].join(" ");
  document.body.innerHTML = `
    <div role="toolbar">
      <button class="other"><i class="google-symbols" aria-hidden="true">mood</i></button>
      <button class="other" data-panel-id="1" aria-pressed="false"><i class="google-symbols" aria-hidden="true">people</i></button>
      <button id="chat" ${chatAttrs}><i class="google-symbols" aria-hidden="true">chat</i></button>
    </div>
    <div id="side-2" class="side"></div>
    <div><textarea id="g-recaptcha-response-100000" name="g-recaptcha-response" class="g-recaptcha-response"></textarea></div>`;
  const panel = document.getElementById("side-2")!;
  const toggle = document.getElementById("chat")!;
  const read = (el: HTMLElement) => (el instanceof HTMLTextAreaElement ? el.value : (el.textContent ?? ""));
  const clear = (el: HTMLElement) => {
    if (el instanceof HTMLTextAreaElement) el.value = "";
    else el.textContent = "";
  };
  const show = () => {
    const editor =
      ui.editor === "textarea" ? `<textarea rows="1"${label}></textarea>` : `<div role="textbox" contenteditable="true"${label}></div>`;
    const send =
      ui.send === "jsname"
        ? `<button jsname="SoqoBf" aria-label="${ui.box ?? ""}" disabled><i class="google-symbols" aria-hidden="true">send</i></button>`
        : ui.send === "icon"
          ? `<button disabled><i class="google-symbols" aria-hidden="true">send</i></button>`
          : "";
    panel.innerHTML = `<div class="list" aria-live="polite"></div><div class="composer"><label>${editor}</label>${send}<button><i class="google-symbols">mood</i></button></div>`;
    const box = panel.querySelector<HTMLElement>("textarea, [contenteditable]")!;
    const button = ui.send === "none" ? null : panel.querySelector<HTMLButtonElement>(".composer > button");
    // Send turns on once the box has text, as Meet's does.
    box.addEventListener("input", () => {
      if (button) button.disabled = !read(box);
    });
    button?.addEventListener("click", () => {
      posted.push(read(box));
      clear(box);
    });
    for (const type of ["keydown", "keypress", "keyup"]) {
      box.addEventListener(type, (e) => {
        keys.push(`${e.type}:${(e as KeyboardEvent).key}`);
        if (e.type === "keydown" && (e as KeyboardEvent).key === "Enter") {
          posted.push(read(box));
          clear(box);
        }
      });
    }
  };
  toggle.addEventListener("click", () => {
    toggles++;
    const open = toggle.getAttribute("aria-pressed") === "true";
    toggle.setAttribute("aria-pressed", open ? "false" : "true");
    if (open) panel.innerHTML = "";
    else setTimeout(show, 150);
  });
  for (const b of document.querySelectorAll(".other")) b.addEventListener("click", () => otherClicks++);
  if (ui.pressed) setTimeout(show, 150);
  return {
    posted,
    keys,
    toggles: () => toggles,
    otherClicks: () => otherClicks,
    recaptcha: () => document.querySelector<HTMLTextAreaElement>(".g-recaptcha-response")!.value,
  };
}

describe("posting it in Meet in any UI language", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  const languages: [string, MeetUi][] = [
    ["Croatian", { chat: "Chat s pozvanim osobama", box: "Pošalji poruku", toggle: "panel-id", editor: "textarea", send: "jsname" }],
    [
      "German, the chat button known only by its icon, Send only by its icon",
      { chat: "Mit allen chatten", box: "Nachricht senden", toggle: "icon", editor: "textarea", send: "icon" },
    ],
    [
      "Spanish, the panel named by aria-controls, sent with Enter",
      { chat: "Chatear con todos", box: "Enviar un mensaje", toggle: "controls", editor: "textarea", send: "none" },
    ],
    ["Japanese, a contenteditable box", { chat: "全員とチャット", box: "メッセージを送信", toggle: "panel-id", editor: "contenteditable", send: "jsname" }],
    ["English", { chat: "Chat with everyone", box: "Send a message", toggle: "panel-id", editor: "textarea", send: "jsname" }],
    ["a box with no label at all", { chat: "Chat s pozvanim osobama", box: null, toggle: "panel-id", editor: "textarea", send: "icon" }],
  ];

  it.each(languages)("%s: opens the chat, sends the note, closes it again, and clicks nothing else", async (_name, ui) => {
    const m = meetIn(ui);
    await expect(postCallNotice("meet", "Recorded with Sylence", 2_000)).resolves.toEqual({ result: "posted" });
    expect(m.posted).toEqual(["Recorded with Sylence"]);
    expect(m.toggles()).toBe(2);
    expect(m.otherClicks()).toBe(0);
    expect(m.recaptcha()).toBe("");
  });

  it("no send button to find: presses Enter the way a keyboard does (keydown, keypress, keyup)", async () => {
    const m = meetIn({ chat: "Chatear con todos", box: "Enviar un mensaje", toggle: "panel-id", editor: "textarea", send: "none" });
    await expect(postCallNotice("meet", "Recorded with Sylence", 2_000)).resolves.toEqual({ result: "posted" });
    expect(m.keys).toEqual(["keydown:Enter", "keypress:Enter", "keyup:Enter"]);
  });

  it("the chat button says the chat is open while it mounts: waits for it, never clicks it shut", async () => {
    const m = meetIn({ chat: "Chat s pozvanim osobama", box: "Pošalji poruku", toggle: "panel-id", editor: "textarea", send: "jsname", pressed: true });
    await expect(postCallNotice("meet", "Recorded with Sylence", 2_000)).resolves.toEqual({ result: "posted" });
    expect(m.posted).toEqual(["Recorded with Sylence"]);
    expect(m.toggles()).toBe(0);
  });

  it("developer mode: a chat with no box says what the page showed, never what was to be sent", async () => {
    document.body.innerHTML = `
      <button data-panel-id="2" aria-label="Chat s pozvanim osobama" aria-pressed="false"><i>chat</i></button>
      <textarea name="g-recaptcha-response" class="g-recaptcha-response"></textarea>`;
    const r = await postCallNotice("meet", "Recorded with Sylence", 300, true);
    expect(r.result).toBe("no-chat-box");
    expect(r.probe).toContain('toggle=attr button[data-panel-id="2"]');
    expect(r.probe).toContain("panel=none");
    expect(r.probe).toContain("input=none");
    expect(r.probe).toContain("textarea (recaptcha)");
    expect(r.probe).not.toContain("Recorded with Sylence");
  });

  it("out of developer mode, or once posted, there is no probe", async () => {
    document.body.innerHTML = `<button data-panel-id="2" aria-pressed="false"><i>chat</i></button>`;
    await expect(postCallNotice("meet", "Recorded with Sylence", 300)).resolves.toEqual({ result: "no-chat-box" });
    meetIn({ chat: "Chat s pozvanim osobama", box: "Pošalji poruku", toggle: "panel-id", editor: "textarea", send: "jsname" });
    await expect(postCallNotice("meet", "Recorded with Sylence", 2_000, true)).resolves.toEqual({ result: "posted" });
  });
});

describe("posting it in Teams and Zoom in another UI language", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("Teams in German: a Send button with no data-tid is the one in the editor's row", async () => {
    const posted: string[] = [];
    document.body.innerHTML = `
      <div class="compose"><div data-tid="ckeditor" contenteditable="true" aria-label="Nachricht eingeben"></div>
      <div class="commands"><button aria-label="Senden (Strg+Eingabe)"><svg></svg></button></div></div>`;
    const box = document.querySelector<HTMLElement>('[data-tid="ckeditor"]')!;
    document.querySelector("button")!.addEventListener("click", () => {
      posted.push(box.textContent ?? "");
      box.textContent = "";
    });
    await expect(postCallNotice("teams", "Recorded with Sylence", 1_000)).resolves.toEqual({ result: "posted" });
    expect(posted).toEqual(["Recorded with Sylence"]);
  });

  it("Zoom in German: types into the rich-text chat box and presses its send button", async () => {
    const posted: string[] = [];
    document.body.innerHTML = `
      <div class="chat-container">
        <div class="chat-rtf-box__chat-textarea-wrapper"><div contenteditable="true" aria-label="An: Alle"></div></div>
        <button class="chat-rtf-box__send" aria-label="Senden"></button>
      </div>`;
    const box = document.querySelector<HTMLElement>('[contenteditable="true"]')!;
    document.querySelector("button")!.addEventListener("click", () => {
      posted.push(box.textContent ?? "");
      box.textContent = "";
    });
    await expect(postCallNotice("zoom", "Recorded with Sylence", 1_000)).resolves.toEqual({ result: "posted" });
    expect(posted).toEqual(["Recorded with Sylence"]);
  });
});
