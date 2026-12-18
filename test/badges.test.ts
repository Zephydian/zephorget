import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Agent } from '../src/core/agent.ts';
import { proofFrom, unearned } from '../src/core/proof.ts';
import { badge, loadRecipes, parseRecipe } from '../src/core/recipe.ts';
import { buildView } from '../src/web/view.ts';
import { RECIPE_YAML, world } from './helpers/fixtures.ts';

const withDates = (extra: string) => parseRecipe(RECIPE_YAML.replace('last_tested: null', extra));

test('P5-1 every shipped recipe is valid and says when it was tested', () => {
  const shipped = loadRecipes(fileURLToPath(new URL('../brokers', import.meta.url)));
  for (const r of shipped.values()) {
    // A draft has no date yet and shows as "Not tested yet". Anything labelled must say when it was tested.
    if (r.tier === 'agent' && badge(r) !== 'untested') assert.ok(r.last_tested, `${r.id} has no test date`);
    // P5-2: a link that couldn't be opened automatically is null, which the Brokers screen shows as needing a look.
    else assert.ok(r.link_checked === null || /^\d{4}-\d{2}-\d{2}$/.test(r.link_checked), r.id);
  }
});

test('P5-3 a label needs dates, in order, and a site done by hand gets none', () => {
  assert.equal(badge(withDates('last_tested: null')), 'untested');
  assert.equal(badge(withDates('last_tested: 2026-12-16\naccepted_on: 2026-12-16')), 'tested');
  assert.equal(badge(withDates('last_tested: 2026-12-16\naccepted_on: 2026-12-16\nconfirmed_on: 2026-12-20')), 'confirmed');
  assert.throws(() => withDates('last_tested: 2026-12-16\nconfirmed_on: 2026-12-20'), /Confirmed needs an accepted opt-out/);
  assert.throws(() => withDates('last_tested: 2026-12-16\naccepted_on: 2026-12-16\nconfirmed_on: 2026-12-10'), /Confirmed needs an accepted opt-out/);
  assert.throws(() => withDates('last_tested: null\naccepted_on: 2026-12-16'), /last_tested/);
  assert.throws(() => parseRecipe(RECIPE_YAML.replace('tier: agent', 'tier: manual').replace('last_tested: null', 'last_tested: null\naccepted_on: 2026-12-16')), /Only sites Claude opts out of/);
});

test('P5-3 only an opt-out Claude finished, and the site accepted, counts as proof', async (t) => {
  const { store, agent, owner, find, time } = await world(t);
  const claimed = [withDates('last_tested: 2026-12-16\naccepted_on: 2026-12-16\nconfirmed_on: 2026-12-19')];
  assert.deepEqual(unearned(claimed, proofFrom(store.db)), ['fakebroker: no accepted opt-out on or before 2026-12-16', 'fakebroker: no confirmed removal on or before 2026-12-19']);

  // Sent by hand: no proof for either label.
  const other = find('otherbroker');
  owner.resolve(other, 'by_hand');
  owner.recordCheck(other, 'not_listed');
  assert.equal(proofFrom(store.db).get('otherbroker')?.accepted_on ?? null, null);

  // Started by Claude, but it had to stop: no proof.
  const id = find();
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  agent.recordSubmission(id, 'user_needed', 'CAPTCHA');
  assert.equal(proofFrom(store.db).get('fakebroker')?.accepted_on ?? null, null);

  // The person solved the CAPTCHA and Claude carried on to the end.
  agent.getStepDetails(id, 'open_email');
  agent.getStepDetails(id, 'removal_form');
  agent.recordSubmission(id, 'accepted', 'The page confirmed it');
  assert.deepEqual(unearned(claimed, proofFrom(store.db)), ['fakebroker: no confirmed removal on or before 2026-12-19']);
  time.pass(3);
  agent.recordCheck(id, 'not_listed', 'No results');
  assert.deepEqual(proofFrom(store.db).get('fakebroker'), { accepted_on: '2026-12-16', confirmed_on: '2026-12-19' });
  assert.deepEqual(unearned(claimed, proofFrom(store.db)), []);
});

test('P5-4 steps untested for 120 days are flagged, and untested steps are not called stale', async (t) => {
  const { store, owner, time } = await world(t);
  const sites = new Map([
    ['old', { ...withDates('last_tested: 2026-08-19\naccepted_on: 2026-08-19'), id: 'old' }],
    ['fresh', { ...withDates('last_tested: 2026-12-01\naccepted_on: 2026-12-01'), id: 'fresh' }],
    ['new', { ...withDates('last_tested: null'), id: 'new' }],
  ]);
  const stale = () => Object.fromEntries(buildView(store, owner, sites).brokers.map((b) => [b.id, [b.badge, b.stale]]));
  assert.deepEqual(stale(), { old: ['tested', false], fresh: ['tested', false], new: ['untested', false] });
  time.pass(1);
  assert.deepEqual(stale().old, ['tested', true]);
});

test('Claude searches only the sites it opts out of', async (t) => {
  const { store } = await world(t);
  const manual = { ...withDates('last_tested: null'), id: 'byhand', tier: 'manual' as const };
  const agent = new Agent(store, new Map([['fakebroker', withDates('last_tested: null')], ['byhand', manual]]));
  assert.deepEqual(agent.getPending().to_search, ['fakebroker']);
});

test('search tips in a recipe reach the agent with the search details', () => {
  assert.equal(withDates('last_tested: null\nsearch_tips: Copy the address of the next page.').search_tips, 'Copy the address of the next page.');
  const spokeo = loadRecipes(fileURLToPath(new URL('../brokers', import.meta.url))).get('spokeo')!;
  assert.match(spokeo.search_tips!, /do not fill it in/);
});
