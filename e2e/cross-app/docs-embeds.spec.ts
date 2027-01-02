// Hyperfeed Docs: a range of a Hyperfeed Sheets workbook and a Hyperfeed Design
// board, shown in a document. Whoever can open the document sees them, and what
// is edited there shows here.
import { readFileSync } from "node:fs";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { ORG_CAPABILITIES, passkeyConfirm } from "@calimero-network/mero-js";

import { LOCAL_NODES, signUp, type Person } from "../../packages/merod-local/src/cluster.ts";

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
  const newDoc = async (title: string) =>
    `${ORIGINS.docs}/app/${org}/f/${folder}/d/${await call<string>(ivy, docs, "createDoc", { title })}`;
  const address = await newDoc("Launch plan");
  await expect(call(jon, book, "listSheets", {})).rejects.toThrow();
  return { ivy, jon, org, folder, book, board, address, newDoc };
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

/** Puts `text` on the clipboard, as copying the address bar does, and pastes it with the keyboard. */
async function paste(on: Page, text: string) {
  await on.evaluate((t) => navigator.clipboard.writeText(t), text);
  await on.keyboard.press("ControlOrMeta+v");
}
/** Pastes `address` and lets the window it opens do the rest: it takes no click there, only a sign-in the first time. */
async function pasteLive(on: Page, address: string, who: Person, signedIn = true) {
  const [popup] = await Promise.all([on.waitForEvent("popup"), paste(on, address)]);
  const closed = popup.isClosed() ? Promise.resolve() : popup.waitForEvent("close");
  if (!signedIn) {
    await holdPasskey(popup, await passkeyOf(who));
    await signIn(popup);
  }
  await closed;
}
const canPaste = (context: BrowserContext) => context.grantPermissions(["clipboard-read", "clipboard-write"]);

test("the address of a sheet or a board, pasted in a document or a folder, becomes what it names", async ({ browser }) => {
  const { ivy, jon, org, folder, book, board, address } = await office();

  // Each address is the one in the address bar.
  const books = await openAs(browser, ivy, ORIGINS.sheets);
  await books.page.goto(`${ORIGINS.sheets}/?open=${book}`);
  await write(books.page, 0, 0, "Rent");
  await write(books.page, 0, 1, "1200");
  await write(books.page, 1, 0, "Not shown");
  await expect(books.page).toHaveURL(new RegExp(`/mero-sheets/${book}/[\\w-]+$`));
  await cell(books.page, 0, 0).click();
  await cell(books.page, 0, 1).click({ modifiers: ["Shift"] });
  await expect(books.page).toHaveURL(/\?range=A1:B1$/);
  const range = books.page.url();

  const boards = await openAs(browser, ivy, ORIGINS.design);
  await boards.page.goto(`${ORIGINS.design}/boards/${board}`);
  await boards.page.getByTestId("fabric-canvas").waitFor();
  await note(boards.page, "Logo", -250);
  await expect(boards.page).toHaveURL(`${ORIGINS.design}/teams/${org}/projects/${board}`);
  const drawing = boards.page.url();
  await boards.context.close();

  const { page, context } = await openAs(browser, ivy, ORIGINS.docs);
  await canPaste(context);
  await page.goto(address);
  const body = page.locator(".bn-editor[contenteditable=true]");
  await body.click();
  await pasteLive(page, range, ivy, false);
  const table = page.getByRole("table", { name: "Budget" });
  await expect(table.getByRole("cell")).toHaveText(["Rent", "1200"]);
  await expect(page.getByText("Everyone who can open this document sees it.")).toBeVisible();
  await pasteLive(page, drawing, ivy, false);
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

  // Undone, it is the address again.
  await page.keyboard.press("ControlOrMeta+End");
  await pasteLive(page, range, ivy);
  await expect(table).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(table).toHaveCount(1);
  await expect(body.getByRole("link", { name: range })).toBeVisible();

  // The folder shows them too, pasted on its page or added in the dialog, beside any other link.
  const plans = `${ORIGINS.docs}/app/${org}/f/${folder}`;
  await page.goto(plans);
  await expect(page.getByRole("button", { name: "Add link" })).toBeVisible();
  const kept = page.getByTestId("folder-link");
  await pasteLive(page, drawing, ivy);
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
  await expect(kept.first()).toHaveText(/Budget.*Hyperfeed Sheets/);
  await add("example.com/venue", "Venue");
  await add(address, "The plan");
  await expect(kept).toHaveText([/The plan/, /Venue.*example\.com/, /Budget.*Hyperfeed Sheets/, /Logo/]);
  await expect(page.getByRole("link", { name: "Venue" })).toHaveAttribute("rel", "noopener noreferrer");

  await his.page.goto(plans);
  await his.page.getByRole("button", { name: "Logo", exact: true }).click();
  await expect(his.page.getByRole("dialog").getByRole("img", { name: "Logo" })).toBeVisible();
  await his.page.keyboard.press("Escape");
  await his.page.getByRole("button", { name: "Budget", exact: true }).click();
  await expect(his.page.getByRole("dialog").getByRole("cell")).toHaveText(["Rent", "1350"]);
  await his.context.close();
  await books.context.close();
});

test("a pasted address stays a link, and says why, when it can't be shown", async ({ browser }) => {
  const { ivy, jon, book, board, address, newDoc } = await office();
  // Jon may read the board, and not the workbook.
  const reads = { kind: "account", account: jon.client.session!.accountId } as const;
  const { grants } = await ivy.client.apps.get({ app: board });
  await ivy.client.apps.access({ app: board, grants: [...grants, reads] }, { confirm: passkeyConfirm(ivy.passkey) });
  const sheet = await call<string>(ivy, book, "createSheet", { name: "Sheet 1" });
  await call(ivy, book, "setCell", { sheetId: sheet, rowId: "0", colId: "0", rawValue: "Rent" });
  const budget = `${ORIGINS.sheets}/mero-sheets/${book}/${sheet}`;

  const his = await openAs(browser, jon, ORIGINS.docs);
  await canPaste(his.context);
  await his.page.goto(address);
  const body = his.page.locator(".bn-editor[contenteditable=true]");
  await body.click();
  await pasteLive(his.page, budget, jon, false);
  await expect(body.getByText(/This stays a link\. .*don't have access to it/)).toBeVisible();
  await expect(body.getByRole("link", { name: budget })).toBeVisible();
  await pasteLive(his.page, `${ORIGINS.design}/boards/${board}`, jon, false);
  await expect(body.getByText(/You can only view this board/)).toBeVisible();
  await his.context.close();

  const { page, context } = await openAs(browser, ivy, ORIGINS.docs);
  await canPaste(context);
  await page.goto(await newDoc("Budget review"));
  const hers = page.locator(".bn-editor[contenteditable=true]");
  await hers.click();
  // Of another organization.
  const { orgId } = await ivy.client.orgs.create({ name: "Contoso" });
  const { appId: theirs } = await ivy.client.apps.create({ package: "com.calimero.mero-sheets", name: "Theirs", org: orgId });
  await call(ivy, theirs, "initProject", { name: "Theirs" });
  const first = await call<string>(ivy, theirs, "createSheet", { name: "Sheet 1" });
  await call(ivy, theirs, "setCell", { sheetId: first, rowId: "0", colId: "0", rawValue: "Secret" });
  await pasteLive(page, `${ORIGINS.sheets}/mero-sheets/${theirs}/${first}`, ivy, false);
  await expect(hers.getByText(/It is in another organization/)).toBeVisible();

  // A browser that opens no window from a paste: one click shows it, in the same place.
  await page.evaluate(() => {
    const open = window.open.bind(window);
    window.open = (...args) => {
      window.open = open;
      return args.length > 9 ? open(...args) : null;
    };
  });
  await paste(page, budget);
  await expect(hers.getByText(/Your browser kept Hyperfeed Sheets from opening/)).toBeVisible();
  const [popup] = await Promise.all([page.waitForEvent("popup"), hers.getByTestId("show-live").last().click()]);
  // The address was in the document already, so Sheets asks before it shows it.
  await popup.getByTestId("docs-picker-confirm").click();
  if (!popup.isClosed()) await popup.waitForEvent("close");
  await expect(page.getByRole("table", { name: "Budget" }).getByRole("cell")).toHaveText(["Rent"]);
  await expect(hers.getByText("Secret")).toHaveCount(0);

  // The same addresses, opened by hand as if a document had asked, send nothing.
  const alone = await context.newPage();
  await alone.goto(`${budget}#show-in-docs`);
  await expect(alone.getByText(/Hyperfeed Docs did not answer/)).toBeVisible();
  expect(await call<unknown[]>(ivy, book, "getPublications", {})).toHaveLength(1);
  await context.close();
});
