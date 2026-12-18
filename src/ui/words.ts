import type { Broker, Site } from './api.ts';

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
  offered: 'can’t look you up, so it’s your call', found: 'lists you', relisted: 'lists you again', approved: 'opt-out approved by you', awaiting_verification: 'is sending an email',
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
