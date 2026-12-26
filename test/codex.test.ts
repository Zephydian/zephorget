import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appServer, LOCKED_ARGS, LOCKED_THREAD, lockedServers, SERVER } from './helpers/codex.ts';
import { call, fakeModel, freeform, offered, say, type Reply } from './helpers/fake-model.ts';
import { world } from './helpers/fixtures.ts';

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
  const { config } = await codex.request<{ config: { mcp_servers?: Record<string, unknown> } }>('config/read', { cwd });
  const { thread, instructionSources } = await codex.request<{ thread: { id: string }; instructionSources: string[] }>('thread/start', {
    model, cwd, ...(locked && { ...LOCKED_THREAD, developerInstructions: 'OUR-INSTRUCTIONS', config: lockedServers(Object.keys(config.mcp_servers ?? {}), mcp) }),
  });
  const servers = await codex.request<{ data: { name: string; runtimeStatus: string }[] }>('mcpServerStatus/list', { threadId: thread.id });
  return { dir, fake, codex, thread, instructionSources, servers: Object.fromEntries(servers.data.map((s) => [s.name, s.runtimeStatus])), log: () => readFileSync(log, 'utf8') };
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
