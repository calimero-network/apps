// Hyperfeed Docs: a range of a Hyperfeed Sheets workbook and a Hyperfeed Design
// board, shown in a document. Whoever can open the document sees them, and what
// is edited there shows here.
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";
import { ORG_CAPABILITIES, passkeyConfirm } from "@calimero-network/mero-js";

import { LOCAL_NODES, signUp } from "../../packages/merod-local/src/cluster.ts";

import { holdPasskey } from "./browsing.ts";
import { call, openAs, passkeyOf, signIn } from "./connect.ts";
import { SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

test.setTimeout(150_000);

/** Two people of one organization, a document both can open, and a workbook and a board only Ivy can. */
async function office() {
  const seed = JSON.parse(readFileSync(SEED, "utf8")) as Seed;
  const [ivy, jon] = [await signUp("Ivy", LOCAL_NODES[0]!), await signUp("Jon", LOCAL_NODES[0]!)];
  for (const who of [ivy, jon])
    for (const mpk of [seed.docsMpk, seed.sheetsMpk, seed.designMpk])
      await who.client.packages.upload({ body: new Uint8Array(readFileSync(mpk)), contentType: "application/octet-stream" });
  const confirm = { confirm: passkeyConfirm(ivy.passkey) };
  const { orgId: org } = await ivy.client.orgs.create({ name: "Fabrikam" });
  await ivy.client.orgs.capabilities({ org, capabilities: ORG_CAPABILITIES.CREATE_APP | ORG_CAPABILITIES.JOIN_OPEN_TEAMS }, confirm);
  const { token } = await ivy.client.orgs.inviteCreate({ org, role: "member", teams: [] }, confirm);
  await jon.client.orgs.inviteRedeem({ token });
  for (const who of [ivy, jon]) await who.client.orgs.memberMetadata({ org, account: who.client.session!.accountId, metadata: { name: who.name } });

  const make = async (pkg: string, name: string, team: string) =>
    (await ivy.client.apps.create({ package: `com.calimero.${pkg}`, name, org, grants: [{ kind: "team", team }] })).appId;
  const { teamId: folder } = await ivy.client.orgs.teamCreate({ org, name: "Plans", join: "everyone" });
  const docs = await make("mero-drive-docs", "Plans", folder);
  await ivy.client.orgs.teamUpdate({ org, team: folder, metadata: { docsApp: docs } });
  // A team Jon is not in holds the workbook and the board.
  const { teamId: finance } = await ivy.client.orgs.teamCreate({ org, name: "Finance", join: "invite" });
  const book = await make("mero-sheets", "Budget", finance);
  const board = await make("mero-design", "Logo", finance);
  await call(ivy, board, "updateBoard", { name: "Logo", description: "" });
  await call(ivy, book, "initProject", { name: "Budget" });
  const doc = await call<string>(ivy, docs, "createDoc", { title: "Launch plan" });
  const address = `${ORIGINS.docs}/app/${org}/f/${folder}/d/${doc}`;
  await expect(call(jon, book, "listSheets", {})).rejects.toThrow();
  return { ivy, jon, org, folder, book, board, address };
}

const cell = (on: Page, row: number, col: number) => on.locator(`td[data-row="${row}"][data-col="${col}"]`);
async function write(on: Page, row: number, col: number, value: string) {
  await expect(on.getByText("Up to date")).toBeVisible();
  await cell(on, row, col).click();
  const bar = on.getByPlaceholder(/^Enter value or formula/);
  await bar.fill(value);
  await bar.press("Enter");
  await expect(cell(on, row, col)).toHaveText(value);
}
async function note(on: Page, words: string, dx: number) {
  const canvas = (await on.getByTestId("fabric-canvas").boundingBox())!;
  await on.getByTestId("tool-sticky").click();
  await on.mouse.click(canvas.x + canvas.width / 2 + dx, canvas.y + canvas.height / 3);
  await on.keyboard.type(words);
  await on.keyboard.press("Escape");
}

test("a sheet and a board show in a document, also to someone who can open neither, and follow edits", async ({ browser }) => {
  const { ivy, jon, address } = await office();
  const { page, context } = await openAs(browser, ivy, ORIGINS.docs);
  await page.goto(address);
  const body = page.locator(".bn-editor[contenteditable=true]");
  await body.click();

  /** Opens `item` from the / menu: the first time in an app it signs in there, and comes back to what was asked. */
  const pick = async (query: string, item: string, signedIn = false): Promise<Page> => {
    await page.keyboard.type(query);
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.getByRole("option", { name: item }).click()]);
    await holdPasskey(popup, await passkeyOf(ivy));
    if (!signedIn) await signIn(popup);
    await expect(popup.getByTestId("docs-picker")).toContainText("Show in Launch plan");
    return popup;
  };
  /** Adds what is picked; the page closes itself. */
  const add = async (popup: Page) => {
    const closed = popup.waitForEvent("close");
    await popup.getByTestId("docs-picker-confirm").click();
    await closed;
  };

  // A page closed with nothing picked leaves the document as it was.
  const unused = await pick("/sheet", "Spreadsheet");
  await unused.close();
  await expect(page.getByTestId("embed")).toHaveCount(0);

  const sheets = await pick("/sheet", "Spreadsheet", true);
  await sheets.getByText("Budget").first().click();
  await write(sheets, 0, 0, "Rent");
  await write(sheets, 0, 1, "1200");
  await expect(sheets.getByTestId("docs-picker")).toContainText("A1:B1 of Budget");
  await add(sheets);
  const table = page.getByRole("table", { name: "Budget" });
  await expect(table.getByRole("cell")).toHaveText(["Rent", "1200"]);

  const design = await pick("/design", "Design board");
  await design.getByText("Logo", { exact: true }).first().click();
  await note(design, "Logo", -250);
  await add(design);
  const picture = page.getByRole("img", { name: "Logo" });
  await expect(picture).toBeVisible();

  // Jon can open neither, and sees both; edits reach his page.
  const his = await openAs(browser, jon, ORIGINS.docs);
  await his.page.goto(address);
  const hisPicture = his.page.getByRole("img", { name: "Logo" });
  await expect(hisPicture).toBeVisible();
  const width = () => hisPicture.evaluate((img: HTMLImageElement) => img.naturalWidth);
  const before = await width();
  const hisTable = his.page.getByRole("table", { name: "Budget" });
  await expect(hisTable.getByRole("cell")).toHaveText(["Rent", "1200"]);

  const [open] = await Promise.all([context.waitForEvent("page"), page.getByRole("link", { name: "Open Budget in Hyperfeed Sheets" }).click()]);
  await write(open, 0, 1, "1350");
  await expect(hisTable.getByRole("cell")).toHaveText(["Rent", "1350"]);

  // Stopped where it is edited, it is taken off the document.
  await cell(open, 0, 0).click({ button: "right" });
  await open.getByTestId("action-open-links").click();
  await open.getByTestId("item-Publication").getByRole("button", { name: "Stop" }).click();
  await expect(his.page.getByText(/Someone stopped it/)).toBeVisible();
  await expect(hisTable).toHaveCount(0);
  await open.close();

  const [drawing] = await Promise.all([context.waitForEvent("page"), page.getByRole("link", { name: "Open Logo in Hyperfeed Design" }).click()]);
  await drawing.getByTestId("fabric-canvas").waitFor();
  await note(drawing, "Wider", 80);
  await expect.poll(width).toBeGreaterThan(before);
  await his.context.close();
});

test("a link copied in a sheet or a board becomes what it links to in a document, and shows it in a folder", async ({ browser }) => {
  const { ivy, jon, org, folder, book, board, address } = await office();
  const copied = (on: Page) => on.evaluate(() => navigator.clipboard.readText());

  const books = await openAs(browser, ivy, ORIGINS.sheets);
  await books.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await books.page.goto(`${ORIGINS.sheets}/?open=${book}`);
  await write(books.page, 0, 0, "Rent");
  await write(books.page, 0, 1, "1200");
  await cell(books.page, 0, 0).click({ button: "right" });
  await books.page.getByTestId("action-copy-link").click();
  await expect(books.page.getByText(/copied\. Anyone in this organization/)).toBeVisible();
  const range = await copied(books.page);
  expect(range).toMatch(new RegExp(`^${ORIGINS.sheets}/\\?open=${book}&item=.+#show-ticket=[0-9a-f]{48}$`));

  const boards = await openAs(browser, ivy, ORIGINS.design);
  await boards.context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await boards.page.goto(`${ORIGINS.design}/boards/${board}`);
  await boards.page.getByTestId("fabric-canvas").waitFor();
  await note(boards.page, "Logo", -250);
  await boards.page.getByTestId("options-btn").click();
  await boards.page.getByTestId("copy-embed-link").click();
  await expect(boards.page.getByText(/^Link copied/)).toBeVisible();
  const drawing = await copied(boards.page);
  // Its page is closed: the board itself answers.
  await boards.context.close();

  const { page, context } = await openAs(browser, ivy, ORIGINS.docs);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(address);
  const body = page.locator(".bn-editor[contenteditable=true]");
  await body.click();
  const paste = async (text: string) => {
    await page.evaluate((t) => navigator.clipboard.writeText(t), text);
    await page.keyboard.press("ControlOrMeta+v");
  };
  await paste(range);
  const table = page.getByRole("table", { name: "Budget" });
  await expect(table.getByRole("cell")).toHaveText(["Rent", "1200"]);
  await paste(drawing);
  const picture = page.getByRole("img", { name: "Logo" });
  await expect(picture).toBeVisible();
  expect(context.pages()).toHaveLength(1);

  // Jon can open neither, and sees both; an edit reaches his page.
  const his = await openAs(browser, jon, ORIGINS.docs);
  await his.page.goto(address);
  const hisTable = his.page.getByRole("table", { name: "Budget" });
  await expect(hisTable.getByRole("cell")).toHaveText(["Rent", "1200"]);
  await expect(his.page.getByRole("img", { name: "Logo" })).toBeVisible();
  await write(books.page, 0, 1, "1350");
  await expect(hisTable.getByRole("cell")).toHaveText(["Rent", "1350"]);

  // The folder keeps links beside its files: the same one, pasted on its page, and any address.
  const plans = `${ORIGINS.docs}/app/${org}/f/${folder}`;
  await page.goto(plans);
  await expect(page.getByRole("button", { name: "Add link" })).toBeVisible();
  const kept = page.getByTestId("folder-link");
  await page.keyboard.press("ControlOrMeta+v"); // the clipboard holds the board
  await expect(kept).toHaveText(/Logo.*Hyperfeed Design/);
  const add = async (link: string, name: string) => {
    await page.getByRole("button", { name: "Add link" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Address").fill(link);
    await dialog.getByLabel("Name (optional)").fill(name);
    await dialog.getByRole("button", { name: "Add link" }).click();
    await expect(dialog).toHaveCount(0);
  };
  await add(range, "");
  await add("example.com/venue", "Venue");
  await add(address, "The plan");
  await expect(kept).toHaveText([/The plan/, /Venue.*example\.com/, /Budget.*Hyperfeed Sheets/, /Logo/]);
  await expect(page.getByRole("link", { name: "Venue" })).toHaveAttribute("rel", "noopener noreferrer");
  await page.getByRole("link", { name: "The plan" }).click();
  await expect(page).toHaveURL(address);
  await expect(page.getByRole("img", { name: "Logo" })).toBeVisible();

  await his.page.goto(plans);
  await his.page.getByRole("button", { name: "Logo", exact: true }).click();
  await expect(his.page.getByRole("dialog").getByRole("img", { name: "Logo" })).toBeVisible();
  await his.page.keyboard.press("Escape");
  await his.page.getByRole("button", { name: "Budget", exact: true }).click();
  await expect(his.page.getByRole("dialog").getByRole("cell")).toHaveText(["Rent", "1350"]);

  // Opened as a page, the link is the place it names, and its secret is off the address.
  await books.page.goto(range);
  await expect(cell(books.page, 0, 0)).toHaveText("Rent");
  expect(books.page.url()).not.toContain("show-ticket");

  // Revoked, it is taken off the document, and works nowhere new.
  await cell(books.page, 0, 0).click({ button: "right" });
  await books.page.getByTestId("action-open-links").click();
  await books.page.getByTestId("item-EmbedLink").getByRole("button", { name: "Revoke" }).click();
  await expect(his.page.getByRole("dialog").getByText(/Someone stopped it/)).toBeVisible();
  await expect(page.getByText(/Someone stopped it/)).toBeVisible();
  await expect(table).toHaveCount(0);
  await body.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await paste(range);
  await expect(page.getByText(/This link no longer works/)).toBeVisible();

  // A link from another organization shows nothing, says so, and still gives the link.
  const { orgId } = await ivy.client.orgs.create({ name: "Contoso" });
  const { appId: theirs } = await ivy.client.apps.create({ package: "com.calimero.mero-design", name: "Theirs", org: orgId });
  const elsewhere = `${ORIGINS.design}/boards/${theirs}`;
  await paste(`${elsewhere}#show-ticket=${"0f".repeat(24)}`);
  await expect(page.getByText(/goes to another organization/)).toBeVisible();
  await expect(body.getByRole("link", { name: elsewhere })).toBeVisible();
  // What was pasted around it is still there.
  await expect(picture).toBeVisible();
  await his.context.close();
  await books.context.close();
});
