/** When a page is finished, and when it only seems to be. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from './extension/world.ts';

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
