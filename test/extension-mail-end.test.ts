/** The permission for Gmail never outlasts the pairing, whatever goes wrong on the way. With the same made-up Gmail. */
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { inWorker, mailWorld, mayUseGmail, saved, turnOn, until } from './extension/mail.ts';
import { code, HOME, stopWorker } from './extension/world.ts';

const DELETE = `fetch('/api/delete-everything', { method: 'POST', headers: { Authorization: 'Bearer ' + sessionStorage.getItem('token') }, body: '{"confirm":"delete everything"}' }).then((r) => r.json())`;
/** The browser never gets past this step, until its worker is stopped. */
const STUCK = {
  'taking the permission back': `(() => { const { permissions } = chrome; permissions.remove = () => { globalThis.stuck = true; return new Promise(() => {}); }; })()`,
  'forgetting the pairing': `(() => { const { alarms } = chrome, clear = alarms.clear; alarms.clear = (name) => { if (name !== 'connect') return clear.call(alarms, name); globalThis.stuck = true; return new Promise(() => {}); }; })()`,
};
const REFUSES = `(() => { const { permissions } = chrome; permissions.remove = async () => false; })()`;

async function stopThere(t: TestContext, at: keyof typeof STUCK, over: (m: Awaited<ReturnType<typeof mailWorld>>) => Promise<unknown>, left: string[]) {
  const m = await mailWorld(t), { w } = m, { own } = await turnOn(w);
  await inWorker(w, STUCK[at]);
  await over(m);
  await until(() => inWorker(w, '!!globalThis.stuck').catch(() => false), at);
  const back = await stopWorker(w);
  await until(back, 'the browser started it again');
  await until(() => mayUseGmail(w).then((may) => !may, () => false), 'the permission is taken back');
  // What it has saved, not what a page shows on the way.
  await until(async () => (await saved(w)).join() === left.join(), `only ${left.join() || 'nothing'} is saved`);
  await own.getByText('It’s off.').waitFor();
}
const press = ({ w }: Awaited<ReturnType<typeof mailWorld>>) => w.own.getByRole('button', { name: 'Disconnect' }).click();
/** Zephorget deletes everything while the browser is busy, so the browser only hears later that the pairing is over. */
const lose = async ({ w, call }: Awaited<ReturnType<typeof mailWorld>>) => {
  const last = () => inWorker<number>(w, 'chrome.storage.session.get("state").then((s) => s.state.last)');
  const { tab } = (await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}/terms` })).data, before = await last();
  void call('browser_wait', { tab, text: 'never there', seconds: 15 }).catch(() => {});
  await until(async () => await last() > before, 'the browser is busy');
  assert.deepEqual(await w.page.evaluate(DELETE), { extension_forgotten: false });
};

test('stopped in the middle of the end, the next start finishes it', { timeout: 300_000, concurrency: 2 }, async (t) => {
  await Promise.all([
    t.test('Disconnect, while forgetting', (t) => stopThere(t, 'forgetting the pairing', press, [])),
    t.test('Disconnect, before the permission was taken back', (t) => stopThere(t, 'taking the permission back', press, [])),
    t.test('a pairing that is over, while forgetting', (t) => stopThere(t, 'forgetting the pairing', lose, ['agreed'])),
    t.test('a pairing that is over, before the permission was taken back', (t) => stopThere(t, 'taking the permission back', lose, ['agreed'])),
  ]);
});

test('a browser that keeps the permission is never taken for one that gave it back', { timeout: 300_000, concurrency: 2 }, async (t) => {
  const KEPT = /didn’t take back the permission for Gmail\. Zephorget won’t use it/;
  await Promise.all([
    t.test('deleting everything', async (t) => {
      const { w } = await mailWorld(t), { own } = await turnOn(w);
      await inWorker(w, REFUSES);
      assert.deepEqual(await w.page.evaluate(DELETE), { extension_forgotten: false }, 'the person has to know');
      await until(async () => (await saved(w)).join() === 'agreed,mail_off', 'the pairing is gone all the same');
      assert.equal(await mayUseGmail(w), true);
      await until(await stopWorker(w), 'the browser started it again');
      await until(async () => (await saved(w)).join() === 'agreed', 'the next start tried again');
      assert.equal(await mayUseGmail(w), false);
      await own.getByText('It’s off.').waitFor();
    }),
    t.test('the two buttons, and nothing is read meanwhile', async (t) => {
      const { w, gmail, get, genuine, fresh, wait } = await mailWorld(t), { own } = await turnOn(w);
      wait();
      fresh(genuine());
      await inWorker(w, REFUSES);
      await own.getByRole('button', { name: 'Turn off' }).click();
      await own.getByRole('alert').filter({ hasText: KEPT }).waitFor();
      assert.equal(code(await get()), 'mail_off');
      assert.equal(gmail.asked.length, 0, 'the browser would allow it, and still Gmail isn’t opened');
      await w.own.getByRole('button', { name: 'Disconnect' }).click();
      const says = w.own.getByRole('alert').filter({ hasText: KEPT });
      await says.waitFor();
      await sleep(2500); // The page looks every second, and that mustn't wipe it away.
      assert.ok(await says.isVisible());
      assert.deepEqual(await saved(w), ['mail_off']);
    }),
  ]);
});
