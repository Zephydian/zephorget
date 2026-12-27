/** Going down everything that scrolls, for what only loads then. */
import { all, around, LIST, seen, sized, style, tag } from './dom.ts';
import { memory } from './state.ts';

/** Smaller boxes hold no results. */
const SMALL = 60;
/** This many lines that came or went are more than a banner that changed. */
const MANY_LINES = 5;
/** Longer pages aren't compared line by line. */
const LONG_TEXT = 300_000;

/** The page itself first, then every box and frame in it that scrolls by itself. */
function scrollers(): Element[] {
  const found: Element[] = [];
  const isRoot = (el: Element) => el === el.ownerDocument.scrollingElement;
  const goesOn = (el: Element) => el.scrollHeight > el.clientHeight + 5 && (el === document.scrollingElement || (el.clientHeight >= SMALL && el.clientWidth >= SMALL));
  function look(root: Document | ShadowRoot) {
    const page = (root as Document).scrollingElement;
    if (page && goesOn(page)) found.push(page);
    for (const el of all(root, '*')) {
      if (el.shadowRoot) look(el.shadowRoot);
      if (tag(el) === 'iframe') { const inner = (el as unknown as HTMLIFrameElement).contentDocument; if (inner && seen(el) && sized(el)) look(inner); continue; }
      if (!goesOn(el) || isRoot(el) || ['textarea', 'select'].includes(tag(el)) || !/auto|scroll/.test(style(el).overflowY) || !seen(el)) continue;
      // An open list of suggestions closes when it's scrolled, and is all there already.
      if (!memory.typing || !around(el, LIST)) found.push(el);
    }
  }
  look(document);
  return found;
}
function linesOf(el: Element): Set<string> {
  const text = (el === el.ownerDocument.scrollingElement ? el.ownerDocument.body : el as HTMLElement)?.innerText ?? '';
  return new Set(text.length > LONG_TEXT ? [] : text.split('\n').map((l) => l.trim()).filter(Boolean));
}
const without = (lines: Set<string>, now: Set<string>) => [...lines].filter((l) => !now.has(l)).length;
const atEnd = (el: Element) => (memory.reached.get(el) ?? 0) + el.clientHeight >= el.scrollHeight - 5;

/**
 * What is still missing: more to scroll to, or rows that were there on the way and are gone again, because some lists only
 * keep what is in view. When what was there first is gone too, the page shows something else now, so that starts over.
 */
export function unread(): { further: boolean; dropped: boolean } {
  let dropped = false;
  for (const [el, { first, passed }] of memory.passed) {
    const now = linesOf(el);
    if (!el.isConnected || without(first, now) >= MANY_LINES) { memory.passed.delete(el); memory.reached.delete(el); }
    else if (without(passed, now) >= MANY_LINES) dropped = true;
  }
  return { further: !scrollers().every(atEnd), dropped };
}

const DRAWN_MS = 700;
/**
 * Whether the browser draws this page. A window that is covered by others is left alone after a moment, while the page still
 * counts as visible. What waits for being drawn never comes then.
 */
export const drawn = () => new Promise<boolean>((done) => {
  requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
  setTimeout(() => done(false), DRAWN_MS);
});

/** Where everything was before we went down. */
const before = new Map<Element, number>();
/** One step further down than ever before, in the first one that isn't at its end. */
export async function step(): Promise<{ more: boolean; drawn: boolean }> {
  const found = scrollers(), el = found.find((e) => !atEnd(e));
  if (!el) return { more: false, drawn: true };
  for (const e of found) if (!before.has(e)) before.set(e, e.scrollTop);
  const { first, passed } = memory.passed.get(el) ?? { first: linesOf(el), passed: new Set<string>() };
  memory.passed.set(el, { first, passed });
  if (el !== document.scrollingElement) el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  const to = Math.min((memory.reached.get(el) ?? 0) + el.clientHeight * 0.9, el.scrollHeight - el.clientHeight);
  memory.reached.set(el, to);
  el.scrollTo({ top: to, behavior: 'instant' });
  const shows = await drawn();
  for (const line of linesOf(el)) passed.add(line);
  return { more: !scrollers().every(atEnd), drawn: shows };
}
/** Everything back to where it was, the inner ones first. */
export function stepsBack() {
  for (const [el, top] of [...before].reverse()) el.scrollTo({ top, behavior: 'instant' });
  before.clear();
}
