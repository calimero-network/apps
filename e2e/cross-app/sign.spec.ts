// Hyperfeed Sign: a document one person uploads to an agreement is signed by
// another, in the browser: the document stays the file she uploaded, and both
// see who signed it and can save a copy with the signature on it.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { ORG_CAPABILITIES, passkeyConfirm } from "@calimero-network/mero-js";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { LOCAL_NODES, signUp, type Person } from "../../packages/merod-local/src/cluster.ts";

import { call, openAs } from "./connect.ts";
import { SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

/** How many dark pixels the shown page has in the box a signature was placed in, around `at`. */
const inkAround = (page: Page, at: { x: number; y: number }) =>
  page.locator("canvas").first().evaluate((canvas: HTMLCanvasElement, { x, y }) => {
    const scale = canvas.width / canvas.clientWidth;
    const { data } = canvas.getContext("2d")!.getImageData((x - 60) * scale, (y - 30) * scale, 120 * scale, 60 * scale);
    return data.filter((value, i) => i % 4 === 0 && value < 200).length;
  }, at);

/** Signs the open document with a drawn signature, placed around `at`. */
async function sign(page: Page, at: { x: number; y: number }) {
  await page.getByTestId("sign-document").click();
  await page.getByTestId("consent-checkbox").click();
  await page.getByTestId("consent-accept").click();
  await page.getByTestId("draw-signature").click();
  const pad = (await page.getByTestId("signature-pad").boundingBox())!;
  await page.mouse.move(pad.x + pad.width * 0.3, pad.y + pad.height * 0.6);
  await page.mouse.down();
  await page.mouse.move(pad.x + pad.width * 0.5, pad.y + pad.height * 0.3, { steps: 8 });
  await page.mouse.move(pad.x + pad.width * 0.7, pad.y + pad.height * 0.6, { steps: 8 });
  await page.mouse.up();
  await page.getByTestId("save-signature").click();
  await expect(page.getByText("Click on the document to place your signature")).toBeVisible();
  await page.locator("canvas").first().click({ position: at });
  await page.getByTestId("save-signed-document").click();
}

test("someone added to an agreement agrees to sign electronically, draws a signature and saves it: everyone sees it on the file that was uploaded", async ({ browser }) => {
  const { signMpk } = JSON.parse(readFileSync(SEED, "utf8")) as Seed;
  const [una, vic] = [await signUp("Una", LOCAL_NODES[0]!), await signUp("Vic", LOCAL_NODES[0]!)];
  for (const who of [una, vic]) await who.client.packages.upload({ body: new Uint8Array(readFileSync(signMpk)), contentType: "application/octet-stream" });
  const confirm = { confirm: passkeyConfirm(una.passkey) };
  const { orgId: org } = await una.client.orgs.create({ name: "Tailspin" });
  await una.client.orgs.capabilities({ org, capabilities: ORG_CAPABILITIES.CREATE_APP | ORG_CAPABILITIES.JOIN_OPEN_TEAMS }, confirm);
  const { token } = await una.client.orgs.inviteCreate({ org, role: "member", teams: [] }, confirm);
  await vic.client.orgs.inviteRedeem({ token });
  const { appId } = await una.client.apps.create({ package: "com.calimero.mero-sign", name: "Lease", org });
  await call(una, appId, "setup", { isPrivate: false, contextName: "Lease" });
  await call(una, appId, "addParticipant", { userIdStr: vic.client.session!.accountId, permission: "Sign" });
  const open = async (who: Person) => {
    const at = await openAs(browser, who, ORIGINS.sign);
    await at.page.goto(`${ORIGINS.sign}/agreements/${appId}`);
    return at;
  };

  const hers = await open(una);
  const paper = await hers.context.newPage();
  await paper.setContent("<h1>Lease</h1><p>Signed</p>");
  const pdf = await paper.pdf();
  await paper.close();
  await hers.page.getByRole("button", { name: "Upload a document" }).click();
  await hers.page.locator("input[type=file]").first().setInputFiles({ name: "lease.pdf", mimeType: "application/pdf", buffer: pdf });
  await hers.page.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(hers.page.getByTestId("document-card")).toContainText("Awaiting signatures");

  const { page, context } = await open(vic);
  await page.getByTestId("document-card").click();
  await sign(page, { x: 200, y: 200 });

  // He sees his signature and that one more is waited for.
  await expect.poll(() => inkAround(page, { x: 200, y: 200 })).toBeGreaterThan(20);
  await expect(page.getByTestId("signature-row")).toHaveCount(1);
  await expect(page.getByTestId("signers")).toContainText("Signed by 1 of 2");
  await expect(page.getByTestId("sign-document")).toHaveCount(0);

  // Una's open page follows. Her document is the file she uploaded.
  const card = hers.page.getByTestId("document-card");
  await expect(card).toContainText("1 of 2 signed");
  await card.click();
  await expect(hers.page.getByTestId("signature-row")).toHaveCount(1);
  await expect(hers.page.getByTestId("integrity-warning")).toHaveCount(0);
  await expect.poll(() => inkAround(hers.page, { x: 200, y: 200 })).toBeGreaterThan(20);
  const saved = async (button: Locator) => {
    const [download] = await Promise.all([hers.page.waitForEvent("download"), button.click()]);
    return readFileSync(await download.path());
  };
  const original = await saved(hers.page.getByRole("button", { name: "Download original" }));
  expect(original.equals(pdf)).toBe(true);
  await expect(hers.page.getByTestId("signers")).toContainText(createHash("sha256").update(pdf).digest("hex"));
  const signed = await saved(hers.page.getByTestId("download-signed"));
  expect(signed.subarray(0, 5).toString()).toBe("%PDF-");
  expect(signed.equals(pdf)).toBe(false);

  // She signs the same file: it is complete, with both signatures on it.
  await sign(hers.page, { x: 400, y: 300 });
  await expect(hers.page.getByTestId("signature-row")).toHaveCount(2);
  for (const at of [{ x: 200, y: 200 }, { x: 400, y: 300 }]) {
    await expect.poll(() => inkAround(hers.page, at)).toBeGreaterThan(20);
  }
  await expect(page.getByTestId("signers")).toContainText("Signed by 2 of 2");
  await hers.context.close();
  await context.close();
});
