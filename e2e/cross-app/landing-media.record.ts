// Records what Hyperfeed's site shows of the real apps on `merod local`: clips of Chat,
// Design and Sheets (two people in one app instance, each in a browser of their own) and
// a picture of each other app.
//
//   MEROD_BIN=/path/to/merod pnpm -F @calimero-apps/cross-app-e2e record:landing
//
// Needs ffmpeg with libvpx-vp9. `-g sheets` records one app. Each clip's beats keep
// its times, so a new take is as long as the last.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ORG_CAPABILITIES, passkeyConfirm } from "@calimero-network/mero-js";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { LOCAL_NODES, signUp, type Person } from "../../packages/merod-local/src/cluster.ts";

import { browse } from "./browsing.ts";
import { call, now, passkeyOf, signIn } from "./connect.ts";
import { devBundle, SEED, type Seed } from "./global-setup.ts";
import { ORIGINS } from "./origins.ts";

test.describe.configure({ mode: "parallel" });

const DEMO = { width: 1600, height: 1000 };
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
  // Hyperfeed signs them in and sends the tab back, which signs in there too.
  await page.waitForURL(`${origin}/**`);
  await expect(page.getByTestId("hyperfeed-door")).toHaveCount(0);
  await sleep(1500);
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

/** Films `page` while `scene` runs and writes `<app>.webm` and its poster. */
async function film(page: Page, app: string, scene: (until: (s: number) => Promise<void>) => Promise<void>) {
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
  const out = join(import.meta.dirname, `../../apps/hyperfeed/landing/src/media/${app}`);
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
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-sheets", name: "Q3 budget", org })).appId;
  await call(sam, app, "createSheet", { name: "Budget" });
  const mine = await sit(browser, sam, ORIGINS.sheets, `${ORIGINS.sheets}/?open=${app}`, DEMO);
  const hers = await sit(browser, ada, ORIGINS.sheets, `${ORIGINS.sheets}/?open=${app}`, DEMO);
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
  await film(mine, "sheets", async (until) => {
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
  });
});

test("design", async ({ browser }) => {
  const { org, people } = await team(["Sam", "Ada"], seed().designMpk);
  const [sam, ada] = people as [Person, Person];
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-design", name: "Northwind", org })).appId;
  await call(sam, app, "updateBoard", { name: "Northwind", description: "" });
  await call(sam, app, "grantEditor", { member: ada.client.session!.accountId });
  const mine = await sit(browser, sam, ORIGINS.design, `${ORIGINS.design}/boards/${app}`, DEMO);
  await mine.getByRole("button", { name: /Options/ }).click();
  await mine.getByTestId("open-starter").click();
  await sleep(6000);
  const hers = await sit(browser, ada, ORIGINS.design, `${ORIGINS.design}/boards/${app}`, DEMO);
  for (const page of [mine, hers]) {
    await page.getByTestId("rail-toggle").click();
    for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "−", exact: true }).click();
  }
  await sleep(4000);
  // Where the starter's first screen starts, in page pixels: its corner is the board's 0,0.
  const z = 0.64;
  const pan = { x: -120, y: -40 };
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
  await film(mine, "design", async (until) => {
    await until(3);
    await note(mine, 0, 1000, 1010, "Make the button pop");
    await until(9);
    // The note gives the pointer back before the arrow is picked, or it takes it from the arrow.
    const pressed = (tool: string) => expect(mine.getByTestId(tool)).toHaveAttribute("aria-pressed", "true");
    await pressed("tool-select");
    await pointAndClick(mine, mine.getByTestId("tool-arrow"));
    await pressed("tool-arrow");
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
  });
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
  await say(theo, "Is this the one where two people edited the same note at once?", null, dm);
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
  await film(mine, "chat", async (until) => {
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

const STILL = { width: 1280, height: 800 };

/** Writes `<app>.jpg`: `page` as it is. */
async function still(page: Page, app: string): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", { ...STILL, deviceScaleFactor: 1.5, mobile: false });
  await page.mouse.move(STILL.width - 1, STILL.height - 1);
  await sleep(1500);
  await page.screenshot({ path: join(import.meta.dirname, `../../apps/hyperfeed/landing/src/media/${app}.jpg`), type: "jpeg", quality: 80, clip: { x: 0, y: 0, ...STILL } });
}

const DAY = 86_400_000;
/** Days from now, in milliseconds as the contracts take them. */
const inDays = (n: number) => String(Date.now() + n * DAY);
const idOf = (made: string | { id: string }) => (typeof made === "string" ? made : made.id);

test("crm", async ({ browser }) => {
  const { org, people } = await team(["Sam Keller", "Ada Mensah"], seed().crmMpk);
  const [sam, ada] = people as [Person, Person];
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-crm", name: "Sales", org })).appId;
  const read = (await sam.client.apps.view({ app, method: "listStages", args: {} })).result as { id: string }[] | { stages: { id: string }[] };
  const stages = Array.isArray(read) ? read : read.stages;
  const deals: [string, string, string, number, Person, number, string, string][] = [
    ["Fleet renewal", "Harbour Logistics", "18000", 0, sam, 40, "call", "Discovery call"],
    ["Clinic onboarding", "Fernhill Health", "9500", 0, ada, 35, "email", "Send the security notes"],
    ["Two new sites", "Baker & Lowe", "26000", 1, ada, 28, "meeting", "Meet the operations lead"],
    ["Annual plan", "Tidewater Hotels", "14000", 1, sam, 30, "call", "Confirm the budget"],
    ["Warehouse pilot", "Marlow Foods", "32000", 2, sam, 21, "meeting", "Demo on site"],
    ["Team rollout", "Elm Street Studio", "12500", 3, ada, 12, "email", "Follow up on the proposal"],
    ["Regional contract", "Orchard Energy", "54000", 4, sam, 7, "deadline", "Contract back from legal"],
  ];
  for (const [title, organization, value, stage, owner, close, kind, subject] of deals) {
    const deal = idOf(
      await call(sam, app, "createDeal", {
        title, value, organization, contactId: null, stageId: stages[stage]!.id, owner: owner.client.session!.accountId, expectedClose: inDays(close), source: "Referral",
      }),
    );
    await call(sam, app, "addActivity", { dealId: deal, contactId: null, kind, subject, dueAt: inDays(1 + stage), owner: null, note: "" });
  }
  const page = await sit(browser, sam, ORIGINS.crm, `${ORIGINS.crm}/?open=${app}`, STILL);
  await page.getByRole("link", { name: /^Pipeline/ }).click();
  await expect(page.getByText("Regional contract").first()).toBeVisible();
  await still(page, "crm");
});

test("issues", async ({ browser }) => {
  const { org, people } = await team(["Sam Keller", "Ada Mensah"], seed().issuesMpk);
  const [sam, ada] = people as [Person, Person];
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-issue-tracker", name: "Autumn launch", org })).appId;
  const issues: [string, string, string, string, string[], Person][] = [
    ["Task", "Write the launch announcement", "In progress", "high", ["launch"], ada],
    ["Bug", "Checkout total is off by a cent in euros", "In progress", "urgent", ["billing"], sam],
    ["Request", "Export the attendee list as CSV", "Open", "medium", ["events"], ada],
    ["Task", "Book the venue for the customer evening", "Open", "medium", ["events"], sam],
    ["Task", "Agree the refund wording with finance", "Blocked", "high", ["billing"], ada],
    ["Bug", "Reminder emails go out twice", "Open", "high", ["launch"], sam],
    ["Task", "Update the price list on the website", "Done", "medium", ["launch"], sam],
    ["Request", "Dark theme for the visitor screens", "Done", "low", ["design"], ada],
  ];
  for (const [kind, title, status, priority, labels, who] of issues) {
    const issue = idOf(
      await call(sam, app, "createIssue", {
        kind, title, summary: "", impact: "", repro: "", resolutionCriteria: "", priority, labels, assignee: who.client.session!.accountId, due: null,
      }),
    );
    if (status !== "Open") await call(sam, app, "setStatus", { issueId: issue, status });
  }
  const page = await sit(browser, sam, ORIGINS.issues, `${ORIGINS.issues}/?open=${app}`, STILL);
  await page.getByRole("link", { name: "Board" }).click();
  await expect(page.getByText("Reminder emails go out twice").first()).toBeVisible();
  await still(page, "issues");
});

test("calendar", async ({ browser }) => {
  const { org, people } = await team(["Sam Keller", "Ada Mensah"], seed().calendarMpk);
  const [sam, ada] = people as [Person, Person];
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-calendar", name: "Studio", org })).appId;
  await call(sam, app, "setUsername", { username: "Sam Keller" }).catch(() => undefined);
  await call(ada, app, "setUsername", { username: "Ada Mensah" }).catch(() => undefined);
  const monday = new Date();
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const at = (day: number, hour: number, minute = 0) => {
    const d = new Date(monday);
    d.setDate(d.getDate() + day);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(hour)}:${two(minute)}:00`;
  };
  const blue = "rgb(3, 155, 229)", green = "rgb(51, 182, 121)", purple = "rgb(121, 134, 203)", orange = "rgb(244, 81, 30)";
  const events: [string, number, number, number, string][] = [
    ["Week plan", 0, 9, 10, blue],
    ["Fernhill Health demo", 0, 13, 14, green],
    ["Design review", 1, 10, 11, purple],
    ["Hiring call", 1, 14, 15, orange],
    ["Harbour Logistics", 2, 9, 11, green],
    ["Budget check", 2, 13, 14, blue],
    ["Launch rehearsal", 3, 11, 13, orange],
    ["One to one", 3, 14, 15, purple],
    ["Demo day", 4, 10, 12, green],
    ["Week wrap-up", 4, 14, 15, blue],
  ];
  for (const [title, day, from, to, color] of events)
    await call(sam, app, "createEvent", {
      eventData: { title, description: "", start: at(day, from), end: at(day, to), event_type: "event", color, peers: [ada.client.session!.accountId] },
    });
  const page = await sit(browser, sam, ORIGINS.calendar, `${ORIGINS.calendar}/?open=${app}`, STILL);
  await expect(page.getByText("Design review").first()).toBeVisible();
  await still(page, "calendar");
});

test("docs", async ({ browser }) => {
  const { org, people } = await team(["Sam Keller", "Ada Mensah"], seed().docsMpk);
  const [sam] = people as [Person, Person];
  const { teamId: folder } = await sam.client.orgs.teamCreate({ org, name: "Autumn launch", join: "everyone" });
  const app = (
    await sam.client.apps.create({ package: "com.calimero.mero-drive-docs", name: "Autumn launch", org, grants: [{ kind: "team", team: folder }] })
  ).appId;
  await sam.client.orgs.teamUpdate({ org, team: folder, metadata: { docsApp: app } });
  await call(sam, app, "createDoc", { title: "Press notes" });
  await call(sam, app, "createDoc", { title: "Customer evening" });
  const doc = idOf(await call(sam, app, "createDoc", { title: "Launch plan" }));
  const page = await sit(browser, sam, ORIGINS.docs, `${ORIGINS.docs}/?open=${app}&item=${doc}`, STILL);
  const body = page.locator("[contenteditable=true]").last();
  await body.click();
  const lines = [
    "## What we are launching",
    "The autumn release brings booking for groups, a new visitor screen and prices in euros.",
    "",
    "## Before Tuesday",
    "- Ada finishes the announcement and the header image",
    "Sam confirms the price list with finance",
    "Support has the answers to the ten likeliest questions",
    "",
    "",
    "## On the day",
    "We publish at ten, then everyone watches the inbox until noon.",
  ];
  for (const line of lines) {
    await page.keyboard.type(line, { delay: 12 });
    await page.keyboard.press("Enter");
  }
  await sleep(1500);
  await still(page, "docs");
});

test("sign", async ({ browser }) => {
  const { org, people } = await team(["Sam Keller", "Ada Mensah"], seed().signMpk);
  const [sam, ada] = people as [Person, Person];
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-sign", name: "Harbour Logistics", org })).appId;
  await call(sam, app, "setup", { isPrivate: false, contextName: "Harbour Logistics" });
  await call(sam, app, "addParticipant", { userIdStr: ada.client.session!.accountId, permission: "Sign" });
  const page = await sit(browser, sam, ORIGINS.sign, `${ORIGINS.sign}/agreements/${app}`, STILL);
  const paper = await page.context().newPage();
  for (const [name, text] of [
    ["Service agreement", "This agreement is between Northwind and Harbour Logistics."],
    ["Data processing terms", "These terms say how personal data is handled."],
    ["Order form", "Forty seats, for twelve months."],
  ] as const) {
    await paper.setContent(
      `<body style="font:15px/1.7 Georgia;margin:40px"><h1 style="font-size:26px">${name}</h1><p>${text}</p>${"<p>Each party keeps a signed copy. Changes are agreed in writing by both.</p>".repeat(6)}<p style="margin-top:60px">Signed ______________________</p></body>`,
    );
    const buffer = await paper.pdf({ format: "A4" });
    await page.getByRole("button", { name: "Upload a document" }).click();
    await page.locator("input[type=file]").first().setInputFiles({ name: `${name}.pdf`, mimeType: "application/pdf", buffer });
    await page.getByRole("button", { name: /^Upload$/ }).click();
    await expect(page.getByText(name).first()).toBeVisible();
    await sleep(2500);
  }
  await paper.close();
  await still(page, "sign");
});

test("forms", async ({ browser }) => {
  const { org, people } = await team(["Sam Keller"], seed().formsMpk);
  const sam = people[0]!;
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-forms", name: "Website", org })).appId;
  await call(sam, app, "setWorkspaceName", { name: "Website" });
  const form = await call<string>(sam, app, "createForm", { title: "Request a demo", description: "Tell us about your team and we will be in touch." });
  const SIZES = ["1 to 10", "11 to 50", "51 to 200"];
  const NEEDS = ["Chat", "CRM", "Documents"];
  const field = (id: string, kind: string, label: string, options: string[] = []) => ({ id, kind, label, help: "", required: true, options });
  const kinds = (await sam.client.apps.view({ app, method: "fieldKinds", args: {} })).result as unknown;
  const names = JSON.stringify(kinds);
  const pick = (...of: string[]) => of.find((k) => names.includes(`"${k}"`))!;
  await call(sam, app, "updateForm", {
    formId: form, title: "Request a demo", description: "Tell us about your team and we will be in touch.",
    fields: [
      field("name", "text", "Your name"),
      field("email", "email", "Work email"),
      field("size", pick("choice", "select", "radio", "single"), "How big is your team?", SIZES),
      field("need", pick("checkboxes", "multi", "multiselect"), "What do you need first?", NEEDS),
    ],
  });
  const answers: [string, string, number, number[]][] = [
    ["Lena Fischer", "lena@harbour.example", 1, [0, 1]],
    ["Tomas Reyes", "tomas@fernhill.example", 1, [1]],
    ["Ines Duarte", "ines@bakerlowe.example", 0, [0, 2]],
    ["Noah Lind", "noah@tidewater.example", 2, [1, 2]],
    ["Aisha Khan", "aisha@marlow.example", 1, [0]],
    ["Owen Price", "owen@elmstreet.example", 0, [2]],
  ];
  for (const [name, email, size, needs] of answers)
    await call(sam, app, "submitResponse", {
      formId: form,
      answers: [
        { fieldId: "name", values: [name] },
        { fieldId: "email", values: [email] },
        { fieldId: "size", values: [SIZES[size]] },
        { fieldId: "need", values: needs.map((n) => NEEDS[n]) },
      ],
      source: "website",
    });
  const page = await sit(browser, sam, ORIGINS.forms, `${ORIGINS.forms}/?open=${app}`, STILL);
  await page.getByText("Request a demo").last().click();
  await page.getByRole("tab", { name: /Responses/ }).or(page.getByRole("button", { name: /Responses/ })).first().click();
  await expect(page.getByText("Lena Fischer").first()).toBeVisible();
  await still(page, "forms");
});

test("pass", async ({ browser }) => {
  const { org, people } = await team(["Sam Keller"], seed().passMpk);
  const sam = people[0]!;
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-pass", name: "Office", org })).appId;
  await call(sam, app, "renameVault", { name: "Office" });
  const page = await sit(browser, sam, ORIGINS.pass, `${ORIGINS.pass}/vault/${app}`, STILL);
  await page.getByTestId("setup-passphrase").fill("correct horse battery");
  await page.getByTestId("setup-passphrase-repeat").fill("correct horse battery");
  await page.getByTestId("setup-use-passphrase").click();
  await page.getByTestId("setup-create-recovery").click();
  const code = await page.getByTestId("setup-recovery-code").innerText();
  const last = page.getByTestId("setup-recovery-confirm");
  await last.fill(code.trim().slice(-4));
  await page.getByTestId("setup-recovery-done").click();
  for (const name of ["Office Wi-Fi", "Payroll", "Print shop", "Domain registrar", "Travel booking"]) {
    await page.getByTestId("secret-add").first().click();
    await page.getByTestId("sf-name").fill(name);
    await page.getByTestId("sf-username").fill("office@northwind.example");
    await page.getByTestId("sf-generate").first().click();
    await page.getByTestId("sf-save").click();
    await expect(page.getByTestId("secret-form")).toHaveCount(0);
  }
  await page.getByTestId("secret-row").first().click();
  await still(page, "pass");
});

test("support", async ({ browser }) => {
  const { org, people } = await team(["Sam Keller", "Ada Mensah"], devBundle("mero-support", "com.calimero.mero-support"));
  const [sam, ada] = people as [Person, Person];
  const app = (await sam.client.apps.create({ package: "com.calimero.mero-support", name: "Northwind Support", org })).appId;
  await call(sam, app, "setMyName", { name: "Sam" });
  await call(ada, app, "setMyName", { name: "Ada" });
  await call(sam, app, "setAvailable", { available: true });
  await call(sam, app, "saveArticle", {
    id: null, title: "Change the date of a booking", category: "Bookings", published: true,
    body: "Open the booking from your confirmation email and choose Change date. Group bookings can move once, free of charge.",
  });
  const tickets: [string, string, string, string, string[]][] = [
    ["Invoice shows the old address", "Our office moved in October. Can the last invoice carry the new address?", "Tomas Reyes", "tomas@fernhill.example", ["billing"]],
    ["Can two people manage one account?", "I would like my colleague to see our bookings too.", "Ines Duarte", "ines@bakerlowe.example", ["account"]],
    ["Confirmation email never came", "I booked this morning and have not heard anything yet.", "Noah Lind", "noah@tidewater.example", ["bookings"]],
    ["Change the date of a group booking", "We booked for twelve people on Friday. Can we change the date to the week after?", "Lena Fischer", "lena@harbour.example", ["bookings", "groups"]],
  ];
  let last = "";
  for (const [subject, body, name, email, tags] of tickets) {
    last = idOf(await call(sam, app, "createTicket", { subject, body, name, email }));
    await call(sam, app, "setTags", { id: last, tags });
  }
  await call(sam, app, "reply", { id: last, body: "Hi Lena, yes, a group booking can move once at no cost. Does Friday the week after suit all twelve of you?", note: false, status: "open", attachments: [] });
  await call(ada, app, "reply", { id: last, body: "The big room is free that Friday. I have held it for them.", note: true, status: null, attachments: [] });
  const page = await sit(browser, sam, ORIGINS.support, `${ORIGINS.support}/app?app=${app}`, STILL);
  await page.getByText("Change the date of a group booking").first().click();
  await expect(page.getByText("The big room is free").first()).toBeVisible();
  // The notices about the tickets go by themselves.
  await expect(page.getByText(/^New ticket #/)).toHaveCount(0, { timeout: 20_000 });
  await still(page, "support");
});
