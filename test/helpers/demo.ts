/** A full dashboard with a made-up person and made-up progress. Nothing here touches real sites or your real data. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeCode } from '../../src/chat/claude.ts';
import { Agent } from '../../src/core/agent.ts';
import { Owner } from '../../src/core/owner.ts';
import { parseRecipe, type Recipe } from '../../src/core/recipe.ts';
import { DAY, openStore, setUp } from '../../src/core/store.ts';
import { Reminders } from '../../src/remind/schedule.ts';
import { openInBrowser } from '../../src/web/open.ts';
import { startDashboard, type DashboardOptions } from '../../src/web/server.ts';
import { fileKeychain, PERSON, RECIPE_YAML } from './fixtures.ts';

const NAMES = ['Radaris', 'ThatsThem', 'MyLife', 'Whitepages', 'Spokeo', 'USPhonebook', 'FastPeopleSearch', 'PeopleSearchNow', 'PeopleFinders', 'TruePeopleSearch', 'SearchPeopleFree', 'FamilyTreeNow', 'SmartBackgroundChecks', 'ExampleFinder', 'SocialCatfish'];
export const demoRecipes = (): Map<string, Recipe> => new Map(NAMES.map((name) => {
  const id = name.toLowerCase();
  const yaml = RECIPE_YAML.replaceAll('fakebroker.test', `${id}.example`).replace('id: fakebroker', `id: ${id}`).replace('name: Fake Broker', `name: ${name}`);
  const today = new Date().toISOString().slice(0, 10);
  // Made-up labels, so every kind shows: a few confirmed, a few tested, the rest not tested yet.
  const accepted_on = ['PeopleFinders', 'USPhonebook', 'SearchPeopleFree', 'TruePeopleSearch'].includes(name) ? today : null;
  const confirmed_on = ['PeopleFinders', 'SearchPeopleFree'].includes(name) ? today : null;
  return [id, { ...parseRecipe(yaml), last_tested: today, accepted_on, confirmed_on, link_checked: today, tier: name === 'MyLife' ? 'manual' as const : 'agent' as const, lookup: name === 'SocialCatfish' ? 'none' as const : 'search' as const }];
}));

export async function startDemo(options: { empty?: boolean; env?: 'demo' } & Partial<DashboardOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'zephorget-demo-'));
  const keychain = fileKeychain(dir), recipes = demoRecipes();
  await setUp(dir, keychain);
  if (!options.empty) {
    let now = Date.now() - 5 * DAY;
    const store = await openStore(dir, keychain, () => new Date(now));
    const agent = new Agent(store, recipes), owner = new Owner(store, recipes);
    const { zip: _, ...person } = PERSON;
    owner.saveProfile(person);
    const find = (id: string, match: 'strong' | 'uncertain' = 'strong') => agent.recordSearch(id, 'listed', [{
      url: `https://www.${id}.example/p/123`, match, shown: match === 'strong' ? 'Quillon Testerby, 55, Faketonville' : 'Q Testerby, 48, Faketonville', reason: match === 'strong' ? 'Name, age and city agree' : 'The city matches but the age is different',
    }])[0]!.listing_id;
    const start = (id: string) => { const l = find(id); owner.approve([l]); agent.getStepDetails(l, 'request'); return l; };
    const send = (id: string) => { const l = start(id); agent.recordSubmission(l, 'accepted', 'The page confirmed it'); return l; };
    const gone = ['smartbackgroundchecks', 'familytreenow', 'searchpeoplefree', 'truepeoplesearch', 'peoplefinders'].map(send);
    now += 3.2 * DAY;
    gone.slice(0, 4).forEach((l) => { agent.recordCheck(l, 'not_listed', 'No results'); now += 60_000; });
    send('fastpeoplesearch');
    now += 0.6 * DAY;
    send('peoplesearchnow');
    agent.recordSearch('examplefinder', 'not_listed');
    now = Date.now() - 3 * 3_600_000;
    find('radaris'); find('thatsthem'); find('mylife'); find('whitepages', 'uncertain');
    now += 3_600_000;
    agent.recordSubmission(start('spokeo'), 'user_needed', 'It’s showing a CAPTCHA. Solve it in the open tab, then tell Claude to continue.');
    now += 600_000;
    agent.reportExtraDetails(start('usphonebook'), 'removal_form', ['zip'], 'The form also wants your ZIP code.');
    now += 600_000;
    agent.recordCheck(gone[4]!, 'not_listed', 'No results');
    store.close();
  }
  const fake = fileURLToPath(new URL('fake-claude.ts', import.meta.url));
  const dashboard = await startDashboard({ dir, keychain, recipes, chat: { driver: claudeCode({ command: process.execPath, commandArgs: [fake] }) },
    // The demo and the tests never touch this Mac's real schedule.
    reminders: new Reminders(dir, { agentsDir: join(dir, 'LaunchAgents'), run: async () => {}, platform: 'darwin' }), ...options, onClose: () => { options.onClose?.(); rmSync(dir, { recursive: true, force: true }); } });
  return { ...dashboard, dir, keychain, recipes };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.env.FAKE_CLAUDE_MS ??= '700';
  const demo = await startDemo({ empty: process.argv.includes('--empty'), idleMs: 30 * 60_000 });
  console.log(`Demo with made-up data:\n${demo.url}`);
  if (!process.argv.includes('--quiet')) openInBrowser(demo.url);
}
