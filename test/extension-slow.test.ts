/** Very slow websites, and the browser's own alarm. Kept apart because it has to wait. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { code, HOME, press, start, stopWorker } from './extension/world.ts';

test('a form that takes very long', { timeout: 120_000 }, async (t) => {
  const { w, call, open } = await start(t);
  let { tab, page_text: text } = await open('/slow-forms');
  const r = await press(call, tab, text, 'Send very slowly');
  assert.match(r.data.not_sure, /next page hasn’t come yet.*Don’t press again/);
  assert.equal(code(await press(call, tab, text, 'Send very slowly')), 'pressed_already');
  for (let i = 0; i < 3 && !/# Sent/.test(text); i++) text = (await call('browser_wait', { tab, text: 'Sent', seconds: 10 })).data.page_text;
  assert.match(text, /# Sent/);
  assert.equal(w.pages.seen.filter((s) => s.path === '/sent').length, 1);
});

test('an address that takes very long to answer', { timeout: 90_000 }, async (t) => {
  const { call, open } = await start(t);
  const { tab } = await open('/none');
  const slow = await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/slow?ms=30000`, tab });
  assert.ok(!slow.text.includes('No records found'), 'the page from before');
  assert.equal(code(slow), 'still_loading');
  assert.equal(code(await call('browser_read', { tab })), 'still_loading', 'not the page from before');
  assert.match((await call('browser_wait', { tab, seconds: 20 })).data.page_text, /Slow page/);
});

test('a page that is still at it after a long time never passes for finished', { timeout: 90_000 }, async (t) => {
  const { call } = await start(t);
  const pages: { tab: number }[] = [];
  for (const path of ['/searching?forever', '/p-works-style?forever']) pages.push((await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}${path}` })).data);
  await sleep(25_000);
  for (const { tab } of pages) assert.match((await call('browser_read', { tab })).data.incomplete, /still working.*tell the user you aren’t sure/);
});

test('the browser wakes the extension up again by itself', { timeout: 90_000 }, async (t) => {
  const { w, call, open } = await start(t);
  const { tab } = await open('/terms');
  // Nothing else that could wake it: not Zephorget's own page, and not the extension's.
  await w.own.close();
  await w.page.goto('about:blank');
  await stopWorker(w);
  await sleep(31_000);
  assert.match((await call('browser_read', { tab })).data.page_text ?? (await call('browser_read', { tab })).data.page_text, /These are the terms/);
});
