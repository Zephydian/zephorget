import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { didWithZephorget, type AgentSetup, type Driver, type McpCommand } from './driver.ts';

/** Other versions may bring tools these settings don't turn off. Add one only after test/codex.test.ts passes with it. */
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
];
export const LOCKED_ARGS = [
  ...OFF.flatMap((f) => ['--disable', f]),
  ...[
    'web_search="disabled"', 'agents.enabled=false', 'tools.experimental_request_user_input.enabled=false', 'tools.update_plan.enabled=false',
    'notify=[]', 'project_doc_max_bytes=0', 'skills.include_instructions=false', 'skills.bundled.enabled=false', 'history.persistence="none"',
    'include_permissions_instructions=false', 'include_environment_context=false', 'include_collaboration_mode_instructions=false', 'include_apps_instructions=false',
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
/** Settings that put the person's own text into the chat, or in place of Codex's. `instructionSources` doesn't mention these. */
const REWRITES = ['instructions', 'model_instructions_file', 'experimental_compact_prompt_file', 'compact_prompt'];

export interface CodexOptions { command?: string; commandArgs?: string[]; env?: NodeJS.ProcessEnv; /** For tests. Normally the person's own choice. */ model?: string }
type Launch = Omit<CodexOptions, 'model'> & { cwd: string };
interface Item { type: string; text?: string; server?: string; tool?: string; status?: string }
export interface Turn { status: string; error: { message: string; codexErrorInfo: unknown } | null }
interface Message { id?: number | string; method?: string; params?: { threadId?: string; turn?: Turn; item?: Item }; result?: unknown; error?: unknown }

/** Starts Codex in a process group of its own: installed with npm, it is a small program that starts the real one. */
function launch(args: string[], { cwd, env, command = 'codex', commandArgs = [] }: Launch) {
  const child = spawn(command, [...commandArgs, ...args], { cwd, env: { ...process.env, ...env }, stdio: 'pipe', detached: true });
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
export function appServer(args: string[], options: Launch, onItem: (item: Item, threadId: string) => void = () => {}) {
  const { child, closed, stop } = launch(['app-server', ...args], options);
  const waiting = new Map<number, { done: (value: never) => void; fail: (error: Error) => void }>();
  const asked: string[] = [];
  let next = 0;
  let errors = '';
  let turn: { threadId: string; done: (turn: Turn) => void; fail: (error: Error) => void } | null = null;
  child.stderr.setEncoding('utf8').on('data', (text: string) => { errors = (errors + text).slice(-500); });
  const write = (m: unknown) => child.stdin.write(`${JSON.stringify(m)}\n`);
  createInterface({ input: child.stdout }).on('line', (line) => {
    let m: Message;
    try { m = JSON.parse(line); } catch { return; }
    if (m.method && m.id !== undefined) { asked.push(m.method); write({ id: m.id, error: { code: -32601, message: 'Not allowed' } }); return; }
    if (m.method === 'item/completed') onItem(m.params!.item!, m.params!.threadId!);
    if (m.method === 'turn/completed' && m.params!.threadId === turn?.threadId) turn!.done(m.params!.turn!);
    if (typeof m.id !== 'number') return;
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w?.fail(new Error(JSON.stringify(m.error))); else w?.done(m.result as never);
  });
  void closed.then(() => { for (const w of [...waiting.values(), ...(turn ? [turn] : [])]) w.fail(new Error(`Codex stopped: ${errors}`)); });
  const request = <T>(method: string, params: unknown = {}) => new Promise<T>((done, fail) => { waiting.set(++next, { done, fail }); write({ id: next, method, params }); });
  return {
    asked, request, closed, stop,
    async start() {
      await request('initialize', { clientInfo: { name: 'zephorget', title: null, version: '0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
      write({ method: 'initialized' });
    },
    /** One at a time. */
    turn: (threadId: string, text: string) => new Promise<Turn>((done, fail) => {
      turn = { threadId, done, fail };
      request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] }).catch(fail);
    }),
  };
}
type AppServer = ReturnType<typeof appServer>;

/** What the person's own Codex settings would bring into the chat. */
export async function inheritedSettings(codex: AppServer, cwd: string) {
  const { config } = await codex.request<{ config: Record<string, unknown> }>('config/read', { cwd });
  return { servers: Object.keys(config.mcp_servers ?? {}), rewrites: REWRITES.filter((key) => config[key]) };
}

/** Opens a conversation with only Zephorget's tools, and says what really came of it. Check that before sending anything. */
export async function openThread(codex: AppServer, { cwd, mcp, instructions }: AgentSetup, inherited: string[], model?: string) {
  const { thread, instructionSources } = await codex.request<{ thread: { id: string }; instructionSources: string[] }>('thread/start', {
    model, cwd, ...LOCKED_THREAD, developerInstructions: instructions, config: lockedServers(inherited, mcp),
  });
  return { thread, instructionSources, servers: await serverStatus(codex, thread.id) };
}
export async function serverStatus(codex: AppServer, threadId: string) {
  const servers: Record<string, string | null> = {};
  for (let cursor: string | null = null; ;) {
    const page: { data: { name: string; runtimeStatus: string | null }[]; nextCursor: string | null } = await codex.request('mcpServerStatus/list', { threadId, cursor });
    for (const s of page.data) servers[s.name] = s.runtimeStatus;
    if (!(cursor = page.nextCursor)) return servers;
  }
}

/** Why a chat ended before the person stopped it. A blocked one has a reason to show. */
class Ended extends Error {
  readonly why: 'no_agent' | 'not_signed_in' | 'blocked';
  constructor(why: Ended['why'], reason = '') { super(reason); this.why = why; }
}
const blocked = (reason: string) => new Ended('blocked', reason);
const ownText = (places: string[]) => blocked(`Codex would add your own instructions to this chat, and Zephorget can’t turn that off. They come from ${places.join(' and ')}. Move them somewhere else while you use the chat, then send your message again.`);
const tidy = (path: string) => (path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path);

/** Codex says `unauthorized`, or wraps the plain 401 it got in the kind of failure it was. */
const refusedSignIn = (info: unknown) => info === 'unauthorized' || (typeof info === 'object' && Object.values(info ?? {}).some((v) => (v as { httpStatusCode?: number } | null)?.httpStatusCode === 401));

/** The person's own Codex, with nothing but Zephorget's tools. It has no browser yet. */
export const codexCli = ({ model, ...options }: CodexOptions = {}): Driver => ({
  info: { name: 'Codex', app: 'Codex', company: 'OpenAI', install: 'Install Codex to use the chat', sign_in: 'Open a terminal, run “codex login” and sign in' },
  start(setup, events) {
    const { cwd } = setup;
    const queue: string[] = [];
    let stopped = false;
    let wake = () => {};
    let running: Pick<AppServer, 'stop'>;

    const checkVersion = async () => {
      const check = running = launch(['--version'], { ...options, cwd });
      let text = '';
      check.child.stdin.end();
      check.child.stderr.resume();
      check.child.stdout.setEncoding('utf8').on('data', (chunk: string) => { text += chunk; });
      const error = await check.closed;
      if (error) throw error.code === 'ENOENT' ? new Ended('no_agent') : error;
      const version = /^codex-cli (\S+)$/.exec(text.trim())?.[1];
      if (!version || !TESTED.includes(version)) throw blocked(`Zephorget hasn’t been tested with your version of Codex${version ? ` (${version})` : ''}, so it won’t start a chat with it. Install Codex ${TESTED.at(-1)}, then send your message again.`);
    };

    const talk = async () => {
      await checkVersion();
      if (stopped) return;
      let threadId = '';
      const codex = running = appServer(LOCKED_ARGS, { ...options, cwd }, (item, from) => {
        if (stopped || from !== threadId) return;
        if (item.type === 'agentMessage' && item.text) events.said(item.text);
        const did = item.type === 'mcpToolCall' && item.server === SERVER && item.status === 'completed' ? didWithZephorget(item.tool ?? '') : null;
        if (did) events.did(did);
      });
      await codex.start();
      const { account, requiresOpenaiAuth } = await codex.request<{ account: unknown; requiresOpenaiAuth: boolean }>('account/read');
      if (!account && requiresOpenaiAuth) throw new Ended('not_signed_in');

      const inherited = await inheritedSettings(codex, cwd);
      if (inherited.rewrites.length) throw ownText(inherited.rewrites.map((key) => `“${key}” in your Codex settings`));
      if (inherited.servers.includes(SERVER)) throw blocked(`Your Codex settings already have a server called “${SERVER}”. Rename it, then send your message again.`);
      const { thread, instructionSources, servers } = await openThread(codex, setup, inherited.servers, model);
      if (instructionSources.length) throw ownText(instructionSources.map(tidy));
      const { [SERVER]: ours, ...others } = servers;
      if (ours !== 'connected' || Object.values(others).some((s) => s !== 'disabled')) throw blocked('Codex couldn’t be limited to Zephorget’s own tools, so the chat didn’t start.');
      threadId = thread.id;
      if (stopped) return;
      events.state('working');

      const gone = codex.closed.then(() => { throw new Error('Codex stopped'); });
      gone.catch(() => {});
      for (;;) {
        if (!queue.length) await Promise.race([gone, new Promise<void>((done) => { wake = done; })]);
        const turn = await codex.turn(threadId, queue.shift()!);
        if (stopped) return;
        if (refusedSignIn(turn.error?.codexErrorInfo)) throw new Ended('not_signed_in');
        if (turn.error?.codexErrorInfo === 'usageLimitExceeded') {
          queue.length = 0; // The rest would only fail the same way.
          events.did('You’ve reached your Codex usage limit. Wait until it resets, then send your message again.');
        } else if (turn.status !== 'completed') events.did('Codex couldn’t finish its answer. Send your message again.');
        if (!queue.length) events.state('idle');
      }
    };

    void talk().catch((error: unknown) => error).then(async (error) => {
      await running.stop();
      if (stopped) return;
      const why = error instanceof Ended ? error.why : 'failed';
      if (why === 'blocked') events.did((error as Ended).message);
      if (why === 'not_signed_in') events.state(why);
      events.closed(why === 'not_signed_in' ? 'failed' : why);
    });
    return {
      send: (text) => { queue.push(text); wake(); },
      stop: () => { stopped = true; void running.stop(); },
    };
  },
});
