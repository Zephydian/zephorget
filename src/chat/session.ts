import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentInfo, AgentSession, Driver, McpCommand } from './driver.ts';
import { guideFor } from './guide.ts';

export type ChatState = 'off' | 'starting' | 'working' | 'idle' | 'no_agent' | 'not_signed_in' | 'blocked' | 'failed';
export const PLACES = ['review', 'brokers', 'profile', 'settings', 'browser'] as const;
/** Something only the person can do. `browser` means a page that is open in their browser. */
export interface ChatTask { where: (typeof PLACES)[number]; text: string }
export interface ChatMessage { id: number; from: 'you' | 'agent' | 'did'; text: string; tasks?: ChatTask[] }
export interface ChatOptions {
  dir: string; driver: Driver; mcp?: McpCommand;
  /** Gives the agent Zephorget's own browser tools. Answers with the file that says how to reach them, never the secret itself: commands can be seen by others on this computer. */
  browser?: () => string | null;
}

const STYLE = `You are the chat inside the Zephorget dashboard. The person sees your replies next to their list of sites.
Be brief: one or two short, plain sentences, about 30 words at most. Go longer only if they ask for detail. No headings, lists, tables or tool names. Don't narrate while you work, don't repeat what the dashboard already shows, and don't offer extra help.
When they need to do something, don't explain it in the sentences. End your reply with one line for each thing, most important first, three at most, exactly like this:
[[review: Approve 3 listings]]
The word before the colon is where they do it: review (approve listings or new details), brokers (sites done by hand), profile, settings, or browser (a CAPTCHA, call or sign-in on a page that is open). After it, say what to do in at most six words. The dashboard turns these lines into buttons.
Approvals, profile changes and settings happen only on those screens, never in chat.
Never ask for SSNs, passwords or ID. If they share one, don't use or repeat it.`;

/** Sent when the session ends. Its reply is not shown. */
export const CLOSE_TABS = 'This chat is ending now. Close every browser tab you opened in this session, including any left open for the user, then reply with one word. Do nothing else.';

/**
 * Runs the person's own installed agent in the background and turns it into a chat.
 * It gets a browser and Zephorget, and no command line or file tools. Nothing is bundled,
 * changed or signed in here, and the conversation is kept only in memory.
 */
export class Chat {
  state: ChatState = 'off';
  readonly messages: ChatMessage[] = [];
  readonly #options: ChatOptions;
  #session: AgentSession | null = null;
  /** The run being listened to. Set before the agent starts, so it can report from its first moment. */
  #run: object | null = null;
  #nextId = 1;
  #ending = false;

  constructor(options: ChatOptions) { this.#options = options; }

  get agent(): AgentInfo { return this.#options.driver.info; }
  /** Who really gets the messages. Empty when that can't be known. */
  get receiver(): string { const { info, receiver } = this.#options.driver; return receiver ? receiver() : info.company; }

  send(text: string) {
    this.#add('you', text);
    if (!this.#session) this.#start();
    else if (this.state !== 'starting') this.state = 'working';
    this.#session?.send(text);
  }

  /**
   * Ends the session cleanly: the agent first closes every tab it opened, so nothing is left behind in the browser.
   * The message isn't shown in the chat. If it doesn't finish in time, it is stopped anyway.
   */
  async end(timeoutMs = 30_000) {
    const session = this.#session;
    if (!session) return;
    if (this.state === 'idle') {
      this.#ending = true;
      this.state = 'working';
      session.send(CLOSE_TABS);
      const start = Date.now();
      while (this.state === 'working' && this.#session === session && Date.now() - start < timeoutMs) await new Promise((r) => setTimeout(r, 200));
    }
    if (this.#session === session) this.stop();
  }

  stop() {
    const session = this.#session;
    this.#session = this.#run = null;
    this.state = 'off';
    session?.stop();
  }

  #add(from: ChatMessage['from'], raw: string) {
    const { text, tasks } = from === 'agent' ? readTasks(raw) : { text: raw, tasks: [] };
    if (from === 'did' && this.messages.at(-1)?.from === 'did' && this.messages.at(-1)!.text === text) return;
    this.messages.push({ id: this.#nextId++, from, text, ...(tasks.length > 0 && { tasks }) });
    if (this.messages.length > 500) this.messages.shift();
  }

  #start() {
    const { dir, driver } = this.#options;
    const cwd = join(dir, 'chat'); // An empty folder, so no project files or instructions come along.
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const cli = fileURLToPath(new URL(`../cli.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`, import.meta.url));
    const ownBrowser = !!this.#options.browser, door = this.#options.browser?.();
    // Never quietly with another browser than the one the person chose.
    if (ownBrowser && !door) { this.#add('did', 'Zephorget’s browser isn’t ready yet. Send your message again.'); this.state = 'failed'; return; }
    const mcp = this.#options.mcp ?? { command: process.execPath, args: [cli, 'mcp', ...(door ? ['--browser'] : [])], env: { ZEPHORGET_HOME: dir, ...(door && { ZEPHORGET_BROWSER: door }) } };
    // Anything a stopped session still reports is ignored.
    const run = this.#run = {};
    const current = () => this.#run === run;
    this.state = 'starting';
    const session = driver.start({ cwd, mcp, ownBrowser, instructions: `${guideFor(ownBrowser)}\n# How to talk\n\n${STYLE}` }, {
      state: (now) => { if (current()) this.state = now; },
      said: (text) => { if (current() && text.trim() && !this.#ending) this.#add('agent', text.trim()); },
      did: (text) => { if (current()) this.#add('did', text); },
      closed: (why) => { if (current()) { this.#session = this.#run = null; if (this.state !== 'not_signed_in') this.state = why; } },
    });
    if (current()) this.#session = session;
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
