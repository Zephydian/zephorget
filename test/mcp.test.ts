import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { LISTING, PERSON, world } from './helpers/fixtures.ts';

async function connect(t: TestContext, dir: string) {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('helpers/server.ts', import.meta.url)), dir],
  }));
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    return { error: result.isError === true, text, data: result.isError ? null : JSON.parse(text) };
  };
  return { client, call };
}

test("P2-9 Claude's tools cannot approve anything or touch the profile", async (t) => {
  const { dir } = await world(t);
  const { client } = await connect(t, dir);
  const names = (await client.listTools()).tools.map((x) => x.name).sort();
  assert.deepEqual(names, [
    'get_optout_recipe', 'get_pending_actions', 'get_search_details', 'get_step_details', 'list_brokers',
    'record_check', 'record_search', 'record_submission', 'report_extra_details',
  ]);
});

test('P2-9 the code behind those tools never loads the owner code', () => {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, path] of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) visit(resolve(dirname(file), path!));
  };
  for (const start of ['mcp/server.ts', 'core/agent.ts']) visit(fileURLToPath(new URL(`../src/${start}`, import.meta.url)));
  assert.ok(seen.size > 5);
  assert.ok([...seen].some((f) => f.endsWith('browser/door.ts')), 'it looks at the browser tools too');
  assert.ok(![...seen].some((f) => /(owner|bridge|web\/server)\.ts$/.test(f)), [...seen].join('\n'));
});

test('a fake broker goes from search to Confirmed through the real connection', async (t) => {
  const { dir, owner, store } = await world(t);
  const { call } = await connect(t, dir);
  // This server uses the real clock, so approvals are made with it too.
  Object.defineProperty(store, 'clock', { value: () => new Date() });

  assert.deepEqual((await call('get_pending_actions')).data.to_search, ['fakebroker', 'otherbroker']);
  assert.equal((await call('get_search_details', { broker_id: 'fakebroker' })).data.person.city, PERSON.city);
  const [{ listing_id }] = (await call('record_search', { broker_id: 'fakebroker', outcome: 'listed', listings: [LISTING] })).data;

  const early = await call('get_step_details', { listing_id, step_id: 'request' });
  assert.ok(early.error && early.text.includes('not_approved'));
  assert.ok(!early.text.includes(PERSON.email));

  owner.approve([listing_id]); // Stands in for the click in the dashboard.
  assert.equal((await call('get_pending_actions')).data.approved[0].listing_id, listing_id);
  assert.equal((await call('get_step_details', { listing_id, step_id: 'request' })).data.details.email, PERSON.email);
  assert.equal((await call('record_submission', { listing_id, outcome: 'waiting_for_email', note: 'Sent' })).data.status, 'awaiting_verification');
  assert.deepEqual((await call('get_step_details', { listing_id, step_id: 'open_email' })).data.details, {});
  assert.equal((await call('get_step_details', { listing_id, step_id: 'removal_form' })).data.details.street, PERSON.street);
  assert.equal((await call('record_submission', { listing_id, outcome: 'accepted', note: 'Confirmed' })).data.status, 'submitted');

  assert.ok((await call('record_check', { listing_id, seen: 'removed', note: 'x' })).error, 'Claude cannot choose the status');
  assert.equal((await call('record_check', { listing_id, seen: 'blocked', note: 'Bot check' })).data.status, 'couldnt_check');
  assert.equal((await call('record_check', { listing_id, seen: 'not_listed', note: 'No results' })).data.status, 'removed');
});
