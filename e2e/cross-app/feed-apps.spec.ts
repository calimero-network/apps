/**
 * Docs, Sheets, Design, Sign, Forms and Pass with a person's Hyperfeed feed, each connected
 * from its own page (feed.spec.ts has Chat, Issues, CRM and Calendar, and disconnecting):
 * what needs Bob in each reaches him with every page closed, and he answers from the feed
 * where the app has something to answer with. Then Ann connects a form to a Hyperfeed CRM
 * pipeline on CRM's own page, and the next response is a deal there by itself.
 */
import { readFileSync } from "node:fs";

import { ORG_CAPABILITIES, passkeyConfirm } from "@calimero-network/mero-js";
import { expect, test, type Page } from "@playwright/test";

import { LOCAL_NODES, signUp, type Person } from "../../packages/merod-local/src/cluster.ts";

import { browse, holdPasskey, type Browsing } from "./browsing.ts";
import { addFeed, call, connect, finish, openAs, passkeyOf, signIn } from "./connect.ts";
import { SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

test.describe.configure({ mode: "serial" });

let ann: Person;
let bob: Person;
let browser: Browsing;
let org = "";
let feed = "";
let form = "";
const app = { docs: "", sheets: "", design: "", sign: "", forms: "", pass: "", crm: "" };

async function read<T>(as: Person, id: string, method: string, args: Record<string, unknown> = {}): Promise<T> {
  return (await as.client.apps.view({ app: id, method, args })).result as T;
}

const titles = async () =>
  (await read<{ items: { title: string }[] }>(bob, feed, "feed", { filter: "all", appKey: "", limit: 50, before: "0" })).items.map((i) => i.title);

/** Answers the row about `about` from the feed, as a person would. */
async function answer(page: Page, about: string, text: string): Promise<void> {
  const row = page.locator("article, li").filter({ hasText: about }).last();
  await row.getByPlaceholder("Write a reply…").fill(text);
  await row.getByRole("button", { name: "Send", exact: true }).click();
}

test.beforeAll(async ({ browser: chromium }) => {
  const seed = JSON.parse(readFileSync(SEED, "utf8")) as Seed;
  ann = await signUp("Ann", LOCAL_NODES[0]!);
  bob = await signUp("Bob", LOCAL_NODES[0]!);
  const mpks = [seed.inferenceMpk, seed.feedMpk, seed.crmMpk, seed.docsMpk, seed.sheetsMpk, seed.designMpk, seed.signMpk, seed.formsMpk, seed.passMpk];
  for (const who of [ann, bob])
    for (const mpk of mpks)
      await who.client.packages.upload({ body: new Uint8Array(readFileSync(mpk)), contentType: "application/octet-stream" });
  const confirm = { confirm: passkeyConfirm(ann.passkey) };
  ({ orgId: org } = await ann.client.orgs.create({ name: "Acme" }));
  await ann.client.orgs.capabilities({ org, capabilities: ORG_CAPABILITIES.CREATE_APP | ORG_CAPABILITIES.JOIN_OPEN_TEAMS }, confirm);
  const { token } = await ann.client.orgs.inviteCreate({ org, role: "member", teams: [] }, confirm);
  await bob.client.orgs.inviteRedeem({ token });
  for (const who of [ann, bob]) await who.client.orgs.memberMetadata({ org, account: who.client.session!.accountId, metadata: { name: who.name } });
  const me = bob.client.session!.accountId;
  const make = async (pkg: string, name: string) => (await ann.client.apps.create({ package: `com.calimero.${pkg}`, name, org })).appId;

  // A folder is a team that names the instance holding its documents.
  const { teamId: folder } = await ann.client.orgs.teamCreate({ org, name: "Plans", join: "everyone" });
  app.docs = (
    await ann.client.apps.create({ package: "com.calimero.mero-drive-docs", name: "Plans", org, grants: [{ kind: "team", team: folder }] })
  ).appId;
  await ann.client.orgs.teamUpdate({ org, team: folder, metadata: { docsApp: app.docs } });
  app.sheets = await make("mero-sheets", "Budget");
  app.sign = await make("mero-sign", "Lease");
  await call(ann, app.sign, "setup", { isPrivate: false, contextName: "Lease" });
  await call(ann, app.sign, "addParticipant", { userIdStr: me, permission: "Sign" });
  app.forms = await make("mero-forms", "Marketing");
  await call(ann, app.forms, "setWorkspaceName", { name: "Marketing" });
  await call(ann, app.forms, "addTeamMember", { who: me });
  app.pass = await make("mero-pass", "Production");
  app.crm = await make("mero-crm", "Sales");
  // Bob's own board: its comments are his to hear of.
  app.design = (await bob.client.apps.create({ package: "com.calimero.mero-design", name: "Launch", org })).appId;
  await call(bob, app.design, "updateBoard", { name: "Launch", description: "" });

  form = await call<string>(ann, app.forms, "createForm", { title: "Contact us", description: "" });
  const field = (id: string, kind: string, label: string) => ({ id, kind, label, help: "", required: true, options: [] });
  await call(ann, app.forms, "updateForm", {
    formId: form,
    title: "Contact us",
    description: "",
    fields: [field("name", "text", "Name"), field("email", "email", "Email")],
  });
  browser = await browse(chromium, await passkeyOf(bob));
});

test.afterAll(async () => {
  await browser?.context.close();
});

const respond = (name: string, email: string) =>
  call(ann, app.forms, "submitResponse", {
    formId: form,
    answers: [
      { fieldId: "name", values: [name] },
      { fieldId: "email", values: [email] },
    ],
    source: "website",
  });

test("1. Each app connects by itself when Bob opens it", async () => {
  const page = browser.page;
  feed = await addFeed(page, bob, "Acme");
  for (const [key, says] of [
    ["drive-docs", "1 folder: Plans"],
    ["sheets", "1 spreadsheet: Budget"],
    ["design", "1 board: Launch"],
    ["sign", "1 agreement: Lease"],
    ["forms", "1 workspace: Marketing"],
    ["pass", "1 vault: Production"],
  ] as const) {
    await connect(page, bob, key, says);
  }
});

let doc = "";
let sheet = "";

test("2. With every page closed, what needs him in each app reaches his feed", async () => {
  await browser.page.close();
  doc = await call<string>(bob, app.docs, "createDoc", { title: "Launch plan" });
  await call(ann, app.docs, "addComment", { docId: doc, body: "Who owns the press list?" });

  sheet = await call<string>(bob, app.sheets, "createSheet", { name: "Costs" });
  const cell = { sheetId: sheet, rowId: "r1", colId: "c1" };
  const first = await call<string>(bob, app.sheets, "addComment", { ...cell, text: "Is this final?", parent: "" });
  await call(ann, app.sheets, "addComment", { ...cell, text: "Not until Friday", parent: first });

  await call(ann, app.design, "addComment", { id: "note-1", x: "0", y: "0", content: "Can the logo be bigger?", createdAt: String(Date.now()) });

  const { result: lease } = await ann.client.callWithBody(app.sign, "addFile", {}, new TextEncoder().encode("%PDF-1.7 Office lease"));
  await call(ann, app.sign, "uploadDocument", {
    name: "Office lease.pdf",
    pdfBlobIdStr: lease,
    signers: null,
    embeddings: null,
    extractedText: null,
    chunks: null,
  });

  await respond("Ada Lovelace", "ada@example.com");
  await call(ann, app.pass, "setRole", { account: bob.client.session!.accountId, role: "editor" });

  await expect
    .poll(titles, { timeout: 30_000 })
    .toEqual(
      expect.arrayContaining([
        "Commented on Launch plan",
        "Needs your signature: Office lease.pdf",
        "New response: Contact us",
        "Commented on Launch",
        expect.stringMatching(/Production/),
        expect.stringMatching(/ on /),
      ]),
    );
  const page = (browser.page = await browser.context.newPage());
  await holdPasskey(page, await passkeyOf(bob));
  await page.goto(`${ORIGINS.feed}/`);
  const more = page.getByRole("button", { name: /more, less pressing/ });
  await more.click();
  for (const text of ["Who owns the press list?", "Not until Friday", "Can the logo be bigger?", "Office lease.pdf", "Ada Lovelace"])
    await expect(page.getByText(text).first(), text).toBeVisible();
});

test("3. A document to sign opens in Sign, at that agreement", async () => {
  const card = browser.page.locator("li").filter({ hasText: "Office lease.pdf" }).last();
  const [sign] = await Promise.all([
    browser.context.waitForEvent("page"),
    card.getByRole("button", { name: "Open in Sign" }).click(),
  ]);
  await holdPasskey(sign, await passkeyOf(bob));
  // Signed in to Sign since connecting it.
  await expect(sign).toHaveURL(new RegExp(`/agreements/${app.sign}`));
  await expect(sign.getByText("Office lease.pdf").first()).toBeVisible();
  await sign.close();
});

test("4. He answers in Docs, Sheets and Design from the feed, as himself", async () => {
  const page = browser.page;
  const me = bob.client.session!.accountId;
  await answer(page, "Who owns the press list?", "I do");
  await expect
    .poll(async () => JSON.stringify(await read(ann, app.docs, "listComments", { docId: doc })), { timeout: 30_000 })
    .toMatch(new RegExp(`${me}[^}]*I do|I do[^}]*${me}`));
  await answer(page, "Not until Friday", "Friday works");
  await expect
    .poll(async () => JSON.stringify(await read(ann, app.sheets, "getComments", {})), { timeout: 30_000 })
    .toContain("Friday works");
  await answer(page, "Can the logo be bigger?", "Made it bigger");
  await expect
    .poll(async () => JSON.stringify(await read(ann, app.design, "getComments", {})), { timeout: 30_000 })
    .toContain("Made it bigger");
});

test("5. Ann connects the form to a pipeline on Hyperfeed CRM's own page, and its next response is a deal", async ({ browser: chromium }) => {
  const hers = await openAs(chromium, ann, ORIGINS.forms);
  const page = hers.page;
  await page.goto(`${ORIGINS.forms}/#/form/${form}/connect`);
  const workspace = page.getByRole("button", { name: /Marketing/ }).first();
  const choose = page.getByRole("button", { name: "Choose a pipeline" });
  await expect(workspace.or(choose).first()).toBeVisible();
  if (!(await choose.isVisible())) await workspace.click();
  const [popup] = await Promise.all([page.waitForEvent("popup"), choose.click()]);
  await holdPasskey(popup, await passkeyOf(ann));
  await signIn(popup);
  await expect(popup.getByLabel("Pipeline")).toHaveValue(app.crm);
  await popup.getByTestId("forms-connect-confirm").click();
  await finish(popup, "forms-connect-done");
  await expect(page.getByTestId("crm-linked").or(page.getByText("Saved", { exact: true })).first()).toBeVisible();
  await expect(page.getByTestId("crm-pipeline")).toContainText("Sales");

  await respond("Grace Hopper", "grace@example.com");
  await expect
    .poll(async () => JSON.stringify(await read(ann, app.crm, "listDeals", { stageId: null, status: null, owner: null })), { timeout: 30_000 })
    .toContain("Grace Hopper");
  await page.getByRole("tab", { name: /Responses/ }).click();
  await expect(page.getByText("In CRM", { exact: true }).last()).toBeVisible();

  // The one from before goes when she sends it.
  await page.getByText("Ada Lovelace").first().click();
  await page.getByRole("button", { name: "Send to CRM", exact: true }).click();
  await expect
    .poll(async () => JSON.stringify(await read(ann, app.crm, "listDeals", { stageId: null, status: null, owner: null })), { timeout: 30_000 })
    .toContain("Ada Lovelace");
  await hers.context.close();
});

test("6. A folder or a pipeline that knows its team connects the feeds of that team's people alone", async () => {
  const { teamId: team } = await ann.client.orgs.teamCreate({ org, name: "Leads", join: "invite" });
  const args = { feed, code: "c", name: "leads", team: null };
  for (const pkg of ["com.calimero.mero-drive-docs", "com.calimero.mero-crm"]) {
    const { appId } = await ann.client.apps.create({ package: pkg, name: "leads", org, initArgs: { team } });
    await expect(call(bob, appId, "connectFeed", args)).rejects.toMatchObject({ details: { code: "Invalid" } });
    await call(ann, appId, "connectFeed", args);
  }
});
