import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Vault } from './crypto.ts';
import { Refusal } from './errors.ts';
import type { Field, Profile } from './fields.ts';
import type { Keychain } from './keychain.ts';
import type { Recipe } from './recipe.ts';
import type { ListingState, ListingStatus, Phase } from './status.ts';

export const DAY = 86_400_000;
export type Clock = () => Date;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY CHECK (id = 1), data BLOB NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS brokers (
  broker_id TEXT PRIMARY KEY, status TEXT NOT NULL, searched_at TEXT NOT NULL, next_search_at TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY, broker_id TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE, data BLOB NOT NULL,
  match TEXT NOT NULL CHECK (match IN ('strong', 'uncertain')),
  status TEXT NOT NULL, phase TEXT NOT NULL, attempts INTEGER NOT NULL, due_at TEXT, needs BLOB
) STRICT;
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES listings(id), state TEXT NOT NULL
    CHECK (state IN ('ready', 'in_use', 'used', 'void')),
  digest TEXT NOT NULL, steps TEXT NOT NULL, released TEXT NOT NULL DEFAULT '[]',
  approved_at TEXT NOT NULL, expires_at TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS one_live_approval ON approvals(listing_id) WHERE state IN ('ready', 'in_use');
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, broker_id TEXT NOT NULL, listing_id TEXT, kind TEXT NOT NULL, at TEXT NOT NULL, data BLOB
) STRICT;
`;

/** `unsearched`: offered on a site with no public search, so nobody knows if it lists the person. */
export interface ListingData { url?: string; shown: string; reason: string; unsearched?: boolean }
/** Something the approval did not cover. `manual` means the user has to finish it by hand. */
export interface Needs { step?: string; fields: Field[]; note: string; manual: boolean }
export interface Listing extends ListingState {
  id: string; broker_id: string; fingerprint: string; match: 'strong' | 'uncertain'; due_at: string | null;
  data: ListingData; needs: Needs | null;
}
export interface GrantedStep { id: string; fields: Field[] }
export interface Approval {
  id: string; listing_id: string; state: 'ready' | 'in_use' | 'used' | 'void';
  digest: string; steps: GrantedStep[]; released: string[]; approved_at: string; expires_at: string;
}

export const SETTINGS = {
  approval_mode: ['once_per_run', 'every_submission'],
  email_method: ['webmail', 'self'],
  theme: ['system', 'dark', 'light'],
  chat: ['open', 'closed'],
  drop_done: ['no', 'yes'],
  reminders: ['off', 'on'],
} as const;
/** Smallest and largest allowed value. */
export const NUMBER_SETTINGS = { recheck_days: [7, 365], chat_width: [320, 1200] } as const;
/** Where Claude opens the person's inbox. Only these webmail sites, so it can't be pointed anywhere else. */
export const WEBMAIL = ['mail.google.com', 'outlook.live.com', 'outlook.office.com', 'mail.yahoo.com', 'app.fastmail.com', 'mail.proton.me', 'www.icloud.com', 'mail.aol.com'] as const;
export type Settings = { [K in keyof typeof SETTINGS]: (typeof SETTINGS)[K][number] } & { [K in keyof typeof NUMBER_SETTINGS]: number } & { inbox_url: string };

export function defaultDir(): string {
  return process.env.ZEPHORGET_HOME || standardDir();
}

/**
 * Another data folder gets its own key, so deleting one install never locks the other out.
 * The folder decides, not the setting: the chat names the folder even when it is the usual one.
 */
export function keyName(dir = defaultDir()): string {
  return resolve(dir) === resolve(standardDir()) ? 'zephorget' : `zephorget-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`;
}

function standardDir(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Zephorget');
  if (process.platform === 'win32') return join(process.env.APPDATA ?? homedir(), 'Zephorget');
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), 'zephorget');
}

const DB_FILE = 'zephorget.db';

function openDatabase(dir: string): DatabaseSync {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, DB_FILE);
  const db = new DatabaseSync(path, { timeout: 10_000 });
  chmodSync(path, 0o600);
  try {
    // Switching a brand-new file to WAL ignores the usual waiting time, so wait here instead.
    waitWhileBusy(() => db.exec('PRAGMA journal_mode = WAL'));
    db.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;');
    db.exec(SCHEMA);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

function waitWhileBusy(work: () => void) {
  const SQLITE_BUSY = 5;
  for (let tries = 0; ; tries++) {
    try {
      return work();
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== SQLITE_BUSY || tries >= 200) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

const keyCheck = (key: Buffer) => new Vault(key).fingerprint('zephorget', 'key-check');

/**
 * The only place a key is ever created. Run once, on purpose, by the user.
 * The database lock makes two setups at once take turns. If the keychain fails, nothing is left behind.
 */
export async function setUp(dir: string, keychain: Keychain): Promise<'created' | 'already_set_up'> {
  await keychain.get(); // Fails here, before any file exists, when there is no keychain.
  const db = openDatabase(dir);
  let unfinished = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    const hasData = db.prepare("SELECT 1 FROM meta WHERE key = 'key_check'").get() !== undefined;
    unfinished = !hasData; // Known only while holding the lock, so another setup's files are never removed.
    let key = await keychain.get();
    if (!key && hasData) throw new Refusal('key_missing', 'The encryption key is missing from the keychain, so the saved data cannot be opened.');
    if (!key) {
      key = randomBytes(32);
      await keychain.set(key);
    }
    db.prepare("INSERT OR IGNORE INTO meta VALUES ('key_check', ?)").run(keyCheck(key));
    assertKey(db, key);
    db.exec('COMMIT');
    db.close();
    return hasData ? 'already_set_up' : 'created';
  } catch (error) {
    db.close();
    if (unfinished) removeFiles(dir);
    throw error;
  }
}

function assertKey(db: DatabaseSync, key: Buffer) {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'key_check'").get();
  if (row?.value !== keyCheck(key)) throw new Refusal('wrong_key', 'The key in the keychain does not match the saved data.');
}

/** Early versions saved "other emails" that nothing used. Delete them from profiles that still have them. */
function dropOtherEmails(store: Store) {
  const has = () => store.hasProfile() && 'other_emails' in store.profile();
  if (!has()) return;
  store.write(() => {
    if (!has()) return;
    const { other_emails: _, ...profile } = store.profile() as Profile & { other_emails?: unknown };
    store.db.prepare('UPDATE profile SET data = ? WHERE id = 1').run(store.vault.seal(profile, 'profile'));
  });
}

export async function openStore(dir: string, keychain: Keychain, clock: Clock = () => new Date()): Promise<Store> {
  const key = await keychain.get();
  if (!key || !existsSync(join(dir, DB_FILE))) throw new Refusal('not_set_up', 'Zephorget is not set up yet. The user needs to open the Zephorget dashboard once first.');
  const db = openDatabase(dir);
  try {
    assertKey(db, key);
  } catch (error) {
    db.close();
    throw error;
  }
  const store = new Store(db, new Vault(key), clock);
  dropOtherEmails(store);
  return store;
}

/** Removes the profile, history, proof and key. The key goes first: without it, leftovers are unreadable. */
export async function deleteEverything(dir: string, keychain: Keychain) {
  await keychain.delete();
  removeFiles(dir);
}

function removeFiles(dir: string) {
  for (const suffix of ['', '-wal', '-shm']) rmSync(join(dir, DB_FILE + suffix), { force: true });
}

export class Store {
  readonly db: DatabaseSync;
  readonly vault: Vault;
  readonly clock: Clock;

  constructor(db: DatabaseSync, vault: Vault, clock: Clock) {
    this.db = db;
    this.vault = vault;
    this.clock = clock;
  }

  close() { this.db.close(); }
  now() { return this.clock().toISOString(); }
  inDays(days: number) { return new Date(this.clock().getTime() + days * DAY).toISOString(); }

  /** Takes the write lock before reading, so two programs can never act on the same old state. */
  write<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  hasProfile(): boolean {
    return !!this.db.prepare('SELECT 1 FROM profile').get();
  }

  profile(): Profile {
    const row = this.db.prepare('SELECT data FROM profile').get();
    if (!row) throw new Refusal('no_profile', 'There is no profile yet. The user adds it in the dashboard.');
    return this.vault.open(row.data as Uint8Array, 'profile');
  }

  settings(): Settings {
    const saved = Object.fromEntries(this.db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, JSON.parse(r.value as string)]));
    return { approval_mode: 'once_per_run', email_method: 'webmail', theme: 'system', chat: 'open', drop_done: 'no', reminders: 'off', recheck_days: 90, chat_width: 500, inbox_url: '', ...saved };
  }

  listing(id: string): Listing {
    const row = this.db.prepare('SELECT * FROM listings WHERE id = ?').get(id);
    if (!row) throw new Refusal('unknown_listing', 'There is no listing with that id');
    return this.#toListing(row);
  }

  listings(): Listing[] {
    return this.db.prepare('SELECT * FROM listings ORDER BY rowid').all().map((r) => this.#toListing(r));
  }

  #toListing(row: Record<string, unknown>): Listing {
    const id = row.id as string;
    return {
      id, broker_id: row.broker_id as string, fingerprint: row.fingerprint as string, match: row.match as Listing['match'],
      status: row.status as ListingStatus, phase: row.phase as Phase, attempts: row.attempts as number, due_at: row.due_at as string | null,
      data: this.vault.open(row.data as Uint8Array, `listing:${id}`),
      needs: row.needs ? this.vault.open(row.needs as Uint8Array, `needs:${id}`) : null,
    };
  }

  /** Adds a listing unless it is already known. Returns its id. */
  addListing(brokerId: string, data: ListingData, match: Listing['match'], state: ListingState): { id: string; isNew: boolean } {
    const fingerprint = this.vault.fingerprint([brokerId, data.url ? normalize(data.url) : data.shown.trim().toLowerCase()], 'listing');
    const known = this.db.prepare('SELECT id FROM listings WHERE fingerprint = ?').get(fingerprint);
    if (known) return { id: known.id as string, isNew: false };
    const id = randomUUID();
    this.db.prepare('INSERT INTO listings VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)')
      .run(id, brokerId, fingerprint, this.vault.seal(data, `listing:${id}`), match, state.status, state.phase, state.attempts);
    return { id, isNew: true };
  }

  saveListing(id: string, state: ListingState, dueAt: string | null, needs: Needs | null) {
    this.db.prepare('UPDATE listings SET status = ?, phase = ?, attempts = ?, due_at = ?, needs = ? WHERE id = ?')
      .run(state.status, state.phase, state.attempts, dueAt, needs ? this.vault.seal(needs, `needs:${id}`) : null, id);
  }

  /** Proof and history. Dates and event names stay readable; what was seen is encrypted. */
  addEvent(brokerId: string, listingId: string | null, kind: string, note?: string) {
    const at = this.now();
    this.db.prepare('INSERT INTO events (broker_id, listing_id, kind, at, data) VALUES (?, ?, ?, ?, ?)')
      .run(brokerId, listingId, kind, at, note ? this.vault.seal(note, `event:${at}`) : null);
  }

  history(listingId: string) {
    return this.db.prepare('SELECT kind, at, data FROM events WHERE listing_id = ? ORDER BY id').all(listingId).map((r) => ({
      kind: r.kind as string, at: r.at as string,
      note: r.data ? this.vault.open<string>(r.data as Uint8Array, `event:${r.at}`) : undefined,
    }));
  }

  recentEvents(limit: number) {
    return this.db.prepare('SELECT broker_id, kind, at FROM events ORDER BY id DESC LIMIT ?').all(limit) as { broker_id: string; kind: string; at: string }[];
  }

  /** The approval that is still usable or in progress, if any. Expired ones are still returned. */
  liveApproval(listingId: string): Approval | null {
    const row = this.db.prepare("SELECT * FROM approvals WHERE listing_id = ? AND state IN ('ready', 'in_use')").get(listingId);
    if (!row) return null;
    return { ...(row as unknown as Approval), steps: JSON.parse(row.steps as string), released: JSON.parse(row.released as string) };
  }

  /** The person has looked at this listing and approved it at least once, also if that is over now. */
  wasApproved(listingId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM approvals WHERE listing_id = ?').get(listingId);
  }

  /** Ties an approval to this broker, listing, recipe and these exact values. */
  approvalDigest(recipe: Recipe, listing: Listing, steps: GrantedStep[]): string {
    const values = steps.map((s) => [s.id, s.fields.map((f) => [f, this.value(f, listing) ?? null])]);
    // Labels, dates, notes and search tips don't change what is sent or where, so they don't void an approval.
    const { last_tested: _, notes: __, accepted_on: _a, confirmed_on: _c, link_checked: _l, search_tips: _s, ...binding } = recipe;
    return this.vault.fingerprint([binding, listing.fingerprint, values], 'approval');
  }

  value(field: Field, listing: Listing): string | undefined {
    return field === 'listing_url' ? listing.data.url : this.profile()[field];
  }
}

function normalize(link: string): string {
  const u = new URL(link);
  u.hash = '';
  return u.href.replace(/\/$/, '');
}
