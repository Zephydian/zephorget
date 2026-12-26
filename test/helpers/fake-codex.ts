/** Stands in for the Codex CLI where it isn't installed. Speaks just enough of `codex app-server`, does nothing real. */
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

export interface Fake {
  version?: string; signedOut?: boolean; config?: Record<string, unknown>; sources?: string[]; /** Changes what the servers report. */ servers?: Record<string, string | null>;
  /** Doesn't stop when asked. */ stubborn?: boolean; /** Never answers this request. */ silent?: string;
}
const [log, options, command, ...args] = process.argv.slice(2) as [string, string, string, ...string[]];
const fake = JSON.parse(options) as Fake;
const note = (what: unknown) => appendFileSync(log, `${JSON.stringify(what)}\n`);
note({ pid: process.pid, command, args });
if (command === '--version') { console.log(`codex-cli ${fake.version ?? '0.162.1'}`); process.exit(); }
if (fake.stubborn) { process.on('SIGTERM', () => note('asked to stop')); setInterval(() => {}, 1000); }

const out = (m: unknown) => console.log(JSON.stringify(m));
const threadId = 'thread-1';
const item = (what: unknown, thread = threadId) => out({ method: 'item/completed', params: { threadId: thread, item: what } });
const tool = (name: string, status = 'completed', server = 'zephorget_chat') => item({ type: 'mcpToolCall', server, tool: name, status, arguments: { street: 'secret' } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let servers: string[] = [];
let busy = false;

async function turn(text: string) {
  if (busy) note('two turns at once');
  busy = true;
  await wait(50);
  if (text === 'crash') process.exit(3);
  if (text === 'hang') return;
  const problem = { limit: 'usageLimitExceeded', expired: 'unauthorized', overloaded: 'serverOverloaded' }[text];
  if (text === 'ask') { out({ id: 'q1', method: 'item/tool/requestUserInput', params: { threadId } }); out({ id: 7, method: 'item/commandExecution/requestApproval', params: { threadId } }); await wait(50); }
  if (text === 'tools') { tool('get_pending_actions'); tool('get_step_details', 'failed'); tool('record_search', 'completed', 'other'); item({ type: 'agentMessage', text: 'Not ours' }, 'thread-2'); }
  if (!problem) { out({ method: 'item/agentMessage/delta', params: { threadId, delta: 'You ' } }); item({ type: 'agentMessage', text: `You said: ${text}` }); }
  busy = false;
  out({ method: 'turn/completed', params: { threadId, turn: { status: problem ? 'failed' : 'completed', error: problem ? { message: 'No', codexErrorInfo: problem } : null } } });
}

const answers: Record<string, (params: any) => unknown> = {
  initialize: () => ({}),
  'account/read': () => ({ account: fake.signedOut ? null : { type: 'apiKey' }, requiresOpenaiAuth: true }),
  'config/read': () => ({ config: fake.config ?? {} }),
  'thread/start': ({ config }) => { servers = Object.keys(config).map((k) => k.replace(/^mcp_servers\.|\.enabled$/g, '')); return { thread: { id: threadId }, instructionSources: fake.sources ?? [] }; },
  // One on each page.
  'mcpServerStatus/list': ({ cursor }) => {
    const all = Object.entries({ ...Object.fromEntries(servers.map((s) => [s, s === 'zephorget_chat' ? 'connected' : 'disabled'])), ...fake.servers });
    const at = Number(cursor ?? 0);
    return { data: all.slice(at, at + 1).map(([name, runtimeStatus]) => ({ name, runtimeStatus })), nextCursor: at + 1 < all.length ? String(at + 1) : null };
  },
  'turn/start': ({ input }) => { setTimeout(() => void turn(input[0].text)); return {}; },
};
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  note(m);
  if (m.method && m.id !== undefined && m.method !== fake.silent) out({ id: m.id, result: answers[m.method]!(m.params) });
}
note('ended');
