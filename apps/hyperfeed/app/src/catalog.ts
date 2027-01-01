import { hyperfeedOrigin } from "@calimero-apps/connect";

/**
 * The apps Hyperfeed knows, in the order it lists them: everything about one is
 * in its entry here, and `apps.ts`, the launcher, the links, the settings and
 * the collector read it from there.
 *
 * To add an app, add its entry, `public/app-icons/<key>.png`, and where it has
 * them a lens (`lens/fixtures/<key>.json`) and actions
 * (`actions/fixtures/<key>.json`). Outside this app: its address in
 * `packages/connect/src/hyperfeedHost.ts`, its page in
 * `landing/src/apps.data.ts`, and what the feed may call in it in
 * `logic/Cargo.toml`.
 */
export interface CatalogApp {
  /** What its look, its icon and the demo's rows are filed under. */
  key: string;
  /** The key its package files under, where that is another (`com.calimero.mero-issue-tracker`). */
  installedAs?: string;
  name: string;
  letters: string;
  color: string;
  icon?: false;
  /** One of Hyperfeed's own apps, by its package. */
  package?: string;
  /** Its page off a cluster: {@link hyperfeedOrigin} for Hyperfeed's own, `null` for none. */
  page?: string | null;
  /** Has a tile in the launcher. */
  launcher?: false;
  /** In Controls before anything has happened in it. */
  control?: true;
  /** Asks for the passkey itself, whatever one sign-in opens. */
  asksItself?: true;
  /** Its own address for where a row happened; the others take `openQuery`. */
  place?: (context: string, fields: Record<string, unknown>) => string;
  /** It can be connected, and then sends these `events` itself: it has the feed's methods (`packages/feed-link`). */
  feed?: { order: number; sends: string; place: string; events: readonly string[] };
}

const query = (name: string, id: unknown) => (typeof id === "string" && id ? `?${name}=${encodeURIComponent(id)}` : "");

export const CATALOG: readonly CatalogApp[] = [
  {
    key: "chat", name: "Chat", letters: "Ch", color: "#2f4be0", package: "com.calimero.chat", control: true,
    place: (context) => `?context-id=${context}`,
    feed: { order: 1, sends: "Mentions, direct messages and @everyone", place: "channel", events: ["MessageSent", "MessageSentThread"] },
  },
  {
    key: "calendar", name: "Calendar", letters: "Ca", color: "#6e2c91", package: "com.calimero.mero-calendar", control: true,
    feed: {
      order: 4, sends: "Invitations, changes to them, and bookings through your links", place: "calendar",
      events: ["CalendarEventCreated", "CalendarEventEdited", "CalendarEventDeleted", "Booking"],
    },
  },
  {
    key: "sheets", name: "Sheets", letters: "Sh", color: "#067647", package: "com.calimero.mero-sheets", control: true,
    feed: { order: 6, sends: "Mentions, replies in your comment threads, and alerts that name you", place: "spreadsheet", events: ["CommentAdded", "AlertTriggered"] },
  },
  {
    key: "issues", installedAs: "issue-tracker", name: "Issues", letters: "Is", color: "#b54708", package: "com.calimero.mero-issue-tracker", control: true,
    feed: { order: 2, sends: "Issues assigned to you and comments on yours", place: "project", events: ["CommentAdded", "IssueAssigneeChanged"] },
  },
  {
    key: "docs", installedAs: "drive-docs", name: "Docs", letters: "Do", color: "#344054", package: "com.calimero.mero-drive-docs", control: true,
    feed: { order: 5, sends: "New comments on the documents you wrote or commented on", place: "folder", events: ["CommentAdded"] },
  },
  {
    key: "crm", name: "CRM", letters: "Cr", color: "#0e6a82", package: "com.calimero.mero-crm", control: true,
    feed: {
      order: 3, sends: "Deals and activities given to you, and notes on your deals", place: "pipeline",
      events: ["DealCreated", "DealUpdated", "ActivityChanged", "AutomationFired", "NoteChanged"],
    },
  },
  {
    key: "sign", name: "Sign", letters: "Si", color: "#8a4b08", package: "com.calimero.mero-sign", control: true,
    place: (context, f) => `agreements/${context}${query("document", f.document_id)}`,
    feed: { order: 8, sends: "Documents to sign, and yours once everyone has signed", place: "agreement", events: ["DocumentUploaded", "DocumentDeleted", "DocumentSigned"] },
  },
  {
    key: "pass", name: "Pass", letters: "Pa", color: "#101318", package: "com.calimero.mero-pass", control: true, asksItself: true,
    place: (context) => `vault/${context}`,
    feed: { order: 10, sends: "Devices asking to open a vault, and changes to your role. Never a secret", place: "vault", events: ["KeysChanged", "MembersChanged"] },
  },
  {
    key: "forms", name: "Forms", letters: "Fm", color: "#4b4fb8", package: "com.calimero.mero-forms",
    feed: { order: 9, sends: "New responses to your team's forms", place: "workspace", events: ["Submitted"] },
  },
  {
    key: "design", name: "Design", letters: "De", color: "#a3245b", package: "com.calimero.mero-design",
    place: (context, f) => `boards/${context}${query("comment", f.comment_id)}`,
    feed: { order: 7, sends: "Comments and replies on your boards", place: "board", events: ["CommentAdded", "CommentUpdated"] },
  },
  { key: "support", name: "Support", letters: "Su", color: "#1f6f8b", package: "com.calimero.mero-support", page: null },
  { key: "updates", name: "Updates", letters: "Up", color: "#9e2a5c", page: "https://mero-updates.vercel.app" },
  { key: "vote", name: "Vote", letters: "Vo", color: "#4b4fb8", page: "https://mero-vote.vercel.app" },
  { key: "forum", name: "Forum", letters: "Fo", color: "#5b3a29", page: "https://mero-forum.vercel.app" },
  { key: "stream", name: "Stream", letters: "St", color: "#155e75", page: "https://mero-stream-neon.vercel.app" },
  { key: "chess", name: "Chess", letters: "Cs", color: "#3f3f46", launcher: false },
  // Not an app: your node itself (its apps, spaces, members and files), as your agent manages it through mero-mcp.
  { key: "node", name: "Node management", letters: "No", color: "#18202e", icon: false, launcher: false },
  // Not an app: the tools on a computer mero-bot runs on (shell, files, git), filed under its name.
  { key: "mero-bot", name: "Mero Bot", letters: "</>", color: "#475467", icon: false, launcher: false },
];

/** The keys an app's rows and installed package may be filed under, its package's first. */
export const keysOf = (a: CatalogApp): string[] => (a.installedAs ? [a.installedAs, a.key] : [a.key]);

const BY_KEY = new Map(CATALOG.flatMap((a) => keysOf(a).map((k) => [k, a] as const)));

/** The app filed under `key`, by either of its keys. */
export const catalogApp = (key: string): CatalogApp | undefined => BY_KEY.get(key);

/** An app's page off a cluster, or `null` when it has none. */
export const pageOffCluster = (a: CatalogApp): string | null => (a.page !== undefined ? a.page : a.package ? hyperfeedOrigin(a.package) : null);
