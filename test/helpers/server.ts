import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Agent } from '../../src/core/agent.ts';
import { openStore } from '../../src/core/store.ts';
import { createServer } from '../../src/mcp/server.ts';
import { fileKeychain, recipes } from './fixtures.ts';

/** The real server, with the test keychain and made-up brokers. */
const dir = process.argv[2]!;
let agent: Promise<Agent> | undefined;
const connect = () => (agent ??= openStore(dir, fileKeychain(dir)).then((s) => new Agent(s, recipes())));
await createServer(connect, '0.0.0-test').connect(new StdioServerTransport());
