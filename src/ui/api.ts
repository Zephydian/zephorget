import { EXTENSION_ID } from '../browser/protocol.ts';
import type { AgentInfo } from '../chat/driver.ts';
import type { ChatMessage, ChatState, ChatTask } from '../chat/session.ts';
import type { Profile } from '../core/fields.ts';
import type { Settings } from '../core/store.ts';
import type { Broker, Group, Review, Site, SiteName, View } from '../web/view.ts';

export type { AgentInfo, Broker, ChatMessage, ChatState, ChatTask, Group, Profile, Review, Settings, Site, SiteName, View };
export interface ChatView { state: ChatState; messages: ChatMessage[]; agent: AgentInfo }

/** The private link carries a token after the #. Keep it for this tab only and take it out of the address bar. */
function readToken(): string {
  const given = /^#([\w-]{40,})$/.exec(location.hash)?.[1];
  if (given) {
    sessionStorage.setItem('token', given);
    history.replaceState(null, '', '/#/');
  }
  return sessionStorage.getItem('token') ?? '';
}
const token = readToken();

export class ApiError extends Error {
  readonly status: number;
  readonly fields: Record<string, string>;
  constructor(status: number, message: string, fields: Record<string, string> = {}) { super(message); this.status = status; this.fields = fields; }
}

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => { throw new ApiError(0, 'Zephorget has stopped'); });
  const data = await response.json() as { message?: string; fields?: Record<string, string> };
  if (!response.ok) throw new ApiError(response.status, data.message ?? 'Something went wrong', data.fields);
  return data as T;
}

/** While the person types or clicks here, the agent's tab doesn't come forward. */
export function tellBusy(): () => void {
  let told = 0;
  const tell = () => { if (Date.now() - told > 1000) { told = Date.now(); void api('extension/busy', {}).catch(() => {}); } };
  const kinds = ['keydown', 'input', 'pointerdown'];
  for (const kind of kinds) addEventListener(kind, tell, true);
  return () => { for (const kind of kinds) removeEventListener(kind, tell, true); };
}

/** Brings the agent's tab to the front. Zephorget passes it on; the greeting reaches the extension even when it's busy. */
export const showAgent = () => api('extension/show', {}).then(greetExtension);

/** Tells our browser extension, if it's there, that Zephorget is open here. It finds out by itself whether that's true. */
export function greetExtension(): Promise<boolean> {
  const { runtime } = (globalThis as { chrome?: { runtime?: { lastError?: unknown; sendMessage?(id: string, message: unknown, reply: (answer?: { here?: boolean }) => void): void } } }).chrome ?? {};
  return new Promise((done) => { if (runtime?.sendMessage) runtime.sendMessage(EXTENSION_ID, { hello: true }, (answer) => { void runtime.lastError; done(answer?.here === true); }); else done(false); });
}
