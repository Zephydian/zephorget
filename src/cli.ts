#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Agent } from './core/agent.ts';
import { Refusal } from './core/errors.ts';
import { osKeychain } from './core/keychain.ts';
import { loadRecipes } from './core/recipe.ts';
import { defaultDir, openStore, setUp } from './core/store.ts';
import { createServer } from './mcp/server.ts';

const root = new URL('../', import.meta.url);
const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { version: string };
const brokersDir = fileURLToPath(new URL('brokers', root));

async function main(command: string | undefined) {
  switch (command) {
    case 'setup': {
      const result = await setUp(defaultDir(), osKeychain());
      console.error(result === 'created'
        ? 'Zephorget is set up. Your encryption key is in your keychain under "zephorget".'
        : 'Zephorget is already set up. Nothing changed.');
      return;
    }
    case 'mcp': {
      // Only the protocol may use stdout here.
      const recipes = loadRecipes(brokersDir);
      let agent: Promise<Agent> | undefined;
      const connect = () => (agent ??= openStore(defaultDir(), osKeychain()).then((s) => new Agent(s, recipes), (error: unknown) => {
        agent = undefined; // Try again next time, for example after setup.
        throw error;
      }));
      await createServer(connect, version).connect(new StdioServerTransport());
      return;
    }
    default:
      console.error('Usage: zephorget setup | mcp');
      process.exitCode = 1;
  }
}

main(process.argv[2]).catch((error: unknown) => {
  console.error(error instanceof Refusal ? error.message : error);
  process.exitCode = 1;
});
