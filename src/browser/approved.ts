import type { Field, Profile } from '../core/fields.ts';

/** Details that need an approval before they may be typed. The rest is what the agent gets for searching anyway. */
const GUARDED = ['email', 'phone', 'street', 'zip', 'birth_date'] as const satisfies readonly Field[];

/** One spelling for the words addresses are written with in two ways. */
const SHORT: Record<string, string> = {
  street: 'st', avenue: 'ave', av: 'ave', road: 'rd', drive: 'dr', lane: 'ln', court: 'ct', circle: 'cir', place: 'pl', boulevard: 'blvd', terrace: 'ter', parkway: 'pkwy', highway: 'hwy', square: 'sq', trail: 'trl', wy: 'way',
  north: 'n', south: 's', east: 'e', west: 'w', northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw', apartment: 'apt', suite: 'ste',
};
const ENDINGS = new Set(['st', 'ave', 'rd', 'dr', 'ln', 'ct', 'cir', 'pl', 'blvd', 'ter', 'pkwy', 'hwy', 'sq', 'trl', 'way']);
const DIRECTIONS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const clean = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '');
const words = (text: string) => (text.match(/\p{L}+|\p{N}+/gu) ?? []).map((w) => SHORT[w] ?? w);
const squash = (text: string) => clean(text).replace(/[^\p{L}\p{N}]/gu, '');
const digits = (text: string) => text.replace(/\D/g, '');

/** Where a run of words starts inside another, or -1. */
const indexOf = (list: string[], run: string[]) => list.findIndex((_, i) => run.every((w, j) => list[i + j] === w));
function without(list: string[], run: string[]): string[] {
  const at = run.length ? indexOf(list, run) : -1;
  // Something stays in its place, so what was around it doesn't become neighbors.
  return at < 0 ? list : [...list.slice(0, at), '', ...without(list.slice(at + run.length), run)];
}

/** A number spread over boxes next to each other, with a few digits in each. */
const inPieces = (boxes: string[][], number: string) => boxes.some((_, i) => {
  let sum = '';
  for (const b of boxes.slice(i)) { if (b.length !== 1 || !/^\d{1,4}$/.test(b[0]!)) return false; sum += b[0]; if (!number.startsWith(sum)) return false; if (sum === number) return true; }
  return false;
});

/** An address as people shorten it: the number and the name, without directions, the kind of street or the apartment. */
function streetForms(street: string): { whole: string[]; core: string[] } {
  const whole = words(clean(street)).filter((w) => !DIRECTIONS.has(w));
  const end = whole.findIndex((w, i) => i > 1 && ENDINGS.has(w)), core = end > 0 ? whole.slice(0, end) : whole;
  return { whole, core: core.length > 1 && core.join('').length > 3 ? core : whole };
}

/** The birth date in any order, in digits or with the month's name, also when each part has a box of its own. */
function hasDate(iso: string, boxes: string[][]): boolean {
  const [y, m, d] = iso.split('-') as [string, string, string], name = MONTHS[Number(m) - 1]!;
  const isYear = (w = '') => w === y || w === y.slice(2), isDay = (w = '') => /^\d{1,2}$/.test(w) && Number(w) === Number(d);
  const isName = (w = '') => w.length > 2 && name.startsWith(w) || w === 'sept' && m === '09', isMonth = (w = '') => isName(w) || (/^\d{1,2}$/.test(w) && Number(w) === Number(m));
  const all = boxes.flat().filter((w) => !['th', 'nd', 'rd'].includes(w));
  const three = (a?: string, b?: string, c?: string) => [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]].some(([p, q, r]) => isYear(p) && isMonth(q) && isDay(r));
  if (all.some((w, i) => three(w, all[i + 1], all[i + 2]) || (isName(w) && isDay(all[i + 1])) || (isDay(w) && isName(all[i + 1])))) return true;
  // Parts in boxes of their own don't have to be next to each other.
  const alone = boxes.filter((b) => b.length === 1).map((b) => b[0]!);
  if (alone.some((a, i) => a === y && alone.some((b, j) => j !== i && isMonth(b) && alone.some((c, k) => k !== i && k !== j && isDay(c))))) return true;
  return boxes.some((b) => { const run = digits(b.join('')); return b.some((w) => [y + m + d, m + d + y, d + m + y].includes(w)) || (b.length === 1 && [m + d + y.slice(2), d + m + y.slice(2), y.slice(2) + m + d].includes(run)); });
}

/** Addresses write things as %20 or +, and sometimes twice over. A broken one stays as it is. */
function decoded(text: string): string {
  let now = text.replaceAll('+', ' ');
  for (let i = 0, before = ''; i < 5 && now !== before; i++) {
    before = now;
    now = now.replace(/(?:%[\da-f]{2})+/gi, (run) => { try { return decodeURIComponent(run); } catch { return run.replace(/%([2-7][\da-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))); } });
  }
  return now;
}
/** An address without what differs from one way of writing it to another. */
const bare = (url: string) => clean(decoded(URL.canParse(url) ? new URL(url).href : url)).trim().replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
/** With what comes after the ? or #, and without. */
const bothWays = (links: string[]) => [...new Set(links.flatMap((l) => [bare(l), bare(l.replace(/[?#].*$/, ''))]))].filter((l) => l.length > 3).sort((a, b) => b.length - a.length);
/**
 * Everything in an address that could tell the site something: the name of the server, the folders, and the names and values
 * at the end. One of `links` at its start doesn't count, and neither does an address in `visited`. Only the whole one, or a
 * number could be put together by going one folder further each time.
 */
export function partsOfAddress(url: string, links: string[] = [], visited: Iterable<string> = []): string[] {
  const whole = bare(url);
  for (const v of visited) if (bare(v) === whole) return [];
  const link = bothWays(links).find((l) => whole.startsWith(l) && /^([/?#]|$)/.test(whole.slice(l.length)));
  const [, path = '', rest = ''] = /^([^?#]*)(.*)$/s.exec(link ? whole.slice(link.length) : whole) ?? [];
  const pairs = rest.split(/[?#&;/]/).map((p) => /^([^=]*)=?(.*)$/s.exec(p)!);
  return [...path.split('/'), ...pairs.map((p) => p[1]!), ...pairs.map((p) => p[2]!)].filter((p) => p.trim());
}

/**
 * Which of the person's details are in the text for one page without having been released for this site.
 * Values that were released are taken out first, so a house number can't pass for a ZIP code. `links` are the listings there that they approved.
 */
export function unapproved(texts: string[], person: Profile, released: ReadonlySet<Field>, links: string[] = []): Field[] {
  const closed = GUARDED.filter((f) => person[f] && !released.has(f));
  if (!closed.length) return [];
  const open = (f: 'email' | 'street') => (released.has(f) ? person[f] : undefined);
  const known = [...bothWays(links), clean(open('email') ?? '')].filter((k) => k.length > 3);
  const texts_ = texts.map((t) => known.reduce((left, k) => left.replaceAll(k, ' '), clean(t)));
  const street = open('street') ? streetForms(open('street')!) : null;
  const boxes = texts_.map((t) => { const list = words(t); if (!street) return list; const short = list.filter((w) => !DIRECTIONS.has(w)); return indexOf(short, street.core) < 0 ? list : without(without(short, street.whole), street.core); });
  const joined = texts_.join(' '), run = digits(joined);

  const found: Record<(typeof GUARDED)[number], (value: string) => boolean> = {
    email(value) {
      const [name = '', site = ''] = clean(value).split('@');
      return squash(joined).includes(squash(value)) || (name.length > 2 && joined.includes(name) && texts_.some((t) => t.includes(site)));
    },
    phone(value) {
      const number = digits(value).replace(/^1(?=\d{10}$)/, '');
      return number.length >= 7 && (run.includes(number) || (number.length === 10 && (texts_.some((t) => digits(t) === number.slice(3)) || inPieces(boxes, number.slice(3)))));
    },
    zip(value) {
      if (boxes.flat().some((w) => w === value || (/^\d{9}$/.test(w) && w.startsWith(value))) || boxes.some((b) => b.every((w) => /^\d*$/.test(w)) && b.join('') === value)) return true;
      return inPieces(boxes, value);
    },
    street(value) {
      const { core } = streetForms(value), all = boxes.flat().filter((w) => !DIRECTIONS.has(w)), [number = '', ...name] = core;
      // Also when it's all in one word, with a direction or not.
      return indexOf(all, core) >= 0 || (/^\d+$/.test(number) && name.join('').length > 3 && new RegExp(`(?<!\\d)${number}(north|south|east|west|[nsew]){0,2}${name.join('')}`).test(boxes.flat().join('')));
    },
    birth_date: (value) => hasDate(value, boxes),
  };
  return closed.filter((f) => found[f](person[f]!));
}
