/** Turns one email into text for the agent, with a number for each link to the site itself. */
import type { MailInfo } from '../browser/protocol.ts';
import { hostAllowed, MOST_URL, written } from '../core/hosts.ts';
import { pick } from './message.ts';
import { cut, plain } from './text.ts';

const MOST_TEXT = 3000, MOST_LINKS = 20;
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;
const HIDES: Record<string, RegExp> = { display: /^none/, visibility: /^(hidden|collapse)/, opacity: /^0(\.0+)?%?$/, 'font-size': /^0(\.0+)?[a-z%]*$/, 'max-height': /^0(\.0+)?[a-z%]*$/ };
/** Whether the email's own simple rules keep a part of it from showing. Rules for some screens only aren't looked at. */
function hiddenIn(page: Document): (el: Element) => boolean {
  const set = new Map<Element, Map<string, { value: string; strong: boolean }>>();
  const put = (el: Element, style: CSSStyleDeclaration) => { for (const name in HIDES) {
    const value = style.getPropertyValue(name), strong = !!style.getPropertyPriority(name), had = set.get(el) ?? new Map();
    if (value && (strong || !had.get(name)?.strong)) set.set(el, had.set(name, { value, strong }));
  } };
  for (const { textContent } of page.querySelectorAll('style')) {
    const sheet = new CSSStyleSheet(); // Belongs to no page, so it loads nothing.
    sheet.replaceSync(textContent ?? '');
    for (const rule of sheet.cssRules) if (rule instanceof CSSStyleRule && Object.keys(HIDES).some((name) => rule.style.getPropertyValue(name))) try { page.querySelectorAll(rule.selectorText).forEach((el) => put(el, rule.style)); } catch { /* Not about an element. */ }
  }
  // Read by hand, because the mail page's own rules may keep it from counting.
  page.querySelectorAll('[style]').forEach((el) => { const { style } = document.createElement('i'); style.cssText = el.getAttribute('style')!; put(el, style); });
  return (el) => el.hasAttribute('hidden') || ['script', 'style', 'head', 'title', 'template', 'noscript', 'svg', 'iframe', 'object'].includes(el.localName) || [...set.get(el) ?? []].some(([name, { value }]) => HIDES[name]!.test(value));
}
/** The text with a number for each link to the site itself. Addresses that lead anywhere else are taken out. */
export function textOf(source: string, domains: string[]): Pick<MailInfo, 'text' | 'links' | 'elsewhere'> {
  const found = pick(source), links: MailInfo['links'] = [];
  let elsewhere = false;
  const link = (url: string, label: string) => {
    if (/^(mailto|tel|sms):|^#/i.test(url)) return label;
    const full = hostAllowed(url, domains) ? written(url) : '', known = links.find((l) => l.url === full);
    if (!known && (!full || full.length > MOST_URL || links.length >= MOST_LINKS)) { elsewhere = true; return `${label} [a link to another place, left out]`; }
    if (!known) links.push({ link: links.length + 1, label: cut(label || 'no words on it', 150), url: full });
    return `${label} [link ${known?.link ?? links.length}]`;
  };
  /** Nothing the sender wrote may look like Zephorget's own words, and no address stays in the text. */
  const words = (text: string) => { let out = '', last = 0; for (const m of text.matchAll(LINK)) { const url = m[0].replace(/[.,;:!?)\]}'’]+$/, ''); out += plain(text.slice(last, m.index)); out += ` ${link(url.startsWith('www.') ? `https://${url}` : url, '').trim()} `; last = m.index + url.length; } return out + (last ? plain(text.slice(last)) : plain(text)); };
  const lines: string[] = [];
  if (found?.html) {
    // Made without a page, so nothing in it loads or runs.
    const page = new DOMParser().parseFromString(found.text, 'text/html'), hidden = hiddenIn(page);
    /** What a link says, without what doesn't show. `pictures`: what those are said to show instead. */
    const label = (node: Node, pictures = false): string => {
      if (node.nodeType !== 1) return node.nodeType === 3 && !pictures ? node.nodeValue ?? '' : '';
      const el = node as Element;
      return hidden(el) ? '' : pictures && el.localName === 'img' ? ` ${el.getAttribute('alt') ?? ''} ` : [...el.childNodes].map((n) => label(n, pictures)).join('');
    };
    let line = '';
    const end = () => { if (line.trim()) lines.push(line.replace(/ +/g, ' ').trim()); line = ''; };
    const walk = (node: Node) => {
      if (node.nodeType === 3) { const t = node.nodeValue ?? ''; line += `${/^\s/.test(t) ? ' ' : ''}${words(t)}${/\s$/.test(t) ? ' ' : ''}`; return; }
      if (node.nodeType !== 1) return;
      const el = node as HTMLElement, name = el.localName;
      if (hidden(el)) return;
      if (name === 'a' && el.hasAttribute('href')) { const says = plain(label(el).replace(LINK, ' ')) || plain(label(el, true).replace(LINK, ' ')); line += ` ${link((el.getAttribute('href') ?? '').trim(), says)} `; return; }
      const block = /^(p|div|br|tr|table|li|ul|ol|h[1-6]|hr|blockquote|section|center)$/.test(name);
      if (block) end();
      node.childNodes.forEach(walk);
      if (block) end();
    };
    walk(page.body);
    end();
  } else if (found) lines.push(...found.text.split(/\r?\n/).map((l) => words(l).replace(/ +/g, ' ').trim()).filter(Boolean));
  return { text: cut(lines.join('\n'), MOST_TEXT), links, elsewhere };
}
