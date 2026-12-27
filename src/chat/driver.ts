/** What the dashboard needs to know to talk about an agent. */
export interface AgentInfo {
  /** What the person calls it, and the app they install. */
  name: string; app: string;
  /** Who gets the messages, as in "messages go to …". */
  company: string;
  /** What to do first when it's missing or signed out. The chat adds "then send your message again". */
  install: string; sign_in: string;
}

export interface McpCommand { command: string; args: string[]; env?: Record<string, string> }

/** What every agent is given: an empty folder to run in, Zephorget's own tools, and how to behave. */
export interface AgentSetup {
  cwd: string; mcp: McpCommand; instructions: string;
  /** Zephorget's tools include a browser, so the agent must not get any other. */
  ownBrowser: boolean;
}

/** What a running agent reports. */
export interface AgentEvents {
  /**
   * `working` once it is running, `idle` when it has answered everything it was sent.
   * After `not_signed_in`, either report `closed` too or be ready to try again on the next message.
   */
  state(now: 'working' | 'idle' | 'not_signed_in'): void;
  /** A whole piece of a reply, so an agent that sends it bit by bit collects it first. */
  said(text: string): void;
  /** One plain line about something it did. Never the details it typed. */
  did(text: string): void;
  /**
   * It isn't running any more, or never started. The driver cleans up first: `stop` isn't called after this.
   * `blocked` means it can't be used safely as it is now. Say why, and what to do, with `did` first.
   */
  closed(why: 'no_agent' | 'failed' | 'blocked'): void;
}

export interface AgentSession {
  /** Can be called before the agent is ready or while it is working. The driver keeps the order. */
  send(text: string): void;
  stop(): void;
}

/** One kind of agent. It has to limit the agent to `setup.mcp` and a browser: no command line, no files. */
export interface Driver { readonly info: AgentInfo; /** For an agent that can be set to send its messages elsewhere. Empty when it is. */ receiver?(): string; start(setup: AgentSetup, events: AgentEvents): AgentSession }

/** The site's name and nothing else of an address, because the rest can hold the person's details. */
export function opened(address: unknown): string | null {
  if (typeof address !== 'string') return null;
  const link = /^https?:/.test(address) ? address : `https://${address}`;
  return URL.canParse(link) && link.includes('.') ? `Opened ${new URL(link).hostname.replace(/^www\./, '')}` : null;
}

/** One plain line for each of Zephorget's own tools, the same for every agent. */
export const didWithZephorget = (tool: string, input: Record<string, unknown> = {}): string | null => (tool === 'browser_open' ? opened(input.url) : ({
  get_pending_actions: 'Checked what needs doing', record_search: 'Saved what it found', get_step_details: 'Got the details you approved',
  report_extra_details: 'Stopped to ask you about something new', record_submission: 'Saved the progress', record_check: 'Saved the check', get_confirmation_email: 'Looked for the site’s email',
} as Record<string, string>)[tool] ?? null);
