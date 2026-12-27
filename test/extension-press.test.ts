/** What the agent hears after it pressed something: only what is sure, so nothing is sent twice. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { code, fill, HOME, press, start } from './extension/world.ts';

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
  await t.test('a page that goes away while the extension looks at it says nothing about the press', async () => {
    const worker = w.context.serviceWorkers()[0]!;
    /** Once, the browser loses the page during this question, or is slow with it. */
    const once = (kind: 'lost' | 'slow') => worker.evaluate((how) => {
      const g = globalThis as unknown as Chrome, real = g.chrome.scripting.executeScript;
      let done = false;
      g.chrome.scripting.executeScript = async (x: { args?: { do: string; text?: boolean; control?: number; further?: boolean }[] }) => {
        const q = x.args?.[0];
        if (!done && q?.do === 'changes' && (how === 'lost' ? q.text && q.control === undefined : q.further)) {
          done = true;
          if (how === 'lost') throw new Error('The frame was removed.');
          await new Promise((r) => setTimeout(r, 4000));
        }
        return real.call(g.chrome.scripting, x);
      };
    }, kind);
    const quiet = await open('/slow-forms');
    await once('lost');
    assert.match((await press(call, quiet.tab, quiet.page_text, 'Nothing to see')).data.not_sure, /Nothing has changed/, 'no answer isn’t a change');
    const first = await open('/says-first');
    await once('slow');
    const r = await press(call, first.tab, first.page_text, 'Send it');
    assert.match(r.data.page_text, /# Sent/);
    assert.equal(r.data.not_sure, undefined, 'this is the next page, not the same one');
  });
});
