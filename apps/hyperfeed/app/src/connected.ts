import type { CalimeroClient, ConsentRequest } from "@calimero-network/mero-js";
import { passkeyConfirm, type PasskeyProvider } from "@calimero-network/mero-js";
import { getOrgAll, isFrontendBound, type ClientRoutes } from "@calimero-apps/connect";
import { confirmConsentHandoff } from "@calimero-apps/passkey";
import { nodeBasename } from "./served";
import type { FeedBackend } from "./backend";
import type { ConnectionView, HyperfeedClient } from "./generated/client";
import type { FeedItem } from "./hyperfeedTypes";
import { memberNamesOf } from "./lensHost";
import { camel, wireArgs, type OtherApps } from "./otherApps";

/**
 * Hyperfeed apps connected to this feed: they send it what needs you
 * themselves, with this page closed (`logic/src/connections.rs`), and you
 * answer in them from here.
 *
 * An answer goes through the feed's own `callApp`: a session opened on
 * Hyperfeed's page is Hyperfeed's alone, and the node refuses it another app.
 * The feed may act there as you only once you allowed it with your passkey,
 * asked for the first time you answer in each chat or board.
 */

/**
 * The apps that can be connected: each has the feed's methods
 * (`packages/feed-link`). `types` are the rows it sends by itself.
 */
export const CONNECTABLE = [
  {
    app: "chat",
    package: "com.calimero.chat",
    sends: "Mentions, direct messages and @everyone",
    place: "channel",
    events: ["MessageSent", "MessageSentThread"],
  },
  {
    app: "issue-tracker",
    package: "com.calimero.mero-issue-tracker",
    sends: "Issues assigned to you and comments on yours",
    place: "project",
    events: ["CommentAdded", "IssueAssigneeChanged"],
  },
  {
    app: "crm",
    package: "com.calimero.mero-crm",
    sends: "Deals and activities given to you, and notes on your deals",
    place: "pipeline",
    events: ["DealCreated", "DealUpdated", "ActivityChanged", "AutomationFired", "NoteChanged"],
  },
  {
    app: "calendar",
    package: "com.calimero.mero-calendar",
    sends: "Invitations, changes to them, and bookings through your links",
    place: "calendar",
    events: ["CalendarEventCreated", "CalendarEventEdited", "CalendarEventDeleted", "Booking"],
  },
  {
    app: "drive-docs",
    package: "com.calimero.mero-drive-docs",
    sends: "New comments on the documents you wrote or commented on",
    place: "folder",
    events: ["CommentAdded"],
  },
  {
    app: "sheets",
    package: "com.calimero.mero-sheets",
    sends: "Mentions, replies in your comment threads, and alerts that name you",
    place: "spreadsheet",
    events: ["CommentAdded", "AlertTriggered"],
  },
  {
    app: "design",
    package: "com.calimero.mero-design",
    sends: "Comments and replies on your boards",
    place: "board",
    events: ["CommentAdded", "CommentUpdated"],
  },
  {
    app: "sign",
    package: "com.calimero.mero-sign",
    sends: "Documents to sign, and yours once everyone has signed",
    place: "agreement",
    events: ["DocumentUploaded", "DocumentDeleted", "DocumentSigned"],
  },
  {
    app: "forms",
    package: "com.calimero.mero-forms",
    sends: "New responses to your team's forms",
    place: "workspace",
    events: ["Submitted"],
  },
  {
    app: "pass",
    package: "com.calimero.mero-pass",
    sends: "Devices asking to open a vault, and changes to your role. Never a secret",
    place: "vault",
    events: ["KeysChanged", "MembersChanged"],
  },
] as const;

/** Whether `app`, once connected, sends what `event` is worth itself, so the page must not record it too. */
export function sendsItself(app: string, event: string): boolean {
  const events: readonly string[] = CONNECTABLE.find((c) => c.app === app)?.events ?? [];
  return events.includes(event);
}

/** Whether `e` is the node saying you have not allowed this feed to act for you there. */
export function needsPermission(e: unknown): boolean {
  const err = e as { appCode?: unknown; fields?: { error?: unknown } } | null;
  return err?.appCode === "XcallFailed" && err.fields?.error === "DELEGATION_REQUIRED";
}

/** What a connected app's refusal says, in its own words, rather than that a call failed. */
function refusal(e: unknown): unknown {
  type Said = { message?: unknown; fields?: Said };
  const err = e as (Said & { appCode?: unknown }) | null;
  if (err?.appCode !== "XcallFailed") return e;
  // The app's own error is inside the failed call's, with its words inside that.
  const said = err.fields?.fields?.message ?? err.fields?.message;
  return typeof said === "string" && said ? new Error(said) : e;
}

/**
 * Calls connected apps through the feed and every other app directly.
 * `allow` asks you, once, to let the feed act as you in one of them; `false`
 * when you did not.
 */
export function connectedCalls(
  feed: Pick<HyperfeedClient, "connections" | "callApp">,
  others: Pick<OtherApps, "call">,
  allow: (connection: ConnectionView) => Promise<boolean>,
): FeedBackend["callApp"] {
  return async (app, method, args) => {
    const connection = (await feed.connections()).find((c) => c.app_id === app);
    if (!connection) return others.call(app, method, args);
    const call = async () =>
      JSON.parse(await feed.callApp({ app, method: camel(method), args: JSON.stringify(wireArgs(args)) })) as unknown;
    try {
      return await call();
    } catch (e) {
      if (!needsPermission(e)) throw refusal(e);
    }
    if (!(await allow(connection))) {
      throw new Error(`Not sent. Hyperfeed answers in ${connection.name || "an app"} only once you allow it.`);
    }
    return call().catch((e: unknown) => {
      throw refusal(e);
    });
  };
}

const POPUP = "popup,width=480,height=720";
const POLL_MS = 400;

/**
 * Lets `feed` act as you in `connection`: with your passkey here on the
 * cluster's own page, and on the node's approval page, in a window of its
 * own, on Hyperfeed's.
 */
export async function allowReplies(
  client: ClientRoutes<{ apps: "delegate"; auth: "me"; consent: "pageResult" }> &
    Pick<CalimeroClient, "openConsentPage" | "waitForConsent">,
  feed: string,
  connection: ConnectionView,
  passkey: () => PasskeyProvider,
): Promise<boolean> {
  const target = connection.app_id;
  if (!(await isFrontendBound(client))) {
    await client.apps.delegate({ app: feed, target }, { confirm: passkeyConfirm(passkey()) });
    return true;
  }
  return approveInWindow(client, { kind: "delegate", subject: { app: feed, target } }, `Answer in ${connection.name || "this app"} as you`);
}

/** Asks for `request` on the node's approval page, in a window of its own; whether you approved it. `action` says what it is. */
export async function approveInWindow(
  client: ClientRoutes<{ consent: "pageResult" }> & Pick<CalimeroClient, "openConsentPage" | "waitForConsent">,
  request: { kind: string; subject: object },
  action: string,
): Promise<boolean> {
  let went = false;
  let page: Window | null = null;
  const returnTo = new URL(nodeBasename(), window.location.origin).toString();
  const started = await client.openConsentPage(
    // mero-js's types trail the kinds the node takes.
    {
      kind: request.kind as ConsentRequest["kind"],
      subject: request.subject as ConsentRequest["subject"],
      returnTo,
    } as ConsentRequest,
    {
      // Your click on Continue is what lets the window open.
      confirm: async (s) => (went = await confirmConsentHandoff({ code: s.code ?? "", appName: "Hyperfeed", action })),
      navigate: (url) => {
        page = window.open(url, "hyperfeed-consent", POPUP);
      },
    },
  );
  if (!went) return false;
  if (!page) throw new Error("Your browser blocked the approval window. Allow windows from Hyperfeed and try again.");
  const closed = new AbortController();
  const watch = setInterval(() => (page as Window).closed && closed.abort(), POLL_MS);
  try {
    let result = await client.waitForConsent(started.requestId, {
      intervalMs: 1_000,
      signal: closed.signal,
      expiresAt: started.expiresAt,
    });
    // The page closes itself once decided, which may be before the last look.
    if (result.status === "pending") result = (await client.consent.pageResult({ request: started.requestId })) as typeof result;
    return result.status === "approved";
  } finally {
    clearInterval(watch);
  }
}

const NAMES_FRESH_MS = 60_000;

/** People's names in the organization `app` is in; `""` for one with none. */
export function namesBeside(client: ClientRoutes<{ apps: "get"; orgs: "get" }>, app: string): (account: string) => Promise<string> {
  let read: { at: number; names: Promise<Map<string, string>> } | null = null;
  return async (account) => {
    if (!read || Date.now() - read.at > NAMES_FRESH_MS) {
      const names = client.apps
        .get({ app })
        .then(({ org }) => (org ? getOrgAll(client, org) : null))
        .then((o) => memberNamesOf(o as Record<string, unknown> | null))
        .catch(() => new Map<string, string>());
      read = { at: Date.now(), names };
    }
    const names = await read.names;
    // The end of an account's id is how Hyperfeed's model writes it ({@link namePeople}).
    return names.get(account) ?? [...names].find(([id]) => id.endsWith(account))?.[1] ?? "";
  };
}

/**
 * Names whoever a connected app's row is from. The app knows an account and
 * no name (`from_id`): names live in the organization.
 */
export async function named(items: FeedItem[], nameOf: (account: string) => Promise<string>): Promise<FeedItem[]> {
  return Promise.all(
    items.map(async (item) => {
      if (item.from || !item.fields) return item;
      let fields: Record<string, unknown>;
      try {
        fields = JSON.parse(item.fields) as Record<string, unknown>;
      } catch {
        return item;
      }
      if (typeof fields.from_id !== "string") return item;
      const from = (await nameOf(fields.from_id)) || "Someone";
      return { ...item, from, fields: JSON.stringify({ ...fields, from }) };
    }),
  );
}

/** `{{the end of an account's id}}`: how Hyperfeed's model writes a person, whose name it is not told. */
const PERSON = /\{\{([\w-]{6,})\}\}/g;

/** `text` with the people the model wrote named. */
export async function namePeople(text: string, nameOf: (account: string) => Promise<string>): Promise<string> {
  const names = new Map<string, string>();
  for (const [, id] of text.matchAll(PERSON)) names.set(id!, (await nameOf(id!)) || "someone");
  return text.replace(PERSON, (_, id: string) => names.get(id)!);
}

/** What the model wrote in a chat, with its people named. */
const nameSaid = (items: FeedItem[], nameOf: (account: string) => Promise<string>) =>
  Promise.all(
    items.map(async (i) =>
      i.kind === "message" && i.from === "agent" ? { ...i, title: await namePeople(i.title, nameOf), body: await namePeople(i.body, nameOf) } : i,
    ),
  );

/** `backend` with every row's sender ({@link named}), and whoever the model wrote about, named. */
export function withNames(backend: FeedBackend, nameOf: (account: string) => Promise<string>): FeedBackend {
  return {
    ...backend,
    feed: async (filter, appKey) => {
      const page = await backend.feed(filter, appKey);
      return { ...page, items: await nameSaid(await named(page.items, nameOf), nameOf) };
    },
    chain: async (chain) => nameSaid(await named(await backend.chain(chain), nameOf), nameOf),
    ...(backend.situations && {
      situations: async () =>
        Promise.all(
          (await backend.situations!()).map(async (s) => {
            const [headline, summary, recommend, reason, draft] = await Promise.all(
              [s.headline, s.summary, s.recommend, s.reason, s.draft].map((text) => namePeople(text, nameOf)),
            );
            return { ...s, headline: headline!, summary: summary!, recommend: recommend!, reason: reason!, draft: draft! };
          }),
        ),
    }),
  };
}
