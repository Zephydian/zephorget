/** The agent's tabs next to Zephorget's: they stay behind it, come forward only for a moment, and never in the middle of the person's typing. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { HOME, start, type World } from './extension/world.ts';

type Chrome = { chrome: any };
/** What happened to the tabs since the last time, in order: which came to the front, and which got a window of their own. */
async function watching(t: TestContext) {
  const { w, call, open } = await start(t);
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
