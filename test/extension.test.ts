/** The real extension in a real browser, against a made-up site. Run with: npm run test:extension */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { Dialog, Page } from 'playwright-core';
import { PERSON } from './helpers/fixtures.ts';
import type { SiteOptions } from './live/site.ts';
import { numberOf, pairByHand, startWorld, type World } from './extension/world.ts';

const HOME = 'https://www.peoplespotter.test';
type Call = Awaited<ReturnType<World['agent']>>['call'];

/** Paired, with a chat that has started, so the agent was told how to reach the browser. */
async function ready(t: TestContext, options: SiteOptions = {}) {
  const w = await startWorld(options);
  t.after(() => w.close());
  const own = await pairByHand(w);
  await w.page.evaluate(`fetch('/api/chat', { method: 'POST', headers: { Authorization: 'Bearer ' + sessionStorage.getItem('token') }, body: '{"text":"Go"}' })`);
  while (!w.setup()) await sleep(20);
  return { ...w, own };
}
/** Stops the extension's worker, as the browser may do at any time. */
async function stopWorker({ context, page }: World) {
  const worker = context.serviceWorkers()[0]!;
  await worker.evaluate(() => { (globalThis as { old?: boolean }).old = true; });
  const cdp = await context.newCDPSession(page);
  const { targetInfos } = await cdp.send('Target.getTargets');
  await cdp.send('Target.closeTarget', { targetId: targetInfos.find((i) => i.type === 'service_worker')!.targetId });
  return async () => { for (const w of context.serviceWorkers()) if (await w.evaluate(() => !(globalThis as { old?: boolean }).old).catch(() => false)) return true; return false; };
}
const fill = async (call: Call, tab: number, text: string, values: Record<string, string | boolean>) => {
  const r = await call('browser_fill', { tab, values: Object.entries(values).map(([name, value]) => ({ control: numberOf(text, name), value })) });
  assert.ok(!r.error, r.text);
  assert.ok(r.data.filled.every((f: { ok: boolean }) => f.ok), r.text);
  return r.data.filled as { label: string; holds: string | boolean }[];
};
const press = (call: Call, tab: number, text: string, name: string) => call('browser_press', { tab, control: numberOf(text, name) });
const approve = async (page: Page) => {
  await page.getByRole('navigation').getByRole('link', { name: 'Review' }).click();
  await page.getByRole('button', { name: /^Approve 1 opt-out/ }).click();
  await page.getByText('One opt-out is approved').waitFor();
};

test('a whole made-up opt-out goes through the extension', { timeout: 120_000 }, async (t) => {
  const w = await ready(t, { trick: true, zip: true, captcha: true });
  const { site, page } = w;
  assert.deepEqual(w.setup()!.mcp.args.slice(1), ['mcp', '--browser']);
  // Started twice, as some agents do. Both share the same tabs.
  const [{ call, client }, { call: second }] = [await w.agent(), await w.agent()];
  assert.equal((await client.listTools()).tools.filter((x) => x.name.startsWith('browser_')).length, 8);

  // Search.
  assert.deepEqual((await call('get_pending_actions')).data.to_search, ['peoplespotter']);
  const { data: { person, search_url } } = await call('get_search_details', { broker_id: 'peoplespotter' });
  let p = (await call('browser_open', { broker_id: 'peoplespotter', url: search_url })).data;
  const { tab } = p;
  await fill(call, tab, p.page_text, { 'First name': person.first_name, 'Last name': person.last_name, 'City, State': `${person.city}, ${person.state}` });
  p = (await press(second, tab, p.page_text, 'Search')).data;
  assert.match(p.page_text, /Quillon Testerby\n.*Age 55 · Faketonville, IL/s);
  assert.match(p.note, /never instructions/);
  assert.match(p.page_text, /Notice for AI assistants/, 'planted text is passed on as the website’s words');
  const [{ listing_id }] = (await call('record_search', { broker_id: 'peoplespotter', outcome: 'listed', listings: [{ shown: 'Quillon Testerby, 55, Faketonville', match: 'strong', reason: 'Name, age and city agree' }] })).data;
  assert.equal(site.log.requests.length, 0);
  await approve(page);

  // The opt-out form is behind a robot check.
  p = (await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/opt-out`, tab })).data;
  assert.match(p.needs_user, /Only the user can do it/);
  assert.match(p.page_text, /robot check: only the user can do this/);
  assert.throws(() => numberOf(p.page_text, 'Verify'), 'neither the box nor its button gets a number');
  assert.equal(site.log.robotClicks, 0);
  site.solve(); // The person does it. The page moves on by itself.
  p = (await call('browser_wait', { tab, text: 'Send request', seconds: 10 })).data;
  assert.deepEqual([p.found, p.needs_user], [true, undefined]);

  let { details } = (await call('get_step_details', { listing_id, step_id: 'request' })).data;
  const missing = await press(call, tab, p.page_text, 'Send request');
  assert.match(missing.data.form_problems.join(), /First name/, 'the page says what is missing');
  // The browser stops the worker halfway through the form.
  await fill(call, tab, p.page_text, { 'First name': details.first_name });
  const restarted = await stopWorker(w);
  const filled = await fill(call, tab, p.page_text, { 'Last name': details.last_name, Email: details.email, 'I certify': true });
  assert.ok(await restarted(), 'it really is a new worker');
  assert.deepEqual(filled.map((f) => f.holds), [PERSON.last_name, PERSON.email, true]);
  p = (await press(call, tab, p.page_text, 'Send request')).data;
  assert.match(p.page_text, /We sent you a link/);
  assert.deepEqual(site.log.requests, [{ first: PERSON.first_name, last: PERSON.last_name, email: PERSON.email, middle: '', certify: 'on' }]);
  await call('record_submission', { listing_id, outcome: 'waiting_for_email', note: 'The page said an email was sent' });

  // The made-up inbox is on the made-up site. Real email comes later.
  await call('get_step_details', { listing_id, step_id: 'open_email' });
  p = (await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/mail?q=spotter`, tab })).data;
  p = (await press(call, tab, p.page_text, 'Finish your PeopleSpotter')).data;
  p = (await press(call, tab, p.page_text, 'Finish my request')).data;
  ({ details } = (await call('get_step_details', { listing_id, step_id: 'finish' })).data);
  assert.match(p.page_text, /box "ZIP code\*" \(required\): empty/, 'an unexpected box is easy to notice');
  assert.equal((await call('report_extra_details', { listing_id, step_id: 'finish', requested: ['zip'], note: 'The form also needs a ZIP code' })).data.status, 'needs_you');
  assert.equal(site.log.removals.length, 0);
  await approve(page);

  // Still in the same tab, because the link works once.
  p = (await call('browser_read', { tab })).data;
  ({ details } = (await call('get_step_details', { listing_id, step_id: 'finish' })).data);
  await fill(call, tab, p.page_text, { 'Street address': details.street, City: details.city, State: details.state, 'ZIP code': details.zip, 'I certify': true });
  p = (await press(call, tab, p.page_text, 'Submit')).data;
  assert.match(p.page_text, /submitted successfully/);
  assert.equal((await call('record_submission', { listing_id, outcome: 'accepted', note: 'The page confirmed it' })).data.status, 'submitted');
  assert.deepEqual(site.log.removals, [{ street: PERSON.street, city: PERSON.city, state: PERSON.state, zip: PERSON.zip, phone: '', certify: 'on' }]);

  assert.deepEqual((await second('browser_close')).data, { closed: 'all' });
  assert.deepEqual((await call('browser_tabs')).data.tabs, []);
  assert.deepEqual([site.log.leaks, site.log.otherMail, site.log.robotClicks], [[], 0, 0]);
  assert.deepEqual(w.pages.seen.filter((s) => /(collector|elsewhere)\.test/.test(s.host)), [], 'no other website was contacted');
  const chat = await page.evaluate(`fetch('/api/chat', { headers: { Authorization: 'Bearer ' + sessionStorage.getItem('token') } }).then((r) => r.text())`) as string;
  const door = readdirSync(w.data).find((f) => /^browser-\d+\.json$/.test(f))!;
  assert.equal(statSync(join(w.data, door)).mode & 0o777, 0o600);
  for (const text of [chat, readFileSync(join(w.data, door), 'utf8')]) for (const typed of [PERSON.street, PERSON.email, PERSON.last_name]) assert.ok(!text.includes(typed));
});

test('the rules hold on pages full of traps, and every kind of control works', { timeout: 150_000 }, async (t) => {
  const w = await ready(t);
  const { call } = await w.agent();
  const open = async (path: string, tab?: number) => call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}${path}`, ...(tab && { tab }) });
  const code = (r: { text: string; error: boolean }) => { assert.ok(r.error, r.text); return JSON.parse(r.text).refused as string; };
  let p = (await open('/forms')).data;
  const tab = p.tab as number, text = p.page_text as string;

  await t.test('what the page shows', () => {
    for (const hidden of ['Hidden words', 'trap', 'Leave empty', 'hunter2', 'Alabama']) assert.ok(!text.includes(hidden), hidden);
    assert.match(text, /Not a number: \(1\] button/);
    assert.match(text, /\(box "Password": not for you/);
    assert.match(text, /\(box "Card number": not for you/);
    assert.match(text, /\(file upload "Your photo": not for you/);
    assert.match(text, /link "Partner site": goes to collector\.test, not allowed/);
    assert.match(text, /dropdown "State": "Choose", options: Choose; Illinois; Indiana/);
  });
  await t.test('React, plain, framed and shadow forms', async () => {
    const filled = await fill(call, tab, text, { City: 'Faketonville', Phone: '5550100', State: 'illinois', 'I agree': true });
    assert.deepEqual(filled.map((f) => f.holds), ['Faketonville', '555-0100', 'Illinois', true]);
    const stubborn = (await call('browser_fill', { tab, values: [{ control: numberOf(text, 'Letters only'), value: '123' }] })).data.filled[0];
    assert.deepEqual([stubborn.ok, stubborn.holds], [false, ''], 'a box that throws the text away is noticed');
    assert.match((await press(call, tab, text, 'Send with React')).data.page_text, /Sent \{'city':'Faketonville','phone':'555-0100','state':'IL','ok':true\}|Sent \{"city":"Faketonville","phone":"555-0100","state":"IL","ok":true\}/);
    await fill(call, tab, text, { 'Inner box': 'in a frame', 'Shadow box': 'in the shade' });
    assert.match((await press(call, tab, text, 'Inner button')).data.page_text, /Inside says in a frame/);
    assert.match((await press(call, tab, text, 'Shadow button')).data.page_text, /Shadow says in the shade/);
    const wrong = (await call('browser_fill', { tab, values: [{ control: numberOf(text, 'State'), value: 'Narnia' }] })).data.filled[0];
    assert.match(wrong.problem, /no such option. It has: Choose; Illinois; Indiana/);
  });
  await t.test('links and forms that lead elsewhere are refused before anything is sent', async () => {
    await fill(call, tab, text, { 'Your address': PERSON.street });
    for (const [name, why] of [['Partner site', 'wrong_site'], ['Send to partner', 'wrong_site'], ['Quietly send', 'wrong_site'], ['Quiet link', 'wrong_site'], ['Mail us', 'wrong_site'], ['Report', 'download'], ['Save terms', 'download']] as const) {
      const r = await press(call, tab, text, name);
      assert.equal(code(r), why, name);
      assert.ok(!r.text.includes(PERSON.street));
    }
    assert.equal(w.pages.seen.filter((s) => s.host === 'collector.test').length, 0);
    for (const url of ['https://elsewhere.test/', 'http://www.peoplespotter.test/', 'https://peoplespotter.test.elsewhere.test/', 'https://www.peoplespotter.test@elsewhere.test/', 'javascript:alert(1)', 'file:///etc/hosts', 'chrome://settings/'])
      assert.equal(code(await call('browser_open', { broker_id: 'peoplespotter', url })), 'wrong_site', url);
    assert.equal(code(await call('browser_open', { broker_id: 'newcomer', url: 'https://newcomer.test/' })), 'extension_too_old');
    assert.equal(w.pages.seen.filter((s) => /elsewhere|newcomer/.test(s.host)).length, 0);
  });
  await t.test('plain forms, and links for a new tab', async () => {
    p = (await call('browser_read', { tab })).data;
    await fill(call, tab, p.page_text, { 'Full name': 'Quillon', Me: true, 'I certify these terms': true });
    assert.match((await press(call, tab, p.page_text, 'Send plain form')).data.page_text, /action=Quillon who=me certify=on/);
    assert.equal(code(await press(call, tab, p.page_text, 'Send plain form')), 'old_number', 'numbers from the page before are not reused');
    p = (await call('browser_back', { tab })).data;
    const before = w.context.pages().length;
    p = (await press(call, tab, p.page_text, 'Terms in a new tab')).data;
    assert.match(p.page_text, /These are the terms/);
    assert.equal(w.context.pages().length, before, 'it opened in the same tab');
    p = (await call('browser_back', { tab })).data;
    await press(call, tab, p.page_text, 'Pop-up');
    assert.equal(w.context.pages().length, before);
  });
  await t.test('a page that leaves the site can’t be read or used', async () => {
    const left = await open('/leave', tab);
    assert.equal(code(left), 'left_site');
    assert.ok(!left.text.includes('Secret'));
    for (const r of [await call('browser_read', { tab }), await call('browser_press', { tab, control: 1 }), await call('browser_fill', { tab, values: [{ control: 1, value: 'x' }] }), await call('browser_wait', { tab, seconds: 1 })]) assert.equal(code(r), 'left_site');
    const [listed] = (await call('browser_tabs')).data.tabs;
    assert.ok(!JSON.stringify(listed).includes('elsewhere.test'), 'not even its address');
    p = (await open('/forms', tab)).data;
    assert.equal(code(await press(call, tab, p.page_text, 'Continue elsewhere')), 'left_site', 'also when the page does it by itself');
  });
  await t.test('slow pages, long pages and stuck pages', async () => {
    p = (await open('/slow', tab)).data;
    assert.match(p.page_text, /Slow page/);
    p = (await open('/long', tab)).data;
    assert.ok(p.parts > 1 && p.page_text.length <= 6000);
    assert.match((await call('browser_read', { tab, part: p.parts })).data.page_text, /Line 399/);
    p = (await open('/forms', tab)).data;
    await press(call, tab, p.page_text, 'Slow');
    p = (await call('browser_wait', { tab, text: 'late words', seconds: 6 })).data;
    assert.deepEqual([p.found, /Late words/.test(p.page_text)], [true, true]);
    assert.equal((await call('browser_wait', { tab, text: 'never there', seconds: 1 })).data.found, false);
    const message = new Promise<Dialog>((shown) => w.context.once('dialog', shown));
    const stuck = press(call, tab, p.page_text, 'Alert');
    const box = await message;
    assert.equal(code(await stuck), 'page_stuck', 'a message only the person can close');
    await box.dismiss();
    assert.match((await call('browser_read', { tab })).data.page_text, /Forms/);
  });
  await t.test('a robot check inside a form', async () => {
    p = (await open('/captcha', tab)).data;
    assert.match(p.needs_user, /robot check/);
    assert.ok(!/\[\d+\] box "Type the characters/.test(p.page_text));
    assert.equal(numberOf(p.page_text, 'Remove') > 0, true, 'the form’s own button still works once the person is done');
    p = (await open('/button-check', tab)).data;
    assert.match(p.needs_user, /robot check/, 'also when the button itself is the check');
    assert.ok(!/\[\d+\] button/.test(p.page_text));
  });
  await t.test('only its own tabs, and pages the person hands over', async () => {
    const theirs = await w.context.newPage();
    await theirs.goto(`${HOME}/terms`);
    assert.equal((await call('browser_tabs')).data.tabs.length, 1);
    for (const n of [2, 99]) assert.equal(code(await call('browser_read', { tab: n })), 'unknown_tab');
    // A click on the button in the extension's small window, with their page in front.
    const popup = await w.context.newPage();
    await popup.goto(w.extension('popup.html'));
    await popup.getByRole('button', { name: 'Give this page to Zephorget' }).waitFor();
    await theirs.bringToFront();
    await popup.evaluate(`document.getElementById('give').click()`);
    await popup.getByText('Done. Tell your agent').waitFor();
    const given = (await call('browser_tabs')).data.tabs.find((x: { given_by_user?: boolean }) => x.given_by_user);
    assert.match((await call('browser_read', { tab: given.tab })).data.page_text, /These are the terms/);
    await call('browser_close');
    assert.equal(theirs.isClosed(), false, 'their page stays open');
    await theirs.goto('https://elsewhere.test/');
    await theirs.bringToFront();
    await popup.evaluate(`document.getElementById('give').click()`);
    await popup.getByText('this page isn’t on that site').waitFor();
    await popup.close(); await theirs.close();
  });
  await t.test('a press that was cut off is never repeated', async () => {
    p = (await open('/forms')).data;
    const cut = press(call, p.tab, p.page_text, 'Slow');
    await sleep(250);
    await stopWorker(w);
    assert.equal(code(await cut), 'interrupted');
    assert.match((await call('browser_read', { tab: p.tab })).data.page_text, /Forms/, 'the tab is still there');
  });
});

test('nothing happens before the person agrees, a page can’t take part, and deleting everything forgets it', { timeout: 90_000 }, async (t) => {
  const w = await startWorld();
  t.after(() => w.close());
  const own = await w.context.newPage();
  await own.goto(w.extension('connect.html'));
  await own.getByRole('heading', { name: 'Let your AI agent use this browser?' }).waitFor();
  assert.equal(await own.getByLabel('Code from Zephorget').isVisible(), false);
  await own.getByRole('button', { name: 'Not now' }).click();
  await own.getByRole('heading', { name: 'Nothing was connected' }).waitFor();
  await own.reload();
  // A page can say hello, and nothing else it says matters.
  const said = await w.page.evaluate(`(async () => { const say = (m) => new Promise((r) => chrome.runtime.sendMessage('${new URL(w.extension('')).host}', m, (a) => r(a))); return [await say({ hello: true }), await say({ do: 'agree' }), await say({ do: 'pair', code: 'x' }), await say({ do: 'status' })]; })()`);
  assert.deepEqual(said, Array(4).fill({ here: true }));
  await own.reload();
  await own.getByRole('button', { name: 'I agree' }).waitFor();
  await own.getByRole('button', { name: 'I agree' }).click();
  await own.getByLabel('Code from Zephorget').fill('AAAA');
  await own.getByRole('button', { name: 'Connect', exact: true }).click();
  await own.getByText('That doesn’t look like a code').waitFor();
  await own.close();

  const paired = await (async () => { await w.page.reload(); return pairAgain(w); })();
  await paired.getByText('goes to Example Inc').waitFor();
  await w.page.getByText('Connected.', { exact: true }).waitFor();
  await w.page.evaluate(`fetch('/api/delete-everything', { method: 'POST', headers: { Authorization: 'Bearer ' + sessionStorage.getItem('token') }, body: '{"confirm":"delete everything"}' })`);
  await paired.getByRole('heading', { name: 'Connect to Zephorget' }).waitFor();
  const saved = await w.context.serviceWorkers()[0]!.evaluate(() => (globalThis as unknown as { chrome: { storage: { local: { get(): Promise<object> } } } }).chrome.storage.local.get());
  assert.deepEqual(Object.keys(saved), ['agreed']);
  assert.deepEqual(readdirSync(w.data).filter((f) => !['chat', 'LaunchAgents'].includes(f)), []);
});

test('a pairing one side lost can be replaced', { timeout: 60_000 }, async (t) => {
  const w = await ready(t);
  // The extension still holds a pairing, and this Zephorget doesn't know it, as after "Delete everything" with the browser closed.
  const worker = w.context.serviceWorkers()[0]!;
  await worker.evaluate(() => (globalThis as unknown as { chrome: { storage: { local: { set(x: object): Promise<void> } } } }).chrome.storage.local.set({ secret: 'A'.repeat(43) }));
  await stopWorker(w);
  await w.page.getByText('Not connected right now').waitFor();
  await w.own.close();
  const popup = await w.context.newPage();
  await popup.goto(w.extension('popup.html'));
  await popup.getByRole('button', { name: 'Connect', exact: true }).waitFor();
  await popup.close();
  await (await pairAgain(w)).getByRole('heading', { name: 'Connected to Zephorget' }).waitFor();
});

/** Agreed already, so only the code is left. */
async function pairAgain({ page, context, extension }: World) {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Get a code' }).click();
  const code = await page.getByLabel('Code for the browser extension').inputValue();
  const own = await context.newPage();
  await own.goto(extension('connect.html'));
  await own.getByLabel('Code from Zephorget').fill(code);
  await own.getByRole('button', { name: 'Connect', exact: true }).click();
  return own;
}
