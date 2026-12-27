import type { DatabaseSync } from 'node:sqlite';
import type { Recipe } from './recipe.ts';

export interface Proof { accepted_on: string | null; confirmed_on: string | null }

/**
 * What this install has seen each site do, from names, event kinds and dates only: nothing is decrypted.
 * Accepted counts only when Claude did the opt-out: a step was started and the site accepted it.
 * A hand-sent opt-out is recorded as `sent_by_hand`, so it never counts.
 */
export function proofFrom(db: DatabaseSync): Map<string, Proof> {
  const rows = db.prepare('SELECT broker_id, listing_id, kind, at FROM events WHERE listing_id IS NOT NULL ORDER BY id').all() as { broker_id: string; listing_id: string; kind: string; at: string }[];
  const started = new Set<string>();
  const accepted = new Map<string, string>();
  const proof = new Map<string, Proof>();
  for (const r of rows) {
    const p = proof.get(r.broker_id) ?? { accepted_on: null, confirmed_on: null };
    if (r.kind === 'step_started') started.add(r.listing_id);
    if (r.kind === 'submitted' && started.has(r.listing_id) && !accepted.has(r.listing_id)) {
      accepted.set(r.listing_id, r.at);
      p.accepted_on ??= r.at.slice(0, 10);
    }
    // Confirmed only for a listing whose opt-out Claude did.
    if (r.kind === 'removed' && accepted.has(r.listing_id)) p.confirmed_on ??= r.at.slice(0, 10);
    proof.set(r.broker_id, p);
  }
  return proof;
}

/**
 * Tested without an "accepted" event in Zephorget's record. Each one is a decision by the maintainer.
 * peoplefinders, usphonebook: the first trial, before Zephorget could record anything. See the trial notes.
 * whitepages, checkpeople, addresssearch: a volunteer opted out by hand, reported on this date.
 * radaris: Claude sent it through Zephorget; its confirmation email was slow, so it was not recorded as accepted that day.
 * idcrawl: Claude sent it through Zephorget; the site said its team would review it.
 * pipl: Claude filled it in through Zephorget, but Submit stayed switched off; the maintainer sent it and the site thanked them. May need hand submission.
 */
const TRIAL: Record<string, string> = {
  peoplefinders: '2026-12-16', usphonebook: '2026-12-16',
  whitepages: '2026-12-18', checkpeople: '2026-12-18', radaris: '2026-12-18', idcrawl: '2026-12-18', pipl: '2026-12-18',
  addresssearch: '2026-12-18',
};

/**
 * Confirmed without a "removed" event in Zephorget's record. Each one is a decision by the maintainer.
 * whitepages, checkpeople: a volunteer confirmed the removal, reported on this date.
 */
const CONFIRMED: Record<string, string> = { whitepages: '2026-12-26', checkpeople: '2026-12-26' };

/** Recipes that claim more than the record shows. Empty means every badge is earned. */
export function unearned(recipes: Iterable<Recipe>, proof: ReadonlyMap<string, Proof>): string[] {
  const problems: string[] = [];
  for (const r of recipes) {
    const p = proof.get(r.id);
    const accepted = [p?.accepted_on, TRIAL[r.id]].filter((d): d is string => !!d).sort()[0];
    if (r.accepted_on && !(accepted && accepted <= r.accepted_on)) problems.push(`${r.id}: no accepted opt-out on or before ${r.accepted_on}`);
    const confirmed = [p?.confirmed_on, CONFIRMED[r.id]].filter((d): d is string => !!d).sort()[0];
    if (r.confirmed_on && !(confirmed && confirmed <= r.confirmed_on)) problems.push(`${r.id}: no confirmed removal on or before ${r.confirmed_on}`);
  }
  return problems;
}
