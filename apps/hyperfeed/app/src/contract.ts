/**
 * The contract's limits and words this app needs before a call, or stands in
 * for in the demo. The ABI does not carry them, so each is written here under
 * the contract's own name, and `contract.test.ts` holds it to `logic/src`.
 */
export const GUARDS: [string, boolean][] = [
  ["sign", true],
  ["money", true],
  ["new_contact", true],
  ["delete", true],
  ["invite", false],
  ["secret", false],
];

export const MESSAGE_MODES = ["private", "public"];
export const SESSION_GRANT = "Allow for this session";
export const GRANT_WINDOW_MS = 12 * 60 * 60 * 1_000;
/** The note on a message whose turn you stopped. */
export const STOPPED_BY_YOU = "Stopped by you";

/** A message, in bytes, and one with a headline. */
export const MAX_MESSAGE = 2_000;
export const MAX_LONG_MESSAGE = 32_000;
export const MAX_HEADLINE = 80;
export const MAX_TITLE = 200;
export const MAX_RULES = 30;
export const MAX_RULE = 280;
export const MAX_ATTACHMENTS = 4;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const WATCH_CONDITIONS = ["pr_green", "pr_red", "pr_merged", "branch_green", "branch_red"];
export const WATCH_ACTIONS = ["merge", "turn", "notify"];
export const MAX_LINKS = 30;
export const MAX_FOLDERS = 20;
export const MAX_HISTORY = 64;
export const MAX_CHECKPOINT_TEXT = 1_000;
export const MAX_CHECKPOINT_ENTRIES = 10;
export const MAX_CHECKPOINT_ENTRY = 300;
export const MAX_CHECKPOINT_AUTHOR = 120;
export const MAX_SITUATION_HEADLINE = 140;
export const MAX_SITUATION_SUMMARY = 1_000;
export const MAX_SITUATION_RECOMMEND = 400;
export const MAX_SITUATION_REASON = 240;
export const MAX_SITUATION_SCORE = 100;
