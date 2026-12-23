/**
 * Chat and Issues with a person's Hyperfeed feed: Bob adds a feed only he can
 * open to his team's organization, connects both apps to it from their own
 * pages, and with every page closed what needs him still reaches it. He
 * answers Ann from the feed, as himself, once he has allowed it; and a
 * disconnected app sends nothing more.
 *
 * The organization, its channel and its board are made through mero-js:
 * cross-app.spec.ts covers making those in the apps.
 */
import { readFileSync } from "node:fs";

import { ORG_CAPABILITIES, passkeyConfirm } from "@calimero-network/mero-js";
import { expect, test, type Page } from "@playwright/test";

import { LOCAL_NODES, signUp, type Person } from "../../packages/merod-local/src/cluster.ts";

import { browse, holdPasskey, type Browsing } from "./browsing.ts";
import { SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

const CHAT = "com.calimero.chat";
const ISSUES = "com.calimero.mero-issue-tracker";
const FEED = "com.calimero.hyperfeed";

test.describe.configure({ mode: "serial" });

let ann: Person;
let bob: Person;
let browser: Browsing;
let chat = "";
let board = "";
let feed = "";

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
async function connect(app: "chat" | "issue-tracker", signIn: (page: Page) => Promise<void>): Promise<void> {
  const page = browser.page;
  const row = page.getByTestId(`connected-${app}`);
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    row.getByRole("button", { name: "Connect", exact: true }).click(),
  ]);
  await holdPasskey(popup, await bobsPasskey());
  await signIn(popup);
  await popup.getByTestId("feed-connect-confirm").click();
  await popup.getByTestId("feed-connect-done").click();
  await popup.close();
}

test.beforeAll(async () => {
  const seed = JSON.parse(readFileSync(SEED, "utf8")) as Seed;
  ann = await signUp("Ann", LOCAL_NODES[0]!);
  bob = await signUp("Bob", LOCAL_NODES[0]!);
  for (const who of [ann, bob])
    for (const mpk of [seed.chatMpk, seed.issuesMpk, seed.feedMpk])
      await who.client.packages.upload({ body: new Uint8Array(readFileSync(mpk)), contentType: "application/octet-stream" });
  const confirm = { confirm: passkeyConfirm(ann.passkey) };
  const { orgId: org } = await ann.client.orgs.create({ name: "Acme" });
  // Members may add apps here, a feed of their own included.
  await ann.client.orgs.capabilities({ org, capabilities: ORG_CAPABILITIES.CREATE_APP | ORG_CAPABILITIES.JOIN_OPEN_TEAMS }, confirm);
  const { token } = await ann.client.orgs.inviteCreate({ org, role: "member", teams: [] }, confirm);
  await bob.client.orgs.inviteRedeem({ token });
  await ann.client.orgs.memberMetadata({ org, account: ann.client.session!.accountId, metadata: { name: "Ann" } });
  chat = (await ann.client.apps.create({ package: CHAT, name: "launch", org, initArgs: { name: "launch" } })).appId;
  board = (await ann.client.apps.create({ package: ISSUES, name: "Web", org })).appId;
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

test("2. He connects Chat and Issues from their own pages", async () => {
  await connect("chat", async (page) => {
    await page.getByRole("button", { name: "Sign in", exact: true }).first().click();
    await page.getByTestId("signin-passkey").click();
  });
  await expect(browser.page.getByTestId("connected-chat")).toContainText("1 channel: #launch");
  await connect("issue-tracker", async (page) => {
    const passkey = page.getByTestId("signin-passkey");
    const landing = page.getByRole("button", { name: /sign in|open/i }).first();
    await expect(passkey.or(landing).first()).toBeVisible();
    if (!(await passkey.isVisible())) await landing.click();
    await passkey.click();
  });
  await expect(browser.page.getByTestId("connected-issue-tracker")).toContainText("1 board: Web");
});

test("3. With every page closed, a mention and an assigned issue reach his feed", async () => {
  await browser.page.close();
  const me = bob.client.session!.accountId;
  await say(ann, "<p>@bob can you look at the launch?</p>", [me]);
  await say(ann, "<p>Nothing for anyone here</p>");
  const issue = await call<string>(ann, board, "createIssue", {
    title: "Login loops on Safari",
    summary: "It never ends",
    impact: "Nobody gets in",
    repro: "Open it",
    resolutionCriteria: "It ends",
    priority: "high",
    labels: null,
  });
  await call(ann, board, "setAssignee", { issueId: issue, assignee: me });
  const page = (browser.page = await browser.context.newPage());
  await holdPasskey(page, await bobsPasskey());
  await page.goto(`${ORIGINS.feed}/`);
  await expect(page.getByText("can you look at the launch?").first()).toBeVisible();
  await expect(page.getByText("Login loops on Safari").first()).toBeVisible();
  await expect(page.getByText("Ann", { exact: false }).first()).toBeVisible();
  await expect(page.getByText("Nothing for anyone here")).toHaveCount(0);
});

test("4. He answers Ann from the feed, as himself, once he allows it", async () => {
  const page = browser.page;
  const row = page.locator("article, li").filter({ hasText: "can you look at the launch?" }).last();
  await row.getByPlaceholder("Write a reply…").fill("On it, Ann");
  await row.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(async () => (await messages(ann)).map((m) => [m.sender, m.text]), { timeout: 30_000 }).toContainEqual([
    bob.client.session!.accountId,
    "On it, Ann",
  ]);
});

test("5. Disconnected, Chat sends nothing more", async () => {
  await openSettings(browser.page);
  const row = browser.page.getByTestId("connected-chat");
  await row.getByRole("button", { name: "Disconnect", exact: true }).click();
  await row.getByRole("button", { name: "Disconnect Chat" }).click();
  await expect(row.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  await expect.poll(async () => (await bob.client.apps.view({ app: chat, method: "myFeed", args: {} })).result).toBeNull();
});
