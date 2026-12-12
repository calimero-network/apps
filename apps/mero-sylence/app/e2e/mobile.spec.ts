/**
 * Sylence on a 375px phone: every signed-in page fits the screen (nothing
 * scrolls sideways) and every icon-only button is a 40px tap target.
 *
 * Its own account and workspace, signed up at phone size; the pages are
 * filled through the contract as in sylence.spec.ts.
 */
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { seedMeetings, withContract, withPasskey, type Seeded } from "./sylence.ts";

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

/**
 * Nothing in `root` reaches past the screen's right edge. The app frame clips
 * sideways, so a too-wide child is cut off without widening the page: the
 * page width alone does not see it. A child of a sideways scroller that fits
 * scrolls instead, and counts as fitting.
 */
async function nothingClipped(where: string, root: string): Promise<void> {
  const clipped = await page.evaluate(
    ([sel, width]) =>
      Array.from(document.querySelectorAll<HTMLElement>(`${sel}, ${sel} *`))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.right <= width + 0.5) return false;
          for (let p = el.parentElement; p; p = p.parentElement) {
            const x = getComputedStyle(p).overflowX;
            if ((x === "auto" || x === "scroll") && p.getBoundingClientRect().right <= width + 0.5) return false;
          }
          return true;
        })
        .map((el) => `${el.tagName.toLowerCase()}.${String(el.className)} ${Math.round(el.getBoundingClientRect().right)}`),
    [root, WIDTH] as const,
  );
  expect(clipped, `${where}: cut off at the right edge`).toEqual([]);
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
  await nothingClipped("a collection's results", '[data-testid="folder-page"]');
});

test("a collection's results with a review, the ranking and the export menu", async () => {
  const folderId = folderUrl.match(/#\/f\/([0-9a-f]+)/)![1]!;
  const criteria = ["Distributed systems and data modelling", "Communication with stakeholders"];
  await withContract(page, async (call) => {
    await call("setBrief", {
      folderId,
      brief: { role: "Senior backend engineer", needs: "Distributed systems", lookFor: "Ownership", questions: [], criteria: criteria.map((name) => ({ name, weight: 3 })) },
    });
    await call("saveReview", {
      folderId,
      meetingId: seeded.ids["Design sync"],
      review: {
        key: "e2e",
        candidate: "Alexandria Konstantinopoulou-Whitfield",
        name: "Alexandria Konstantinopoulou-Whitfield",
        model: "e2e",
        attitude: { score: 72, note: "Calm and curious throughout." },
        answers: [
          {
            question: "How would you shard a write-heavy table that keeps growing past a single primary's capacity?",
            score: 80,
            note: "Covered resharding.",
            confidence: 90,
            quotes: [{ seq: 0, startMs: 0, text: "https://internal.example.com/runbooks/resharding-a-very-long-unbroken-url-that-should-wrap" }],
          },
        ],
        criteria: criteria.map((name, i) => ({ name, score: 70 - i * 10, note: "" })),
        risk: "",
        summary: "A strong systems thinker who explains trade-offs clearly.",
      },
    });
  });
  await page.goto(`${folderUrl}/results`);
  await expect(page.getByTestId("lens-ranking")).toBeVisible();
  await expect(page.getByTestId("lens-review")).toBeVisible();
  await fitsThePhone("a collection's results, reviewed");
  await nothingClipped("a collection's results, reviewed", '[data-testid="folder-page"]');
  await page.getByTestId("lens-export").click();
  await expect(page.getByRole("menuitem", { name: "Copy as text" })).toBeVisible();
  await fitsThePhone("a collection's results, export menu open");
  await nothingClipped("the export menu", '[role="menu"]');
  await page.keyboard.press("Escape");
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
