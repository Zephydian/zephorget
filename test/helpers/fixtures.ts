import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Agent } from '../../src/core/agent.ts';
import type { Keychain } from '../../src/core/keychain.ts';
import { Owner } from '../../src/core/owner.ts';
import { parseRecipe, type Recipe } from '../../src/core/recipe.ts';
import { DAY, openStore, setUp } from '../../src/core/store.ts';

/** A made-up person. Never put real details in tests. */
export const PERSON = {
  first_name: 'Quillon', last_name: 'Testerby', email: 'quillon.testerby@example.com', city: 'Faketonville', state: 'IL',
  birth_year: '1971', street: '12 Imaginary Way', zip: '00000', phone: '555-0100', past_cities: ['Madeupburg'],
};
export const LISTING = {
  url: 'https://www.fakebroker.test/Quillon-Testerby/p123', shown: 'Quillon Testerby, 55, Faketonville',
  reason: 'Name, age and city agree', match: 'strong' as const,
};

/** Mirrors the real two-form flow, including a ZIP code the recipe does not know about. */
export const RECIPE_YAML = `
id: fakebroker
name: Fake Broker
tier: agent
search_url: https://www.fakebroker.test/
optout_url: https://www.fakebroker.test/optout
allowed_domains: [fakebroker.test]
email_domains: [fakebroker.test]
states: all
processing_days: 3
last_tested: null
steps:
  - { id: request, kind: form, instructions: Send the request, required_fields: [first_name, last_name, email], attestation: You are this person }
  - { id: open_email, kind: email_link, single_use_link: true, instructions: Open the link once }
  - { id: removal_form, kind: form, instructions: Finish the form, required_fields: [street, city, state], optional_fields: [phone, birth_date] }
`;
export const recipes = (): Map<string, Recipe> => {
  const one = parseRecipe(RECIPE_YAML);
  return new Map([[one.id, one], ['otherbroker', { ...one, id: 'otherbroker', name: 'Other Broker' }]]);
};

/** Stands in for the real keychain. A file, so several test programs can share it. */
export function fileKeychain(dir: string): Keychain {
  const path = join(dir, 'test-key');
  return {
    get: async () => (existsSync(path) ? Buffer.from(readFileSync(path, 'utf8'), 'base64') : null),
    set: async (key) => writeFileSync(path, key.toString('base64')),
    delete: async () => rmSync(path, { force: true }),
  };
}

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'zephorget-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export async function world(t: TestContext) {
  const dir = tempDir(t);
  const keychain = fileKeychain(dir);
  await setUp(dir, keychain);
  const time = { now: Date.parse('2026-12-16T12:00:00Z'), pass(days: number) { this.now += days * DAY; } };
  const store = await openStore(dir, keychain, () => new Date(time.now));
  t.after(() => { try { store.close(); } catch { /* already closed */ } });
  const book = recipes();
  const agent = new Agent(store, book);
  const owner = new Owner(store, book);
  owner.saveProfile(PERSON);
  const find = (broker = 'fakebroker', listing = LISTING) => agent.recordSearch(broker, 'listed', [listing])[0]!.listing_id;
  /** Takes an approved listing to "submitted". */
  const submit = (id: string) => {
    agent.getStepDetails(id, 'request');
    agent.recordSubmission(id, 'waiting_for_email', 'Email on its way');
    agent.getStepDetails(id, 'open_email');
    agent.getStepDetails(id, 'removal_form');
    return agent.recordSubmission(id, 'accepted', 'The page confirmed it');
  };
  return { dir, keychain, store, agent, owner, time, find, submit, book };
}

export const refused = (code: string) => (e: unknown) => (e as { code?: string }).code === code;
