/** When a page is finished, and when it only seems to be. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { HOME, press, start } from './extension/world.ts';

type Page = { tab: number; page_text: string; incomplete?: string };

test('pages that are done, and pages that are still at it', { timeout: 120_000 }, async (t) => {
  const { call, open } = await start(t);
  for (const path of ['/p-progress', '/p-lazyimg', '/p-full', '/p-score', '/p-step-tip', '/p-full-tip']) await t.test(`${path} is done`, async () => {
    const from = Date.now(), page = await open(path) as Page;
    assert.ok(Date.now() - from < 6000, 'it doesn’t wait for long');
    assert.equal(page.incomplete, undefined);
    assert.equal((await call('browser_read', { tab: page.tab })).data.incomplete, undefined);
  });
});

test('a page that shows it’s still working isn’t done yet', { timeout: 240_000 }, async (t) => {
  const { call, open } = await start(t);
  for (const how of ['style', 'words', 'busy', 'bar']) await t.test(`the ${how} says it isn’t done yet`, async () => {
    const page = await open(`/p-works-${how}`) as Page;
    assert.ok(!page.page_text.includes('Quillon'));
    assert.match(page.incomplete!, /still working on something.*Don’t decide/);
    const later = (await call('browser_wait', { tab: page.tab, text: 'Quillon', seconds: 20 })).data as Page;
    assert.match(later.page_text, /Quillon Testerby, 55/);
    assert.equal(later.incomplete, undefined);
  });
});

test('when it isn’t clear, a page isn’t done', { timeout: 120_000 }, async (t) => {
  const { call } = await start(t), pages: [string, Page][] = [];
  for (const path of ['/p-stuck', '/p-stuckbar', '/p-turned', '/p-slides', '/p-step-busy']) pages.push([path, (await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}${path}` })).data]);
  await sleep(4000);
  for (const [path, first] of pages) await t.test(path, async () => {
    for (const { incomplete } of [first, (await call('browser_read', { tab: first.tab })).data as Page]) assert.match(incomplete ?? '', /still working on something.*Don’t decide/);
  });
});

test('boxes that scroll by themselves', { timeout: 120_000 }, async (t) => {
  const { call, open, change } = await start(t);
  for (const path of ['/p-inner', '/p-framed']) await t.test(`what only loads at the end of one on ${path}`, async () => {
    const page = (await call('browser_read', { tab: (await open(path)).tab })).data as Page;
    assert.match(page.page_text, /Quillon Testerby, 55/);
    assert.equal(page.incomplete, undefined);
    if (path === '/p-inner') assert.equal(await change(path, 'box.scrollTop'), 0, 'it’s back where it was');
  });
  await t.test('a list that only keeps what is in view', async () => {
    const page = await open('/p-virtual') as Page;
    assert.match((await call('browser_read', { tab: page.tab })).data.incomplete, /only keeps the rows that are in view.*Don’t decide/);
  });
  await t.test('other results in the same box', async () => {
    const page = await open('/p-swap') as Page;
    assert.equal(page.incomplete, undefined);
    await press(call, page.tab, page.page_text, 'Search');
    const after = (await call('browser_read', { tab: page.tab })).data as Page;
    assert.match(after.page_text, /Quillon Testerby, 55/);
    assert.equal(after.incomplete, undefined);
  });
});
