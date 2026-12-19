import type { Broker, Site, SiteName, View } from './api.ts';

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
export const daysFrom = (iso: string, now = new Date()) => Math.round((startOfDay(new Date(iso)) - startOfDay(now)) / DAY);

export function date(iso: string): string {
  const d = new Date(iso);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(thisYear ? { weekday: 'short' } : { year: 'numeric' }) });
}
export function day(iso: string): string {
  const n = daysFrom(iso);
  return n === 0 ? 'today' : n === -1 ? 'yesterday' : new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
export function moment(iso: string): string {
  const n = daysFrom(iso);
  if (n === 0) return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return n === -1 ? 'Yesterday' : date(iso);
}

/** How far away a day is: "Tomorrow", "In 3 months". */
export function until(iso: string): string {
  const n = daysFrom(iso);
  if (n <= 1) return n === 1 ? 'Tomorrow' : 'Today';
  const [count, unit] = n < 14 ? [n, 'days'] : n < 60 ? [Math.round(n / 7), 'weeks'] : [Math.round(n / 30.4), 'months'];
  return `In ${count} ${unit}`;
}
/** "A", "A and B", "A, B and 2 more". */
export const names = (list: string[]) => list.length < 3 ? list.join(' and ') : `${list[0]}, ${list[1]} and ${list.length - 2} more`;

/** The short line under a site's name. */
export function note(s: Site): string {
  switch (s.status) {
    case 'found': return s.approved ? 'Approved, not sent yet' : s.unsearched ? 'Can’t look you up' : s.match === 'strong' ? 'Looks like you' : 'Might be someone else';
    case 'not_removed': return 'Still there after an opt-out';
    case 'relisted': return 'Listed you again';
    case 'submitting': return 'Opting out now';
    case 'awaiting_verification': return 'Waiting for their email';
    case 'submitted': return s.at ? `Accepted ${day(s.at)}` : 'Accepted';
    case 'needs_you': return 'Needs you';
    case 'couldnt_check': return 'Couldn’t check the page';
    case 'removed': return s.at ? `Confirmed ${day(s.at)}` : 'Confirmed';
    case 'denied': return 'Refused by the site';
    default: return 'Not you';
  }
}

export const EVENTS: Record<string, string> = {
  offered: 'can’t look you up, so it’s your call', found: 'lists you', relisted: 'lists you again', approved: 'opt-out approved by you', awaiting_verification: 'sending a confirmation email',
  submitted: 'accepted your opt-out', sent_by_hand: 'opt-out sent by you', removed: 'no longer lists you', not_removed: 'still lists you', needs_you: 'needs you', couldnt_check: 'page couldn’t be checked',
  search_listed: 'searched, listing found', search_not_listed: 'searched, not listed', search_blocked: 'blocked the search', not_me: 'listing marked as not you', denied: 'refused your opt-out',
};

export function brokerLine(b: Broker): string {
  const mine = b.listings.filter((l) => l.status !== 'not_me');
  if (mine.length) return mine.map(note).join(', ');
  if (b.lookup === 'none') return 'No public search';
  return ({ not_started: 'Not searched yet', not_listed: 'Doesn’t list you', couldnt_check: 'Couldn’t check', listed: 'Not you' } as Record<string, string>)[b.search] ?? '';
}

export const FIELD_NAMES: Record<string, string> = {
  first_name: 'First name', middle_name: 'Middle name', last_name: 'Last name', email: 'Email', phone: 'Phone', street: 'Street address',
  city: 'City', state: 'State', zip: 'ZIP code', birth_year: 'Birth year', birth_date: 'Birth date', listing_url: 'Link to the listing',
};

/** Recent events, easy to scan: only the newest per site each day, and sites where the same thing happened share a line. */
export function recent(log: View['log']): { at: string; kind: string; sites: SiteName[] }[] {
  const seen = new Set<string>(), lines = new Map<string, { at: string; kind: string; sites: SiteName[] }>();
  for (const { at, id, name, kind } of log) {
    const when = daysFrom(at);
    if (seen.has(`${when} ${id}`)) continue;
    seen.add(`${when} ${id}`);
    const line = lines.get(`${when} ${kind}`) ?? { at, kind, sites: [] };
    line.sites.push({ id, name });
    lines.set(`${when} ${kind}`, line);
  }
  return [...lines.values()];
}
export function eventLine(kind: string, many: boolean): string {
  const text = EVENTS[kind] ?? kind;
  return (many ? text.replace(/\b(list|need)s\b/, '$1') : text).replace(/^[a-z]/, (c) => c.toUpperCase());
}
/** The icon and color each event shares with the groups on Brokers. */
export const EVENT_GROUP: Record<string, 'you' | 'listed' | 'leaving' | 'gone' | 'clear' | 'unknown'> = {
  offered: 'you', needs_you: 'you', found: 'listed', search_listed: 'listed', relisted: 'listed', not_removed: 'listed', denied: 'listed',
  approved: 'leaving', awaiting_verification: 'leaving', submitted: 'leaving', sent_by_hand: 'leaving', removed: 'gone', search_not_listed: 'clear', not_me: 'clear',
};
/** A detail's name inside a sentence: "email", but still "ZIP code". */
export const inText = (field: string) => FIELD_NAMES[field]!.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
