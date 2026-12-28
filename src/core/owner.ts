import { randomUUID } from 'node:crypto';
import { Agent, type SeenListing } from './agent.ts';
import { Refusal } from './errors.ts';
import { profileSchema, type Field, type Profile } from './fields.ts';
import { WEBMAIL } from './hosts.ts';
import type { Recipe } from './recipe.ts';
import { NOT_IN_STATE, removesIn } from './states.ts';
import { NUMBER_SETTINGS, SETTINGS, type GrantedStep, type Listing, type Settings, type Store } from './store.ts';

export const APPROVAL_DAYS = 7;

/**
 * What only the person can do: edit the profile, change settings and approve opt-outs.
 * The dashboard uses this. The MCP server must never import this file; a test checks that.
 */
export class Owner {
  readonly #store: Store;
  readonly #recipes: ReadonlyMap<string, Recipe>;

  constructor(store: Store, recipes: ReadonlyMap<string, Recipe>) {
    this.#store = store;
    this.#recipes = recipes;
  }

  saveProfile(input: unknown): Profile {
    const profile = profileSchema.parse(input);
    const store = this.#store;
    store.write(() => store.db.prepare('INSERT OR REPLACE INTO profile VALUES (1, ?)').run(store.vault.seal(profile, 'profile')));
    return profile;
  }

  saveSettings(changes: Partial<Settings>) {
    if (changes.inbox_url !== undefined) changes = { ...changes, inbox_url: inboxUrl(changes.inbox_url) };
    for (const [key, value] of Object.entries(changes)) {
      if (key === 'inbox_url') continue;
      const range = (NUMBER_SETTINGS as Record<string, readonly [number, number]>)[key];
      const valid = range
        ? Number.isInteger(value) && Number(value) >= range[0] && Number(value) <= range[1]
        : (SETTINGS as Record<string, readonly unknown[]>)[key]?.includes(value);
      if (!valid) throw new Refusal('bad_setting', `That value is not allowed for ${key}`);
    }
    this.#store.write(() => {
      for (const [key, value] of Object.entries(changes)) {
        this.#store.db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(key, JSON.stringify(value));
      }
    });
  }

  /** Exactly what each broker would receive, and what the person would be certifying. */
  review() {
    return this.#store.listings().filter((l) => this.#canApprove(l) && this.#recipes.has(l.broker_id)).map((l) => {
      const recipe = this.#recipeFor(l);
      const approval = this.#store.liveApproval(l.id);
      return {
        listing_id: l.id, broker: recipe.name, status: l.status, match: l.match, ...l.data, needs: l.needs,
        /** Uncertain matches start unticked. */
        ticked: l.match === 'strong' && !l.data.unsearched,
        approved: approval !== null && approval.expires_at > this.#store.now(),
        steps: recipe.steps.map((s) => {
          const granted = this.#grant(recipe, l, []).find((g) => g.id === s.id)!;
          return {
            id: s.id, kind: s.kind, attestation: s.attestation, optional: s.optional_fields,
            details: granted.fields.map((f) => ({ field: f, value: this.#store.value(f, l) })),
          };
        }),
      };
    });
  }

  /** Approves one or more listings. Each approval works for one submission and lasts 7 days. */
  approve(listingIds: string[], options: { include_optional?: Field[] } = {}) {
    const store = this.#store;
    return store.write(() => {
      if (store.settings().approval_mode === 'every_submission') {
        const open = store.listings().some((l) => {
          const a = store.liveApproval(l.id);
          return a && a.expires_at > store.now() && !listingIds.includes(l.id);
        });
        if (listingIds.length > 1 || open) throw new Refusal('one_at_a_time', 'Your settings approve one submission at a time. Finish the current one first.');
      }
      return listingIds.map((id) => {
        const listing = store.listing(id);
        const recipe = this.#recipeFor(listing);
        if (!removesIn(recipe, this.#state())) throw new Refusal('state_not_covered', `${recipe.name}: ${NOT_IN_STATE}`);
        if (!this.#canApprove(listing)) throw new Refusal('wrong_status', `${recipe.name} has nothing to approve right now`);
        if (recipe.tier === 'manual') throw new Refusal('manual_broker', `${recipe.name} is handled by hand`);
        if (listing.needs?.manual) throw new Refusal('manual_step', `${recipe.name} asked for something Zephorget never shares. Finish this one yourself.`);
        const steps = this.#grant(recipe, listing, options.include_optional ?? []);
        const missing = [...new Set(steps.flatMap((s) => s.fields))].filter((f) => !store.value(f, listing));
        if (missing.length) throw new Refusal('missing_details', `${recipe.name} needs details you haven't added: ${missing.join(', ')}`);

        store.db.prepare("UPDATE approvals SET state = 'void' WHERE listing_id = ? AND state IN ('ready', 'in_use')").run(id);
        store.db.prepare("INSERT INTO approvals (id, listing_id, state, digest, steps, approved_at, expires_at) VALUES (?, ?, 'ready', ?, ?, ?, ?)")
          .run(randomUUID(), id, store.approvalDigest(recipe, listing, steps), JSON.stringify(steps), store.now(), store.inDays(APPROVAL_DAYS));
        store.addEvent(listing.broker_id, id, 'approved');
        return { listing_id: id, expires_at: store.inDays(APPROVAL_DAYS) };
      });
    });
  }

  /**
   * Sites with no public search can't tell anyone whether they list the person.
   * Each one is offered once on the Review screen; nothing is sent unless the person approves it.
   */
  offerUnsearched() {
    const store = this.#store;
    return store.write(() => {
      for (const r of this.#recipes.values()) {
        if (r.tier !== 'agent' || r.lookup !== 'none') continue;
        const { isNew, id } = store.addListing(r.id, { shown: 'This site has no public search, so Zephorget can’t check whether it lists you.', reason: 'Asking costs nothing but the details below', unsearched: true }, 'strong', { status: 'found', phase: 'opt_out', attempts: 0 });
        if (isNew) store.addEvent(r.id, id, 'offered');
      }
    });
  }

  /** Tracking by hand, without Claude. */
  recordSearch(brokerId: string, outcome: 'listed' | 'not_listed', found: SeenListing[] = []) {
    return new Agent(this.#store, this.#recipes).recordSearch(brokerId, outcome, found);
  }

  recordCheck(listingId: string, seen: 'listed' | 'not_listed') {
    return new Agent(this.#store, this.#recipes).recordCheck(listingId, seen, 'Checked by hand');
  }

  /** "by_hand": the person sent the opt-out themselves. "dismiss": this listing is someone else. */
  resolve(listingId: string, event: 'by_hand' | 'dismiss') {
    const store = this.#store;
    return store.write(() => {
      const listing = store.listing(listingId);
      store.db.prepare("UPDATE approvals SET state = 'void' WHERE listing_id = ? AND state IN ('ready', 'in_use')").run(listingId);
      return Agent.move(store, this.#recipeFor(listing), listing, event, event === 'by_hand' ? 'Sent by hand' : undefined);
    });
  }

  #recipeFor(listing: Listing): Recipe {
    const recipe = this.#recipes.get(listing.broker_id);
    if (!recipe) throw new Refusal('unknown_broker', 'This broker is no longer in the list');
    return recipe;
  }

  /** Includes unfinished submissions, so an expired approval can be renewed. */
  #canApprove(l: Listing) {
    if (['submitted', 'removed', 'couldnt_check', 'not_me'].includes(l.status)) return false;
    // Not worth sending details to a site that will refuse because of the person's state.
    const recipe = this.#recipes.get(l.broker_id);
    return !recipe || removesIn(recipe, this.#state());
  }

  #state(): string | undefined {
    try { return this.#store.profile().state; } catch { return undefined; }
  }

  /** Required details, anything the form asked for later, and optional ones the person chose to add. */
  #grant(recipe: Recipe, listing: Listing, optional: Field[]): GrantedStep[] {
    return recipe.steps.map((s) => ({
      id: s.id,
      fields: [...new Set([
        ...s.required_fields,
        ...(listing.needs?.step === s.id ? listing.needs.fields : []),
        ...s.optional_fields.filter((f) => optional.includes(f)),
      ])],
    }));
  }
}

/** A webmail address, kept to the site and path: "mail.google.com/mail/u/2/#inbox" becomes https://mail.google.com/mail/u/2/. */
export function inboxUrl(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  const link = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  const url = URL.canParse(link) ? new URL(link) : null;
  if (!url || url.protocol !== 'https:' || !(WEBMAIL as readonly string[]).includes(url.hostname) || url.username || url.password) {
    throw Object.assign(new Refusal('bad_setting', 'Paste the link from your webmail’s address bar, such as mail.google.com/mail/u/1/'), { fields: { inbox_url: 'Use the link from your webmail’s address bar' } });
  }
  return `${url.origin}${url.pathname}`;
}
