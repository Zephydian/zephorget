/** Turns the page into lines of text, with a number for each control. */
import { PART_CHARS, type LeftOut } from '../../browser/protocol.ts';
import { hostAllowed } from '../../core/hosts.ts';
import { cut, plain, tidy } from '../text.ts';
import { memory } from './state.ts';
import { all, alsoShows, around, attr, holds, kindOf, lookingOnce, looksLike, nameOf, same, seen, sized, style, tag, usable, type Kind } from './dom.ts';
import { CHALLENGE, chosenAhead, offLimits, robot, WIDGET, WIDGET_FRAME, wraps } from './rules.ts';

/** Short enough to keep, and different when anything the agent would see is. The numbers don't count. */
export function sumOf(lines: string[]): string {
  const text = lines.join('\n').replace(/\[\d+ /g, '[');
  let a = 5381;
  for (let i = 0; i < text.length; i++) a = (a * 33 ^ text.charCodeAt(i)) >>> 0;
  return `${text.length}:${a}`;
}

// ── Still working on something? ──

/** What only looks like it's working counts for a few still seconds. What moves or says so counts for as long as it does. */
const FEW_MS = 3000;
/** "Searching…" or "Please wait". Only in something short, because longer texts are about something else. */
const WORKING = /(?<!\byou(?: are|.?re)? )\b(load|search|process|fetch|check|gather|prepar|scann?|look)ing\b|\bplease wait\b|\b(one|just a) moment\b/i;
/** It turns, or moves in some other way. That changes nothing in the page itself. */
function moves(el: Element): boolean {
  if (el.getAnimations({ subtree: true }).some((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity)) return true;
  return el.matches('img[src*=".gif" i]') || /\.gif\b/i.test(style(el).backgroundImage) || !!el.querySelector('animate, animateTransform, img[src*=".gif" i]');
}
/** How it's drawn by a script. In a tab that isn't in view those stand still, so something without words that is turned counts as well. */
const drawn = (el: Element) => [el, ...all(el, '[style], [transform]').slice(0, 50)].map((x) => `${attr(x, 'style')} ${attr(x, 'transform')}`).join('|');
const turned = (el: HTMLElement) => !(el.innerText ?? '').trim() && /\b(rotate|matrix)\w*\s*[:(]/i.test(drawn(el));
function saysSo(el: HTMLElement): boolean {
  const text = [el.innerText ?? '', attr(el, 'aria-label'), attr(el, 'aria-valuetext'), attr(el, 'title')].join(' ');
  return text.length < 200 && WORKING.test(text);
}
/** What is written next to a bar, or around it, line by line. */
function beside(el: HTMLElement): string[] {
  const near: string[] = [attr(el, 'aria-label'), attr(el, 'aria-valuetext'), attr(el, 'title')];
  for (let at: Element | null = el, i = 0; at && at !== document.body && i < 3; at = at.parentElement, i++) for (const x of [at, at.previousElementSibling, at.nextElementSibling]) { const text = (x as HTMLElement | null)?.innerText ?? ''; if (text.length < 200) near.push(...text.split('\n')); }
  return near.map((x) => tidy(x)).filter(Boolean);
}
/** "Step 2 of 3" and "Privacy score" are bars too, and stay where they are. */
const STAYS = /\bstep \d|\b(page|part|question) \d+ (of|\/) \d|\b(score|rating|strength|risk)\b/i;
/** "Searching records" or "Step 2: searching…". But not "Try searching with another name". */
const AT_IT = new RegExp(`^\\W*(?:(?:we.?re|we are|still|now|currently) )*(?:${WORKING.source})(?!.*\\?$)|(?:${WORKING.source}).*(?:…|\\.\\.\\.)$`, 'i');
/** A bar that stands still can be stuck, so it only counts as done when it's full or is about something else. */
function barWorks(el: HTMLElement, value: string): boolean {
  const near = beside(el), most = Number(attr(el, 'aria-valuemax') || 100);
  return near.some((x) => AT_IT.test(x)) || !(Number(value) >= most || near.some((x) => STAYS.test(x)));
}
function works(el: HTMLElement): boolean {
  if (!seen(el) || !sized(el)) { memory.spinners.delete(el); return false; }
  if (attr(el, 'aria-busy') === 'true') return true;
  const now = performance.now(), bar = attr(el, 'aria-valuenow'), value = bar || drawn(el), known = memory.spinners.get(el) ?? { since: now, value, moved: -Infinity };
  if (known.value !== value) Object.assign(known, { value, moved: now });
  memory.spinners.set(el, known);
  if (el.matches('.spinner') || saysSo(el)) return true;
  if (now - known.moved < FEW_MS) return true;
  if (bar) return barWorks(el, bar);
  return now - known.since < FEW_MS || now - memory.changedAt < FEW_MS || moves(el) || turned(el);
}
/** The page shows that it's working on something. Looks at all of them, because each has its own time. */
export const spins = () =>
  all(document, '[aria-busy="true"], [role="progressbar"], .spinner, .loader, .loading').map(works).includes(true);

/** More than this, and the rest is left out. */
const MOST_NODES = 60_000;
const SKIPPED = ['script', 'style', 'noscript', 'template', 'svg', 'head', 'option', 'object', 'embed'];
const SOLVED = '[name="g-recaptcha-response"], [name="h-captcha-response"], [name="cf-turnstile-response"]';
/** The boxes that only take one way of writing. */
export const FORMATS: Record<string, string> = {
  date: 'YYYY-MM-DD', month: 'YYYY-MM', week: 'YYYY-Www', time: 'HH:MM', 'datetime-local': 'YYYY-MM-DDTHH:MM',
};
/** How much of each is shown before it's cut. */
const MOST = { name: 2000, shortName: 100, held: 300, option: 60, faded: 3000 };

/** The whole page as lines of text. `next` is the next free number. Without one, nothing gets a number: that is only for comparing. */
export function readPage(next: number | null, domains: string[]) {
  const lines: string[] = [], left = new Set<LeftOut>();
  let line = '', visited = 0, waiting = false, done = false, faded = false;
  const end = () => { if (!/^[-#]?$/.test(line.trim())) lines.push(line.trim()); line = ''; };
  const add = (text: string) => { if (text) line += `${line && !line.endsWith(' ') ? ' ' : ''}${text}`; };
  const own = (text: string) => { end(); lines.push(`[${text}]`); };
  const quote = (text: string, max: number) => { if (text.length > max) left.add('long_text'); return `"${cut(text.replace(/"/g, '\''), max)}"`; };

  function robotLine(el: Element, kind: Kind | null) {
    const tokens = all<HTMLInputElement>(around(el, 'form') ?? document, SOLVED);
    const ticked = kind === 'checkbox' && (el as HTMLInputElement).checked, typed = kind === 'box' && !!(el as HTMLInputElement).value;
    const solved = tokens.some((t) => t.value) || ticked || typed;
    if (solved) done = true; else waiting = true;
    own(solved ? 'robot check: done by the user' : 'robot check: only the user can do this');
  }
  /** What a control holds right now, and what it takes. */
  function stateOf(el: HTMLElement, kind: Kind): string {
    const now = holds(el, kind);
    if (kind === 'checkbox') return now ? ': ticked' : ': not ticked';
    if (kind === 'choice') return now ? ': chosen' : ': not chosen';
    if (kind === 'box') return now ? `: ${quote(plain(String(now)), MOST.held)}` : ': empty';
    if (kind === 'dropdown') {
      const options = [...(el as HTMLSelectElement).options].map((o) => plain(o.text)).filter(Boolean);
      const shown = options.slice(0, 12).map((o) => quote(o, MOST.option)).join('; ');
      return `: ${quote(plain(String(now)), 100)}, options: ${shown}${options.length > 12 ? `; and ${options.length - 12} more` : ''}`;
    }
    if (kind === 'button') {
      const on = attr(el, 'aria-checked') || attr(el, 'aria-expanded') || attr(el, 'aria-selected');
      return !on ? '' : on === 'true' ? ': on' : ': off';
    }
    const { href } = el as HTMLAnchorElement;
    return /^https?:/.test(href) && !hostAllowed(href, domains) ? `: goes to ${new URL(href).hostname}, not allowed`.replace(/[[\]]/g, '') : '';
  }
  function howToWrite(el: HTMLElement, kind: Kind, name: string): string {
    if (kind !== 'box') return '';
    const { type } = el as HTMLInputElement, example = plain(attr(el, 'placeholder'));
    if (FORMATS[type]) return ` (${type}, written as ${FORMATS[type]})`;
    return example && !same(name).includes(same(example)) ? `, example ${quote(example, 100)}` : '';
  }
  function control(el: HTMLElement, kind: Kind) {
    const name = nameOf(el, kind), presses = kind === 'button' || kind === 'link';
    const required = (el as HTMLInputElement).required || attr(el, 'aria-required') === 'true';
    // Some sites make the button itself the check, and it only starts once pressed.
    if (kind === 'button' && el.matches(WIDGET)) { robotLine(el, kind); return add(`[the check is the button ${quote(name, MOST.shortName)}]`); }
    const text = alsoShows(el, kind), shows = text ? `, shows ${quote(text, MOST.name)}` : '';
    if (robot(el, kind)) return kind === 'button' ? add(`[button ${quote(name, MOST.shortName)}: part of the robot check]`) : robotLine(el, kind);
    if (offLimits(el, kind)) {
      const chooses = kind === 'checkbox' || kind === 'choice';
      const what = presses || chooses ? kind : (el as HTMLInputElement).type === 'file' ? 'file upload' : 'box';
      const ahead = chosenAhead(el, kind).map((f) => `${kindOf(f) === 'checkbox' ? 'untick' : 'choose another one than'} ${quote(nameOf(f, kindOf(f)!), MOST.shortName)}`);
      const only = ahead.length ? `not for you while something with a price is chosen, so first ${ahead.join(' and ')}, then read the page again` : `not for you, only the user can ${presses ? 'press this' : chooses ? 'choose this' : 'fill this in'}`;
      return add(`[${what} ${quote(name, MOST.name)}${shows}${required ? ', required' : ''}: ${only}]`);
    }
    let n = memory.numbers.get(el) ?? 0;
    if (!n && next !== null) { n = memory.highest = next++; memory.numbers.set(el, n); memory.controls.set(n, new WeakRef(el)); }
    const off = (el as HTMLInputElement).disabled || attr(el, 'aria-disabled') === 'true';
    const notes = `${howToWrite(el, kind, name)}${required ? ' (required)' : ''}${off ? ' (turned off)' : ''}`;
    add(`[${n} ${kind} ${quote(name, MOST.name)}${shows}${notes}${stateOf(el, kind)}]`);
  }
  function frame(el: HTMLIFrameElement) {
    const inner = el.contentDocument, src = attr(el, 'src'), box = el.getBoundingClientRect();
    if (WIDGET_FRAME.test(src) || around(el, WIDGET)) {
      const shows = !around(el, '.grecaptcha-badge') && box.width > 20 && box.height > 20;
      if (shows && !lines.at(-1)?.startsWith('[robot check')) robotLine(el, null);
    } else if (inner?.body) { end(); walk(inner.body); end(); } else if (box.width > 100 && box.height > 50) {
      const host = URL.canParse(src, document.baseURI) ? cut(new URL(src, document.baseURI).hostname, 100) : '';
      own(`a part from ${host || 'elsewhere'}, can't be read`);
    }
  }
  /** Boxes next to each other are often cards, each with a lot in it. */
  function inline(el: HTMLElement): boolean {
    const { display } = style(el);
    if (tag(el) === 'br') return false;
    if (/^(inline|contents)$/.test(display)) return true;
    return display.startsWith('inline-') && el.childElementCount < 2 && (el.textContent?.length ?? 0) <= 60;
  }
  function childrenOf(el: HTMLElement): Iterable<Node> {
    if (el.shadowRoot) return el.shadowRoot.childNodes;
    const given = tag(el) === 'slot' ? (el as HTMLSlotElement).assignedNodes() : [];
    return given.length ? given : el.childNodes;
  }
  /** A label whose control already says the same. */
  function labelsControl(el: HTMLElement): boolean {
    const to = tag(el) === 'label' ? (el as HTMLLabelElement).control : null;
    return !!to && usable(to, kindOf(to) ?? 'box');
  }
  /** `named`: inside such a label. */
  function walk(node: Node, named = false) {
    if (visited++ > MOST_NODES) { left.add('rest'); return; }
    if (node.nodeType === 3) { if (!named) add(plain(node.nodeValue ?? '')); return; }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement, name = tag(el);
    if (SKIPPED.includes(name)) return;
    const kind = kindOf(el);
    if (kind) {
      if (!usable(el, kind)) return;
      if (kind !== 'button' && kind !== 'link') end();
      control(el, kind);
      if (kind !== 'link') end();
      return;
    }
    if (!seen(el)) {
      // Pages often fade things in, and that waits until the tab is in front. Say it's there, but leave its controls alone.
      const text = document.hidden && el.checkVisibility({ visibilityProperty: true }) ? plain(el.innerText ?? '') : '';
      if (text) { faded = true; own(`not showing yet: ${quote(text, MOST.faded)}`); }
      return;
    }
    if (name === 'iframe') return frame(el as HTMLIFrameElement);
    if (el.matches(WIDGET)) {
      // A check on the whole form: say so, and go on with what is in it.
      if (wraps(el)) { if (!el.querySelector(`iframe, ${WIDGET}`)) robotLine(el, null); }
      // Some checks keep their frame out of reach. What they leave in the page still shows there is one.
      else if (!el.querySelector('iframe') && el.getBoundingClientRect().height > 20) { robotLine(el, null); return; }
    }
    const flows = inline(el);
    if (!flows) end();
    if (/^h[1-6]$/.test(name)) line = '# ';
    if (name === 'li') line = '- ';
    const inside = named || labelsControl(el);
    for (const child of childrenOf(el)) walk(child, inside);
    if (!flows) end();
  }
  lookingOnce(() => { if (document.body) walk(document.body); });
  end();
  if (left.has('rest')) lines.push('[the rest of this page was left out, because it is too big]');
  if (CHALLENGE.test(document.title)) waiting = true;
  return { lines, next: next ?? 0, robot: waiting ? 'waiting' as const : done ? 'done' as const : null, faded, left: [...left] };
}

/** The lines in parts the agent can take in. */
export function partsOf(lines: string[]): string[] {
  const parts: string[] = [''];
  for (let line of lines) {
    // A very long line goes on in the next part, but never in the middle of a control.
    while (line.length > PART_CHARS) {
      const at = [line.lastIndexOf(' [', PART_CHARS), line.lastIndexOf(' ', PART_CHARS)].find((x) => x > 0) ?? PART_CHARS;
      parts.push(line.slice(0, at), '');
      line = line.slice(at).trim();
    }
    if (parts.at(-1)!.length + line.length > PART_CHARS) parts.push('');
    parts[parts.length - 1] += `${line}\n`;
  }
  return parts.length > 1 ? parts.filter(Boolean) : parts;
}
/** Only what the agent gets to see counts as seen. */
export function remember(part: string) {
  for (const [, n] of part.matchAll(/\[(\d+) /g)) {
    const el = memory.controls.get(Number(n))?.deref(), kind = el && kindOf(el);
    if (kind) memory.seenAs.set(Number(n), looksLike(el, kind));
  }
}
