/** When reading confirmation emails has to stop. With the same made-up Gmail. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { inWorker, mailWorld, mayUseGmail, saved, turnOn, until } from './extension/mail.ts';
import { code, HOME, stopWorker } from './extension/world.ts';

const DELETE = `fetch('/api/delete-everything', { method: 'POST', headers: { Authorization: 'Bearer ' + sessionStorage.getItem('token') }, body: '{"confirm":"delete everything"}' }).then((r) => r.json())`;

test('turning it off, and checks that are due', { timeout: 300_000 }, async (t) => {
  const { w, gmail, agent, owner, id, get, mailTabs, genuine, fresh, wait, noLeaks } = await mailWorld(t);

  wait();
  const { own, withdraw, allow } = await turnOn(w);
  await w.page.getByText('opens links only to that site. When it does this through Zephorget’s browser extension, it gets only that one message.').waitFor();

  await t.test('turning it off in the middle stops it', async () => {
    fresh(genuine());
    // Gmail takes longer than anybody waits, so only being stopped can end this with that answer.
    [gmail.broken, gmail.hold] = ['slow', 60_000];
    gmail.onSource = () => { void withdraw(); };
    assert.equal(code(await get()), 'mail_off');
    assert.equal(gmail.late, 0, 'not when Gmail had answered');
    assert.equal(mailTabs(), 0);
    await own.getByText('It’s off.').waitFor();
    assert.equal(code(await get()), 'mail_off');
    await allow();
    await own.getByRole('button', { name: 'Turn on for Gmail' }).click();
    await own.getByText('It’s on.').waitFor();

    fresh(genuine());
    [gmail.broken, gmail.hold] = ['slow', 60_000];
    gmail.onSource = () => { gmail.onSource = null; owner.saveSettings({ email_method: 'self' }); };
    assert.equal(code(await get()), 'emails_by_hand', 'the other switch, in Zephorget’s own settings');
    assert.equal(gmail.late, 0);
    assert.equal(mailTabs(), 0);
    owner.saveSettings({ email_method: 'webmail' });
  });

  await t.test('the browser stops the extension in the middle: its tab closes, and the email is looked for again', async () => {
    fresh(genuine());
    gmail.broken = 'slow';
    let back: (() => Promise<boolean>) | undefined;
    gmail.onSource = () => { gmail.onSource = null; void stopWorker(w).then((b) => { back = b; gmail.broken = ''; }); };
    assert.equal(code(await get()), 'done');
    assert.ok(await back!(), 'a new worker did it');
    await until(() => mailTabs() === 0, 'the tab of the stopped one is closed');
  });

  await t.test('taking the permission away at the very last moment still counts', async () => {
    fresh(genuine());
    // The email is there already, and only its tab still has to close.
    await inWorker(w, `(() => { const { tabs, permissions } = chrome, remove = tabs.remove; tabs.remove = async (id) => { tabs.remove = remove; globalThis.took = await permissions.remove({ origins: ['https://mail.google.com/*'] }); return remove.call(tabs, id); }; })()`);
    const r = await get();
    assert.deepEqual([gmail.fetched.length, await inWorker(w, 'globalThis.took')], [1, true], 'it was fetched, and then taken away');
    assert.equal(code(r), 'mail_off', r.text);
    await own.getByText('It’s off.').waitFor();
    await allow();
    await own.getByRole('button', { name: 'Turn on for Gmail' }).click();
    await own.getByText('It’s on.').waitFor();
  });

  await t.test('for a check, only what came after the opt-out', async () => {
    agent.getStepDetails(id, 'open_email');
    fresh(genuine());
    assert.equal(code(await get()), 'done', 'also once the step for the email has started');
    await sleep(1100);
    agent.getStepDetails(id, 'finish');
    const sent = Date.now();
    agent.recordSubmission(id, 'accepted', 'Done');
    fresh(genuine());
    assert.equal(code(await get()), 'not_waiting', 'the check isn’t due yet');
    w.store.db.prepare('UPDATE listings SET due_at = ? WHERE id = ?').run(w.store.now(), id);
    fresh(genuine({ at: sent - 2000 }));
    const none = await get();
    assert.equal(code(none), 'mail_nothing');
    for (const says of [/No new email from .* was seen since the request/, /isn’t certain/, /few minutes/, /themselves, also in spam/, /don’t record it as refused or finished/]) assert.match(none.text, says);
    fresh(genuine({ at: sent + 5000, html: undefined, text: `We can't process this for your state. See ${HOME}/terms?a=1.` }));
    const { data } = await get();
    assert.equal(data.message_text, 'We can\'t process this for your state. See [link 1] .');
    assert.equal(data.links[0].url, `${HOME}/terms?a=1`);
  });

  await t.test('nothing about the mailbox in answers, activity, storage or files', noLeaks);

  await t.test('turning it off gives the permission back, and so does disconnecting', async () => {
    await own.getByRole('button', { name: 'Turn off' }).click();
    await own.getByText('It’s off.').waitFor();
    fresh(genuine());
    assert.equal(code(await get()), 'mail_off');
    assert.equal(gmail.asked.length, 0);
    await allow();
    await own.getByRole('button', { name: 'Turn on for Gmail' }).click();
    await own.getByText('It’s on.').waitFor();
    await w.own.getByRole('button', { name: 'Disconnect' }).click();
    await own.getByText('It’s off.').waitFor();
  });
});

test('deleting everything while an email is read stops that, and takes the permission back', { timeout: 300_000 }, async (t) => {
  const { w, gmail, get, mailTabs, genuine, fresh, wait } = await mailWorld(t);
  wait();
  const { own } = await turnOn(w);
  fresh(genuine());
  [gmail.broken, gmail.hold] = ['slow', 60_000];
  const reading = new Promise<void>((done) => { gmail.onSource = done; }), answer = get();
  await reading;
  const { extension_forgotten: forgotten } = await w.page.evaluate(DELETE) as { extension_forgotten: boolean };
  // A slow computer may not get to it in time. Then it doesn't say so, and does it a moment later.
  if (forgotten) assert.deepEqual([await mayUseGmail(w), await saved(w)], [false, ['agreed']], 'done, and only then said so');
  await own.getByText('It’s off.').waitFor();
  await until(async () => (await saved(w)).join() === 'agreed', 'everything is forgotten');
  assert.ok((await answer).error);
  assert.equal(gmail.late, 0);
  await until(() => mailTabs() === 0, 'the tab is closed');
});

test('deleting everything while the browser is busy with something else takes the permission back a bit later', { timeout: 300_000 }, async (t) => {
  const { w, call } = await mailWorld(t), { own } = await turnOn(w);
  const { tab } = (await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/terms` })).data, opened = await inWorker<number>(w, 'chrome.storage.session.get("state").then((s) => s.state.last)'), busy = call('browser_wait', { tab, text: 'never there', seconds: 12 });
  await until(async () => await inWorker<number>(w, 'chrome.storage.session.get("state").then((s) => s.state.last)') > opened, 'the browser is busy');
  assert.deepEqual(await w.page.evaluate(DELETE), { extension_forgotten: false });
  await busy;
  await until(async () => (await saved(w)).join() === 'agreed', 'everything is forgotten');
  await own.getByText('It’s off.').waitFor();
  assert.equal(await mayUseGmail(w), false);
});
