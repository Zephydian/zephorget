import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Agent } from './core/agent.ts';
import { Refusal } from './core/errors.ts';
import { osKeychain } from './core/keychain.ts';
import { proofFrom, unearned } from './core/proof.ts';
import { loadRecipes } from './core/recipe.ts';
import { defaultDir, openStore, setUp } from './core/store.ts';
import { createServer } from './mcp/server.ts';
import { openInBrowser } from './web/open.ts';
import { startDashboard } from './web/server.ts';

const root = new URL('../', import.meta.url);
const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { version: string };
const brokersDir = fileURLToPath(new URL('brokers', root));

/** Another data folder (ZEPHORGET_HOME) gets its own key, so deleting one install never locks the other out. */
const keyName = () => (process.env.ZEPHORGET_HOME ? `zephorget-${createHash('sha256').update(defaultDir()).digest('hex').slice(0, 8)}` : 'zephorget');
const keychain = () => osKeychain(keyName());

async function main(command: string | undefined) {
  switch (command) {
    case 'setup': {
      const result = await setUp(defaultDir(), keychain());
      console.error(result === 'created'
        ? `Zephorget is set up. Your encryption key is in your keychain under "${keyName()}".`
        : 'Zephorget is already set up. Nothing changed.');
      return;
    }
    case 'mcp': {
      // Only the protocol may use stdout here.
      const recipes = loadRecipes(brokersDir);
      let agent: Promise<Agent> | undefined;
      const connect = () => (agent ??= openStore(defaultDir(), keychain()).then((s) => new Agent(s, recipes), (error: unknown) => {
        agent = undefined; // Try again next time, for example after setup.
        throw error;
      }));
      await createServer(connect, version).connect(new StdioServerTransport());
      return;
    }
    case 'proof': {
      // Site names and dates only, so it is safe to share with the maintainer. Needs no key.
      // Extra folders after --check are other installs, such as a tester's, and their records count too.
      const check = process.argv[3] === '--check';
      const folders = [defaultDir(), ...(check ? process.argv.slice(4) : [])];
      const proof = new Map<string, { accepted_on: string | null; confirmed_on: string | null }>();
      const earliest = (a: string | null, b: string | null) => [a, b].filter((d): d is string => !!d).sort()[0] ?? null;
      for (const folder of folders) {
        const file = join(folder, 'zephorget.db');
        if (!existsSync(file)) throw new Refusal('not_set_up', `Zephorget has no data in ${folder}.`);
        const db = new DatabaseSync(file, { readOnly: true });
        for (const [id, p] of proofFrom(db)) {
          const had = proof.get(id);
          proof.set(id, { accepted_on: earliest(had?.accepted_on ?? null, p.accepted_on), confirmed_on: earliest(had?.confirmed_on ?? null, p.confirmed_on) });
        }
        db.close();
      }
      for (const [id, p] of [...proof].sort()) {
        if (p.accepted_on) console.log(`${id}: accepted ${p.accepted_on}${p.confirmed_on ? `, confirmed ${p.confirmed_on}` : ''}`);
      }
      if (check) {
        const problems = unearned(loadRecipes(brokersDir).values(), proof);
        for (const line of problems) console.error(`Unearned: ${line}`);
        if (problems.length) process.exitCode = 1;
        else console.error('Every Tested and Confirmed label is backed by the record.');
      }
      return;
    }
    case undefined: {
      await setUp(defaultDir(), keychain());
      const dashboard = await startDashboard({ dir: defaultDir(), keychain: keychain(), recipes: loadRecipes(brokersDir) });
      console.error(`Zephorget is open in your browser. It stops by itself when you close it.\nIf nothing opened, use this private link:\n${dashboard.url}`);
      openInBrowser(dashboard.url);
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void dashboard.close().then(() => process.exit()));
      return;
    }
    default:
      console.error('Usage: zephorget            open the dashboard\n       zephorget setup      create the encryption key\n       zephorget mcp        connect to Claude\n       zephorget proof      list sites that accepted an opt-out, by date\n       zephorget proof --check [folder...]   check every label against the record');
      process.exitCode = 1;
  }
}

main(process.argv[2]).catch((error: unknown) => {
  console.error(error instanceof Refusal ? error.message : error);
  process.exitCode = 1;
});
