/**
 * Sylence on a 375px phone: every signed-in page fits the screen (nothing
 * scrolls sideways) and every icon-only button is a 40px tap target.
 *
 * Its own account and workspace, signed up at phone size; the pages are
 * filled through the contract as in sylence.spec.ts.
 */
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { seedMeetings, withPasskey, type Seeded } from "./sylence.ts";

const WIDTH = 375;

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let seeded: Seeded;
let folderUrl: string;

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({
    viewport: { width: WIDTH, height: 812 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  await context.addInitScript(() => localStorage.setItem("mero-sylence:tutorial-seen", "1"));
  page = await context.newPage();
  await withPasskey(context, page);
});

test.afterAll(async () => {
  await context?.close();
});

/** The page is no wider than the screen, and no visible icon-only button is under 40px. */
async function fitsThePhone(where: string): Promise<void> {
  // Let entrance animations settle before measuring.
  await page.waitForTimeout(400);
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scrollWidth, `${where}: page width`).toBeLessThanOrEqual(WIDTH);
  const small = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>(".icon-btn, .menu-button"))
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({ label: el.getAttribute("aria-label") ?? el.className, ...el.getBoundingClientRect().toJSON() }))
      .filter((r: { width: number; height: number }) => r.width < 40 || r.height < 40)
      .map((r: { label: string; width: number; height: number }) => `${r.label} ${Math.round(r.width)}x${Math.round(r.height)}`),
  );
  expect(small, `${where}: icon buttons under 40px`).toEqual([]);
}

test("signs up and makes a workspace at phone size", async () => {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign in" }).first().click();
  await page.getByTestId("signup-passkey").click();
  await page.getByTestId("signup-create").click();
  await page.getByRole("button", { name: "Start a workspace" }).click();
  await page.getByPlaceholder("e.g. Product team").fill("A workspace with a rather long name for a phone");
  await page.getByPlaceholder("e.g. Alex").fill("Eve");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByTestId("empty-meetings")).toBeVisible({ timeout: 60_000 });
  await fitsThePhone("empty meetings");
});

test("meetings list", async () => {
  seeded = await seedMeetings(page, [
    {
      title: "Quarterly planning with the whole product and design team",
      platform: "zoom",
      summary: "The roadmap for the next quarter is agreed.",
      lines: [
        { speaker: "you", text: "Let's go through the roadmap for the next quarter." },
        { speaker: "others", text: "Sam will send the updated timeline by Friday." },
      ],
      actions: [{ text: "Send the updated timeline to everyone on the team", assignee: "Sam", seq: 1 }],
    },
    {
      title: "Design sync",
      platform: "meet",
      lines: [{ speaker: "others", text: "The record button stays the only big thing." }],
      actions: [{ text: "Draw the sheet", assignee: "Alex", seq: 0 }],
    },
  ]);
  await expect(page.getByTestId("meeting-row")).toHaveCount(2);
  await fitsThePhone("meetings list");
});

test("a meeting", async () => {
  await page.goto(`/#/m/${seeded.ids["Quarterly planning with the whole product and design team"]}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("segment").first()).toBeVisible();
  await fitsThePhone("a meeting");
  await page.getByTestId("export-menu").click();
  await expect(page.getByRole("menuitem", { name: "Copy as Markdown" })).toBeVisible();
  await fitsThePhone("a meeting, export menu open");
  await page.keyboard.press("Escape");
});

test("open action items", async () => {
  await page.goto("/#/actions");
  await expect(page.getByTestId("open-action").first()).toBeVisible();
  await fitsThePhone("open action items");
  await page.getByRole("radio", { name: "By person" }).click();
  await expect(page.getByTestId("open-action-person").first()).toBeVisible();
  await fitsThePhone("open action items by person");
});

test("collections and a collection's results", async () => {
  await page.goto("/#/collections");
  await page.getByTestId("new-interview-folder").click();
  const dialog = page.getByTestId("new-folder-dialog");
  await dialog.getByTestId("folder-name").fill("Senior backend engineer, platform team");
  await fitsThePhone("new collection dialog");
  await dialog.getByTestId("create-folder").click();
  await expect(page).toHaveURL(/#\/f\/[0-9a-f]+$/);
  folderUrl = page.url();
  await page.getByTestId("add-calls").click();
  await page.getByTestId("add-call").filter({ hasText: "Design sync" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("folder-call")).toHaveCount(1);
  await fitsThePhone("a collection's calls");

  await page.goto("/#/collections");
  await expect(page.getByTestId("folder-card")).toHaveCount(1);
  await fitsThePhone("collections");

  await page.goto(`${folderUrl}/results`);
  await expect(page.getByTestId("lens-runner")).toBeVisible();
  await fitsThePhone("a collection's results");
});

test("people", async () => {
  await page.goto("/#/people");
  await expect(page.getByTestId("member-row").first()).toBeVisible();
  await fitsThePhone("people");
});

test("plan", async () => {
  await page.goto("/#/plan");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await fitsThePhone("plan");
  await page.getByRole("button", { name: "account menu" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await fitsThePhone("account menu");
});
