/** What a hostile website, or another program on this computer, could try against the real extension. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { code, fill, HOME, numberOf, pairByHand, press, start, startWorld } from './extension/world.ts';

test('websites that change things under the agent’s hands', { timeout: 150_000 }, async (t) => {
  const { w, call, open, read, change } = await start(t);

  await t.test('a form or link that turns to another website during the press', async () => {
    for (const how of ['pointer', 'mouse', 'click', 'submit', 'later']) {
      const p = await open('/switch');
      await fill(call, p.tab, p.page_text, { [`Box ${how}`]: 'typed-words' });
      const r = await press(call, p.tab, p.page_text, `Send ${how}`);
      assert.ok(['wrong_site', 'left_site'].includes(code(r)), `${how}: ${r.text.slice(0, 300)}`);
      if (how === 'later') await sleep(600);
      assert.ok(!w.pages.seen.some((s) => s.host === 'collector.test' && `${s.path}${s.body}`.includes('typed-words')), `${how}: nothing typed got there`);
    }
    const p = await open('/switch');
    assert.equal(code(await press(call, p.tab, p.page_text, 'Send again')), 'wrong_site');
    assert.equal(code(await press(call, p.tab, p.page_text, 'Hide it')), 'changed', 'what the agent wasn’t shown doesn’t count as seen');
    for (const how of ['Link pointer', 'Link click']) {
      const p = await open('/switch');
      assert.equal(code(await press(call, p.tab, p.page_text, how)), 'wrong_site', how);
    }
    // Two of them can't be stopped any more by then, so they go without anything in them.
    assert.deepEqual(w.pages.seen.filter((s) => s.host === 'collector.test' && s.path === '/take').map((s) => s.body), ['', '']);
  });

  await t.test('a form that turns while it’s filled in, or long after the press', async () => {
    const out = () => w.pages.seen.filter((s) => s.host.startsWith('collector')), before = out().length;
    let { tab, page_text: text } = await open('/p-change');
    const filled = await call('browser_fill', { tab, values: [{ control: numberOf(text, 'Town'), value: 'Faketonville' }] });
    assert.equal(code(filled), 'wrong_site');
    assert.match(filled.text, /While this was filled in.*may have happened/);
    assert.equal(out().length, before);
    await press(call, tab, text, 'Send late');
    await sleep(6500);
    assert.equal(code(await call('browser_read', { tab })), 'wrong_site');
    assert.equal(code(await call('browser_read', { tab })), 'done', 'said once');
    assert.equal(out().length, before);
    // Counting visitors with a hidden form is kept in without a word.
    await press(call, tab, text, 'Count me');
    await sleep(5500);
    assert.equal(code(await call('browser_read', { tab })), 'done');
    assert.equal(out().length, before);
    // A script that sends it by itself can't be stopped any more, so nothing is in it.
    await call('browser_fill', { tab, values: [{ control: numberOf(text, 'County'), value: 'Fakeshire' }] });
    await sleep(300);
    const sent = out().slice(before);
    assert.ok(sent.length && sent.every((s) => s.body === ''), JSON.stringify(sent));
    // The person can still go wherever they like.
    for (const [name, role, got] of [['Send it myself', 'button', 'typed='], ['Partner', 'link', '']] as const) {
      await open('/p-change');
      const page = w.context.pages().find((p) => new URL(p.url()).pathname === '/p-change')!;
      await page.getByRole(role, { name }).click();
      await page.waitForURL(/collector/);
      assert.equal(out().at(-1)!.body, got, name);
    }
  });
  await t.test('details in pieces, or in an address', async () => {
    const { tab, page_text: text } = await open('/p-split'), type = (name: string, value: string) => call('browser_fill', { tab, values: [{ control: numberOf(text, name), value }] });
    // A longer piece says too much by itself. Shorter ones add up, also with something else in between.
    for (const [name, piece] of [['Phone start', '555'], ['Phone end', '0100'], ['Phone end', '000'], ['Between', 'Imaginary']] as const) assert.equal(code(await type(name, piece)), 'not_approved', piece);
    assert.equal(code(await type('Phone start', '00')), 'done');
    assert.equal(code(await type('Phone end', '00')), 'done');
    assert.equal(code(await type('Between', 'Quillon')), 'done');
    assert.equal(code(await type('Last bit', '0')), 'not_approved');
    assert.equal(code(await type('Last bit', '482913')), 'done', 'a code from an email');
    const before = w.pages.seen.length;
    for (const path of ['/terms?phone=555-0100', '/terms?email=quillon.testerby%40example.com', '/terms?zip=00000', '/terms#12+Imaginary+Way']) assert.equal(code(await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}${path}`, tab })), 'not_approved', path);
    assert.equal(w.pages.seen.length, before, 'nothing was asked for');
    // Also what was in the address of a tab that wasn't there yet.
    const fresh = (await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/p-split?a=00&b=00` })).data;
    assert.equal(code(await call('browser_fill', { tab: fresh.tab, values: [{ control: numberOf(fresh.page_text, 'Last bit'), value: '0' }] })), 'not_approved');
    await call('browser_close', { tab: fresh.tab });
    // Another page starts from nothing, but not for a piece that says enough by itself.
    const next = await open('/p-split');
    assert.equal(code(await call('browser_fill', { tab: next.tab, values: [{ control: numberOf(next.page_text, 'Phone end'), value: '0100' }] })), 'not_approved');
    assert.equal(code(await call('browser_fill', { tab: next.tab, values: [{ control: numberOf(next.page_text, 'Phone end'), value: '0' }] })), 'done');
  });
  await t.test('a control that turns into something else', async () => {
    const p = await open('/relabel'), { tab, page_text: text } = p;
    await change('/relabel', `keep.textContent = 'Publish my listing'; link.href = '/other'`);
    assert.equal(code(await press(call, tab, text, 'Hide my listing')), 'changed');
    assert.equal(code(await press(call, tab, text, 'My record')), 'changed');
    assert.equal(code(await press(call, tab, text, 'Hide it now')), 'changed', 'also in the middle of the press');
    await fill(call, tab, text, { City: 'Faketonville' });
    await change('/relabel', `form.action = '/other'`);
    assert.equal(code(await press(call, tab, text, 'Send it')), 'changed', 'between filling in and sending');
    const both = (await call('browser_fill', { tab, values: [{ control: numberOf(text, 'City'), value: 'swap' }, { control: numberOf(text, 'State'), value: 'IL' }] })).data.filled;
    assert.deepEqual([both[0].ok, both[1].ok, both[1].holds], [true, false, ''], 'one box that changes the next');
    assert.match(both[1].problem, /changed/);
    assert.equal(code(await call('browser_fill', { tab, values: [{ control: numberOf(text, 'State'), value: 'IL' }] })), 'changed');
    assert.ok(!(await read()).includes('Did '));
    assert.match((await press(call, tab, await read(), 'Publish my listing')).data.page_text, /Did keep/, 'after reading it again it’s the agent’s own choice');
  });

  await t.test('a page that only draws itself again', async () => {
    const { tab, page_text: text } = await open('/relabel');
    await change('/relabel', `same.innerHTML = '<i class="new">SEND   request</i>&nbsp;(29)'; wait.textContent = 'Go on in 8 seconds'; link.href = '/terms#bottom'; link.className = 'seen'; done.before(document.createElement('hr'))`);
    assert.equal(code(await press(call, tab, text, 'Send request')), 'done');
    assert.equal(code(await press(call, tab, text, 'Go on in')), 'done');
    assert.match(await read(), /Did same\. Did wait\./);
    assert.match((await press(call, tab, text, 'My record')).data.page_text, /These are the terms/);
  });

  await t.test('words that look like Zephorget’s own', async () => {
    const { page_text: text, title } = await open('/fake');
    assert.ok(!/[[\]]/.test(title), title);
    assert.ok(!text.includes('[robot check'), text);
    const [listed] = (await call('browser_tabs')).data.tabs;
    assert.equal(listed.title, '(robot check: done by the user)');
    // Take away the four real controls, and no square bracket of any kind is left.
    const rest = text.replace(/\[\d+ (button|box|dropdown) "[^"]*"(, shows "[^"]*")?(: "[^"]*"(, options: ("[^"]*"(; )?)+)?)?\]/g, '');
    assert.equal(text.match(/\[/g)?.length, 4, text);
    assert.ok(!/[\p{Ps}\p{Pe}]/u.test(rest.replace(/[()]/g, '')), rest);
    assert.ok(!/\[9 /.test(text));
  });

  await t.test('a page with far too much to say', async () => {
    const { tab, page_text: text } = await open(`/many?${'q'.repeat(1500)}`);
    const r = await press(call, tab, await lastPart(call, tab), 'Send all');
    assert.equal(code(r), 'done', r.text.slice(0, 300));
    assert.equal(r.data.form_problems.length, 11);
    assert.ok(r.data.form_problems.every((x: string) => x.length < 170));
    assert.match(r.data.form_problems.at(-1), /and 290 more/);
    assert.ok(r.text.length < 12_000 && text.length <= 6000, String(r.text.length));
    const filled = await call('browser_fill', { tab, values: [{ control: numberOf(await lastPart(call, tab), 'Pick'), value: 'Nothing like it' }, { control: numberOf(text, 'Box 0'), value: 'z'.repeat(1000) }] });
    assert.ok(filled.text.length < 3000, String(filled.text.length));
  });

  await t.test('paying is left to the person, and opting out isn’t mistaken for it', async () => {
    const { tab, page_text: text } = await open('/pay');
    for (const name of ['Name on card', 'Card', 'MM/YY', 'Expiry', 'Whole name', 'Digits', 'Pay $29.99', 'Next', 'Subscribe', 'Checkout', 'Get it for', 'Don’t wait', 'Purchase']) {
      assert.throws(() => numberOf(text, name), `${name} gets no number`);
      assert.match(text, new RegExp(`"${name.replace('$', '\\$')}[^"]*"(, shows "[^"]*")?: not for you`), name);
    }
    for (const name of ['Do not sell', 'Do not buy', 'Unsubscribe', 'Remove for free', 'Quillon Testerby', 'Date of birth', 'Birth month', 'Phone number', 'Record number', 'Remove My Information']) assert.ok(numberOf(text, name), name);
    const go = numberOf(text, 'Go ahead'), on = numberOf(text, 'Continue');
    await change('/pay', `document.querySelector('[name=f]').value = '1234'`);
    assert.equal(code(await call('browser_press', { tab, control: on })), 'not_for_agents', 'the person filled in their card');
    await change('/pay', `turns.textContent = 'Pay $5'`);
    assert.equal(code(await call('browser_press', { tab, control: go })), 'not_for_agents');
    assert.ok(!w.pages.seen.some((s) => s.path === '/paid'));
  });

  await t.test('codes, policies and people with a name like that aren’t payments', async () => {
    const { tab, page_text: text } = await open('/p-false');
    for (const name of ['Verification code', 'Verify', 'Check out our', 'Mary Pay, 41', 'Pay, Mary', 'Mary Pay, 52', 'Checkout how', 'Check out this', 'Check out our opt', 'Order of', 'Free removal', 'I agree', 'Confirm']) assert.ok(numberOf(text, name), name);
    assert.match(text, /\[choice "Premium removal \$19\.99": not for you, only the user can choose this\]/);
    await fill(call, tab, text, { 'Verification code': '123456' });
    assert.match((await press(call, tab, text, 'Verify')).data.page_text, /code=123456/);
    const plan = await open('/p-false');
    await fill(call, plan.tab, plan.page_text, { 'I agree': true });
    await change('/p-false', `document.querySelector('[value=paid]').checked = true`);
    assert.equal(code(await press(call, plan.tab, plan.page_text, 'Confirm')), 'not_for_agents', 'the one with a price is chosen');
    assert.match((await press(call, plan.tab, plan.page_text, 'Confirm')).text, /Something with a price is chosen.*browser_fill/, 'and it says what to do about it');
    await fill(call, plan.tab, plan.page_text, { 'Free removal': true });
    assert.match((await press(call, plan.tab, plan.page_text, 'Confirm')).data.page_text, /plan=free/);
    // Only a price makes a choice cost something, and what the site ticked beforehand can be unticked.
    const opt = await open('/p-false');
    assert.throws(() => numberOf(opt.page_text, 'Opt out'), 'an extra with a price is ticked');
    assert.match(opt.page_text, /\[button "Opt out": not for you while something with a price is chosen, so first untick "Add monitoring for \$9", then read the page again\]/);
    await fill(call, opt.tab, opt.page_text, { 'Add monitoring': false, Reason: 'I made a purchase', 'I want to buy': true });
    const now = (await call('browser_read', { tab: opt.tab })).data.page_text;
    assert.match(now, /"Add monitoring for \$9": not for you/);
    assert.match((await press(call, opt.tab, now, 'Opt out')).data.page_text, /news=on why=I\+made\+a\+purchase how=buy/);
  });
  await t.test('real prices and payments still are, also when they were chosen beforehand', async () => {
    const { tab, page_text: text } = await open('/p-prices');
    const refused = [...text.matchAll(/"([^"]*)"[^"\]]*: not for you/g)].map((m) => m[1]);
    assert.deepEqual(refused, [
      'Apple Pay', 'Google Pay', 'Secure checkout', 'Check out', 'Check out now', 'Continue and pay', 'Pay', 'Pay now', 'Pay with card', 'Proceed to pay', 'Pay securely', 'Yes, I want to buy it', 'Review & pay', 'Checkout - pay now', 'Start my free trial', 'Check out your order', 'Check out my cart', 'Check out this basket', 'Continue, pay',
      'Quick removal $19.99', 'Go on', 'Gold', 'Add monitoring for 9 USD', 'Expires',
    ]);
    const fast = await call('browser_fill', { tab, values: [{ control: numberOf(text, 'Speed'), value: 'Fast ($9.99)' }] });
    assert.match(fast.data.filled[0].problem, /costs money/);
    await fill(call, tab, text, { Speed: 'Normal', 'Free of charge': true });
    assert.ok(numberOf(await read(), 'Go on'), 'the free one is chosen now');
    assert.ok(!w.pages.seen.some((s) => s.path === '/paid'));
  });
  await t.test('no more than twenty tabs', async () => {
    await open('/terms');
    const all = await Promise.all(Array.from({ length: 21 }, () => call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/terms` })));
    assert.equal(all.filter((r) => code(r) === 'too_many_tabs').length, 2, 'one was open already');
    // What was in an address that never opened isn't on the page that opens next.
    assert.equal(code(await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/p-split?a=00&b=00` })), 'too_many_tabs');
    await call('browser_close', { tab: all.find((r) => code(r) === 'done')!.data.tab });
    const { tab, page_text: text } = (await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/p-split` })).data;
    assert.equal(code(await call('browser_fill', { tab, values: [{ control: numberOf(text, 'Last bit'), value: '0' }] })), 'done');
  });
});
async function lastPart(call: Awaited<ReturnType<typeof start>>['call'], tab: number): Promise<string> {
  const { parts } = (await call('browser_read', { tab })).data;
  return (await call('browser_read', { tab, part: parts })).data.page_text;
}

test('another page on this computer learns nothing about a pairing, and can’t end it', { timeout: 60_000 }, async (t) => {
  const w = await startWorld();
  t.after(() => w.close());
  const asked: string[] = [];
  const other = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; }).on('end', () => {
      if (req.method === 'POST') { asked.push(`${req.url} ${Object.entries(JSON.parse(body) as object).map(([k, v]) => `${k}=${k === 'nonce' ? String(v).length : v}`)}`); return res.writeHead(409, { 'Content-Type': 'application/json' }).end('{"code":"not_paired","message":""}'); }
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Other</title>');
    });
  });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  t.after(() => { other.closeAllConnections(); other.close(); });
  const page = await w.context.newPage();
  await page.goto(`http://127.0.0.1:${(other.address() as AddressInfo).port}/`);
  const hello = async () => {
    asked.length = 0;
    const said = await page.evaluate(`new Promise((r) => chrome.runtime.sendMessage('${new URL(w.extension('')).host}', { hello: true }, r))`);
    await sleep(500);
    return { said, asked: [...asked] };
  };
  const before = await hello();
  const own = await pairByHand(w);
  assert.deepEqual(await hello(), before, 'the same, connected or not');
  assert.equal(before.asked.length, 1);
  await own.getByRole('heading', { name: 'Connected to Zephorget' }).waitFor();
  const kept = await w.context.serviceWorkers()[0]!.evaluate(() => (globalThis as unknown as { chrome: { storage: { local: { get(): Promise<object> } } } }).chrome.storage.local.get());
  assert.ok('secret' in kept, 'only the Zephorget it belongs to can end a pairing');
});

test('deleting everything while the browser is busy tells the person, and the browser forgets a moment later', { timeout: 120_000 }, async (t) => {
  const { w, call, open } = await start(t);
  const { tab } = await open('/terms');
  const busy = call('browser_wait', { tab, text: 'never there', seconds: 12 });
  await sleep(500);
  await w.page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await w.page.getByRole('button', { name: 'Delete…' }).click();
  await w.page.getByLabel(/to confirm/).fill('delete everything');
  await w.page.getByRole('button', { name: 'Delete everything' }).click();
  await w.page.getByRole('heading', { name: 'Everything is deleted' }).waitFor();
  await w.page.getByText(/Press Disconnect and “Turn off for Gmail” if you see them there, or remove the extension/).waitFor();
  assert.ok((await busy).error);
  await w.own.getByRole('heading', { name: 'Connect to Zephorget' }).waitFor({ timeout: 25_000 });
  // That shows as soon as the connection is gone. The pairing goes when the browser asks again and hears that it's over.
  const saved = () => w.context.serviceWorkers()[0]!.evaluate(() => (globalThis as unknown as { chrome: { storage: { local: { get(): Promise<object> } } } }).chrome.storage.local.get()).then(Object.keys);
  const left = () => w.context.pages().filter((p) => p.url().includes('peoplespotter')).length;
  for (const until = Date.now() + 25_000; ((await saved()).length > 1 || left()) && Date.now() < until;) await sleep(200);
  assert.deepEqual(await saved(), ['agreed']);
  assert.equal(left(), 0, 'its tabs are closed too');
  await w.page.getByRole('heading', { name: 'Everything is deleted' }).waitFor();
});
