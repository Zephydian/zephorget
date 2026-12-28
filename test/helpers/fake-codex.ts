/** Stands in for the Codex CLI where it isn't installed. Speaks just enough of `codex app-server`, does nothing real. */
import { appendFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';

export interface Fake {
  version?: string; signedOut?: boolean; config?: Record<string, unknown>; /** Laid over where each setting came from. */ origins?: Record<string, unknown>; sources?: string[]; /** Changes what the servers report. */ servers?: Record<string, string | null>;
  agent?: string; managed?: Record<string, unknown>; offline?: boolean; /** Laid over the answer to thread/start. */ thread?: Record<string, unknown>;
  /** Doesn't stop when asked. */ stubborn?: boolean; /** Never answers this request. */ silent?: string;
}
const [log, options, command, ...args] = process.argv.slice(2) as [string, string, string, ...string[]];
const fake = JSON.parse(options) as Fake;
const note = (what: unknown) => appendFileSync(log, `${JSON.stringify(what)}\n`);
note({ pid: process.pid, command, args, env: Object.keys(process.env).filter((name) => name.startsWith('CODEX_')) });
if (command === '--version' && fake.silent !== '--version') { console.log(`codex-cli ${fake.version ?? '0.162.1'}`); process.exit(); }
if (command === '--version') setInterval(() => {}, 1000);
if (fake.stubborn) { process.on('SIGTERM', () => note('asked to stop')); setInterval(() => {}, 1000); }

const out = (m: unknown) => console.log(JSON.stringify(m));
const threadId = 'thread-1';
const item = (what: unknown, thread = threadId, method = 'item/completed') => out({ method, params: { threadId: thread, item: what } });
const ended = (id: string, status = 'completed', error: unknown = null, thread = threadId) => out({ method: 'turn/completed', params: { threadId: thread, turn: { id, status, error } } });
const tool = (name: string, status = 'completed', server = 'zephorget_chat') => item({ type: 'mcpToolCall', server, tool: name, status, arguments: { street: 'secret', url: 'https://www.radaris.example/?name=secret' } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let servers: string[] = [];
let busy = false;
let turns = 0;

/** Things that should end the chat, each named after the message that causes it. */
const odd: Record<string, () => void> = {
  command: () => item({ type: 'commandExecution', command: 'ls' }, threadId, 'item/started'),
  file: () => item({ type: 'fileChange', changes: [] }),
  'other server': () => tool('record_search', 'completed', 'other'),
  'other thread': () => item({ type: 'agentMessage', text: 'Not ours' }, 'thread-2'),
  'no item': () => out({ method: 'item/completed' }),
  'no turn': () => out({ method: 'turn/completed' }),
};

async function turn(text: string, id: string) {
  if (busy) note('two turns at once');
  busy = true;
  await wait(50);
  if (text === 'crash') process.exit(3);
  if (text === 'hang') return;
  const problem = { limit: 'usageLimitExceeded', expired: 'unauthorized', overloaded: 'serverOverloaded', full: 'contextWindowExceeded' }[text];
  if (text === 'ask') { out({ id: 'q1', method: 'item/tool/requestUserInput', params: { threadId } }); out({ id: 7, method: 'item/commandExecution/requestApproval', params: { threadId } }); await wait(50); }
  if (text === 'tools') { tool('get_pending_actions'); tool('browser_open'); tool('browser_open', 'failed'); tool('get_step_details', 'failed'); tool('list_mcp_resources', 'completed', 'codex'); item({ type: 'reasoning', summary: [] }); }
  if (text === 'noise') { process.stdout.write('null\n7\n"x"\n[]\nnot json\n{"method":"warning"}\n{"id":99999}\n'); ended(id, 'completed', null, 'thread-2'); ended('turn-0'); await wait(50); }
  if (odd[text]) { odd[text](); await wait(100); }
  const said = text === 'lines' ? 'One\u2028two\u2029three\u0085four' : `You said: ${text}`;
  if (!problem) { out({ method: 'item/agentMessage/delta', params: { threadId, delta: 'You ' } }); item({ type: 'agentMessage', text: said }); }
  busy = false;
  ended(id, problem ? 'failed' : 'completed', problem ? { message: 'No', codexErrorInfo: problem } : null);
}

const answers: Record<string, (params: any) => unknown> = {
  initialize: () => ({ userAgent: fake.agent ?? 'zephorget/0.162.1 (Mac OS)', codexHome: dirname(log) }),
  'configRequirements/read': () => ({ requirements: fake.managed ?? null }),
  'account/read': () => ({ account: fake.signedOut ? null : { type: 'apiKey' }, requiresOpenaiAuth: true }),
  'config/read': () => {
    const config: Record<string, any> = { chatgpt_base_url: 'https://chatgpt.com/backend-api/', features: { fast_mode: true, shell_tool: false } };
    const origins: Record<string, unknown> = {};
    for (const [i, lock] of args.entries()) {
      if (args[i - 1] !== '-c') continue;
      const [key, value] = [lock.slice(0, lock.indexOf('=')), lock.slice(lock.indexOf('=') + 1)];
      const path = key.split('.'), last = path.pop()!;
      origins[key] = { name: { type: 'sessionFlags' } };
      if (path[0] !== 'tools') path.reduce((at, part) => (at[part] ??= {}), config)[last] = JSON.parse(value); // The real one leaves these out too.
    }
    const { features, ...others } = fake.config ?? {};
    return { config: { ...config, ...others, features: { ...config.features, ...features as object } }, origins: { ...origins, ...fake.origins } };
  },
  'thread/start': ({ config }) => { servers = Object.keys(config).map((k) => k.replace(/^mcp_servers\.|\.enabled$/g, '')); return { thread: { id: threadId }, instructionSources: fake.sources ?? [], modelProvider: 'openai', approvalPolicy: 'never', sandbox: { type: 'readOnly' }, ...fake.thread }; },
  // One on each page.
  'mcpServerStatus/list': ({ cursor }) => {
    const all = Object.entries({ ...Object.fromEntries(servers.map((s) => [s, s === 'zephorget_chat' ? 'connected' : 'disabled'])), ...fake.servers });
    const at = Number(cursor ?? 0);
    return { data: all.slice(at, at + 1).map(([name, runtimeStatus]) => ({ name, runtimeStatus })), nextCursor: at + 1 < all.length ? String(at + 1) : null };
  },
  'turn/start': ({ input }) => {
    const id = `turn-${++turns}`, { text } = input[0];
    if (text === 'early') ended(id); // Before Codex has even said which turn it started.
    else setTimeout(() => void turn(text, id));
    return { turn: { id } };
  },
};
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  note(m);
  if (!m.method || m.id === undefined || m.method === fake.silent) continue;
  if (m.method === 'account/read' && fake.offline) out({ id: m.id, error: { code: -32603, message: 'workspace routing discovery failed' } });
  else if (m.method === 'turn/start' && m.params.input[0].text === 'too long') out({ id: m.id, error: { code: -32602, message: 'Input exceeds the maximum length' } });
  else out({ id: m.id, result: answers[m.method]!(m.params) });
}
note('ended');
