// The console and the widget on a REAL cluster, in Chromium, through mero-js (attestation, the
// sealed channel, passkeys), from a new account's first visit. Run after scripts/cluster-up.sh
// and scripts/cluster-web-up.sh:
//
//   node scripts/cluster-browser-test.cjs [STATE_DIR]      (default ~/.support-on-calimero-cluster)
//
// Sam signs up on the landing page with a passkey (Chromium's virtual authenticator), creates
// the help desk from the welcome panel (an organization and its desk "Support"), and gets the
// empty desk's checklist; makes a public link and embed code in Settings (a passkey step-up);
// a visitor on another origin pastes that code and chats; Sam answers from the live inbox.
// Sam then invites Dee from the console, Dee signs up from the invitation link and both see
// each other on the conversation (presence). Last, the cluster serves the same console from the
// signed package, under its content security policy.
//
// SHOTS=dir keeps screenshots (SCALE=2 for retina ones: docs/screens/onboarding.png and
// empty-desk.png come from here); PLAYWRIGHT=path if not on NODE_PATH.
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const STATE = process.argv[2] || path.join(os.homedir(), '.support-on-calimero-cluster');
const SHOTS = process.env.SHOTS || os.tmpdir();
const SCALE = Number(process.env.SCALE || 1);
const LOGIC = path.resolve(__dirname, '../logic');
const CONSOLE = 'http://localhost:3000';
// The website: any origin but the console's, served here with the embed code pasted. A real
// server, not a Playwright route: Chromium lets a page load the loopback widget only from
// another loopback page (local network access).
const SITE_PORT = 8091;
const SITE = `http://127.0.0.1:${SITE_PORT}`;
const NODE = 'http://127.0.0.1:2501/';
const env = Object.fromEntries(fs.readFileSync(`${STATE}/web.env`, 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));
const ok = (m) => console.log(`  ok  ${m}`);
const ITEM = '[data-testid="conversation-item"]';
const AUTHENTICATOR = { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true };

const pages = [];
const errs = [];
// Logged by the browser on every passkey sign-up (Chromium's own advice, not the app's) and by a
// stream the page reconnects.
const BENIGN = /Failed to load resource|ERR_ABORTED|pubKeyCredParams|ERR_NETWORK_CHANGED/;

/** A browser context with a virtual passkey authenticator, as a person's device. */
async function device(b, who, viewport = { width: 1440, height: 900 }) {
  const ctx = await b.newContext({ viewport, deviceScaleFactor: SCALE });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(`${who} ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !BENIGN.test(m.text()) && errs.push(`${who} ${m.text()}`));
  pages.push(page);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: AUTHENTICATOR });
  return { ctx, page, cdp, authenticatorId };
}

/**
 * The account's sign-up in the shared passkey panel: "Create an account", "Create passkey", and
 * the approval the page asks for right after (enabled only when the automatic one failed).
 */
async function signUp(page) {
  await page.getByTestId('signup-passkey').click();
  await page.getByTestId('signup-create').click();
  const approve = page.locator('[data-testid="signup-approve"]:enabled');
  const pending = page.locator('[data-testid="signup-approve"], [data-testid="signup-create"]');
  for (let i = 0; i < 120 && (await pending.count()); i++) {
    if (await approve.count()) await approve.click().catch(() => {});
    const failed = await page.getByTestId('signin-error').textContent({ timeout: 100 }).catch(() => null);
    if (failed) throw new Error(`sign-up failed: ${failed}`);
    await page.waitForTimeout(500);
  }
}

/**
 * merod local has no registry, and a package is installed per account (on Calimero Cloud the
 * node installs the release from the registry on first use). So the new account installs a
 * dev-signed package itself, with meroctl and the browser's own passkey, read out of the virtual
 * authenticator; then the authenticator's signature counter is moved past meroctl's.
 */
async function installPackage({ cdp, authenticatorId }) {
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  const c = credentials[0];
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'support-agent-'));
  const b64url = (s) => s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const file = path.join(home, 'dev-passkey.json');
  fs.writeFileSync(file, JSON.stringify({ pkcs8: b64url(c.privateKey), credentialId: b64url(c.credentialId), rpId: c.rpId, origin: CONSOLE, counter: c.signCount }));
  const run = (...a) => execFileSync('meroctl', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  run('--home', home, 'node', 'add', 'local', NODE, '--allow-mock');
  run('--home', home, 'login', '--dev-passkey', file);
  // A version of its own: one another account installed already is looked up in the registry.
  const mpk = path.join(home, 'desk.mpk');
  run('app', 'pack', LOGIC, '--wasm', `${STATE}/mero_support.wasm`, '--frontend', `${STATE}/web-pkg`, '--app-version', `0.2.${Date.now()}`, '--out', mpk);
  run('--home', home, 'package', 'install', '--path', mpk);
  const counter = JSON.parse(fs.readFileSync(file, 'utf8')).counter;
  await cdp.send('WebAuthn.removeCredential', { authenticatorId, credentialId: c.credentialId });
  await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: { ...c, signCount: counter } });
}

(async () => {
  const b = await chromium.launch();

  // ---- Sam: the landing page, a passkey sign-up, the welcome panel
  const sam = await device(b, 'sam');
  const con = sam.page;
  await con.goto(`${CONSOLE}/`);
  await con.getByRole('button', { name: 'Sign in' }).first().click();
  // This cluster has no Hyperfeed, so its front door signs people in here.
  await con.getByTestId('hyperfeed-door').getByRole('button', { name: 'Sign in' }).click();
  await signUp(con);
  await con.waitForURL(/\/app$/, { timeout: 60000 });
  await con.getByTestId('ns-create-btn').waitFor({ timeout: 60000 });
  await con.getByTestId('welcome-steps').waitFor();
  ok('a new agent signs up on the landing page with a passkey (attested, sealed: mero-js) and gets the welcome panel');
  await con.waitForTimeout(600);
  await con.screenshot({ path: `${SHOTS}/onboarding.png` });

  await installPackage(sam);
  await con.getByTestId('ns-create-btn').click();
  const create = con.locator('.mero-cw-card');
  await create.getByPlaceholder('e.g. Acme').fill('Northwind');
  await create.getByPlaceholder('what customers see, e.g. Sam').fill('Sam');
  await con.waitForTimeout(600); // the dialog's entrance
  await con.screenshot({ path: `${SHOTS}/onboarding-create.png` });
  await create.getByRole('button', { name: 'Continue' }).click();
  await create.getByRole('button', { name: 'Create help desk' }).click();
  await con.getByTestId('get-started').waitFor({ timeout: 90000 });
  await con.waitForURL(/\/app\/inbox\/open$/);
  const desk = con.getByTestId('desk-item');
  if ((await desk.count()) !== 1 || (await desk.textContent()).trim() !== 'Support') throw new Error(`the new organization's desks: ${await desk.allTextContents()}`);
  if ((await con.getByTestId('org-select').textContent()).trim() !== 'Northwind') throw new Error('the organization is not open');
  ok('"Create your help desk" makes the organization and its desk "Support" (a passkey approval), which opens');
  await con.waitForFunction(() => document.querySelector('[data-testid="current-identity-label"]')?.textContent?.includes('Sam'), null, { timeout: 30000 });
  ok('the desk knows the agent by the name given in the same dialog');
  await con.waitForTimeout(800);
  await con.screenshot({ path: `${SHOTS}/empty-desk.png` });
  ok('the empty desk shows the get-started checklist');

  await con.getByTestId('get-started-available').click();
  await con.locator('[data-testid="get-started"] .ok:has-text("You are available")').waitFor({ timeout: 30000 });
  ok('"Mark me available" from the checklist');

  // A help-center article, from the checklist.
  await con.getByRole('link', { name: 'New article' }).click();
  const editor = con.getByTestId('kb-editor');
  await editor.locator('[name=title]').fill('Restore a file from an earlier date');
  await editor.locator('[name=category]').fill('Restores');
  await editor.locator('[name=body]').fill('Open the app, choose Restore, pick the date and select the files. Personal keeps 30 days of versions, Team 90.');
  await editor.getByRole('button', { name: 'Save article' }).click();
  await con.locator('.ka:has-text("Restore a file")').waitFor({ timeout: 30000 });
  ok('the agent publishes a help-center article');

  // ---- the embed code: Settings, a public link (the instance manager's passkey step-up)
  await con.goto(`${CONSOLE}/app/inbox/open`);
  await con.getByRole('link', { name: 'Get the embed code' }).click();
  await con.waitForURL(/\/app\/settings#embed$/);
  // Opened at the embed panel, not the top of Settings.
  await con.waitForFunction(() => { const r = document.getElementById('embed')?.getBoundingClientRect(); return r && r.top >= 0 && r.top < innerHeight / 2; }, null, { timeout: 10000 })
    .catch(async () => { throw new Error(`Settings did not open at the embed panel (its top at ${await con.evaluate(() => document.getElementById('embed')?.getBoundingClientRect().top)})`); });
  await con.locator('#mk:not([disabled])').click();
  const pre = con.locator('[data-testid="embed"] pre');
  await pre.waitFor({ timeout: 60000 });
  const code = await pre.textContent();
  const loader = /src="([^"]+)"/.exec(code)?.[1];
  if (loader !== `${CONSOLE}/widget/widget.js`) throw new Error(`the embed code loads ${loader}`);
  if (!code.includes(`data-desk="`) || !/data-link="pl_[^"]+"/.test(code)) throw new Error(`no desk or link in the embed code: ${code}`);
  ok('Settings makes a public link and embed code (passkey step-up)');
  await con.waitForTimeout(500);
  await con.screenshot({ path: `${SHOTS}/c4_settings.png` });

  // ---- the customer on the company's website (another origin), the embed code pasted
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Northwind</title></head><body style="font-family:system-ui;padding:40px"><h1>Northwind</h1><p>Our shop.</p>${code}</body></html>`;
  const siteServer = require('http').createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(html));
  await new Promise((resolve) => siteServer.listen(SITE_PORT, '127.0.0.1', resolve));
  const siteCtx = await b.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: SCALE });
  const site = await siteCtx.newPage();
  site.on('pageerror', (e) => errs.push(`site ${e.message}`));
  site.on('console', (m) => m.type() === 'error' && !BENIGN.test(m.text()) && errs.push(`site ${m.text()}`));
  pages.push(site);
  await site.goto(`${SITE}/`);
  await site.waitForFunction(() => window.MeroSupport, null, { timeout: 15000 });
  await site.evaluate(() => window.MeroSupport.open());
  const f = await (await site.waitForSelector('#mero-support', { state: 'attached' })).evaluateHandle((el) => el.shadowRoot.querySelector('iframe'));
  const fr = await (await f.asElement()).contentFrame();
  await fr.waitForSelector('[data-go="new-chat"]', { timeout: 60000 });
  await fr.waitForFunction(() => document.querySelector('.head p')?.textContent.includes('online'), null, { timeout: 30000 });
  ok('the widget reaches the desk as a visitor through that link, from another origin, and shows the agent online');
  await fr.fill('#kbq', 'restore');
  await fr.waitForSelector('#kbres [data-article]:has-text("Restore a file")', { timeout: 30000 });
  ok('the help center finds the article');
  await fr.click('[data-go="new-chat"]');
  await fr.type('#text', 'Hi, how do I restore a file from last month?', { delay: 5 });
  await fr.waitForSelector('#suggest .articles li', { timeout: 30000 });
  ok('and suggests it while the customer writes');
  await fr.click('#send button');
  await fr.waitForSelector('.m.customer', { timeout: 30000 });
  ok('the visitor starts a chat');
  await site.screenshot({ path: `${SHOTS}/c1_widget.png` });

  // ---- Sam: the chat arrives in the inbox live (the node's event stream), no reload
  await con.getByTestId('nav-open').click();
  await con.locator(`${ITEM}:has-text("restore a file")`).waitFor({ timeout: 30000 });
  ok('it shows in the console inbox live');
  await con.locator(`${ITEM}:has-text("restore a file")`).click();
  await con.locator('.sugg .s:has-text("Restore a file")').waitFor({ timeout: 30000 });
  ok('the agent opens it, with the article as a suggested answer');

  await fr.type('#text', 'Also', { delay: 30 });
  await con.locator('[data-testid="typing"]:has-text("typing")').waitFor({ timeout: 30000 });
  ok('the agent sees the customer typing');
  // Core 1.0.3: the widget follows the desk's events and presence instead of polling, and its
  // typing reached the console through presence, not the desk's log.
  await fr.waitForFunction(() => document.body.dataset.events === 'live' && document.body.dataset.presence === 'live', null, { timeout: 30000 });
  await con.locator('[data-testid="typing"][data-customer-presence="1"]').waitFor({ timeout: 30000 });
  ok('the widget follows its events and presence (visitors, cluster version 1.0.3); the customer typed through presence');
  await fr.fill('#text', '');
  await con.locator('#reply').type('Open the app, choose Restore and pick the date.', { delay: 10 });
  await fr.waitForFunction(() => { const t = document.querySelector('#typing'); return t && !t.hidden && t.textContent.includes('Sam'); }, null, { timeout: 30000 });
  ok('the customer sees "Sam is typing"');
  if ((await fr.getAttribute('#typing', 'data-via')) !== 'presence') throw new Error('the agent\'s typing did not come through presence');
  ok('through the presence Sam addressed to that customer');
  await con.getByTestId('send-pending').click();
  await fr.waitForSelector('.m.agent', { timeout: 30000 });
  if (!(await fr.textContent('.msgs')).includes('choose Restore')) throw new Error('the reply did not reach the widget');
  ok('the agent replies; the widget gets it');
  // A file over the inline limit goes as one byte body: Settings made the link with maxBodyBytes.
  const log = Buffer.alloc(400 * 1024, 'restore log line\n');
  await fr.setInputFiles('#file', { name: 'restore.log', mimeType: 'text/plain', buffer: log });
  await fr.click('#send button');
  await fr.waitForSelector('.att:has-text("restore.log")', { timeout: 60000 });
  if ((await fr.evaluate(() => document.body.dataset.upload)) !== 'body') throw new Error('the file did not go as a byte body');
  await con.locator('text=restore.log').first().waitFor({ timeout: 30000 });
  ok('the customer sends a 400 KB file as one byte body; it reaches the console live');
  await site.screenshot({ path: `${SHOTS}/c3_widget_reply.png` });

  // ---- a second agent, invited from the console
  await con.getByTestId('sidebar-invite').click();
  const link = await inviteLink(con);
  const dee = await device(b, 'dee');
  await dee.page.goto(link);
  await dee.page.getByTestId('signup-passkey').waitFor({ timeout: 60000 });
  await signUp(dee.page);
  await dee.page.getByTestId('desk-item').waitFor({ timeout: 90000 });
  ok('an invited agent signs up from the invitation link and lands in the desk');
  // The sign-up asks no name; the console asks it once in the organization (its member metadata).
  await dee.page.getByTestId('alias-gate-name').fill('Dee', { timeout: 30000 });
  await dee.page.getByTestId('alias-gate-save').click();
  await dee.page.getByTestId('alias-gate').waitFor({ state: 'detached', timeout: 30000 });
  await dee.page.waitForFunction(() => document.querySelector('[data-testid="current-identity-label"]')?.textContent?.includes('Dee'), null, { timeout: 30000 });
  ok('and gives the name customers and agents see');
  await dee.page.goto(con.url());
  await dee.page.locator('#reply').waitFor({ timeout: 30000 });
  await con.locator('[data-testid="here"]:has-text("Dee")').waitFor({ timeout: 30000 });
  await dee.page.click('[data-tab="note"]');
  await dee.page.locator('#reply').type('Looking at the logs', { delay: 30 });
  await con.locator('[data-testid="here"]:has-text("writing a note")').waitFor({ timeout: 30000 });
  ok('both agents see each other on the conversation (presence, no log writes)');
  await con.waitForFunction(() => document.querySelector('[data-testid="nav-members"]')?.textContent?.includes('2'), null, { timeout: 30000 });
  ok('and the first console counts two agents, with no reload');
  await dee.ctx.close();

  // ---- the same console, served by the cluster from the signed package
  const served = await (await b.newContext()).newPage();
  served.on('pageerror', (e) => errs.push(`served ${e.message}`));
  const res = await served.goto(env.SERVED);
  const csp = res.headers()['content-security-policy'] || '';
  if (!csp.includes("script-src 'self'")) throw new Error('no content security policy on the served frontend');
  await served.getByRole('button', { name: 'Sign in' }).first().waitFor({ timeout: 30000 });
  ok('the cluster serves the same console from the signed package, under its content security policy');

  const real = errs.filter((e) => !BENIGN.test(e));
  if (real.length) throw new Error(`console errors: ${real.join(' | ')}`);
  console.log('all passed');
  siteServer.close();
  await b.close();
})().catch(async (e) => {
  console.error('FAILED', e.message);
  for (const p of pages) {
    if (p.isClosed()) continue;
    console.error('PAGE', p.url(), (await p.textContent('body').catch(() => '')).replace(/\s+/g, ' ').slice(0, 400));
    await p.screenshot({ path: `${SHOTS}/failed-${pages.indexOf(p)}.png` }).catch(() => {});
  }
  if (errs.length) console.error('ERRORS', errs.join(' | '));
  process.exit(1);
});

/** The invitation link from the shared invite dialog (mero-react's `InviteDialog`). */
async function inviteLink(page) {
  const dialog = page.locator('[role=dialog]').last();
  await dialog.waitFor({ timeout: 30000 });
  const make = dialog.getByRole('button', { name: /link|invite/i }).first();
  await make.click();
  for (let i = 0; i < 120; i++) {
    const text = await dialog.innerText().catch(() => '');
    const value = await dialog.locator('input, textarea').evaluateAll((els) => els.map((e) => e.value)).catch(() => []);
    const found = [text, ...value].join(' ').match(/https?:\/\/\S*invite=\S+/);
    if (found) {
      await page.keyboard.press('Escape');
      return found[0];
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`no invitation link in the dialog: ${await dialog.innerText()}`);
}
