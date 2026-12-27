import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '../src/core/agent.ts';
import { Owner } from '../src/core/owner.ts';
import { fileURLToPath } from 'node:url';
import { loadRecipes, parseRecipe } from '../src/core/recipe.ts';
import { buildView } from '../src/web/view.ts';
import { RECIPE_YAML, world } from './helpers/fixtures.ts';

/** A site with no public search: the person can only ask it to remove them anyway. */
const noSearch = () => {
  const r = parseRecipe(RECIPE_YAML.replace('tier: agent', 'tier: agent\nlookup: none'));
  return new Map([[r.id, r]]);
};

test('a site with no public search is offered once, unticked, and never searched', async (t) => {
  const { store } = await world(t);
  const book = noSearch();
  const agent = new Agent(store, book), owner = new Owner(store, book);
  assert.deepEqual(agent.getPending().to_search, [], 'Claude does not search it');

  owner.offerUnsearched();
  owner.offerUnsearched();
  const [item, ...rest] = owner.review();
  assert.equal(rest.length, 0, 'offered once');
  assert.equal(item!.unsearched, true);
  assert.equal(item!.ticked, false, 'the person decides');
  assert.deepEqual(item!.steps[0]!.details.map((d) => d.field), ['first_name', 'last_name', 'email'], 'shows what it would get');

  // Not known to be listed, so it isn't counted as a listing.
  const view = buildView(store, owner, book);
  assert.equal(view.groups.listed.length, 0);
  assert.equal(view.brokers[0]!.listings[0]!.unsearched, true);

  // Approving it works like any other site, and once sent it counts as leaving.
  owner.approve([item!.listing_id]);
  agent.getStepDetails(item!.listing_id, 'request');
  agent.recordSubmission(item!.listing_id, 'accepted', 'The page confirmed it');
  assert.equal(buildView(store, owner, book).groups.leaving.length, 1);
});

test('"Don’t ask" sticks: the offer does not come back', async (t) => {
  const { store } = await world(t);
  const book = noSearch();
  const owner = new Owner(store, book);
  owner.offerUnsearched();
  owner.resolve(owner.review()[0]!.listing_id, 'dismiss');
  owner.offerUnsearched();
  assert.deepEqual(owner.review(), []);
});

test('the shipped sites with no public search', () => {
  const shipped = loadRecipes(fileURLToPath(new URL('../brokers', import.meta.url)));
  assert.deepEqual([...shipped.values()].filter((r) => r.tier === 'agent' && r.lookup === 'none').map((r) => r.id).sort(), [
    'acxiom', 'claritas', 'epsilon', 'equifax', 'fullcontact', 'liveramp', 'pipl', 'porchgroupmedia', 'privaterecords', 'propertyiq',
    'publicdatacheck', 'publicinfoservices',
    'quickpublicrecords', 'searchpublicrecords', 'spyfly', 'syncme',
  ]);
});
