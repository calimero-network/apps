// The console and the widget on a REAL cluster, in Chromium, through mero-js (attestation, the
// sealed channel, passkeys). Run after scripts/cluster-up.sh and scripts/cluster-web-up.sh:
//
//   node scripts/cluster-browser-test.cjs STATE_DIR INVITE_TOKEN
//
// The agent is a new account: it signs up in the console with a passkey (a virtual
// authenticator) and an organization invite, so it is a member of the desk's organization.
// SHOTS=dir keeps screenshots.
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const fs = require('fs');
const SHOTS = process.env.SHOTS || require('os').tmpdir();
// INVITE2 (optional): a second agent, to check presence between two consoles.
const [STATE, INVITE, INVITE2] = process.argv.slice(2);
const viaAda = (path) => fetch(`http://127.0.0.1:7971${path}`).then((r) => r.json());
const env = Object.fromEntries(fs.readFileSync(`${STATE}/web.env`, 'utf8').trim().split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAH0lEQVR4nGPQz79NFcQwatCoQaMGjRo0atCoQQNvEADI01Buzt9NVAAAAABJRU5ErkJggg==', 'base64');
const ok = (m) => console.log(`  ok  ${m}`);

let pages = [];
const errs = [];
(async () => {
  const b = await chromium.launch();
  const watch = (p, who) => {
    p.on('pageerror', (e) => errs.push(`${who} ${e.message}`));
    p.on('console', (m) => m.type() === 'error' && errs.push(`${who} ${m.text()}`));
  };

  // ---- the agent: sign up with a passkey and the invite
  const actx = await b.newContext({ viewport: { width: 1400, height: 860 } });
  const con = await actx.newPage(); watch(con, 'console'); pages.push(con);
  const cdp = await actx.newCDPSession(con);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await con.goto(env.CONSOLE);
  await con.waitForSelector('#su', { timeout: 30000 });
  await con.fill('#su [name=name]', 'Dee');
  await con.fill('#su [name=invite]', INVITE);
  await con.click('#su button');
  await con.waitForSelector('#nav a[href="#/kb"]', { timeout: 60000 });
  ok('an invited agent signs up in the console with a passkey (attested, sealed: mero-js)');
  await con.waitForFunction(() => document.querySelector('#who')?.textContent === 'Dee', null, { timeout: 15000 });
  ok('and the desk knows them by the name they gave');
  // The name also goes to the organization's member metadata, where Chat and Home read it.
  const dee = await con.getAttribute('#who', 'title');
  const org = await viaAda(`/orgs/${env.ORG}`);
  if (org.memberMetadata?.[dee]?.name !== 'Dee') throw new Error(`no name in the org's member metadata: ${JSON.stringify(org.memberMetadata?.[dee])}`);
  ok('and the organization\'s member metadata holds it, for other apps');
  await con.check('#available');
  await con.waitForTimeout(1500);

  // A help-center article, written in the console.
  await con.goto(env.CONSOLE.replace(/\?.*/, '') + '#/kb/new');
  await con.waitForSelector('#af');
  await con.fill('#af [name=title]', 'Restore a file from an earlier date');
  await con.fill('#af [name=category]', 'Restores');
  await con.fill('#af [name=body]', 'Open the app, choose Restore, pick the date and select the files. Personal keeps 30 days of versions, Team 90.');
  await con.click('#af button.primary');
  await con.waitForSelector('.kblist .ka', { timeout: 20000 });
  ok('the agent publishes a help-center article');

  // ---- the customer on the company's website (another origin); the widget is on localhost:5173
  const site = await (await b.newContext({ viewport: { width: 1280, height: 860 } })).newPage(); watch(site, 'site');
  await site.goto('http://127.0.0.1:8090/');
  await site.waitForFunction(() => window.MeroSupport, null, { timeout: 15000 });
  await site.evaluate(() => MeroSupport.open());
  const f = await (await site.waitForSelector('#mero-support', { state: 'attached' })).evaluateHandle((el) => el.shadowRoot.querySelector('iframe'));
  const fr = await (await f.asElement()).contentFrame();
  await fr.waitForSelector('#kbq', { timeout: 30000 });
  await fr.waitForFunction(() => document.querySelector('.head p')?.textContent.includes('online'), null, { timeout: 30000 });
  ok('the widget reaches the desk as a visitor through the public link, and shows the agent online');
  await fr.fill('#kbq', 'restore');
  await fr.waitForSelector('#kbres [data-article]:has-text("Restore a file")', { timeout: 15000 });
  ok('the help center finds the article');
  await fr.click('[data-go="new-chat"]');
  await fr.type('#text', 'Hi, how do I restore a file from last month?', { delay: 5 });
  await fr.waitForSelector('#suggest .articles li', { timeout: 15000 });
  ok('and suggests it while the customer writes');
  await fr.click('#send button');
  await fr.waitForSelector('.m.customer', { timeout: 30000 });
  await fr.setInputFiles('#file', { name: 'error.png', mimeType: 'image/png', buffer: PNG });
  await fr.click('#send button');
  await fr.waitForSelector('.atts .att.img img[src^="blob:"]', { timeout: 30000 });
  ok('the customer starts a chat and attaches a screenshot');
  await site.screenshot({ path: `${SHOTS}/c1_widget.png` });

  // ---- the agent: live inbox (the node's event stream), suggestions, the screenshot, typing
  await con.goto(env.CONSOLE.replace(/\?.*/, '') + '#/open');
  await con.waitForSelector('.list .item:has-text("restore a file")', { timeout: 30000 });
  await con.click('.list .item:has-text("restore a file")');
  await con.waitForSelector('.sugg .s:has-text("Restore a file")', { timeout: 30000 });
  await con.waitForSelector('.atts .att.img img[src^="blob:"]', { timeout: 30000 });
  ok('the agent opens it: suggested answer, and the screenshot');
  if (INVITE2) {
    // A second agent signs up and opens the same conversation: presence, through the node.
    const ctx2 = await b.newContext({ viewport: { width: 1400, height: 860 } });
    const con2 = await ctx2.newPage(); watch(con2, 'eli');
    const cdp2 = await ctx2.newCDPSession(con2);
    await cdp2.send('WebAuthn.enable');
    await cdp2.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
    await con2.goto(env.CONSOLE);
    await con2.waitForSelector('#su', { timeout: 30000 });
    await con2.fill('#su [name=name]', 'Eli');
    await con2.fill('#su [name=invite]', INVITE2);
    await con2.click('#su button');
    await con2.waitForSelector('#nav a[href="#/kb"]', { timeout: 60000 });
    await con2.goto(con.url());
    await con2.waitForSelector('#reply', { timeout: 30000 });
    await con.waitForSelector('#here:not([hidden]):has-text("Eli")', { timeout: 30000 });
    await con2.click('[data-tab="note"]');
    await con2.type('#reply', 'Looking at the logs', { delay: 30 });
    await con.waitForSelector('#here:has-text("writing a note")', { timeout: 30000 });
    await ctx2.close();
    ok('a second agent: each sees who else has it open and who is writing a note (presence, no log writes)');
  }
  await fr.type('#text', 'Also', { delay: 30 });
  await con.waitForSelector('#typing:not([hidden])', { timeout: 30000 });
  ok('the agent sees the customer typing');
  await fr.fill('#text', '');
  await con.click('.sugg [data-draft]');
  await con.type('#reply', ' Here is the full guide.', { delay: 10 });
  await fr.waitForFunction(() => { const t = document.querySelector('#typing'); return t && !t.hidden && t.textContent.includes('Dee'); }, null, { timeout: 30000 });
  ok('the customer sees "Dee is typing"');
  await con.setInputFiles('#attach', { name: 'restore-guide.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 restore guide') });
  await con.click('#send-pending');
  await con.waitForFunction(() => !document.querySelector('#files .chip'), null, { timeout: 30000 });
  await con.screenshot({ path: `${SHOTS}/c2_console.png` });

  await fr.waitForSelector('.att:has-text("restore-guide.pdf")', { timeout: 30000 });
  const [dl] = await Promise.all([site.waitForEvent('download', { timeout: 30000 }), fr.click('.att:has-text("restore-guide.pdf")')]);
  const got = fs.readFileSync(await dl.path(), 'utf8');
  if (got !== '%PDF-1.4 restore guide') throw new Error(`the download is wrong: ${got}`);
  ok('the reply reaches the widget; the customer downloads the agent\'s file (a streamed view, bytes egress on)');
  await site.screenshot({ path: `${SHOTS}/c3_widget_reply.png` });

  // Solve and rate.
  await con.selectOption('#st', 'solved');
  await fr.waitForSelector('[data-rate="good"]', { timeout: 30000 });
  await fr.click('[data-rate="good"]');
  await fr.waitForSelector('.note:has-text("Thanks for your feedback")', { timeout: 30000 });
  ok('solved and rated');

  // ---- settings: a public link made with the agent's passkey; business hours
  await con.goto(env.CONSOLE.replace(/\?.*/, '') + '#/settings');
  await con.waitForSelector('#hf');
  const admin = !(await con.$eval('#mk', (e) => e.disabled));
  if (admin) {
    await con.click('#mk');
    await con.waitForSelector('#embed pre', { timeout: 30000 });
    ok('an admin makes a public link and embed code (passkey step-up)');
  } else {
    ok('a member (not an admin) sees settings read-only');
  }
  await con.screenshot({ path: `${SHOTS}/c4_settings.png`, fullPage: true });

  // ---- the same console, served by the cluster from the signed package
  const served = await (await b.newContext()).newPage();
  served.on('pageerror', (e) => errs.push(`served ${e.message}`));
  await served.goto(env.SERVED);
  await served.waitForSelector('#si', { timeout: 30000 });
  const csp = (await served.goto(env.SERVED)).headers()['content-security-policy'] || '';
  await served.waitForSelector('#si', { timeout: 30000 });
  if (!csp.includes("script-src 'self'")) throw new Error('no content security policy on the served frontend');
  ok('the cluster serves the same console from the signed package, under its content security policy');

  const real = errs.filter((e) => !/Failed to load resource|ERR_ABORTED/.test(e));
  if (real.length) throw new Error(`console errors: ${real.join(' | ')}`);
  console.log('all passed');
  await b.close();
})().catch(async (e) => {
  console.error('FAILED', e.message);
  for (const p of pages) {
    console.error('PAGE', p.url(), (await p.textContent('#main').catch(() => '')).replace(/\s+/g, ' ').slice(0, 200));
    console.error('TOAST', await p.textContent('#toast').catch(() => ''));
    console.error('EMBED', await p.textContent('#embed').catch(() => ''));
  }
  if (errs.length) console.error('ERRORS', errs.join(' | '));
  process.exit(1);
});
