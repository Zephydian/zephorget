/** What the agent is told: everything that is on a page, or what is missing. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { fill, HOME, numberOf, press, start } from './extension/world.ts';

type Chrome = { chrome: any };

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
    assert.match(incomplete!, /part 1 of \d.*Read part 2 next/);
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
  await t.test('a window the browser stopped drawing gets one too, though the page thinks it shows', async () => {
    const { tab } = await open('/none');
    await w.context.serviceWorkers()[0]!.evaluate(async (path) => {
      const { chrome } = globalThis as unknown as Chrome;
      for (const x of await chrome.tabs.query({})) if (x.url?.endsWith(path)) await chrome.scripting.executeScript({ target: { tabId: x.id }, func: () => { Object.assign(globalThis, { requestAnimationFrame: () => 0 }); } });
    }, '/none');
    assert.match((await call('browser_read', { tab })).data.incomplete, /its window is covered/);
  });
  await t.test('its tabs have a window of their own, and stay awake', async () => {
    await open('/terms');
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
  await t.test('a list that closes when its box is left or the page scrolls', async () => {
    let p = await open('/picky');
    await call('browser_fill', { tab: p.tab, values: [{ control: numberOf(p.page_text, 'Town'), value: 'Fake' }] });
    p = (await call('browser_read', { tab: p.tab })).data;
    assert.match((await press(call, p.tab, p.page_text, 'Faketonville, IL')).data.page_text, /Chose it/);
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

test('the agent’s tabs are marked, and the person can get to them from Zephorget', { timeout: 90_000 }, async (t) => {
  const { w, call, open } = await start(t);
  const notice = w.page.getByText('Your agent works in a separate window.');
  await w.page.bringToFront();
  assert.equal(await notice.count(), 0, 'not before there is one');
  const { tab } = await open('/terms');
  await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/none` });
  await notice.waitFor();
  const look = () => w.context.serviceWorkers()[0]!.evaluate(async () => {
    const { chrome } = globalThis as unknown as Chrome;
    const [tabs, groups] = await Promise.all([chrome.tabs.query({}), chrome.tabGroups.query({})]);
    return { groups: groups.map((g: any) => ({ id: g.id, title: g.title, color: g.color })), tabs: tabs.map((x: any) => ({ url: x.url ?? '', group: x.groupId, window: x.windowId })) };
  }) as Promise<{ groups: { id: number; title: string; color: string }[]; tabs: { url: string; group: number; window: number }[] }>;
  const { groups, tabs } = await look(), ours = tabs.filter((x) => x.url.includes('peoplespotter')), others = tabs.filter((x) => !x.url.includes('peoplespotter'));
  assert.deepEqual(groups.map(({ title, color }) => [title, color]), [['Zephorget', 'yellow']], 'one group for all of them');
  assert.ok(ours.length === 2 && ours.every((x) => x.group === groups[0]!.id) && others.every((x) => x.group === -1), 'only the agent’s own');

  // Without a screen the browser can't say which window is in front, so this looks at what it's asked to do.
  const asked = () => w.context.serviceWorkers()[0]!.evaluate(() => (globalThis as { asked?: number[] }).asked ?? []);
  await w.context.serviceWorkers()[0]!.evaluate(() => {
    const { chrome } = globalThis as unknown as Chrome, real = chrome.windows.update, all: number[] = (globalThis as { asked?: number[] }).asked = [];
    chrome.windows.update = (id: number, options: { focused?: boolean }) => { if (options.focused) all.push(id); return real.call(chrome.windows, id, options); };
  });
  const shows = async (times: number) => { for (let i = 0; i < 40 && (await asked()).length < times; i++) await sleep(100); await sleep(300); return asked(); };
  await sleep(1000);
  assert.deepEqual(await asked(), [], 'it doesn’t come forward by itself');
  await w.page.getByRole('button', { name: 'Show window' }).click();
  assert.deepEqual(await shows(1), [ours[0]!.window], 'the button brings it forward, once');

  // The same while the agent is busy, long before that is over.
  let over = false;
  const waiting = call('browser_wait', { tab, text: 'never there', seconds: 15 }).then(() => { over = true; });
  await sleep(500);
  await w.page.getByRole('button', { name: 'Show window' }).click();
  assert.deepEqual([await shows(2), over], [[ours[0]!.window, ours[0]!.window], false], 'also in the middle of something');
  await waiting;
  await call('browser_close');
  await notice.waitFor({ state: 'detached' });
});
