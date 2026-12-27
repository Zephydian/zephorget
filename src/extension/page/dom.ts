/** Finding, naming and measuring what is on a page. */
import { plain, tidy } from '../text.ts';

export type Kind = 'box' | 'dropdown' | 'checkbox' | 'choice' | 'button' | 'link';

// A form's boxes can be named after its own functions and hide them, so those are always called this way.
export const attr = (el: Element, name: string) => Element.prototype.getAttribute.call(el, name) ?? '';
export const all = <E extends HTMLElement = HTMLElement>(root: Element | Document | ShadowRoot, selector: string) =>
  [...(root.nodeType === 1 ? Element.prototype.querySelectorAll.call(root, selector) : (root as Document).querySelectorAll(selector))] as E[];
export const tag = (el: Element) => el.localName;
/** The nearest one around it, also through frames and shadow roots. */
export function around(el: Element, selector: string): HTMLElement | null {
  for (let at: Element | null = el; at;) {
    const found = Element.prototype.closest.call(at, selector) as HTMLElement | null;
    if (found) return found;
    const root = at.getRootNode();
    at = (root as ShadowRoot).host ?? (root as Document).defaultView?.frameElement ?? null;
  }
  return null;
}

// ── What shows ──

export const style = (el: Element) => el.ownerDocument.defaultView!.getComputedStyle(el);
/** What the person could see. Text and boxes hidden from them are left out, because sites use those as traps. */
export function seen(el: Element): boolean {
  if (style(el).display === 'contents') return true;
  if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const box = el.getBoundingClientRect(), view = el.ownerDocument.defaultView!;
  return box.width === 0 || box.height === 0 || (box.right + view.scrollX > 0 && box.bottom + view.scrollY > 0);
}
export const sized = (el: Element) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
export function usable(el: Element, kind: Kind): boolean {
  if (kind === 'button' || kind === 'link') return seen(el);
  if (seen(el) && sized(el)) return true;
  // Checkboxes are often invisible, with something prettier drawn in their place. Their label still shows.
  if (kind !== 'checkbox' && kind !== 'choice') return false;
  return labels(el).some(seen) || (el.checkVisibility({ visibilityProperty: true }) && sized(el));
}

// ── What kind of control it is ──

export const LIST = ['suggest', 'autocomplete', 'typeahead', 'listbox', 'dropdown']
  .flatMap((w) => [`[class*="${w}" i]`, `[id*="${w}" i]`]).join(', ');
const PLAIN = ['li', 'div', 'span', 'td', 'p', 'i', 'b'];
const ROLES = ['button', 'checkbox', 'radio', 'switch', 'option', 'menuitem', 'tab', 'combobox'];
const BUTTONS = ['submit', 'button', 'reset', 'image'];
/** Lists and menus made of plain elements, with nothing but the mouse pointer to show that they can be pressed. */
function actsLikeButton(el: Element): boolean {
  if (!PLAIN.includes(tag(el))) return false;
  const listed = tag(el) === 'li' && !!around(el, LIST);
  if (!listed && (style(el).cursor !== 'pointer' || style(el.ownerDocument.body).cursor === 'pointer')) return false;
  if (el.querySelector('li, label') || around(el, 'label, a, button, summary')) return false;
  if (listed) return true;
  const kids = [...el.children]; // Several of the same kind are the choices, and this is only what holds them.
  return !(kids.length > 1 && kids.every((k) => tag(k) === tag(kids[0]!) && k.className === kids[0]!.className));
}
function inputKind(type: string): Kind | null {
  if (type === 'hidden') return null;
  if (type === 'checkbox') return 'checkbox';
  if (type === 'radio') return 'choice';
  return BUTTONS.includes(type) ? 'button' : 'box';
}
export function kindOf(el: Element): Kind | null {
  const role = attr(el, 'role');
  switch (tag(el)) {
    case 'input': return inputKind((el as HTMLInputElement).type);
    case 'textarea': return 'box';
    case 'select': return 'dropdown';
    case 'button': case 'summary': return 'button';
    case 'a': return el.hasAttribute('href') ? 'link' : el.hasAttribute('onclick') || role === 'button' ? 'button' : null;
  }
  if (role === 'link') return 'link';
  const by = ROLES.includes(role) ? 'role' : el.hasAttribute('onclick') ? 'onclick' : actsLikeButton(el) ? 'looks' : null;
  // Something like a combobox is often drawn around the real box.
  if (!by || el.querySelector('a, button, input, select, textarea')) return null;
  const length = by === 'role' ? 1 : el.textContent?.trim().length ?? 0;
  return length < 300 && (length > 0 || by === 'onclick') ? 'button' : null;
}

// ── What it says ──

export const same = (a: string) => a.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const labels = (el: Element) => [...((el as HTMLInputElement).labels ?? [])];
const words = (e: Element) => (e as HTMLElement).innerText ?? e.textContent ?? '';
const labelOf = (el: Element) => labels(el).map((l) => {
  const inside = l.querySelector('select, textarea');
  return inside ? words(l).replace(words(inside), '') : words(l);
}).join(' ');
const ownText = (el: Element, kind: Kind) =>
  (kind !== 'button' && kind !== 'link' ? '' : tag(el) === 'input' ? (el as HTMLInputElement).value : words(el));
/** What the person sees on it or next to it, when its name for screen readers leaves that out. */
export function alsoShows(el: Element, kind: Kind): string {
  const text = plain(ownText(el, kind) || labelOf(el));
  return same(nameOf(el, kind)).includes(same(text)) ? '' : text;
}
export function nameOf(el: Element, kind: Kind): string {
  const root = el.getRootNode() as Document;
  const ids = attr(el, 'aria-labelledby').split(/\s+/).filter(Boolean);
  const names = [
    ids.map((id) => root.getElementById?.(id)?.textContent ?? '').join(' '), attr(el, 'aria-label'), ownText(el, kind), labelOf(el),
    attr(el, 'placeholder'), attr(el, 'title'), all(el, 'img[alt]').map((i) => attr(i, 'alt')).join(' '), attr(el, 'name'),
  ];
  return plain(names.find((x) => tidy(x)) ?? '');
}
/** Everything that hints at what a control is for, including names only the site's code uses. */
export const hints = (el: Element, kind: Kind) =>
  [nameOf(el, kind), ...['name', 'id', 'placeholder', 'aria-label', 'autocomplete'].map((a) => attr(el, a))].join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
export function holds(el: Element, kind: Kind): string | boolean {
  if (kind === 'checkbox' || kind === 'choice') return (el as HTMLInputElement).checked;
  if (kind === 'dropdown') return [...(el as HTMLSelectElement).selectedOptions].map((o) => tidy(o.text)).join(', ');
  return (el as HTMLInputElement).value;
}

// ── Forms and links ──

/** Only looked up once for each form while a page is read. */
let known: Map<Element, HTMLElement[]> | null = null;
export function lookingOnce<T>(work: () => T): T {
  known = new Map();
  try { return work(); } finally { known = null; }
}
/** What can be filled in inside this one. */
export const boxesIn = (el: Element) =>
  all(el, 'input, select, textarea').filter((f) => { const k = kindOf(f); return k && k !== 'button' && usable(f, k); });
export function fields(form: Element): HTMLElement[] {
  const found = known?.get(form) ?? boxesIn(form);
  known?.set(form, found);
  return found;
}
export const linkOf = (el: Element) => around(el, 'a[href]') as HTMLAnchorElement | null;
export const hrefOf = (link: Element) => {
  const href = attr(link, 'href').trim();
  return URL.canParse(href, link.baseURI) ? new URL(href, link.baseURI) : null;
};
/** The form that pressing this sends. Other buttons, and links that go nowhere, often send the form they are in from a script. */
export function formOf(el: Element, kind: Kind): { form: HTMLFormElement | null; button: HTMLButtonElement | null } {
  const button = around(el, 'button, input') as HTMLButtonElement | null, link = linkOf(el);
  if (button && ['submit', 'image'].includes(button.type)) return { form: button.form, button };
  const byScript = kind === 'button' || (link && /^(#|javascript:)/i.test(attr(link, 'href').trim()));
  return { form: byScript ? around(el, 'form') as HTMLFormElement | null : null, button: null };
}
/** Where a form goes. Read from its attributes, because a box called "action" would hide the form's own. */
export function actionOf(form: Element, button: Element | null): string {
  const action = (button && attr(button, 'formaction')) || attr(form, 'action') || form.ownerDocument.URL;
  return URL.canParse(action, form.baseURI) ? new URL(action, form.baseURI).href.replace(/^about:(blank|srcdoc).*/, location.href) : '';
}
/** What makes a control the one the agent saw. Counters and countdowns may move on, and so may everything that isn't a letter or number. */
export function looksLike(el: Element, kind: Kind): string {
  const counters = /\(\d{1,3}\)|\b\d{1,3} ?(s|secs?|seconds?)\b|\b\d+ ?(\/|of) ?\d+\b|\b\d+ (characters?|chars?)\b/gi;
  const name = nameOf(el, kind).replace(counters, ''), presses = kind === 'link' || kind === 'button';
  const link = presses ? linkOf(el) : null, { form, button } = presses ? formOf(el, kind) : { form: null, button: null };
  return [
    kind, same(name), same(alsoShows(el, kind)), link ? (hrefOf(link)?.href ?? '').replace(/#.*$/, '') : '',
    form ? actionOf(form, button).replace(/#.*$/, '') : '',
  ].join('\n');
}
