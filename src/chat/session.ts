import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type ChatState = 'off' | 'starting' | 'working' | 'idle' | 'no_claude' | 'not_signed_in' | 'failed';
export const PLACES = ['review', 'brokers', 'profile', 'settings', 'browser'] as const;
/** Something only the person can do. `browser` means a page that is open in their browser. */
export interface ChatTask { where: (typeof PLACES)[number]; text: string }
export interface ChatMessage { id: number; from: 'you' | 'claude' | 'did'; text: string; tasks?: ChatTask[] }
export interface ChatOptions { dir: string; command?: string; commandArgs?: string[]; mcp?: { command: string; args: string[]; env?: Record<string, string> }; /** For tests and debugging: every line Claude Code prints. */ onLine?: (message: Record<string, unknown>) => void }

/** The same guide the plugin uses, without its header. */
const GUIDE = readFileSync(new URL('../../skills/zephorget/SKILL.md', import.meta.url), 'utf8').replace(/^---[\s\S]*?---\s*/, '');

const STYLE = `You are the chat inside the Zephorget dashboard. The person sees your replies next to their list of sites.
Be brief: one or two short, plain sentences, about 30 words at most. Go longer only if they ask for detail. No headings, lists, tables or tool names. Don't narrate while you work, don't repeat what the dashboard already shows, and don't offer extra help.
When they need to do something, don't explain it in the sentences. End your reply with one line for each thing, most important first, three at most, exactly like this:
[[review: Approve 3 listings]]
The word before the colon is where they do it: review (approve listings or new details), brokers (sites done by hand), profile, settings, or browser (a CAPTCHA, call or sign-in on a page that is open). After it, say what to do in at most six words. The dashboard turns these lines into buttons.
Approvals, profile changes and settings happen only on those screens, never in chat.
Never ask for SSNs, passwords or ID. If they share one, don't use or repeat it.`;

/** Sent when the session ends. Its reply is not shown. */
export const CLOSE_TABS = 'This chat is ending now. Close every browser tab you opened in this session, including any left open for the user, then reply with one word. Do nothing else.';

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
  #ending = false;

  constructor(options: ChatOptions) { this.#options = options; }

  static args(mcp: NonNullable<ChatOptions['mcp']>): string[] {
    return [
      '-p', '--chrome', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { zephorget: mcp } }),
      '--allowedTools', 'mcp__zephorget,mcp__claude-in-chrome', '--disallowedTools', BLOCKED.join(','),
      '--permission-prompts', 'none', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
      '--append-system-prompt', `${GUIDE}\n# How to talk\n\n${STYLE}`,
    ];
  }

  send(text: string) {
    this.#add('you', text);
    const child = this.#child ?? this.#start();
    this.state = this.state === 'starting' ? 'starting' : 'working';
    child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`);
  }

  /**
   * Ends the session cleanly: Claude first closes every tab it opened, so nothing is left behind in the browser.
   * The message isn't shown in the chat. If Claude doesn't finish in time, it is stopped anyway.
   */
  async end(timeoutMs = 30_000) {
    const child = this.#child;
    if (!child) return;
    if (this.state === 'idle') {
      this.#ending = true;
      this.state = 'working';
      child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: CLOSE_TABS } })}\n`);
      const start = Date.now();
      while (this.state === 'working' && this.#child === child && Date.now() - start < timeoutMs) await new Promise((r) => setTimeout(r, 200));
    }
    if (this.#child === child) this.stop();
  }

  stop() {
    const child = this.#child;
    this.#child = null;
    this.state = 'off';
    child?.kill();
  }

  #add(from: ChatMessage['from'], raw: string) {
    const { text, tasks } = from === 'claude' ? readTasks(raw) : { text: raw, tasks: [] };
    if (from === 'did' && this.messages.at(-1)?.from === 'did' && this.messages.at(-1)!.text === text) return;
    this.messages.push({ id: this.#nextId++, from, text, ...(tasks.length > 0 && { tasks }) });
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
    this.#options.onLine?.(m as Record<string, unknown>);
    if (m.type === 'system' && m.subtype === 'init') this.state = 'working';
    if (m.type === 'assistant' && Array.isArray(m.message?.content)) {
      for (const part of m.message.content) {
        if (part.type === 'text' && part.text?.trim() && !this.#ending) this.#add('claude', part.text.trim());
        const did = part.type === 'tool_use' ? describe(part.name ?? '', part.input ?? {}) : null;
        if (did) this.#add('did', did);
      }
    }
    if (m.type === 'system' && m.subtype === 'permission_denied') {
      // Ours: a tool the chat is never given. Otherwise usually Chrome asking for one step at a time; Claude retries.
      const tool = typeof (m as { tool_name?: unknown }).tool_name === 'string' ? (m as { tool_name: string }).tool_name : '';
      this.#add('did', BLOCKED.includes(tool) ? 'Skipped a browser tool Zephorget doesn’t allow' : 'Chrome turned a step down, so it tried another way');
    }
    if (m.type === 'result') {
      this.state = 'idle';
      if (m.is_error && /log ?in|auth|credential/i.test(m.result ?? '')) this.state = 'not_signed_in';
    }
  }
}

/** Takes lines like [[review: Approve 3 listings]] out of a reply and turns them into tasks. */
export function readTasks(raw: string): { text: string; tasks: ChatTask[] } {
  const tasks: ChatTask[] = [];
  const text = raw.replace(/\[\[\s*([a-z]+)\s*:\s*([^\]\n]{1,120}?)\s*\]\]/gi, (_, where: string, what: string) => {
    const place = PLACES.find((p) => p === where.toLowerCase());
    if (!place) return what;
    if (tasks.length < 3) tasks.push({ where: place, text: what });
    return '';
  }).replace(/\n{3,}/g, '\n\n').trim();
  return { text, tasks };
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
