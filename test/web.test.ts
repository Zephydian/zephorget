import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { claudeArgs, claudeCode, describe } from '../src/chat/claude.ts';
import type { AgentEvents, AgentSetup, Driver } from '../src/chat/driver.ts';
import { Chat, CLOSE_TABS, readTasks } from '../src/chat/session.ts';
import { Agent } from '../src/core/agent.ts';
import { openStore } from '../src/core/store.ts';
import type { View } from '../src/web/view.ts';
import { PERSON, tempDir } from './helpers/fixtures.ts';
import { startDemo } from './helpers/demo.ts';

async function demo(t: TestContext, options: Parameters<typeof startDemo>[0] = {}) {
  const d = await startDemo(options);
  t.after(() => d.close());
  /** Plain requests, so tests can send a Host or Origin a browser would not. */
  const call = (method: string, path: string, { body, headers = {}, token = d.token }: { body?: unknown; headers?: Record<string, string>; token?: string } = {}) => new Promise<{ status: number; text: string; data: any }>((done, fail) => {
    const req = request({ host: '127.0.0.1', port: d.port, method, path, headers: { ...(token && { Authorization: `Bearer ${token}` }), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; }).on('end', () => done({ status: res.statusCode!, text, data: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null }));
    }).on('error', fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const view = async () => (await call('GET', '/api/view')).data as View;
  return { ...d, call, view };
}

test('P3-2 requests without the token, or from another website, are rejected', async (t) => {
  const { call, port } = await demo(t);
  assert.equal((await call('GET', '/api/view')).status, 200);
  for (const token of ['', 'wrong', 'x'.repeat(43)]) {
    const r = await call('GET', '/api/view', { token });
    assert.equal(r.status, 401);
    assert.ok(!r.text.includes(PERSON.last_name));
  }
  assert.equal((await call('GET', '/api/view', { headers: { Origin: 'https://evil.test' } })).status, 403);
  assert.equal((await call('GET', '/api/view', { headers: { Host: `evil.test:${port}` } })).status, 403);
  assert.equal((await call('GET', '/api/view', { headers: { Host: `localhost:${port}` } })).status, 403);
  assert.equal((await call('POST', '/api/approve', { token: '', body: { listing_ids: [] } })).status, 401);
});

test('P3-3 the dashboard is only reachable from this computer', async (t) => {
  const { port } = await demo(t);
  const others = Object.values(networkInterfaces()).flat().filter((n) => n && !n.internal && n.family === 'IPv4');
  for (const { address } of others as { address: string }[]) {
    const reached = await new Promise((done) => { const s = connect({ host: address, port, timeout: 1500 }, () => { s.destroy(); done(true); }); s.on('error', () => done(false)).on('timeout', () => { s.destroy(); done(false); }); });
    assert.equal(reached, false, address);
  }
});

test('only the page itself is served without the token, and nothing outside its folder', async (t) => {
  const { call } = await demo(t);
  const page = await call('GET', '/', { token: '' });
  assert.equal(page.status, 200);
  assert.ok(!page.text.includes(PERSON.last_name));
  assert.equal((await call('GET', '/logos/spokeo.png', { token: '' })).status, 200);
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/fonts/../../cli.js', '/logos/nope.png', '/logos/../peoplefinders.yaml']) assert.equal((await call('GET', path)).status, 404, path);
});

test('P3-1 approving sends only what was chosen, and a missing ZIP code blocks that one', async (t) => {
  const { call, view } = await demo(t);
  const v = await view();
  assert.deepEqual([v.groups.listed.length, v.groups.leaving.length, v.groups.gone.length], [4, 4, 5]);
  const id = (name: string) => v.review.find((r) => r.broker === name)!.listing_id;
  const refused = await call('POST', '/api/approve', { body: { listing_ids: [id('USPhonebook')] } });
  assert.equal(refused.status, 409);
  assert.match(refused.data.message, /zip/);
  assert.equal((await call('POST', '/api/approve', { body: { listing_ids: [id('Radaris')] } })).status, 200);
  const after = await view();
  assert.ok(!after.review.some((r) => r.broker === 'Radaris'));
  assert.equal(after.groups.listed.find((s) => s.name === 'Radaris')!.approved, true);
  await call('POST', '/api/profile', { body: PERSON });
  assert.equal((await call('POST', '/api/approve', { body: { listing_ids: [id('USPhonebook')] } })).status, 200);
});

test('P3-1 a site can be tracked by hand from start to finish', async (t) => {
  const { call, view } = await demo(t, { empty: true });
  assert.equal((await view()).profile, null);
  await call('POST', '/api/profile', { body: PERSON });
  const site = async () => (await view()).brokers.find((b) => b.id === 'mylife')!;
  assert.equal((await call('POST', '/api/search', { body: { broker_id: 'mylife', outcome: 'listed', url: 'https://elsewhere.test/x' } })).status, 409);
  await call('POST', '/api/search', { body: { broker_id: 'mylife', outcome: 'listed', url: 'https://www.mylife.example/me' } });
  const { listing_id } = (await site()).listings[0]!;
  assert.ok(!(await view()).review.some((r) => r.listing_id === listing_id), 'sites done by hand are not offered for approval');
  await call('POST', '/api/resolve', { body: { listing_id, event: 'by_hand' } });
  assert.equal((await site()).listings[0]!.status, 'submitted');
  await call('POST', '/api/check', { body: { listing_id, seen: 'not_listed' } });
  assert.equal((await view()).groups.gone.length, 1);
});

test('"Not me" takes a listing away for good', async (t) => {
  const { call, view } = await demo(t);
  const { listing_id } = (await view()).review.find((r) => r.broker === 'Whitepages')!;
  await call('POST', '/api/resolve', { body: { listing_id, event: 'dismiss' } });
  const v = await view();
  assert.ok(!v.review.some((r) => r.listing_id === listing_id));
  assert.equal(v.groups.listed.length, 3);
});

test('a site that leaves the list later does not break anything', async (t) => {
  const { recipes, call, view, dir, keychain } = await demo(t);
  for (const gone of ['radaris', 'spokeo', 'fastpeoplesearch']) recipes.delete(gone);
  const v = await view();
  assert.ok(v.review.length > 0 && !v.review.some((r) => r.broker === 'Radaris'));
  assert.ok(!v.needs.some((s) => s.broker_id === 'spokeo'));
  assert.equal(v.groups.gone.length, 5, 'history stays');
  assert.equal((await call('GET', '/api/view')).status, 200);
  const store = await openStore(dir, keychain);
  t.after(() => store.close());
  const pending = JSON.stringify(new Agent(store, recipes).getPending());
  assert.ok(pending.includes('thatsthem') && !pending.includes('spokeo'));
});

test('mistakes in the profile are explained per field, and nothing is saved', async (t) => {
  const { call, view } = await demo(t, { empty: true });
  const r = await call('POST', '/api/profile', { body: { ...PERSON, state: 'Illinois', ssn: '000-00-0000' } });
  assert.equal(r.status, 400);
  assert.ok(r.data.fields.state);
  assert.equal((await view()).profile, null);
});

test('P3-5 "Delete everything" needs the exact words, then removes the data and key', async (t) => {
  const { call, dir } = await demo(t);
  assert.equal((await call('POST', '/api/delete-everything', { body: {} })).status, 400);
  assert.equal((await call('POST', '/api/settings', { body: { reminders: 'on' } })).status, 200);
  assert.equal(readdirSync(join(dir, 'LaunchAgents')).length, 1);
  assert.ok(readdirSync(dir).includes('zephorget.db'));
  assert.equal((await call('POST', '/api/delete-everything', { body: { confirm: 'delete everything' } })).status, 200);
  assert.deepEqual(readdirSync(join(dir, 'LaunchAgents')), [], 'P4-6 the daily check is gone too');
  assert.deepEqual(readdirSync(dir).filter((f) => !['chat', 'LaunchAgents'].includes(f)), []);
});

test('P3-6 the server stops when no page is open', async (t) => {
  let closed = false;
  const { call } = await demo(t, { idleMs: 300, onClose: () => { closed = true; } });
  for (let i = 0; i < 4; i++) { await sleep(150); await call('GET', '/api/view'); }
  assert.equal(closed, false, 'an open page keeps it running');
  await sleep(900);
  assert.equal(closed, true);
});

test('P3-11 the chat gets Chrome and Zephorget, and no command line, files or saved settings', async (t) => {
  const args = claudeArgs({ mcp: { command: 'node', args: [] }, instructions: 'Be brief.', ownBrowser: false });
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  assert.equal(after('--tools'), '', 'no built-in tools');
  assert.equal(after('--append-system-prompt'), 'Be brief.');
  assert.equal(after('--setting-sources'), '');
  assert.equal(after('--permission-prompts'), 'none');
  assert.equal(after('--allowedTools'), 'mcp__zephorget,mcp__claude-in-chrome');
  for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) assert.ok(args.includes(flag), flag);
  assert.match(after('--disallowedTools')!, /javascript_tool/);
  const { call, token } = await demo(t);
  await call('POST', '/api/chat', { body: { text: 'show args' } });
  let shown = '';
  for (let i = 0; i < 100 && !shown.includes('strict-mcp-config'); i++) { await sleep(100); shown = (await call('GET', '/api/chat')).text; }
  assert.ok(shown.includes('strict-mcp-config'), 'it answered');
  assert.ok(!shown.includes(token), 'P3-4 Claude is never given the token');
});

test('the chat answers, remembers the conversation, and recovers from a crash', async (t) => {
  const { call } = await demo(t);
  const chat = async (text: string) => {
    await call('POST', '/api/chat', { body: { text } });
    // A busy computer can take a while to start a program.
    for (let i = 0; ; i++) { await sleep(100); const { data } = await call('GET', '/api/chat'); if (!['starting', 'working'].includes(data.state) || i > 100) return data; }
  };
  const first = await chat('Find my listings');
  assert.equal(first.state, 'idle');
  assert.deepEqual(first.messages.map((m: { from: string }) => m.from), ['you', 'did', 'did', 'agent']);
  assert.ok(first.messages.some((m: { text: string }) => m.text === 'Opened radaris.example'));
  assert.ok(!JSON.stringify(first).includes('name=secret'), 'only the site name is shown, not the address');
  assert.equal((await chat('crash')).state, 'failed');
  assert.equal((await chat('Hello again')).state, 'idle');
});

test('ending a session closes the tabs Claude opened, without showing it in the chat', async (t) => {
  const dir = tempDir(t);
  const log = join(dir, 'said.txt');
  process.env.FAKE_CLAUDE_LOG = log;
  t.after(() => { delete process.env.FAKE_CLAUDE_LOG; });
  const chat = new Chat({ dir, driver: claudeCode({ command: process.execPath, commandArgs: [new URL('helpers/fake-claude.ts', import.meta.url).pathname] }) });
  chat.send('Find my listings');
  while (chat.state !== 'idle') await sleep(50);
  const shown = chat.messages.length;
  await chat.end();
  assert.match(readFileSync(log, 'utf8'), /Close every browser tab you opened/);
  assert.equal(chat.messages.length, shown, 'the cleanup reply is not shown');
  assert.equal(chat.state, 'off');
  await chat.end(); // Nothing running: nothing happens.
});

test('the chat explains a missing Claude Code and a missing sign-in', async (t) => {
  const missing = await demo(t, { chat: { driver: claudeCode({ command: 'no-such-claude' }) } });
  await missing.call('POST', '/api/chat', { body: { text: 'hi' } });
  await sleep(300);
  assert.equal((await missing.call('GET', '/api/chat')).data.state, 'no_agent');
  process.env.FAKE_CLAUDE = 'signed-out';
  t.after(() => { delete process.env.FAKE_CLAUDE; });
  const out = await demo(t);
  await out.call('POST', '/api/chat', { body: { text: 'hi' } });
  let state = '';
  for (let i = 0; i < 100 && ['', 'starting', 'working'].includes(state); i++) { await sleep(100); state = (await out.call('GET', '/api/chat')).data.state; }
  assert.equal(state, 'not_signed_in');
});

test('another agent works through the same chat', async (t) => {
  const heard: string[] = [];
  let setup!: AgentSetup, events!: AgentEvents, getReady!: () => void, stopped = 0;
  // Slow to get ready, so the first message has to wait, as with an agent that needs a handshake.
  const driver: Driver = {
    info: { name: 'Robin', app: 'Robin CLI', company: 'Example Inc', install: 'Install Robin CLI', sign_in: 'Run “robin login”' },
    start(given, on) {
      [setup, events] = [given, on];
      const ready = new Promise<void>((done) => { getReady = done; }).then(() => on.state('working'));
      return {
        send: (text) => void ready.then(() => { heard.push(text); on.did('Opened radaris.example'); on.said('Found one.\n\n[[review: Approve 1 listing]]'); on.state('idle'); }),
        stop: () => { stopped++; },
      };
    },
  };
  const { call } = await demo(t, { chat: { driver } });
  const chat = async () => (await call('GET', '/api/chat')).data;
  assert.deepEqual((await chat()).agent, driver.info);
  await call('POST', '/api/chat', { body: { text: 'Find my listings' } });
  assert.equal((await chat()).state, 'starting');
  getReady();
  await sleep(50);
  const { state, messages } = await chat();
  assert.equal(state, 'idle');
  assert.deepEqual(messages.map((m: { from: string; text: string }) => [m.from, m.text]), [['you', 'Find my listings'], ['did', 'Opened radaris.example'], ['agent', 'Found one.']]);
  assert.deepEqual(messages[2].tasks, [{ where: 'review', text: 'Approve 1 listing' }]);
  assert.match(setup.instructions, /never in chat/);
  assert.deepEqual(setup.mcp.args.slice(1), ['mcp']);
  await call('POST', '/api/chat/stop', { body: {} });
  events.said('Too late');
  events.closed('failed');
  assert.deepEqual([(await chat()).state, (await chat()).messages.length, stopped], ['off', 3, 1], 'a stopped agent is not listened to');

  const alone = new Chat({ dir: tempDir(t), driver });
  alone.send('Hi');
  getReady();
  while (alone.state !== 'idle') await sleep(20);
  await alone.end();
  assert.equal(heard.at(-1), CLOSE_TABS);
  assert.deepEqual([alone.state, alone.messages.filter((m) => m.from === 'agent').length, stopped], ['off', 1, 2], 'it closes its tabs, and that reply is not shown');
});

test('a stopped agent can\'t change the conversation that follows, and one that fails at once is explained', (t) => {
  const runs: AgentEvents[] = [];
  let atOnce: 'no_agent' | null = null;
  const driver: Driver = { info: claudeCode().info, start(_, on) { runs.push(on); if (atOnce) on.closed(atOnce); return { send() {}, stop() {} }; } };
  const chat = new Chat({ dir: tempDir(t), driver });
  chat.send('One');
  chat.stop();
  chat.send('Two');
  const [old, now] = runs as [AgentEvents, AgentEvents];
  now.state('working');
  const before = JSON.stringify(chat.messages);
  old.state('idle'); old.said('Late'); old.did('Late'); old.closed('failed');
  assert.deepEqual([chat.state, JSON.stringify(chat.messages)], ['working', before]);
  now.said('Here');
  assert.equal(chat.messages.at(-1)!.text, 'Here');
  chat.stop();
  atOnce = 'no_agent';
  chat.send('Three');
  assert.equal(chat.state, 'no_agent');
  atOnce = null;
  chat.send('Four');
  assert.deepEqual([chat.state, runs.length], ['starting', 4], 'the next message starts it again');
});

test('tasks are taken out of a reply, and only for known places', () => {
  assert.deepEqual(readTasks('Found 3.\n\n[[review: Approve 3 listings]]\n[[ Browser : Solve the CAPTCHA ]]'), { text: 'Found 3.', tasks: [{ where: 'review', text: 'Approve 3 listings' }, { where: 'browser', text: 'Solve the CAPTCHA' }] });
  assert.deepEqual(readTasks('[[https: evil.test]] ok'), { text: 'evil.test ok', tasks: [] });
  assert.equal(readTasks('[[review: a]][[review: b]][[review: c]][[review: d]]').tasks.length, 3);
});

test('activity lines never show what was typed', () => {
  assert.equal(describe('mcp__claude-in-chrome__computer', { action: 'type', text: PERSON.street }), null);
  assert.equal(describe('mcp__claude-in-chrome__navigate', { url: 'www.spokeo.com/Quillon-Testerby' }), 'Opened spokeo.com');
  assert.equal(describe('mcp__claude-in-chrome__browser_batch', { actions: [{ name: 'navigate', input: { url: 'https://radaris.com/p/x' } }] }), 'Opened radaris.com');
});
