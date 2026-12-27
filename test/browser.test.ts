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
import { manifest, sitesFrom } from '../scripts/build-extension.ts';
import { Bridge } from '../src/browser/bridge.ts';
import { makeDoor, throughDoor } from '../src/browser/door.ts';
import { EXTENSION_ID, EXTENSION_KEY, fits, fromText, mix, proofOf, random, readCode, secretOf, sessionOf, toText, type Answer, type Command, type FromDashboard, type FromExtension, type Meeting } from '../src/browser/protocol.ts';
import { claudeArgs } from '../src/chat/claude.ts';
import { didWithZephorget, type AgentSetup, type Driver } from '../src/chat/driver.ts';
import { loadRecipes } from '../src/core/recipe.ts';
import { createServer } from '../src/mcp/server.ts';
import { startDemo } from './helpers/demo.ts';
import { PERSON, tempDir, world } from './helpers/fixtures.ts';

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
  const door = () => JSON.parse(readFileSync(join(d.dir, readdirSync(d.dir).find((f) => f.startsWith('browser-'))!), 'utf8')) as { port: number; secret: string };
  const tool = (name: string, body: unknown = {}) => send(`/browser/${name}`, body, { Authorization: `Bearer ${door().secret}` });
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
async function connectFake(d: Demo, session: { id?: string; secret?: Secret }, sites: string[], answer: (c: Command) => Answer | { code: string; message: string }) {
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
  assert.deepEqual(readdirSync(dir), ['browser-4321.json']);
  assert.equal(statSync(door.file!).mode & 0o777, 0o600);
  door.close();
  assert.deepEqual(readdirSync(dir), []);

  const d = await startDemo();
  const file = readdirSync(d.dir).find((f) => f.startsWith('browser-'))!;
  assert.ok(!readFileSync(join(d.dir, file), 'utf8').includes(d.token));
  await assert.rejects(throughDoor(d.dir)('tabs', {}), /isn’t connected/, 'started by hand, it finds the open dashboard');
  await d.close();
  assert.equal(existsSync(join(d.dir, file)), false);
});

test('the dashboard holds the extension to the rules', async (t) => {
  const d = await demo(t);
  const paired = await meet(d, 'pair', (await d.newCode()).secret);
  let where = 'https://www.radaris.example/p';
  const { asked } = await connectFake(d, paired, ['radaris', 'mylife'], (c) => c.do === 'fill' ? { code: 'browser_error', message: 'It stopped' } : c.do === 'tabs' ? { tabs: [{ tab: 1, broker: 'radaris', url: where, title: 'Hi', from_user: false }] }
    : { page: { tab: 1, url: where, title: 'Results', text: 'Words from the site', part: 1, parts: 1, robot: 'waiting', faded: false } });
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
  const failed = await d.tool('fill', { tab: 1, values: [{ control: 1, value: PERSON.street }] });
  assert.ok(failed.status === 409 && !failed.text.includes(PERSON.street), 'an error never repeats what was typed');
  assert.ok(!(await d.tool('fill', { tab: 1, values: [{ control: 'one', value: PERSON.street }] })).text.includes(PERSON.street));
  assert.ok(!(await d.send('/api/chat', null, { Authorization: `Bearer ${d.token}` }, 'GET')).text.includes(PERSON.street));
  for (const name of ['browser_open', 'browser_fill', 'browser_press']) assert.equal(didWithZephorget(name), null);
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

test('the chat gives its agent a file name, never a secret, and only when that is switched on', async (t) => {
  const setups: AgentSetup[] = [];
  const driver: Driver = { info: { name: 'Robin', app: '', company: '', install: '', sign_in: '' }, start: (setup) => { setups.push(setup); return { send() {}, stop() {} }; } };
  for (const ownBrowser of [false, true]) {
    const d = await demo(t, { chat: { driver }, ownBrowser });
    await d.own('/api/chat', { text: 'Hi' });
    const { mcp } = setups.at(-1)!, shown = JSON.stringify(claudeArgs(setups.at(-1)!));
    assert.deepEqual(mcp.args.slice(1), ownBrowser ? ['mcp', '--browser'] : ['mcp']);
    assert.deepEqual(Object.keys(mcp.env!), ownBrowser ? ['ZEPHORGET_HOME', 'ZEPHORGET_BROWSER'] : ['ZEPHORGET_HOME']);
    assert.ok(!shown.includes(d.door().secret) && !shown.includes(d.token), 'other people on this computer can see how a program was started');
  }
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
  const allowed = [...recipes.values()].filter((r) => r.tier === 'agent').flatMap((r) => r.allowed_domains);
  assert.deepEqual(new Set(m.host_permissions), new Set([...allowed.map((d) => `https://*.${d}/*`), 'http://127.0.0.1/*']));
  assert.deepEqual(m.permissions, ['scripting', 'storage', 'alarms']);
  assert.ok(!('optional_host_permissions' in m) && !('content_scripts' in m) && !('web_accessible_resources' in m));
  assert.deepEqual(m.externally_connectable, { matches: ['http://127.0.0.1/*'] });
  const id = [...createHash('sha256').update(fromText(EXTENSION_KEY.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))!).digest('hex').slice(0, 32)].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join('');
  assert.equal(id, EXTENSION_ID, 'the id the dashboard trusts is this extension’s');
});
