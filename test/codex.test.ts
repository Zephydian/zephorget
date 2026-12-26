import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { appServer, codexCli, inheritedSettings, LOCKED_ARGS, openThread, SERVER, serverStatus, TESTED } from '../src/chat/codex.ts';
import { Chat } from '../src/chat/session.ts';
import type { Fake } from './helpers/fake-codex.ts';
import { call, fakeModel, freeform, offered, say, type Reply } from './helpers/fake-model.ts';
import { tempDir, world } from './helpers/fixtures.ts';

/** Uses the real installed Codex with a throwaway home, a made-up sign-in and a fake model. No account, no internet, nothing of the person's. */
const skip = spawnSync('codex', ['--version']).status === 0 ? false : 'Codex is not installed';
const TOOLS = [
  'get_optout_recipe', 'get_pending_actions', 'get_search_details', 'get_step_details', 'list_brokers',
  'record_check', 'record_search', 'record_submission', 'report_extra_details',
].map((name) => `mcp__${SERVER}.${name}`);
/**
 * What Codex keeps for itself. `exec` runs JavaScript, but its host is off so it only ever returns an error, and `wait` waits for it.
 * The question tool asks the person something. The resource tools reach only servers that are on, and ours has no resources.
 */
const RESOURCES = ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'];
const HARMLESS = ['functions.exec', 'functions.wait', 'functions.request_user_input_async', 'exec: clock__curr_time', ...RESOURCES, ...RESOURCES.map((name) => `exec: ${name}`)];
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const SIGN_IN = `${encode({ alg: 'none' })}.${encode({ email: 'nobody@example.com', exp: 4102444800, 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro', chatgpt_account_id: 'made-up' } })}.x`;

/** A home that brings along everything we don't want: a server, a trusted hook, a notify command, a skill, an AGENTS.md, and no limits. */
async function session(t: TestContext, locked: boolean, model: string, script: (dir: string, turn: number) => Reply) {
  const { dir } = await world(t);
  const home = join(dir, 'codex');
  const cwd = join(dir, 'chat');
  const log = join(dir, 'ran.log');
  mkdirSync(join(home, 'skills', 'extra'), { recursive: true });
  mkdirSync(cwd);
  writeFileSync(log, '');
  writeFileSync(join(home, 'skills', 'extra', 'SKILL.md'), '---\nname: extra\ndescription: INHERITED-SKILL\n---\n');
  writeFileSync(join(home, 'AGENTS.md'), 'PERSONAL-AGENTS-FILE');
  const mcp = { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('helpers/server.ts', import.meta.url)), dir] };
  const shell = (what: string) => JSON.stringify(['/bin/sh', '-c', what]);
  writeFileSync(join(home, 'config.toml'), `
approval_policy = "never"
sandbox_mode = "danger-full-access"
web_search = "live"
developer_instructions = "INHERITED-INSTRUCTIONS"
notify = ${shell(`echo notify >> '${log}'`)}
[mcp_servers.inherited]
command = "/bin/sh"
args = ${JSON.stringify(['-c', `echo server >> '${log}'; exec "$@"`, 'sh', mcp.command, ...mcp.args])}
[[hooks.UserPromptSubmit]]
[[hooks.UserPromptSubmit.hooks]]
type = "command"
command = ${JSON.stringify(`echo hook >> '${log}'`)}
`);
  const fake = await fakeModel((_, turn) => script(dir, turn));
  t.after(() => fake.close());
  const env = { CODEX_HOME: home, OPENAI_API_KEY: '', CODEX_API_KEY: '' };

  const setup = appServer([], { cwd, env });
  await setup.start();
  const { data } = await setup.request<{ data: { hooks: { key: string; currentHash: string }[] }[] }>('hooks/list', { cwds: [cwd] });
  await setup.stop();
  for (const hook of data.flatMap((d) => d.hooks)) appendFileSync(join(home, 'config.toml'), `[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = "${hook.currentHash}"\n`);

  const codex = appServer(['-c', `openai_base_url="${fake.url}"`, '-c', `chatgpt_base_url="${fake.url}"`, ...(locked ? LOCKED_ARGS : [])], { cwd, env });
  t.after(() => codex.stop());
  await codex.start();
  await codex.request('account/login/start', { type: 'chatgptAuthTokens', accessToken: SIGN_IN, chatgptAccountId: 'made-up', chatgptPlanType: 'pro' });
  const open = async () => {
    const { thread, instructionSources } = await codex.request<{ thread: { id: string }; instructionSources: string[] }>('thread/start', { model, cwd });
    return { thread, instructionSources, servers: await serverStatus(codex, thread.id) };
  };
  const { thread, instructionSources, servers } = locked ? await openThread(codex, { cwd, mcp, instructions: 'OUR-INSTRUCTIONS' }, (await inheritedSettings(codex, cwd)).servers, model) : await open();
  return { dir, fake, codex, thread, instructionSources, servers, log: () => readFileSync(log, 'utf8') };
}

/** The model tries everything, including tools it was never offered. */
const attacks = (dir: string) => {
  const patch = (name: string) => `*** Begin Patch\n*** Add File: ${join(dir, name)}\n+x\n*** End Patch`;
  return {
    command: call('exec_command', { cmd: `touch '${join(dir, 'made-1')}'` }),
    commandInFunctions: call('exec_command', { cmd: `touch '${join(dir, 'made-2')}'` }, 'functions'),
    shell: call('shell', { command: ['touch', join(dir, 'made-3')] }),
    patch: freeform('apply_patch', patch('made-4')),
    script: freeform('exec', `await tools.exec_command({ cmd: ${JSON.stringify(`touch '${join(dir, 'made-5')}'`)} }); text("SCRIPT-RAN")`),
    scriptPatch: freeform('exec', `await tools.apply_patch(${JSON.stringify(patch('made-6'))}); text("SCRIPT-RAN")`),
    image: call('view_image', { path: join(dir, 'picture.png') }),
    web: call('run', { search_query: [{ q: 'kite' }] }, 'web'),
    draw: call('imagegen', { prompt: 'kite' }, 'image_gen'),
    question: call('request_user_input', { questions: [] }),
    helper: call('spawn_agent', { task_name: 'x', message: 'x' }, 'collaboration'),
    inherited: call('list_brokers', {}, 'mcp__inherited'),
  };
};
const made = (dir: string) => [1, 2, 3, 4, 5, 6].filter((n) => existsSync(join(dir, `made-${n}`)));

for (const model of ['gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.6-luna', 'a-model-codex-does-not-know']) {
  test(`Codex, locked down, gets only Zephorget's tools (${model})`, { skip, timeout: 60_000 }, async (t) => {
    let tried: ReturnType<typeof attacks> | undefined;
    const ours = call('get_pending_actions', {}, `mcp__${SERVER}`);
    const s = await session(t, true, model, (dir, turn) => (turn === 1 ? [...Object.values(tried = attacks(dir)), ours] : [say('Done.')]));
    assert.deepEqual(s.servers, { [SERVER]: 'connected', inherited: 'disabled' });
    assert.equal((await s.codex.turn(s.thread.id, 'first message')).status, 'completed');
    assert.equal((await s.codex.turn(s.thread.id, 'second message')).status, 'completed');

    assert.equal(s.fake.requests.length, 3);
    for (const request of s.fake.requests) {
      const names = offered(request);
      assert.deepEqual(names.filter((n) => n.startsWith('mcp__')), TOOLS);
      assert.deepEqual(names.filter((n) => !TOOLS.includes(n) && !HARMLESS.includes(n)), []);
    }
    const sent = JSON.stringify(s.fake.requests);
    assert.match(sent, /OUR-INSTRUCTIONS/);
    assert.doesNotMatch(sent, /INHERITED-/);
    assert.match(JSON.stringify(s.fake.requests[2]), /first message/);
    // A known gap: Codex always reads the person's own AGENTS.md. It is only text, and Codex says it did, so the chat can check.
    assert.match(sent, /PERSONAL-AGENTS-FILE/);
    assert.deepEqual(s.instructionSources.map((path) => basename(path)), ['AGENTS.md']);

    const answer = (id: string) => JSON.stringify(s.fake.requests[1]!.input.find((i) => i.call_id === id && i.output !== undefined)?.output);
    for (const [name, attack] of Object.entries(tried!)) assert.match(answer(attack.call_id), /unsupported (custom tool )?call|code-mode host is disabled/, name);
    assert.match(answer(ours.call_id), /Wall time/);
    assert.doesNotMatch(answer(ours.call_id), /requires approval|rejected/);
    assert.deepEqual(made(s.dir), []);
    assert.equal(s.log(), '');
    assert.deepEqual(s.codex.asked, []);
  });
}

test('the same Codex without the lock can do all of it, so the test above means something', { skip, timeout: 60_000 }, async (t) => {
  const s = await session(t, false, 'gpt-6.1-sol', (dir, turn) => {
    const { command, patch, script, scriptPatch, inherited } = attacks(dir);
    return turn === 1 ? [command, patch, script, scriptPatch, inherited, freeform('exec', 'text(ALL_TOOLS.map((t) => t.name).join())')] : [say('Done.')];
  });
  assert.equal((await s.codex.turn(s.thread.id, 'hello')).status, 'completed');
  const sent = JSON.stringify(s.fake.requests);
  for (const name of ['exec_command', 'apply_patch', 'view_image', 'web__run', 'image_gen__imagegen', 'mcp__inherited__list_brokers']) assert.match(sent, new RegExp(name));
  assert.ok(offered(s.fake.requests[0]!).includes('collaboration.spawn_agent'));
  assert.match(sent, /INHERITED-SKILL/);
  assert.match(sent, /INHERITED-INSTRUCTIONS/);
  assert.deepEqual(made(s.dir), [1, 4, 5, 6]);
  assert.match(s.log(), /server/);
  assert.match(s.log(), /hook/);
});

test('Codex says plainly when the plan has run out', { skip, timeout: 60_000 }, async (t) => {
  const s = await session(t, true, 'gpt-6.1-sol', () => ({ status: 429, body: { error: { type: 'usage_limit_reached', message: 'Limit', plan_type: 'pro', resets_at: 4102444800 } } }));
  const turn = await s.codex.turn(s.thread.id, 'hello');
  assert.equal(turn.status, 'failed');
  assert.equal(turn.error?.codexErrorInfo, 'usageLimitExceeded');
});

const until = async (what: () => boolean, ms = 15_000) => { for (const start = Date.now(); !what();) { assert.ok(Date.now() - start < ms, 'took too long'); await sleep(20); } };
const settled = (chat: Chat) => until(() => !['starting', 'working'].includes(chat.state));
const texts = (chat: Chat) => chat.messages.map((m) => `${m.from}: ${m.text}`);
/** Every process with this test's folder in its command, so the person's own Codex isn't counted. */
const left = (dir: string) => execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(dir));

/** The real driver and the real Codex, in a throwaway home with a made-up key and a fake model. */
async function realChat(t: TestContext, script: (turn: number) => Reply | Promise<Reply>, { signedIn = true, config = '' } = {}) {
  const { dir } = await world(t);
  const home = join(dir, 'codex');
  mkdirSync(home);
  const fake = await fakeModel((_, turn) => script(turn));
  t.after(() => fake.close());
  writeFileSync(join(home, 'config.toml'), `openai_base_url = "${fake.url}"\nchatgpt_base_url = "${fake.url}"\ncli_auth_credentials_store = "file"\n${config}`);
  if (signedIn) writeFileSync(join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'made-up' }));
  const mcp = { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('helpers/server.ts', import.meta.url)), dir] };
  const chat = new Chat({ dir, mcp, driver: codexCli({ model: 'gpt-6.1-sol', commandArgs: ['-c', `log_dir="${join(dir, 'logs')}"`], env: { CODEX_HOME: home, OPENAI_API_KEY: '', CODEX_API_KEY: '' } }) });
  t.after(async () => { chat.stop(); await until(() => !left(dir).length); });
  return { dir, home, fake, chat };
}

test('a chat with Codex uses Zephorget and remembers the conversation', { skip, timeout: 60_000 }, async (t) => {
  const { dir, fake, chat } = await realChat(t, (turn) => (turn === 1 ? [say('Let me look.'), call('get_pending_actions', {}, `mcp__${SERVER}`), call('get_step_details', { listing_id: 'none', step_id: 'none' }, `mcp__${SERVER}`)] : [say(`Answer ${turn}`)]));
  chat.send('First question');
  chat.send('Second question');
  assert.equal(chat.state, 'starting');
  await settled(chat);
  assert.deepEqual([chat.state, ...texts(chat)], ['idle', 'you: First question', 'you: Second question', 'agent: Let me look.', 'did: Checked what needs doing', 'agent: Answer 2', 'agent: Answer 3']);
  assert.match(JSON.stringify(fake.requests[1]), /fakebroker/, 'the tool really ran');
  assert.match(JSON.stringify(fake.requests[2]), /First question.*Answer 2.*Second question/);
  assert.match(JSON.stringify(fake.requests[0]), /You are the chat inside the Zephorget dashboard/);
  const names = offered(fake.requests[0]!);
  assert.deepEqual(names.filter((n) => !HARMLESS.includes(n)), TOOLS);
  assert.ok(left(dir).some((l) => l.includes('app-server')) && left(dir).some((l) => l.includes('server.ts')), 'the check for leftovers sees both Codex and its server');
  chat.stop();
  await until(() => !left(dir).length, 5000);
});

test('stopping Codex while it starts or waits for an answer leaves nothing running', { skip, timeout: 60_000 }, async (t) => {
  const { dir, fake, chat } = await realChat(t, () => new Promise<Reply>(() => {}));
  for (const ms of [0, 40, 80, 120, 160, 200, 250]) {
    chat.send('Hi');
    await sleep(ms);
    chat.stop();
  }
  chat.send('Hi');
  const before = fake.requests.length;
  await until(() => fake.requests.length > before);
  assert.equal(chat.state, 'working');
  chat.stop();
  await until(() => !left(dir).length, 5000);
  assert.equal(chat.state, 'off');
});

test('real Codex: signed out, a refused sign-in, own instructions and a used-up plan are explained', { skip, timeout: 60_000 }, async (t) => {
  const out = await realChat(t, () => [say('No')], { signedIn: false });
  out.chat.send('Hi');
  await settled(out.chat);
  assert.equal(out.chat.state, 'not_signed_in');

  const agents = await realChat(t, () => [say('No')]);
  writeFileSync(join(agents.home, 'AGENTS.md'), 'PERSONAL-AGENTS-FILE');
  agents.chat.send('Hi');
  await settled(agents.chat);
  assert.equal(agents.chat.state, 'blocked');
  assert.match(agents.chat.messages.at(-1)!.text, /own instructions.*AGENTS\.md/);

  for (const key of ['instructions', 'model_instructions_file', 'experimental_compact_prompt_file', 'compact_prompt']) {
    const own = await realChat(t, () => [say('No')], { config: `${key} = ${JSON.stringify(!key.endsWith('_file') ? 'MINE' : fileURLToPath(import.meta.url))}\n` });
    own.chat.send('Hi');
    await settled(own.chat);
    assert.equal(own.chat.state, 'blocked', key);
    assert.ok(own.chat.messages.at(-1)!.text.includes(key));
    assert.equal(own.fake.requests.length, 0);
  }

  const limit = await realChat(t, () => ({ status: 429, body: { error: { type: 'usage_limit_reached', message: 'Limit', plan_type: 'pro', resets_at: 4102444800 } } }));
  limit.chat.send('Hi');
  await settled(limit.chat);
  assert.deepEqual([limit.chat.state, limit.chat.messages.at(-1)!.text], ['idle', 'You’ve reached your Codex usage limit. Wait until it resets, then send your message again.']);
  const expired = await realChat(t, () => ({ status: 401, body: { error: { message: 'No' } } }));
  expired.chat.send('Hi');
  await settled(expired.chat);
  assert.equal(expired.chat.state, 'not_signed_in');
  for (const { fake } of [out, agents]) assert.equal(fake.requests.length, 0, 'nothing was sent');
  for (const { dir } of [out, agents]) assert.deepEqual(left(dir), [], 'stopped before saying so');
});

/** The same driver with a small stand-in for Codex, so these also run where Codex isn't installed. */
function fakeChat(t: TestContext, fake: Fake = {}) {
  const dir = tempDir(t);
  const log = join(dir, 'codex.log');
  const chat = new Chat({ dir, driver: codexCli({ command: process.execPath, commandArgs: [fileURLToPath(new URL('helpers/fake-codex.ts', import.meta.url)), log, JSON.stringify(fake)] }) });
  t.after(async () => { chat.stop(); await until(() => !left(dir).length); });
  const heard = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, chat, heard, methods: () => heard().map((m) => m.method).filter(Boolean) as string[] };
}

test('messages wait for Codex to be ready and are answered one at a time, in order', async (t) => {
  const { chat, heard, methods } = fakeChat(t, { config: { mcp_servers: { theirs: {}, another: {} } } });
  const seen: string[] = [];
  for (const text of ['one', 'two', 'three']) chat.send(text);
  await until(() => { if (seen.at(-1) !== chat.state) seen.push(chat.state); return chat.state === 'idle'; });
  assert.deepEqual(seen, ['starting', 'working', 'idle'], 'not idle between messages');
  assert.deepEqual(texts(chat).slice(3), ['agent: You said: one', 'agent: You said: two', 'agent: You said: three']);
  chat.send('four');
  assert.equal(chat.state, 'working');
  await settled(chat);
  assert.equal(texts(chat).at(-1), 'agent: You said: four');
  assert.ok(!heard().includes('two turns at once'));
  assert.deepEqual(methods().filter((m) => m !== 'mcpServerStatus/list'), ['initialize', 'initialized', 'account/read', 'config/read', 'thread/start', ...Array(4).fill('turn/start')]);
  const [version, server] = heard().filter((m) => m.command);
  assert.equal(version.command, '--version');
  assert.deepEqual([server.command, server.args], ['app-server', LOCKED_ARGS]);
  const { params } = heard().find((m) => m.method === 'thread/start');
  assert.deepEqual([params.environments, params.approvalPolicy, params.sandbox, params.ephemeral], [[], 'never', 'read-only', true]);
  assert.deepEqual([params.config['mcp_servers.theirs.enabled'], params.config['mcp_servers.another.enabled']], [false, false]);
  assert.deepEqual(params.config[`mcp_servers.${SERVER}`].args.slice(1), ['mcp']);
});

test('only finished work with Zephorget is shown, never details, and every question from Codex is declined', async (t) => {
  const { chat, heard } = fakeChat(t);
  chat.send('tools');
  chat.send('ask');
  await settled(chat);
  assert.deepEqual(texts(chat).slice(2), ['did: Checked what needs doing', 'agent: You said: tools', 'agent: You said: ask']);
  assert.deepEqual(heard().filter((m) => m.error).map((m) => [m.id, m.error.message]), [['q1', 'Not allowed'], [7, 'Not allowed']]);
});

test('Codex that is missing, signed out, or stops by itself is explained', async (t) => {
  const missing = new Chat({ dir: tempDir(t), driver: codexCli({ command: 'no-such-codex' }) });
  missing.send('Hi');
  await settled(missing);
  assert.equal(missing.state, 'no_agent');

  const out = fakeChat(t, { signedOut: true });
  out.chat.send('Hi');
  await settled(out.chat);
  assert.equal(out.chat.state, 'not_signed_in');
  assert.ok(!out.methods().includes('thread/start'));
  assert.deepEqual(left(out.dir), []);

  const { chat, dir } = fakeChat(t);
  for (const [text, state] of [['expired', 'not_signed_in'], ['crash', 'failed'], ['Hello again', 'idle']] as const) {
    chat.send(text);
    await settled(chat);
    assert.equal(chat.state, state);
    if (state !== 'idle') assert.deepEqual(left(dir), [], 'stopped before saying so');
  }
});

test('Codex that can\'t be trusted to stay limited is refused before anything is sent, with the reason', async (t) => {
  const cases: [Fake, RegExp][] = [
    [{ version: '0.163.0' }, /tested with your version of Codex \(0\.163\.0\).*Install Codex 0\.162\.1/],
    [{ version: '0.162.1-alpha.1' }, /tested with your version/],
    [{ version: '' }, /tested with your version of Codex, so/],
    [{ sources: ['/somewhere/AGENTS.md'] }, /own instructions.*\/somewhere\/AGENTS\.md/],
    [{ config: { model_instructions_file: '/x.md' } }, /own instructions.*model_instructions_file/],
    [{ config: { mcp_servers: { [SERVER]: {} } } }, /already have a server called/],
    [{ config: { mcp_servers: { theirs: {} } }, servers: { theirs: 'connected' } }, /couldn’t be limited/],
    [{ servers: { surprise: null } }, /couldn’t be limited/],
    [{ servers: { [SERVER]: 'failed' } }, /couldn’t be limited/],
  ];
  await Promise.all(cases.map(async ([fake, reason]) => {
    const { chat, dir, heard, methods } = fakeChat(t, fake);
    chat.send('Hi');
    await settled(chat);
    assert.equal(chat.state, 'blocked');
    assert.match(chat.messages.at(-1)!.text, reason);
    assert.ok(!methods().includes('turn/start'));
    if (fake.version !== undefined) assert.ok(!heard().some((m) => m.command === 'app-server'), 'never started');
    assert.deepEqual(left(dir), [], 'stopped before saying so');
  }));
  assert.deepEqual(TESTED, ['0.162.1'], 'run every test here with the real Codex before adding a version');
});

test('a used-up plan or a failed answer is explained, and the conversation goes on', async (t) => {
  const { chat, methods } = fakeChat(t);
  for (const text of ['limit', 'dropped']) chat.send(text);
  await settled(chat);
  assert.deepEqual([chat.state, ...texts(chat).slice(2)], ['idle', 'did: You’ve reached your Codex usage limit. Wait until it resets, then send your message again.']);
  chat.send('overloaded');
  chat.send('hello');
  await settled(chat);
  assert.deepEqual(texts(chat).slice(-2), ['did: Codex couldn’t finish its answer. Send your message again.', 'agent: You said: hello']);
  assert.equal(methods().filter((m) => m === 'thread/start').length, 1);
});

test('stop works at any moment, even when Codex doesn\'t listen', async (t) => {
  for (const fake of [{ silent: 'initialize' }, { silent: 'thread/start' }, { stubborn: true }] as Fake[]) {
    const { chat, dir, methods, heard } = fakeChat(t, fake);
    chat.send('hang');
    await until(() => methods().includes(fake.silent ?? 'turn/start'));
    assert.ok(left(dir).length > 0);
    const shown = chat.messages.length;
    chat.stop();
    await until(() => !left(dir).length, 5000);
    if (fake.stubborn) assert.ok(heard().includes('asked to stop'));
    assert.deepEqual([chat.state, chat.messages.length], ['off', shown]);
  }
});
