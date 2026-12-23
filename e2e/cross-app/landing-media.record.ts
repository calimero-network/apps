// Records the landing-page clips of Chat, Design and Sheets from the real apps on
// `merod local`: two people in one app instance, each in a browser of their own.
//
//   MEROD_BIN=/path/to/merod pnpm -F @calimero-apps/cross-app-e2e record:landing
//
// Needs ffmpeg with libvpx-vp9. `-g sheets` records one app. Each clip's beats keep
// the times of its chapters in scripts/landing/apps.config.mjs.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ORG_CAPABILITIES, passkeyConfirm } from "@calimero-network/mero-js";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { LOCAL_NODES, signUp, type Person } from "../../packages/merod-local/src/cluster.ts";

import { browse } from "./browsing.ts";
import { call, now, passkeyOf, signIn } from "./connect.ts";
import { SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

test.describe.configure({ mode: "parallel" });

const DEMO = { width: 1600, height: 1000 };
const HERO = { width: 1200, height: 828 };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `names` in one organization, the first its owner, with `mpk` installed for each. */
async function team(names: string[], mpk: string): Promise<{ org: string; people: Person[] }> {
  const people: Person[] = [];
  for (const name of names) people.push(await signUp(name, LOCAL_NODES[0]!));
  const [owner, ...rest] = people as [Person, ...Person[]];
  const body = new Uint8Array(readFileSync(mpk));
  for (const p of people) await p.client.packages.upload({ body, contentType: "application/octet-stream" });
  const { orgId: org } = await owner.client.orgs.create({ name: "Northwind" });
  const confirm = { confirm: passkeyConfirm(owner.passkey) };
  await owner.client.orgs.capabilities({ org, capabilities: ORG_CAPABILITIES.CREATE_APP | ORG_CAPABILITIES.JOIN_OPEN_TEAMS }, confirm);
  for (const p of rest) {
    const { token } = await owner.client.orgs.inviteCreate({ org, role: "member", teams: [] }, confirm);
    await p.client.orgs.inviteRedeem({ token });
  }
  for (const p of people)
    await p.client.orgs.memberMetadata({ org, account: p.client.session!.accountId, metadata: { name: p.name } });
  return { org, people };
}

/** `who`'s own browser, signed in, at `url`, with the light theme and a drawn pointer. */
async function sit(browser: Browser, who: Person, origin: string, url: string, size: typeof DEMO): Promise<Page> {
  const { page, context } = await browse(browser, await passkeyOf(who));
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => {
    addEventListener("DOMContentLoaded", () => {
      const dot = document.createElement("div");
      dot.style.cssText = "position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-99px,-99px)";
      dot.innerHTML =
        '<svg width="22" height="22" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7 1.7L9 20z" fill="#131215" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
      document.documentElement.append(dot);
      // The badge that says this cluster is a test one is not what a customer's node shows.
      const style = document.createElement("style");
      style.textContent = "[data-testid=node-shield]{display:none!important}";
      document.head.append(style);
      addEventListener("mousemove", (e) => (dot.style.transform = `translate(${e.clientX - 3}px,${e.clientY - 2}px)`), true);
    });
  });
  await page.setViewportSize(size);
  await page.goto(origin);
  await signIn(page);
  await page.getByTestId("signin-passkey").waitFor({ state: "hidden" });
  await sleep(700);
  await page.goto(url);
  return page;
}

const at = new WeakMap<Page, { x: number; y: number }>();
/** Moves the pointer the way a hand does: over `ms`, easing in and out. */
async function glide(page: Page, x: number, y: number, ms = 600): Promise<void> {
  const from = at.get(page) ?? { x: x + 260, y: y + 160 };
  const start = Date.now();
  for (let t = 0; t < 1; ) {
    t = Math.min(1, (Date.now() - start) / ms);
    const k = t * t * (3 - 2 * t);
    await page.mouse.move(from.x + (x - from.x) * k, from.y + (y - from.y) * k);
    await sleep(12);
  }
  at.set(page, { x, y });
}

async function pointAndClick(page: Page, target: ReturnType<Page["locator"]>, ms = 600): Promise<void> {
  const box = (await target.boundingBox())!;
  await glide(page, box.x + box.width / 2, box.y + box.height / 2, ms);
  await page.mouse.down();
  await sleep(60);
  await page.mouse.up();
}

/** Films `page` while `scene` runs and writes `<name>.webm` and its poster for `app`. */
async function film(page: Page, app: string, name: string, scene: (until: (s: number) => Promise<void>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "landing-"));
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; time: number }[] = [];
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    const file = join(dir, `${frames.length}.jpg`);
    writeFileSync(file, Buffer.from(data, "base64"));
    frames.push({ file, time: metadata.timestamp! });
    void cdp.send("Page.screencastFrameAck", { sessionId });
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 95 });
  const start = Date.now();
  await scene((s) => sleep(Math.max(0, start + s * 1000 - Date.now())));
  const end = Date.now() / 1000;
  await cdp.send("Page.stopScreencast");
  await cdp.detach();
  const list = frames.map((f, i) => `file '${f.file}'\nduration ${((frames[i + 1]?.time ?? end) - f.time).toFixed(4)}`);
  writeFileSync(join(dir, "list.txt"), `${list.join("\n")}\nfile '${frames.at(-1)!.file}'\n`);
  const out = join(import.meta.dirname, `../../apps/${app}/app/public/landing/${name}`);
  const { width, height } = page.viewportSize()!;
  const ffmpeg = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  ffmpeg(["-f", "concat", "-safe", "0", "-i", join(dir, "list.txt"), "-vf", `scale=${width}:${height},fps=25,format=yuv420p`,
    "-c:v", "libvpx-vp9", "-crf", "36", "-b:v", "0", "-cpu-used", "3", "-row-mt", "1", "-an", `${out}.webm`]);
  ffmpeg(["-i", `${out}.webm`, "-frames:v", "1", "-q:v", "4", `${out}-poster.jpg`]);
  rmSync(dir, { recursive: true });
}

const seed = () => JSON.parse(readFileSync(SEED, "utf8")) as Seed;

test("sheets", async ({ browser }) => {
  const { org, people } = await team(["Sam", "Ada"], seed().sheetsMpk);
  const [sam, ada] = people as [Person, Person];
  const table = [
    ["Item", "Q1", "Q2", "Q3", "Total"],
    ["Wages", "42000", "43500", "44000", "=SUM(B2:D2)"],
    ["Rent", "6000", "6000", "6000", "=SUM(B3:D3)"],
    ["Cloud", "2400", "2650", "2900", "=SUM(B4:D4)"],
    ["Travel", "1200", "", "1500", "=SUM(B5:D5)"],
    ["Marketing", "3000", "", "4000", "=SUM(B6:D6)"],
    ["Total", "=SUM(B2:B6)", "=SUM(C2:C6)", "=SUM(D2:D6)", "=SUM(E2:E6)"],
    ["Average", "", "", "", ""],
  ];
  const cell = (page: Page, ref: string) => page.locator(`[data-testid="item-cell"][data-col="${ref.charCodeAt(0) - 65}"][data-row="${Number(ref.slice(1)) - 1}"]`);
  for (const [name, size] of [["hero", HERO], ["demo", DEMO]] as const) {
    const app = (await sam.client.apps.create({ package: "com.calimero.mero-sheets", name: "Q3 budget", org })).appId;
    await call(sam, app, "createSheet", { name: "Budget" });
    const mine = await sit(browser, sam, ORIGINS.sheets, `${ORIGINS.sheets}/?open=${app}`, size);
    const hers = await sit(browser, ada, ORIGINS.sheets, `${ORIGINS.sheets}/?open=${app}`, size);
    await sleep(2500);
    await cell(mine, "A1").click();
    await mine.evaluate((t) => navigator.clipboard.writeText(t), table.map((r) => r.join("\t")).join("\n"));
    await mine.keyboard.press("Control+v");
    await expect(hers.getByText("Marketing").first()).toBeVisible();
    await cell(hers, "D4").click();
    await cell(mine, "G12").click();
    await sleep(1200);
    const type = async (page: Page, ref: string, text: string, pace = 110) => {
      const c = cell(page, ref);
      await pointAndClick(page, c, 500);
      await page.keyboard.type(text, { delay: pace });
      await page.keyboard.press("Enter");
    };
    await film(mine, "mero-sheets", name, async (until) => {
      if (name === "hero") {
        await until(0.6);
        await type(mine, "C5", "1800");
        await cell(hers, "D2").click();
        await until(2.4);
        await Promise.all([type(mine, "C6", "3500"), type(hers, "D2", "46500")]);
        await until(7.5);
      } else {
        await until(3);
        await type(mine, "C5", "1800", 160);
        await until(5.4);
        await type(mine, "C6", "3500", 160);
        await until(8);
        await pointAndClick(mine, cell(mine, "B8"));
        await mine.keyboard.type("=AV", { delay: 260 });
        await until(11);
        await mine.keyboard.type("ERAGE(B2:B6)", { delay: 130 });
        await mine.keyboard.press("Enter");
        await until(14.5);
        await cell(hers, "D3").click();
        await until(15.5);
        await cell(hers, "D2").click();
        await until(16.2);
        await hers.keyboard.type("46500", { delay: 160 });
        await hers.keyboard.press("Enter");
        await until(20);
      }
    });
  }
});

test("design", async ({ browser }) => {
  const { org, people } = await team(["Sam", "Ada"], seed().designMpk);
  const [sam, ada] = people as [Person, Person];
  for (const [name, size] of [["hero", HERO], ["demo", DEMO]] as const) {
    const app = (await sam.client.apps.create({ package: "com.calimero.mero-design", name: "Northwind", org })).appId;
    await call(sam, app, "updateBoard", { name: "Northwind", description: "" });
    await call(sam, app, "grantEditor", { member: ada.client.session!.accountId });
    const mine = await sit(browser, sam, ORIGINS.design, `${ORIGINS.design}/boards/${app}`, size);
    await mine.getByRole("button", { name: /Options/ }).click();
    await mine.getByTestId("open-starter").click();
    await sleep(6000);
    const hers = await sit(browser, ada, ORIGINS.design, `${ORIGINS.design}/boards/${app}`, size);
    for (const page of [mine, hers]) {
      await page.getByTestId("rail-toggle").click();
      for (let i = 0; i < (name === "hero" ? 3 : 2); i++) await page.getByRole("button", { name: "−", exact: true }).click();
    }
    await sleep(4000);
    // Where the starter's first screen starts, in page pixels: its corner is the board's 0,0.
    const z = name === "hero" ? 0.512 : 0.64;
    const pan = name === "hero" ? { x: -240, y: -110 } : { x: -120, y: -40 };
    const origins: { x: number; y: number }[] = [];
    for (const page of [mine, hers]) {
      const corner = () =>
        page.getByTestId("fabric-canvas").evaluate((el) => {
          const c = el as HTMLCanvasElement;
          const { left, top, width } = c.getBoundingClientRect();
          const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
          for (let i = 0; i < data.length; i += 4)
            if (data[i] === 0x4f && data[i + 1] === 0x46 && data[i + 2] === 0xe5) {
              const k = c.width / width;
              return { x: left + ((i / 4) % c.width) / k, y: top + Math.floor(i / 4 / c.width) / k };
            }
          throw new Error("the starter's first screen is not in view");
        });
      const from = await corner();
      await page.getByTestId("tool-hand").click();
      await page.mouse.move(from.x + 300, from.y + 200);
      await page.mouse.down();
      await page.mouse.move(from.x + 300 + pan.x, from.y + 200 + pan.y, { steps: 8 });
      await page.mouse.up();
      await page.getByTestId("tool-select").click();
      await sleep(600);
      origins.push(await corner());
    }
    const spot = (who: 0 | 1, x: number, y: number) => [origins[who]!.x + x * z, origins[who]!.y + y * z] as const;
    const click = async (page: Page) => {
      await page.mouse.down();
      await sleep(60);
      await page.mouse.up();
    };
    const note = async (page: Page, who: 0 | 1, x: number, y: number, text: string) => {
      await page.getByTestId("tool-sticky").click();
      await glide(page, ...spot(who, x, y), 700);
      await click(page);
      await sleep(400);
      await page.keyboard.type(text, { delay: 90 });
      await page.keyboard.press("Escape");
    };
    const green = (page: Page) => page.getByRole("radio", { name: "#2f9e44" }).first();
    await glide(mine, ...spot(0, 980, 640), 50);
    await glide(hers, ...spot(1, 1180, 200), 50);
    await sleep(500);
    await film(mine, "mero-design", name, async (until) => {
      if (name === "hero") {
        await until(0.6);
        await Promise.all([
          note(hers, 1, 540, 1010, "Love this headline"),
          (async () => {
            await until(2);
            await glide(mine, ...spot(0, 900, 550), 700);
            await click(mine);
            await until(4);
            await pointAndClick(mine, green(mine), 800);
          })(),
        ]);
        await glide(hers, ...spot(1, 970, 600), 900);
        await until(7.5);
      } else {
        await until(3);
        await note(mine, 0, 1000, 1010, "Make the button pop");
        await until(9);
        await pointAndClick(mine, mine.getByTestId("tool-arrow"));
        await glide(mine, ...spot(0, 990, 908));
        await mine.mouse.down();
        await glide(mine, ...spot(0, 900, 574), 900);
        await mine.mouse.up();
        await mine.keyboard.press("Escape");
        await glide(mine, ...spot(0, 1160, 760));
        await until(14);
        await glide(hers, ...spot(1, 900, 556), 1200);
        await click(hers);
        await until(16);
        await green(hers).click();
        await glide(hers, ...spot(1, 930, 590), 300);
        await until(19);
        await pointAndClick(mine, mine.getByTestId("toolbar-present"), 700);
        await until(24);
      }
    });
  }
});

test("chat", async ({ browser }) => {
  const { org, people } = await team(["Maya Okafor", "Ada Mensah", "Theo Brandt", "Priya Nair", "Jonas Ekberg"], seed().chatMpk);
  const [maya, ada, theo, priya, jonas] = people as [Person, Person, Person, Person, Person];
  const make = async (name: string) =>
    (await maya.client.apps.create({ package: "com.calimero.chat", name, org, initArgs: { name } })).appId;
  const channel = await make("launch-planning");
  await make("design");
  await make("general");
  let clock = Number(now()) - 3000;
  const say = async (who: Person, message: string, parentMessage: string | null = null, app = channel) =>
    (
      await call<{ id: string }>(who, app, "sendMessage", {
        message, mentions: [], mentionsUsernames: [], parentMessage, timestamp: String((clock += 97)), files: null, images: null,
      })
    ).id;
  const react = (who: Person, messageId: string, emoji: string) => call(who, channel, "updateReaction", { messageId, emoji, add: true });
  const accounts = [maya, theo].map((p) => ({ kind: "account", account: p.client.session!.accountId }));
  const dm = (
    await maya.client.apps.create({
      package: "com.calimero.chat", name: "DM_CONTEXT_theo", org, grants: accounts as never,
      initArgs: { name: "DM_CONTEXT_theo", contextType: "Dm" },
    })
  ).appId;
  await say(priya, "Legal signed off on the privacy page this morning, so nothing blocks us on that side.");
  await say(ada, "The launch page is ready for review. Same link as yesterday.");
  const proposal = await say(theo, "Proposal: we move the launch from Thursday to Tuesday, so nobody works the long weekend. Thoughts?");
  await react(ada, proposal, "👍");
  await react(jonas, proposal, "👍");
  await react(priya, proposal, "👀");
  await say(ada, "I can have the release notes draft in the doc by Friday noon. Anyone want to review it?", proposal);
  await say(priya, "I'll review it, and I'll do a copy pass.", proposal);
  await say(theo, "Then the app review needs to start on Friday at the latest. I'll cut the build tonight.", proposal);
  await say(ada, "Tuesday is fine for design. I'll move the social posts and the blog header to match.");
  await say(jonas, "Support is staffed for Tuesday and Wednesday. I'll post the on-call rota here tomorrow.");
  await say(priya, "Great, I've updated the launch checklist.");
  await say(theo, "RC1 is building now. I'll share the link once it is through.");
  await say(theo, "Is this the one where both devices edited the same note offline?", null, dm);
  await say(maya, "Yes. Right now we keep the newer edit and drop the other one silently. I'd rather not go out like that.", null, dm);
  await say(theo, "Fair. Let's show a clear conflicting copy note instead, so nothing is lost.", null, dm);
  await say(theo, "Done, it's in RC1. The copy shows up next to the original with the device name in the title.", null, dm);

  const mine = await sit(browser, maya, ORIGINS.chat, `${ORIGINS.chat}/`, DEMO);
  await mine.getByRole("button", { name: "Continue", exact: true }).click();
  await mine.getByTestId("channel-item").filter({ hasText: "launch-planning" }).click();
  const his = await sit(browser, theo, ORIGINS.chat, `${ORIGINS.chat}/`, DEMO);
  await his.getByRole("button", { name: "Continue", exact: true }).click();
  await his.getByText("Maya Okafor").first().click();
  await expect(mine.getByText("RC1 is building now")).toBeVisible();
  await glide(mine, 900, 500, 50);
  await sleep(2500);
  const message = (text: string) => mine.getByTestId("message").filter({ hasText: text }).last();
  const editor = (n: "first" | "last") => mine.locator("[contenteditable=true]")[n]();
  await film(mine, "mero-chat", "demo", async (until) => {
    await until(3);
    await pointAndClick(mine, editor("first"));
    await mine.keyboard.type("Tuesday it is. I'll update the release notes tonight.", { delay: 45 });
    await sleep(300);
    await mine.keyboard.press("Enter");
    await until(8);
    await pointAndClick(mine, mine.getByText("3 replies"), 700);
    await sleep(700);
    await pointAndClick(mine, editor("last"));
    await mine.keyboard.type("Copy pass is done, over to you.", { delay: 50 });
    await sleep(200);
    await mine.keyboard.press("Enter");
    await until(14);
    const box = (await message("Support is staffed").boundingBox())!;
    await glide(mine, box.x + 200, box.y + box.height / 2, 700);
    await pointAndClick(mine, message("Support is staffed").getByTestId("react-👍"), 700);
    await until(18);
    const typing = his.locator("[contenteditable=true]").first();
    await pointAndClick(mine, mine.getByText("Theo Brandt", { exact: true }).first(), 700);
    await typing.click();
    await his.keyboard.type("Screenshots are in the launch channel.", { delay: 60 });
    await his.keyboard.press("Enter");
    await until(23);
  });
});
