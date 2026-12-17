import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type ChatState = 'off' | 'starting' | 'working' | 'idle' | 'no_claude' | 'not_signed_in' | 'failed';
export interface ChatMessage { id: number; from: 'you' | 'claude' | 'did'; text: string }
export interface ChatOptions { dir: string; command?: string; commandArgs?: string[]; mcp?: { command: string; args: string[]; env?: Record<string, string> } }

const STYLE = `You are the chat inside the Zephorget dashboard. The person sees your replies next to their list of sites.
Write like a calm, helpful person: short, plain sentences, no headings, tables or tool names. Say what you did and what they can do next.
Approvals, profile changes and settings happen only in the dashboard, never in chat. Say which screen to open: Review, Brokers, Profile or Settings.
Never ask for SSNs, passwords or ID. If they share one, don't use or repeat it.`;

/** Chrome tools the chat never needs: running code in pages and uploading files. */
const BLOCKED = ['javascript_tool', 'file_upload', 'upload_image', 'read_console_messages', 'read_network_requests', 'gif_creator', 'shortcuts_execute'].map((t) => `mcp__claude-in-chrome__${t}`);

/**
 * Runs the person's own installed Claude Code in the background and turns it into a chat.
 * It gets Chrome and Zephorget, and no command line or file tools. Nothing is bundled,
 * changed or signed in here, and the conversation is kept only in memory.
 */
export class Chat {
  state: ChatState = 'off';
  readonly messages: ChatMessage[] = [];
  readonly #options: ChatOptions;
  #child: ChildProcessWithoutNullStreams | null = null;
  #nextId = 1;

  constructor(options: ChatOptions) { this.#options = options; }

  static args(mcp: NonNullable<ChatOptions['mcp']>): string[] {
    return [
      '-p', '--chrome', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { zephorget: mcp } }),
      '--allowedTools', 'mcp__zephorget,mcp__claude-in-chrome', '--disallowedTools', BLOCKED.join(','),
      '--permission-prompts', 'none', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
      '--append-system-prompt', STYLE,
    ];
  }

  send(text: string) {
    this.#add('you', text);
    const child = this.#child ?? this.#start();
    this.state = this.state === 'starting' ? 'starting' : 'working';
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
  }

  stop() {
    const child = this.#child;
    this.#child = null;
    this.state = 'off';
    child?.kill();
  }

  #add(from: ChatMessage['from'], text: string) {
    if (from === 'did' && this.messages.at(-1)?.from === 'did' && this.messages.at(-1)!.text === text) return;
    this.messages.push({ id: this.#nextId++, from, text });
    if (this.messages.length > 500) this.messages.shift();
  }

  #start() {
    const { dir, command = 'claude', commandArgs = [] } = this.#options;
    const cwd = join(dir, 'chat'); // An empty folder, so no project files or instructions come along.
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const cli = fileURLToPath(new URL(`../cli.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`, import.meta.url));
    const mcp = this.#options.mcp ?? { command: process.execPath, args: [cli, 'mcp'], env: { ZEPHORGET_HOME: dir } };
    const child = spawn(command, [...commandArgs, ...Chat.args(mcp)], { cwd, stdio: 'pipe' });
    this.#child = child;
    this.state = 'starting';
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop()!;
      for (const line of lines) if (line.trim() && this.#child === child) this.#read(line);
    });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.on('error', (error: NodeJS.ErrnoException) => { if (this.#child === child) { this.#child = null; this.state = error.code === 'ENOENT' ? 'no_claude' : 'failed'; } });
    child.on('close', () => { if (this.#child === child) { this.#child = null; if (this.state !== 'not_signed_in') this.state = 'failed'; } });
    return child;
  }

  #read(line: string) {
    let m: { type?: string; subtype?: string; is_error?: boolean; result?: string; parent_tool_use_id?: string | null; message?: { content?: { type: string; text?: string; name?: string; input?: Record<string, unknown> }[] | string } };
    try { m = JSON.parse(line); } catch { return; }
    if (m.type === 'system' && m.subtype === 'init') this.state = 'working';
    if (m.type === 'assistant' && Array.isArray(m.message?.content)) {
      for (const part of m.message.content) {
        if (part.type === 'text' && part.text?.trim()) this.#add('claude', part.text.trim());
        const did = part.type === 'tool_use' ? describe(part.name ?? '', part.input ?? {}) : null;
        if (did) this.#add('did', did);
      }
    }
    if (m.type === 'system' && m.subtype === 'permission_denied') this.#add('did', 'Your browser or Claude Code blocked a step');
    if (m.type === 'result') {
      this.state = 'idle';
      if (m.is_error && /log ?in|auth|credential/i.test(m.result ?? '')) this.state = 'not_signed_in';
    }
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
  return ({
    get_pending_actions: 'Checked what needs doing', record_search: 'Saved what it found', get_step_details: 'Got the details you approved',
    report_extra_details: 'Stopped to ask you about something new', record_submission: 'Saved the progress', record_check: 'Saved the check',
  } as Record<string, string>)[name] ?? null;
}
