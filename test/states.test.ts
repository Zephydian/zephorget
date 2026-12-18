import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '../src/core/agent.ts';
import { Owner } from '../src/core/owner.ts';
import { parseRecipe } from '../src/core/recipe.ts';
import { NOT_IN_STATE, PRIVACY_LAW_STATES } from '../src/core/states.ts';
import { buildView } from '../src/web/view.ts';
import { LISTING, PERSON, RECIPE_YAML, refused, world } from './helpers/fixtures.ts';

const lawOnly = () => new Map([['fakebroker', parseRecipe(RECIPE_YAML.replace('states: all', 'states: privacy_law_states'))]]);

test('Illinois has no privacy law yet, and California does', () => {
  assert.ok(!PRIVACY_LAW_STATES.includes('IL'));
  assert.ok(PRIVACY_LAW_STATES.includes('CA'));
});

test('no details go to a site that will refuse because of the person’s state', async (t) => {
  const { store } = await world(t); // The made-up person lives in Illinois.
  const book = lawOnly();
  const agent = new Agent(store, book), owner = new Owner(store, book);
  const id = agent.recordSearch('fakebroker', 'listed', [LISTING])[0]!.listing_id;
  assert.deepEqual(owner.review(), [], 'nothing to review');
  assert.throws(() => owner.approve([id]), refused('state_not_covered'));
  assert.equal(agent.getPending().waiting_for_user[0]!.why, NOT_IN_STATE);
  const view = buildView(store, owner, book);
  assert.equal(view.brokers[0]!.removes_here, false);
  assert.equal(view.groups.listed.length, 1, 'it still lists them');

  // They move to a state with a privacy law: it can be sent.
  owner.saveProfile({ ...PERSON, state: 'CA' });
  assert.equal(owner.review().length, 1);
  owner.approve([id]);
  assert.equal(buildView(store, owner, book).brokers[0]!.removes_here, true);
});

test('a refusal email makes the listing Denied, never Removed, and it can be sent again later', async (t) => {
  const { agent, owner, find, submit, store, time, book } = await world(t);
  const id = find();
  owner.approve([id]);
  submit(id);
  assert.equal(agent.recordCheck(id, 'denied', 'Email: not able to process, state has no privacy law').status, 'denied');
  const l = store.listing(id);
  assert.deepEqual([l.status, l.phase, l.due_at], ['denied', 'opt_out', null], 'no check is scheduled');
  time.pass(30);
  assert.equal(agent.getPending().checks_due.length, 0);
  assert.throws(() => agent.recordCheck(id, 'not_listed', 'gone?'), refused('wrong_status'), 'a refused request can’t turn into Removed');
  assert.equal(buildView(store, owner, book).groups.listed.length, 1, 'it still lists them');
  // The site removes for everyone (states: all), so it can be approved again.
  assert.equal(owner.review().length, 1);
  owner.approve([id]);
});
