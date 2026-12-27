/** What the agent hears after it pressed something: only what is sure, so nothing is sent twice. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { code, fill, HOME, numberOf, press, start } from './extension/world.ts';

type Chrome = { chrome: any; failed?: boolean };
const MAYBE = /may have happened.*Don’t do it again/;

test('what a press did, or may have done', { timeout: 240_000 }, async (t) => {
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
  await t.test('nothing to see: it says so, and won’t press again on this page', async () => {
    const { tab, page_text: text } = await open('/slow-forms');
    assert.match((await press(call, tab, text, 'Nothing to see')).data.not_sure, /Nothing has changed.*Don’t press again/);
    assert.equal(code(await press(call, tab, text, 'Nothing to see')), 'pressed_already');
    assert.equal(await change('/slow-forms', 'count'), 1);
    await call('browser_wait', { tab, seconds: 1 });
    const again = await press(call, tab, text, 'Nothing to see');
    assert.equal(code(again), 'pressed_already', 'waiting and seeing nothing isn’t knowing either');
    assert.match(again.text, /ask the user.*browser_open/, 'and what to do about it');
    assert.equal(await change('/slow-forms', 'count'), 1);
    assert.match((await press(call, tab, text, 'Open a window')).data.not_sure, /opens a new window/);
    await change('/slow-forms', `hides.style.display = 'none'`);
    assert.equal(code(await press(call, tab, text, 'Soon gone')), 'old_number', 'hidden since');
    const away = await press(call, tab, text, 'Go away');
    assert.equal(code(away), 'left_site');
    assert.match(away.text, MAYBE);
  });
  await t.test('a form sent without a sign of it is never sent again by accident', async () => {
    const before = sent(), { tab, page_text: text } = await open('/quiet-send');
    assert.match((await press(call, tab, text, 'Send quietly')).data.not_sure, /Nothing has changed/);
    assert.match((await call('browser_read', { tab })).data.not_sure, /could send it twice.*browser_open/);
    assert.equal(code(await press(call, tab, text, 'Send quietly')), 'pressed_already', 'looking and seeing nothing new isn’t knowing');
    await fill(call, tab, text, { Note: 'x' });
    assert.match((await call('browser_wait', { tab, seconds: 1 })).data.not_sure, /Ask the user/);
    assert.match((await call('browser_wait', { tab, text: 'It arrived', seconds: 12 })).data.page_text, /It arrived/);
    assert.equal(sent(), before + 1);
  });
  const bodies = (body: string) => w.pages.seen.filter((s) => s.path === '/sent' && s.body === body).length;
  await t.test('a button that acts before the click isn’t called unpressed, and stays locked', async () => {
    for (const [path, body] of [['/p-mdown', 'mdown'], ['/p-pdown', 'pdown'], ['/p-mdown3', 'm3']] as const) {
      const { tab, page_text } = await open(path);
      const r = await press(call, tab, page_text, 'Remove my listing');
      assert.match(code(r), /changed|turned_off/, path);
      assert.match(r.text, MAYBE, path);
      assert.ok(!/wasn’t clicked|Nothing was done/.test(r.text), r.text);
      await sleep(1200);
      const now = await call('browser_read', { tab });
      if (path === '/p-mdown3') assert.match(now.data.not_sure, /could send it twice/, 'it looks as if nothing happened');
      if (path !== '/p-mdown') assert.match(code(await press(call, tab, now.data.page_text, 'Remove my listing')), /pressed_already|turned_off/, path);
      assert.equal(bodies(body), 1, path);
    }
  });
  await t.test('a form with something missing: what is wrong, and press again after that', async () => {
    const { tab, page_text: text } = await open('/p-req'), before = sent();
    for (const [button, box] of [['Drop', 'Town'], ['Remove', 'Name']] as const) {
      const r = await press(call, tab, text, button);
      assert.match(r.data.held_back, /browser held the form back.*form_problems.*press again/, button);
      assert.equal(r.data.not_sure, undefined, 'one advice, not two');
      assert.match(r.data.form_problems[0], new RegExp(`^${box}: `));
      assert.equal((await call('browser_read', { tab })).data.not_sure, undefined);
    }
    // The page stops the click and sends by itself, so the browser held nothing back.
    const quiet = await press(call, tab, text, 'Clear');
    assert.deepEqual([quiet.data.held_back, /may have worked/.test(quiet.data.not_sure)], [undefined, true]);
    assert.equal(sent(), before + 1);
    await fill(call, tab, text, { Name: 'Quillon' });
    assert.match((await press(call, tab, text, 'Remove')).data.page_text, /# Sent/);
    assert.equal(sent(), before + 2);
  });
  await t.test('one lock for reading, waiting, filling in and pressing something else', async () => {
    const { tab, page_text: text } = await open('/p-quiet'), locked = async (when: string) => assert.equal(code(await press(call, tab, text, 'Send quietly')), 'pressed_already', when);
    await press(call, tab, text, 'Send quietly');
    await locked('at once');
    await fill(call, tab, text, { Note: 'x' });
    await locked('after filling in');
    assert.match((await call('browser_read', { tab })).data.not_sure, /still looks the same/);
    await locked('after reading');
    assert.match((await call('browser_wait', { tab, seconds: 1 })).data.not_sure, /still looks the same/);
    await locked('after waiting');
    assert.equal(code(await press(call, tab, text, 'Other')), 'done');
    await locked('after pressing something else');
    assert.match((await press(call, tab, text, 'More')).data.page_text, /More words/);
    await call('browser_read', { tab });
    await locked('what another button changed says nothing about this one');
    assert.equal(bodies('q'), 1);
    // The way out: the same address again.
    const { tab: fresh, page_text } = await open('/p-quiet');
    assert.equal(code(await press(call, fresh, page_text, 'Send quietly')), 'done');
    assert.equal(bodies('q'), 2);
  });
  await t.test('a button that is drawn again stays locked, and the one in the next row isn’t', async () => {
    const { tab, page_text } = await open('/p-remount');
    await press(call, tab, page_text, 'Remove my listing');
    const { page_text: text } = (await call('browser_read', { tab })).data;
    assert.notEqual(numberOf(text, 'Remove my listing'), numberOf(page_text, 'Remove my listing'), 'it has another number');
    assert.equal(code(await press(call, tab, text, 'Remove my listing')), 'pressed_already');
    assert.deepEqual([bodies('r1'), bodies('r2')], [1, 0]);
    const rows = await open('/p-rows'), first = numberOf(rows.page_text, 'Remove');
    for (const control of [first, first + 1]) assert.equal(code(await call('browser_press', { tab: rows.tab, control })), 'done');
    assert.equal(code(await call('browser_press', { tab: rows.tab, control: first })), 'pressed_already');
    assert.deepEqual([bodies('row0'), bodies('row1')], [1, 1]);
  });
  await t.test('a button that shows what it did can be used again after a look', async () => {
    let { tab, page_text: text } = await open('/p-toggle');
    for (const name of ['Show more', 'Show less', 'Show more']) {
      assert.equal(code(await press(call, tab, text, name)), 'done', name);
      const now = (await call('browser_read', { tab })).data;
      assert.equal(now.not_sure, undefined, name);
      text = now.page_text;
    }
  });
  await t.test('results that are still being looked up aren’t final', async () => {
    const found = await open('/searching') as unknown as { page_text: string; incomplete?: string };
    assert.match(found.page_text, /Quillon Testerby, 55/);
    assert.equal(found.incomplete, undefined);
    assert.match((await open('/searching?forever') as unknown as { incomplete: string }).incomplete, /still working on something.*Don’t decide/);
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
