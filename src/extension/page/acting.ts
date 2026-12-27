/** Filling in, pressing and scrolling, the way a person's browser would tell the page about it. */
import type { Entry, Filled } from '../../browser/protocol.ts';
import type { Locked } from '../page.ts';
import { cut, plain, tidy } from '../text.ts';
import { memory, No } from './state.ts';
import { all, around, attr, fields, holds, kindOf, LIST, looksLike, nameOf, same, seen, sized, tag, usable, type Kind } from './dom.ts';
import { buys, checkWay, costs, ELSEWHERE, offLimits, robot } from './rules.ts';
import { FORMATS, sumOf } from './reading.ts';

const turnedOff = (el: Element) => (el as HTMLButtonElement).disabled || attr(el, 'aria-disabled') === 'true';
/** What was pressed last can't be pressed any more, so something is happening. */
export const wentOff = () => !!memory.pressed?.isConnected && turnedOff(memory.pressed);

const REFUSED = {
  robot: 'That is part of a robot check. Only the user can do it, in this tab. Ask them, then read the page again.',
  buys: 'That looks like paying or signing up for something. Only the user can do that. No opt-out needs it, so look for another way.',
  off_limits: 'That box is for a password, a payment, an ID number or a file. Only the user can fill it in. '
    + 'Use report_extra_details if the site won’t go on without it.',
};
const gone = (n: number) => `There is no control ${n} on this page any more. Read the page again and use its new number.`;
const changed = (n: number) => `Control ${n} changed since you last read the page: it says something else now, or leads somewhere else. `
  + 'Nothing was done with it. Read the page again.';
/** The control with this number, if it's still what the agent saw and the agent may use it. */
function find(n: number): { el: HTMLElement; kind: Kind } {
  const el = memory.controls.get(n)?.deref(), kind = el?.isConnected ? kindOf(el) : null;
  if (!el || !kind || !usable(el, kind)) throw new No('old_number', gone(n));
  if (robot(el, kind)) throw new No('robot_check', REFUSED.robot);
  if (buys(el, kind)) throw new No('not_for_agents', REFUSED.buys);
  if (offLimits(el, kind)) throw new No('not_for_agents', REFUSED.off_limits);
  if (memory.seenAs.get(n) !== looksLike(el, kind)) throw new No('changed', changed(n));
  if (turnedOff(el)) throw new No('turned_off', `Control ${n} is turned off. Something else on the page may be needed first.`);
  return { el, kind };
}

// ── Filling in ──

const tell = (el: Element, event: Event) => el.dispatchEvent(event);
const opts = { bubbles: true, cancelable: true, composed: true };
/** In a window that isn't in front, the browser doesn't tell the page about this. */
function enter(el: HTMLElement) {
  el.focus({ preventScroll: true });
  if (document.hasFocus()) return;
  tell(el, new FocusEvent('focus'));
  tell(el, new FocusEvent('focusin', { bubbles: true, composed: true }));
}
function leave(el: HTMLElement) {
  el.blur();
  if (document.hasFocus()) return;
  tell(el, new FocusEvent('blur'));
  tell(el, new FocusEvent('focusout', { bubbles: true, composed: true }));
}
/** Sets the value the way the browser itself does, so pages that keep their own copy notice the change. */
function setValue(el: HTMLElement, value: string) {
  const proto = { input: HTMLInputElement, textarea: HTMLTextAreaElement, select: HTMLSelectElement }[tag(el) as 'input'].prototype;
  const typed = tag(el) !== 'select', key = value.at(-1) ?? 'Backspace';
  enter(el);
  if (typed) tell(el, new KeyboardEvent('keydown', { ...opts, key }));
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  tell(el, typed ? new InputEvent('input', { ...opts, cancelable: false, inputType: 'insertText', data: value }) : new Event('input', opts));
  if (typed) tell(el, new KeyboardEvent('keyup', { ...opts, key }));
  tell(el, new Event('change', opts));
}

const CHOICES = `li, [role="option"], ${LIST.split(', ').map((x) => `${x} > *`).join(', ')}`;
/** Choices that show right now. More of them after typing means a list of suggestions opened. */
const lists = () => all(document, CHOICES).filter((el) => seen(el) && sized(el)).length;
const suggests = (el: Element) =>
  ['list', 'aria-autocomplete', 'aria-expanded'].some((a) => el.hasAttribute(a)) || !!around(el, '[role="combobox"]') || !!around(el, LIST);
/** How long to give a list of suggestions to open. */
const LIST_MS = { likely: 1200, maybe: 400, no: 200 };
export const listTime = () => (!memory.typing ? LIST_MS.no : suggests(memory.typing.el) ? LIST_MS.likely : LIST_MS.maybe);
/** Leaves the last box, unless a list opened under it. */
export function leaveLast(): boolean {
  const { typing } = memory, open = !!typing && lists() > typing.lists;
  if (typing && !open) { leave(typing.el); memory.typing = null; }
  return open;
}

export const lower = (text: string) => plain(text).toLowerCase().replace(/"/g, '\'');
function option(el: HTMLSelectElement, wanted: string): HTMLOptionElement | undefined {
  const options = [...el.options].filter((o) => !o.disabled), w = lower(wanted);
  const starts = options.filter((o) => w && lower(o.text).startsWith(w));
  return options.find((o) => lower(o.text) === w) ?? options.find((o) => o.value.toLowerCase() === w) ?? (starts.length === 1 ? starts[0] : undefined);
}
const short = (held: string | boolean) => (typeof held === 'string' ? cut(plain(held), 300) : held);
const YES_NO: Record<string, boolean> = { true: true, yes: true, false: false, no: false };

function fillOne(control: number, value: string | boolean, el: HTMLElement, kind: Kind, last: boolean): Filled {
  const label = cut(nameOf(el, kind), 120), box = el as HTMLInputElement;
  const no = (problem: string): Filled => ({ control, label, holds: short(holds(el, kind)), ok: false, problem });
  if (kind === 'button' || kind === 'link') return { control, label, holds: '', ok: false, problem: `This is a ${kind}. Use browser_press.` };
  if (kind === 'checkbox' || kind === 'choice') {
    const on = typeof value === 'boolean' ? value : YES_NO[value.toLowerCase()];
    if (on === undefined) return no('Use true or false for this one.');
    if (kind === 'choice' && !on) return no('Choose another one instead.');
    if (box.checked !== on) box.click();
    return { control, label, holds: box.checked, ok: box.checked === on };
  }
  if (typeof value === 'boolean') return no('This one needs text.');
  if (kind === 'dropdown') {
    const select = el as unknown as HTMLSelectElement, picked = option(select, value);
    if (picked && costs(picked.text)) return no('That option costs money, so only the user can choose it.');
    if (!picked) return no(`It has no such option. It has: ${cut([...select.options].map((o) => plain(o.text)).filter(Boolean).join('; '), 500)}`);
    setValue(el, picked.value);
    leave(el);
  } else {
    if (box.readOnly) return no('This box can’t be typed in.');
    const before = lists(), format = FORMATS[box.type];
    setValue(el, value);
    if (format && value && !box.value) return no(`This box only takes a ${box.type} written as ${format}.`);
    // Leaving the last one now would close its list of suggestions.
    if (last) memory.typing = { el, lists: before }; else leave(el);
  }
  return { control, label, holds: short(holds(el, kind)), ok: true };
}
export function fill(values: Entry[]): Filled[] {
  // Look at all of them first, so a refusal leaves the form as it was.
  const found = values.map((v) => ({ ...v, ...find(v.control) }));
  memory.acted = performance.now();
  if (memory.typing) leave(memory.typing.el);
  memory.typing = null;
  return found.map(({ control, value, el, kind }, i) => {
    // Filling in one box can change the others.
    if (i) try { find(control); } catch (error) {
      if (!(error instanceof No)) throw error;
      return { control, label: '', holds: '', ok: false, problem: error.message };
    }
    return fillOne(control, value, el, kind, i === found.length - 1);
  });
}
/** A moment later: some pages put back their own value. */
export const check = (values: Entry[]): Filled[] => values.map(({ control, value }) => {
  const el = memory.controls.get(control)?.deref(), kind = el?.isConnected ? kindOf(el) : null;
  if (!el || !kind) return { control, label: '', holds: '', ok: false, problem: 'It’s gone. Read the page again.' };
  const now = holds(el, kind), label = cut(nameOf(el, kind), 120);
  const wanted = kind === 'dropdown' ? tidy(option(el as unknown as HTMLSelectElement, String(value))?.text ?? '') : String(value);
  const ok = typeof now === 'boolean' || same(now) === same(wanted);
  return { control, label, holds: short(now), ok, ...(!ok && { problem: 'It doesn’t hold what you entered.' }) };
});

// ── Pressing ──

/** What the browser itself will say is wrong with a form, in its own words. */
function problemsOf(form: HTMLFormElement): string[] {
  const wrong = (fields(form) as HTMLInputElement[]).filter((f) => f.willValidate && !f.validity.valid);
  const told = wrong.slice(0, 10).map((f) => `${cut(nameOf(f, kindOf(f)!), 60)}: ${cut(plain(f.validationMessage), 90)}`);
  return wrong.length > 10 ? [...told, `and ${wrong.length - 10} more`] : told;
}
/** What a control looks like, short enough to keep. Empty when it's gone. */
export function lookOf(n: number): string {
  const el = memory.controls.get(n)?.deref(), kind = el?.isConnected ? kindOf(el) : null;
  return el && kind && usable(el, kind) ? sumOf([looksLike(el, kind)]) : '';
}
/** The same button again, or one that took its place. Another one that only says the same, such as in the next row, isn't it. */
function isLocked(n: number, locked: Locked[]): boolean {
  const look = lookOf(n);
  return locked.some((l) => l.look === look && (l.control === n || !lookOf(l.control)));
}
const ALREADY = 'You pressed that already, and it isn’t clear what it did, so it wasn’t pressed again. Look first, with browser_read or browser_wait. '
  + 'If the page still looks the same then, ask the user whether it worked. If it didn’t, open the page again in a new tab with browser_open and start over there.';
const HALF = ' It was already half pressed by then, and the page may have acted on that.';

/** What the browser itself does with a form while one of its buttons is pressed. */
function watchForm(view: Window) {
  const off = new AbortController(), { signal } = off;
  let invalid = false, submitted = false, click: Event | null = null;
  view.addEventListener('invalid', () => { invalid = true; }, { capture: true, signal });
  view.addEventListener('submit', () => { submitted = true; }, { capture: true, signal });
  view.addEventListener('click', (e) => { click ??= e; }, { capture: true, signal });
  /** Mistakes stopped it. Not when the page cancels the click: then it may have sent everything by itself. */
  return () => { off.abort(); return invalid && !submitted && !!click && !click.defaultPrevented; };
}
export function press(n: number, locked: Locked[], domains: string[]): { problems: string[]; held: boolean; popup: boolean } {
  const { el, kind } = find(n);
  if (kind === 'box' || kind === 'dropdown') throw new No('wrong_tool', `Control ${n} is a ${kind}. Use browser_fill.`);
  if (isLocked(n, locked)) throw new No('pressed_already', ALREADY);
  const sent = checkWay(el, kind, domains);
  const problems = sent?.button && !sent.form.hasAttribute('novalidate') ? problemsOf(sent.form) : [];
  memory.stopped = false;
  memory.pressed = el;
  memory.spinners = new WeakMap();
  memory.acted = performance.now();
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  const at = el.getBoundingClientRect(), view = el.ownerDocument.defaultView!;
  const spot = { ...opts, view, clientX: at.x + at.width / 2, clientY: at.y + at.height / 2, button: 0, detail: 1 };
  const wasHeld = watchForm(view);
  // From here on the page may act on it at any moment, so whatever stops it now can't say that nothing happened.
  tell(el, new PointerEvent('pointerdown', { ...spot, buttons: 1, isPrimary: true }));
  // A page that cancels this keeps the focus where it is, such as in a box with its suggestions open.
  if (tell(el, new MouseEvent('mousedown', { ...spot, buttons: 1 }))) el.focus({ preventScroll: true });
  tell(el, new PointerEvent('pointerup', { ...spot, isPrimary: true }));
  tell(el, new MouseEvent('mouseup', spot));
  // Some menus are done by now, and gone. Otherwise look again, because the page has had a chance to change things.
  if (el.isConnected && usable(el, kind)) {
    try { checkWay(el, kind, domains); find(n); } catch (error) {
      if (!(error instanceof No)) throw error;
      throw new No(error.code, error.message.replace(' Nothing was done with it.', '') + HALF, true);
    }
    el.click();
  }
  const held = wasHeld() && problems.length > 0;
  if (memory.stopped) { memory.stopped = false; throw new No('wrong_site', ELSEWHERE + HALF, true); }
  return { problems, held, popup: /window\.open\s*\(/.test(attr(around(el, '[onclick]') ?? el, 'onclick')) };
}

// ── Scrolling ──

export const atEnd = () => memory.reached + innerHeight >= (document.scrollingElement?.scrollHeight ?? 0) - 5;
const DRAWN_MS = 700;
/**
 * Whether the browser draws this page. A window that is covered by others is left alone after a moment, while the page still
 * counts as visible. What waits for being drawn never comes then.
 */
export const drawn = () => new Promise<boolean>((done) => {
  requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
  setTimeout(() => done(false), DRAWN_MS);
});
/** One step further down than ever before, or back to where it was. */
export async function scroll(to?: number): Promise<{ at: number; more: boolean; drawn?: boolean }> {
  const root = document.scrollingElement, at = root?.scrollTop ?? 0;
  if (!root || to !== undefined) { root?.scrollTo({ top: to ?? 0, behavior: 'instant' }); return { at, more: false }; }
  memory.reached = Math.min(memory.reached + innerHeight * 0.9, root.scrollHeight - innerHeight);
  root.scrollTo({ top: memory.reached, behavior: 'instant' });
  const shows = await drawn();
  return { at, more: !atEnd(), drawn: shows };
}
