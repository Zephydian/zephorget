/** When a page is finished, and when it only seems to be. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { press, start } from './extension/world.ts';

type Page = { tab: number; page_text: string; incomplete?: string };

test('pages that are done, and pages that are still at it', { timeout: 120_000 }, async (t) => {
  const { call, open } = await start(t);
  for (const path of ['/p-progress', '/p-lazyimg']) await t.test(`${path} is done`, async () => {
    const from = Date.now(), page = await open(path) as Page;
    assert.ok(Date.now() - from < 6000, 'it doesn’t wait for long');
    assert.equal(page.incomplete, undefined);
    assert.equal((await call('browser_read', { tab: page.tab })).data.incomplete, undefined);
  });
  for (const how of ['style', 'words', 'busy', 'bar']) await t.test(`the ${how} says it isn’t done yet`, async () => {
    const page = await open(`/p-works-${how}`) as Page;
    assert.ok(!page.page_text.includes('Quillon'));
    assert.match(page.incomplete!, /still working on something.*Don’t decide/);
    const later = (await call('browser_wait', { tab: page.tab, seconds: 10 })).data as Page;
    assert.match(later.page_text, /Quillon Testerby, 55/);
    assert.equal(later.incomplete, undefined);
  });
});

test('boxes that scroll by themselves', { timeout: 120_000 }, async (t) => {
  const { call, open, change } = await start(t);
  for (const path of ['/p-inner', '/p-framed']) await t.test(`what only loads at the end of one on ${path}`, async () => {
    const page = await open(path) as Page;
    assert.match(page.page_text, /Quillon Testerby, 55/);
    assert.equal(page.incomplete, undefined);
    if (path === '/p-inner') assert.equal(await change(path, 'box.scrollTop'), 0, 'it’s back where it was');
  });
  await t.test('a list that only keeps what is in view', async () => {
    const page = await open('/p-virtual') as Page;
    for (const incomplete of [page.incomplete, (await call('browser_read', { tab: page.tab })).data.incomplete]) assert.match(incomplete!, /only keeps the rows that are in view.*Don’t decide/);
  });
  await t.test('other results in the same box', async () => {
    const page = await open('/p-swap') as Page;
    assert.equal(page.incomplete, undefined);
    const after = (await press(call, page.tab, page.page_text, 'Search')).data as Page;
    assert.match(after.page_text, /Quillon Testerby, 55/);
    assert.equal((await call('browser_read', { tab: page.tab })).data.incomplete, undefined);
  });
});
