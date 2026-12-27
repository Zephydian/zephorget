/** A button that was pressed stays locked until it's clear what that did, and there is always a way on. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { code, fill, numberOf, press, start } from './extension/world.ts';

const MAYBE = /may have happened.*Don’t do it again/;

test('what was pressed isn’t pressed twice by accident', { timeout: 150_000 }, async (t) => {
  const { w, call, open } = await start(t);
  const sent = () => w.pages.seen.filter((s) => s.path === '/sent').length;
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
});
