// Hyperfeed Sign: a document one person uploads to an agreement is signed by
// another, in the browser, and the agreement holds the signed copy.
import { readFileSync } from "node:fs";

import { ORG_CAPABILITIES, passkeyConfirm } from "@calimero-network/mero-js";
import { expect, test } from "@playwright/test";

import { LOCAL_NODES, signUp, type Person } from "../../packages/merod-local/src/cluster.ts";

import { call, openAs } from "./connect.ts";
import { SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

test("someone added to an agreement agrees to sign electronically, draws a signature and saves the signed document", async ({ browser }) => {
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
  await page.locator("canvas").first().click({ position: { x: 200, y: 200 } });
  await page.getByTestId("save-signed-document").click();

  // Una's open page follows, and her agreement holds the signature.
  await expect(hers.page.getByTestId("document-card")).not.toContainText("Awaiting signatures");
  await hers.context.close();
  await context.close();
});
