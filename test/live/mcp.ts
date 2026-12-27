import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { throughDoor } from '../../src/browser/door.ts';
import { Agent } from '../../src/core/agent.ts';
import { openStore } from '../../src/core/store.ts';
import { createServer } from '../../src/mcp/server.ts';
import { fileKeychain } from '../helpers/fixtures.ts';

const dir = process.env.LIVE_DIR!;
const recipe = JSON.parse(process.env.LIVE_RECIPE!);
const clock = () => new Date(Date.now() + Number(process.env.LIVE_DAYS ?? 0) * 86_400_000);
await createServer(async () => new Agent(await openStore(dir, fileKeychain(dir), clock), new Map([[recipe.id, recipe]])), '0', process.env.ZEPHORGET_BROWSER ? throughDoor(dir, process.env.ZEPHORGET_BROWSER) : undefined).connect(new StdioServerTransport());
