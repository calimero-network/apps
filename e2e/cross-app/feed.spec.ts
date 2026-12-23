/**
 * Chat, Issues, CRM and Calendar with a person's Hyperfeed feed: Bob adds a feed only he can
 * open to his team's organization, connects each app to it from their own
 * pages, and with every page closed what needs him still reaches it. He
 * answers Ann from the feed, as himself, once he has allowed it; and a
 * disconnected app sends nothing more.
 *
 * The organization and what is in it are made through mero-js:
 * cross-app.spec.ts covers making those in the apps.
 */
import { readFileSync } from "node:fs";

import { ORG_CAPABILITIES, passkeyConfirm } from "@calimero-network/mero-js";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { LOCAL_NODES, signUp, type Person } from "../../packages/merod-local/src/cluster.ts";

import { browse, holdPasskey, type Browsing } from "./browsing.ts";
import { SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

const CHAT = "com.calimero.chat";
const ISSUES = "com.calimero.mero-issue-tracker";
const CRM = "com.calimero.mero-crm";
const CALENDAR = "com.calimero.mero-calendar";
const FEED = "com.calimero.hyperfeed";

test.describe.configure({ mode: "serial" });

let ann: Person;
let bob: Person;
let browser: Browsing;
let chat = "";
let board = "";
let pipeline = "";
let calendar = "";
let feed = "";
let deal = "";

const now = () => String(Math.floor(Date.now() / 1000));

async function call<T>(as: Person, app: string, method: string, args: Record<string, unknown>): Promise<T> {
  return (await as.client.apps.call({ app, method, args })).result as T;
}

const say = (as: Person, message: string, mentions: string[] = []) =>
  call(as, chat, "sendMessage", {
    message,
    mentions,
    mentionsUsernames: mentions.map(() => "bob"),
    parentMessage: null,
    timestamp: now(),
    files: null,
    images: null,
  });

async function messages(as: Person): Promise<{ sender: string; text: string }[]> {
  const args = { parentMessage: null, limit: 20, offset: 0, searchTerm: null };
  const { result } = await as.client.apps.view({ app: chat, method: "getMessages", args });
  return (result as { messages: { sender: string; text: string }[] }).messages;
}

/**
 * Bob's passkey for a page of its own. The cluster refuses a passkey whose
 * signature count went back, as a page's older copy would: each starts past the last.
 */
const bobsPasskey = async () => ({ ...(await bob.passkey.toBrowser()), signCount: Number(now()) });

async function openSettings(page: Page): Promise<void> {
  await page.goto(`${ORIGINS.feed}/settings/apps`);
  await expect(page.getByRole("heading", { name: "Connected apps" }).first()).toBeVisible();
}

/** Connects `app` from Hyperfeed's settings, in the page it opens, and closes that page. */
async function connect(app: "chat" | "issue-tracker" | "crm" | "calendar", signIn: (page: Page) => Promise<void>): Promise<void> {
  const page = browser.page;
  const row = page.getByTestId(`connected-${app}`);
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    row.getByRole("button", { name: "Connect", exact: true }).click(),
  ]);
  await holdPasskey(popup, await bobsPasskey());
  await signIn(popup);
  await popup.getByTestId("feed-connect-confirm").click();
  // Back to Hyperfeed: the app's page closes itself, often before the click is
  // reported done, so what is checked is that it closed.
  await popup.getByTestId("feed-connect-done").waitFor();
  const closed = popup.waitForEvent("close");
  await popup.getByTestId("feed-connect-done").click().catch(() => {});
  await closed;
}

/** Ann, in a browser of her own, signed in to `origin`. */
async function annIn(chromium: Browser, origin: string): Promise<Browsing> {
  const hers = await browse(chromium, { ...(await ann.passkey.toBrowser()), signCount: Number(now()) });
  await hers.page.goto(origin);
  await hers.page.getByRole("button", { name: "Sign in", exact: true }).first().click();
  await hers.page.getByTestId("signin-passkey").click();
  return hers;
}

/** Signs in with the passkey, from the app's landing page or its dialog. */
async function signIn(page: Page): Promise<void> {
  const passkey = page.getByTestId("signin-passkey");
  const landing = page.getByRole("button", { name: /sign in|open/i }).first();
  await expect(passkey.or(landing).first()).toBeVisible();
  if (!(await passkey.isVisible())) await landing.click();
  await passkey.click();
}

test.beforeAll(async () => {
  const seed = JSON.parse(readFileSync(SEED, "utf8")) as Seed;
  ann = await signUp("Ann", LOCAL_NODES[0]!);
  bob = await signUp("Bob", LOCAL_NODES[0]!);
  for (const who of [ann, bob])
    // Confidential Inference first: a feed is created with one of its own.
    for (const mpk of [seed.inferenceMpk, seed.chatMpk, seed.issuesMpk, seed.crmMpk, seed.calendarMpk, seed.feedMpk])
      await who.client.packages.upload({ body: new Uint8Array(readFileSync(mpk)), contentType: "application/octet-stream" });
  const confirm = { confirm: passkeyConfirm(ann.passkey) };
  const { orgId: org } = await ann.client.orgs.create({ name: "Acme" });
  // Members may add apps here, a feed of their own included.
  await ann.client.orgs.capabilities({ org, capabilities: ORG_CAPABILITIES.CREATE_APP | ORG_CAPABILITIES.JOIN_OPEN_TEAMS }, confirm);
  const { token } = await ann.client.orgs.inviteCreate({ org, role: "member", teams: [] }, confirm);
  await bob.client.orgs.inviteRedeem({ token });
  for (const who of [ann, bob]) await who.client.orgs.memberMetadata({ org, account: who.client.session!.accountId, metadata: { name: who.name } });
  chat = (await ann.client.apps.create({ package: CHAT, name: "launch", org, initArgs: { name: "launch" } })).appId;
  board = (await ann.client.apps.create({ package: ISSUES, name: "Web", org })).appId;
  pipeline = (await ann.client.apps.create({ package: CRM, name: "Sales", org })).appId;
  calendar = (await ann.client.apps.create({ package: CALENDAR, name: "Team", org })).appId;
});

test.beforeAll(async ({ browser: chromium }) => {
  browser = await browse(chromium, await bobsPasskey());
});

test.afterAll(async () => {
  await browser?.context.close();
});

test("1. Bob adds a feed to his team's organization, and only he can open it", async () => {
  const page = browser.page;
  // His first feed, in an organization of its own, as Hyperfeed makes one.
  const { orgId } = await bob.client.orgs.create({ name: "Bob" });
  await bob.client.apps.create({ package: FEED, name: "My feed", org: orgId });
  await page.goto(`${ORIGINS.feed}/`);
  await page.getByRole("button", { name: /open your feed|sign in/i }).first().click();
  await page.getByTestId("signin-passkey").click();
  await expect(page.getByTestId("signin-passkey")).toHaveCount(0);
  await page.getByText("My feed").first().click();
  await openSettings(page);
  await page.getByTestId("connect-existing-org").click();
  await page.getByRole("button", { name: /Acme/ }).click();
  await expect(page.getByText("This feed is in Acme.")).toBeVisible();

  // Hyperfeed remembers the feed that is open.
  feed = await page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith("hyperfeed:feed:"))?.[1] ?? "");
  expect(feed, "no feed is open").not.toBe("");
  await expect(ann.client.apps.view({ app: feed, method: "connections", args: {} })).rejects.toThrow();
});

test("2. He connects each app from its own page", async () => {
  await connect("chat", signIn);
  await expect(browser.page.getByTestId("connected-chat")).toContainText("1 channel: #launch");
  await connect("issue-tracker", signIn);
  await expect(browser.page.getByTestId("connected-issue-tracker")).toContainText("1 project: Web");
  await connect("crm", signIn);
  await expect(browser.page.getByTestId("connected-crm")).toContainText("1 pipeline: Sales");
  await connect("calendar", signIn);
  await expect(browser.page.getByTestId("connected-calendar")).toContainText("1 calendar: Team");
});

test("3. With every page closed, what needs him in each app reaches his feed", async ({ browser: chromium }) => {
  await browser.page.close();
  const me = bob.client.session!.accountId;
  // In Chat's own page, just signed in: who a message mentions is the page's to work out.
  const inChat = await annIn(chromium, ORIGINS.chat);
  await inChat.page.getByRole("button", { name: "Continue" }).click();
  await inChat.page.getByTestId("channel-item").filter({ hasText: "launch" }).click();
  await inChat.page.locator("[contenteditable=true]").first().click();
  await inChat.page.keyboard.type("@bo");
  await inChat.page.getByText("@Bob", { exact: true }).click();
  await inChat.page.keyboard.type(" can you look at the launch?");
  await inChat.page.getByRole("button", { name: "Send message" }).click();
  await expect.poll(async () => (await messages(ann)).length).toBe(1);
  await inChat.context.close();
  await say(ann, "<p>Nothing for anyone here</p>");
  const issue = await call<string>(ann, board, "createIssue", {
    kind: "Bug",
    title: "Login loops on Safari",
    summary: "It never ends",
    impact: "Nobody gets in",
    repro: "Open it",
    resolutionCriteria: "It ends",
    priority: "high",
    labels: null,
  });
  // By his name, as the page offers him.
  const inIssues = await annIn(chromium, ORIGINS.issues);
  await inIssues.page.getByRole("button", { name: "Select a workspace" }).click();
  await inIssues.page.getByText("Acme").first().click();
  await inIssues.page.getByText("Login loops on Safari").click();
  await inIssues.page.getByTestId("field-assignee").fill("Bob");
  await inIssues.page.getByTestId("action-set_assignee").click();
  await expect.poll(async () => ((await ann.client.apps.view({ app: board, method: "getIssue", args: { issueId: issue } })).result as { issue: { assignee: string | null } }).issue.assignee).not.toBeNull();
  await inIssues.context.close();
  deal = await call<string>(ann, pipeline, "createDeal", {
    title: "Acme rollout",
    value: "900",
    organization: "Acme",
    contactId: null,
    stageId: "stage-lead",
    owner: me,
    expectedClose: null,
    source: "",
  });
  const tomorrow = Date.now() + 86_400_000;
  await call(ann, calendar, "createEvent", {
    eventData: {
      title: "Launch review",
      description: "",
      start: new Date(tomorrow).toISOString(),
      end: new Date(tomorrow + 3_600_000).toISOString(),
      event_type: "event",
      color: "",
      peers: [me],
    },
  });
  const page = (browser.page = await browser.context.newPage());
  await holdPasskey(page, await bobsPasskey());
  await page.goto(`${ORIGINS.feed}/`);
  // The brief leads with three decisions and folds the fourth.
  await page.getByRole("button", { name: /more, less pressing/ }).click();
  await expect(page.getByText("can you look at the launch?").first()).toBeVisible();
  await expect(page.getByText("Login loops on Safari").first()).toBeVisible();
  await expect(page.getByText("Your deal now: Acme rollout").first()).toBeVisible();
  await expect(page.getByText("Invited you to Launch review").first()).toBeVisible();
  await expect(page.getByText("Ann", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("Nothing for anyone here")).toHaveCount(0);
});

test("4. Turned on, Hyperfeed says what it would do and drafts his reply", async () => {
  const page = browser.page;
  await page.getByRole("button", { name: "Turn on" }).click();
  // The stand-in's words (inference-stand-in): there is no model on merod local.
  const card = page.locator("li").filter({ hasText: "Ann is waiting for you in #launch" }).last();
  await expect(card).toContainText("Hyperfeed recommends", { timeout: 30_000 });
  await expect(card).toContainText("can you look at the launch?");
  await expect(card.getByPlaceholder("Write a reply…")).toHaveValue("Thanks Ann, I am on it and will come back to you today.");
  // Drafted, not sent.
  expect((await messages(ann)).every((m) => m.sender !== bob.client.session!.accountId)).toBe(true);
});

test("5. He answers Ann from the feed, as himself, once he allows it", async () => {
  const page = browser.page;
  const row = page.locator("article, li").filter({ hasText: "can you look at the launch?" }).last();
  await row.getByPlaceholder("Write a reply…").fill("On it, Ann");
  await row.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(async () => (await messages(ann)).map((m) => [m.sender, m.text]), { timeout: 30_000 }).toContainEqual([
    bob.client.session!.accountId,
    "On it, Ann",
  ]);
  // An invitation has nothing to answer: reading it settles it.
  const invited = page.locator("article, li").filter({ hasText: /invited you to Launch review/i }).last();
  await invited.getByRole("button", { name: "Got it" }).click();
  await expect(page.getByRole("button", { name: "Got it" })).toHaveCount(0);
  // A note on the deal he was given, allowed for that pipeline on its own.
  const given = page.locator("article, li").filter({ hasText: /your deal now: Acme rollout/i }).last();
  await given.getByPlaceholder("Write a reply…").fill("Calling them today");
  await given.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(
      async () => {
        const { result } = await ann.client.apps.view({ app: pipeline, method: "getDeal", args: { dealId: deal } });
        return (result as { notes: { author: string; body: string }[] }).notes.map((n) => [n.author, n.body]);
      },
      { timeout: 30_000 },
    )
    .toContainEqual([bob.client.session!.accountId, "Calling them today"]);
});

test("6. Disconnected, Chat sends nothing more", async () => {
  await openSettings(browser.page);
  const row = browser.page.getByTestId("connected-chat");
  await row.getByRole("button", { name: "Disconnect", exact: true }).click();
  await row.getByRole("button", { name: "Disconnect Chat" }).click();
  await expect(row.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  await expect.poll(async () => (await bob.client.apps.view({ app: chat, method: "myFeed", args: {} })).result).toBeNull();
});
