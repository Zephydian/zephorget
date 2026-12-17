import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWED, LISTING_EVENTS, LISTING_STATUSES, next, type Phase } from '../src/core/status.ts';
import { refused, world } from './helpers/fixtures.ts';

test('P2-6 every status and event pair outside the rules is refused', () => {
  for (const status of LISTING_STATUSES) for (const event of LISTING_EVENTS) for (const phase of ['opt_out', 'confirm', 'recheck'] as Phase[]) {
    const isCheck = ['seen_listed', 'seen_gone', 'blocked'].includes(event);
    const go = () => next({ status, phase, attempts: 1 }, event);
    if (ALLOWED[status].includes(event) && !(isCheck && phase === 'opt_out')) assert.ok(LISTING_STATUSES.includes(go().status));
    else assert.throws(go, refused('wrong_status'), `${status} + ${event} in ${phase}`);
  }
});

test('P2-6 only seeing the listing gone leads to Removed, and a blocked page never does', () => {
  for (const status of LISTING_STATUSES) for (const phase of ['opt_out', 'confirm', 'recheck'] as Phase[]) for (const event of LISTING_EVENTS) for (const due of [true, false]) {
    let after;
    try { after = next({ status, phase, attempts: 1 }, event, due); } catch { continue; }
    if (event !== 'seen_gone') assert.notEqual(after.status, 'removed', `${status} + ${event}`);
    if (event === 'blocked') assert.equal(after.status, 'couldnt_check');
  }
});

test('P2-6 confirmation, relisting and re-check dates', async (t) => {
  const { agent, owner, find, submit, time } = await world(t);
  const id = find();
  owner.approve([id]);
  assert.equal(submit(id).due_at, '2026-12-19T12:00:00.000Z');
  assert.equal(agent.getPending().checks_due.length, 0);
  assert.equal(agent.recordCheck(id, 'listed', 'Still there, but it is early').status, 'submitted');
  time.pass(3);
  assert.equal(agent.getPending().checks_due.length, 1);
  assert.equal(agent.recordCheck(id, 'blocked', 'Bot check').status, 'couldnt_check');
  assert.equal(agent.getPending().checks_due.length, 0, 'a blocked page waits a day');
  time.pass(1);
  const removed = agent.recordCheck(id, 'not_listed', 'No results');
  assert.equal(removed.status, 'removed');
  time.pass(89);
  assert.equal(agent.getPending().checks_due.length, 0);
  time.pass(1);
  assert.equal(agent.getPending().checks_due.length, 1);
  assert.equal(agent.recordCheck(id, 'listed', 'Back again').status, 'relisted');
  assert.throws(() => agent.getStepDetails(id, 'request'), refused('not_approved'), 'an old approval never covers a relisting');
});

test('P2-6 a second failed removal goes to Needs you', async (t) => {
  const { agent, owner, find, submit, time } = await world(t);
  const id = find();
  for (const expected of ['not_removed', 'needs_you']) {
    owner.approve([id]);
    submit(id);
    time.pass(4);
    assert.equal(agent.recordCheck(id, 'listed', 'Still there').status, expected);
  }
});

test('a removed listing that turns up in a later search is Relisted, at the same or a new link', async (t) => {
  const { agent, owner, find, submit, time } = await world(t);
  const id = find();
  owner.approve([id]);
  submit(id);
  time.pass(4);
  agent.recordCheck(id, 'not_listed', 'Gone');
  time.pass(90);
  assert.equal(find(), id);
  const other = find('fakebroker', { url: 'https://www.fakebroker.test/new', shown: 'x', reason: 'y', match: 'strong' });
  for (const l of agent.listBrokers()[0]!.listings) assert.equal(l.status, 'relisted');
  assert.notEqual(other, id);
});

test("sponsored links to other brokers can't be recorded as a listing", async (t) => {
  const { agent } = await world(t);
  assert.throws(() => agent.recordSearch('fakebroker', 'listed', [{ url: 'https://ads.test/x', shown: 'x', reason: 'y', match: 'strong' }]), refused('wrong_site'));
});
