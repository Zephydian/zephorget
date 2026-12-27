/** What the agent is told: everything that is on a page, and only what is sure. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { code, fill, HOME, numberOf, press, start } from './extension/world.ts';

type Chrome = { chrome: any; failed?: boolean };
const MAYBE = /may have happened.*Don’t do it again/;

test('what a press did, or may have done', { timeout: 120_000 }, async (t) => {
  const { w, call, open, change } = await start(t);
  const sent = () => w.pages.seen.filter((s) => s.path === '/sent').length;

  await t.test('an old page never passes for the new one', async () => {
    const { tab } = await open('/none');
    const r = await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/slow`, tab });
    assert.match(r.data.page_text, /Slow page/);
    assert.ok(!r.text.includes('No records found'));
  });
  await t.test('slow forms, late forms and pages that only change a part', async () => {
    for (const [name, result] of [['Send slowly', /# Sent/], ['Send in a moment', /# Sent/], ['Next step', /Step two/]] as const) {
      const { tab, page_text } = await open('/slow-forms');
      const r = await press(call, tab, page_text, name);
      assert.match(r.data.page_text, result, name);
      assert.equal(/same page/.test(r.data.not_sure ?? ''), name === 'Next step', name);
    }
    const { tab, page_text } = await open('/slow-forms');
    await press(call, tab, page_text, 'Count');
    assert.equal(code(await press(call, tab, page_text, 'Count')), 'pressed_already', 'something changed, and that may be all there is to see');
    await fill(call, tab, page_text, { Name: 'x' });
    assert.match((await press(call, tab, page_text, 'Count')).data.page_text, /Counted 2/);
    assert.equal(sent(), 2);
  });
  await t.test('nothing to see: it says so, and won’t press again before looking', async () => {
    const { tab, page_text: text } = await open('/slow-forms');
    assert.match((await press(call, tab, text, 'Nothing to see')).data.not_sure, /Nothing has changed.*Don’t press again/);
    assert.equal(code(await press(call, tab, text, 'Nothing to see')), 'pressed_already');
    assert.equal(await change('/slow-forms', 'count'), 1);
    await call('browser_wait', { tab, seconds: 1 });
    assert.equal(code(await press(call, tab, text, 'Nothing to see')), 'done');
    assert.match((await press(call, tab, text, 'Open a window')).data.not_sure, /opens a new window/);
    await change('/slow-forms', `hides.style.display = 'none'`);
    assert.equal(code(await press(call, tab, text, 'Soon gone')), 'old_number', 'hidden since');
    const away = await press(call, tab, text, 'Go away');
    assert.equal(code(away), 'left_site');
    assert.match(away.text, MAYBE);
  });
  await t.test('going back waits for what comes late', async () => {
    const { tab, page_text } = await open('/later');
    assert.match(page_text, /line 12\./, 'a page that is still adding to itself isn’t finished');
    await press(call, tab, page_text, 'On');
    assert.match((await call('browser_back', { tab })).data.page_text, /# Later.*line 12\./s);
    const slow = await open('/slow?ms=1500');
    assert.match((await press(call, slow.tab, slow.page_text, 'On')).data.page_text, /These are the terms/);
    assert.match((await call('browser_back', { tab: slow.tab })).data.page_text, /# Slow page/, 'not the page it is leaving');
  });
  await t.test('a page that changes while it is read is read once more', async () => {
    const { tab } = await open('/terms');
    const worker = w.context.serviceWorkers()[0]!;
    await worker.evaluate(() => {
      const g = globalThis as unknown as Chrome, real = g.chrome.scripting.executeScript;
      g.chrome.scripting.executeScript = async (x: { args?: { do: string }[] }) => { if (!g.failed && x.args?.[0]?.do === 'read') { g.failed = true; throw new Error('The frame was removed.'); } return real.call(g.chrome.scripting, x); };
    });
    assert.match((await call('browser_read', { tab })).data.page_text, /These are the terms/);
    assert.equal(await worker.evaluate(() => (globalThis as unknown as Chrome).failed), true);
  });
});

test('everything on a page gets to the agent, or it hears what is missing', { timeout: 120_000 }, async (t) => {
  const { w, call, open, change } = await start(t);
  const whole = async (path: string) => {
    const first = await open(path) as unknown as { tab: number; page_text: string; parts?: number; incomplete?: string };
    let text = first.page_text;
    for (let part = 2; part <= (first.parts ?? 1); part++) text += `\n${(await call('browser_read', { tab: first.tab, part })).data.page_text}`;
    return { ...first, text };
  };
  await t.test('cards, long links and hidden words', async () => {
    const { text, incomplete } = await whole('/cards');
    assert.match(incomplete!, /part 1 of \d.*Read the others/);
    assert.match(text, /^Quillon Testerby Age 55, Faketonville$/m, 'one card on a line of its own, and none lost');
    for (let i = 0; i < 200; i++) assert.ok(text.includes(`Person Number${i} `), String(i));
    assert.match(text, /link "View details", shows "Quillon Testerby 55, Faketonville"/);
    assert.match(text, /Also known as Quill Testerby"/);
    assert.match(text, /checkbox "I agree", shows "I agree that you may sell my data to your partners": not ticked/);
  });
  await t.test('a page too big to read', async () => {
    const { text, incomplete } = await whole('/huge');
    assert.ok(!text.includes('The very end'));
    assert.match(incomplete!, /too big, so its end was left out/);
    assert.match(text, /\[the rest of this page was left out/);
  });
  await t.test('what only loads further down', async () => {
    assert.match((await whole('/lazy')).text, /Quillon Testerby, far down/);
    const { tab, text, incomplete } = await whole('/endless'), last = (x: string) => Math.max(...[...x.matchAll(/Row (\d+)/g)].map((m) => Number(m[1])));
    assert.match(incomplete!, /keeps going when it is scrolled/);
    assert.ok(last((await call('browser_read', { tab })).data.page_text) > last(text), 'reading again gets further');
    assert.equal(await change('/endless', 'scrollY'), 0, 'and leaves it where it was');
  });
  await t.test('a tab behind others always gets a warning', async () => {
    const { tab } = await open('/terms');
    await w.context.serviceWorkers()[0]!.evaluate(async (path) => {
      const { chrome } = globalThis as unknown as Chrome;
      for (const x of await chrome.tabs.query({})) if (x.url?.endsWith(path)) await chrome.scripting.executeScript({ target: { tabId: x.id }, func: () => { const page = globalThis as unknown as { document: object }; Object.defineProperty(page.document, 'hidden', { value: true }); } });
    }, '/terms');
    assert.match((await call('browser_read', { tab })).data.incomplete, /behind others.*Don’t decide that something isn’t there/);
  });
  await t.test('its tabs have a window of their own, and stay awake', async () => {
    const all = await w.context.serviceWorkers()[0]!.evaluate(async () => (await (globalThis as unknown as Chrome).chrome.tabs.query({})).map((x: any) => ({ window: x.windowId, url: x.url, active: x.active, sleeps: x.autoDiscardable }))) as { window: number; url?: string; active: boolean; sleeps: boolean }[];
    const theirs = all.find((x) => x.url?.startsWith('http://127.0.0.1'))!, ours = all.filter((x) => x.url?.includes('peoplespotter'));
    assert.ok(ours.length > 0 && ours.every((x) => x.window !== theirs.window && !x.sleeps));
    assert.ok(ours.some((x) => x.active));
  });
  await t.test('waiting sees frames, shadow roots and styles', async () => {
    const { tab, page_text: text } = await open('/waits');
    assert.equal((await call('browser_wait', { tab, text: 'framed words', seconds: 5 })).data.found, true);
    await press(call, tab, text, 'Shade');
    assert.equal((await call('browser_wait', { tab, text: 'Shaded words', seconds: 5 })).data.found, true);
    assert.ok(!(await press(call, tab, text, 'Style')).data.page_text.includes('Styled words'));
    assert.match((await call('browser_wait', { tab, seconds: 10 })).data.page_text, /Styled words/);
  });
  await t.test('lists of suggestions, and dropdowns made of plain elements', async () => {
    let p = await open('/lists');
    const typed = await call('browser_fill', { tab: p.tab, values: [{ control: numberOf(p.page_text, 'Town'), value: 'Faketon' }] });
    assert.match(typed.data.suggestions, /press the right one/);
    p = (await call('browser_read', { tab: p.tab })).data;
    p = (await press(call, p.tab, p.page_text, 'Faketonville, IL')).data;
    assert.match(p.page_text, /Chose Faketonville, IL/);
    await fill(call, p.tab, p.page_text, { County: 'Made County' });
    p = (await press(call, p.tab, p.page_text, 'Choose a reason')).data;
    assert.match((await press(call, p.tab, p.page_text, 'Privacy')).data.page_text, /Reason: Privacy/);
  });
  await t.test('robot checks on a whole form, sums, codes and dates', async () => {
    let p = await open('/keyed') as Awaited<ReturnType<typeof open>> & { needs_user?: string };
    assert.match(p.needs_user!, /robot check/);
    assert.match(p.page_text, /box "Birth date" \(date, written as YYYY-MM-DD\)/);
    assert.match(p.page_text, /box "Born", example "MM\/DD\/YYYY"/);
    const [day, other] = (await call('browser_fill', { tab: p.tab, values: [{ control: numberOf(p.page_text, 'Birth date'), value: '01/02/2003' }, { control: numberOf(p.page_text, 'Email'), value: 'someone@example.net' }] })).data.filled;
    assert.deepEqual([day.ok, other.ok], [false, true]);
    assert.match(day.problem, /written as YYYY-MM-DD/);
    p = await open('/asks');
    assert.match(p.needs_user!, /robot check/);
    assert.throws(() => numberOf(p.page_text, 'Answer'));
    assert.ok(numberOf(p.page_text, 'Email') && numberOf(p.page_text, 'Passcode'), 'a code from an email isn’t a password');
    assert.throws(() => numberOf(p.page_text, 'Your passcode'));
  });
});

test('closing Zephorget closes the agent’s tabs, also in the middle of something, and leaves the person’s', { timeout: 60_000 }, async (t) => {
  const { w, call, open } = await start(t);
  const { tab } = await open('/terms');
  const busy = call('browser_wait', { tab, text: 'never there', seconds: 8 });
  await sleep(500);
  await w.dashboard.close();
  assert.ok((await busy).error);
  for (let i = 0; i < 100 && w.context.pages().some((p) => p.url().includes('peoplespotter')); i++) await sleep(200);
  assert.ok(!w.context.pages().some((p) => p.url().includes('peoplespotter')));
  assert.ok(!w.page.isClosed());
});
