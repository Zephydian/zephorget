import { spawn } from 'node:child_process';
import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { didWithZephorget, type AgentSetup, type Driver, type McpCommand } from './driver.ts';

/** Other versions may bring tools these settings don't turn off. Add one only after test/codex.test.ts passes with it, and update check.yml. */
export const TESTED = ['0.162.1'];

/** The name matters: one the person already uses in their own Codex would be merged with ours. */
export const SERVER = 'zephorget_chat';

/**
 * Turns off everything Codex brings along. An unknown name stops Codex from starting, which is what we want.
 * Keep features here: a `features` object in a thread's own config quietly turns them back on.
 */
const OFF = [
  'code_mode_host', 'image_generation', 'goals', 'sleep_tool', 'apps', 'plugins', 'hooks', // Each of these adds something.
  'shell_tool', 'unified_exec', 'view_image', 'multi_agent', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use',
  'tool_suggest', 'skill_search', 'skill_mcp_dependency_install', 'memories', 'remote_plugin', 'workspace_dependencies', // A second lock.
  'multi_agent_v2', 'stable_environment_tools', 'send_message_to_user_async', 'token_budget', 'deferred_executor', 'rollout_budget', // Off unless the person turned them on.
  'unbounded_connection_retries', // Without internet it would try forever.
];
/** Everything else that is on in a tested Codex. Any other feature the person turned on is refused, so an unknown one is too. */
export const FINE = [
  'api_key_model_discovery', 'auth_elicitation', 'browser_annotation_api', 'browser_use_full_cdp_access', 'collaboration_modes', 'compaction_image_budget',
  'content_item_kinds', 'daemon_auto_start', 'enable_request_compression', 'fast_mode', 'guardian_approval', 'guardian_reuse_parent_compaction',
  'in_app_chat', 'in_app_dictation', 'in_app_local_automation', 'in_app_updates', 'in_app_voice', 'instant_interrupt', 'item_ids', 'mentions_v2',
  'plugin_sharing', 'realtime_conversation', 'resize_all_images', 'shell_snapshot', 'sqlite', 'steer', 'system_proxy_fallback', 'terminal_resize_reflow',
  'tool_call_mcp_elicitation', 'tool_search_always_defer_mcp_tools', 'tui_app_server', 'ultrafast_mode', 'unified_exec_tty', 'unified_exec_zsh_fork',
  'worktrees', 'write_stdin_approval',
];
export const LOCKED_ARGS = [
  ...OFF.flatMap((f) => ['--disable', f]),
  ...[
    'web_search="disabled"', 'agents.enabled=false', 'tools.experimental_request_user_input.enabled=false', 'tools.update_plan.enabled=false',
    'notify=[]', 'project_doc_max_bytes=0', 'skills.include_instructions=false', 'skills.bundled.enabled=false', 'history.persistence="none"',
    'include_permissions_instructions=false', 'include_environment_context=false', 'include_collaboration_mode_instructions=false', 'include_apps_instructions=false',
    'otel.exporter="none"', 'otel.trace_exporter="none"', 'otel.metrics_exporter="none"', 'otel.log_user_prompt=false',
    `features.code_mode.direct_only_tool_namespaces=["mcp__${SERVER}"]`,
  ].flatMap((c) => ['-c', c]),
];
/** `environments: []` is the main lock: the thread gets no computer to run commands or open files on. */
const LOCKED_THREAD = { environments: [], ephemeral: true, approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'read-only' };
/** The person's own MCP servers can't be left out, only turned off by name. */
const lockedServers = (inherited: string[], mcp: McpCommand) => ({
  ...Object.fromEntries(inherited.map((name) => [`mcp_servers.${name}.enabled`, false])),
  [`mcp_servers.${SERVER}`]: { ...mcp, required: true, default_tools_approval_mode: 'approve' },
});
/** Codex's own three tools for reading what MCP servers offer. They reach only servers that are on, and ours offers nothing. */
const RESOURCE_TOOLS = ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'];

export interface CodexOptions {
  command?: string; commandArgs?: string[]; env?: NodeJS.ProcessEnv;
  /** Only for tests, and only from code: nothing the person sets reaches this. `modelUrl` is the fake model's address. */
  testing?: { modelUrl?: string; model?: string; timeoutMs?: number };
}
interface Launch { cwd: string; command?: string; commandArgs?: string[]; env?: NodeJS.ProcessEnv; timeoutMs?: number }
interface Item { type: string; text?: string; server?: string; tool?: string; status?: string; arguments?: unknown }
export interface Turn { id: string; status: string; error: { message: string; codexErrorInfo: unknown } | null }
interface Message { id?: number | string; method?: string; params?: { threadId?: string; turn?: Turn; item?: Item } | null; result?: unknown; error?: { message?: string } }

/** Why a chat ended before the person stopped it. A blocked one has a reason to show. */
class Ended extends Error {
  readonly why: 'no_agent' | 'not_signed_in' | 'blocked';
  constructor(why: Ended['why'], reason = '') { super(reason); this.why = why; }
}
const blocked = (reason: string) => new Ended('blocked', reason);
/** Codex answered a request with an error. */
class Declined extends Error {}

async function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(blocked('Codex didn’t answer in time. Check your internet connection, then send your message again.')), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** The one real file behind a command, so the Codex that was checked is the Codex that runs. */
export function findProgram(command: string, path = process.env.PATH ?? ''): string | null {
  for (const file of command.includes('/') ? [resolve(command)] : path.split(delimiter).filter(isAbsolute).map((dir) => join(dir, command))) {
    try {
      const real = realpathSync(file);
      accessSync(real, constants.X_OK);
      if (statSync(real).isFile()) return real;
    } catch { /* not here */ }
  }
  return null;
}

/** Codex's own variables can send its work to another computer or change its name, so only these come along. */
const KEEP = ['CODEX_HOME', 'CODEX_SQLITE_HOME', 'CODEX_CA_CERTIFICATE', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN'];
const environment = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CODEX_') || KEEP.includes(name)));

/**
 * Starts Codex in a process group of its own: installed with npm, it is a small program that starts the real one.
 * It keeps the name `codex`, because version managers share one program and look at the name to know what to run.
 */
function launch(args: string[], { cwd, env, command = 'codex', commandArgs = [] }: Launch) {
  const child = spawn(command, [...commandArgs, ...args], { cwd, env: { ...environment(), ...env }, stdio: 'pipe', detached: true, argv0: 'codex' });
  let open = true;
  const closed = new Promise<NodeJS.ErrnoException | null>((done) => child.on('error', done).on('close', () => done(null))).finally(() => { open = false; });
  child.stdin.on('error', () => {});
  const kill = (signal: NodeJS.Signals) => { if (open && child.pid) try { process.kill(-child.pid, signal); } catch { /* already gone */ } };
  return {
    child, closed,
    /** Asks first, so Codex can finish saving a renewed sign-in. Its MCP server stops when Codex does. */
    async stop() {
      child.stdin.end();
      kill('SIGTERM');
      const timer = setTimeout(kill, 2000, 'SIGKILL');
      await closed;
      clearTimeout(timer);
    },
  };
}

/** Talks to the installed `codex app-server`. Says no to everything Codex asks. */
export function appServer(args: string[], options: Launch, onItem: (item: Item, threadId: string, finished: boolean) => Error | void = () => {}) {
  const { child, closed, stop } = launch(['app-server', ...args], options);
  const { timeoutMs = 30_000 } = options;
  const waiting = new Map<number, { done: (value: never) => void; fail: (error: Error) => void }>();
  const asked: string[] = [];
  let next = 0;
  let errors = '';
  let turn: { threadId: string; id?: string; early: Turn[]; done: (turn: Turn) => void; fail: (error: Error) => void } | null = null;
  let over: Error | null = null;
  let giveUp!: (error: Error) => void;
  /** Fails when Codex stops or does something it shouldn't. Nothing it says after that counts. */
  const broken = new Promise<never>((_, fail) => { giveUp = fail; });
  broken.catch(() => {});
  const breakOff = (error: Error) => {
    if (over) return;
    giveUp(over = error);
    for (const w of [...waiting.values(), ...(turn ? [turn] : [])]) w.fail(error);
  };
  child.stderr.setEncoding('utf8').on('data', (text: string) => { errors = (errors + text).slice(-500); });
  const write = (m: unknown) => child.stdin.write(`${JSON.stringify(m)}\n`);
  const read = (line: string) => {
    let m: Message | null;
    try { m = JSON.parse(line); } catch { return; }
    if (over || typeof m !== 'object' || !m) return;
    if (m.method && m.id !== undefined) { asked.push(m.method); write({ id: m.id, error: { code: -32601, message: 'Not allowed' } }); return; }
    const { item, threadId, turn: ended } = m.params ?? {};
    if (m.method === 'item/started' || m.method === 'item/completed') {
      const problem = item && threadId ? onItem(item, threadId, m.method === 'item/completed') : new Error('Codex sent an item without details');
      if (problem) breakOff(problem);
    }
    if (m.method === 'turn/completed') {
      if (!ended?.id || !threadId) breakOff(new Error('Codex ended a turn without saying which'));
      else if (turn && threadId === turn.threadId) { if (!turn.id) turn.early.push(ended); else if (turn.id === ended.id) turn.done(ended); }
    }
    if (typeof m.id !== 'number') return;
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w?.fail(new Declined(m.error.message ?? 'No reason given')); else w?.done(m.result as never);
  };
  // Only a newline ends a message. Node's readline also splits at U+2028, which Codex sends as it is inside a reply.
  let rest = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    lines.forEach(read);
  });
  void closed.then(() => breakOff(new Error(`Codex stopped: ${errors}`)));
  const request = <T>(method: string, params: unknown = {}) => within(timeoutMs, new Promise<T>((done, fail) => {
    if (over) { fail(over); return; }
    waiting.set(++next, { done, fail });
    write({ id: next, method, params });
  }));
  return {
    asked, request, broken, stop,
    async start() {
      const hello = await request<{ userAgent: string; codexHome: string }>('initialize', { clientInfo: { name: 'zephorget', title: null, version: '0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
      write({ method: 'initialized' });
      return hello;
    },
    /** One at a time. */
    async turn(threadId: string, text: string) {
      let now!: NonNullable<typeof turn>;
      const ended = new Promise<Turn>((done, fail) => { now = turn = { threadId, early: [], done, fail }; });
      ended.catch(() => {});
      const { turn: { id } } = await request<{ turn: Turn }>('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
      if (!id) throw new Error('Codex started a turn without saying which');
      now.id = id;
      for (const early of now.early) if (early.id === id) now.done(early);
      return ended;
    },
  };
}
type AppServer = ReturnType<typeof appServer>;

type Config = Record<string, unknown>;
/** Which file or setting each value came from. */
type Origins = Record<string, { name?: { type?: string } } | undefined>;
export const readConfig = (codex: AppServer, cwd: string) => codex.request<{ config: Config; origins?: Origins }>('config/read', { cwd });
export const serverNames = (config: Config) => Object.keys(config.mcp_servers ?? {});

/** Opens a conversation with only Zephorget's tools, and says what really came of it. Check that before sending anything. */
export async function openThread(codex: AppServer, { cwd, mcp, instructions }: AgentSetup, inherited: string[], model?: string) {
  const opened = await codex.request<{ thread?: { id?: string }; modelProvider: string; approvalPolicy: unknown; sandbox?: { type: string }; instructionSources: string[] }>('thread/start', {
    model, cwd, ...LOCKED_THREAD, developerInstructions: instructions, config: lockedServers(inherited, mcp),
  });
  const id = opened.thread?.id;
  if (!id) throw blocked(UNLIMITED);
  return { ...opened, thread: { id }, servers: await serverStatus(codex, id) };
}
export async function serverStatus(codex: AppServer, threadId: string) {
  const servers: Record<string, string | null> = {};
  for (let cursor: string | null = null; ;) {
    const page: { data: { name: string; runtimeStatus: string | null }[]; nextCursor: string | null } = await codex.request('mcpServerStatus/list', { threadId, cursor });
    for (const s of page.data) servers[s.name] = s.runtimeStatus;
    if (!(cursor = page.nextCursor)) return servers;
  }
}

const UNLIMITED = 'Codex couldn’t be limited to Zephorget’s own tools, so the chat didn’t start.';
const tidy = (path: string) => (path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path);
const list = (names: string[]) => names.map((name) => `“${name}”`).join(' and ');
const ownText = (places: string) => blocked(`Codex would add your own instructions to this chat, and Zephorget can’t turn that off. They come from ${places}. Move them somewhere else while you use the chat, then send your message again.`);

/*
 * The checks, in the order they run. Each one throws the reason, and all of them happen before a message is sent.
 */

export async function checkVersion(launched: ReturnType<typeof launch>, timeoutMs = 30_000) {
  let text = '';
  launched.child.stdin.end();
  launched.child.stderr.resume();
  launched.child.stdout.setEncoding('utf8').on('data', (chunk: string) => { text += chunk; });
  const error = await within(timeoutMs, launched.closed);
  if (error) throw error;
  const version = /^codex-cli (\S+)$/.exec(text.trim())?.[1];
  if (!version || !TESTED.includes(version)) throw blocked(`Zephorget hasn’t been tested with your version of Codex${version ? ` (${version})` : ''}, so it won’t start a chat with it. Install Codex ${TESTED.at(-1)}, then send your message again.`);
  return version;
}

/** Settings that put the person's own text into the chat, or in place of Codex's. `instructionSources` doesn't mention these. */
const REWRITES = ['instructions', 'model_instructions_file', 'model_catalog_json', 'experimental_compact_prompt_file', 'compact_prompt'];
/** A feature can be a plain switch or a table. A table without a switch counts as on, except the one we set ourselves. */
const isOn = (name: string, value: unknown) => (typeof value === 'object' && value ? ((value as { enabled?: unknown }).enabled ?? name !== 'code_mode') !== false : value === true);
const notFine = (features: unknown) => Object.entries(features ?? {}).filter(([name, value]) => isOn(name, value) && !FINE.includes(name)).map(([name]) => `features.${name}`);

/** Where a setting can come from without winning over what we ask for. Anything else, such as a company, might. */
const BELOW_OURS = ['user', 'system', 'project', 'sessionFlags', 'packagedDefaults'];

/**
 * A company's older settings files win over the command line, so this looks at what became of each `-c` lock.
 * Codex doesn't show the value of the `tools` ones, only where it came from. Its own instructions could replace ours too.
 */
const overruled = (config: Config, origins: Origins) => [
  ...LOCKED_ARGS.filter((_, i) => LOCKED_ARGS[i - 1] === '-c').map((lock) => [lock.slice(0, lock.indexOf('=')), lock.slice(lock.indexOf('=') + 1)] as const).filter(([key, wanted]) => {
    const now = key.split('.').reduce<unknown>((value, part) => (value as Config | null | undefined)?.[part], config);
    return now === undefined ? origins[key]?.name?.type !== 'sessionFlags' : JSON.stringify(now) !== wanted;
  }).map(([key]) => key),
  ...(BELOW_OURS.includes(origins.developer_instructions?.name?.type ?? 'user') ? [] : ['developer_instructions']),
];

const OPENAI = 'https://api.openai.com/v1', CHATGPT = 'https://chatgpt.com/backend-api';
const isAt = (value: unknown, address: string) => typeof value === 'string' && value.replace(/\/$/, '') === address.replace(/\/$/, '');

/** The person's own settings, and what Codex made of ours. */
export function checkConfig({ config, origins = {} }: { config: Config; origins?: Origins }, modelUrl?: string) {
  const rewrites = REWRITES.filter((key) => config[key]);
  if (rewrites.length) throw ownText(`${list(rewrites)} in your Codex settings`);

  const elsewhere = [
    ...(config.model_provider && config.model_provider !== 'openai' ? ['model_provider'] : []),
    ...(isAt(config.openai_base_url ?? OPENAI, modelUrl ?? OPENAI) ? [] : ['openai_base_url']),
    ...(isAt(config.chatgpt_base_url, modelUrl ?? CHATGPT) ? [] : ['chatgpt_base_url']),
  ];
  if (elsewhere.length) throw blocked(`Your Codex settings send messages somewhere other than OpenAI, with ${list(elsewhere)}. Zephorget only works with OpenAI’s own service. Turn that off while you use the chat, then send your message again.`);

  const features = notFine(config.features);
  if (features.length) throw blocked(`Your Codex settings turn on ${list(features)}, which Zephorget can’t limit. Turn that off while you use the chat, then send your message again.`);

  const lost = overruled(config, origins);
  if (lost.length) throw blocked(`Something on this computer, such as a company’s settings, overrules Zephorget on ${list(lost)} in Codex, so the chat can’t be kept safe. You can still do everything by hand on the Brokers screen.`);

  const servers = serverNames(config);
  if (servers.includes(SERVER)) throw blocked(`Your Codex settings already have a server called “${SERVER}”. Rename it, then send your message again.`);
  const odd = servers.filter((name) => !/^[\w-]+$/.test(name)); // Codex reads a dot as the next level, so it can't be turned off by name.
  if (odd.length) throw blocked(`Zephorget can’t turn off ${list(odd)} in your Codex settings because of the name. Rename it with only letters, numbers and dashes, then send your message again.`);
}

/** What a company can force on its computers. It wins over anything we set. */
export function checkManaged(managed: Record<string, unknown> | null) {
  if (!managed) return;
  const forced = [
    ...(managed.modelProvider && managed.modelProvider !== 'openai' ? ['modelProvider'] : []),
    ...['modelProviders', 'chatgptBaseUrl', 'additionalDeveloperInstructions', 'modelCatalogJson', 'hooks'].filter((key) => managed[key]),
    ...notFine(managed.featureRequirements),
  ];
  if (forced.length) throw blocked(`The company that manages this computer requires ${list(forced)} in Codex, which Zephorget can’t allow. You can still do everything by hand on the Brokers screen.`);
}

/** What the conversation really got. */
function checkThread({ modelProvider, approvalPolicy, sandbox, instructionSources, servers }: Awaited<ReturnType<typeof openThread>>) {
  if (instructionSources.length) throw ownText(instructionSources.map(tidy).join(' and '));
  if (modelProvider !== 'openai') throw blocked('Codex would send your messages somewhere other than OpenAI, so the chat didn’t start.');
  const { [SERVER]: ours, ...others } = servers;
  if (ours !== 'connected' || Object.values(others).some((s) => s !== 'disabled') || approvalPolicy !== 'never' || sandbox?.type !== 'readOnly') throw blocked(UNLIMITED);
}

/** Codex also picks up a personal AGENTS.md that appears during a chat, so this runs before every message. Only asks whether there is any text. */
function checkOwnFiles(codexHome: string) {
  const hasText = (file: string) => {
    try { return readFileSync(file, 'utf8').trim() !== ''; } catch (error) { return !['ENOENT', 'EISDIR'].includes((error as NodeJS.ErrnoException).code!); }
  };
  const files = ['AGENTS.md', 'AGENTS.override.md'].map((name) => join(codexHome, name)).filter(hasText);
  if (files.length) throw ownText(files.map(tidy).join(' and '));
}

/** Anything not listed means Codex did something it was never given a tool for. */
const expected = ({ type, server, tool = '' }: Item) => ['userMessage', 'agentMessage', 'reasoning', 'plan', 'contextCompaction'].includes(type)
  || (type === 'mcpToolCall' && (server === SERVER || (server === 'codex' && RESOURCE_TOOLS.includes(tool))));

/** Codex says `unauthorized`, or wraps the plain 401 it got in the kind of failure it was. */
const refusedSignIn = (info: unknown) => info === 'unauthorized' || (typeof info === 'object' && Object.values(info ?? {}).some((v) => (v as { httpStatusCode?: number } | null)?.httpStatusCode === 401));

/** Codex's first line about a setting it can't read. It names the setting, but also repeats what it says, which can be a key, so that is left out. */
export const plainly = (message: string) => message.split('\n')[0]!.replaceAll(homedir(), '~')
  .replace(/unknown variant `[^`]*(`|$)/g, 'unknown value …').replace(/"(?:\\.|[^"\\])*("|$)/g, '…').slice(0, 300);

/** The person's own Codex, with nothing but Zephorget's tools. It has no browser yet. */
export const codexCli = ({ command = 'codex', commandArgs, env, testing = {} }: CodexOptions = {}): Driver => ({
  info: { name: 'Codex', app: 'Codex', company: 'OpenAI', install: 'Install Codex to use the chat', sign_in: 'Open a terminal, run “codex login” and sign in' },
  start(setup, events) {
    const { cwd } = setup;
    const { modelUrl, model, timeoutMs } = testing;
    const args = [...LOCKED_ARGS, ...(modelUrl ? ['-c', `openai_base_url="${modelUrl}"`, '-c', `chatgpt_base_url="${modelUrl}"`] : [])];
    const queue: string[] = [];
    let stopped = false;
    let wake = () => {};
    let running: Pick<AppServer, 'stop'> | undefined;

    const talk = async () => {
      const program = findProgram(command, env?.PATH);
      if (!program) throw new Ended('no_agent');
      const options = { command: program, commandArgs, env, cwd, timeoutMs };
      const asked = launch(['--version'], options);
      running = asked;
      const version = await checkVersion(asked, timeoutMs);
      if (stopped) return;

      let threadId = '';
      const codex = appServer(args, options, (item, from, finished) => {
        if (stopped) return;
        if (from !== threadId || !expected(item)) return blocked('Codex did something Zephorget doesn’t allow, so the chat was stopped. Send your message again to start a new one.');
        if (!finished) return;
        if (item.type === 'agentMessage' && item.text) events.said(item.text);
        const did = item.type === 'mcpToolCall' && item.server === SERVER && item.status === 'completed' ? didWithZephorget(item.tool ?? '', (item.arguments ?? {}) as Record<string, unknown>) : null;
        if (did) events.did(did);
      });
      running = codex;
      const { userAgent, codexHome } = await codex.start();
      if (/^zephorget\/(\S+)/.exec(userAgent ?? '')?.[1] !== version || !codexHome) throw blocked('Codex changed while it was starting. Send your message again.');
      const settings = await readConfig(codex, cwd);
      checkConfig(settings, modelUrl);
      checkManaged((await codex.request<{ requirements: Record<string, unknown> | null }>('configRequirements/read')).requirements);
      const { account } = await codex.request<{ account: unknown }>('account/read').catch((error: unknown) => {
        throw error instanceof Declined ? blocked('Codex couldn’t check your sign-in. Check your internet connection, then send your message again.') : error;
      });
      if (!account) throw new Ended('not_signed_in');
      const opened = await openThread(codex, setup, serverNames(settings.config), model);
      checkThread(opened);
      threadId = opened.thread.id;
      if (stopped) return;
      events.state('working');

      for (;;) {
        if (!queue.length) await Promise.race([codex.broken, new Promise<void>((done) => { wake = done; })]);
        checkOwnFiles(codexHome);
        const turn = await codex.turn(threadId, queue.shift()!).catch((error: unknown) => { if (error instanceof Declined) return null; throw error; });
        if (stopped) return;
        const problem = turn?.error?.codexErrorInfo;
        if (refusedSignIn(problem)) throw new Ended('not_signed_in');
        if (problem === 'contextWindowExceeded') throw blocked('This conversation got too long for Codex. Send your message again to start a new one.');
        if (problem === 'usageLimitExceeded') {
          queue.length = 0; // The rest would only fail the same way.
          events.did('You’ve reached your Codex usage limit. Wait until it resets, then send your message again.');
        } else if (!turn) events.did('Codex didn’t accept that message. It may be too long. Try a shorter one.');
        else if (turn.status !== 'completed') events.did('Codex couldn’t finish its answer. Send your message again.');
        if (!queue.length) events.state('idle');
      }
    };

    void talk().catch((error: unknown) => error).then(async (error) => {
      await running?.stop();
      if (stopped) return;
      const end = error instanceof Declined ? blocked(`Codex couldn’t start the chat. It says: “${plainly(error.message)}”`) : error;
      const why = end instanceof Ended ? end.why : 'failed';
      if (why === 'blocked') events.did((end as Ended).message);
      if (why === 'not_signed_in') events.state(why);
      events.closed(why === 'not_signed_in' ? 'failed' : why);
    });
    return {
      send: (text) => { queue.push(text); wake(); },
      stop: () => { stopped = true; void running?.stop(); },
    };
  },
});
