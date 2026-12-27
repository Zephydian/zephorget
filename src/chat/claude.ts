import { spawn } from 'node:child_process';
import { didWithZephorget, type AgentEvents, type AgentSetup, type Driver } from './driver.ts';

export interface ClaudeOptions { command?: string; commandArgs?: string[]; /** For tests and debugging: every line Claude Code prints. */ onLine?: (message: Record<string, unknown>) => void }

/** Chrome tools the chat never needs: running code in pages and uploading files. */
const BLOCKED = ['javascript_tool', 'file_upload', 'upload_image', 'read_console_messages', 'read_network_requests', 'gif_creator', 'shortcuts_execute'].map((t) => `mcp__claude-in-chrome__${t}`);

export function claudeArgs({ mcp, instructions }: Pick<AgentSetup, 'mcp' | 'instructions'>): string[] {
  return [
    '-p', '--chrome', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { zephorget: mcp } }),
    '--allowedTools', 'mcp__zephorget,mcp__claude-in-chrome', '--disallowedTools', BLOCKED.join(','),
    '--permission-prompts', 'none', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
    '--append-system-prompt', instructions,
  ];
}

/** These send Claude Code's messages through another company, or to an address of the person's own. */
const ELSEWHERE = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_BEDROCK_BASE_URL', 'ANTHROPIC_VERTEX_BASE_URL'];
export const claudeReceiver = (env: NodeJS.ProcessEnv = process.env) => (ELSEWHERE.some((name) => env[name] && env[name] !== '0' && env[name] !== 'false') ? '' : 'Anthropic');

/** The person's own Claude Code, with its Chrome extension for the browser. */
export const claudeCode = ({ command = 'claude', commandArgs = [], onLine }: ClaudeOptions = {}): Driver => ({
  info: { name: 'Claude', app: 'Claude Code', company: 'Anthropic', install: 'Install Claude Code to use the chat', sign_in: 'Open a terminal, run “claude” and sign in' },
  receiver: () => claudeReceiver(),
  start(setup, events) {
    const child = spawn(command, [...commandArgs, ...claudeArgs(setup)], { cwd: setup.cwd, stdio: 'pipe' });
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop()!;
      for (const line of lines) if (line.trim()) read(line, events, onLine);
    });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.on('error', (error: NodeJS.ErrnoException) => events.closed(error.code === 'ENOENT' ? 'no_agent' : 'failed'));
    child.on('close', () => events.closed('failed'));
    return {
      send: (text) => { child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`); },
      stop: () => { child.kill(); },
    };
  },
});

function read(line: string, events: AgentEvents, onLine: ClaudeOptions['onLine']) {
  let m: { type?: string; subtype?: string; is_error?: boolean; result?: string; parent_tool_use_id?: string | null; message?: { content?: { type: string; text?: string; name?: string; input?: Record<string, unknown> }[] | string } };
  try { m = JSON.parse(line); } catch { return; }
  onLine?.(m as Record<string, unknown>);
  if (m.type === 'system' && m.subtype === 'init') events.state('working');
  if (m.type === 'assistant' && Array.isArray(m.message?.content)) {
    for (const part of m.message.content) {
      if (part.type === 'text' && part.text) events.said(part.text);
      const did = part.type === 'tool_use' ? describe(part.name ?? '', part.input ?? {}) : null;
      if (did) events.did(did);
    }
  }
  if (m.type === 'system' && m.subtype === 'permission_denied') {
    // Ours: a tool the chat is never given. Otherwise usually Chrome asking for one step at a time; Claude retries.
    const tool = typeof (m as { tool_name?: unknown }).tool_name === 'string' ? (m as { tool_name: string }).tool_name : '';
    events.did(BLOCKED.includes(tool) ? 'Skipped a browser tool Zephorget doesn’t allow' : 'Chrome turned a step down, so it tried another way');
  }
  if (m.type === 'result') {
    events.state(m.is_error && /log ?in|auth|credential/i.test(m.result ?? '') ? 'not_signed_in' : 'idle');
  }
}

/** One plain line per thing Claude does. Site names only, never the details it typed. */
export function describe(tool: string, input: Record<string, unknown>): string | null {
  const name = tool.replace(/^mcp__(zephorget|claude-in-chrome)__/, '');
  if (name === 'browser_batch' && Array.isArray(input.actions)) {
    for (const a of input.actions as { name?: string; input?: Record<string, unknown> }[]) { const d = describe(a.name ?? '', a.input ?? {}); if (d) return d; }
    return null;
  }
  if (name === 'navigate' && typeof input.url === 'string') {
    const link = /^https?:/.test(input.url) ? input.url : `https://${input.url}`;
    return URL.canParse(link) && link.includes('.') ? `Opened ${new URL(link).hostname.replace(/^www\./, '')}` : null;
  }
  return didWithZephorget(name);
}
