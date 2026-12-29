/** The agent's tabs next to Zephorget's: they stay behind it, come forward only for a moment, and never in the middle of the person's typing. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { EXTENSION_ID } from '../src/browser/protocol.ts';
import { HOME, start, stopWorker, type World } from './extension/world.ts';

type Chrome = { chrome: any };
/** What happened to the tabs since the last time, in order: which came to the front, and which got a window of their own. */
async function watching(t: TestContext, options: Parameters<typeof start>[1] = {}) {
  const { w, call, open } = await start(t, options);
  await w.own.close();
  await w.page.bringToFront();
  const inWorker = <T>(f: () => T | Promise<T>) => w.context.serviceWorkers()[0]!.evaluate(f) as Promise<T>;
  await inWorker(() => {
    const { chrome } = globalThis as unknown as Chrome, seen: string[] = (globalThis as { seen?: string[] }).seen = [];
    const name = async (id: number) => ((await chrome.tabs.get(id)).url ?? '').startsWith('http://127.0.0.1') ? 'Zephorget' : 'agent';
    chrome.tabs.onActivated.addListener(({ tabId }: { tabId: number }) => void name(tabId).then((who) => seen.push(`${who} in front`)));
    chrome.tabs.onDetached.addListener(() => seen.push('moved'));
  });
  const seen = async () => { await sleep(300); return inWorker(() => (globalThis as { seen?: string[] }).seen!.splice(0)); };
  const look = () => inWorker(async () => {
    const { chrome } = globalThis as unknown as Chrome;
    const [tabs, groups] = await Promise.all([chrome.tabs.query({}), chrome.tabGroups.query({})]);
    return { groups: groups.map((g: any) => ({ id: g.id, title: g.title, color: g.color })) as { id: number; title: string; color: string }[], tabs: tabs.map((x: any) => ({ url: x.url ?? '', group: x.groupId, window: x.windowId, front: x.active })) as { url: string; group: number; window: number; front: boolean }[] };
  });
  return { w: w as World, call, open, seen, look };
}
/** Waits for the agent's tab to be in front. */
const inFront = async (seen: () => Promise<string[]>) => { let shown: string[] = []; for (let i = 0; i < 60 && !shown.length; i++) shown = await seen(); assert.deepEqual(shown, ['agent in front']); };
const ours = (x: { url: string }) => x.url.includes('peoplespotter');

test('the agent works behind Zephorget’s page, in marked tabs, and shows one only to be sure', { timeout: 90_000 }, async (t) => {
  const { w, call, open, seen, look } = await watching(t);
  const notice = w.page.getByText('Your agent works in the purple “Zephorget” tabs.');
  assert.equal(await notice.count(), 0, 'not before there are any');
  const { tab, ...first } = await open('/terms') as { tab: number; read_behind?: string; incomplete?: string };
  assert.deepEqual(await seen(), [], 'opening a page changes nothing for the person');
  assert.match(first.read_behind!, /read it once more with browser_read/);
  assert.equal(first.incomplete, undefined);
  await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/none` });
  await notice.waitFor();
  const { groups, tabs } = await look();
  assert.deepEqual(groups.map(({ title, color }) => [title, color]), [['Zephorget', 'purple']], 'one group for all of them');
  assert.equal(tabs.filter(ours).length, 2);
  assert.ok(tabs.every((x) => x.window === tabs[0]!.window && x.group === (ours(x) ? groups[0]!.id : -1)), 'one window, and only the agent’s own are marked');

  const sure = (await call('browser_read', { tab })).data;
  assert.deepEqual([sure.read_behind, sure.incomplete], [undefined, undefined]);
  assert.deepEqual(await seen(), ['agent in front', 'Zephorget in front'], 'for a moment, and back again');

  await call('browser_read', { tab: tab + 1 });
  const { tab: long, ...start } = (await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/cards` })).data;
  assert.ok(start.parts > 1);
  const refused = await call('record_search', { broker_id: 'peoplespotter', outcome: 'not_listed' });
  assert.ok(refused.error && refused.text.includes('read_again'), 'a page nobody saw isn’t enough to say that');
  let rest = (await call('browser_read', { tab: long })).data;
  while (rest.part < rest.parts) rest = (await call('browser_read', { tab: long, part: rest.part + 1 })).data;
  assert.deepEqual([rest.read_behind, rest.incomplete], [undefined, undefined], 'the other parts come from the same look');
  assert.equal((await call('record_search', { broker_id: 'peoplespotter', outcome: 'not_listed' })).error, false);
  await call('browser_close', { tab: long });
  await seen();

  // The person can look whenever they like, also while the agent is busy. Then it stays there.
  let over = false;
  const waiting = call('browser_wait', { tab, text: 'never there', seconds: 12 }).then(() => { over = true; });
  await sleep(500);
  await w.page.getByRole('button', { name: 'Show tab' }).click();
  await sleep(1000);
  assert.deepEqual([await seen(), over], [['agent in front'], false]);
  await waiting;
  assert.deepEqual(await seen(), [], 'nobody takes them back');
  await call('browser_close');
  await notice.waitFor({ state: 'detached' });
});

test('it never takes the place of the person’s typing, or of a tab of their own', { timeout: 120_000 }, async (t) => {
  const { w, call, open, seen, look } = await watching(t);
  const { tab } = await open('/terms');
  await w.page.getByText('Your agent works in the purple').waitFor();
  await w.page.getByRole('button', { name: 'Talk to Robin' }).click();
  const box = w.page.getByLabel('Message Robin');
  let reading = true;
  const read = call('browser_read', { tab }).then((r) => { reading = false; return r.data; });
  let typed = '';
  while (reading) { await box.press('a'); typed += 'a'; await sleep(200); }
  assert.equal((await read).incomplete, undefined, 'it was seen all the same');
  assert.equal(await box.inputValue(), typed, 'every key arrived');
  const during = await seen();
  assert.ok(during.includes('moved') && !during.includes('Zephorget in front'), `a window of its own, and Zephorget never left the front: ${during.join()}`);
  const after = await look();
  assert.ok(after.tabs.every((x) => x.window === after.tabs[0]!.window), 'and it is back');
  assert.equal(after.tabs.find(ours)!.group, after.groups[0]!.id);

  const theirs = await w.context.newPage();
  await theirs.goto(`http://127.0.0.1:${w.site.port}/`).catch(() => {});
  await seen();
  await call('browser_read', { tab });
  const other = await seen();
  assert.ok(other.includes('moved') && !other.includes('Zephorget in front'), other.join());
  assert.equal(await theirs.evaluate('document.visibilityState'), 'visible');
});

test('what the person types or clicks while a page is in front for a moment doesn’t end up in it', { timeout: 90_000 }, async (t) => {
  const { w, call, open, seen } = await watching(t);
  const { tab } = await open('/opt-out');
  await sleep(6500); // Longer than the last click in Zephorget counts.
  const theirs = w.context.pages().find((p) => p.url().endsWith('/opt-out'))!, box = theirs.locator('input[name=first]');
  await box.evaluate((el) => (el as unknown as { focus(): void }).focus());
  const read = call('browser_read', { tab });
  let shown: string[] = [];
  for (let i = 0; i < 40 && !shown.length; i++) shown = await seen();
  assert.deepEqual(shown, ['agent in front']);
  await theirs.keyboard.type('my secret');
  await theirs.locator('input[name=certify]').click({ force: true, noWaitAfter: true, timeout: 1000 }).catch(() => {});
  assert.deepEqual([await box.inputValue(), await theirs.locator('input[name=certify]').isChecked()], ['', false]);
  await read;
  assert.deepEqual(await seen(), ['Zephorget in front']);
  await theirs.keyboard.type('now it works');
  assert.equal(await box.inputValue(), 'now it works', 'the page is the person’s again');
});

test('nor in a frame inside that page, of the site itself or of another one', { timeout: 120_000 }, async (t) => {
  const inner = '<!doctype html><title>Inner</title><input name="inner" style="width:300px;height:100px" onclick="this.dataset.clicked = 1">';
  const { w, call, open, seen } = await watching(t, { more: (req, res) => {
    const src = { '/framed-own': '/inner', '/framed-other': 'https://robot-check.test/inner', '/framed-closed': 'https://robot-check.test/inner', '/framed-dialog': 'https://robot-check.test/inner', '/framed-later': 'https://robot-check.test/inner' }[req.url!];
    if (!src && req.url !== '/inner') return false;
    const frame = `<iframe src="${src}" style="width:600px;height:200px"></iframe>`;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(!src ? inner : `<!doctype html><title>Framed</title><p>Fill in the form below to opt out.</p>${req.url === '/framed-closed' ? `<div id="host"></div><script>host.attachShadow({ mode: 'closed' }).innerHTML = '${frame}'</script>` : /dialog|later/.test(req.url!) ? `<dialog>${frame}</dialog><script>if (${req.url === '/framed-dialog'}) document.querySelector('dialog').showModal()</script>` : frame}`);
    return true;
  } });
  for (const path of ['/framed-own', '/framed-other', '/framed-closed', '/framed-dialog', '/framed-later']) await t.test(path, async () => {
    const { tab } = await open(path);
    await sleep(6500);
    await seen();
    const theirs = w.context.pages().find((p) => p.url().endsWith(path))!, box = theirs.frames().find((f) => f.url().endsWith('/inner'))!.locator('input');
    if (path !== '/framed-later') await box.focus();
    const read = call('browser_read', { tab });
    await inFront(seen);
    if (path === '/framed-later') { await theirs.evaluate('document.querySelector("dialog").showModal(); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))'); await sleep(100); }
    await theirs.keyboard.type('my secret');
    const at = (await box.boundingBox())!;
    await theirs.mouse.click(at.x + 20, at.y + 20);
    await theirs.keyboard.type('my secret');
    assert.deepEqual([await box.inputValue(), await box.getAttribute('data-clicked')], ['', null]);
    assert.doesNotMatch((await read).text, /my secret/);
    assert.deepEqual(await seen(), ['Zephorget in front']);
    await theirs.mouse.click(at.x + 20, at.y + 20);
    await theirs.keyboard.type('mine');
    assert.deepEqual([await box.inputValue(), await box.getAttribute('data-clicked')], ['mine', '1'], 'afterwards it works again');
    assert.equal(await theirs.evaluate('document.querySelectorAll("[popover]").length'), 0, 'nothing is left behind');
  });
});

test('nor in a page or frame that only loads during that moment', { timeout: 90_000 }, async (t) => {
  const { w, call, open, seen } = await watching(t, { more: (req, res) => {
    const page = { '/moves': '<p>One moment, you are being sent on.</p>', '/arrived': '<p>Fill in your name.</p><input autofocus>', '/reloads': '<p>Fill in the form below.</p><iframe src="/arrived"></iframe>' }[req.url!];
    if (page) { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(`<!doctype html><title>Page</title>${page}`); }
    return !!page;
  } });
  for (const [path, go] of [['/moves', 'location.href = "/arrived"'], ['/reloads', 'frames[0].location.reload()']] as const) await t.test(path, async () => {
    const { tab } = await open(path);
    await sleep(6500);
    await seen();
    const theirs = w.context.pages().find((p) => p.url().endsWith(path))!;
    if (path === '/reloads') await theirs.frames()[1]!.locator('input').focus();
    const read = call('browser_read', { tab });
    await inFront(seen);
    await Promise.all([theirs.waitForEvent('framenavigated'), theirs.evaluate(go).catch(() => {})]);
    const box = (path === '/moves' ? theirs.mainFrame() : theirs.frames()[1]!).locator('input');
    await box.waitFor();
    await sleep(100);
    await box.focus();
    await theirs.keyboard.type('my secret');
    assert.equal(await box.inputValue(), '');
    await read;
    assert.deepEqual(await seen(), ['Zephorget in front']);
    await box.focus();
    await theirs.keyboard.type('mine');
    assert.equal(await box.inputValue(), 'mine');
  });
});

test('a tab that is closed while it shows makes room for Zephorget, not for another one of the agent’s', { timeout: 90_000 }, async (t) => {
  const { w, call, seen, look } = await watching(t);
  await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/terms` });
  const { tab } = (await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/none` })).data;
  await sleep(6500);
  const read = call('browser_read', { tab });
  await inFront(seen);
  await w.context.pages().find((p) => p.url().endsWith('/none'))!.close();
  assert.equal((await read).error, true);
  await sleep(300);
  assert.match((await look()).tabs.find((x) => x.front)!.url, /^http:\/\/127\.0\.0\.1/);
});

test('a tab the person asks for stays, whatever the agent was doing with it', { timeout: 120_000 }, async (t) => {
  const { w, call, open, seen, look } = await watching(t);
  const { tab } = await open('/opt-out'), show = w.page.getByRole('button', { name: 'Show tab' });
  await show.waitFor();
  await w.page.getByRole('button', { name: 'Talk to Robin' }).click();
  const box = w.page.getByLabel('Message Robin');
  const front = async () => { const { tabs, groups } = await look(), x = tabs.find(ours)!; return { front: x.front, same: tabs.every((y) => y.window === x.window), marked: x.group === groups[0]?.id }; };
  for (const [when, ready] of [['while it waits for the typing to stop', async () => { await sleep(1500); }], ['in its small window', async () => { while (!(await seen()).includes('moved')) await box.press('a'); }],
    ['just as that window is being made', async () => {
      const worker = w.context.serviceWorkers()[0]!;
      await worker.evaluate(() => { const g = globalThis as unknown as Chrome & { making?: boolean }, real = g.chrome.windows.create; g.chrome.windows.create = async (x: object) => { g.making = true; g.chrome.windows.create = real; await new Promise((r) => setTimeout(r, 1500)); return real.call(g.chrome.windows, x); }; });
      while (!await worker.evaluate(() => (globalThis as { making?: boolean }).making === true)) await box.press('a');
    }]] as const) await t.test(when, async () => {
    await w.page.bringToFront();
    await seen();
    await box.press('a');
    const typing = setInterval(() => void box.press('a').catch(() => {}), 400);
    const read = call('browser_read', { tab });
    await ready();
    clearInterval(typing);
    await show.click();
    assert.equal((await read).error, false);
    await sleep(500);
    assert.deepEqual(await front(), { front: true, same: true, marked: true });
    const theirs = w.context.pages().find((p) => p.url().endsWith('/opt-out'))!, name = theirs.locator('input[name=first]');
    await name.fill('');
    await name.click();
    await theirs.keyboard.type('mine');
    assert.equal(await name.inputValue(), 'mine', 'and it’s theirs to use');
  });
});

test('a moment that was cut short when the browser stopped the worker is undone', { timeout: 120_000 }, async (t) => {
  const { w, call, open, seen, look } = await watching(t);
  const { tab } = await open('/terms');
  await sleep(6500);
  void call('browser_read', { tab }).catch(() => {});
  await inFront(seen);
  const back = await stopWorker(w);
  for (let i = 0; i < 100 && !await back(); i++) { await sleep(300); await w.page.evaluate("chrome.runtime?.sendMessage?.('" + EXTENSION_ID + "', {})").catch(() => {}); }
  const from = Date.now(), front = async () => (await look()).tabs.find((x) => x.front)!.url;
  while (!(await front()).startsWith('http://127.0.0.1') && Date.now() - from < 15_000) await sleep(100);
  const saved = await w.context.serviceWorkers().at(-1)!.evaluate(async () => JSON.stringify((await (globalThis as unknown as Chrome).chrome.storage.session.get('state')).state.moment ?? 'nothing')).catch(String);
  assert.match(await front(), /^http:\/\/127\.0\.0\.1/, `still in front, and saved about it: ${saved}`);
});

test('there is one group, and none is left when its tabs are closed', { timeout: 90_000 }, async (t) => {
  const { w, call, look } = await watching(t), worker = w.context.serviceWorkers()[0]!;
  // One that was still open when the extension started again.
  const before = await worker.evaluate(async () => {
    const { chrome } = globalThis as unknown as Chrome, [home] = await chrome.tabs.query({ url: 'http://127.0.0.1/*' });
    const { id } = await chrome.tabs.create({ windowId: home.windowId, url: 'about:blank', active: false }), group = await chrome.tabs.group({ tabIds: [id] });
    await chrome.tabGroups.update(group, { title: 'Zephorget', color: 'purple' });
    return { id, group };
  });
  await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/terms` });
  await worker.evaluate((group) => (globalThis as unknown as Chrome).chrome.tabGroups.update(group, { title: 'My name for it', color: 'green' }), before.group);
  await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/none` });
  let now = await look();
  assert.deepEqual([now.groups.map((g) => g.id), now.tabs.filter(ours).map((x) => x.group)], [[before.group], [before.group, before.group]]);
  await call('browser_close');
  await worker.evaluate((id) => (globalThis as unknown as Chrome).chrome.tabs.remove(id), before.id);

  // In a window of its own. The browser saves a group that closes together with its window, and shows a button for it from then on.
  await w.page.goto('about:blank');
  await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/terms` });
  now = await look();
  assert.equal(now.groups.length, 1);
  assert.notEqual(now.tabs.find(ours)!.window, now.tabs.find((x) => !ours(x))!.window);
  await worker.evaluate(() => {
    const g = globalThis as unknown as Chrome & { order?: string[] }, order: string[] = g.order = [];
    g.chrome.tabs.onUpdated.addListener((_: number, x: { groupId?: number }) => { if (x.groupId === -1) order.push('left the group'); });
    g.chrome.tabs.onRemoved.addListener(() => order.push('closed'));
  });
  await call('browser_close');
  await sleep(300);
  assert.deepEqual(await worker.evaluate(() => (globalThis as { order?: string[] }).order), ['left the group', 'closed']);
});

test('a page the person handed over goes back into their own group', { timeout: 90_000 }, async (t) => {
  const { w, call, open, seen, look } = await watching(t), worker = w.context.serviceWorkers()[0]!;
  await open('/none'); // So there is a site being worked on.
  const theirs = await w.context.newPage();
  await theirs.goto(`${HOME}/terms`);
  const popup = await w.context.newPage();
  await popup.goto(w.extension('popup.html'));
  await popup.getByRole('button', { name: 'Give this page to Zephorget' }).waitFor();
  await theirs.bringToFront();
  await popup.evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent === 'Give this page to Zephorget').click()");
  let tab: number | undefined;
  for (let i = 0; i < 20 && !tab; i++) { await sleep(200); tab = (await call('browser_tabs')).data.tabs.find((x: { url: string }) => x.url.endsWith('/terms'))?.tab; }
  await popup.close();
  await worker.evaluate(async () => {
    const { chrome } = globalThis as unknown as Chrome, [x] = await chrome.tabs.query({ url: '*://*.peoplespotter.test/terms' });
    await chrome.tabGroups.update(await chrome.tabs.group({ tabIds: [x.id] }), { title: 'Mine', color: 'green' });
  });
  await w.page.bringToFront();
  await w.page.getByRole('button', { name: 'Talk to Robin' }).click(); // Busy, so it gets the small window.
  await seen();
  const box = w.page.getByLabel('Message Robin'), typing = setInterval(() => void box.press('a').catch(() => {}), 300);
  await sleep(1500);
  const read = await call('browser_read', { tab });
  clearInterval(typing);
  assert.equal(read.error, false);
  const during = await seen();
  assert.equal(during.filter((x) => x === 'moved').length, 2, `out and back: ${during.join()}`);
  const { tabs, groups } = await look(), x = tabs.find((y) => y.url.endsWith('/terms'))!, group = groups.find((g) => g.id === x.group);
  assert.deepEqual([group?.title, group?.color], ['Mine', 'green']);
  assert.ok(tabs.every((y) => y.window === x.window));
});
