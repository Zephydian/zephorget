import { Refusal } from './errors.ts';

export const LISTING_STATUSES = [
  'found', 'submitting', 'awaiting_verification', 'submitted', 'removed',
  'not_removed', 'relisted', 'needs_you', 'couldnt_check', 'not_me', 'denied',
] as const;
export type ListingStatus = (typeof LISTING_STATUSES)[number];

export const LISTING_EVENTS = ['start', 'await_email', 'accept', 'hand_off', 'seen_listed', 'seen_gone', 'blocked', 'by_hand', 'dismiss', 'refused'] as const;
export type ListingEvent = (typeof LISTING_EVENTS)[number];

/** opt_out: nothing accepted yet. confirm: did the removal work? recheck: has it come back? */
export type Phase = 'opt_out' | 'confirm' | 'recheck';
export interface ListingState { status: ListingStatus; phase: Phase; attempts: number }

export const MAX_ATTEMPTS = 2;
const CHECKS: ListingEvent[] = ['seen_listed', 'seen_gone', 'blocked'];
/** Only the person can do these: opting out by hand, or saying a listing is someone else. */
const MINE: ListingEvent[] = ['by_hand', 'dismiss'];

/** Every event each status accepts. Anything missing here is refused. */
export const ALLOWED: Record<ListingStatus, readonly ListingEvent[]> = {
  found: ['start', ...MINE],
  submitting: ['start', 'await_email', 'accept', 'hand_off'],
  awaiting_verification: ['start', 'await_email', 'accept', 'hand_off'],
  submitted: [...CHECKS, 'refused'],
  removed: CHECKS,
  not_removed: ['start', ...MINE, ...CHECKS, 'refused'],
  relisted: ['start', ...MINE, ...CHECKS],
  needs_you: ['start', 'await_email', 'accept', 'hand_off', ...MINE, ...CHECKS],
  couldnt_check: [...CHECKS, 'refused'],
  not_me: [],
  /** The site wrote back that it won't remove it, usually because of the person's state. It can be sent again if that changes. */
  denied: ['start', ...MINE],
};

/**
 * Claude reports what it saw; this decides what it means.
 * Only "seen_gone" can ever lead to "removed".
 */
export function next(s: ListingState, event: ListingEvent, checkIsDue = true): ListingState {
  const isCheck = CHECKS.includes(event);
  if (!ALLOWED[s.status].includes(event) || (isCheck && s.phase === 'opt_out')) {
    throw new Refusal('wrong_status', `"${event}" is not possible while this listing is "${s.status}"`);
  }
  switch (event) {
    case 'start': return { ...s, status: 'submitting' };
    case 'await_email': return { ...s, status: 'awaiting_verification' };
    case 'dismiss': return { ...s, status: 'not_me' };
    case 'by_hand':
    case 'accept': return { status: 'submitted', phase: 'confirm', attempts: s.attempts + 1 };
    case 'hand_off': return { ...s, status: 'needs_you' };
    case 'refused': return { status: 'denied', phase: 'opt_out', attempts: 0 };
    case 'blocked': return { ...s, status: 'couldnt_check' };
    case 'seen_gone': return { status: 'removed', phase: 'recheck', attempts: 0 };
    case 'seen_listed':
      if (s.phase === 'recheck') return { status: 'relisted', phase: 'recheck', attempts: 0 };
      if (!checkIsDue) return { ...s, status: 'submitted' };
      return { ...s, status: s.attempts >= MAX_ATTEMPTS ? 'needs_you' : 'not_removed' };
  }
}
