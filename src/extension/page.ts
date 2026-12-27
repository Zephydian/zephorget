/**
 * Runs inside a page, apart from the page's own scripts, when the worker asks. It reads the page as text with a number for
 * each control, fills in and presses. Before anything else it checks that this really is the site it was sent to.
 */
import { PART_CHARS, type Entry, type Filled } from '../browser/protocol.ts';
import { hostAllowed } from '../core/hosts.ts';

export type Ask =
  | { do: 'changes' } | { do: 'read'; next: number; part: number } | { do: 'fill'; values: Entry[] } | { do: 'holds'; values: Entry[] }
  | { do: 'press'; control: number } | { do: 'back' } | { do: 'has'; text: string };
export type Request = Ask & { domains: string[] };
export type PageAnswer = { url: string } & Partial<{
  code: string; message: string; stamp: string; ready: DocumentReadyState; next: number;
  title: string; text: string; part: number; parts: number; robot: 'waiting' | 'done' | null; faded: boolean; /** A form was stopped on its way to another website. */ stopped: boolean; filled: Filled[]; problems: string[]; has: boolean;
}>;
type Kind = 'box' | 'dropdown' | 'checkbox' | 'choice' | 'button' | 'link';
class No extends Error { readonly code: string; constructor(code: string, message: string) { super(message); this.code = code; } }

const numbers = new WeakMap<Element, number>(), controls = new Map<number, WeakRef<HTMLElement>>();
/** What each control said, and where it led, when the agent last saw it. */
const seenAs = new Map<number, string>();
let changes = 0, highest = 0, stopped = false;
new MutationObserver((all) => { changes += all.length; }).observe(document, { subtree: true, childList: true, characterData: true, attributeFilter: ['class', 'hidden', 'disabled', 'open'] });

// A form's boxes can be named after its own functions and hide them, so those are always called this way.
const attr = (el: Element, name: string) => Element.prototype.getAttribute.call(el, name) ?? '';
const all = <E extends HTMLElement = HTMLElement>(root: Element | Document | ShadowRoot, selector: string) => [...(root.nodeType === 1 ? Element.prototype.querySelectorAll.call(root, selector) : (root as Document).querySelectorAll(selector))] as E[];
const tag = (el: Element) => el.localName;
const tidy = (text: string) => text.normalize('NFKC').replace(/[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\ufe00-\ufe0f]|[\u{e0000}-\u{e0fff}]/gu, '').replace(/[\s\p{Cc}\u2800]+/gu, ' ').trim();
/** Only what Zephorget adds itself is in [square brackets], so nothing a site writes can pass for it, however it's put together. */
const plain = (text: string) => tidy(text).replace(/[“”„‟″‶❝❞〝〞〟«»]/g, '"').replace(/[^\P{Ps}({‚]|[⎡⎢⎣]/gu, '(').replace(/[^\P{Pe})}]|[⎤⎥⎦]/gu, ')');
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** The nearest one around it, also through frames and shadow roots. */
function around(el: Element, selector: string): HTMLElement | null {
  for (let at: Element | null = el; at;) {
    const found = Element.prototype.closest.call(at, selector) as HTMLElement | null;
    if (found) return found;
    const root = at.getRootNode();
    at = (root as ShadowRoot).host ?? (root as Document).defaultView?.frameElement ?? null;
  }
  return null;
}
const style = (el: Element) => el.ownerDocument.defaultView!.getComputedStyle(el);
/** What the person could see. Text and boxes hidden from them are left out, because sites use those as traps. */
function seen(el: Element): boolean {
  if (style(el).display === 'contents') return true;
  if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const box = el.getBoundingClientRect(), view = el.ownerDocument.defaultView!;
  return box.width === 0 || box.height === 0 || (box.right + view.scrollX > 0 && box.bottom + view.scrollY > 0);
}

function kindOf(el: Element): Kind | null {
  const type = tag(el) === 'input' ? (el as HTMLInputElement).type : '';
  switch (tag(el)) {
    case 'input': return type === 'hidden' ? null : type === 'checkbox' ? 'checkbox' : type === 'radio' ? 'choice' : ['submit', 'button', 'reset', 'image'].includes(type) ? 'button' : 'box';
    case 'textarea': return 'box';
    case 'select': return 'dropdown';
    case 'button': case 'summary': return 'button';
    case 'a': return el.hasAttribute('href') ? 'link' : el.hasAttribute('onclick') || attr(el, 'role') === 'button' ? 'button' : null;
  }
  const role = attr(el, 'role');
  return role === 'link' ? 'link' : ['button', 'checkbox', 'radio', 'switch', 'option', 'menuitem', 'tab', 'combobox'].includes(role) || el.hasAttribute('onclick') && !el.querySelector('a, button, input, select, textarea') && (el.textContent?.length ?? 0) < 300 ? 'button' : null;
}
const labels = (el: Element) => [...((el as HTMLInputElement).labels ?? [])];
const sized = (el: Element) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
function usable(el: Element, kind: Kind): boolean {
  if (kind === 'button' || kind === 'link') return seen(el);
  if (seen(el) && sized(el)) return true;
  // Checkboxes are often invisible, with something prettier drawn in their place. Their label still shows.
  return (kind === 'checkbox' || kind === 'choice') && (labels(el).some(seen) || (el.checkVisibility({ visibilityProperty: true }) && sized(el)));
}

function nameOf(el: Element, kind: Kind): string {
  const root = el.getRootNode() as Document;
  const by = attr(el, 'aria-labelledby').split(/\s+/).filter(Boolean).map((id) => root.getElementById?.(id)?.textContent ?? '').join(' ');
  const words = (e: Element) => (e as HTMLElement).innerText ?? e.textContent ?? '';
  const own = kind === 'button' || kind === 'link' ? (tag(el) === 'input' ? (el as HTMLInputElement).value : words(el)) : '';
  const label = labels(el).map((l) => { const inside = l.querySelector('select, textarea'); return inside ? words(l).replace(words(inside), '') : words(l); }).join(' ');
  return plain([by, attr(el, 'aria-label'), own, label, attr(el, 'placeholder'), attr(el, 'title'), all(el, 'img[alt]').map((i) => attr(i, 'alt')).join(' '), attr(el, 'name')].find((x) => tidy(x)) ?? '');
}
/** Everything that hints at what a control is for, including names only the site's code uses. */
const hints = (el: Element, kind: Kind) => [nameOf(el, kind), ...['name', 'id', 'placeholder', 'aria-label', 'autocomplete'].map((a) => attr(el, a))].join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');

const WIDGET = '.g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey], [data-captcha], #px-captcha, #challenge-form, #cf-challenge-running, .geetest_holder, .frc-captcha, altcha-widget';
const WIDGET_FRAME = /recaptcha|hcaptcha|challenges\.cloudflare|turnstile|arkoselabs|funcaptcha|captcha-delivery|px-cdn|perimeterx|geetest|friendlycaptcha/i;
const ROBOT = /\b(not|n.t) (a |an )?(ro)?bot\b|\b(i ?.?a?m|you ?.?a?re) (a )?human\b|\bprove (that )?(you|i)\b.*\bhuman\b|\bpress (and|&) hold\b|captcha|characters? (you see|shown|in the (image|picture))/i;
const CHALLENGE = /^(just a moment|attention required|pardon our interruption|verify(ing)? you are human|human verification|security check)/i;
const NOT_FOR_AGENTS = /passw(or)?d|pass ?code|\bpin\b|\bssn\b|social security|security code|(routing|account|iban) ?(no|num(ber)?)\b|passport|driver.{0,3} licen[cs]e/i;
const PAYMENT = /\b(credit|debit|gift|bank|payment) ?card|\bcard ?(no|num(ber)?|name|type|code|details|info(rmation)?|exp\w*)\b|\bcard ?holder|\bon (the |your |my )?card\b|\bcvv2?\b|\bcvc2?\b|\bcsc\b|\bcc ?(num(ber)?|no|csc|cvv|cvc|exp\w*|name|type|given|family|additional|month|year|mm|yy)\b|\bexpir(y|ation|es)\b|\bexp ?(date|month|year|mm|yy)\b/i;
/** Tested on what the person sees only, because names in the code can hold long numbers. */
const CARD_BOX = /^(card|payment)\W*$|(?<![\dx•*#])(?:[\dx•*#]{4} ?){3}[\dx•*#]{1,4}(?![\dx•*#])/i, CARD_DATE = /\bmm ?[/.|-]? ?yy(yy)?\b/i;
const BUYING = 'pay|buy|purchase|check ?out|subscribe|donate|add to (?:cart|basket)|order now|place (?:my |your |the )?order|start (?:my |your |a )?(?:free )?trial|(?:continue|proceed|go) to (?:payment|billing)';
const BUYS = new RegExp(`\\b(?:${BUYING})\\b`, 'i');
/** "Do not buy or sell my details" is the opposite. */
const REFUSES = new RegExp(`\\b(?:do not|don.?t|never|not|without)(?:,? (?:sell|share|rent|trade|or|and|to|have|need|want))*,? (?:${BUYING})\\b`, 'gi');
/** A price, but not nothing, and not what a house is worth. */
const PRICE = /(?:[$€£]|\b(?:usd|eur|gbp)) ?(?!0+(?:[.,]0+)?(?![\d.,]*\d))(?:\d,\d{3}|\d{1,4})(?:[.,]\d{2})?(?![\d.,]*\d| ?[km]\b)|(?<![\d.,])(?!0+(?:[.,]0+)? )\d{1,4}(?:[.,]\d{2})? ?(?:[€£]|(?:usd|eur|gbp|dollars)\b)/i;

/** Only looked up once for each form while a page is read. */
let known: Map<Element, HTMLElement[]> | null = null;
function fields(form: Element): HTMLElement[] {
  const found = known?.get(form) ?? all(form, 'input, select, textarea').filter((f) => { const k = kindOf(f); return k && k !== 'button' && usable(f, k); });
  known?.set(form, found);
  return found;
}
const looksRobot = (el: Element, kind: Kind) => !!around(el, WIDGET) || (kind !== 'link' && hints(el, kind).length < 400 && ROBOT.test(hints(el, kind)));
/** A robot check, or the button of a form that is nothing but one. */
function robot(el: Element, kind: Kind): boolean {
  if (looksRobot(el, kind)) return true;
  const form = kind === 'button' ? around(el, 'form') : null;
  const inside = form ? fields(form) : [];
  return inside.length > 0 && inside.every((f) => looksRobot(f, kindOf(f)!));
}
const cardBox = (el: Element, kind: Kind) => {
  if (kind !== 'box' && kind !== 'dropdown') return false;
  const all = hints(el, kind), shows = [nameOf(el, kind), attr(el, 'placeholder')];
  return PAYMENT.test(all) || shows.some((x) => CARD_BOX.test(tidy(x)) || CARD_DATE.test(tidy(x))) && !/birth|\bdob\b/i.test(all);
};
/** Paying, or signing up for something that costs money. Looks at all it says, so a hidden name can't cover up what is on it. */
function buys(el: Element, kind: Kind): boolean {
  if (kind !== 'button' && kind !== 'link') return false;
  const says = [nameOf(el, kind), (el as HTMLElement).innerText ?? '', tag(el) === 'input' ? (el as HTMLInputElement).value : '', attr(el, 'aria-label'), attr(el, 'title')].map((x) => tidy(x));
  // Search results are often one long link, with a whole person in it.
  if (says.some((x) => (kind === 'button' || x.length < 120) && (BUYS.test(x.replace(REFUSES, ' ')) || PRICE.test(x)))) return true;
  const form = kind === 'button' ? around(el, 'form') : null;
  // With a card filled in, any button of the form may be the one that pays.
  return !!form && fields(form).some((f) => kindOf(f) === 'box' && !!(f as HTMLInputElement).value && cardBox(f, 'box'));
}
const offLimits = (el: Element, kind: Kind) => tag(el) === 'input' && ['password', 'file'].includes((el as HTMLInputElement).type) || cardBox(el, kind) || buys(el, kind) || (kind === 'box' || kind === 'dropdown') && NOT_FOR_AGENTS.test(hints(el, kind));

const domainsOK = (link: string, domains: string[]) => hostAllowed(link, domains);
const holds = (el: Element, kind: Kind): string | boolean => kind === 'checkbox' || kind === 'choice' ? (el as HTMLInputElement).checked
  : kind === 'dropdown' ? [...(el as HTMLSelectElement).selectedOptions].map((o) => tidy(o.text)).join(', ') : (el as HTMLInputElement).value;

const linkOf = (el: Element) => around(el, 'a[href]') as HTMLAnchorElement | null;
const hrefOf = (link: Element) => { const href = attr(link, 'href').trim(); return URL.canParse(href, link.baseURI) ? new URL(href, link.baseURI) : null; };
/** The form that pressing this sends. Other buttons, and links that go nowhere, often send the form they are in from a script. */
function formOf(el: Element, kind: Kind): { form: HTMLFormElement | null; button: HTMLButtonElement | null } {
  const button = around(el, 'button, input') as HTMLButtonElement | null, link = linkOf(el);
  if (button && ['submit', 'image'].includes(button.type)) return { form: button.form, button };
  return { form: kind === 'button' || link && /^(#|javascript:)/i.test(attr(link, 'href').trim()) ? around(el, 'form') as HTMLFormElement | null : null, button: null };
}
/** Where a form goes. Read from its attributes, because a box called "action" would hide the form's own. */
function actionOf(form: Element, button: Element | null): string {
  const action = (button && attr(button, 'formaction')) || attr(form, 'action') || form.ownerDocument.URL;
  return URL.canParse(action, form.baseURI) ? new URL(action, form.baseURI).href.replace(/^about:(blank|srcdoc).*/, location.href) : '';
}
/** What makes a control the one the agent saw. Counters and countdowns may move on, and so may everything that isn't a letter or number. */
function looksLike(el: Element, kind: Kind): string {
  const name = nameOf(el, kind).replace(/\(\d{1,3}\)|\b\d{1,3} ?(s|secs?|seconds?)\b|\b\d+ ?(\/|of) ?\d+\b|\b\d+ (characters?|chars?)\b/gi, '');
  const link = kind === 'link' || kind === 'button' ? linkOf(el) : null, { form, button } = kind === 'link' || kind === 'button' ? formOf(el, kind) : { form: null, button: null };
  return [kind, same(name), link ? (hrefOf(link)?.href ?? '').replace(/#.*$/, '') : '', form ? actionOf(form, button).replace(/#.*$/, '') : ''].join('\n');
}

/** The whole page as lines of text. */
function readPage(next: number, domains: string[]) {
  const lines: string[] = [];
  let line = '', visited = 0, waiting = false, done = false, faded = false;
  const end = () => { if (!/^[-#]?$/.test(line.trim())) lines.push(line.trim()); line = ''; };
  const add = (text: string) => { if (text) line += `${line && !line.endsWith(' ') ? ' ' : ''}${text}`; };
  const quote = (text: string, max: number) => `"${cut(text.replace(/"/g, '\''), max)}"`;

  function robotLine(el: Element, kind: Kind | null) {
    const token = [...all(around(el, 'form') ?? document, '[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]')] as unknown as HTMLInputElement[];
    const solved = token.some((t) => t.value) || (kind === 'checkbox' && (el as HTMLInputElement).checked) || (kind === 'box' && !!(el as HTMLInputElement).value);
    if (solved) done = true; else waiting = true;
    end(); lines.push(solved ? '[robot check: done by the user]' : '[robot check: only the user can do this]');
  }
  function control(el: HTMLElement, kind: Kind) {
    const name = nameOf(el, kind), required = (el as HTMLInputElement).required || attr(el, 'aria-required') === 'true';
    // Some sites make the button itself the check, and it only starts once pressed.
    if (kind === 'button' && el.matches(WIDGET)) { robotLine(el, kind); return add(`[the check is the button ${quote(name, 100)}]`); }
    if (robot(el, kind)) return kind === 'button' ? add(`[button ${quote(name, 100)}: part of the robot check]`) : robotLine(el, kind);
    if (offLimits(el, kind)) return add(`[${kind === 'button' || kind === 'link' ? kind : (el as HTMLInputElement).type === 'file' ? 'file upload' : 'box'} ${quote(name, 200)}${required ? ', required' : ''}: not for you, only the user can ${kind === 'button' || kind === 'link' ? 'press this' : 'fill this in'}]`);
    let n = numbers.get(el);
    if (!n) { n = highest = next++; numbers.set(el, n); controls.set(n, new WeakRef(el)); }
    const now = holds(el, kind), off = (el as HTMLInputElement).disabled || attr(el, 'aria-disabled') === 'true';
    let state = '';
    if (kind === 'box') state = now ? `: ${quote(plain(String(now)), 300)}` : ': empty';
    if (kind === 'checkbox') state = now ? ': ticked' : ': not ticked';
    if (kind === 'choice') state = now ? ': chosen' : ': not chosen';
    if (kind === 'dropdown') {
      const options = [...(el as HTMLSelectElement).options].map((o) => plain(o.text)).filter(Boolean);
      state = `: ${quote(plain(String(now)), 100)}, options: ${options.slice(0, 12).map((o) => quote(o, 60)).join('; ')}${options.length > 12 ? `; and ${options.length - 12} more` : ''}`;
    }
    if (kind === 'button') { const on = attr(el, 'aria-checked') || attr(el, 'aria-expanded') || attr(el, 'aria-selected'); if (on) state = on === 'true' ? ': on' : ': off'; }
    if (kind === 'link') { const href = (el as HTMLAnchorElement).href; if (/^https?:/.test(href) && !domainsOK(href, domains)) state = `: goes to ${new URL(href).hostname}, not allowed`.replace(/[[\]]/g, ''); }
    add(`[${n} ${kind} ${quote(name, kind === 'checkbox' || kind === 'choice' ? 600 : 300)}${required ? ' (required)' : ''}${off ? ' (turned off)' : ''}${state}]`);
  }
  /** `named`: inside a label whose control already says the same. */
  function walk(node: Node, named = false) {
    if (visited++ > 30_000) return;
    if (node.nodeType === 3) { if (!named) add(plain(node.nodeValue ?? '')); return; }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement, name = tag(el);
    if (['script', 'style', 'noscript', 'template', 'svg', 'head', 'option', 'object', 'embed'].includes(name)) return;
    const kind = kindOf(el);
    if (kind) { if (usable(el, kind)) { if (['box', 'dropdown', 'checkbox', 'choice'].includes(kind)) end(); control(el, kind); if (kind !== 'link') end(); } return; }
    if (!seen(el)) {
      // Pages often fade things in, and that waits until the tab is in front. Say it's there, but leave its controls alone.
      if (document.hidden && el.checkVisibility({ visibilityProperty: true }) && plain(el.innerText ?? '')) { faded = true; end(); lines.push(`[not showing yet: ${quote(plain(el.innerText), 3000)}]`); }
      return;
    }
    if (name === 'iframe') {
      const inner = (el as HTMLIFrameElement).contentDocument, src = attr(el, 'src'), box = el.getBoundingClientRect();
      if (WIDGET_FRAME.test(src) || around(el, WIDGET)) { if (!around(el, '.grecaptcha-badge') && box.width > 20 && box.height > 20 && !lines.at(-1)?.startsWith('[robot check')) robotLine(el, null); return; }
      if (inner?.body) { end(); walk(inner.body); end(); } else if (box.width > 100 && box.height > 50) { end(); lines.push(`[a part from ${URL.canParse(src, document.baseURI) ? cut(new URL(src, document.baseURI).hostname, 100) || 'elsewhere' : 'elsewhere'}, can't be read]`); }
      return;
    }
    // Some checks keep their frame out of reach. What they leave in the page still shows there is one.
    if (el.matches(WIDGET) && !el.querySelector('iframe') && el.getBoundingClientRect().height > 20) { robotLine(el, null); return; }
    const inline = /^(inline|contents)/.test(style(el).display) && name !== 'br';
    if (!inline) end();
    if (/^h[1-6]$/.test(name)) line = '# ';
    if (name === 'li') line = '- ';
    const inside = named || (name === 'label' && !!(el as HTMLLabelElement).control && usable((el as HTMLLabelElement).control!, kindOf((el as HTMLLabelElement).control!) ?? 'box'));
    const children = el.shadowRoot ? el.shadowRoot.childNodes : name === 'slot' && (el as HTMLSlotElement).assignedNodes().length ? (el as HTMLSlotElement).assignedNodes() : el.childNodes;
    for (const child of children) walk(child, inside);
    if (!inline) end();
  }
  known = new Map();
  try { if (document.body) walk(document.body); } finally { known = null; }
  end();
  if (CHALLENGE.test(document.title)) waiting = true;
  return { lines, next, robot: waiting ? 'waiting' as const : done ? 'done' as const : null, faded };
}

function find(n: number): { el: HTMLElement; kind: Kind } {
  const el = controls.get(n)?.deref();
  const kind = el?.isConnected ? kindOf(el) : null;
  if (!el || !kind || !usable(el, kind)) throw new No('old_number', `There is no control ${n} on this page any more. Read the page again and use its new number.`);
  if (robot(el, kind)) throw new No('robot_check', 'That is part of a robot check. Only the user can do it, in this tab. Ask them, then read the page again.');
  if (buys(el, kind)) throw new No('not_for_agents', 'That looks like paying or signing up for something. Only the user can do that. No opt-out needs it, so look for another way.');
  if (offLimits(el, kind)) throw new No('not_for_agents', 'That box is for a password, a payment, an ID number or a file. Only the user can fill it in. Use report_extra_details if the site won’t go on without it.');
  if (seenAs.get(n) !== looksLike(el, kind)) throw new No('changed', `Control ${n} changed since you last read the page: it says something else now, or leads somewhere else. Nothing was done with it. Read the page again.`);
  if ((el as HTMLInputElement).disabled || attr(el, 'aria-disabled') === 'true') throw new No('turned_off', `Control ${n} is turned off. Something else on the page may be needed first.`);
  return { el, kind };
}

const tell = (el: Element, event: Event) => el.dispatchEvent(event);
const opts = { bubbles: true, cancelable: true, composed: true };
/** Sets the value the way the browser itself does, so pages that keep their own copy notice the change. */
function setValue(el: HTMLElement, value: string) {
  const proto = { input: HTMLInputElement, textarea: HTMLTextAreaElement, select: HTMLSelectElement }[tag(el) as 'input'].prototype;
  el.focus({ preventScroll: true });
  if (tag(el) !== 'select') tell(el, new KeyboardEvent('keydown', { ...opts, key: value.at(-1) ?? 'Backspace' }));
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  tell(el, tag(el) === 'select' ? new Event('input', opts) : new InputEvent('input', { ...opts, cancelable: false, inputType: 'insertText', data: value }));
  if (tag(el) !== 'select') tell(el, new KeyboardEvent('keyup', { ...opts, key: value.at(-1) ?? 'Backspace' }));
  tell(el, new Event('change', opts));
  el.blur();
  if (!document.hasFocus()) { tell(el, new FocusEvent('blur')); tell(el, new FocusEvent('focusout', { bubbles: true, composed: true })); }
}
const same = (a: string) => a.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const lower = (text: string) => plain(text).toLowerCase().replace(/"/g, '\'');
function option(el: HTMLSelectElement, wanted: string): HTMLOptionElement | undefined {
  const options = [...el.options].filter((o) => !o.disabled), w = lower(wanted);
  const starts = options.filter((o) => w && lower(o.text).startsWith(w));
  return options.find((o) => lower(o.text) === w) ?? options.find((o) => o.value.toLowerCase() === w) ?? (starts.length === 1 ? starts[0] : undefined);
}
const short = (held: string | boolean) => (typeof held === 'string' ? cut(plain(held), 300) : held);
function fill(values: Entry[]): Filled[] {
  // Look at all of them first, so a refusal leaves the form as it was.
  const found = values.map((v) => ({ ...v, ...find(v.control) }));
  return found.map(({ control, value, el, kind }, i) => {
    // Filling in one box can change the others.
    if (i) try { find(control); } catch (error) { if (!(error instanceof No)) throw error; return { control, label: '', holds: '', ok: false, problem: error.message }; }
    const label = cut(nameOf(el, kind), 120), box = el as HTMLInputElement;
    const no = (problem: string): Filled => ({ control, label, holds: short(holds(el, kind)), ok: false, problem });
    if (kind === 'button' || kind === 'link') return { control, label, holds: '', ok: false, problem: `This is a ${kind}. Use browser_press.` };
    if (kind === 'checkbox' || kind === 'choice') {
      const on = typeof value === 'boolean' ? value : ({ true: true, yes: true, false: false, no: false } as Record<string, boolean>)[value.toLowerCase()];
      if (on === undefined) return no('Use true or false for this one.');
      if (kind === 'choice' && !on) return no('Choose another one instead.');
      if (box.checked !== on) box.click();
      return { control, label, holds: box.checked, ok: box.checked === on };
    }
    if (typeof value === 'boolean') return no('This one needs text.');
    if (kind === 'dropdown') {
      const picked = option(el as unknown as HTMLSelectElement, value);
      if (!picked) return no(`It has no such option. It has: ${cut([...(el as unknown as HTMLSelectElement).options].map((o) => plain(o.text)).filter(Boolean).join('; '), 500)}`);
      setValue(el, picked.value);
    } else {
      if (box.readOnly) return no('This box can’t be typed in.');
      setValue(el, value);
    }
    return { control, label, holds: short(holds(el, kind)), ok: true };
  });
}
/** A moment later: some pages put back their own value. */
const check = (values: Entry[]): Filled[] => values.map(({ control, value }) => {
  const el = controls.get(control)?.deref(), kind = el?.isConnected ? kindOf(el) : null;
  if (!el || !kind) return { control, label: '', holds: '', ok: false, problem: 'It’s gone. Read the page again.' };
  const now = holds(el, kind), label = cut(nameOf(el, kind), 120);
  const wanted = kind === 'dropdown' ? tidy(option(el as unknown as HTMLSelectElement, String(value))?.text ?? '') : String(value);
  const ok = typeof now === 'boolean' ? true : same(now) === same(wanted);
  return { control, label, holds: short(now), ok, ...(!ok && { problem: 'It doesn’t hold what you entered.' }) };
});

const FILE = /\.(pdf|zip|dmg|pkg|exe|msi|docx?|xlsx?|csv|rar|7z|gz|apk|iso|jar)$/i;
const ELSEWHERE = 'That form sends its details to another website, so it wasn’t sent.';
/** Refuses anything that would leave the site or download a file. New tabs open in this one instead. */
function checkWay(el: HTMLElement, kind: Kind, domains: string[]) {
  const link = linkOf(el), to = link && hrefOf(link);
  if (link && to?.protocol !== 'javascript:') {
    if (!to || !domainsOK(to.href, domains)) throw new No('wrong_site', `That link goes ${to && /^https?:$/.test(to.protocol) ? `to ${cut(to.hostname, 100)}, which isn’t this broker’s own site` : 'somewhere other than a web page'}, so it wasn’t opened.`);
    if (link.hasAttribute('download') || FILE.test(to.pathname)) throw new No('download', 'That link downloads a file, so it wasn’t opened.');
  }
  if (link && !/^_?(self|top|parent)?$/i.test(link.target || base())) link.target = '_self';
  const { form, button } = formOf(el, kind);
  if (!form) return null;
  if (!domainsOK(actionOf(form, button), domains)) throw new No('wrong_site', ELSEWHERE);
  if (!/^_?(self|top|parent)?$/i.test((button && attr(button, 'formtarget')) || attr(form, 'target') || base())) { button?.removeAttribute('formtarget'); Element.prototype.setAttribute.call(form, 'target', '_self'); }
  return { form, button };
}
/** For a few seconds after a press, nothing the page does to a form can send it to another website. */
function guard(el: HTMLElement, domains: string[]) {
  const off = new AbortController(), views = new Set<Window>([window, el.ownerDocument.defaultView!]);
  let last: SubmitEvent | null = null;
  const stop = (e: Event) => { stopped = true; e.preventDefault(); e.stopImmediatePropagation(); };
  const sending = (e: Event) => { last = e as SubmitEvent; if (!e.defaultPrevented && !domainsOK(actionOf(e.target as Element, last.submitter), domains)) stop(e); };
  for (const view of views) {
    for (const capture of [true, false]) view.addEventListener('submit', sending, { capture, signal: off.signal });
    // Comes last, and also when a script sends the form by itself. It's too late to stop the form here, so it goes empty.
    view.addEventListener('formdata', (e) => {
      const by = last && !last.defaultPrevented ? last.submitter : null;
      if (!domainsOK(actionOf(e.target as Element, by), domains)) { stopped = true; for (const key of [...(e as FormDataEvent).formData.keys()]) (e as FormDataEvent).formData.delete(key); }
      last = null;
    }, { capture: true, signal: off.signal });
    view.addEventListener('click', (e) => {
      const link = e.target && (e.target as Node).nodeType === 1 ? linkOf(e.target as Element) : null, to = link && hrefOf(link);
      if (link && !e.defaultPrevented && to?.protocol !== 'javascript:' && !(to && domainsOK(to.href, domains))) stop(e);
    }, { signal: off.signal });
  }
  setTimeout(() => off.abort(), 5000);
}

function press(n: number, domains: string[]): string[] {
  const { el, kind } = find(n);
  if (kind === 'box' || kind === 'dropdown') throw new No('wrong_tool', `Control ${n} is a ${kind}. Use browser_fill.`);
  const sent = checkWay(el, kind, domains), problems: string[] = [];
  if (sent?.button && !sent.form.hasAttribute('novalidate')) {
    const wrong = (fields(sent.form) as HTMLInputElement[]).filter((f) => f.willValidate && !f.validity.valid);
    problems.push(...wrong.slice(0, 10).map((f) => `${cut(nameOf(f, kindOf(f)!), 60)}: ${cut(plain(f.validationMessage), 90)}`), ...(wrong.length > 10 ? [`and ${wrong.length - 10} more`] : []));
  }
  stopped = false;
  guard(el, domains);
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  const at = el.getBoundingClientRect(), spot = { ...opts, view: el.ownerDocument.defaultView, clientX: at.x + at.width / 2, clientY: at.y + at.height / 2, button: 0, detail: 1 };
  tell(el, new PointerEvent('pointerdown', { ...spot, buttons: 1, isPrimary: true })); tell(el, new MouseEvent('mousedown', { ...spot, buttons: 1 }));
  el.focus({ preventScroll: true });
  tell(el, new PointerEvent('pointerup', { ...spot, isPrimary: true })); tell(el, new MouseEvent('mouseup', spot));
  // Some menus are done by now, and gone. Otherwise look again, because the page has had a chance to change things.
  if (el.isConnected && usable(el, kind)) {
    checkWay(el, kind, domains);
    find(n);
    el.click();
  }
  if (stopped) { stopped = false; throw new No('wrong_site', ELSEWHERE); }
  return problems;
}
const base = () => { const b = document.querySelector('base[target]'); return b ? attr(b, 'target') : ''; };

function answer(q: Request): PageAnswer {
  const url = location.href;
  // Checked here too: the page may have changed since the worker looked, and the browser lets us into every site on the list.
  if (!domainsOK(url, q.domains)) return { url: '', code: 'left_site', message: 'This tab is no longer on this broker’s own site, so nothing was read or done. Open the right page again with browser_open.' };
  try {
    switch (q.do) {
      case 'changes': return { url, stamp: `${performance.timeOrigin}:${changes}`, ready: document.readyState };
      case 'has': return { url, has: tidy(document.body?.innerText ?? '').toLowerCase().includes(tidy(q.text).toLowerCase()) };
      case 'read': {
        const { lines, next, robot, faded } = readPage(Math.max(q.next, highest + 1), q.domains);
        const parts: string[] = [''];
        for (let line of lines) {
          // A very long line goes on in the next part, but never in the middle of a control.
          while (line.length > PART_CHARS) { const at = [line.lastIndexOf(' [', PART_CHARS), line.lastIndexOf(' ', PART_CHARS)].find((x) => x > 0) ?? PART_CHARS; parts.push(line.slice(0, at)); line = line.slice(at).trim(); parts.push(''); }
          if (parts.at(-1)!.length + line.length > PART_CHARS) parts.push('');
          parts[parts.length - 1] += `${line}\n`;
        }
        if (parts.length > 1) parts.splice(0, parts.length, ...parts.filter(Boolean));
        const part = Math.min(q.part, parts.length);
        // Only what the agent gets to see counts as seen.
        for (const [, n] of parts[part - 1]!.matchAll(/\[(\d+) /g)) { const el = controls.get(Number(n))?.deref(), kind = el && kindOf(el); if (kind) seenAs.set(Number(n), looksLike(el, kind)); }
        const was = stopped;
        stopped = false;
        return { stopped: was, url: cut(url, 500), title: cut(plain(document.title), 200), text: parts[part - 1]!.trim(), part, parts: parts.length, next, robot, faded };
      }
      case 'fill': return { url: cut(url, 500), filled: fill(q.values) };
      case 'holds': return { url: cut(url, 500), filled: check(q.values) };
      case 'press': return { url, problems: press(q.control, q.domains) };
      case 'back': history.back(); return { url };
    }
  } catch (error) {
    // Anything unexpected could quote the page, so only our own words go back.
    return error instanceof No ? { url, code: error.code, message: error.message } : { url, code: 'page_error', message: 'Something on this page got in the way. Read it again.' };
  }
}

declare global { var zephorgetPage: ((q: Request) => PageAnswer) | undefined }
globalThis.zephorgetPage ??= answer;
