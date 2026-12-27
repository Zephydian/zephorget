/** The extension as it really runs: no debugger, a tab behind others, and time to fall asleep. Kept apart because it has to wait. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { pairByHand, startWorld } from './extension/world.ts';

test('with nobody attached to the browser: a tab behind others, and a worker left alone', { timeout: 120_000 }, async (t) => {
  const w = await startWorld();
  t.after(() => w.close());
  await pairByHand(w);
  const quit = await w.alone();
  try {
    const { call } = await w.agent(w.door());
    const p = (await call('browser_open', { broker_id: 'peoplespotter', url: `https://www.peoplespotter.test/fade` })).data;
    assert.match(p.page_text, /This tab is hidden/);
    assert.match(p.page_text, /Another Testerby/, 'what still has to fade in isn’t missed');
    assert.match(p.not_showing, /bring the tab to the front/);
    await sleep(35_000); // Browsers stop a worker after 30 seconds without anything to do.
    assert.match((await call('browser_open', { broker_id: 'peoplespotter', url: `https://www.peoplespotter.test/terms` })).data.page_text, /These are the terms/);
    assert.equal((await call('browser_tabs')).data.tabs.length, 2);
  } finally { await quit(); }
});
