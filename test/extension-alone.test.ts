/** The extension as it really runs: no debugger, tabs that really are hidden behind Zephorget's, and time to fall asleep. Kept apart because it has to wait. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { pairByHand, startWorld } from './extension/world.ts';

test('with nobody attached to the browser: tabs that really are hidden, and a worker left alone', { timeout: 120_000 }, async (t) => {
  const w = await startWorld();
  t.after(() => w.close());
  await pairByHand(w);
  const quit = await w.alone();
  try {
    const { call } = await w.agent(w.door());
    const p = (await call('browser_open', { broker_id: 'peoplespotter', url: `https://www.peoplespotter.test/fade` })).data;
    assert.match(p.page_text, /This tab is hidden/, 'it stays behind Zephorget’s page');
    assert.match(p.page_text, /Quillon Testerby, faded in by a script\nAnother Testerby/);
    assert.equal(p.incomplete, undefined);
    const opened = (await call('browser_open', { broker_id: 'peoplespotter', url: `https://www.peoplespotter.test/lazy` })).data;
    assert.match(opened.read_behind, /browser_read/);
    assert.doesNotMatch(opened.page_text, /far down/);
    const lazy = (await call('browser_read', { tab: opened.tab })).data;
    assert.match(lazy.page_text, /Quillon Testerby, far down/, 'drawn once it scrolls into view');
    await sleep(35_000); // Browsers stop a worker after 30 seconds without anything to do.
    assert.match((await call('browser_open', { broker_id: 'peoplespotter', url: `https://www.peoplespotter.test/terms` })).data.page_text, /These are the terms/);
    assert.equal((await call('browser_tabs')).data.tabs.length, 3);
  } finally { await quit(); }
});
