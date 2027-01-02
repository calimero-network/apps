import DOMPurify from "dompurify";

/** The classes a message's markup is shown with: mentions, and the editor's list levels and alignment. */
const MESSAGE_CLASS =
  /^(mention|mention-everyone|mention-here|mention-user-\S+|ql-indent-[1-9]|ql-direction-rtl|ql-align-(center|right|justify)|ql-syntax)$/;

const purifier = DOMPurify();
purifier.addHook("uponSanitizeAttribute", (_node, data) => {
  if (data.attrName !== "class") return;
  data.attrValue = data.attrValue
    .split(/\s+/)
    .filter((c) => MESSAGE_CLASS.test(c))
    .join(" ");
  if (!data.attrValue) data.keepAttr = false;
});
purifier.addHook("afterSanitizeAttributes", (node) => {
  if (node.nodeName !== "A" || !node.hasAttribute("href")) return;
  node.setAttribute("target", "_blank");
  node.setAttribute("rel", "noopener noreferrer");
});

const customPolicy = {
  ALLOWED_TAGS: [
    "a",
    "strong",
    "b",
    "em",
    "i",
    "li",
    "ul",
    "ol",
    "p",
    "br",
    "span",
    "u",
    "s",
    "strike",
    "pre",
    "code",
  ],
  ALLOWED_ATTR: ["href", "title", "class", "data-list"],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  FORBID_TAGS: ["script"],
};

const customPastePolicy = {
  ALLOWED_TAGS: [
    "strong",
    "b",
    "em",
    "i",
    "li",
    "ul",
    "ol",
    "p",
    "br",
    "u",
    "s",
    "strike",
    "pre",
    "code",
  ],
  ALLOWED_ATTR: ["class", "className", "data-list"],
  FORBID_TAGS: ["script", "a", "img", "video", "span"],
};

/**
 * A message's markup as Chat shows it: the editor's own formatting. How it
 * looks is Chat's to decide, so a style of its own is dropped, and a link
 * always opens in a new tab.
 */
export const sanitizeHtml = (html: string) =>
  purifier.sanitize(html, customPolicy);

export const sanitizePasteHtml = (html: string) =>
  DOMPurify.sanitize(html, customPastePolicy);

export const elapsedTime = (timestampInSeconds: number) => {
  const now = new Date();
  const timestamp = new Date(timestampInSeconds * 1000);
  const diffInSeconds = Math.floor(
    (now.getTime() - timestamp.getTime()) / 1000,
  );

  if (diffInSeconds < 60) {
    return "now";
  } else if (diffInSeconds < 3600) {
    const minutes = Math.floor(diffInSeconds / 60);
    return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  } else if (diffInSeconds < 86400) {
    const hours = Math.floor(diffInSeconds / 3600);
    return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  } else if (diffInSeconds < 172800) {
    return "yesterday";
  } else if (diffInSeconds < 604800) {
    const days = Math.floor(diffInSeconds / 86400);
    return `${days} day${days === 1 ? "" : "s"} ago`;
  } else if (diffInSeconds < 2419200) {
    const weeks = Math.floor(diffInSeconds / 604800);
    return `${weeks} week${weeks === 1 ? "" : "s"} ago`;
  } else if (diffInSeconds < 29030400) {
    const months = Math.floor(diffInSeconds / 2592000);
    return `${months} month${months === 1 ? "" : "s"} ago`;
  } else {
    const years = Math.floor(diffInSeconds / 31556952);
    return `${years} year${years === 1 ? "" : "s"} ago`;
  }
};

export const formatTimeAgo = (timestampInSeconds: number, flag: boolean) => {
  const now = new Date();
  const timestamp = new Date(timestampInSeconds * 1000);
  if (
    timestamp.getDate() === now.getDate() &&
    timestamp.getMonth() === now.getMonth() &&
    timestamp.getFullYear() === now.getFullYear()
  ) {
    const hours = timestamp.getHours().toString().padStart(2, "0");
    const minutes = timestamp.getMinutes().toString().padStart(2, "0");
    return flag ? `today at ${hours}:${minutes}` : `${hours}:${minutes}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    timestamp.getDate() === yesterday.getDate() &&
    timestamp.getMonth() === yesterday.getMonth() &&
    timestamp.getFullYear() === yesterday.getFullYear()
  ) {
    return "yesterday";
  }
  const day = timestamp.getDate().toString().padStart(2, "0");
  const month = (timestamp.getMonth() + 1).toString().padStart(2, "0");
  const year = timestamp.getFullYear();
  return `${day}/${month}/${year}`;
};
