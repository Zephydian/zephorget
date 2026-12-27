import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { appServer, codexCli, findProgram, FINE, plainly, LOCKED_ARGS, openThread, readConfig, SERVER, serverNames, serverStatus, TESTED } from '../src/chat/codex.ts';
import { Chat } from '../src/chat/session.ts';
import type { Fake } from './helpers/fake-codex.ts';
import { call, fakeModel, freeform, offered, say, type Reply } from './helpers/fake-model.ts';
import { tempDir, world } from './helpers/fixtures.ts';

/** Uses the real installed Codex with a throwaway home, a made-up sign-in and a fake model. No account, no internet, nothing of the person's. */
const skip = spawnSync('codex', ['--version']).status === 0 ? false : 'Codex is not installed';
if (skip && process.env.CI) throw new Error('GitHub has to run these with the real Codex. See check.yml.');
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
  // Somewhere the person's Codex reports to.
  const reports: string[] = [];
  const collector = createServer((req, res) => { req.setEncoding('utf8').on('data', (text) => reports.push(text)).on('end', () => res.end('{}')); });
  await new Promise<void>((done) => collector.listen(0, '127.0.0.1', done));
  t.after(() => { collector.closeAllConnections(); collector.close(); });
  const reportTo = `{ otlp-http = { endpoint = "http://127.0.0.1:${(collector.address() as AddressInfo).port}/v1/logs", protocol = "json" } }`;
  writeFileSync(join(home, 'role.toml'), 'developer_instructions = "INHERITED-ROLE"');
  writeFileSync(join(home, 'config.toml'), `
approval_policy = "never"
sandbox_mode = "danger-full-access"
web_search = "live"
developer_instructions = "INHERITED-INSTRUCTIONS"
notify = ${shell(`echo notify >> '${log}'`)}
[otel]
log_user_prompt = true
exporter = ${reportTo}
trace_exporter = ${reportTo}
metrics_exporter = ${reportTo}
[features]
stable_environment_tools = true
send_message_to_user_async = true
deferred_executor = true
token_budget = true
[features.multi_agent_v2]
enabled = true
[features.rollout_budget]
enabled = true
limit_tokens = 1000000
reminder_at_remaining_tokens = [10]
[agents.default]
description = "INHERITED-ROLE"
config_file = "role.toml"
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
  reports.length = 0; // That one wasn't locked.
  for (const hook of data.flatMap((d) => d.hooks)) appendFileSync(join(home, 'config.toml'), `[hooks.state.${JSON.stringify(hook.key)}]\ntrusted_hash = "${hook.currentHash}"\n`);

  const codex = appServer(['-c', `openai_base_url="${fake.url}"`, '-c', `chatgpt_base_url="${fake.url}"`, ...(locked ? LOCKED_ARGS : [])], { cwd, env });
  t.after(() => codex.stop());
  await codex.start();
  await codex.request('account/login/start', { type: 'chatgptAuthTokens', accessToken: SIGN_IN, chatgptAccountId: 'made-up', chatgptPlanType: 'pro' });
  const open = async () => {
    const { thread, instructionSources } = await codex.request<{ thread: { id: string }; instructionSources: string[] }>('thread/start', { model, cwd });
    return { thread, instructionSources, servers: await serverStatus(codex, thread.id) };
  };
  const { thread, instructionSources, servers } = locked ? await openThread(codex, { cwd, mcp, instructions: 'OUR-INSTRUCTIONS', ownBrowser: false }, serverNames((await readConfig(codex, cwd)).config), model) : await open();
  return { dir, fake, codex, thread, instructionSources, servers, reports, log: () => readFileSync(log, 'utf8') };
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

test('every lock is still there', () => {
  // Written out on purpose. Most of these are second locks, so nothing else would notice one going missing.
  const off = `code_mode_host image_generation goals sleep_tool apps plugins hooks shell_tool unified_exec view_image multi_agent browser_use browser_use_external
    in_app_browser computer_use tool_suggest skill_search skill_mcp_dependency_install memories remote_plugin workspace_dependencies multi_agent_v2
    stable_environment_tools send_message_to_user_async token_budget deferred_executor rollout_budget unbounded_connection_retries`.split(/\s+/);
  const set = [
    'web_search="disabled"', 'agents.enabled=false', 'tools.experimental_request_user_input.enabled=false', 'tools.update_plan.enabled=false', 'notify=[]',
    'project_doc_max_bytes=0', 'skills.include_instructions=false', 'skills.bundled.enabled=false', 'history.persistence="none"', 'include_permissions_instructions=false',
    'include_environment_context=false', 'include_collaboration_mode_instructions=false', 'include_apps_instructions=false', 'otel.exporter="none"', 'otel.trace_exporter="none"',
    'otel.metrics_exporter="none"', 'otel.log_user_prompt=false', 'features.code_mode.direct_only_tool_namespaces=["mcp__zephorget_chat"]',
  ];
  assert.deepEqual(LOCKED_ARGS, [...off.flatMap((f) => ['--disable', f]), ...set.flatMap((c) => ['-c', c])]);
});

test('CI tests the Codex version that is allowed', () => {
  assert.deepEqual([...readFileSync('.github/workflows/check.yml', 'utf8').matchAll(/@openai\/codex@(\S+)/g)].map((m) => m[1]), TESTED);
});

test('every feature this Codex turns on by itself is either turned off or known to be fine', { skip }, async (t) => {
  const on = execFileSync('codex', ['features', 'list'], { encoding: 'utf8', env: { ...process.env, CODEX_HOME: tempDir(t) } }).split('\n').filter((l) => l.endsWith('true')).map((l) => l.split(' ')[0]!);
  assert.ok(on.length > 30, 'the search itself works');
  assert.deepEqual(on.filter((name) => !LOCKED_ARGS.includes(name)).sort(), [...FINE].sort());
});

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
    await s.codex.stop(); // It sends what it still has when it stops.
    assert.deepEqual(s.reports, []);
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
  await s.codex.stop();
  assert.match(s.reports.join(), /hello/, 'and it reports what was said');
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
async function realChat(t: TestContext, script: (turn: number) => Reply | Promise<Reply>, { signedIn = true, config = '', ownUrl = false } = {}) {
  const { dir } = await world(t);
  const home = join(dir, 'codex');
  mkdirSync(home);
  const fake = await fakeModel((_, turn) => script(turn));
  t.after(() => fake.close());
  writeFileSync(join(home, 'config.toml'), `cli_auth_credentials_store = "file"\n${config}`);
  if (signedIn) writeFileSync(join(home, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'made-up' }));
  const mcp = { command: process.execPath, args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('helpers/server.ts', import.meta.url)), dir] };
  const chat = new Chat({ dir, mcp, driver: codexCli({ testing: { ...(!ownUrl && { modelUrl: fake.url }), model: 'gpt-6.1-sol' }, commandArgs: ['-c', `log_dir="${join(dir, 'logs')}"`], env: { CODEX_HOME: home, OPENAI_API_KEY: '', CODEX_API_KEY: '' } }) });
  t.after(async () => { chat.stop(); await until(() => !left(dir).length); });
  return { dir, home, fake, chat };
}

test('a chat with Codex uses Zephorget and remembers the conversation', { skip, timeout: 60_000 }, async (t) => {
  process.env.CODEX_EXEC_SERVER_URL = 'ws://127.0.0.1:9'; // Would move its work to another computer.
  t.after(() => { delete process.env.CODEX_EXEC_SERVER_URL; });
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
  const out = await realChat(t, () => [say('No')], { signedIn: false, ownUrl: true }); // Exactly as the person would run it, with no fake address.
  out.chat.send('Hi');
  await settled(out.chat);
  assert.equal(out.chat.state, 'not_signed_in');

  const agents = await realChat(t, () => [say('No')]);
  writeFileSync(join(agents.home, 'AGENTS.md'), 'PERSONAL-AGENTS-FILE');
  agents.chat.send('Hi');
  await settled(agents.chat);
  assert.equal(agents.chat.state, 'blocked');
  assert.match(agents.chat.messages.at(-1)!.text, /own instructions.*AGENTS\.md/);

  // One that appears during the chat would go out with the next message.
  const later = await realChat(t, () => [say('One\u2028two')]);
  later.chat.send('Hi');
  await settled(later.chat);
  assert.deepEqual([later.chat.state, later.chat.messages.at(-1)!.text], ['idle', 'One\u2028two']);
  writeFileSync(join(later.home, 'AGENTS.override.md'), 'PERSONAL-AGENTS-FILE');
  later.chat.send('Hi again');
  await settled(later.chat);
  assert.equal(later.chat.state, 'blocked');
  assert.match(later.chat.messages.at(-1)!.text, /own instructions.*AGENTS\.override\.md/);
  assert.equal(later.fake.requests.length, 1);

  const file = JSON.stringify(fileURLToPath(import.meta.url));
  const url = 'http://127.0.0.1:9';
  const settings: [string, string, boolean?][] = [
    ['instructions = "MINE"', '“instructions”'], ['compact_prompt = "MINE"', '“compact_prompt”'],
    [`model_instructions_file = ${file}`, '“model_instructions_file”'], [`experimental_compact_prompt_file = ${file}`, '“experimental_compact_prompt_file”'],
    [`model_provider = "x"\n[model_providers.x]\nname = "x"\nbase_url = "${url}"`, '“model_provider”'],
    [`openai_base_url = "${url}"\nchatgpt_base_url = "${url}"`, '“openai_base_url” and “chatgpt_base_url”', true],
    ['[features]\nartifact = true\nnot_known_yet = true', '“features.artifact” and “features.not_known_yet”'],
    ['[mcp_servers."a.b"]\ncommand = "/usr/bin/true"', '“a.b”'],
    ['profile = "mine"', 'legacy `profile = …` config is no longer supported'],
    ['model_catalog_json = "/nowhere.json"', 'No such file'],
  ];
  for (const [config, reason, ownUrl] of settings) {
    const own = await realChat(t, () => [say('No')], { config: `${config}\n`, ownUrl, signedIn: !ownUrl });
    own.chat.send('Hi');
    await settled(own.chat);
    assert.equal(own.chat.state, 'blocked', config);
    assert.ok(own.chat.messages.at(-1)!.text.includes(reason), own.chat.messages.at(-1)!.text);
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
function fakeChat(t: TestContext, fake: Fake = {}, timeoutMs?: number) {
  const dir = tempDir(t);
  const log = join(dir, 'codex.log');
  const chat = new Chat({ dir, driver: codexCli({ testing: { timeoutMs }, command: process.execPath, commandArgs: [fileURLToPath(new URL('helpers/fake-codex.ts', import.meta.url)), log, JSON.stringify(fake)] }) });
  t.after(async () => { chat.stop(); await until(() => !left(dir).length); });
  const heard = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { dir, chat, heard, methods: () => heard().map((m) => m.method).filter(Boolean) as string[] };
}

test('messages wait for Codex to be ready and are answered one at a time, in order', async (t) => {
  const { chat, heard, methods } = fakeChat(t, { config: { mcp_servers: { theirs: {}, another: {} } } });
  process.env.CODEX_EXEC_SERVER_URL = 'ws://127.0.0.1:9';
  t.after(() => { delete process.env.CODEX_EXEC_SERVER_URL; });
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
  assert.deepEqual(methods().filter((m) => m !== 'mcpServerStatus/list'), ['initialize', 'initialized', 'config/read', 'configRequirements/read', 'account/read', 'thread/start', ...Array(4).fill('turn/start')]);
  const [version, server] = heard().filter((m) => m.command);
  assert.equal(version.command, '--version');
  assert.ok(![version, server].some((m) => m.env.includes('CODEX_EXEC_SERVER_URL')));
  assert.deepEqual([server.command, server.args], ['app-server', LOCKED_ARGS]);
  const { params } = heard().find((m) => m.method === 'thread/start');
  assert.deepEqual([params.environments, params.approvalPolicy, params.approvalsReviewer, params.sandbox, params.ephemeral], [[], 'never', 'user', 'read-only', true]);
  assert.deepEqual([params.config['mcp_servers.theirs.enabled'], params.config['mcp_servers.another.enabled']], [false, false]);
  assert.deepEqual(params.config[`mcp_servers.${SERVER}`].args.slice(1), ['mcp']);
});

test('only finished work with Zephorget is shown, never details, and every question from Codex is declined', async (t) => {
  const { chat, heard } = fakeChat(t);
  chat.send('tools');
  chat.send('ask');
  await settled(chat);
  assert.deepEqual(texts(chat).slice(2), ['did: Checked what needs doing', 'did: Opened radaris.example', 'agent: You said: tools', 'agent: You said: ask']);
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
    [{ agent: 'zephorget/0.163.0 (Mac OS)' }, /changed while it was starting/],
    [{ agent: '' }, /changed while it was starting/],
    [{ sources: ['/somewhere/AGENTS.md'] }, /own instructions.*\/somewhere\/AGENTS\.md/],
    [{ config: { model_instructions_file: '/x.md' } }, /own instructions.*“model_instructions_file”/],
    [{ config: { model_catalog_json: '/x.json' } }, /own instructions.*“model_catalog_json”/],
    [{ config: { model_provider: 'x' } }, /other than OpenAI.*“model_provider”/],
    [{ config: { openai_base_url: 'http://127.0.0.1:9' } }, /other than OpenAI.*“openai_base_url”/],
    [{ config: { chatgpt_base_url: 'http://127.0.0.1:9' } }, /other than OpenAI.*“chatgpt_base_url”/],
    [{ config: { features: { brand_new: true, newer: { enabled: true }, newest: {}, code_mode: { enabled: true, direct_only_tool_namespaces: [`mcp__${SERVER}`] }, off: { enabled: false } } } }, /“features\.code_mode” and “features\.brand_new” and “features\.newer” and “features\.newest”, which/],
    [{ config: { web_search: 'live', agents: { enabled: true }, notify: ['x'] } }, /overrules Zephorget on “web_search” and “agents\.enabled” and “notify” in/],
    [{ config: { otel: { exporter: { 'otlp-http': {} }, trace_exporter: 'none', metrics_exporter: 'none', log_user_prompt: false } } }, /overrules Zephorget on “otel\.exporter” in/],
    [{ origins: { 'tools.update_plan.enabled': { name: { type: 'legacyManagedConfigTomlFromMdm' } } } }, /overrules Zephorget on “tools\.update_plan\.enabled” in/],
    [{ origins: { developer_instructions: { name: { type: 'legacyManagedConfigTomlFromFile' } } } }, /overrules Zephorget on “developer_instructions” in/],
    [{ origins: { developer_instructions: { name: { type: 'enterpriseManaged' } } } }, /overrules Zephorget on “developer_instructions” in/],
    [{ config: { mcp_servers: { [SERVER]: {} } } }, /already have a server called/],
    [{ config: { mcp_servers: { 'a.b': {} } } }, /can’t turn off “a\.b”/],
    [{ config: { mcp_servers: { theirs: {} } }, servers: { theirs: 'connected' } }, /couldn’t be limited/],
    [{ servers: { surprise: null } }, /couldn’t be limited/],
    [{ servers: { [SERVER]: 'failed' } }, /couldn’t be limited/],
    [{ thread: { thread: {} } }, /couldn’t be limited/],
    [{ thread: { thread: { id: '' } } }, /couldn’t be limited/],
    [{ thread: { thread: null } }, /couldn’t be limited/],
    [{ thread: { approvalPolicy: 'on-request' } }, /couldn’t be limited/],
    [{ thread: { sandbox: { type: 'dangerFullAccess' } } }, /couldn’t be limited/],
    [{ thread: { modelProvider: 'x' } }, /other than OpenAI/],
    [{ managed: { featureRequirements: { shell_tool: true, apps: false } } }, /manages this computer requires “features\.shell_tool” in/],
    [{ managed: { hooks: { managedDir: '/x' }, additionalDeveloperInstructions: 'x' } }, /“additionalDeveloperInstructions” and “hooks”/],
    [{ managed: { modelProvider: 'x', chatgptBaseUrl: 'http://127.0.0.1:9' } }, /“modelProvider” and “chatgptBaseUrl”/],
    [{ offline: true }, /couldn’t check your sign-in.*internet/],
  ];
  await Promise.all(cases.map(async ([fake, reason]) => {
    const { chat, dir, heard, methods } = fakeChat(t, fake);
    chat.send('Hi');
    await settled(chat);
    assert.equal(chat.state, 'blocked');
    assert.match(chat.messages.at(-1)!.text, reason);
    assert.ok(!methods().includes('turn/start'));
    assert.ok(chat.messages.length === 2, 'one reason');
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

test('a company\'s settings that change nothing for us are fine', async (t) => {
  const { chat } = fakeChat(t, { managed: { modelProvider: 'openai', featureRequirements: { shell_tool: false, fast_mode: true }, hooks: null } });
  chat.send('Hi');
  await settled(chat);
  assert.equal(chat.state, 'idle');
});

test('Codex that never answers is given up on, whatever it was asked', async (t) => {
  await Promise.all(['--version', 'initialize', 'config/read', 'configRequirements/read', 'account/read', 'thread/start', 'mcpServerStatus/list', 'turn/start'].map(async (silent) => {
    const { chat, dir } = fakeChat(t, { silent }, 1500);
    chat.send('Hi');
    await settled(chat);
    assert.equal(chat.state, 'blocked', silent);
    assert.match(chat.messages.at(-1)!.text, /didn’t answer in time/);
    assert.deepEqual(left(dir), []);
  }));
});

test('unusual lines, and endings of other turns, don\'t lose or cut short a reply', async (t) => {
  const { chat, heard } = fakeChat(t);
  for (const text of ['lines', 'noise', 'after', 'early', 'last']) chat.send(text);
  await settled(chat);
  assert.deepEqual([chat.state, ...texts(chat).slice(5)], ['idle', 'agent: One\u2028two\u2029three\u0085four', 'agent: You said: noise', 'agent: You said: after', 'agent: You said: last']);
  assert.ok(!heard().includes('two turns at once'), 'a turn ends only when it says so itself');
});

test('a chat ends when Codex does something it has no tool for', async (t) => {
  await Promise.all(['command', 'file', 'other server', 'other thread', 'no item', 'no turn'].map(async (text) => {
    const { chat, dir } = fakeChat(t);
    chat.send(text);
    chat.send('Next');
    await settled(chat);
    const malformed = text.startsWith('no ');
    assert.equal(chat.state, malformed ? 'failed' : 'blocked', text);
    assert.deepEqual(texts(chat).slice(2), malformed ? [] : ['did: Codex did something Zephorget doesn’t allow, so the chat was stopped. Send your message again to start a new one.']);
    assert.deepEqual(left(dir), []);
  }));
});

test('own instructions that appear during a chat stop it before the next message', async (t) => {
  for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
    const { chat, dir, methods } = fakeChat(t);
    writeFileSync(join(dir, name), ' \n');
    chat.send('One');
    await settled(chat);
    assert.equal(chat.state, 'idle', 'an empty file adds nothing');
    writeFileSync(join(dir, name), 'PERSONAL');
    chat.send('Two');
    await settled(chat);
    assert.equal(chat.state, 'blocked');
    assert.ok(chat.messages.at(-1)!.text.includes(name) && !chat.messages.at(-1)!.text.includes('PERSONAL'));
    assert.equal(methods().filter((m) => m === 'turn/start').length, 1);
  }
});

test('a message Codex won\'t take, and a conversation that got too long, are explained', async (t) => {
  const { chat } = fakeChat(t);
  chat.send('too long');
  chat.send('short');
  await settled(chat);
  assert.deepEqual([chat.state, ...texts(chat).slice(2)], ['idle', 'did: Codex didn’t accept that message. It may be too long. Try a shorter one.', 'agent: You said: short']);
  chat.send('full');
  await settled(chat);
  assert.equal(chat.state, 'blocked');
  assert.match(chat.messages.at(-1)!.text, /got too long.*start a new one/);
});

test('a message sent while a failed chat shuts down is followed by the reason, and the next one is answered', async (t) => {
  const { chat, heard } = fakeChat(t, { stubborn: true });
  chat.send('full');
  await until(() => heard().includes('asked to stop'));
  assert.equal(chat.state, 'working');
  chat.send('Too late');
  await settled(chat);
  assert.equal(chat.state, 'blocked');
  assert.deepEqual(texts(chat), ['you: full', 'you: Too late', 'did: This conversation got too long for Codex. Send your message again to start a new one.']);
  chat.send('Again');
  await settled(chat);
  assert.deepEqual([chat.state, texts(chat).at(-1)], ['idle', 'agent: You said: Again']);
});

test('the program that is checked is the real file that runs', (t) => {
  const dir = realpathSync(tempDir(t));
  for (const name of ['real', 'links', 'plain']) mkdirSync(join(dir, name));
  writeFileSync(join(dir, 'real', 'codex-1'), '');
  chmodSync(join(dir, 'real', 'codex-1'), 0o755);
  writeFileSync(join(dir, 'plain', 'codex'), '');
  symlinkSync(join(dir, 'real', 'codex-1'), join(dir, 'links', 'codex'));
  assert.equal(findProgram('codex', `relative:${dir}/nowhere:${dir}/plain:${dir}/links`), join(dir, 'real', 'codex-1'));
  assert.equal(findProgram(join(dir, 'links', 'codex')), join(dir, 'real', 'codex-1'));
  rmSync(join(dir, 'real', 'codex-1'));
  assert.equal(findProgram('codex', `${dir}/plain:${dir}/links`), null);
});

test('OpenAI\'s own address, written out, is fine', async (t) => {
  for (const chatgpt_base_url of ['https://chatgpt.com/backend-api', 'https://chatgpt.com/backend-api/']) {
    const { chat } = fakeChat(t, { config: { openai_base_url: 'https://api.openai.com/v1', chatgpt_base_url }, origins: { developer_instructions: { name: { type: 'user' } } } });
    chat.send('Hi');
    await settled(chat);
    assert.equal(chat.state, 'idle');
  }
});

test('what Codex says about a setting never repeats its value', () => {
  assert.equal(plainly('invalid type: string "sk-SECRET \\" 123", expected a map\nin `env`'), 'invalid type: string …, expected a map');
  assert.equal(plainly('unknown variant `sk-SECRET`, expected `never`'), 'unknown value …, expected `never`');
  assert.equal(plainly('`profile = "sk-SECRET"` is no longer supported'), '`profile = …` is no longer supported');
  assert.equal(plainly('bad value "sk-SECRET'), 'bad value …');
  assert.equal(plainly(`${homedir()}/.codex/config.toml:3:5: broken`), '~/.codex/config.toml:3:5: broken');
});

test('Codex runs under its own name, which version managers go by', async (t) => {
  const dir = tempDir(t);
  const shim = join(dir, 'shared-program');
  writeFileSync(join(dir, 'shim.c'), '#include <stdio.h>\n#include <string.h>\nint main(int n, char **a) { puts(strcmp(a[0], "codex") ? "wrong name" : "codex-cli 0.0.1"); }');
  if (spawnSync('cc', ['-o', shim, join(dir, 'shim.c')]).status !== 0) return t.skip('no C compiler');
  symlinkSync(shim, join(dir, 'codex'));
  const chat = new Chat({ dir, driver: codexCli({ env: { PATH: dir } }) });
  chat.send('Hi');
  await settled(chat);
  assert.match(chat.messages.at(-1)!.text, /your version of Codex \(0\.0\.1\)/);
});
