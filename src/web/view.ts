import { badge, hostAllowed, type Badge, type Recipe } from '../core/recipe.ts';
import { Refusal } from '../core/errors.ts';
import { removesIn } from '../core/states.ts';
import type { Field, Profile } from '../core/fields.ts';
import type { Owner } from '../core/owner.ts';
import type { Listing, Settings, Store } from '../core/store.ts';

export type Group = 'listed' | 'leaving' | 'gone';
export interface Site { /** On a site with no public search: not known to be listed. */ unsearched: boolean; listing_id: string; broker_id: string; name: string; status: string; match: string; url?: string; shown: string; why?: string; approved: boolean; at: string | null; due_at: string | null }
export interface SiteName { id: string; name: string }
export interface Broker { id: string; name: string; tier: string; lookup: string; states: string; search_url: string; optout_url: string; last_tested: string | null; badge: Badge; accepted_on: string | null; confirmed_on: string | null; link_checked: string | null; stale: boolean; /** False when the site only removes listings in states with a privacy law, and the person's state has none. */ removes_here: boolean; search: string; searched_at: string | null; notes?: string; /** Details its opt-out may ask for. */ asks: Field[]; steps: string[]; listings: Site[] }
export type Review = ReturnType<Owner['review']>[number];
export interface View {
  profile: Profile | null; settings: Settings;
  groups: Record<Group, Site[]>;
  review: Review[];
  needs: Site[];
  due: Site[];
  next: { at: string; sites: SiteName[]; kind: 'confirm' | 'recheck' }[];
  log: (SiteName & { at: string; kind: string })[];
  brokers: Broker[];
  /** Ids of sites whose logo ships with Zephorget. */
  logos: string[];
  /** False where reminders don't exist yet. */
  can_remind: boolean;
  /** Zephorget's own browser extension: never paired, paired but not there right now, there for another Zephorget, or there for us. */
  extension: 'none' | 'paired' | 'connected' | 'elsewhere';
  /** The agent has pages open through the extension, in a window of their own. */
  agent_tabs: boolean;
}

const STALE_DAYS = 120;

/** A page we couldn't check is never shown as gone. */
export function groupOf(l: Pick<Listing, 'status' | 'data'>): Group | null {
  if (l.status === 'not_me') return null;
  // Nobody knows whether a site with no public search lists the person, until a request is sent.
  if (l.data.unsearched && ['found', 'denied'].includes(l.status)) return null;
  if (l.status === 'removed') return 'gone';
  return ['found', 'not_removed', 'relisted', 'denied'].includes(l.status) ? 'listed' : 'leaving';
}

/** Everything the dashboard shows, read in one go. */
export function buildView(store: Store, owner: Owner, recipes: ReadonlyMap<string, Recipe>): Omit<View, 'logos' | 'can_remind' | 'extension' | 'agent_tabs'> {
  const now = store.now();
  const changed = new Map(store.db.prepare('SELECT listing_id, max(at) AS at FROM events WHERE listing_id IS NOT NULL GROUP BY listing_id').all().map((r) => [r.listing_id, r.at as string]));
  const searched = new Map(store.db.prepare('SELECT * FROM brokers').all().map((r) => [r.broker_id, r]));
  const name = (id: string) => recipes.get(id)?.name ?? id;
  const site = (l: Listing): Site => ({
    unsearched: !!l.data.unsearched, listing_id: l.id, broker_id: l.broker_id, name: name(l.broker_id), status: l.status, match: l.match,
    url: l.data.url && recipes.has(l.broker_id) && hostAllowed(l.data.url, recipes.get(l.broker_id)!.allowed_domains) ? l.data.url : undefined,
    shown: l.data.shown, why: l.status === 'needs_you' ? l.needs?.note : undefined, approved: (store.liveApproval(l.id)?.expires_at ?? '') > now, at: changed.get(l.id) ?? null, due_at: l.due_at,
  });
  const listings = store.listings();
  /** Listings on sites that are still in this release. */
  const current = listings.filter((l) => recipes.has(l.broker_id));
  const groups: View['groups'] = { listed: [], leaving: [], gone: [] };
  for (const l of listings) { const g = groupOf(l); if (g) groups[g].push(site(l)); }
  groups.gone.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));

  const upcoming = new Map<string, View['next'][number]>();
  for (const l of current.filter((x) => x.due_at && x.due_at > now && x.status !== 'not_me')) {
    const kind = l.phase === 'recheck' ? 'recheck' : 'confirm';
    const key = `${l.due_at!.slice(0, 10)} ${kind}`;
    const entry = upcoming.get(key) ?? { at: l.due_at!, sites: [], kind };
    entry.sites.push({ id: l.broker_id, name: name(l.broker_id) });
    upcoming.set(key, entry);
  }
  let profile: Profile | null = null;
  try { profile = store.profile(); } catch (error) { if (!(error instanceof Refusal)) throw error; }

  return {
    profile, settings: store.settings(), groups,
    // Nothing can be reviewed before there are details to send.
    review: profile ? owner.review().filter((r) => !r.approved && recipes.get(listings.find((l) => l.id === r.listing_id)!.broker_id)!.tier === 'agent') : [],
    needs: current.filter((l) => l.status === 'needs_you').map(site),
    due: current.filter((l) => l.due_at && l.due_at <= now && l.phase !== 'opt_out').map(site),
    next: [...upcoming.values()].sort((a, b) => a.at.localeCompare(b.at)),
    log: store.recentEvents(40).filter((e) => e.kind !== 'step_started').map((e) => ({ at: e.at, id: e.broker_id, name: name(e.broker_id), kind: e.kind })),
    brokers: [...recipes.values()].map((r) => ({
      id: r.id, name: r.name, tier: r.tier, lookup: r.lookup, states: r.states, search_url: r.search_url, optout_url: r.optout_url, last_tested: r.last_tested, notes: r.notes,
      badge: badge(r), accepted_on: r.accepted_on, confirmed_on: r.confirmed_on, link_checked: r.link_checked, removes_here: !profile || removesIn(r, profile.state),
      // Steps nobody has tried yet are "Not tested yet", not stale.
      stale: r.tier === 'agent' && !!r.last_tested && Date.parse(now) - Date.parse(r.last_tested) > STALE_DAYS * 86_400_000,
      search: (searched.get(r.id)?.status ?? 'not_started') as string, searched_at: (searched.get(r.id)?.searched_at ?? null) as string | null,
      asks: [...new Set(r.steps.flatMap((s) => [...s.required_fields, ...s.optional_fields]))], steps: r.steps.map((s) => s.instructions), listings: listings.filter((l) => l.broker_id === r.id).map(site),
    })),
  };
}
