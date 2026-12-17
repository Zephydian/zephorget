import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dueSites, message, notifyArgs } from '../src/remind/remind.ts';
import { Reminders } from '../src/remind/schedule.ts';
import { recipes, tempDir, world } from './helpers/fixtures.ts';

test('P4-5 the reminder finds due checks from names and dates, without the key', async (t) => {
  const { dir, owner, find, submit, time, keychain, agent } = await world(t);
  const id = find();
  owner.approve([id]);
  submit(id);
  await keychain.delete(); // No key at all, and it still works.
  assert.deepEqual(dueSites(dir, new Date(time.now)), []);
  assert.deepEqual(dueSites(dir, new Date(time.now + 4 * 86_400_000)), ['fakebroker']);
  time.pass(4);
  agent.recordCheck(id, 'not_listed', 'Gone');
  assert.deepEqual(dueSites(dir, new Date(time.now)), []);
});

test('P4-5 the reminder reads only two columns, writes nothing and uses no other code', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/remind/remind.ts', import.meta.url)), 'utf8');
  assert.deepEqual([...source.matchAll(/SELECT (.*?) FROM (\w+)/g)].map((m) => [m[1], m[2]]), [['DISTINCT broker_id', 'listings']]);
  assert.match(source, /readOnly: true/);
  assert.ok([...source.matchAll(/from '([^']+)'/g)].every((m) => m[1]!.startsWith('node:')));
});

test('reminder wording', () => {
  const names = { a: 'Spokeo', b: 'Radaris' };
  assert.equal(message([], names), null);
  assert.match(message(['a'], names)!, /^Spokeo is ready/);
  assert.match(message(['a', 'b'], names)!, /^Spokeo and Radaris are ready/);
  assert.match(message(['a', 'b', 'c', 'd'], names)!, /^Spokeo, Radaris and 2 more are ready/);
  assert.equal(notifyArgs('x" & (do shell script "id")').at(-1), 'x" & (do shell script "id")', 'passed as text, not as script');
});

test('P4-6 turning reminders on schedules one daily check, and off removes every trace', async (t) => {
  const dir = tempDir(t), agentsDir = join(dir, 'agents'), calls: string[][] = [];
  const r = new Reminders(dir, { agentsDir, platform: 'darwin', run: async (_, args) => { calls.push(args); } });
  await r.turnOn(recipes());
  await r.turnOn(recipes());
  const [plist] = readdirSync(agentsDir);
  assert.deepEqual(readdirSync(agentsDir), ['com.zephydian.zephorget.reminder.plist']);
  if (process.platform === 'darwin') {
    const parsed = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(agentsDir, plist!)], { encoding: 'utf8' }));
    assert.deepEqual(parsed.StartCalendarInterval, { Hour: 10, Minute: 0 });
    assert.ok(!('KeepAlive' in parsed) && !('RunAtLoad' in parsed), 'nothing stays running');
    assert.ok(existsSync(parsed.ProgramArguments.at(-1)));
  }
  assert.equal(calls.filter((c) => c[0] === 'bootstrap').length, 2);
  await r.turnOff();
  assert.deepEqual(readdirSync(agentsDir), []);
  assert.deepEqual(readdirSync(dir), ['agents']);
  assert.equal(calls.at(-1)![0], 'bootout');
});

test('P4-6 if macOS refuses, nothing is left behind', async (t) => {
  const dir = tempDir(t), agentsDir = join(dir, 'agents');
  const r = new Reminders(dir, { agentsDir, platform: 'darwin', run: async (_, args) => { if (args[0] === 'bootstrap') throw new Error('no'); } });
  await assert.rejects(r.turnOn(recipes()), /still off/);
  assert.deepEqual(readdirSync(agentsDir), []);
});

test('the copied script runs on its own', async (t) => {
  const { dir, owner, find, submit } = await world(t); // Its clock is in the past, so the check is due by now or soon after.
  const id = find();
  owner.approve([id]);
  submit(id);
  const built = fileURLToPath(new URL('../dist/remind/remind.js', import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'reminder.mjs'), readFileSync(built));
  writeFileSync(join(dir, 'reminder-names.json'), '{"fakebroker":"Fake Broker"}');
  const run = (...args: string[]) => execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(dir, 'reminder.mjs'), '--print', ...args], { encoding: 'utf8' });
  assert.match(run('--test'), /what a reminder looks like/);
  const expected = Date.now() >= Date.parse('2026-12-19T12:00:00Z') ? /Fake Broker is ready/ : /^$/;
  assert.match(run(), expected);
});
