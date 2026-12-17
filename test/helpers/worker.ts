import { Agent } from '../../src/core/agent.ts';
import { openStore, setUp } from '../../src/core/store.ts';
import { fileKeychain, LISTING, recipes } from './fixtures.ts';

const [task, dir, arg] = process.argv.slice(2) as [string, string, string];
if (task === 'setup') {
  console.log(await setUp(dir, fileKeychain(dir)));
} else {
  const store = await openStore(dir, fileKeychain(dir), () => new Date('2026-12-16T12:00:00Z'));
  const agent = new Agent(store, recipes());
  if (task === 'write') {
    for (let i = 0; i < 100; i++) agent.recordSearch('fakebroker', 'listed', [{ ...LISTING, url: `https://www.fakebroker.test/${arg}/${i}` }]);
  } else {
    try { agent.getStepDetails(arg, 'request'); console.log('got it'); } catch (e) { console.log((e as { code: string }).code); }
  }
  store.close();
}
