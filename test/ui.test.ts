/** Drives the real dashboard in a browser. Run with: npm run test:ui */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { PERSON } from './helpers/fixtures.ts';
import { startDemo } from './helpers/demo.ts';
import { Agent } from '../src/core/agent.ts';
import { openStore } from '../src/core/store.ts';

let browser: Browser;
/** Any installed Chromium browser works. It opens hidden, with an empty profile. A fresh one for each test, because Brave quits by itself after about 30 seconds. */
const installed = [process.env.TEST_BROWSER, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => p && existsSync(p));
beforeEach(async () => { browser = await chromium.launch(installed ? { executablePath: installed } : { channel: 'chrome' }); });
afterEach(() => browser?.close());

async function open(t: TestContext, { width = 1900, height = 1100, empty = false, dark = true, motion = false, expected = /409|400/ } = {}) {
  const demo = await startDemo({ empty });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? 'dark' : 'light', reducedMotion: motion ? 'no-preference' : 'reduce' });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message)).on('console', (m) => { if (m.type() === 'error' && !expected.test(m.text())) problems.push(m.text()); });
  await page.goto(demo.url);
  await page.getByRole('heading', { level: 1 }).waitFor();
  t.after(async () => { await context.close(); await demo.close(); assert.deepEqual(problems, []); });
  return { page, demo };
}
const go = (page: Page, name: string) => page.getByRole('navigation').getByRole('link', { name }).click();

test('P3-1 first visit: fill in a profile, with mistakes explained', async (t) => {
  const { page } = await open(t, { empty: true });
  const hero = page.getByText('Make the internet forget you.');
  await hero.waitFor();
  await page.getByRole('button', { name: 'Add details' }).click();
  for (const [label, value] of [['First name', PERSON.first_name], ['Last name', PERSON.last_name], ['City', PERSON.city], ['Year', PERSON.birth_year], ['Email for opt-outs', PERSON.email], ['Day', '30']] as const) await page.getByLabel(label).first().fill(value);
  await page.getByLabel('State').selectOption({ label: 'Illinois' });
  await page.getByRole('button', { name: 'Save details' }).click();
  await page.getByText('Add both the month and the day').waitFor();
  await page.getByLabel('Month').selectOption({ label: 'February' });
  await page.getByRole('button', { name: 'Save details' }).click();
  await page.getByText('That day doesn’t exist').waitFor();
  await page.getByLabel('Day').fill('5');
  await page.getByRole('button', { name: 'Save details' }).click();
  await page.getByText('Saved.').waitFor();
  await go(page, 'Home');
  await page.getByRole('heading', { name: 'Two things need you' }).waitFor();
  assert.equal(await hero.count(), 0, 'the hero is only for the first visit');
  await page.getByRole('heading', { name: 'SocialCatfish can’t look you up' }).waitFor();
});

test('P3-1 review: uncertain starts unticked, approve sends the rest, a missing ZIP code is explained', async (t) => {
  const { page } = await open(t);
  await page.getByRole('heading', { name: '4 things need you' }).waitFor();
  await page.getByRole('heading', { name: 'USPhonebook wants your ZIP code' }).waitFor();
  await page.getByRole('heading', { name: 'SocialCatfish can’t look you up' }).waitFor();
  await page.getByRole('button', { name: 'Review listings' }).click();
  const box = (name: string) => page.getByRole('checkbox', { name: new RegExp(name) });
  assert.equal(await box('Radaris').isChecked(), true);
  assert.equal(await box('SocialCatfish').isChecked(), false, 'a site that can’t look you up is never ticked for you');
  assert.equal(await box('Whitepages').isChecked(), false);
  assert.equal(await box('USPhonebook').isDisabled(), true);
  await box('ThatsThem').uncheck();
  await page.getByRole('button', { name: 'Approve 1 opt-out' }).click();
  await page.getByText('One opt-out is approved').waitFor();
  // The list follows a moment later.
  await box('Radaris').waitFor({ state: 'detached' });
  assert.equal(await box('Radaris').count(), 0);
  await page.getByRole('button', { name: 'Ask Claude to start' }).click();
  await page.getByText('I’ve approved some opt-outs').waitFor();
});

test('P3-1 approving one at a time', async (t) => {
  const { page } = await open(t);
  await go(page, 'Settings');
  await page.getByRole('radio', { name: 'One at a time' }).check();
  await page.getByText('Saved', { exact: true }).waitFor();
  await go(page, 'Review');
  await page.getByRole('button', { name: 'Approve this opt-out' }).first().waitFor();
  assert.equal(await page.getByRole('checkbox').count(), 0);
});

test('Profile: one detail at a time, private ones hidden, the rest untouched', async (t) => {
  const { page, demo } = await open(t);
  const saved = async () => { const store = await openStore(demo.dir, demo.keychain); try { return store.profile(); } finally { store.close(); } };
  await go(page, 'Profile');
  await page.getByText('USPhonebook is waiting for your ZIP code.').waitFor();
  await page.evaluate("location.hash = '#/profile/zip'");
  await page.getByLabel('ZIP code').fill('12');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Use the five-digit ZIP code').waitFor();
  await page.getByLabel('ZIP code').fill('00000');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Saved', { exact: true }).waitFor();
  const { zip, ...before } = await saved();
  assert.equal(zip, '00000');
  assert.equal(await page.getByText('12 Imaginary Way').count(), 0, 'the street is hidden until asked for');
  await page.getByRole('button', { name: 'Show address' }).click();
  await page.getByText('12 Imaginary Way').waitFor();
  await page.getByRole('button', { name: 'Edit past cities' }).click();
  assert.equal(await page.getByRole('button', { name: 'Edit name' }).isDisabled(), true, 'one at a time');
  await page.getByLabel('Add a city').fill('Springfield, IL');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Remove Madeupburg' }).click();
  await page.getByLabel('Add a city').fill('Nowhereton');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Saved', { exact: true }).waitFor();
  assert.deepEqual(await saved(), { ...before, zip, past_cities: ['Springfield, IL', 'Nowhereton'] });
  await page.getByRole('button', { name: 'Edit birth date' }).click();
  await page.getByLabel('Month').selectOption({ label: 'March' });
  await page.getByLabel('Day').fill('5');
  assert.deepEqual(await page.evaluate(CHECK), { sideways: false, faint: [], unnamed: [] });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('•••• ••, 1971').waitFor();
  assert.equal((await saved()).birth_date, '1971-03-05');
  await page.getByRole('button', { name: 'Edit phone' }).click();
  await page.getByRole('textbox', { name: 'Phone' }).fill('555-0199');
  await page.keyboard.press('Escape');
  assert.equal((await saved()).phone, PERSON.phone);
});

test('Settings: deleting needs the typed words, and can be backed out of', async (t) => {
  const { page } = await open(t);
  await go(page, 'Settings');
  assert.equal(await page.getByText('Browser extension').count(), 0, 'nobody without the extension hears about it');
  await page.getByRole('switch', { name: 'Remind me when a check is due' }).check();
  await page.getByText('Saved', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Delete…' }).click();
  const sure = page.getByRole('button', { name: 'Delete everything' });
  assert.equal(await sure.isDisabled(), true);
  await page.getByRole('button', { name: 'Keep my data' }).click();
  await page.getByRole('button', { name: 'Delete…' }).click();
  await page.getByLabel('Type “delete everything” to confirm').fill('delete everything');
  await sure.click();
  await page.getByRole('heading', { name: 'Everything is deleted' }).waitFor();
});

test('P3-12 the chat can be resized by mouse and keyboard, and remembers its width', async (t) => {
  const { page } = await open(t);
  const panel = page.getByRole('complementary', { name: 'Chat with Claude' });
  const width = async () => Math.round((await panel.boundingBox())!.width);
  assert.equal(await width(), 500);
  const edge = (await page.getByRole('separator').boundingBox())!;
  await page.mouse.move(edge.x + 5, 500);
  await page.mouse.down();
  await page.mouse.move(edge.x - 145, 500, { steps: 5 });
  await page.mouse.up();
  assert.ok(Math.abs(await width() - 650) <= 2, `${await width()}`);
  await page.getByRole('separator').focus();
  await page.keyboard.press('ArrowRight');
  const last = await width();
  assert.ok(last < 650);
  await page.waitForTimeout(300);
  await page.reload();
  await panel.waitFor();
  assert.equal(await width(), last);
  await page.getByRole('separator').press('Home');
  assert.equal(await width(), 340);
});

test('the chat answers, and never offers to approve', async (t) => {
  const { page } = await open(t, { width: 1300 });
  assert.equal(await page.getByRole('complementary').count(), 0, 'closed at first on smaller windows');
  await page.getByRole('button', { name: 'Talk to Claude' }).click();
  await page.getByLabel('Message Claude').fill('Please approve them all for me');
  await page.keyboard.press('Enter');
  await page.getByText('I can’t approve anything').waitFor();
  const turn = page.getByRole('region', { name: 'Your turn' });
  await turn.getByText('Approve 3 listings').waitFor();
  await page.getByRole('complementary').getByRole('link', { name: 'Review' }).click();
  await page.getByRole('heading', { level: 1, name: 'Review' }).waitFor();
  await go(page, 'Home').catch(() => page.evaluate("location.hash = '#/'"));
  await turn.getByRole('button', { name: 'Open Review' }).click();
  await page.getByRole('heading', { level: 1, name: 'Review' }).waitFor();
  await page.getByRole('button', { name: 'Close' }).click();
  assert.equal(await page.getByRole('complementary').count(), 0);
});

test('an agent that can’t be used yet says why, and can be tried again', async (t) => {
  const { page } = await open(t);
  const reason = 'Zephorget hasn’t been tested with your version of Robin.';
  const agent = { name: 'Robin', app: 'Robin CLI', company: 'Example Inc', install: '', sign_in: '' };
  await page.route('**/api/chat', (route) => route.fulfill({ json: { state: 'blocked', agent, messages: [{ id: 1, from: 'you', text: 'Hi' }, { id: 2, from: 'did', text: reason }] } }));
  const panel = page.getByRole('complementary', { name: 'Chat with Robin' });
  await panel.getByText('Robin CLI can’t be used yet').waitFor();
  await panel.getByText(reason).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Stop' }).count(), 0);
  await panel.getByLabel('Message Robin').fill('Hi again');
  assert.ok(await panel.getByRole('button', { name: 'Send' }).isEnabled());
});

test('"I’ve done it" tells Claude to go on, and older tasks stop asking', async (t) => {
  const { page } = await open(t);
  await page.getByRole('button', { name: 'Find my listings' }).click();
  await page.getByRole('button', { name: 'I’ve done it' }).click();
  await page.getByText('Done. Please continue.').waitFor();
  await page.getByRole('heading', { name: 'Was your turn' }).waitFor();
  await page.getByRole('button', { name: 'I’ve done it' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'I’ve done it' }).count(), 1, 'only the newest reply has buttons');
});

for (const motion of [false, true]) test(`progress shows up by itself when Claude saves something${motion ? ', and the eraser cleans up after itself' : ''}`, async (t) => {
  const { page, demo } = await open(t, { motion });
  await page.getByText('5 of 13 sites have let you go').waitFor();
  const store = await openStore(demo.dir, demo.keychain, () => new Date(Date.now() + 4 * 86_400_000));
  const agent = new Agent(store, demo.recipes);
  const listing = agent.listBrokers().find((b) => b.id === 'peoplesearchnow')!.listings[0]!;
  agent.recordCheck(listing.id, 'not_listed', 'No results');
  store.close();
  await page.getByText('6 of 13 sites have let you go').waitFor({ timeout: 5000 });
  if (motion) await page.locator('.rubber').waitFor({ state: 'attached' });
  await page.locator('.rubber').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.before, .crumb').count(), 0);
  assert.equal(await page.locator('.zone.gone').getByText(/People\s*Search\s*Now/).count(), 1);
});

test('P3-7 every screen: no sideways scrolling, readable text, keyboard reachable, in both themes', async (t) => {
  for (const dark of [true, false]) for (const width of [375, 1000, 1440, 1900]) {
    const { page } = await open(t, { width, dark });
    for (const name of ['Home', 'Review', 'Brokers', 'Profile', 'Settings']) {
      await go(page, name);
      await page.getByRole('heading', { level: 1, name }).waitFor();
      const report = await page.evaluate<{ sideways: boolean; faint: string[]; unnamed: string[] }>(CHECK);
      assert.equal(report.sideways, false, `${name} at ${width} scrolls sideways`);
      assert.deepEqual(report.faint, [], `${name} at ${width}, ${dark ? 'dark' : 'light'}`);
      assert.deepEqual(report.unnamed, [], name);
    }
    await page.keyboard.press('Tab');
    assert.notEqual(await page.evaluate('document.activeElement.tagName'), 'BODY');
  }
});

test('Brokers: tabs, filters and links lead to the right sites', async (t) => {
  const { page } = await open(t);
  const activity = page.locator('.box', { hasText: 'Recent activity' }).getByRole('link');
  await activity.filter({ hasText: 'Can’t look you up, so it’s your call' }).waitFor();
  assert.equal(await activity.filter({ hasText: 'USPhonebook' }).count(), 1, 'one line per site a day');
  await page.getByRole('link', { name: /Make sure you’re still gone/ }).first().click();
  await page.locator('.filters').getByText('5 of 15 sites').waitFor();
  await go(page, 'Brokers');
  const rows = page.locator('.broker'), tab = (name: string) => page.getByRole('group', { name: 'Show sites' }).getByRole('button', { name });
  const count = (text: string) => page.locator('.filters').getByText(text, { exact: true }).waitFor();
  await count('15 sites');
  assert.equal(await rows.count(), 15);
  for (const [name, n] of [['Needs you', 7], ['Still list you', 4], ['Letting go', 4], ['Not known yet', 1], ['Don’t list you', 1], ['Gone', 5]] as const) {
    await tab(name).click();
    await page.locator('.filters').getByText(`${n} of 15 sites`).waitFor();
    assert.equal(await rows.count(), n, name);
    assert.equal(await tab(name).getAttribute('aria-pressed'), 'true');
  }
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByRole('group', { name: 'Who does the opt-out' }).getByRole('button', { name: 'By hand' }).click();
  assert.deepEqual(await rows.evaluateAll((r) => r.map((e: { id: string }) => e.id)), ['site-mylife']);
  await page.getByLabel('Find a site').fill('zzz');
  await page.getByText('No sites match these filters.').waitFor();
  await page.evaluate("location.hash = '#/brokers/radaris'");
  await page.locator('#site-radaris[open]').waitFor();
  await count('15 sites');
  await page.locator('#site-radaris').getByRole('button', { name: 'Open Review' }).waitFor();
  assert.deepEqual((await page.evaluate<{ faint: string[]; unnamed: string[] }>(CHECK)).faint, []);
  await page.evaluate("location.hash = '#/brokers/gone'");
  await page.locator('.filters').getByText('5 of 15 sites').waitFor();
});

test('the first visit and the expired link: no sideways scrolling and readable text, in both themes', async (t) => {
  for (const dark of [true, false]) for (const width of [375, 1440]) {
    const { page, demo } = await open(t, { width, dark, empty: true, expected: /401/ });
    const check = async (name: string) => {
      const report = await page.evaluate<{ sideways: boolean; faint: string[]; unnamed: string[] }>(CHECK);
      assert.deepEqual(report, { sideways: false, faint: [], unnamed: [] }, `${name} at ${width}, ${dark ? 'dark' : 'light'}`);
    };
    await page.getByText('Make the internet forget you.').waitFor();
    await check('first visit');
    await page.evaluate('sessionStorage.clear()');
    await page.goto(demo.url.replace(/#.*/, ''));
    await page.getByRole('heading', { level: 1, name: 'This link has expired' }).waitFor();
    await check('expired link');
  }
});

/** Contrast of every piece of text against the nearest solid background, plus controls without a name. */
const CHECK = `(() => {
  const rgb = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
  const lum = ({ r, g, b }) => [r, g, b].map((v) => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
  const ground = (e) => { for (let n = e; n; n = n.parentElement) {
    const c = rgb(getComputedStyle(n).backgroundColor); if (c.a > .99) return c; } return rgb('rgb(255,255,255)'); };
  const faint = [];
  for (const e of document.querySelectorAll('#app *')) {
    if (!e.checkVisibility() || e.closest('.logo, :disabled') || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const s = getComputedStyle(e), a = lum(rgb(s.color)), b = lum(ground(e)), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    const need = parseFloat(s.fontSize) >= 24 ? 3 : 4.5;
    if (ratio < need) faint.push(e.textContent.trim().slice(0, 30) + ' ' + ratio.toFixed(2));
    if (parseFloat(s.fontSize) < 15) faint.push('small: ' + e.textContent.trim().slice(0, 30));
  }
  const unnamed = [...document.querySelectorAll('button, a, input, select, summary')].filter((e) => e.checkVisibility() && !(e.textContent.trim() || e.getAttribute('aria-label') || e.labels?.length)).map((e) => e.outerHTML.slice(0, 80));
  return { sideways: document.documentElement.scrollWidth > innerWidth, faint: [...new Set(faint)], unnamed };
})()`;
