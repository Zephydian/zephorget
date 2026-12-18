import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hostAllowed, loadRecipes, parseRecipe } from '../src/core/recipe.ts';
import { RECIPE_YAML } from './helpers/fixtures.ts';

const bad = (from: string, to: string, message: RegExp) => {
  assert.ok(RECIPE_YAML.includes(from));
  assert.throws(() => parseRecipe(RECIPE_YAML.replace(from, to)), message);
};

test('P2-7 a recipe asking for an SSN, ID number or unknown field is rejected', () => {
  for (const field of ['ssn', 'passport_number', 'drivers_license', 'mothers_maiden_name']) bad('[street, city, state]', `[street, ${field}]`, /not a detail Zephorget will share/);
  bad('Finish the form', 'Enter your Social Security number', /government ID or Social Security/);
  bad('tier: agent', 'tier: agent\nsecret_extra: yes', /Unrecognized key/);
});

test('P2-7 a recipe cannot point outside its allowed websites', () => {
  bad('optout_url: https://www.fakebroker.test/optout', 'optout_url: https://evil.test/optout', /not in allowed_domains/);
  bad('Finish the form', 'Go to https://evil.test/form', /outside allowed_domains/);
  bad('optout_url: https://', 'optout_url: http://', /optout_url/);
});

test('look-alike websites are not allowed', () => {
  const allowed = ['fakebroker.test'];
  for (const ok of ['https://fakebroker.test/a', 'https://privacy.fakebroker.test/']) assert.ok(hostAllowed(ok, allowed), ok);
  for (const no of ['https://notfakebroker.test/', 'https://fakebroker.test.evil.test/', 'http://fakebroker.test/', 'https://fakebroker.test@evil.test/', 'javascript:alert(1)']) {
    assert.ok(!hostAllowed(no, allowed), no);
  }
});

test('the recipes we ship are valid', () => {
  const shipped = loadRecipes(fileURLToPath(new URL('../brokers', import.meta.url)));
  assert.deepEqual([...shipped.values()].filter((r) => r.tier === 'agent').map((r) => r.id), ['peoplefinders', 'usphonebook']);
  assert.ok([...shipped.values()].filter((r) => r.tier === 'manual').length >= 25);
  assert.ok(shipped.get('usphonebook')!.steps.at(-1)!.required_fields.includes('zip'));
});
