// Hyperfeed Docs: a file of any type is added to a document, a PDF is read in the
// page, and what comes back out is what went in.
import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { LOCAL_NODES, signUp } from "../../packages/merod-local/src/cluster.ts";

import { browse } from "./browsing.ts";
import { call, passkeyOf, signInThroughHyperfeed } from "./connect.ts";
import { SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

test("a PDF and a file of another type are added from the / menu, read and downloaded", async ({ browser }) => {
  const kim = await signUp("Kim", LOCAL_NODES[0]!);
  const { docsMpk } = JSON.parse(readFileSync(SEED, "utf8")) as Seed;
  await kim.client.packages.upload({ body: new Uint8Array(readFileSync(docsMpk)), contentType: "application/octet-stream" });
  const { orgId: org } = await kim.client.orgs.create({ name: "Contoso" });
  await kim.client.orgs.memberMetadata({ org, account: kim.client.session!.accountId, metadata: { name: "Kim" } });
  const { teamId: folder } = await kim.client.orgs.teamCreate({ org, name: "Plans", join: "everyone" });
  const { appId } = await kim.client.apps.create({
    package: "com.calimero.mero-drive-docs",
    name: "Plans",
    org,
    grants: [{ kind: "team", team: folder }],
  });
  await kim.client.orgs.teamUpdate({ org, team: folder, metadata: { docsApp: appId } });
  const doc = await call<string>(kim, appId, "createDoc", { title: "Launch plan" });

  const { page, context } = await browse(browser, await passkeyOf(kim));
  const paper = await context.newPage();
  await paper.setContent("<h1>Launch plan</h1>" + "<p style='break-before:page'>More</p>".repeat(2));
  const pdf = await paper.pdf();
  await paper.close();
  const zip = Buffer.from("PK\u0003\u0004 not a picture and not a PDF");

  await signInThroughHyperfeed(page, ORIGINS.docs);
  const address = `${ORIGINS.docs}/app/${org}/f/${folder}/d/${doc}`;
  await page.goto(address);
  const body = page.locator(".bn-editor[contenteditable=true]");
  await body.click();
  await page.keyboard.type("/file");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("option", { name: /^File/ }).click();
  await (await chooser).setFiles([
    { name: "plan.pdf", mimeType: "application/pdf", buffer: pdf },
    { name: "assets.zip", mimeType: "application/zip", buffer: zip },
  ]);
  await expect(page.getByText(/^PDF · /)).toBeVisible();
  await expect(page.getByText(/^ZIP archive · /)).toBeVisible();
  const kinds = async () =>
    (await call<{ kind: string }[]>(kim, appId, "getDocument", { doc })).map((b) => b.kind).filter((k) => k === "file");
  await expect.poll(kinds).toHaveLength(2);

  // Read back from the node, not from what this page still held.
  await page.reload();
  await page.getByRole("button", { name: "Open plan.pdf" }).click();
  const reader = page.getByRole("dialog", { name: "plan.pdf" });
  await expect(reader.getByText("3 pages")).toBeVisible();
  const inked = () =>
    reader.getByRole("img", { name: "Page 1", exact: true }).evaluate((el) => {
      const canvas = el as HTMLCanvasElement;
      if (!canvas.width) return false;
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      return data.some((v, i) => i % 4 === 0 && v < 100 && data[i + 3] === 255);
    });
  await expect.poll(inked).toBe(true);
  await page.keyboard.press("Escape");
  await expect(reader).toHaveCount(0);

  const saving = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download assets.zip" }).click();
  const saved = await saving;
  expect(saved.suggestedFilename()).toBe("assets.zip");
  expect(readFileSync(await saved.path())).toEqual(zip);
});
