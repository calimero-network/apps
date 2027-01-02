// The whole loop in a real browser (Playwright, Chromium): the widget on the demo website, an
// agent in the console, live. Run after scripts/seed_demo.py against a devserver:
//   node scripts/browser-test.cjs          (SHOTS=dir keeps screenshots; PLAYWRIGHT=path if not global)
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const SHOTS = process.env.SHOTS || require('os').tmpdir();
// A small valid PNG (24x24, orange).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAH0lEQVR4nGP4HyVPFcQwatCoQaMGjRo0atCoQQNvEACQl04uZAv52AAAAABJRU5ErkJggg==', 'base64');
// The console's conversation rows, and its devserver sign-in: a desk and a development account.
const ITEM = '[data-testid="conversation-item"]';
async function signIn(page, account) {
  await page.goto('http://127.0.0.1:7878/');
  await page.evaluate((a) => { localStorage.setItem('support.desk', 'acme'); localStorage.setItem('support.account', a); }, account);
}
(async () => {
  const b = await chromium.launch();
  const errs = [];
  // The devserver serves a visitor's events and presence as a node of cluster version 1.0.3
  // does, so the widget follows them live and no request of it is refused.
  const watch = (p, who) => { p.on('pageerror', e => errs.push(who + ' ' + e.message)); p.on('console', m => m.type() === 'error' && errs.push(who + ' ' + m.text())); p.on('dialog', d => { if (!d.message().startsWith('Delete conversation')) errs.push(who + ' DIALOG ' + d.message()); d.accept(); }); };
  // The customer on the company's website (another origin).
  const site = await (await b.newContext({ viewport: { width: 1280, height: 860 } })).newPage(); watch(site, 'site');
  await site.goto('http://127.0.0.1:8080/');
  await site.waitForFunction(() => window.MeroSupport, null, { timeout: 15000 });
  await site.waitForTimeout(1500);
  await site.screenshot({ path: SHOTS + '/1_site.png' });
  await site.evaluate(() => MeroSupport.open());
  const f = await (await site.waitForSelector('#mero-support', { state: 'attached' })).evaluateHandle(el => el.shadowRoot.querySelector('iframe'));
  const fr = await (await f.asElement()).contentFrame();
  await fr.waitForSelector('[data-go="new-chat"]', { timeout: 15000 });
  // The frame is the page the signed release marks, on the desk's route (cluster version 1.0.13),
  // framed because seed_demo.py listed this website; it names no website in its URL, and its
  // "ready" (the launcher takes the desk's color) went to the parent it pinned from the node's list.
  const framed = new URL(fr.url());
  if (framed.origin !== 'http://127.0.0.1:7878' || framed.pathname !== '/app/acme/widget/frame.html' || framed.searchParams.has('host')) {
    throw new Error('the widget is not the package\'s frame on the desk\'s route: ' + fr.url());
  }
  if (await fr.evaluate(() => document.documentElement.dataset.frame) !== 'package') throw new Error('the frame does not pin its parent to the desk\'s websites');
  await site.waitForFunction(() => getComputedStyle(document.getElementById('mero-support').shadowRoot.querySelector('.launcher')).backgroundColor === 'rgb(255, 90, 31)', null, { timeout: 15000 });
  console.log('  ok  the widget\'s frame comes from the desk\'s route of the package, for the website the desk lists, and answers it');
  await site.screenshot({ path: SHOTS + '/2_widget_home.png' });
  // The help center: search as you type, read an article, say it helped.
  await fr.fill('#kbq', 'missing');
  await fr.waitForSelector('#kbres [data-article]:has-text("missing")', { timeout: 10000 });
  await fr.click('#kbres [data-article]:has-text("missing")');
  await fr.waitForSelector('.article h2', { timeout: 10000 });
  if (!(await fr.textContent('.article h2')).includes('missing')) throw new Error('the help center search opened the wrong article');
  await fr.click('[data-helpful="yes"]');
  await fr.waitForSelector('#helpful .note');
  await site.screenshot({ path: SHOTS + '/2b_widget_article.png' });
  console.log('  ok  the help center searches, opens an article and takes feedback');
  await fr.click('[data-go="home"]');
  await fr.waitForSelector('[data-go="new-chat"]');
  await fr.click('[data-go="new-chat"]');
  // Deflection: what the customer types brings up articles before they send it.
  await fr.type('#text', 'Hi! Can I restore a single file from 3 months ago on the Personal plan?', { delay: 5 });
  await fr.waitForSelector('#suggest .articles li', { timeout: 10000 });
  await site.screenshot({ path: SHOTS + '/3a_widget_suggest.png' });
  console.log('  ok  articles are suggested while the customer writes');
  await fr.click('#send button');
  await fr.waitForSelector('.m.customer', { timeout: 15000 });
  // A screenshot attached from the widget (inline: the widget may not use the blob routes).
  await fr.setInputFiles('#file', { name: 'error.png', mimeType: 'image/png', buffer: PNG });
  await fr.waitForSelector('.chips .chip');
  await fr.click('#send button');
  await fr.waitForSelector('.atts .att.img img[src^="blob:"]', { timeout: 15000 });
  console.log('  ok  the customer attaches a screenshot, shown inline');
  // A file over what fits in one call: one byte body (uploadBody) through the demo's link, made
  // with maxBodyBytes (seed_demo.py), else in pieces (600 KB: three of 256 KB).
  const LOG = Buffer.alloc(600 * 1024, 'log line\n');
  await fr.setInputFiles('#file', { name: 'app.log', mimeType: 'text/plain', buffer: LOG });
  await fr.click('#send button');
  await fr.waitForSelector('.att:has-text("app.log")', { timeout: 30000 });
  if (await fr.evaluate(() => document.body.dataset.upload) !== 'body') throw new Error('the 600 KB file did not go as one byte body');
  if (await fr.evaluate(() => document.body.dataset.events) !== 'live') throw new Error('the widget does not follow its events');
  if (await fr.evaluate(() => document.body.dataset.presence) !== 'live') throw new Error('the widget does not follow its presence');
  console.log('  ok  a 600 KB file goes as one byte body and shows in the conversation; the widget follows its events and presence');
  await site.screenshot({ path: SHOTS + '/3_widget_sent.png' });
  // The agent in the console.
  const con = await (await b.newContext({ viewport: { width: 1400, height: 860 } })).newPage(); watch(con, 'console');
  await signIn(con, 'bob');
  await con.goto('http://127.0.0.1:7878/app/inbox/open');
  await con.waitForSelector(ITEM, { timeout: 15000 });
  const firstSubj = await con.textContent(ITEM + ' .subj');
  if (!firstSubj.includes('restore a single file')) throw new Error('the new chat is not at the top of the inbox');
  await con.click(ITEM);
  await con.waitForSelector('#reply');
  // Suggested answers from the knowledge base, for what the customer asked.
  await con.waitForSelector('.sugg .s', { timeout: 10000 });
  if (!(await con.textContent('.sugg')).includes('How long do you keep')) throw new Error('no suggested answer about retention');
  await con.waitForSelector('.atts .att.img img[src^="blob:"]', { timeout: 10000 });
  console.log('  ok  the agent gets suggested answers and sees the customer\'s screenshot');
  const [logDl] = await Promise.all([con.waitForEvent('download', { timeout: 15000 }), con.click('.att:has-text("app.log")')]);
  if (require('fs').statSync(await logDl.path()).size !== LOG.length) throw new Error('the 600 KB file did not stream back whole');
  console.log('  ok  the agent downloads it whole');
  // A second agent opens the same conversation: each sees the other through presence.
  const con2 = await (await b.newContext({ viewport: { width: 1400, height: 860 } })).newPage(); watch(con2, 'cy');
  await signIn(con2, 'cy');
  await con2.goto(con.url());
  await con2.waitForSelector('#reply', { timeout: 15000 });
  await con.waitForSelector('[data-testid="here"]:has-text("cy")', { timeout: 15000 });
  await con2.click('[data-tab="note"]');
  await con2.type('#reply', 'Checking the logs', { delay: 20 });
  await con.waitForSelector('[data-testid="here"]:has-text("writing a note")', { timeout: 15000 });
  await con2.close();
  console.log('  ok  agents see who else has the conversation open, and who is writing a note (presence)');
  // The customer types; the agent sees it.
  await fr.type('#text', 'Also', { delay: 20 });
  await con.waitForSelector('[data-testid="typing"]:has-text("typing")', { timeout: 10000 });
  console.log('  ok  the agent sees the customer typing');
  await fr.fill('#text', '');
  await con.type('#reply', 'Hi! Personal keeps 30 days of versions, so 3 months back is only on Team (90 days). Want me to upgrade you for a month free?', { delay: 2 });
  await fr.waitForSelector('#typing:not([hidden])[data-via="presence"]', { timeout: 10000 });
  console.log('  ok  the customer sees the agent typing, through the presence the agent addressed to them');
  await con.click('.sugg button:has-text("Send the article")');
  await con.setInputFiles('[data-testid="attach"]', { name: 'plans.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 plans and retention') });
  await con.waitForSelector('[data-testid="compose"] .files .chip');
  await con.screenshot({ path: SHOTS + '/4a_console_compose.png' });
  await con.click('[data-testid="send-pending"]');
  await con.waitForTimeout(1200);
  await con.click('[data-tab="note"]'); await con.fill('#reply', 'Offered a free month of Team; check with billing'); await con.click('[data-testid="send"]');
  await con.waitForTimeout(800);
  await con.screenshot({ path: SHOTS + '/4_console_thread.png' });
  // The reply reaches the widget on its event stream; the note never does.
  await fr.waitForSelector('.m.agent', { timeout: 10000 });
  const widgetText = await fr.textContent('.msgs');
  if (!widgetText.includes('Team (90 days)')) throw new Error('the reply did not reach the widget');
  if (widgetText.includes('billing')) throw new Error('an internal note reached the customer');
  await fr.waitForSelector('.artlink', { timeout: 10000 });
  await fr.waitForSelector('.att:has-text("plans.pdf")', { timeout: 10000 });
  const [dl] = await Promise.all([site.waitForEvent('download', { timeout: 10000 }), fr.click('.att:has-text("plans.pdf")')]);
  if (dl.suggestedFilename() !== 'plans.pdf') throw new Error('the attachment did not download');
  console.log('  ok  the reply carries an article link and a file the customer downloads (streamed)');
  const mine = await fr.$$eval('.m.customer', (e) => e.map((x) => x.textContent));
  if (mine.length !== 1) throw new Error(`the customer's message shows ${mine.length} times`);
  console.log('  ok  the agent\'s reply reaches the widget; the internal note does not');
  await site.screenshot({ path: SHOTS + '/5_widget_reply.png' });
  // Solve; the widget asks for a rating.
  await con.fill('#reply', 'Done, enjoy!'); await con.click('[data-tab="reply"]'); await con.fill('#reply', 'Done, enjoy!'); await con.click('[data-testid="send-solved"]');
  await fr.waitForSelector('[data-rate="good"]', { timeout: 10000 });
  await fr.click('[data-rate="good"]');
  await fr.waitForSelector('.note', { timeout: 10000 });
  console.log('  ok  solving it asks the customer for a rating, which reaches the desk');
  await site.screenshot({ path: SHOTS + '/6_widget_rated.png' });
  // Identity verification on the website: sign in, then the console shows a verified customer.
  await site.click('#account button'); await site.waitForTimeout(1500);
  await con.goto('http://127.0.0.1:7878/app/reports'); await con.waitForSelector('text=Median first reply');
  await con.screenshot({ path: SHOTS + '/7_reports.png' });
  await con.goto('http://127.0.0.1:7878/app/kb/1'); await con.waitForSelector('[data-testid="kb-editor"]');
  await con.screenshot({ path: SHOTS + '/7b_kb.png' });
  await con.goto('http://127.0.0.1:7878/app/settings'); await con.waitForSelector('#hours');
  await con.screenshot({ path: SHOTS + '/8_settings.png', fullPage: true });
  await con.goto('http://127.0.0.1:7878/app/inbox/open'); await con.waitForSelector(ITEM);
  await con.waitForTimeout(1500);
  const verified = await con.$$eval(ITEM + ' .verified', e => e.length);
  if (verified < 1) throw new Error('no verified customer in the inbox');
  console.log('  ok  a signed-in website user shows as verified');
  // Signing out on the website: the widget forgets this browser's visitor and starts afresh.
  const widget = async (what, test) => {
    const until = Date.now() + 15000;
    for (;;) {
      const f = site.frames().find((x) => x.url().includes('frame.html'));
      const home = f && await f.evaluate(() => ({ text: document.querySelector('.home')?.innerText ?? '', convs: document.querySelectorAll('.convs li').length })).catch(() => null);
      if (home?.text && test(home)) return f;
      if (Date.now() > until) throw new Error(`${what}: ${JSON.stringify(home)}`);
      await site.waitForTimeout(200);
    }
  };
  const key = (f) => f.evaluate(() => localStorage.getItem('mero.visitor.seed'));
  const home = await site.evaluate(() => MeroSupport.open()).then(() => site.frames().find((x) => x.url().includes('frame.html')));
  await home.evaluate(() => document.querySelector('[data-go="home"]')?.click());
  const first = await key(await widget('signed in, with their conversation', (h) => h.convs > 0 && h.text.includes('Signed in as Jane Cooper')));
  await site.click('#account button');
  const out = await key(await widget('signed out, nothing of theirs left', (h) => h.convs === 0 && !h.text.includes('Signed in as')));
  if (out === first) throw new Error('the visitor key stayed after signing out');
  console.log('  ok  signing out on the website starts the widget afresh, with a new visitor');
  await site.click('#account button');
  const again = await key(await widget('signed in again', (h) => h.text.includes('Signed in as Jane Cooper')));
  if (again !== out) throw new Error('signing in changed the visitor key');
  // Another user on the same page, with no sign-out between: a visitor of their own.
  await site.evaluate(async () => MeroSupport.identify(await (await fetch('/api/identity?user=user-8&name=Joe+Bloggs&email=joe%40x.example')).json()));
  const joe = await key(await widget('another user', (h) => h.convs === 0 && h.text.includes('Signed in as Joe Bloggs')));
  if (joe === again) throw new Error('another user kept the visitor key');
  // The browser logs the desk's refusal of the first try (`OtherUser`), once.
  const said = errs.findIndex((e) => e.startsWith('site ') && e.includes('422'));
  if (said < 0) throw new Error('the desk took another user on the same visitor key');
  errs.splice(said, 1);
  console.log('  ok  another user of the website gets a visitor of their own');
  await site.click('#account button'); await site.click('#account button');
  await widget('Jane again', (h) => h.text.includes('Signed in as Jane Cooper'));
  // An admin makes the embed code (its token is shown once); a customer writes meanwhile. The
  // live refresh must not redraw Settings and take the code away.
  const adm = await (await b.newContext({ viewport: { width: 1400, height: 860 } })).newPage(); watch(adm, 'ada');
  await signIn(adm, 'ada');
  await adm.goto('http://127.0.0.1:7878/app/settings'); await adm.waitForSelector('#mk:not([disabled])');
  await adm.waitForSelector('[data-testid="embed-mode"][data-mode="package"]', { timeout: 15000 });
  if ((await adm.inputValue('textarea[name="sites"]')).trim() !== 'http://127.0.0.1:8080') throw new Error('Settings do not list the desk\'s website');
  await adm.click('#mk');
  await adm.waitForSelector('[data-testid="embed"] pre', { timeout: 15000 });
  if (!(await adm.textContent('[data-testid="embed"] pre')).includes('src="http://127.0.0.1:7878/app/acme/widget/widget.js"')) throw new Error('the embed code does not load the package\'s widget');
  console.log('  ok  Settings list the website that shows the widget, and the embed code loads it from the desk\'s route');
  await fr.evaluate(() => document.querySelector('[data-go="new-chat"]').click());
  await fr.fill('#text', 'One more thing'); await fr.click('#send button');
  await adm.waitForTimeout(2500);
  if (!(await adm.$('[data-testid="embed"] pre'))) throw new Error('a live refresh redrew Settings and took the embed code away');
  console.log('  ok  the embed code stays on screen while customers write (Settings is not redrawn live)');
  // An agent deletes that conversation: it leaves the inbox, and the customer's open widget.
  await fr.waitForSelector('.m.customer');
  await con.click(ITEM + ':has-text("One more thing")'); await con.waitForSelector('[data-testid="delete-conversation"]');
  await con.screenshot({ path: SHOTS + '/8b_delete.png' });
  await con.click('[data-testid="delete-conversation"]');
  await con.waitForFunction((sel) => /inbox\/open$/.test(location.pathname) && ![...document.querySelectorAll(sel)].some((e) => e.textContent.includes('One more thing')), ITEM, { timeout: 10000 });
  await widget('deleted', (h) => h.convs === 0);
  console.log('  ok  an agent deletes a conversation, which leaves the inbox and the customer\'s widget');
  // A link made before uploads (no maxBodyBytes) gains them in place, from the list of links.
  const old = await adm.evaluate(async () => {
    const r = await fetch('/apps/acme/public-links', { method: 'POST', headers: { Authorization: 'Bearer ada', 'Content-Type': 'application/json' }, body: JSON.stringify({ label: 'old site' }) });
    return (await r.json()).link;
  });
  await adm.reload(); await adm.waitForSelector(`[data-link="${old}"] [data-uploads="no"]`, { timeout: 15000 });
  await adm.click(`[data-link="${old}"] [data-testid="allow-uploads"]`);
  await adm.waitForSelector(`[data-link="${old}"] [data-uploads="yes"]`, { timeout: 15000 });
  if (await adm.$(`[data-link="${old}"] [data-testid="allow-uploads"]`)) throw new Error('the link still offers uploads');
  await adm.close();
  console.log('  ok  an admin sees which links take uploads, and gives an old link uploads in place');
  // A website the desk does not list: the node's policy keeps the frame off it.
  const other = await (await b.newContext()).newPage();
  const refusedFrame = new Promise((res) => other.on('console', (m) => /frame-ancestors/.test(m.text()) && res(m.text())));
  await other.goto('http://localhost:8080/');
  await other.waitForFunction(() => window.MeroSupport, null, { timeout: 15000 });
  const why = await Promise.race([refusedFrame, new Promise((res) => setTimeout(() => res(null), 10000))]);
  if (!why) throw new Error('an unlisted website framed the package\'s widget');
  await other.close();
  console.log('  ok  a website the desk does not list cannot frame it (frame-ancestors)');
  // Mobile widget.
  const phone = await (await b.newContext({ ...require(process.env.PLAYWRIGHT || 'playwright').devices['iPhone 13'] })).newPage(); watch(phone, 'phone');
  await phone.goto('http://127.0.0.1:8080/'); await phone.waitForFunction(() => window.MeroSupport, null, { timeout: 15000 });
  await phone.evaluate(() => MeroSupport.open()); await phone.waitForTimeout(2500);
  await phone.screenshot({ path: SHOTS + '/9_phone.png' });
  if (errs.length) throw new Error('console errors: ' + errs.join(' | '));
  console.log('  ok  widget, console, rating, reports, knowledge base, settings and the phone layout render with no errors');
  console.log('all passed');
  await b.close();
})();
