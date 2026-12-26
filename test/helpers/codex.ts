import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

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
export const LOCKED_THREAD = { environments: [], ephemeral: true, approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'read-only' };
/** The person's own MCP servers can't be left out, only turned off by name. */
export const lockedServers = (inherited: string[], mcp: { command: string; args: string[] }) => ({
  ...Object.fromEntries(inherited.map((name) => [`mcp_servers.${name}.enabled`, false])),
  [`mcp_servers.${SERVER}`]: { ...mcp, required: true, default_tools_approval_mode: 'approve' },
});

export interface Turn { status: string; error: { message: string; codexErrorInfo: unknown } | null }
interface Message { id?: number; method?: string; params?: { turn?: Turn }; result?: unknown; error?: unknown }

/** Talks to the installed `codex app-server`. Says no to everything Codex asks. */
export function appServer(args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }) {
  const child = spawn('codex', ['app-server', ...args], { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: 'pipe' });
  const waiting = new Map<number, { done: (value: never) => void; fail: (error: Error) => void }>();
  const asked: string[] = [];
  let next = 0;
  let errors = '';
  let turnDone: ((turn: Turn) => void) | null = null;
  child.stderr.setEncoding('utf8').on('data', (text: string) => { errors += text; });
  child.stdin.on('error', () => {});
  const write = (m: unknown) => child.stdin.write(`${JSON.stringify(m)}\n`);
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line) as Message;
    if (m.method && m.id !== undefined) { asked.push(m.method); write({ id: m.id, error: { code: -32601, message: 'Not allowed' } }); return; }
    if (m.method === 'turn/completed') turnDone?.(m.params!.turn!);
    if (m.id === undefined) return;
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w?.fail(new Error(JSON.stringify(m.error))); else w?.done(m.result as never);
  });
  const closed = new Promise<void>((done) => child.on('close', () => { for (const w of waiting.values()) w.fail(new Error(`Codex stopped: ${errors.slice(-500)}`)); done(); }));
  const request = <T>(method: string, params: unknown = {}) => new Promise<T>((done, fail) => { waiting.set(++next, { done, fail }); write({ id: next, method, params }); });
  return {
    asked, request,
    async start() {
      await request('initialize', { clientInfo: { name: 'zephorget-test', title: null, version: '0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
      write({ method: 'initialized' });
    },
    async turn(threadId: string, text: string) {
      const done = new Promise<Turn>((r) => { turnDone = r; });
      await request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
      return done;
    },
    async stop() { child.stdin.end(); child.kill(); await closed; },
  };
}
