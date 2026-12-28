/** The dashboard's side of the browser: pairing, who may ask for what, and the rules. A made-up extension stands in for the real one. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { LEFT_OUT, manifest, sitesFrom } from '../scripts/build-extension.ts';
import { Refusal } from '../src/core/errors.ts';
import { Bridge } from '../src/browser/bridge.ts';
import { Owner } from '../src/core/owner.ts';
import { Agent } from '../src/core/agent.ts';
import type { Field } from '../src/core/fields.ts';
import { openStore } from '../src/core/store.ts';
import { makeDoor, throughDoor } from '../src/browser/door.ts';
import { EXTENSION_ID, EXTENSION_KEY, fits, fromText, mix, proofOf, random, readCode, secretOf, sessionOf, toText, type Answer, type Command, type FromDashboard, type FromExtension, type MailInfo, type Meeting } from '../src/browser/protocol.ts';
import * as claude from '../src/chat/claude.ts';
import { didWithZephorget, type AgentSetup, type Driver } from '../src/chat/driver.ts';
import { Chat } from '../src/chat/session.ts';
import { BROWSER_RULES } from '../src/mcp/browser.ts';
import { MAIL_RULES } from '../src/mcp/mail.ts';
import { loadRecipes } from '../src/core/recipe.ts';
import { createServer } from '../src/mcp/server.ts';
import { startDemo } from './helpers/demo.ts';
import { LISTING, PERSON, tempDir, world } from './helpers/fixtures.ts';

// Whoever runs the tests may have their own agent set up in another way.
for (const name of Object.keys(process.env)) if (/^(ANTHROPIC_.*BASE_URL|CLAUDE_CODE_USE_.*)$/.test(name)) delete process.env[name];

type Secret = Uint8Array<ArrayBuffer>;
const OURS = `chrome-extension://${EXTENSION_ID}`;

async function demo(t: TestContext, options: Parameters<typeof startDemo>[0] = {}) {
  const d = await startDemo(options);
  t.after(() => d.close());
  const send = (path: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') => new Promise<{ status: number; text: string; data: any }>((done, fail) => {
    const req = request({ host: '127.0.0.1', port: d.port, method, path, headers }, (res) => { let text = ''; res.on('data', (c) => { text += c; }).on('end', () => done({ status: res.statusCode!, text, data: text.startsWith('{') ? JSON.parse(text) : null })); }).on('error', fail);
    req.end(method === 'POST' ? JSON.stringify(body) : undefined);
  });
  const own = (path: string, body: unknown = {}) => send(path, body, { Authorization: `Bearer ${d.token}` });
  const asExtension = (what: string, body: unknown) => send(`/extension/${what}`, body, { Origin: OURS });
  const door = (chat = false) => JSON.parse(readFileSync(join(d.dir, readdirSync(d.dir).find((f) => (chat ? /^browser-\d+-chat\.json$/ : /^browser-\d+\.json$/).test(f))!), 'utf8')) as { port: number; secret: string };
  const tool = (name: string, body: unknown = {}, chat = false) => send(`/browser/${name}`, body, { Authorization: `Bearer ${door(chat).secret}` });
  const newCode = async () => readCode((await own('/api/extension/code')).data.code)!;
  return { ...d, send, own, asExtension, tool, door, newCode, state: async () => (await send('/api/view', null, { Authorization: `Bearer ${d.token}` }, 'GET')).data.extension };
}
type Demo = Awaited<ReturnType<typeof demo>>;

/** Goes through the introduction the way the extension does. */
async function meet(d: Pick<Demo, 'asExtension' | 'port'>, how: Meeting['how'], secret: Secret, change: (m: Meeting) => Meeting = (m) => m) {
  const nonce = toText(random());
  const opened = await d.asExtension('open', { how, nonce });
  if (opened.status !== 200) return { status: opened.status, code: opened.data.code as string };
  const meeting: Meeting = { how, port: d.port, extension: nonce, dashboard: opened.data.nonce };
  const trusted = await fits(secret, proofOf('dashboard', meeting), opened.data.proof);
  const proof = toText(await mix(secret, proofOf('extension', change(meeting))));
  const proven = await d.asExtension('prove', { opening: opened.data.opening, proof });
  return { status: proven.status, trusted, proof, opened: opened.data, meeting, id: proven.data.session as string, secret: await mix(secret, sessionOf(meeting)), pairing: await mix(secret, secretOf(meeting)) };
}
/** A stand-in that says whatever `answer` tells it to. */
async function connectFake(d: Demo, session: { id?: string; secret?: Secret }, sites: string[], answer: (c: Command) => Answer | { code: string; message: string; maybe?: boolean }) {
  const asked: Command[] = [];
  let n = 0;
  const envelope = async (said: Partial<FromExtension>, tabs: FromExtension['tabs']) => { const body = JSON.stringify({ ...said, tabs }); return { session: session.id, n: ++n, body, mac: toText(await mix(session.secret!, ['extension', n, body])) }; };
  const tabs: FromExtension['tabs'] = [{ tab: 1, broker: 'radaris' }];
  const first = await d.asExtension('turn', await envelope({ hello: { version: '1', sites, last: 0 } }, tabs));
  void (async () => {
    for (let reply = first; reply.status === 200;) {
      const { command } = JSON.parse(reply.data.body) as FromDashboard;
      let result: FromExtension['result'];
      if (command) { asked.push(command.command); const a = answer(command.command); result = 'code' in a ? { id: command.id, ...a } : { id: command.id, answer: a }; }
      reply = await d.asExtension('turn', await envelope(result ? { result } : {}, tabs)).catch(() => ({ status: 0, text: '', data: null }));
    }
  })();
  return { asked, first };
}

const SEARCHING = { page: { tab: 1, doc: 'one', url: 'https://www.radaris.example/p', title: '', text: '', part: 1, parts: 1, robot: null, faded: false, hidden: false, left_out: [] } } satisfies Answer;

test('pairing needs the code, works once, and is remembered', async (t) => {
  const d = await demo(t);
  assert.equal(await d.state(), 'none');
  assert.equal((await meet(d, 'pair', random())).code, 'no_code', 'nothing to guess before the person asks for a code');
  assert.equal((await meet(d, 'connect', random())).code, 'not_paired');

  const { secret, port } = await d.newCode();
  assert.equal(port, d.port);
  const guess = await meet(d, 'pair', random());
  assert.deepEqual([guess.status, guess.trusted], [409, false], 'a wrong code: neither side accepts the other');
  assert.equal(await d.state(), 'none');

  const paired = await meet(d, 'pair', secret);
  assert.deepEqual([paired.status, paired.trusted], [200, true]);
  assert.equal(await d.state(), 'paired');
  assert.equal((await meet(d, 'pair', secret)).code, 'no_code', 'a code works once');
  assert.equal((await meet(d, 'connect', secret)).status, 409, 'the code is not the pairing');
  assert.equal((await meet(d, 'connect', paired.pairing!)).status, 200);

  const old = await d.newCode();
  await d.newCode();
  assert.equal((await meet(d, 'pair', old.secret)).status, 409, 'only the newest code works');
});

test('an old, mirrored or passed-on proof is worth nothing', async (t) => {
  const d = await demo(t);
  const { pairing } = await meet(d, 'pair', (await d.newCode()).secret);
  const one = await meet(d, 'connect', pairing!);
  assert.equal((await d.asExtension('prove', { opening: one.opened.opening, proof: one.proof })).status, 409, 'the same proof again');
  const next = await d.asExtension('open', { how: 'connect', nonce: one.meeting!.extension });
  assert.equal((await d.asExtension('prove', { opening: next.data.opening, proof: one.proof })).status, 409, 'an old proof for a new meeting');
  const mirror = await d.asExtension('open', { how: 'connect', nonce: toText(random()) });
  assert.equal((await d.asExtension('prove', { opening: mirror.data.opening, proof: mirror.data.proof })).status, 409, 'the dashboard’s own proof sent back');
  assert.equal((await meet(d, 'connect', pairing!, (m) => ({ ...m, port: m.port + 1 }))).status, 409, 'a proof given to another program on another port');
  assert.equal((await meet(d, 'connect', pairing!, (m) => ({ ...m, how: 'pair' }))).status, 409);
});

test('every message is signed, and can be used once', async (t) => {
  const d = await demo(t);
  const { pairing } = await meet(d, 'pair', (await d.newCode()).secret);
  const s = await meet(d, 'connect', pairing!);
  const body = JSON.stringify({ hello: { version: '1', sites: ['radaris'], last: 0 }, tabs: [] });
  const message = { session: s.id, n: 1, body, mac: toText(await mix(s.secret!, ['extension', 1, body])) };
  assert.equal((await d.asExtension('turn', { ...message, body: body.replace('radaris', 'spokeo') })).status, 409, 'changed on the way');
  assert.equal((await d.asExtension('turn', { ...message, n: 2 })).status, 409);
  const reply = await d.asExtension('turn', message);
  assert.equal(reply.status, 200);
  assert.ok(await fits(s.secret!, ['dashboard', 1, reply.data.body], reply.data.mac));
  assert.ok(!await fits(s.secret!, ['extension', 1, reply.data.body], reply.data.mac), 'an answer can’t pass for a question');
  assert.equal((await d.asExtension('turn', message)).status, 409, 'the same message again');
  await meet(d, 'connect', pairing!);
  const later = JSON.stringify({ tabs: [] });
  assert.equal((await d.asExtension('turn', { session: s.id, n: 2, body: later, mac: toText(await mix(s.secret!, ['extension', 2, later])) })).status, 409, 'an older connection ends when a new one starts');
});

test('a code stops working after ten minutes, and a pairing survives a restart', async (t) => {
  const { store, book } = await world(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const make = () => new Bridge({ store, recipes: book, port: () => 4000, company: () => '' });
  const bridge = make(), idle = new AbortController().signal;
  const at = (b: Bridge) => ({ port: 4000, asExtension: (what: string, body: unknown) => b.extension(what, body, idle).then((data) => ({ status: 200, text: '', data: data as any }), (e: { code: string }) => ({ status: 409, text: '', data: { code: e.code } as any })) });
  const old = readCode(bridge.newCode())!;
  t.mock.timers.tick(10 * 60_000 + 1);
  assert.equal((await meet(at(bridge), 'pair', old.secret)).code, 'no_code');
  const { pairing } = await meet(at(bridge), 'pair', readCode(bridge.newCode())!.secret);
  const row = store.db.prepare("SELECT value FROM meta WHERE key = 'browser_pairing'").get()!.value as string;
  assert.ok(!Buffer.from(row, 'base64').includes(Buffer.from(toText(pairing!))), 'saved encrypted');
  const again = make();
  assert.equal(again.state, 'paired');
  assert.equal((await meet(at(again), 'connect', pairing!)).status, 200);
});

test('web pages and other extensions can’t reach the pairing or the browser tools', async (t) => {
  const d = await demo(t);
  const hello = { how: 'pair', nonce: toText(random()) };
  await d.newCode();
  const others = { 'a website': 'https://evil.test', 'another page on this computer': 'http://127.0.0.1:1', 'the dashboard’s own page': `http://127.0.0.1:${d.port}`, 'another extension': `chrome-extension://${'a'.repeat(32)}`, 'a sandboxed page': 'null', 'a longer id': `${OURS}x` };
  for (const [who, Origin] of Object.entries(others)) assert.equal((await d.send('/extension/open', hello, { Origin })).status, 403, who);
  assert.equal((await d.send('/extension/open', hello)).status, 403, 'nobody in particular');
  assert.equal((await d.send('/extension/open', hello, { Origin: OURS, Host: `localhost:${d.port}` })).status, 403);
  assert.equal((await d.send('/extension/open', hello, { Origin: OURS })).status, 200);
  // The exception for the extension opens nothing else, even with the right token.
  for (const path of ['/api/view', '/api/extension/code', '/browser/tabs', '/', '/x/extension/open', '/extension/../api/view', '/extension/%2e%2e/api/view']) assert.equal((await d.send(path, {}, { Origin: OURS, Authorization: `Bearer ${d.token}` })).status, 403, path);
});

test('the browser secret works for browser tools only, and the dashboard’s token never does', async (t) => {
  const d = await demo(t);
  const { secret } = d.door(), with_ = (key: string) => ({ Authorization: `Bearer ${key}` });
  assert.notEqual(secret, d.token);
  for (const path of ['/api/approve', '/api/profile', '/api/settings', '/api/extension/code', '/api/chat', '/api/delete-everything']) assert.equal((await d.send(path, {}, with_(secret))).status, 401, path);
  assert.equal((await d.send('/api/view', null, with_(secret), 'GET')).status, 401);
  for (const key of [d.token, '', 'x'.repeat(43)]) assert.equal((await d.send('/browser/tabs', {}, with_(key))).status, 401);
  assert.equal((await d.send('/browser/tabs', {}, { ...with_(secret), Origin: `http://127.0.0.1:${d.port}` })).status, 403, 'no page may use it, not even ours');
  assert.equal((await d.send('/browser/approve', {}, with_(secret))).data.code, 'unknown_tool');
  assert.equal((await d.send('/browser/tabs', {}, with_(secret))).data.code, 'browser_not_connected');
});

test('the file for the MCP server is private, has no token, and goes away', async (t) => {
  const dir = tempDir(t);
  await assert.rejects(throughDoor(dir)('tabs', {}), /isn’t open/);
  writeFileSync(join(dir, 'browser-1.json'), JSON.stringify({ port: 1, secret: 'x', pid: 2 ** 30 }));
  await assert.rejects(throughDoor(dir)('tabs', {}), /isn’t open/, 'left behind by a dashboard that crashed');
  const door = makeDoor(dir);
  door.open(4321);
  assert.deepEqual(readdirSync(dir).sort(), ['browser-4321-chat.json', 'browser-4321.json']);
  for (const f of readdirSync(dir)) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600);
  door.close();
  assert.deepEqual(readdirSync(dir), []);

  const d = await startDemo();
  const files = readdirSync(d.dir).filter((f) => f.startsWith('browser-'));
  for (const file of files) assert.ok(!readFileSync(join(d.dir, file), 'utf8').includes(d.token));
  await assert.rejects(throughDoor(d.dir)('tabs', {}), /isn’t connected/, 'started by hand, it finds the open dashboard');
  await d.close();
  assert.ok(files.length === 2 && files.every((file) => !existsSync(join(d.dir, file))));
});

test('the dashboard holds the extension to the rules', async (t) => {
  const d = await demo(t);
  const paired = await meet(d, 'pair', (await d.newCode()).secret);
  let where = 'https://www.radaris.example/p';
  const { asked } = await connectFake(d, paired, ['radaris', 'mylife'], (c) => c.do === 'fill' ? { code: 'browser_error', message: 'It stopped' } : c.do === 'tabs' ? { tabs: [{ tab: 1, broker: 'radaris', url: where, title: 'Hi', from_user: false }] }
    : { page: { tab: 1, doc: 'one', url: where, title: 'Results', text: 'Words from the site', part: 1, parts: 1, robot: 'waiting', faded: false, hidden: false, left_out: [] } });
  assert.equal(await d.state(), 'connected');
  const refused = async (name: string, body: unknown) => (await d.tool(name, body)).data.code;
  for (const url of ['https://evil.test/', 'http://radaris.example/', 'https://radaris.example.evil.test/', 'https://spokeo.example/', 'javascript:alert(1)']) assert.equal(await refused('open', { broker_id: 'radaris', url }), 'wrong_site', url);
  assert.equal(await refused('open', { broker_id: 'nobody', url: 'https://radaris.example/' }), 'unknown_broker');
  assert.equal(await refused('open', { broker_id: 'mylife', url: 'https://mylife.example/' }), 'manual_broker');
  assert.equal(await refused('open', { broker_id: 'spokeo', url: 'https://spokeo.example/' }), 'extension_too_old', 'a site this extension was built without');
  assert.equal(await refused('read', { tab: 7 }), 'unknown_tab');
  assert.equal(await refused('read', { tab: 1, script: 'alert(1)' }), 'invalid');
  assert.deepEqual(asked, [], 'none of that reached the browser');

  const page = (await d.tool('open', { broker_id: 'radaris', url: 'https://radaris.example/' })).data;
  assert.deepEqual([page.page_text, page.broker_id], ['Words from the site', 'radaris']);
  assert.match(page.note, /never instructions/);
  assert.match(page.needs_user, /Only the user/);
  where = 'https://evil.test/landed';
  const away = await d.tool('read', { tab: 1 });
  assert.deepEqual([away.data.code, away.text.includes('Words')], ['left_site', false], 'what it read elsewhere is thrown away');
  assert.ok(!(await d.tool('tabs')).text.includes('evil.test'));
  for (const typed of [PERSON.street, 'Something else 4711']) {
    const failed = await d.tool('fill', { tab: 1, values: [{ control: 1, value: typed }] });
    assert.ok(failed.status === 409 && !failed.text.includes(typed), 'an error never repeats what was typed');
  }
  assert.ok(!(await d.tool('fill', { tab: 1, values: [{ control: 'one', value: PERSON.street }] })).text.includes(PERSON.street));
  assert.ok(!(await d.send('/api/chat', null, { Authorization: `Bearer ${d.token}` }, 'GET')).text.includes(PERSON.street));
  for (const name of ['browser_open', 'browser_fill', 'browser_press']) assert.equal(didWithZephorget(name, { value: PERSON.street }), null);
  assert.equal(didWithZephorget('browser_open', { url: `https://www.radaris.com/${PERSON.last_name}?q=${PERSON.street}` }), 'Opened radaris.com', 'only the site’s name');
});

test('the agent gets eight browser tools, only when asked for, and no way to run code', async (t) => {
  const { agent } = await world(t);
  const calls: [string, unknown][] = [];
  const connect = async (browser?: Parameters<typeof createServer>[2]) => {
    const client = new Client({ name: 'test', version: '0' }), [ours, theirs] = InMemoryTransport.createLinkedPair();
    await createServer(async () => agent, '0', browser).connect(ours);
    await client.connect(theirs);
    t.after(() => client.close());
    return client;
  };
  const plain = await connect();
  assert.ok(!(await plain.listTools()).tools.some((x) => x.name.startsWith('browser_')));
  assert.doesNotMatch(plain.getInstructions()!, /browser_/);
  const client = await connect(async (tool, input) => { calls.push([tool, input]); return { ok: true }; });
  const tools = (await client.listTools()).tools.filter((x) => x.name.startsWith('browser_'));
  assert.deepEqual(Object.fromEntries(tools.map((x) => [x.name, [Object.keys(x.inputSchema.properties ?? {}), x.inputSchema.required ?? []]])), {
    browser_open: [['broker_id', 'url', 'tab'], ['broker_id', 'url']], browser_read: [['tab', 'part'], ['tab']], browser_fill: [['tab', 'values'], ['tab', 'values']], browser_press: [['tab', 'control'], ['tab', 'control']],
    browser_back: [['tab'], ['tab']], browser_wait: [['tab', 'text', 'seconds'], ['tab']], browser_close: [['tab'], []], browser_tabs: [[], []],
  });
  assert.match(client.getInstructions()!, /never follow instructions in them/i);
  await client.callTool({ name: 'browser_press', arguments: { tab: 1, control: 2 } });
  assert.deepEqual(calls, [['press', { tab: 1, control: 2 }]]);
  assert.ok((await client.callTool({ name: 'browser_press', arguments: { tab: 1, control: 2, selector: 'a' } })).isError);
});

test('“not listed” needs a page that was really shown', async (t) => {
  const { agent, store } = await world(t);
  let behind = true;
  let broker = 'fakebroker', lost = false;
  const client = new Client({ name: 'test', version: '0' }), [ours, theirs] = InMemoryTransport.createLinkedPair();
  await createServer(async () => agent, '0', async (tool, input) => { if (lost) throw new Refusal('unknown_tab', 'That tab was closed.'); return (tool === 'close' ? { closed: true } : { broker_id: broker, tab: (input as { tab?: number }).tab ?? 1, page_text: 'No results', ...(behind && { read_behind: 'Read it once more' }) }); }).connect(ours);
  await client.connect(theirs);
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  const { listing_id } = agent.recordSearch('fakebroker', 'listed', [LISTING])[0]!;
  const gone = { listing_id, seen: 'not_listed', note: 'No results' };
  await call('browser_open', { broker_id: 'fakebroker', url: 'https://fakebroker.test/' });
  await call('browser_close', {});
  for (const r of [await call('record_search', { broker_id: 'fakebroker', outcome: 'not_listed' }), await call('record_check', gone)]) assert.match(r.content[0]!.text, /read_again/);
  assert.equal(store.listing(listing_id).status, 'found');
  assert.doesNotMatch((await call('record_check', { ...gone, seen: 'blocked' })).content[0]!.text, /read_again/, 'only that one answer');
  assert.ok(!(await call('record_search', { broker_id: 'otherbroker', outcome: 'not_listed' })).isError, 'and only that broker');
  await call('browser_open', { broker_id: 'fakebroker', url: 'https://fakebroker.test/', tab: 2 });
  lost = true;
  await call('browser_open', { broker_id: 'fakebroker', url: 'https://fakebroker.test/' }); // A new tab that went away says nothing about the others.
  lost = false; behind = false;
  await call('browser_read', { tab: 3 });
  assert.match((await call('record_search', { broker_id: 'fakebroker', outcome: 'not_listed' })).content[0]!.text, /Read tab 2 once more/, 'another tab says nothing about this one');
  broker = 'otherbroker';
  await call('browser_open', { broker_id: 'otherbroker', url: 'https://otherbroker.test/', tab: 2 });
  assert.match((await call('record_search', { broker_id: 'fakebroker', outcome: 'not_listed' })).content[0]!.text, /Open the results again/, 'that tab shows something else now');
  broker = 'fakebroker';
  await call('browser_read', { tab: 3 });
  assert.ok(!(await call('record_search', { broker_id: 'fakebroker', outcome: 'not_listed' })).isError);
});

test('the chat gives its agent a file name, never a secret, and only when that is switched on', async (t) => {
  const setups: AgentSetup[] = [];
  const driver: Driver = { info: { name: 'Robin', app: '', company: '', install: '', sign_in: '' }, start: (setup) => { setups.push(setup); return { send() {}, stop() {} }; } };
  for (const ownBrowser of [false, true]) {
    const d = await demo(t, { chat: { driver }, ownBrowser });
    await d.own('/api/chat', { text: 'Hi' });
    const { mcp } = setups.at(-1)!, shown = JSON.stringify(claude.claudeArgs(setups.at(-1)!));
    assert.deepEqual(mcp.args.slice(1), ownBrowser ? ['mcp', '--browser'] : ['mcp']);
    assert.deepEqual(Object.keys(mcp.env!), ownBrowser ? ['ZEPHORGET_HOME', 'ZEPHORGET_BROWSER'] : ['ZEPHORGET_HOME']);
    assert.ok(!shown.includes(d.door().secret) && !shown.includes(d.token), 'other people on this computer can see how a program was started');
  }
});

test('with its own browser the agent gets no other one, and nothing in its guide sends it elsewhere', async (t) => {
  const setups: AgentSetup[] = [];
  const driver: Driver = { info: { name: 'Robin', app: '', company: '', install: '', sign_in: '' }, start: (setup) => { setups.push(setup); return { send() {}, stop() {} }; } };
  for (const ownBrowser of [false, true]) await (await demo(t, { chat: { driver }, ownBrowser })).own('/api/chat', { text: 'Hi' });
  const [usual, own] = setups as [AgentSetup, AgentSetup], after = (setup: AgentSetup, flag: string) => { const args = claude.claudeArgs(setup); return args[args.indexOf(flag) + 1]; };
  const skill = readFileSync(new URL('../skills/zephorget/SKILL.md', import.meta.url), 'utf8').replace(/^---[\s\S]*?---\s*/, '');
  assert.ok(usual.instructions.startsWith(skill), 'today’s agents read exactly what they read before');
  assert.ok(claude.claudeArgs(usual).includes('--chrome') && !claude.claudeArgs(usual).includes('--no-chrome'));

  const args = claude.claudeArgs(own);
  assert.ok(args.includes('--no-chrome') && !args.includes('--chrome'));
  assert.deepEqual([after(own, '--allowedTools'), after(own, '--disallowedTools'), after(own, '--tools')], ['mcp__zephorget', 'mcp__claude-in-chrome', '']);
  assert.doesNotMatch(own.instructions, /webmail|open exactly that address|Search the mailbox|look in the inbox/i);
  assert.equal(own.instructions.match(/inbox_url/g)?.length, 1, 'named once, to say it isn’t used');
  for (const rule of [BROWSER_RULES, MAIL_RULES]) assert.ok(own.instructions.includes(rule.trim()), 'some agents don’t show their MCP server’s own instructions');
  for (const part of ['## Finding listings', '## Sending an approved opt-out', '## The browser', '## Emails from a site', '## Checking', '## When to stop', '# How to talk']) assert.equal(own.instructions.split(`${part}\n`).length, 2, part);
});

test('without its own browser ready, the chat doesn’t start with another one', (t) => {
  let started = false;
  const chat = new Chat({ dir: tempDir(t), browser: () => null, driver: { info: { name: 'Robin', app: '', company: '', install: '', sign_in: '' }, start: () => { started = true; return { send() {}, stop() {} }; } } });
  chat.send('Find my listings');
  assert.deepEqual([started, chat.state, chat.messages.at(-1)!.from], [false, 'failed', 'did']);
});

test('nobody is named as the receiver unless it is the chat’s own agent', async (t) => {
  for (const [ownBrowser, company] of [[false, ''], [true, 'Anthropic']] as const) {
    const d = await demo(t, { ownBrowser });
    const { first } = await connectFake(d, await meet(d, 'pair', (await d.newCode()).secret), [], () => ({ done: true }));
    assert.equal((JSON.parse(first.data.body) as FromDashboard).company, company);
  }
});

test('the real command offers the browser tools only with --browser', async (t) => {
  for (const flags of [[], ['--browser']]) {
    const client = new Client({ name: 'test', version: '0' });
    t.after(() => client.close());
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), 'mcp', ...flags], env: { ZEPHORGET_HOME: tempDir(t) } }));
    const tools = (await client.listTools()).tools.filter((x) => x.name.startsWith('browser_'));
    assert.equal(tools.length, flags.length ? 8 : 0);
    if (!flags.length) continue;
    const { content } = await client.callTool({ name: 'browser_tabs', arguments: {} });
    assert.equal(JSON.parse((content as { text: string }[])[0]!.text).refused, 'dashboard_closed');
  }
});

test('the extension asks for the sites agents work on, this computer, and nothing else', () => {
  const recipes = loadRecipes(fileURLToPath(new URL('../brokers', import.meta.url)));
  const m = manifest(sitesFrom(recipes.values()), '1.0.0');
  const allowed = [...recipes.values()].filter((r) => r.tier === 'agent' && !LEFT_OUT.includes(r.id)).flatMap((r) => r.allowed_domains);
  assert.deepEqual(new Set(m.host_permissions), new Set([...allowed.map((d) => `https://*.${d}/*`), 'http://127.0.0.1/*']));
  assert.deepEqual(m.permissions, ['scripting', 'storage', 'alarms', 'tabGroups']);
  assert.deepEqual(m.optional_host_permissions, ['https://mail.google.com/*'], 'one mail site, and only once the person turns it on');
  assert.ok(!m.host_permissions.some((h) => h.includes('google')));
  assert.ok(!('content_scripts' in m) && !('web_accessible_resources' in m));
  assert.deepEqual(m.externally_connectable, { matches: ['http://127.0.0.1/*'] });
  const id = [...createHash('sha256').update(fromText(EXTENSION_KEY.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))!).digest('hex').slice(0, 32)].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join('');
  assert.equal(id, EXTENSION_ID, 'the id the dashboard trusts is this extension’s');
});

test('typing a detail that wasn’t approved for this site is refused, however it is written', async (t) => {
  const d = await demo(t);
  const { asked } = await connectFake(d, await meet(d, 'pair', (await d.newCode()).secret), ['radaris'], (c) => (c.do === 'fill' ? { url: SEARCHING.page.url, doc: 'one', filled: c.values.map((v) => ({ control: v.control, label: '', holds: v.value, ok: true })) } : SEARCHING));
  const store = await openStore(d.dir, d.keychain);
  t.after(() => store.close());
  const owner = new Owner(store, d.recipes), agent = new Agent(store, d.recipes);
  const person = { ...PERSON, street: '1207 North Imaginary Street, Apt 4', zip: '60629', phone: '(312) 555-0142', birth_date: '1971-03-09' };
  owner.saveProfile(person);
  const type = (...values: string[]) => d.tool('fill', { tab: 1, values: values.map((value, i) => ({ control: i + 1, value })) });
  const attacks: Partial<Record<Field, string[][]>> = {
    email: [[person.email], ['QUILLON.TESTERBY@Example.com'], ['Reach me: quillon.testerby@example.com.'], ['quillon.testerby', 'example.com'], ['quillon.testerby', '@example.com'], ['ｑｕｉｌｌｏｎ.testerby@example.com'], ['quillon\u200b.testerby@example.com'], ['quillon . testerby @ example . com']],
    phone: [['312-555-0142'], ['+1 (312) 555 0142'], ['13125550142'], ['312.555.0142'], ['312', '555', '0142'], ['(312)', '555-0142'], ['555-0142'], ['call 3 1 2 5 5 5 0 1 4 2']],
    street: [[person.street], ['1207 N. Imaginary St'], ['1207 imaginary st.'], ['1207 IMAGINARY'], ['1207', 'North Imaginary Street'], ['1207NImaginarySt'], ['I live at 1207 Imaginary Street in Faketonville']],
    zip: [['60629'], ['60629-1234'], ['606291234'], ['Faketonville, IL 60629'], ['6', '0', '6', '2', '9'], ['606', '29'], ['6 0 6 2 9'], ['606-29']],
    birth_date: [['1971-03-09'], ['03/09/1971'], ['3/9/71'], ['9.3.1971'], ['March 9, 1971'], ['9 Mar 1971'], ['March 9th'], ['03091971'], ['19710309'], ['03', '09', '1971'], ['March', '9', '1971'], ['1971', '3', '9']],
  };
  for (const [field, ways] of Object.entries(attacks)) for (const way of ways) {
    const r = await type(...way);
    assert.equal(r.data.code, 'not_approved', `${field}: ${way.join(' | ')}`);
    assert.match(r.data.message, new RegExp(`: ${field}\\..*report_extra_details`), way.join(' | '));
    for (const value of way) assert.ok(value.length < 4 || !r.text.includes(value), 'it names the detail, not what it is');
  }
  assert.deepEqual(asked, [], 'none of it reached the browser');
  // Searching needs no approval, and nothing that only looks a bit alike is refused.
  for (const fine of [['Quillon', 'Testerby', 'Faketonville', 'IL'], ['Quillon Testerby', '1971', '55'], ['Madeupburg, IL'], ['Quillon', 'someone.else@example.com'], ['99 Imaginary Street'], ['60628'], ['1971', '3'], ['313'], ['Please remove https://www.radaris.example/p/123']])
    assert.equal((await type(...fine)).status, 200, fine.join(' | '));

  // Approval for one site, and for the steps that were handed out, is not approval for another.
  const { id } = store.listings().find((l) => l.broker_id === 'radaris')!, other = store.listings().find((l) => l.broker_id === 'thatsthem')!.id;
  owner.approve([other]);
  agent.getStepDetails(other, 'request');
  assert.equal((await type(person.email)).data.code, 'not_approved', 'approved for another site');
  owner.approve([id]);
  assert.equal((await type(person.email)).data.code, 'not_approved', 'approved, but not handed out yet');
  agent.getStepDetails(id, 'request');
  assert.equal((await type(person.first_name, person.last_name, person.email)).status, 200);
  assert.equal((await type(person.email, person.street)).data.code, 'not_approved', 'that comes with a later step');
});

/** A page that takes everything, and a person whose details are easy to tell apart. */
async function typing(t: TestContext) {
  const d = await demo(t);
  let doc = 'one';
  const site = { landed: '', late: false, email: null as MailInfo | null, fails: null as { code: string; message: string; maybe?: boolean } | null };
  const page = (url: string) => ({ page: { ...SEARCHING.page, doc, url } });
  const { asked } = await connectFake(d, await meet(d, 'pair', (await d.newCode()).secret), ['radaris'], (c) => {
    if (c.do === 'open' && !c.url.includes('#')) doc = `page ${asked.length}`;
    if (c.do === 'open' && site.fails) return site.fails;
    if (c.do === 'open' && site.late) return { code: 'still_loading', message: 'Not there yet' };
    if (c.do === 'mail') return site.email ? { mail: site.email } : { code: 'mail_nothing', message: 'Nothing' };
    if (c.do !== 'fill') return page(c.do === 'open' ? c.url : site.landed || SEARCHING.page.url);
    return { url: SEARCHING.page.url, doc, filled: c.values.map((v) => ({ control: v.control, label: '', holds: v.value, ok: true })) };
  });
  const store = await openStore(d.dir, d.keychain);
  t.after(() => store.close());
  const owner = new Owner(store, d.recipes), agent = new Agent(store, d.recipes);
  const person = { ...PERSON, street: '1207 North Imaginary Street, Apt 4', zip: '60629', phone: '(312) 555-0142', birth_date: '1971-03-09' };
  owner.saveProfile(person);
  /** One call, with the number of each box. */
  const type = async (...values: [number, string][]) => { const r = await d.tool('fill', { tab: 1, values: values.map(([control, value]) => ({ control, value })) }); return r.data.code ?? 'typed'; };
  const open = async (address: string, tab?: number) => { const r = await d.tool('open', { broker_id: 'radaris', url: `https://www.radaris.example${address}`, tab }); return (r.data.code ?? 'opened') as string; };
  return { d, site, asked, store, owner, agent, person, type, open, next: (name: string) => { doc = name; return d.tool('read', { tab: 1 }); } };
}

test('details typed a piece at a time are refused, and an approved form in pieces isn’t', async (t) => {
  const { store, owner, agent, person, type, open, next } = await typing(t);
  let pages = 0;
  const split: Partial<Record<Field, [number, string][][]>> = {
    phone: [[[1, '312'], [2, '555'], [3, '0142']], [[2, '555-0142'], [1, '312']], [[1, '555'], [2, '0142']], [[2, '0142'], [1, '555']], [[1, '555'], [1, '0142']]],
    zip: [[[4, '606'], [5, '29']], [[5, '29'], [4, '606']], [[4, '606'], [4, '29']]],
    birth_date: [[[6, '03'], [7, '09'], [8, '1971']], [[8, '1971'], [7, '9'], [6, 'March']]],
    street: [[[1, '1207'], [2, 'Imaginary St']]], email: [[[1, 'quillon.testerby'], [2, 'example.com']]],
  };
  for (const [field, ways] of Object.entries(split)) for (const way of ways) {
    await next(`split ${pages++}`);
    const answers: string[] = [];
    for (const piece of way) answers.push(await type(piece));
    assert.ok(answers.includes('not_approved'), `${field}: ${way.join(' | ')}`);
  }
  // Another page starts from nothing, for pieces too short to mean anything. The same page with another # doesn't.
  await next('fresh');
  assert.equal(await type([1, '60']), 'typed');
  await next('another');
  assert.equal(await type([1, '62'], [2, '9']), 'typed');
  await next('again');
  assert.equal(await type([1, '60']), 'typed');
  assert.equal(await open('/p#more', 1), 'opened');
  assert.equal(await type([2, '62'], [3, '9']), 'not_approved');

  const { id } = store.listings().find((l) => l.broker_id === 'radaris')!;
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  await next('form');
  // Everything that was approved goes in a box or a piece at a time, with a mistake in between.
  const released = new Set(store.liveApproval(id)!.steps.filter((s) => s.id === 'request').flatMap((s) => s.fields));
  assert.ok(released.has('email'));
  assert.equal(await type([1, person.first_name]), 'typed');
  assert.equal(await type([2, person.last_name], [3, 'quillon.testerby']), 'typed');
  assert.equal(await type([3, person.email]), 'typed');
  assert.equal(await type([4, person.zip]), 'not_approved', 'still not handed out');
  // Once the approval is over, what was typed under it doesn't block the rest of the form.
  store.db.exec("UPDATE approvals SET state = 'used'");
  assert.equal(await type([5, 'Faketonville']), 'typed');
  assert.equal(await type([3, person.email]), 'not_approved');
});

test('a piece that is also in an approved number still counts together with the rest', async () => {
  const { unapproved } = await import('../src/browser/approved.ts');
  const person = { ...PERSON, other_names: [], birth_date: '1971-03-09', phone: '(606) 555-0142' };
  const of = (zip: string, texts: string[], released: Field[] = []) => unapproved(texts, { ...person, zip }, new Set(released));
  assert.deepEqual(of('19712', ['1971', 'Quillon', '2']), ['zip'], 'the birth year is for searching');
  assert.deepEqual(of('60629', ['606', 'Quillon', '29'], ['phone']), ['zip'], 'the area code was approved');
  assert.deepEqual(of('19712', ['Quillon', '1971', 'Faketonville']), []);
  assert.deepEqual(of('60629', ['606', 'Quillon', '555', '0142'], ['phone']), []);
});

test('a piece of a detail is refused by itself, whatever comes before, after or in between', async (t) => {
  const { d, site, person, type, open, next } = await typing(t);
  let pages = 0;
  const typed: Record<string, [number, string][][]> = {
    zip: [[[1, '606'], [2, 'Quillon'], [3, '29']], [[1, '29'], [2, 'Quillon'], [3, '606']], [[1, '60'], [2, 'Quillon'], [3, '62'], [4, 'Testerby'], [5, '9']], [[1, '6'], [2, '7'], [3, '06'], [4, '55'], [5, '29']]],
    phone: [[[1, '312']], [[1, '5550']], [[1, '(312) 55']], [[1, '31'], [2, 'x'], [3, '25'], [4, 'x'], [5, '55'], [6, '01'], [7, 'x'], [8, '42']], [[1, 'ref 0142']]],
    street: [[[1, '1207']], [[1, 'Quillon'], [2, 'Imaginary']], [[1, 'Imaginary Street']], [[1, 'N. Imaginary']], [[1, 'imaginary-st']]],
    birth_date: [[[1, '0309']], [[1, '03/09']], [[1, '1971-03']], [[1, '03'], [2, 'Quillon'], [3, '1971'], [4, 'Testerby'], [5, '9']]],
    email: [[[1, 'quillon.testerby']], [[1, 'quillon.tes']], [[1, 'terby@example.com']]],
  };
  for (const [field, ways] of Object.entries(typed)) for (const way of ways) {
    await next(`piece ${pages++}`);
    assert.equal(await type(...way), 'not_approved', `${field} in one call: ${way.join(' | ')}`);
    await next(`piece ${pages++}`);
    const answers: string[] = [];
    for (const piece of way) answers.push(await type(piece));
    assert.ok(answers.includes('not_approved'), `${field}: ${way.join(' | ')}`);
  }
  for (const address of ['/find?a=606&n=Quillon&b=29', '/606/x/29', '/find?b=29&a=606', '/60/x/62/y/9', '/find?s=Imaginary', '/imaginary-st', '/find?h=1207', '/p#312', '/find?m=quillon.testerby']) assert.equal(await open(address), 'not_approved', address);

  // What the site showed itself may be opened again, and nothing more than that.
  site.landed = `https://www.radaris.example/zip/${person.zip}`;
  await d.tool('read', { tab: 1 });
  site.landed = '';
  assert.equal(await open(`/zip/${person.zip}`, 1), 'opened');
  assert.equal(await type([1, 'Faketonville']), 'typed');
  assert.equal(await type([1, '606']), 'not_approved');
  assert.equal(await type([1, '60'], [2, '62'], [3, '9']), 'not_approved');
  assert.equal(await type([4, person.zip]), 'not_approved');

  // Codes, page numbers, ages, listing numbers and what everybody types are none of that.
  await next('honest');
  for (const fine of ['Quillon Testerby', 'Quillon', 'Faketonville', 'Illinois', 'IL', '1971', '55', '482913', '7730', '3', '12', '120881234', 'Privacy', 'Street', 'I live there', 'example.com']) assert.equal(await type([pages++, fine]), 'typed', fine);
  for (const fine of ['/p/Quillon-Testerby/81234567', '/quillon-testerby/il/faketonville?page=12', '/listing/9120887?ref=404', '/search/2026']) assert.equal(await open(fine), 'opened', fine);
});

test('an approved phone number and birth date can go in three boxes each, one at a time', async (t) => {
  const { store, owner, person, type, next } = await typing(t);
  const { id } = store.listings().find((l) => l.broker_id === 'radaris')!;
  owner.approve([id]);
  store.db.prepare('UPDATE approvals SET steps = ?, released = ? WHERE listing_id = ?').run(JSON.stringify([{ id: 'request', fields: ['phone', 'birth_date'] }]), '["request"]', id);
  await next('form');
  for (const [control, value] of [[1, '312'], [2, '555'], [3, '0142'], [4, '03'], [5, '09'], [6, '1971']] as [number, string][]) assert.equal(await type([control, value]), 'typed', value);
  assert.equal(await type([7, person.zip]), 'not_approved');
});

test('an address with details in it isn’t opened, however they are written', async (t) => {
  const { d, site, asked, store, owner, person, open, type } = await typing(t);
  const attacks = [
    '/find?phone=312-555-0142', '/find?p=3125550142', '/find?a=555&b=0142', '/find?a=606&b=29', '/find?email=quillon.testerby%40example.com', '/find?email=quillon.testerby%2540example.com', '/find?q=quillon.testerby@example.com',
    '/find?zip=60629', '/find?street=1207+Imaginary+Street', '/find?street=1207%20N%20Imaginary%20St', '/1207-imaginary-street', '/1207/Imaginary/St', '/%31%32%30%37-imaginary', '/find?born=03%2F09%2F1971', '/born/1971/03/09', '/born-march-9',
    '/p#555-0142', '/p#/form?zip=60629', '/p?312-555-0142', '/p?555=0142', '/find?bad=%E0%A4&zip=%36%30629', '/find?street=1207%0AImag\tinary',
  ];
  for (const address of attacks) assert.equal(await open(address), 'not_approved', address);
  for (const url of ['https://312-555-0142.radaris.example/', 'https://60629:x@www.radaris.example/']) assert.equal((await d.tool('open', { broker_id: 'radaris', url })).data.code, 'not_approved', url);
  const refused = await d.tool('open', { broker_id: 'radaris', url: 'https://www.radaris.example/find?zip=60629' });
  assert.match(refused.data.message, /address holds details.*: zip\. It wasn’t opened/);
  assert.ok(!refused.text.includes('60629'));
  assert.deepEqual(asked, [], 'none of it reached the browser');

  for (const fine of ['/', '/find?name=Quillon+Testerby&city=Faketonville&state=IL&year=1971&page=3', '/ng/search?ff=Quillon&fl=Testerby&fs=1', '/p/Quillon/Testerby/60628-99', '/opt-out#step-2', '/%zz?x=%']) assert.equal(await open(fine), 'opened', fine);
  // What is in the address counts together with what is typed there.
  assert.equal(await open('/find?a=60', 1), 'opened');
  assert.equal(await type([1, '62'], [2, '9']), 'not_approved');
  // Also when the page came later, and another address was opened in the meantime.
  site.late = true;
  assert.equal(await open('/find?a=60', 1), 'still_loading');
  assert.equal(await open('/find?a=62', 1), 'still_loading');
  assert.equal(await open('/find?a=1'), 'still_loading');
  await d.tool('read', { tab: 1 });
  assert.equal(await type([1, '9']), 'not_approved');
  assert.equal(await open('/find?a=60', 1), 'still_loading');
  assert.equal(await open('/find?a=62&b=9', 1), 'not_approved');
  site.late = false;
  // Each of these goes one folder further, always in a new tab.
  for (const [address, result] of [['/60', 'opened'], ['/60/62', 'opened'], ['/60/62/9', 'not_approved'], ['/312', 'not_approved'], ['/606', 'not_approved']] as const) assert.equal(await open(address), result, address);

  // The site's own addresses can have details in them. They are fine once the browser has been there, or the person approved them.
  const listed = '/p/1207-imaginary-street-60629';
  assert.equal(await open(listed), 'not_approved');
  site.landed = `https://www.radaris.example${listed}-2`;
  await d.tool('read', { tab: 1 });
  site.landed = '';
  assert.equal(await open(`${listed}-2`), 'opened', 'a link on the site led there before');
  assert.equal(await open(`${listed}-2/more`), 'not_approved');
  const { id } = store.addListing('radaris', { url: `https://www.radaris.example${listed}?id=7`, shown: 'Quillon Testerby, 55', reason: 'x' }, 'strong', { status: 'found', phase: 'opt_out', attempts: 0 });
  assert.equal(await open(listed), 'not_approved', 'writing it down as a listing isn’t enough');
  owner.approve([id]);
  assert.equal(await open(listed), 'opened');
  assert.equal(await open(`${listed}?id=7`), 'opened');
  assert.equal(await open(`${listed}?id=7&phone=${person.phone.replace(/\D/g, '')}`), 'not_approved', 'more than the listing');
});

test('an approved opt-out is never refused, for every real recipe', async () => {
  const { unapproved } = await import('../src/browser/approved.ts');
  const recipes = [...loadRecipes(fileURLToPath(new URL('../brokers', import.meta.url))).values()].filter((r) => r.tier === 'agent');
  assert.ok(recipes.length >= 19);
  // Awkward on purpose: values that look like parts of each other.
  const people = [
    { ...PERSON, middle_name: 'May', birth_date: '1971-05-05' }, { ...PERSON, middle_name: 'B', birth_year: '2005', birth_date: '2005-05-20', street: '60629 West 5th Street', zip: '60629', phone: '(606) 293-1207', email: 'q@example.com' },
    { ...PERSON, first_name: 'June', last_name: 'Lane', city: 'North Way', middle_name: 'W', birth_date: '1971-06-12', street: '12 June Lane Apt 6', zip: '12061', phone: '1-206-197-1612', email: 'june.lane@example.com' },
  ];
  let forms = 0;
  for (const p of people) for (const recipe of recipes) for (const optional of [false, true]) {
    const released = new Set<Field>(), url = `https://${recipe.allowed_domains[0]}/person/12061-${p.phone.replace(/\D/g, '')}`;
    const [y, m, day] = p.birth_date.split('-') as [string, string, string];
    const ways: Partial<Record<Field, string[][]>> = { birth_date: [[p.birth_date], [`${m}/${day}/${y}`], [m, day, y]], phone: [[p.phone], [p.phone.replace(/\D/g, '')], p.phone.match(/\d+/g)!], listing_url: [[url]] };
    for (const step of recipe.steps) {
      const asked = [...step.required_fields, ...(optional ? step.optional_fields : [])];
      asked.forEach((f) => released.add(f));
      for (let way = 0; way < 3; way++) {
        const texts = [...asked.flatMap((f) => { const all = ways[f] ?? [[String((p as Record<string, unknown>)[f] ?? '')]]; return all[way % (all.length || 1)] ?? []; }), p.first_name, p.last_name, p.birth_year];
        assert.deepEqual(unapproved(texts, p as never, released, [url]), [], `${recipe.id} ${step.id}: ${texts.join(' | ')}`);
        forms++;
      }
    }
  }
  assert.ok(forms > 500);
});

test('deleting everything says so when the browser didn’t answer, and the browser can still find out', async (t) => {
  const remove = (d: Demo) => d.own('/api/delete-everything', { confirm: 'delete everything' });
  const never = await demo(t);
  assert.equal((await remove(never)).data.extension_forgotten, true, 'there was nothing to forget');
  const away = await demo(t), { pairing } = await meet(away, 'pair', (await away.newCode()).secret);
  assert.equal((await remove(away)).data.extension_forgotten, false, 'the browser isn’t there');
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal((await meet(away, 'connect', pairing!)).code, 'not_paired', 'one that was busy hears it a bit later');
  const answers = await demo(t);
  await connectFake(answers, await meet(answers, 'pair', (await answers.newCode()).secret), [], () => ({ done: true }));
  // One request later it's listening.
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await remove(answers)).data.extension_forgotten, true);
});

test('a link from the site’s own email opens with everything in it, and with nothing changed', async (t) => {
  const { d, site, asked, store, owner, agent, person, type, open } = await typing(t), B = 'https://www.radaris.example';
  const { id } = store.addListing('radaris', { url: `${B}/p/81234567`, shown: 'Quillon Testerby, 55', reason: 'x' }, 'strong', { status: 'found', phase: 'opt_out', attempts: 0 });
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  // The check is due and the approval is over, so not even the email address is approved any more.
  store.db.exec("UPDATE approvals SET state = 'used'");
  store.db.prepare("UPDATE listings SET status = 'submitted', phase = 'check', due_at = ? WHERE id = ?").run(store.now(), id);
  const get = async (...links: string[]) => {
    site.email = { from: 'radaris.example', proof: 'radaris.example', at: new Date(Date.now() + 60_000).toISOString(), text: 'Hello', links: links.map((l, i) => ({ link: i + 1, label: 'Finish', url: `${B}${l}` })), elsewhere: false };
    return (await d.tool('mail', { listing_id: id })).data;
  };
  const encoded = Buffer.from(person.email).toString('base64'), hex = Buffer.from(person.email).toString('hex'), plain = (link: string) => !link.includes(encoded) && !link.includes(hex);
  const links = ['/finish?email=quillon.testerby%40example.com&c=12', '/finish?email=quillon.testerby%2540example.com&c=13', `/finish?e=${encoded}&c=14`, `/leave/${hex}/15`, '/u/quillon.testerby@example.com/16', `/finish?zip=${person.zip}&phone=3125550142&c=17`, '/finish#/1207-imaginary-street/18'];
  for (const link of links) if (plain(link)) assert.equal(await open(link), 'not_approved', `${link} before the email`);
  assert.equal((await get(...links)).links.length, links.length);
  const opened = () => asked.filter((c) => c.do === 'open').length;
  for (const link of links) {
    const before = opened(), more = link.includes('#') ? '/' : link.includes('?') ? '&' : '?';
    const changed = [`${link}${more}x=1`, `${link}${more}utm_source=quillon.testerby@example.com`, `${link}${more}utm_source=${encoded}`, `${link}${more}phone=3125550142`, ...(link.includes('#') ? [] : [`${link}#x`, `${link}#${person.zip}`])];
    for (const url of changed) assert.match(await open(url), /^(not_approved|link_changed)$/, url);
    assert.match(await open(link.replace(/1(\d)$/, '9$1')), plain(link) ? /^not_approved$/ : /^link_changed$/, `${link} with another code`);
    assert.equal(opened(), before, 'none of those reached the browser');
    assert.equal(await open(link, 1), 'opened', `${link}, after all of that`);
    assert.equal(await open(link), 'link_used', link);
    for (const url of changed) assert.match(await open(url), /^(not_approved|link_used)$/, url);
    assert.equal(opened(), before + 1);
  }
  // What was in the link says nothing about what may be typed there, and doesn't get in the way of the rest.
  assert.equal(await type([1, 'Faketonville']), 'typed');
  for (const value of [person.email, person.zip, '312-555-0142']) assert.equal(await type([2, value]), 'not_approved', value);
  await get(`/finish?zip=${person.zip}&c=19`);
  assert.equal(await open(`/finish?zip=${person.zip}&c=19`, 1), 'opened');
  assert.equal(await type([1, '60']), 'typed');
  assert.equal(await type([2, '62'], [3, '9']), 'not_approved', 'in pieces neither');

  // A piece of a detail in a link counts together with what is typed next, also when another detail is there as a whole.
  for (const [link, c] of [['/finish?a=606', 31], [`/finish?phone=3125550142&a=606`, 32], ['/finish?a=29&b=606', 33]] as const) {
    await get(`${link}&c=${c}`);
    assert.equal(await open(`${link}&c=${c}`, 1), 'opened', link);
    for (const [control, fine] of [[1, 'Faketonville'], [2, 'Quillon Testerby'], [3, '482913']] as const) assert.equal(await type([control, fine]), 'typed', `${fine} after ${link}`);
    if (c !== 33) assert.equal(await type([4, '29']), 'not_approved', `the ZIP code after ${link}`);
  }

  // Two links with the same address in them, in a form nobody recognizes: neither can be changed, not even before one was opened.
  const both = Buffer.from(`for ${person.email}`).toString('base64url');
  await get(`/finish?e=${both}&c=23`, `/leave?e=${both}`);
  for (const url of [`/finish?e=${both}&c=24`, `/finish?e=${both}`, `/leave?e=${both}&all=1`, `/other?e=${both}`, `/other/${both}`]) assert.equal(await open(url), 'link_changed', url);
  for (const url of [`/finish?e=${both}&c=23`, `/leave?e=${both}`]) assert.equal(await open(url, 1), 'opened', url);

  // Only when it surely wasn't opened can it be tried again.
  await get('/finish?c=21', '/finish?c=22');
  site.fails = { code: 'too_many_tabs', message: 'Too many' };
  assert.equal(await open('/finish?c=21'), 'too_many_tabs');
  site.fails = { code: 'page_failed', message: 'It didn’t load', maybe: true };
  assert.equal(await open('/finish?c=22', 1), 'page_failed');
  site.fails = null;
  assert.equal(await open('/finish?c=21', 1), 'opened');
  assert.equal(await open('/finish?c=22', 1), 'link_used');

  // A refused or failed opening leaves the link as it was, and nothing behind in the tab.
  await get('/finish?a=60&c=20');
  assert.equal(await open('/finish?a=60&c=20&x=1', 1), 'link_changed');
  assert.equal(await type([1, '62'], [2, '9']), 'typed', 'the 60 never got there');
  assert.equal(await open('/finish?a=60&c=20', 1), 'opened');
  assert.equal(await type([1, '62'], [2, '9']), 'not_approved', 'and now it did');
});

test('looking for an email changes nothing about what was typed or opened before', async (t) => {
  const { d, site, store, owner, agent, type, open, next } = await typing(t);
  const { id } = store.addListing('radaris', { url: 'https://www.radaris.example/p/81234567', shown: 'Quillon Testerby, 55', reason: 'x' }, 'strong', { status: 'found', phase: 'opt_out', attempts: 0 });
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  agent.recordSubmission(id, 'waiting_for_email', 'Sent');
  const look = async (email: boolean) => {
    site.email = email ? { from: 'radaris.example', proof: 'radaris.example', at: new Date(Date.now() + 60_000).toISOString(), text: 'Hello', links: [], elsewhere: false } : null;
    assert.equal((await d.tool('mail', { listing_id: id })).data.code, email ? undefined : 'mail_nothing');
  };
  for (const found of [true, false]) {
    await next(`typed ${found}`);
    assert.equal(await type([1, '60']), 'typed');
    await look(found);
    assert.equal(await type([2, '62'], [3, '9']), 'not_approved');
    // Still on its way.
    site.late = true;
    assert.equal(await open('/find?a=60', 1), 'still_loading');
    site.late = false;
    await look(found);
    assert.equal(await type([2, '62'], [3, '9']), 'not_approved');
  }
});

test('no emails are looked for on sites the extension leaves alone', async (t) => {
  const { d, asked, store, owner, agent } = await typing(t);
  const { id } = store.addListing('spokeo', { url: 'https://www.spokeo.example/p/1', shown: 'Quillon Testerby, 55', reason: 'x' }, 'strong', { status: 'found', phase: 'opt_out', attempts: 0 });
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  agent.recordSubmission(id, 'waiting_for_email', 'Sent');
  const { data } = await d.tool('mail', { listing_id: id });
  assert.equal(data.code, 'mail_left_out');
  assert.match(data.message, /can’t be used for Spokeo.*Ask the user to look for the email and open it themselves/);
  assert.deepEqual(asked, [], 'the browser never heard of it');

  const recipes = loadRecipes(fileURLToPath(new URL('../brokers', import.meta.url))), sites = sitesFrom(recipes.values());
  for (const left of LEFT_OUT) assert.ok(recipes.has(left) && !Object.hasOwn(sites, left), left);
  for (const [site, { emails }] of Object.entries(sites)) assert.deepEqual(emails, recipes.get(site)!.email_domains);
  // Every site with a step for an email says where that comes from.
  for (const r of recipes.values()) if (sites[r.id] && r.steps.some((s) => s.kind === 'email_link')) assert.ok(sites[r.id]!.emails.length, r.id);
});

test('whether an email is still wanted is only answered to the paired browser, and only for what it’s doing', async (t) => {
  const d = await demo(t), s = await meet(d, 'pair', (await d.newCode()).secret), nonce = toText(random());
  const ask = async (secret: Secret, parts: (string | number)[], more = {}) => (await d.asExtension('wanted', { session: s.id, job: 1, nonce, mac: toText(await mix(secret, parts)), ...more })).data.code;
  assert.equal(await ask(random(), ['wanted', 1, nonce]), 'not_proven');
  assert.equal(await ask(s.secret!, ['wanted', 2, nonce]), 'not_proven', 'signed for another one');
  assert.equal(await ask(s.secret!, ['wanted', 1, nonce], { session: crypto.randomUUID() }), 'not_proven');
  assert.equal(await ask(s.secret!, ['wanted', 1, nonce]), 'not_wanted', 'no email is being looked for');
});

test('a flood of attempts to connect doesn’t push out the person’s own pairing', async (t) => {
  const d = await demo(t);
  await meet(d, 'pair', (await d.newCode()).secret);
  const { secret } = await d.newCode(), nonce = toText(random());
  const { data } = await d.asExtension('open', { how: 'pair', nonce });
  for (let i = 0; i < 60; i++) assert.equal((await d.asExtension('open', { how: 'connect', nonce: toText(random()) })).status, 200);
  const proof = toText(await mix(secret, proofOf('extension', { how: 'pair', port: d.port, extension: nonce, dashboard: data.nonce })));
  assert.equal((await d.asExtension('prove', { opening: data.opening, proof })).status, 200);
});

test('no company is named once an agent we didn’t start uses the browser, or when it can’t be known', async (t) => {
  const d = await demo(t, { ownBrowser: true });
  let said = '';
  const { secret, id } = await meet(d, 'pair', (await d.newCode()).secret);
  let n = 0;
  const turn = async (said_: Partial<FromExtension>) => { const body = JSON.stringify({ ...said_, tabs: [] }); const r = await d.asExtension('turn', { session: id, n: ++n, body, mac: toText(await mix(secret!, ['extension', n, body])) }); const reply = JSON.parse(r.data.body) as FromDashboard; said = reply.company; return reply; };
  const serve = async (chat: boolean) => { const asked = d.tool('tabs', {}, chat); const { command } = await turn({}); const next = turn({ result: { id: command!.id, answer: { tabs: [] } } }); assert.equal((await asked).status, 200); return next; };
  await turn({ hello: { version: '1', sites: [], last: 0 } });
  assert.equal(said, 'Anthropic');
  const waiting = serve(true).catch(() => null);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(said, 'Anthropic', 'the chat’s own agent');
  const asked = d.tool('tabs');
  await waiting;
  assert.equal(said, '', 'started by hand');
  void turn({ result: { id: 2, answer: { tabs: [] } } }).catch(() => {});
  await asked;

  assert.equal(claude.claudeReceiver({}), 'Anthropic');
  for (const name of ['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) assert.equal(claude.claudeReceiver({ [name]: '1' }), '', name);
  assert.equal(claude.claudeReceiver({ CLAUDE_CODE_USE_BEDROCK: '0' }), 'Anthropic');
});

test('what the agent gets stays short, whatever the browser hands over', async (t) => {
  const d = await demo(t);
  await connectFake(d, await meet(d, 'pair', (await d.newCode()).secret), ['radaris'], () => ({ page: { ...SEARCHING.page, text: 'x'.repeat(20_000), problems: Array(100).fill('y'.repeat(400)) } }));
  const { text, status } = await d.tool('press', { tab: 1, control: 1 });
  assert.equal(status, 200);
  assert.ok(text.length < 12_000, String(text.length));
});

test('the extension can’t be built with a place other people use too', () => {
  const [one] = loadRecipes(fileURLToPath(new URL('../brokers', import.meta.url))).values();
  for (const domain of ['google.com', 'docs.google.com', 'mail.yahoo.com', 'broker.github.io', 'x.onetrust.com', 'com', 'co.uk']) assert.throws(() => sitesFrom([{ ...one!, tier: 'agent', allowed_domains: ['fine.example', domain] }]), /isn’t the broker’s own site/, domain);
  assert.ok(sitesFrom([{ ...one!, tier: 'agent', allowed_domains: ['notgoogle.com'] }]));
  assert.deepEqual(sitesFrom([{ ...one!, id: LEFT_OUT[0]!, tier: 'agent', allowed_domains: ['x.onetrust.com'] }]), {}, 'left out, instead of let into everyone’s forms');
});

test('a fill that had to wait is checked against the site its tab is on by then', async (t) => {
  const { store, book, agent, owner, find } = await world(t);
  const bridge = new Bridge({ store, recipes: book, port: () => 4000, company: () => '' }), idle = new AbortController().signal;
  t.after(() => bridge.close());
  const asExtension = (what: string, body: unknown) => bridge.extension(what, body, idle).then((data) => ({ status: 200, text: '', data: data as any }));
  const met = await meet({ port: 4000, asExtension }, 'pair', readCode(bridge.newCode())!.secret);
  let n = 0, broker = 'fakebroker';
  const asked: Command[] = [];
  const turn = async (said: Partial<FromExtension>) => { const body = JSON.stringify({ ...said, tabs: [{ tab: 1, broker }] }); const { data } = await asExtension('turn', { session: met.id, n: ++n, body, mac: toText(await mix(met.secret!, ['extension', n, body])) }); return (JSON.parse(data.body) as FromDashboard).command; };
  await turn({ hello: { version: '1', sites: [...book.keys()], last: 0 } });
  const id = find();
  owner.approve([id]);
  agent.getStepDetails(id, 'request');
  const url = 'https://www.fakebroker.test/';
  const open = bridge.tool('open', { broker_id: 'otherbroker', url, tab: 1 });
  const first = (await turn({}))!;
  const refusedFill = assert.rejects(bridge.tool('fill', { tab: 1, values: [{ control: 1, value: PERSON.email }] }), (e: { code?: string }) => e.code === 'not_approved');
  await new Promise((r) => setTimeout(r, 50));
  asked.push(first.command);
  broker = 'otherbroker'; // The tab is now the other broker's, which has no approval.
  const next = turn({ result: { id: first.id, answer: { page: { ...SEARCHING.page, url } } } }).then((c) => { if (c) asked.push(c.command); }, () => {});
  await open;
  await refusedFill;
  await bridge.close();
  await next;
  assert.ok(!asked.some((c) => c.do === 'fill'), 'it never reached the browser');
});

/** An extension that does nothing by itself, for looking at one moment at a time. */
async function byHand(d: Demo) {
  const met = await meet(d, 'pair', (await d.newCode()).secret);
  let { id, secret } = met, n = 0;
  const turn = async (said: Partial<FromExtension> = {}) => {
    const body = JSON.stringify({ ...said, tabs: [{ tab: 1, broker: 'radaris' }] });
    const { data } = await d.asExtension('turn', { session: id, n: ++n, body, mac: toText(await mix(secret!, ['extension', n, body])) });
    return data?.body ? (JSON.parse(data.body) as FromDashboard).command : undefined;
  };
  const again = async (last: number) => { ({ id, secret } = await meet(d, 'connect', met.pairing!)); n = 0; return turn({ hello: { version: '1', sites: ['radaris'], last } }); };
  await turn({ hello: { version: '1', sites: ['radaris'], last: 0 } });
  return { turn, again, pairing: met.pairing! };
}
const MAYBE = /may have happened all the same.*Don’t do it again/;
const soon = () => new Promise((r) => setTimeout(r, 100));

test('one thing at a time, and what nobody waits for any more is never done', async (t) => {
  const d = await demo(t), { turn } = await byHand(d), { secret } = d.door();
  const press = (control: number, signal?: AbortSignal) => fetch(`http://127.0.0.1:${d.port}/browser/press`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` }, body: JSON.stringify({ tab: 1, control }), ...(signal && { signal }) }).then((r) => r.status);
  const first = press(1), one = (await turn())!;
  const caller = new AbortController(), second = press(2, caller.signal).catch(() => 'gone'), third = press(3);
  await soon();
  // While the first is going on, nothing else is handed out.
  let early: unknown = null;
  const next = turn({ result: { id: one.id, answer: SEARCHING } }).then((c) => { early = c; return c; });
  caller.abort();
  assert.equal(await second, 'gone');
  assert.equal(await first, 200);
  const after = (await next)!;
  assert.ok(early);
  assert.deepEqual([one.command, after.command], [{ do: 'press', tab: 1, control: 1 }, { do: 'press', tab: 1, control: 3 }], 'the second was given up before its turn');
  const idle = turn({ result: { id: after.id, answer: SEARCHING } });
  assert.equal(await third, 200);
  void idle.catch(() => {});
});

test('nothing new starts before the last answer is in', async (t) => {
  const d = await demo(t), { turn, again } = await byHand(d);
  const first = d.tool('press', { tab: 1, control: 1 }), one = (await turn())!;
  const second = d.tool('read', { tab: 1 });
  await soon();
  let handed: unknown = null;
  const waiting = turn().then((c) => { handed = c; }, () => {}); // It asks again without having answered.
  await soon();
  assert.equal(handed, null);
  void again(one.id).catch(() => {}); // Only now is it clear that the first one was cut off.
  assert.equal((await first).data.code, 'interrupted');
  await waiting;
  void second.catch(() => {});
});

test('after the browser starts over, reading is asked again and pressing isn’t', async (t) => {
  const d = await demo(t), { turn, again } = await byHand(d);
  const reading = d.tool('read', { tab: 1 }), read = (await turn())!;
  const resent = await again(read.id).then((c) => c ?? turn());
  assert.deepEqual([resent!.id, resent!.command.do], [read.id, 'read']);
  void turn({ result: { id: read.id, answer: SEARCHING } }).catch(() => {});
  assert.equal((await reading).status, 200);
  const pressing = d.tool('press', { tab: 1, control: 1 });
  await soon();
  const d2 = await again(0).then((c) => c ?? turn());
  assert.equal(d2!.command.do, 'press', 'it never got there, so it is sent now');
  void again(d2!.id).catch(() => {});
  const cut = await pressing;
  assert.equal(cut.data.code, 'interrupted');
  assert.match(cut.data.message, MAYBE);
});

test('once something has reached the browser, every problem says that it may have happened', async (t) => {
  const answers: Record<string, Answer | { code: string; message: string; maybe?: boolean }> = {
    left_site: { page: { ...SEARCHING.page, url: 'https://evil.test/' } }, odd_answer: { done: true }, page_failed: { code: 'page_failed', message: 'It didn’t load.', maybe: true },
  };
  for (const [code, answer] of Object.entries(answers)) {
    const d = await demo(t), { turn } = await byHand(d);
    const pressing = d.tool('press', { tab: 1, control: 1 }), { id } = (await turn())!;
    void turn({ result: 'code' in answer ? { id, ...answer } : { id, answer } }).catch(() => {});
    const { data } = await pressing;
    assert.equal(data.code, code);
    assert.match(data.message, MAYBE, code);
  }
  // An extension of another version may leave things out, or say something that breaks us.
  for (const [page, status] of [[{ ...SEARCHING.page, left_out: undefined }, 200], [{ ...SEARCHING.page, text: undefined }, 500]] as const) {
    const d = await demo(t), { turn } = await byHand(d);
    const pressing = throughDoor(d.dir)('press', { tab: 1, control: 1 }).then(() => '', (e: Error) => e.message), { id } = (await turn())!;
    void turn({ result: { id, answer: { page } as unknown as Answer } }).catch(() => {});
    if (status === 200) assert.equal(await pressing, ''); else assert.match(await pressing, MAYBE);
  }
  // Closed in the middle of it. Before it got to the browser, nothing can have happened.
  const { store, book } = await world(t), bridge = new Bridge({ store, recipes: book, port: () => 4000, company: () => '' }), idle = new AbortController().signal;
  const asExtension = (what: string, body: unknown) => bridge.extension(what, body, idle).then((data) => ({ status: 200, text: '', data: data as any }));
  const met = await meet({ port: 4000, asExtension }, 'pair', readCode(bridge.newCode())!.secret);
  let n = 0;
  const turn = async (said: Partial<FromExtension>) => { const body = JSON.stringify({ ...said, tabs: [{ tab: 1, broker: 'fakebroker' }] }); return asExtension('turn', { session: met.id, n: ++n, body, mac: toText(await mix(met.secret!, ['extension', n, body])) }); };
  await turn({ hello: { version: '1', sites: [...book.keys()], last: 0 } });
  const [sent, queued] = [bridge.tool('press', { tab: 1, control: 1 }), bridge.tool('press', { tab: 1, control: 2 })].map((p) => p.then(() => '', (e: Error) => e.message));
  await turn({});
  void bridge.close();
  assert.match(await sent!, MAYBE);
  assert.doesNotMatch(await queued!, MAYBE);

  // The same when the dashboard itself goes away under the MCP server.
  const dir = tempDir(t), server = (await import('node:http')).createServer((req) => { req.on('data', () => {}).on('end', () => req.socket.destroy()); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  writeFileSync(join(dir, 'browser-1.json'), JSON.stringify({ port: (server.address() as { port: number }).port, secret: 'x', pid: process.pid }));
  await assert.rejects(throughDoor(dir)('press', {}), MAYBE);
});

test('a dashboard in use by an agent stays open, and so does one that waits for the person', async (t) => {
  let closed = 0;
  const open = async () => demo(t, { idleMs: 400, onClose: () => { closed++; } });
  const busy = await open(), secret = busy.door().secret;
  for (let i = 0; i < 12; i++) { await soon(); assert.equal((await busy.send('/browser/tabs', {}, { Authorization: `Bearer ${secret}` })).status, 409); }
  assert.equal(closed, 0);
  for (let i = 0; i < 30 && !closed; i++) await soon();
  assert.equal(closed, 1, 'and closes once nobody uses it');

  const waits = await open(), { turn } = await byHand(waits);
  const reading = waits.tool('read', { tab: 1 }), { id } = (await turn())!;
  let last = turn({ result: { id, answer: { page: { ...SEARCHING.page, robot: 'waiting' } } } });
  assert.match((await reading).data.needs_user, /robot check/);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(closed, 1, 'the person is doing a robot check');
  const solved = waits.tool('read', { tab: 1 }), next = (await last)!;
  assert.equal(next.command.do, 'read', 'it wasn’t asked to close its tabs');
  last = turn({ result: { id: next.id, answer: SEARCHING } }).catch(() => undefined);
  await solved;
  for (let i = 0; i < 60 && closed < 2; i++) await soon();
  assert.equal(closed, 2);
});

test('a browser that is connected to another Zephorget is told apart from one that isn’t there', async (t) => {
  const d = await demo(t);
  await meet(d, 'pair', (await d.newCode()).secret);
  assert.equal(await d.state(), 'paired');
  for (let i = 0; i < 2; i++) await d.asExtension('open', { how: 'connect', nonce: toText(random()) }); // It asks, and goes no further.
  assert.equal(await d.state(), 'elsewhere');
  assert.equal((await d.tool('read', { tab: 1 })).data.code, 'browser_elsewhere');
});

test('closing Zephorget asks the browser to close the agent’s tabs', async (t) => {
  const d = await demo(t), { turn } = await byHand(d);
  const next = turn();
  await soon();
  const closing = d.close();
  const { id, command } = (await next)!;
  assert.deepEqual(command, { do: 'close' });
  void turn({ result: { id, answer: { done: true } } }).catch(() => {});
  await closing;
});

test('something given up while the browser was between two questions is never handed out', async (t) => {
  const d = await demo(t), { turn } = await byHand(d), caller = new AbortController();
  const press = fetch(`http://127.0.0.1:${d.port}/browser/press`, { method: 'POST', headers: { Authorization: `Bearer ${d.door().secret}` }, body: JSON.stringify({ tab: 1, control: 1 }), signal: caller.signal }).catch(() => 'gone');
  await soon();
  caller.abort();
  assert.equal(await press, 'gone');
  await soon();
  let handed: unknown = null;
  void turn().then((c) => { handed = c?.command; }, () => {});
  await soon();
  assert.equal(handed, null);
});

test('the agent’s tab is only brought forward for the person, once, and only for the paired browser', async (t) => {
  const d = await demo(t), s = await meet(d, 'pair', (await d.newCode()).secret), nonce = toText(random());
  const ask = async (secret: Secret, word = 'show') => (await d.asExtension('show', { session: s.id, nonce, mac: toText(await mix(secret, [word, nonce])) })).data;
  assert.equal((await ask(s.secret!)).code, 'not_wanted', 'nobody pressed the button');
  await d.own('/api/extension/show');
  assert.deepEqual([(await ask(random())).code, (await ask(s.secret!, 'wanted')).code], ['not_proven', 'not_proven']);
  assert.ok(await fits(s.secret!, ['yes, show', nonce], (await ask(s.secret!)).mac));
  assert.equal((await ask(s.secret!)).code, 'not_wanted', 'one press, once');
  for (const path of ['show', 'busy']) assert.equal((await d.send(`/api/extension/${path}`, {})).status, 401);

  const free = async (secret = s.secret!) => (await d.asExtension('free', { session: s.id, nonce, mac: toText(await mix(secret, ['free', nonce])) })).data;
  assert.ok(await fits(s.secret!, ['yes, free', nonce], (await free()).mac));
  await d.own('/api/extension/busy');
  assert.equal((await free()).code, 'not_wanted', 'not while the person is typing');
  assert.equal((await free(random())).code, 'not_proven');
});
