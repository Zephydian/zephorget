import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultDir, deleteEverything, keyName, openStore, setUp } from '../src/core/store.ts';
import { fileKeychain, LISTING, PERSON, refused, tempDir, world } from './helpers/fixtures.ts';

test('P2-4 nothing personal is readable in the saved files', async (t) => {
  const { dir, agent, owner, store, find, submit } = await world(t);
  const id = find();
  owner.approve([id]);
  submit(id);
  const files = () => readdirSync(dir).filter((f) => f.startsWith('zephorget.db'));
  const search = () => {
    const raw = Buffer.concat(files().map((f) => readFileSync(join(dir, f)))).toString('latin1').toLowerCase();
    assert.ok(raw.includes('fakebroker'), 'the search itself works');
    for (const secret of [...Object.values(PERSON).flat(), LISTING.url, LISTING.shown, 'The page confirmed it']) {
      if (secret === 'IL') continue; // Two letters appear by chance in any file.
      assert.ok(!raw.includes(secret.toLowerCase()), `found "${secret}"`);
    }
  };
  search(); // While running, including the write-ahead file.
  assert.equal(agent.listBrokers()[0]!.listings[0]!.status, 'submitted');
  assert.equal(store.history(id).at(-1)!.note, 'The page confirmed it', 'it can still be read with the key');
  store.close();
  search();
  assert.equal(statSync(join(dir, 'zephorget.db')).mode & 0o077, 0, 'other accounts cannot open the file');
});

test('P2-5 without a keychain, setup fails clearly and writes nothing', async (t) => {
  const broken = async () => { throw Object.assign(new Error("can't reach the keychain"), { code: 'no_keychain' }); };
  const cases = { 'cannot read': { get: broken, set: broken, delete: broken }, 'cannot save': { get: async () => null, set: broken, delete: broken } };
  for (const [name, keychain] of Object.entries(cases)) {
    const dir = tempDir(t);
    await assert.rejects(setUp(dir, keychain), refused('no_keychain'), name);
    assert.deepEqual(readdirSync(dir), [], name);
  }
});

test('P2-5 a missing or different key never replaces the old one', async (t) => {
  const { dir, keychain, store } = await world(t);
  store.close();
  await keychain.delete();
  await assert.rejects(setUp(dir, keychain), refused('key_missing'));
  await assert.rejects(openStore(dir, keychain), refused('not_set_up'));
  await keychain.set(Buffer.alloc(32, 7));
  await assert.rejects(openStore(dir, keychain), refused('wrong_key'));
});

test('P2-5 a setup that fails never removes data that already exists', async (t) => {
  const { dir, keychain, store, agent, find } = await world(t);
  find();
  let calls = 0;
  const flaky = { ...keychain, get: async () => { if (++calls > 1) throw new Error('locked'); return keychain.get(); } };
  await assert.rejects(setUp(dir, flaky));
  assert.equal(agent.listBrokers()[0]!.listings.length, 1);
  store.close();
  (await openStore(dir, keychain)).close();
});

test('deleting everything removes the data and the key', async (t) => {
  const { dir, keychain, store } = await world(t);
  store.close();
  await deleteEverything(dir, keychain);
  assert.deepEqual(readdirSync(dir), []);
});

const worker = fileURLToPath(new URL('helpers/worker.ts', import.meta.url));
async function run(...args: string[]) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', worker, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  return out.trim();
}

test('P2-8 two programs writing at once lose nothing', async (t) => {
  const { dir, agent, store } = await world(t);
  await Promise.all([run('write', dir, 'a'), run('write', dir, 'b')]);
  assert.equal(agent.listBrokers()[0]!.listings.length, 200);
  const events = store.db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'found'").get()!;
  assert.equal(events.n, 200);
});

test('P2-8 two programs racing for one approval: exactly one gets it', async (t) => {
  const { dir, owner, find } = await world(t);
  const id = find();
  for (let round = 0; round < 5; round++) {
    owner.approve([id]);
    const results = await Promise.all([run('claim', dir, id), run('claim', dir, id)]);
    assert.deepEqual(results.sort(), ['already_used', 'got it'], `round ${round}`);
  }
});

test('P2-8 two setups at once agree on one key', async (t) => {
  const dir = tempDir(t);
  const results = await Promise.all([run('setup', dir), run('setup', dir)]);
  assert.deepEqual(results.sort(), ['already_set_up', 'created']);
  (await openStore(dir, fileKeychain(dir))).close();
});

test('other emails saved by early versions are deleted when Zephorget opens, and the profile still saves', async (t) => {
  const { dir, owner, store } = await world(t);
  const before = store.profile();
  store.db.prepare('UPDATE profile SET data = ?').run(store.vault.seal({ ...before, other_emails: ['old@example.com'] }, 'profile'));
  store.close();
  const again = await openStore(dir, fileKeychain(dir));
  t.after(() => again.close());
  assert.deepEqual(again.profile(), before);
  assert.throws(() => owner.saveProfile({ ...before, other_emails: [] }), 'it can no longer be saved');
});

test('the chat finds the usual key when it is told the usual folder, and another folder has its own', (t) => {
  const before = process.env.ZEPHORGET_HOME;
  t.after(() => { if (before === undefined) delete process.env.ZEPHORGET_HOME; else process.env.ZEPHORGET_HOME = before; });
  delete process.env.ZEPHORGET_HOME;
  assert.equal(keyName(), 'zephorget');
  process.env.ZEPHORGET_HOME = defaultDir(); // What the dashboard passes to the chat.
  assert.equal(keyName(), 'zephorget');
  process.env.ZEPHORGET_HOME = tempDir(t);
  assert.match(keyName(), /^zephorget-[0-9a-f]{8}$/);
});
