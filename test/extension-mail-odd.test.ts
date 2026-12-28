/** A mail page that isn’t what Zephorget expects. Kept apart, because it waits for things that never come. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { mailWorld, SITE, turnOn } from './extension/mail.ts';
import { code, HOME } from './extension/world.ts';
import { PERSON } from './helpers/fixtures.ts';

type Case = [broken: 'signed_out' | 'no_ids' | 'no_senders' | 'no_source' | 'nothing_shows' | 'no_account' | 'leads_away' | 'two_accounts', code: string];
/** Two browsers at the same time, because one of each has to wait until Zephorget gives up. */
const GROUPS: Case[][] = [[['signed_out', 'mail_sign_in'], ['leads_away', 'mail_unreadable'], ['no_ids', 'mail_unreadable'], ['nothing_shows', 'mail_unreadable']], [['no_senders', 'mail_unreadable'], ['no_source', 'mail_unreadable'], ['no_account', 'mail_unreadable'], ['two_accounts', 'mail_unreadable']]];
test('sign-in pages and a page that looks different', { timeout: 300_000, concurrency: true }, async (t) => {
  await Promise.all(GROUPS.map((group) => t.test(group.map(([broken]) => broken).join(', '), async (t) => {
    const { w, gmail, get, mailTabs, genuine, fresh, wait } = await mailWorld(t);
    wait();
    await turnOn(w);
    for (const [broken, expected] of group) {
      fresh(genuine());
      gmail.broken = broken;
      const r = await get();
      assert.equal(code(r), expected, `${broken}: ${r.text}`);
      assert.equal(mailTabs(), 0, broken);
    }
  })));
});

test('nothing seen yet is an answer of its own, and never comes too early', { timeout: 300_000, concurrency: true }, async (t) => {
  await Promise.all([
    t.test('no email yet', async (t) => {
      const { w, gmail, get, mailTabs, wait } = await mailWorld(t);
      wait();
      await turnOn(w);
      gmail.empty();
      const r = await get();
      assert.equal(code(r), 'mail_not_seen', r.text);
      for (const says of [/isn’t certain/, /few minutes/, /themselves, also in spam/, /don’t record it as refused or finished/]) assert.match(r.text, says);
      assert.deepEqual([gmail.fetched, mailTabs()], [[], 0]);
      gmail.broken = 'moving';
      assert.equal(code(await get()), 'mail_unreadable', 'it never stays still');
    }),
    t.test('results that come late', async (t) => {
      const { w, gmail, get, genuine, fresh, wait } = await mailWorld(t);
      wait();
      await turnOn(w);
      fresh(genuine());
      gmail.broken = 'late';
      const r = await get();
      assert.equal(code(r), 'done', r.text);
    }),
    t.test('what isn’t an empty list', async (t) => {
      const { w, gmail, genuine, fresh } = await mailWorld(t), script = readFileSync(join(w.dir, 'extension/mailbox.js'), 'utf8'), page = await w.context.newPage();
      const look = async (broken: typeof gmail.broken) => {
        gmail.broken = broken;
        await page.goto('about:blank');
        await page.goto(`https://mail.google.com/mail/u/0/#search/from:(${SITE})`);
        await page.locator('#views > *').first().waitFor({ state: 'attached' });
        await page.evaluate(script);
        return page.evaluate(`zephorgetMail({ do: 'look', address: '${PERSON.email}' })`) as Promise<{ stamp?: string; empty?: boolean }>;
      };
      gmail.empty();
      const none = await look('');
      assert.ok(none.stamp && none.empty, 'another list’s hidden rows don’t count');
      assert.deepEqual(await page.evaluate(`zephorgetMail({ do: 'take', wanted: ${JSON.stringify({ address: PERSON.email, emails: [SITE], domains: [SITE], since: new Date(0).toISOString() })} })`), { why: 'unreadable' }, 'rows that went away while it was looking');
      for (const broken of ['busy', 'blank', 'only_hidden', 'left', 'no_account'] as const) assert.deepEqual(await look(broken), {}, broken);
      fresh(genuine());
      const some = await look('');
      assert.ok(some.stamp && !some.empty);
      assert.deepEqual(await look('odd_rows'), {}, 'rows that can’t be read');
    }),
  ]);
});

test('the script for the mail page works only there, and gives away nothing about the list', { timeout: 300_000 }, async (t) => {
  const { w, gmail, genuine, fresh } = await mailWorld(t);
  const script = readFileSync(join(w.dir, 'extension/mailbox.js'), 'utf8'), page = await w.context.newPage();
  const ask = async (q: object) => { await page.evaluate(script); return page.evaluate(`zephorgetMail(${JSON.stringify(q)})`) as Promise<{ why?: string; stamp?: string; mail?: object }>; };
  const wanted = { address: PERSON.email, emails: [SITE], domains: [SITE], since: new Date(0).toISOString() };
  fresh(genuine());
  await page.goto(`${HOME}/terms`);
  for (const q of [{ do: 'look', address: PERSON.email }, { do: 'take', wanted }, { do: 'guess', domain: SITE, box: 0, finds: true }, { do: 'unread', domain: SITE, box: 0 }]) assert.deepEqual(await ask(q), { why: 'not_mail' }, q.do);
  await page.goto(`https://mail.google.com/mail/u/0/#search/from:(${SITE})`);
  await page.getByText('Finish your request').waitFor();
  const { stamp } = await ask({ do: 'look', address: PERSON.email });
  assert.ok(stamp && (await ask({ do: 'look', address: PERSON.email })).stamp === stamp, 'the same twice in a row');
  const ids = await page.evaluate(`[...document.querySelectorAll('[data-legacy-last-message-id]')].map((e) => e.dataset.legacyLastMessageId)`) as string[];
  assert.ok(ids.length > 1 && !ids.some((id) => stamp.includes(id)));
  assert.deepEqual(gmail.fetched, [], 'looking at the list fetches nothing');

  // The script for the sites refuses the mail page, whatever list of sites it's given.
  await page.evaluate(readFileSync(join(w.dir, 'extension/page.js'), 'utf8'));
  for (const domains of [[SITE], ['mail.google.com'], ['google.com']]) for (const q of [{ do: 'read', next: 1, part: 1 }, { do: 'changes', text: true }, { do: 'has', text: 'Finish' }, { do: 'press', control: 1, locked: [] }, { do: 'back' }]) {
    const { code: why, ...rest } = await page.evaluate(`zephorgetPage(${JSON.stringify({ ...q, domains })})`) as { code?: string; url: string; message: string };
    assert.equal(why, 'left_site', `${q.do} with ${domains.join()}`);
    assert.deepEqual([rest.url, Object.keys(rest).sort()], ['', ['message', 'url']]);
  }
});
