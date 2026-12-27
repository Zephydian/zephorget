/** What the person can test about their own Gmail, from the extension's page. With the same made-up Gmail. */
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { inWorker, mailWorld, SECRETS, SITE, turnOn, until } from './extension/mail.ts';

/** What the person can test. Read at run time, because that file is for a page. */
const { GUESSES } = await import(new URL('../src/extension/gmail.ts', import.meta.url).href) as { GUESSES: Record<string, string> };

/** The extension's page without a connection to Zephorget, turned on, and what the tests do there. */
async function checks(t: TestContext) {
  const { w, gmail, mailTabs, genuine, fresh } = await mailWorld(t), { own: page } = w;
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByRole('button', { name: 'I agree' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Confirmation emails' }).getAttribute('href'), 'emails.html');
  assert.ok(!await page.getByRole('button', { name: 'Turn off for Gmail' }).isVisible());
  const { own, allow } = await turnOn(w);
  await own.getByText('can’t use it until you connect').waitFor();
  await own.getByText('Check that Zephorget understands your Gmail').click();
  await own.getByLabel('A site that emails you').fill(SITE);
  const shown = async (button: 'Check' | 'Check with an unread email') => {
    const near = button === 'Check' ? 'main' : 'unread';
    await own.getByRole('button', { name: button, exact: true }).click();
    await own.locator(`#${near}_results li, #${near}_problem:not(:empty)`).first().waitFor({ timeout: 60_000 });
    assert.equal(mailTabs(), 0);
    const lines = await own.locator(`#${near}_results li`).allTextContents(), all = await own.locator('#emails').innerText();
    for (const secret of [...SECRETS.filter((s) => s !== 'private.test'), 'Finish your request', 'use this link']) assert.ok(!all.includes(secret), secret);
    return lines;
  };
  const main = async () => Object.fromEntries((await shown('Check')).map((l) => l.replace(/ \(.*\)$/, '').split(': ', 2).reverse())) as Record<string, string>;
  const is = (r: Record<string, string>, expected: string) => assert.deepEqual(Object.keys(GUESSES).filter((g) => g !== 'unread').map((g) => r[GUESSES[g]!]).join(' '), expected);
  return { w, gmail, mailTabs, genuine, fresh, page, own, allow, shown, main, is };
}

test('without a connection it can still be turned on, tested and turned off', { timeout: 300_000 }, async (t) => {
  const { w, gmail, genuine, fresh, page, own, allow, shown, main, is } = await checks(t);
  await t.test('the main check downloads one email that was read before, and no other', async () => {
    const [unread, read] = fresh(genuine(), genuine({ read: true }));
    is(await main(), 'Yes Yes Yes Yes Yes Yes Yes Yes Yes');
    assert.deepEqual(gmail.fetched, [read]);
    assert.ok(unread && !(await own.locator('#main_results').innerText()).includes('unread'));
    await own.getByText('Checked in account number 0.').waitFor();
    assert.match(await own.locator('#test').innerText(), /can’t tell you whose account it is/);
    fresh(genuine());
    is(await main(), 'Yes Yes Yes Yes Yes Yes Not tested Not tested Not tested');
    assert.deepEqual(gmail.fetched, [], 'nothing was read before, so nothing is downloaded');
  });
  await t.test('a site that never wrote says nothing about Gmail', async () => {
    gmail.empty();
    is(await main(), 'Not tested Yes Not tested Not tested Not tested Yes Not tested Not tested Not tested');
  });
  await t.test('what the person types, and a problem next to the button', async () => {
    fresh(genuine({ read: true }));
    const [read] = [...gmail.ids()].slice(-1), field = own.getByLabel('A site that emails you');
    await field.fill(`PeopleSpotter <NoReply@${SITE}>`);
    is(await main(), 'Yes Yes Yes Yes Yes Yes Yes Yes Yes');
    assert.deepEqual(gmail.fetched, [read]);
    gmail.asked.length = 0;
    for (const [typed, button, near, says] of [['not a site', 'Check', 'main', /Enter the site as example\.com/], ['somebody@gmail.com', 'Check with an unread email', 'unread', /Anyone can have an address there/]] as const) {
      await field.fill(typed);
      assert.deepEqual(await shown(button), []);
      const alerts = own.getByRole('alert').filter({ hasText: says });
      assert.equal(await alerts.count(), 1);
      assert.equal(await alerts.getAttribute('id'), `${near}_problem`);
      const [a, b] = [(await alerts.boundingBox())!, (await own.getByRole('button', { name: button, exact: true }).boundingBox())!];
      assert.ok(a.y > b.y && a.y - b.y - b.height < 40, 'right below the button');
    }
    assert.equal(gmail.asked.length, 0, 'Gmail wasn’t opened for those');
  });
  await t.test('two at the same time: the second has to wait, and the first can still be stopped', async () => {
    fresh(genuine({ read: true }));
    await own.getByLabel('A site that emails you').fill(SITE);
    const ask = `chrome.runtime.sendMessage({ do: 'mail_check', box: 0, domain: '${SITE}', unread: false })`, busy = 'Zephorget is already looking for an email. Try again in a moment.';
    const two = await own.evaluate(`Promise.all([${ask}, ${ask}])`) as { guessed?: object; problem?: string }[];
    assert.deepEqual(two.map((a) => a.problem ?? !!a.guessed).sort(), [busy, true]);
    // The first is stopped while the browser is still being asked whether it's allowed at all.
    await inWorker(w, `(() => { const { permissions } = chrome, contains = permissions.contains; permissions.contains = async (what) => { if (!/\\bvisit\\b/.test(new Error().stack)) return contains.call(permissions, what); permissions.contains = contains; globalThis.asking = true; await new Promise((r) => { globalThis.goOn = r; }); return contains.call(permissions, what); }; })()`);
    const opened = gmail.asked.length;
    await own.evaluate(`void (globalThis.first = chrome.runtime.sendMessage({ do: 'mail_check', box: 0, domain: '${SITE}', unread: false }))`);
    await until(() => inWorker(w, '!!globalThis.asking'), 'it’s being asked');
    await page.getByRole('button', { name: 'Turn off for Gmail' }).click();
    await own.getByText('It’s off.').waitFor();
    assert.match((await own.evaluate('globalThis.first') as { problem: string }).problem, /stopped before it was done/, 'it was stopped, although the browser never answered');
    await inWorker(w, 'globalThis.goOn()');
    assert.equal(gmail.asked.length, opened);
    await allow();
    await own.getByRole('button', { name: 'Turn on for Gmail' }).click();
    await own.getByText('It’s on.').waitFor();
    is(await main(), 'Yes Yes Yes Yes Yes Yes Yes Yes Yes');
  });
  await t.test('every page of the extension can turn it off', async () => {
    const popup = await w.context.newPage();
    await popup.goto(w.extension('popup.html'));
    for (const from of [page, popup]) {
      await from.getByRole('button', { name: 'Turn off for Gmail' }).click();
      await own.getByText('It’s off.').waitFor();
      await from.getByRole('button', { name: 'Turn off for Gmail' }).waitFor({ state: 'hidden' });
      if (from === popup) break;
      await allow();
      await own.getByRole('button', { name: 'Turn on for Gmail' }).click();
      await own.getByText('It’s on.').waitFor();
    }
  });
});

test('the check with an unread email, and what a yes or a no means', { timeout: 300_000 }, async (t) => {
  const { gmail, genuine, fresh, own, shown, main, is } = await checks(t);
  await t.test('the other one downloads one unread email, and says whether it still is', async () => {
    const [unread] = fresh(genuine(), genuine({ read: true }));
    assert.deepEqual(await shown('Check with an unread email'), [`Yes: ${GUESSES.unread}`]);
    assert.deepEqual(gmail.fetched, [unread]);
    fresh(genuine({ read: true }));
    assert.deepEqual(await shown('Check with an unread email'), [`Not tested: ${GUESSES.unread}`]);
    assert.deepEqual(gmail.fetched, []);
    const mail = genuine();
    fresh(mail);
    gmail.onSource = () => { gmail.onSource = null; gmail.read(); };
    assert.deepEqual(await shown('Check with an unread email'), [`NO: ${GUESSES.unread}`]);
  });
  await t.test('a yes means something', async () => {
    fresh(genuine({ read: true }));
    gmail.broken = 'inbox_only';
    is(await main(), 'NO Yes Yes Yes Yes NO Yes Yes Yes');
    await own.getByText(`NO: ${GUESSES.empty} (something that may be a row was there)`).waitFor();
    fresh(genuine({ read: true, top: ['Received: from evil.test by other.host.test with SMTP id b2; Sun, 20 Dec 2037 10:00:00 +0000'] }));
    is(await main(), 'Yes Yes Yes Yes Yes Yes Yes Yes NO');
    fresh(genuine({ read: true, signed: 'evil.test' }));
    is(await main(), 'Yes Yes Yes Yes Yes Yes Yes Yes Not tested');
    fresh(genuine({ read: true }));
    gmail.broken = 'no_ids';
    is(await main(), 'Yes Yes Yes Yes NO Yes Not tested Not tested Not tested');
    gmail.broken = 'other_box';
    await own.getByLabel('Gmail account number').fill('3');
    assert.match(await own.locator('#test').innerText(), /mail\/u\/3\//);
    assert.deepEqual(await shown('Check'), []);
    await own.getByText('not account number 3').waitFor();
    await own.getByLabel('Gmail account number').fill('0');
  });
});
