/**
 * Runs inside a page, apart from the page's own scripts, when the worker asks. It reads the page as text with a number for
 * each control, fills in and presses. Before anything else it checks that this really is the site it was sent to.
 */
import type { Entry, Filled, LeftOut } from '../browser/protocol.ts';
import { hostAllowed } from '../core/hosts.ts';
import { cut, plain } from './text.ts';
import { check, fill, leaveLast, listTime, lookOf, lower, press, wentOff } from './page/acting.ts';
import { partsOf, readPage, remember, spins, sumOf } from './page/reading.ts';
import { guard } from './page/rules.ts';
import { shield } from './page/shield.ts';
import { drawn, step, stepsBack, unread } from './page/scrolling.ts';
import { memory, No, watch } from './page/state.ts';

export type Ask =
  /** `text`: also says what the page looks like, for noticing what a counter of changes can't. */
  | { do: 'changes'; text?: boolean; /** Also what this one looks like. */ control?: number; /** And whether there is more to scroll to. */ further?: boolean }
  | { do: 'read'; next: number; part: number }
  | { do: 'fill'; values: Entry[] } | { do: 'leave' } | { do: 'holds'; values: Entry[] }
  | { do: 'press'; control: number; /** Pressed before, and nobody knows what that did. */ locked: Locked[] } | { do: 'back' }
  | { do: 'has'; text: string } | { do: 'scroll'; /** Everything to where it was. */ back?: boolean } | { do: 'drawn' }
  | { do: 'shield'; on: boolean };
/** `look`: what it looks like, made short, because a page can draw the same button again. */
export interface Locked { control: number; look: string }
export type Request = Ask & { domains: string[] };
export type PageAnswer = { url: string } & Partial<{
  code: string; message: string; /** It had already started. */ maybe: boolean;
  // For 'changes'.
  stamp: string; ready: DocumentReadyState;
  /** It shows that it's working on something. */ spins: boolean;
  /** The same, or what was pressed went off. */ busy: boolean;
  /** There is more to scroll to. */ further: boolean;
  /** A list of suggestions may be open. */ typing: boolean;
  /** The whole text, made short. Before it was filled in or pressed, for those. */ sum: string;
  look: string;
  // For 'read'.
  title: string; text: string; part: number; parts: number; next: number; hidden: boolean;
  robot: 'waiting' | 'done' | null; faded: boolean; left_out: LeftOut[];
  // For the rest.
  filled: Filled[]; /** How long a list of suggestions may take. */ wait: number; list: boolean;
  problems: string[]; /** The browser kept the form from being sent, because of those. */ held: boolean; popup: boolean; has: boolean; more: boolean;
  /** The browser is really drawing this page. */ drawn: boolean;
}>;

const LEFT = 'This tab is no longer on this broker’s own site, so nothing was read or done. Open the right page again with browser_open.';
function answer(q: Request): PageAnswer | Promise<PageAnswer> {
  const url = location.href;
  // Checked here too: the page may have changed since the worker looked, and the browser lets us into every site on the list.
  if (!hostAllowed(url, q.domains)) return { url: '', code: 'left_site', message: LEFT };
  guard(q.domains);
  const sum = () => sumOf(readPage(null, q.domains).lines);
  try {
    switch (q.do) {
      case 'changes': {
        const busy = spins();
        return {
          url, stamp: String(memory.changes), ready: document.readyState, spins: busy, busy: busy || wentOff(),
          typing: !!memory.typing, hidden: document.hidden, ...(q.text && { sum: sum() }),
          ...(q.further && { further: unread().further }), ...(q.control && { look: lookOf(q.control) }),
        };
      }
      case 'has': {
        // The text as the agent gets it, so frames and shadow roots are in it, and also as the page itself puts it together.
        const mine = readPage(null, q.domains).lines.join(' ').replace(/\[(?:\d+ )?\w+ "([^"]*)"[^[\]]*\]/g, '$1');
        return { url, has: [mine, document.body?.innerText ?? ''].some((text) => lower(text).includes(lower(q.text))) };
      }
      case 'scroll': if (q.back) { stepsBack(); return { url }; } return step().then((went) => ({ url, ...went }));
      case 'read': {
        // Before anything counts as seen, because the agent gets this answer instead of the page.
        if (memory.stopped) {
          memory.stopped = false;
          throw new No('wrong_site', 'The page tried to send a form to another website, so that was stopped. Read it again before you go on.');
        }
        const { further, dropped } = unread(), { lines, next, robot, faded, left } = readPage(Math.max(q.next, memory.highest + 1), q.domains);
        const parts = partsOf(lines), part = Math.min(q.part, parts.length), text = parts[part - 1]!;
        remember(text);
        return {
          url: cut(url, 500), title: cut(plain(document.title), 200), text: text.trim(), part, parts: parts.length, next, robot, faded,
          hidden: document.hidden, sum: sumOf(lines), left_out: [...left, ...(further ? ['further_down' as const] : []), ...(dropped ? ['dropped' as const] : [])],
        };
      }
      case 'fill': { const before = sum(), filled = fill(q.values); return { url: cut(url, 500), sum: before, filled, wait: listTime() }; }
      case 'leave': return { url, list: leaveLast() };
      case 'holds': {
        if (memory.stopped) {
          memory.stopped = false;
          throw new No('wrong_site', 'While this was filled in, the page tried to send it to another website, so that was stopped. Read the page before you go on.', true);
        }
        return { url: cut(url, 500), filled: check(q.values) };
      }
      case 'shield': shield(q.on); return { url };
      case 'drawn': return drawn().then((drawn) => ({ url, drawn }));
      case 'press': { const before = sum(); return { url, sum: before, ...press(q.control, q.locked, q.domains) }; }
      case 'back': { const before = sum(); history.back(); return { url, sum: before }; }
    }
  } catch (error) {
    if (error instanceof No) return { url, code: error.code, message: error.message, maybe: error.maybe };
    // Anything unexpected could quote the page, so only our own words go back.
    return { url, code: 'page_error', message: 'Something on this page got in the way. Read it again.' };
  }
}

declare global { var zephorgetPage: typeof answer | undefined }
// This file is put into the page for every question, and only the first copy stays.
if (!globalThis.zephorgetPage) { watch(); globalThis.zephorgetPage = answer; }
