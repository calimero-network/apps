// Hyperfeed Design: moving around the board never moves what is on it.
import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { LOCAL_NODES, signUp } from "../../packages/merod-local/src/cluster.ts";

import { browse } from "./browsing.ts";
import { call, passkeyOf, signIn } from "./connect.ts";
import { SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

test("a drag that pans the board leaves the shape under it where it was", async ({ browser }) => {
  const sam = await signUp("Sam", LOCAL_NODES[0]!);
  const { designMpk } = JSON.parse(readFileSync(SEED, "utf8")) as Seed;
  await sam.client.packages.upload({ body: new Uint8Array(readFileSync(designMpk)), contentType: "application/octet-stream" });
  const { orgId: org } = await sam.client.orgs.create({ name: "Northwind" });
  await sam.client.orgs.memberMetadata({ org, account: sam.client.session!.accountId, metadata: { name: "Sam" } });
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-design", name: "Board", org })).appId;
  await call(sam, app, "updateBoard", { name: "Board", description: "" });
  const position = async () =>
    (await call<{ x: number; y: number }[]>(sam, app, "getElements", {})).map(({ x, y }) => ({ x, y }));

  const { page } = await browse(browser, await passkeyOf(sam));
  await page.goto(ORIGINS.design);
  await signIn(page);
  await page.getByTestId("signin-passkey").waitFor({ state: "hidden" });
  await page.goto(`${ORIGINS.design}/boards/${app}`);
  const canvas = page.getByTestId("fabric-canvas");
  await canvas.waitFor();
  const box = (await canvas.boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.getByTestId("tool-sticky").click({ timeout: 10_000 });
  await page.mouse.click(middle.x, middle.y);
  await page.keyboard.type("Here");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await position()).length).toBe(1);
  const before = await position();

  let from = middle;
  const drag = async () => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    // Two big steps: what a shape lags the board by is the length of one.
    await page.mouse.move(from.x - 30, from.y - 20);
    await page.mouse.move(from.x - 60, from.y - 40);
    await page.mouse.up();
    from = { x: from.x - 60, y: from.y - 40 };
    await page.waitForTimeout(500);
  };
  await page.getByTestId("tool-hand").click();
  await drag();
  expect.soft(await position(), "hand tool").toEqual(before);
  await page.getByTestId("tool-select").click();
  await page.keyboard.down("Space");
  await drag();
  await page.keyboard.up("Space");
  expect.soft(await position(), "space and drag").toEqual(before);
  await page.keyboard.down("Alt");
  await drag();
  await page.keyboard.up("Alt");
  expect.soft(await position(), "alt and drag").toEqual(before);
});
