/** Connecting apps to a person's Hyperfeed feed, in the pages a person uses. */
import { expect, type Browser, type Page } from "@playwright/test";

import type { Person } from "../../packages/merod-local/src/cluster.ts";

import { browse, holdPasskey, type Browsing } from "./browsing.ts";
import { ORIGINS } from "./origins.ts";

export const now = () => String(Math.floor(Date.now() / 1000));

export async function call<T>(as: Person, app: string, method: string, args: Record<string, unknown>): Promise<T> {
  return (await as.client.apps.call({ app, method, args })).result as T;
}

/** The count `who`'s last page started from. */
const started = new WeakMap<Person, number>();
/** More ceremonies than one page runs. */
const PAGE_CEREMONIES = 1_000;

/**
 * `who`'s passkey for a page of its own. The cluster refuses a passkey whose
 * signature count did not go up, as a page's older copy would: each page starts
 * past all the last one signed, however soon after it is opened.
 */
export const passkeyOf = async (who: Person) => {
  const signCount = Math.max(Number(now()), (started.get(who) ?? 0) + PAGE_CEREMONIES);
  started.set(who, signCount);
  return { ...(await who.passkey.toBrowser()), signCount };
};

export async function openSettings(page: Page): Promise<void> {
  await page.goto(`${ORIGINS.feed}/settings/apps`);
  await expect(page.getByRole("heading", { name: "Connected apps" }).first()).toBeVisible();
}

/** Clicks `done`, which closes `popup`: often before the click is reported done, so what is checked is that it closed. */
export async function finish(popup: Page, done: string): Promise<void> {
  await popup.getByTestId(done).waitFor();
  const closed = popup.waitForEvent("close");
  await popup.getByTestId(done).click().catch(() => {});
  await closed;
}

/** Opens `app` from Hyperfeed's settings: it signs in and connects by itself, which its row then `says`. */
export async function connect(page: Page, who: Person, app: string, says: string): Promise<void> {
  const row = page.getByTestId(`connected-${app}`);
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    row.getByRole("button", { name: "Open", exact: true }).click(),
  ]);
  await holdPasskey(popup, await passkeyOf(who));
  await expect(row).toContainText(says);
  await popup.close();
}

/** Signs in with the passkey: on Hyperfeed's page, where an app sends someone signed out, or on the app's own. */
export async function signIn(page: Page): Promise<void> {
  const passkey = page.getByTestId("signin-passkey");
  const landing = page.getByRole("button", { name: /sign in|open/i }).first();
  await expect(passkey.or(landing).first()).toBeVisible();
  if (!(await passkey.isVisible())) await landing.click();
  await passkey.click();
}

/** Opens the app at `origin` signed out: Hyperfeed signs the person in and sends the tab back, which signs in there too. */
export async function signInThroughHyperfeed(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/`);
  await page.waitForURL(`${ORIGINS.feed}/**`);
  await page.getByTestId("signin-passkey").click();
  await page.waitForURL(`${origin}/**`);
  await expect(page.getByTestId("signin-passkey")).toHaveCount(0);
}

/** `who`, in a browser of their own, signed in to `origin` by way of Hyperfeed. */
export async function openAs(chromium: Browser, who: Person, origin: string): Promise<Browsing> {
  const theirs = await browse(chromium, await passkeyOf(who));
  await signInThroughHyperfeed(theirs.page, origin);
  return theirs;
}

/** Gives `who` a feed of their own in the organization named `org`, from Hyperfeed's page; answers its id. */
export async function addFeed(page: Page, who: Person, org: string): Promise<string> {
  // Their first feed, in an organization of its own, as Hyperfeed makes one.
  const { orgId } = await who.client.orgs.create({ name: who.name });
  await who.client.apps.create({ package: "com.calimero.hyperfeed", name: "My feed", org: orgId });
  await page.goto(`${ORIGINS.feed}/`);
  await page.getByTestId("signin-passkey").click();
  await expect(page.getByTestId("signin-passkey")).toHaveCount(0);
  await page.getByText("My feed").first().click();
  await openSettings(page);
  await page.getByTestId("connect-existing-org").click();
  await page.getByRole("button", { name: new RegExp(org) }).click();
  await expect(page.getByText(`This feed is in ${org}.`)).toBeVisible();
  // Hyperfeed remembers the feed that is open.
  return page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith("hyperfeed:feed:"))?.[1] ?? "");
}
