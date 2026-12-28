import { Refusal } from './errors.ts';
import { isField, searchDetails, type Field } from './fields.ts';
import { hostAllowed, type Recipe } from './recipe.ts';
import { NOT_IN_STATE, removesIn } from './states.ts';
import { next, type ListingEvent } from './status.ts';
import type { Listing, ListingData, Needs, Store } from './store.ts';

const DEFAULT_PROCESSING_DAYS = 14;
/** A blocked page is tried again the next day, not straight away. */
const RETRY_DAYS = 1;

export interface SeenListing extends ListingData { match: 'strong' | 'uncertain' }

/**
 * Everything Claude can do. It can report what it saw and use an approval,
 * but nothing here can create an approval or change the profile. That lives in owner.ts.
 */
export class Agent {
  readonly #store: Store;
  readonly #recipes: ReadonlyMap<string, Recipe>;

  constructor(store: Store, recipes: ReadonlyMap<string, Recipe>) {
    this.#store = store;
    this.#recipes = recipes;
  }

  #recipe(id: string): Recipe {
    const recipe = this.#recipes.get(id);
    if (!recipe) throw new Refusal('unknown_broker', 'There is no broker with that id');
    return recipe;
  }

  listBrokers() {
    const searched = new Map(this.#store.db.prepare('SELECT * FROM brokers').all().map((r) => [r.broker_id, r]));
    const listings = this.#store.listings();
    return [...this.#recipes.values()].map((r) => ({
      id: r.id, name: r.name, tier: r.tier, states: r.states, last_tested: r.last_tested,
      search: (searched.get(r.id)?.status ?? 'not_started') as string,
      listings: listings.filter((l) => l.broker_id === r.id).map((l) => ({ id: l.id, status: l.status, due_at: l.due_at })),
    }));
  }

  getRecipe(brokerId: string) { return this.#recipe(brokerId); }

  getSearchDetails(brokerId: string) {
    const { id, search_url, search_tips, allowed_domains } = this.#recipe(brokerId);
    return { broker_id: id, search_url, search_tips, allowed_domains, person: searchDetails(this.#store.profile()) };
  }

  recordSearch(brokerId: string, outcome: 'listed' | 'not_listed' | 'blocked', found: SeenListing[] = []) {
    const recipe = this.#recipe(brokerId);
    if ((outcome === 'listed') !== found.length > 0) {
      throw new Refusal('bad_report', 'Send at least one listing when the outcome is "listed", and none otherwise');
    }
    for (const l of found) {
      if (l.url && !hostAllowed(l.url, recipe.allowed_domains)) {
        throw new Refusal('wrong_site', `That link is not on ${recipe.name}'s own site. Sponsored results belong to other brokers.`);
      }
    }
    const store = this.#store;
    return store.write(() => {
      const status = { listed: 'listed', not_listed: 'not_listed', blocked: 'couldnt_check' }[outcome];
      const again = store.inDays(outcome === 'blocked' ? RETRY_DAYS : store.settings().recheck_days);
      store.db.prepare('INSERT OR REPLACE INTO brokers VALUES (?, ?, ?, ?)').run(brokerId, status, store.now(), again);
      store.addEvent(brokerId, null, `search_${outcome}`);
      const wasRemoved = store.listings().some((l) => l.broker_id === brokerId && l.phase === 'recheck');
      return found.map(({ match, ...data }) => {
        const state = { status: wasRemoved ? 'relisted' : 'found', phase: wasRemoved ? 'recheck' : 'opt_out', attempts: 0 } as const;
        const { id, isNew } = store.addListing(brokerId, data, match, state);
        if (isNew) store.addEvent(brokerId, id, state.status, data.shown);
        // A known listing that had been removed is back.
        else if (store.listing(id).status === 'removed') this.#move(store.listing(id), 'seen_listed', data.shown);
        return { listing_id: id, status: store.listing(id).status };
      });
    });
  }

  /** Hands over the details for one step, once, and only if the user approved exactly these. */
  getStepDetails(listingId: string, stepId: string) {
    const store = this.#store;
    return store.write(() => {
      const listing = store.listing(listingId);
      const recipe = this.#recipe(listing.broker_id);
      const index = recipe.steps.findIndex((s) => s.id === stepId);
      const step = recipe.steps[index];
      if (!step) throw new Refusal('unknown_step', `${recipe.name} has no step "${stepId}"`);

      const approval = store.liveApproval(listingId);
      if (!approval) throw new Refusal('not_approved', 'The user has not approved this opt-out. Ask them to review it in the dashboard.');
      if (approval.expires_at <= store.now()) throw new Refusal('approval_expired', 'This approval is more than 7 days old. The user needs to approve it again.');
      if (approval.digest !== store.approvalDigest(recipe, listing, approval.steps)) {
        throw new Refusal('approval_changed', 'The profile, listing or recipe changed after the user approved this. They need to approve it again.');
      }

      const fields = approval.steps.find((s) => s.id === stepId)?.fields ?? [];
      const latest = Math.max(-1, ...approval.released.map((id) => recipe.steps.findIndex((s) => s.id === id)));
      if (fields.length > 0 && index <= latest) {
        throw new Refusal('already_used', 'This approval was already used for this step. The user needs to approve it again.');
      }

      if (fields.length > 0) approval.released.push(stepId);
      store.db.prepare("UPDATE approvals SET state = 'in_use', released = ? WHERE id = ?").run(JSON.stringify(approval.released), approval.id);
      this.#move(listing, 'start', `step: ${stepId}`);
      return {
        step, broker: recipe.name, optout_url: recipe.optout_url,
        allowed_domains: recipe.allowed_domains, email_domains: recipe.email_domains,
        details: Object.fromEntries(fields.map((f) => [f, store.value(f, listing)])),
        email_method: store.settings().email_method,
        // Open exactly this inbox in your own tab. Empty means use the webmail that is open.
        inbox_url: store.settings().inbox_url || undefined,
      };
    });
  }

  /** What happened during a submission. */
  recordSubmission(listingId: string, outcome: 'waiting_for_email' | 'accepted' | 'user_needed' | 'failed', note: string) {
    const store = this.#store;
    return store.write(() => {
      const listing = store.listing(listingId);
      const approval = store.liveApproval(listingId);
      if (approval?.state !== 'in_use') throw new Refusal('not_started', 'No approved submission is in progress for this listing');
      const event = { waiting_for_email: 'await_email', accepted: 'accept', user_needed: 'hand_off', failed: 'hand_off' } as const;
      if (outcome === 'accepted') this.#closeApproval(approval.id, 'used');
      if (outcome === 'failed') this.#closeApproval(approval.id, 'void');
      const stopped = outcome === 'user_needed' || outcome === 'failed';
      // Keep any extra details the form is known to want, so the next approval includes them.
      const needs = stopped ? { step: listing.needs?.step, fields: listing.needs?.fields ?? [], note, manual: false } : undefined;
      return this.#move(listing, event[outcome], note, needs);
    });
  }

  /** The form wants something the user did not approve. Stops the submission until they decide. */
  reportExtraDetails(listingId: string, stepId: string, requested: string[], note: string) {
    const store = this.#store;
    return store.write(() => {
      const listing = store.listing(listingId);
      const approval = store.liveApproval(listingId);
      if (approval?.state !== 'in_use') throw new Refusal('not_started', 'No approved submission is in progress for this listing');
      if (!this.#recipe(listing.broker_id).steps.some((s) => s.id === stepId)) throw new Refusal('unknown_step', 'That step is not in the recipe');
      this.#closeApproval(approval.id, 'void');
      // Keep what earlier reports asked for too, so a second request never drops the first one's details.
      const asked = requested.filter(isField);
      const fields: Field[] = [...new Set([...(listing.needs?.step === stepId ? listing.needs.fields : []), ...asked])];
      return this.#move(listing, 'hand_off', note, { step: stepId, fields, note, manual: asked.length < requested.length });
    });
  }

  brokerOf(listingId: string) { return this.#store.listing(listingId).broker_id; }

  /** Looking at a listing again after an opt-out. Claude reports what it saw, never the status. */
  recordCheck(listingId: string, seen: 'listed' | 'not_listed' | 'blocked' | 'denied', note: string) {
    // denied: the site wrote back that it won't remove the listing.
    const event = { listed: 'seen_listed', not_listed: 'seen_gone', blocked: 'blocked', denied: 'refused' } as const;
    return this.#store.write(() => this.#move(this.#store.listing(listingId), event[seen], note));
  }

  /** What to do next, most urgent first. */
  getPending() {
    const store = this.#store;
    const now = store.now();
    // A site can leave the list in a later release. Its history stays, but there is nothing left to do.
    const listings = store.listings().filter((l) => this.#recipes.has(l.broker_id));
    const live = listings.map((l) => ({ l, approval: store.liveApproval(l.id) }));
    const usable = live.filter((x) => x.approval && x.approval.expires_at > now);
    const searches = new Map(store.db.prepare('SELECT broker_id, next_search_at FROM brokers').all().map((r) => [r.broker_id, r.next_search_at as string]));
    const ref = (l: Listing) => ({ listing_id: l.id, broker_id: l.broker_id, status: l.status });
    return {
      /** The person's inbox, for email links and for sites' replies. Empty means use the webmail already open. */
      inbox_url: store.settings().inbox_url || undefined,
      in_progress: usable.filter((x) => x.approval!.state === 'in_use').map((x) => ({ ...ref(x.l), steps_done: x.approval!.released })),
      approved: usable.filter((x) => x.approval!.state === 'ready').map((x) => ref(x.l)),
      checks_due: listings.filter((l) => l.due_at && l.due_at <= now && l.phase !== 'opt_out').map((l) => ({ ...ref(l), url: l.data.url, shown: l.data.shown })),
      // Sites done by hand are searched by the person, from the Brokers screen.
      to_search: [...this.#recipes.values()].filter((r) => r.tier === 'agent' && r.lookup === 'search' && (!searches.has(r.id) || searches.get(r.id)! <= now)).map((r) => r.id),
      waiting_for_user: listings.filter((l) => l.status === 'needs_you' || (['found', 'not_removed', 'relisted', 'submitting', 'awaiting_verification', 'denied'].includes(l.status) && !usable.some((x) => x.l.id === l.id)))
        .map((l) => ({ ...ref(l), why: this.#why(l) })),
    };
  }

  #why(l: Listing): string {
    const recipe = this.#recipe(l.broker_id);
    if (l.status === 'needs_you' && l.needs?.note) return l.needs.note;
    if (recipe.tier === 'manual') return 'The user does this one by hand, with the steps on the Brokers screen';
    if (!removesIn(recipe, this.#state())) return NOT_IN_STATE;
    if (l.status === 'denied') return 'The site refused the request. It can be approved again on the Review screen';
    return 'Needs approval on the Review screen';
  }

  #state(): string | undefined {
    try { return this.#store.profile().state; } catch { return undefined; }
  }

  #closeApproval(id: string, state: 'used' | 'void') {
    this.#store.db.prepare('UPDATE approvals SET state = ? WHERE id = ?').run(state, id);
  }

  /** Shared with owner.ts. Claude's tools never reach the events that belong to the person. */
  static move(store: Store, recipe: Recipe, listing: Listing, event: ListingEvent, note?: string, needs?: Needs) {
    const due = !listing.due_at || listing.due_at <= store.now();
    const after = next(listing, event, due);
    let dueAt = listing.due_at;
    if (event === 'accept' || event === 'by_hand') dueAt = store.inDays(recipe.processing_days ?? DEFAULT_PROCESSING_DAYS);
    if (after.status === 'removed') dueAt = store.inDays(store.settings().recheck_days);
    if (['not_removed', 'relisted', 'needs_you', 'not_me', 'denied'].includes(after.status)) dueAt = null;
    if (after.status === 'couldnt_check') dueAt = store.inDays(RETRY_DAYS);
    const unfinished = event === 'start' || event === 'await_email';
    store.saveListing(listing.id, after, dueAt, needs ?? (unfinished ? listing.needs : null));
    // A hand-sent opt-out gets its own kind, so it never counts as proof that Claude's steps work.
    store.addEvent(listing.broker_id, listing.id, event === 'start' ? 'step_started' : event === 'by_hand' ? 'sent_by_hand' : after.status, note);
    return { listing_id: listing.id, status: after.status, due_at: dueAt };
  }

  #move(listing: Listing, event: ListingEvent, note?: string, needs?: Needs) {
    return Agent.move(this.#store, this.#recipe(listing.broker_id), listing, event, note, needs);
  }
}
