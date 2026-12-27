/** What the agent may not touch: robot checks, payments, passwords, and anything that leads to another website. */
import { hostAllowed } from '../../core/hosts.ts';
import { cut, tidy } from '../text.ts';
import { No, memory } from './state.ts';
import { actionOf, all, alsoShows, around, attr, boxesIn, fields, formOf, hints, holds, hrefOf, kindOf, linkOf, nameOf, tag, type Kind } from './dom.ts';

// ── Robot checks ──

export const WIDGET = [
  '.g-recaptcha', '.h-captcha', '.cf-turnstile', '[data-sitekey]', '[data-captcha]', '#px-captcha', '#challenge-form',
  '#cf-challenge-running', '.geetest_holder', '.frc-captcha', 'altcha-widget',
].join(', ');
export const WIDGET_FRAME = new RegExp([
  'recaptcha', 'hcaptcha', 'challenges\\.cloudflare', 'turnstile', 'arkoselabs', 'funcaptcha', 'captcha-delivery', 'px-cdn', 'perimeterx',
  'geetest', 'friendlycaptcha',
].join('|'), 'i');
/** The title of a page that is nothing but a check. */
export const CHALLENGE = new RegExp(`^(${[
  'just a moment', 'attention required', 'pardon our interruption', 'verify(ing)? you are human', 'human verification', 'security check',
].join('|')})`, 'i');
/** "I'm not a robot", "Press and hold", "Characters shown". */
const ROBOT = new RegExp([
  '\\b(not|n.t) (a |an )?(ro)?bot\\b', '\\b(i ?.?a?m|you ?.?a?re) (a )?human\\b', '\\bprove (that )?(you|i)\\b.*\\bhuman\\b',
  '\\bpress (and|&) hold\\b', 'captcha', 'characters? (you see|shown|in the (image|picture))',
].join('|'), 'i');
/** Simple sums that only a person should answer: "3 + 4 =", "What is 3 minus 1", "Solve this equation". But not "2 - 3 weeks". */
const SUM = new RegExp([
  '\\b\\d{1,2} ?[+×*÷] ?\\d{1,2} ?(=|\\?)', '\\b\\d{1,2} [-−–x] \\d{1,2} ?(=|\\?)',
  '\\b(what is|what.?s|how much is|solve|answer|calculate):? \\d{1,2} ?([-−–+×x*÷/]|plus|minus|times|divided by) ?\\d{1,2}\\b',
  '\\bmath (problem|question|challenge)', '\\bsolve (the|this) (sum|equation|problem)',
].join('|'), 'i');

/** The key of a check is sometimes on the whole form. Then only what is really a check in it counts. */
export function wraps(w: Element): boolean {
  if (w.matches('#px-captcha, #challenge-form, #cf-challenge-running')) return false;
  return tag(w) === 'form' || boxesIn(w).some((f) => !ROBOT.test(hints(f, kindOf(f)!)));
}
function inWidget(el: Element): boolean {
  let w = around(el, WIDGET);
  while (w && w !== el && wraps(w)) w = w.parentElement && around(w.parentElement, WIDGET);
  return !!w;
}
/** Also the words right before a box, because the question is often not its label. */
function asksSum(el: Element, kind: Kind): boolean {
  if (kind !== 'box') return false;
  const alone = all(el.parentElement ?? el, 'input, select, textarea').length === 1;
  const near = [el.previousSibling, el.previousElementSibling, alone ? el.parentElement : null].map((n) => tidy(n?.textContent ?? ''));
  return [nameOf(el, kind), attr(el, 'placeholder'), ...near.filter((t) => t.length < 200)].some((t) => SUM.test(t));
}
function looksRobot(el: Element, kind: Kind): boolean {
  if (inWidget(el) || asksSum(el, kind)) return true;
  return kind !== 'link' && hints(el, kind).length < 400 && ROBOT.test(hints(el, kind));
}
/** A robot check, or the button of a form that is nothing but one. */
export function robot(el: Element, kind: Kind): boolean {
  if (looksRobot(el, kind)) return true;
  const form = kind === 'button' ? around(el, 'form') : null;
  const inside = form ? fields(form) : [];
  return inside.length > 0 && inside.every((f) => looksRobot(f, kindOf(f)!));
}

// ── Payments, passwords and ID numbers ──

const PASSWORD = /passw(or)?d|pass ?code|\bpin\b|security code/i;
/** A code the site just sent isn't a password. */
const SENT = /one.?time|verif|e-?mail|\bsent\b|\botp\b/i;
const SENT_NEAR = /\b(sent|e-?mailed)\b.{0,80}\b(code|passcode|password|pin)\b|\b(code|passcode|password|pin)\b.{0,80}\b(sent|e-?mailed)\b/i;
const NOT_FOR_AGENTS = /\bssn\b|social security|(routing|account|iban) ?(no|num(ber)?)\b|passport|driver.{0,3} licen[cs]e/i;
/** "Card number", "Name on card", "CVV", and what the code calls them, such as "cc-exp". */
const PAYMENT = new RegExp([
  '\\b(credit|debit|gift|bank|payment) ?card', '\\bcard ?(no|num(ber)?|name|type|code|details|info(rmation)?|exp\\w*)\\b',
  '\\bcard ?holder', '\\bon (the |your |my )?card\\b', '\\bcvv2?\\b|\\bcvc2?\\b|\\bcsc\\b',
  '\\bcc ?(num(ber)?|no|csc|cvv|cvc|exp\\w*|name|type|given|family|additional|month|year|mm|yy)\\b',
].join('|'), 'i');
/** "Expiry date" is about a card when there is one nearby. "Code (expires in 10 minutes)" never is. */
const EXPIRES = /\bexpir(y|ation|es)\b|\bexp ?(date|month|year|mm|yy)\b/i;
/** "Card", or an example such as "1234 5678 9012 3456". Tested on what the person sees only, because names in the code can hold long numbers. */
const CARD_BOX = /^(card|payment)\W*$|(?<![\dx•*#])(?:[\dx•*#]{4} ?){3}[\dx•*#]{1,4}(?![\dx•*#])/i;
const CARD_DATE = /\bmm ?[/.|-]? ?yy(yy)?\b/i;
/** "Check out our policy" only asks to look at it, and so does "Check out how it works". With an order or a cart it's paying again. */
const TO_READ = '(?:how|what|why|more|(?:our|the|this|these|those|your|my|some|other|all|an?) (?:(?!(?:now|and|or|to|with|here|orders?|carts?|baskets?|bags?|purchases?)\\b)[\\w’\'-]+ ){0,2}(?:'
  + 'polic(?:y|ies)|terms|rights|notices?|guides?|faqs?|help|tips|articles?|blog|news|pages?|sites?|websites?|videos?|reviews?|answers|instructions|steps|details|info(?:rmation)?|profiles?|listings?|results|records))\\b';
const CHECK_OUT = `check ?out(?! ${TO_READ}(?!.*\\b(?:orders?(?! of)|carts?|baskets?|bags?|purchases?|items?)\\b))`;
/** "Pay now", "Confirm and pay", "Apple Pay", "Pay". But not "Mary Pay", "Mary B. Pay" or "Pay, Mary", who are people. */
const PAY = [
  '\\bpay (?:to|now|with|by|for|online|here|securely|via|using)\\b', '^pay\\b(?!,)', '(?<!\\b\\w)[.,!:;–—|&-] ?pay\\b(?!,)',
  `\\b(?:${[
    'and', 'or', 'to', 'then', 'please', 'now', 'just', 'click', 'tap', 'press', 'let.?s', 'i.?ll',
    'apple', 'google', 'g', 'shop', 'amazon', 'samsung', 'quick', 'easy', 'secure(?:ly)?', 'express', 'auto', 'one.click',
  ].join('|')}) pay\\b(?!,)`,
].join('|');
const BUYING = [
  'buy', 'purchase', CHECK_OUT, 'subscribe', 'donate', 'add to (?:cart|basket)', 'order now', 'place (?:my |your |the )?order',
  'start (?:my |your |a )?(?:free )?trial', '(?:continue|proceed|go) to (?:payment|billing)',
].join('|');
const BUYS = new RegExp(`\\b(?:${BUYING})\\b|${PAY}`, 'i');
/** "Do not buy or sell my details" is the opposite. */
const REFUSES = new RegExp(`\\b(?:do not|don.?t|never|not|without)(?:,? (?:sell|share|rent|trade|or|and|to|have|need|want))*,? (?:pay|${BUYING})\\b`, 'gi');
/** "$19.99", "€5" or "5 USD". But not "$0.00", and not what a house is worth, such as "$350,000" or "$1.2M". */
const PRICE = new RegExp([
  '(?:[$€£]|\\b(?:usd|eur|gbp)) ?(?!0+(?:[.,]0+)?(?![\\d.,]*\\d))(?:\\d,\\d{3}|\\d{1,4})(?:[.,]\\d{2})?(?![\\d.,]*\\d| ?[km]\\b)',
  '(?<![\\d.,])(?!0+(?:[.,]0+)? )\\d{1,4}(?:[.,]\\d{2})? ?(?:[€£]|(?:usd|eur|gbp|dollars)\\b)',
].join('|'), 'i');

/** Longer than this, and it's a text or a search result, not what a button does. */
const SHORT_LABEL = 80;

/** By what it says itself. */
function cardWords(el: Element, kind: Kind): boolean {
  const all = hints(el, kind), shows = [nameOf(el, kind), attr(el, 'placeholder')].map((x) => tidy(x));
  return PAYMENT.test(all) || (shows.some((x) => CARD_BOX.test(x) || CARD_DATE.test(x)) && !/birth|\bdob\b/i.test(all));
}
function cardBox(el: Element, kind: Kind): boolean {
  if (kind !== 'box' && kind !== 'dropdown') return false;
  if (cardWords(el, kind)) return true;
  if (!EXPIRES.test(hints(el, kind)) || /\b(code|link|session)\b/i.test(hints(el, kind))) return false;
  const form = around(el, 'form');
  // The number itself is often in a frame of the bank's, so words nearby count too.
  return PAYMENT.test(tidy(form?.innerText ?? '').slice(0, 2000)) || fields(form ?? document.body).some((f) => cardWords(f, kindOf(f)!));
}
/** What is written around a checkbox or choice, as long as nothing else to fill in is there. A price is often next to the label. */
function besides(el: Element): string {
  let at = el;
  while (at.parentElement && tag(at.parentElement) !== 'form' && all(at.parentElement, 'input, select, textarea').length === 1) at = at.parentElement;
  return tidy((at as HTMLElement).innerText ?? '');
}
export const hasPrice = (text: string) => PRICE.test(tidy(text));
/** For what is pressed. "I made a purchase" can be a good reason to choose, so for choices only a price counts. */
const costs = (text: string) => hasPrice(text) || (tidy(text).length <= SHORT_LABEL && BUYS.test(tidy(text).replace(REFUSES, ' ')));
const pricedChoice = (el: Element, kind: Kind) =>
  (kind === 'checkbox' || kind === 'choice') && [nameOf(el, kind), alsoShows(el, kind), besides(el)].some((x) => x.length < 120 && hasPrice(x));
/** What makes a form ready to pay: a card that is filled in, or something chosen with a price. Sites like to choose that beforehand. */
const readyToPay = (form: Element) => fields(form).filter((f) => {
  const kind = kindOf(f)!, value = holds(f, kind);
  if (kind === 'box') return !!value && cardBox(f, kind);
  return kind === 'dropdown' ? hasPrice(String(value)) : !!value && pricedChoice(f, kind);
});
/** Looks at all it says, so a hidden name can't cover up what is on it. */
function saysBuying(el: Element, kind: Kind): boolean {
  const value = tag(el) === 'input' ? (el as HTMLInputElement).value : '';
  const says = [nameOf(el, kind), (el as HTMLElement).innerText ?? '', value, attr(el, 'aria-label'), attr(el, 'title')].map((x) => tidy(x));
  // Search results are often one long link, with a whole person in it.
  return says.some((x) => (kind === 'button' || x.length < 120) && costs(x));
}
/** Any button of a form that is ready to pay may be the one that does it. */
const makesItPay = (el: Element, kind: Kind) => { const form = kind === 'button' ? around(el, 'form') : null; return form ? readyToPay(form) : []; };
/** Paying, or signing up for something that costs money. */
export function buys(el: Element, kind: Kind): boolean {
  // Unticking one that the site ticked beforehand costs nothing.
  if (kind === 'checkbox' && (el as HTMLInputElement).checked) return false;
  if (kind === 'checkbox' || kind === 'choice') return pricedChoice(el, kind);
  return (kind === 'button' || kind === 'link') && (saysBuying(el, kind) || makesItPay(el, kind).length > 0);
}
/** What was chosen with a price, when that is all that keeps this button from being pressed. The agent can undo that. */
export function chosenAhead(el: Element, kind: Kind): HTMLElement[] {
  const all = kind === 'button' && !robot(el, kind) && !saysBuying(el, kind) ? makesItPay(el, kind) : [];
  return all.some((f) => kindOf(f) === 'box') ? [] : all as HTMLElement[];
}
/** A password, unless it's a code the site just sent. */
function asksPassword(el: Element, kind: Kind): boolean {
  if (!PASSWORD.test(hints(el, kind)) || SENT.test(hints(el, kind))) return false;
  return !SENT_NEAR.test(tidy(around(el, 'form')?.textContent ?? '').slice(0, 1000));
}
export function offLimits(el: Element, kind: Kind): boolean {
  if (tag(el) === 'input' && ['password', 'file'].includes((el as HTMLInputElement).type)) return true;
  if (cardBox(el, kind) || buys(el, kind)) return true;
  return (kind === 'box' || kind === 'dropdown') && (NOT_FOR_AGENTS.test(hints(el, kind)) || asksPassword(el, kind));
}

// ── Other websites ──

const FILE = /\.(pdf|zip|dmg|pkg|exe|msi|docx?|xlsx?|csv|rar|7z|gz|apk|iso|jar)$/i;
/** Names for this same tab. */
const HERE = /^_?(self|top|parent)?$/i;
export const ELSEWHERE = 'That form sends its details to another website, so it wasn’t sent.';
const base = () => { const b = document.querySelector('base[target]'); return b ? attr(b, 'target') : ''; };
/** Refuses anything that would leave the site or download a file. New tabs open in this one instead. */
export function checkWay(el: HTMLElement, kind: Kind, domains: string[]) {
  const link = linkOf(el), to = link && hrefOf(link);
  if (link && to?.protocol !== 'javascript:') {
    if (!to || !hostAllowed(to.href, domains)) {
      const where = to && /^https?:$/.test(to.protocol) ? `to ${cut(to.hostname, 100)}, which isn’t this broker’s own site` : 'somewhere other than a web page';
      throw new No('wrong_site', `That link goes ${where}, so it wasn’t opened.`);
    }
    if (link.hasAttribute('download') || FILE.test(to.pathname)) throw new No('download', 'That link downloads a file, so it wasn’t opened.');
  }
  if (link && !HERE.test(link.target || base())) link.target = '_self';
  const { form, button } = formOf(el, kind);
  if (!form) return null;
  if (!hostAllowed(actionOf(form, button), domains)) throw new No('wrong_site', ELSEWHERE);
  if (!HERE.test((button && attr(button, 'formtarget')) || attr(form, 'target') || base())) {
    button?.removeAttribute('formtarget');
    Element.prototype.setAttribute.call(form, 'target', '_self');
  }
  return { form, button };
}
/** This long after the agent did something, or the person pressed something, what the page does counts as theirs. */
const THEIRS_MS = 5000;
/** What a person presses to send a form. */
const PRESSED = 'button, input[type="submit"], input[type="image"], input[type="button"], a, [role="button"]';
const guarded = new WeakSet<Document>();
/**
 * From the first time we look at a page until it's gone, nothing the page does to a form can send it to another website.
 * Only the person can, by pressing the button of that form themselves. Frames come and go, so this is asked every time.
 */
export function guard(domains: string[], doc: Document = document) {
  for (const frame of all<HTMLIFrameElement>(doc, 'iframe')) if (frame.contentDocument) guard(domains, frame.contentDocument);
  const view = doc.defaultView;
  if (!view || guarded.has(doc)) return;
  guarded.add(doc);
  let last: SubmitEvent | null = null, person: { form: Element | null; at: number } | null = null;
  const away = (form: Element, button: Element | null) => {
    if (person?.form === form && person.at > memory.acted && performance.now() - person.at < THEIRS_MS) return false;
    return !hostAllowed(actionOf(form, button), domains);
  };
  const agents = () => performance.now() - memory.acted < THEIRS_MS;
  /** Pages also send small hidden forms for counting visitors. Those are kept in too, but aren't worth telling. */
  const note = (form: Element) => { if (agents() || boxesIn(form).length) memory.stopped = true; };
  const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };

  for (const type of ['click', 'keydown']) view.addEventListener(type, (e) => {
    const el = e.target as Element;
    if (!e.isTrusted || el?.nodeType !== 1) return;
    if (type === 'click' ? around(el, PRESSED) : (e as KeyboardEvent).key === 'Enter') person = { form: around(el, 'form'), at: performance.now() };
  }, { capture: true });
  const sending = (e: Event) => {
    last = e as SubmitEvent;
    if (!e.defaultPrevented && away(e.target as Element, last.submitter)) { note(e.target as Element); stop(e); }
  };
  for (const capture of [true, false]) view.addEventListener('submit', sending, { capture });
  // Comes last, and also when a script sends the form by itself. It's too late to stop the form here, so it goes empty.
  view.addEventListener('formdata', (e) => {
    const by = last && !last.defaultPrevented ? last.submitter : null, { formData } = e as FormDataEvent;
    if (away(e.target as Element, by)) {
      note(e.target as Element);
      for (const key of [...formData.keys()]) formData.delete(key);
    }
    last = null;
  }, { capture: true });
  // Links the person follows are their own business.
  view.addEventListener('click', (e) => {
    const el = e.target as Element, link = !e.isTrusted && agents() && el?.nodeType === 1 ? linkOf(el) : null, to = link && hrefOf(link);
    if (!link || e.defaultPrevented || to?.protocol === 'javascript:' || (to && hostAllowed(to.href, domains))) return;
    memory.stopped = true;
    stop(e);
  });
}
