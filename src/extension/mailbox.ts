/**
 * Runs inside the tab with the person's mail, when the worker asks. It finds one site's newest email and answers with that,
 * or with a word for why not. It has to look at the whole list of results, and at the person's own answers to the site, to find the
 * right one. The worker hears nothing about those, only a mixed-up number that changes when the list does.
 */
import type { MailInfo } from '../browser/protocol.ts';
import { onDomain } from '../core/hosts.ts';
import { GMAIL, type Guess, type MailSite, type NotEmpty, type Row } from './gmail.ts';
import { textOf } from './message-text.ts';
import { headOf, sameBox, type Head } from './message.ts';

/** Which mail site this is. Another one is added here, in the worker's copy in mail.ts, and in the build script. */
const SITE: MailSite = GMAIL;
const MOST = 10;

export interface Wanted { address: string; emails: string[]; domains: string[]; since: string }
export type MailAsk = { do: 'look'; address: string } | { do: 'take'; wanted: Wanted } | { do: 'guess'; domain: string; box: number; finds: boolean } | { do: 'unread'; domain: string; box: number; id?: string } | { do: 'reload' };
/** Why there is no email to pass on. The worker has the words for it. */
export type Why = 'not_mail' | 'wrong_account' | 'unreadable' | 'not_seen' | 'nothing' | 'unproven' | 'unclear' | 'other_address';
/** Which of the assumptions hold. Those that couldn't be tested are missing. */
export type Guessed = Partial<Record<Guess, boolean>>;
export interface MailAnswer { why?: Why; /** The list is there. The same twice in a row means it has settled. */ stamp?: string; /** There are no rows in it. That counts only once it has stayed like this for a while. */ empty?: boolean; mail?: MailInfo; guessed?: Guessed; /** The person's own test only: the message that was fetched, how many rows there are, and what kept the page from being an empty list. */ id?: string; rows?: number; odd?: NotEmpty }

const from = (row: Row, domains: string[]) => row.senders.some((s) => onDomain(s.split('@').at(-1)!, domains));

const salt = crypto.randomUUID();
/** Says whether something changed, and not what it is. */
async function mixed(text: string) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + text)))].slice(0, 8).join(''); }

/** How the list looks now, without saying what is in it. */
const state = async (list: Row[] | null): Promise<MailAnswer> => (!list ? {} : list.length ? { stamp: await mixed(list.map((r) => r.id).join()) } : { stamp: await mixed(SITE.content()), empty: true });

async function look(address: string): Promise<MailAnswer> {
  const accounts = SITE.accounts();
  if (accounts.length > 1) return { why: 'unreadable' };
  if (accounts[0] && !sameBox(accounts[0], address)) return { why: 'wrong_account' };
  return state(accounts.length && SITE.onResults() ? SITE.list() : null);
}

async function take({ address, emails, domains, since }: Wanted): Promise<MailAnswer> {
  const { why, stamp } = await look(address), list = SITE.list();
  if (why || stamp === undefined || !list) return { why: why ?? 'unreadable' };
  // There were rows a moment ago. Only a page that stays without them says something, and the worker waits for that.
  if (!list.length) return { why: 'unreadable' };
  if (list.some((r) => !r.senders.length)) return { why: 'unreadable' };
  // Conversations the site isn't part of aren't fetched at all. In its own, the newest message can be somebody else's, such as the person's answer.
  const rows = list.filter((r) => from(r, emails));
  if (rows.length > MOST) return { why: 'unclear' };
  const found: { source: string; head: Head; at: number; theirs: boolean }[] = [];
  for (const { id } of rows) {
    const source = id && await SITE.source(id);
    if (!source) return { why: 'unreadable' };
    const head = headOf(source, SITE.receiver), theirs = !!head.from && onDomain(head.from.domain, emails), at = head.at || (theirs ? NaN : head.sent);
    if (!at) return { why: 'unreadable' };
    if (at > Date.parse(since)) found.push({ source, head, at, theirs });
  }
  const [newest, next] = found.sort((a, b) => (a.at === b.at ? 0 : b.at - a.at));
  if (!newest) return { why: 'nothing' };
  // Somebody else wrote last in that conversation, so the site's own newest message is out of sight. One that came later still counts.
  if (!newest.theirs || next?.at === newest.at) return { why: 'unclear' };
  const { source, head, at } = newest;
  if (!head.proof) return { why: 'unreadable' };
  // An older one that does have it isn't taken instead: something is wrong, so the person decides.
  if (!head.proof.length) return { why: 'unproven' };
  if (!head.to || !sameBox(head.to, address)) return { why: 'other_address' };
  return { mail: { from: head.from!.domain, proof: head.proof[0]!, at: new Date(at).toISOString(), ...textOf(source, domains) } };
}

/** For the person's own test. Answers with yes or no for each assumption, and never with what it saw. A message is only fetched when everyone in its row is the site. */
const own = (list: Row[], domain: string, unread: boolean) => list.find((r) => r.id && r.unread === unread && r.senders.length > 0 && r.senders.every((s) => onDomain(s.split('@').at(-1)!, [domain])));

/** `finds`: this search should find something. Then the other one shows whether it was a search at all, or just the inbox. Only a message that was read before is fetched, so this can't change anything. */
async function guess(domain: string, box: number, finds: boolean): Promise<MailAnswer> {
  if (SITE.box() !== box) return { why: 'wrong_account' };
  const known = SITE.onResults() && SITE.accounts().length > 0, list = SITE.list(), odd = (!list && SITE.notEmpty()) || undefined, rows = !known || odd === 'rows' ? undefined : list?.length ?? 0, guessed: Guessed = {};
  if (!finds) return { ...await state(known ? list : null), rows, odd };
  guessed.account = SITE.accounts().length === 1;
  // Nothing from this site: that says nothing about how Gmail shows what it finds.
  if (!list?.length) return { ...await state(known ? list : null), guessed: { ...guessed, ...(!list && { rows: false }) }, rows };
  guessed.rows = true;
  guessed.senders = list.every((r) => r.senders.length > 0);
  guessed.ids = list.every((r) => r.id);
  guessed.search = !!rows && list.some((r) => from(r, [domain]));
  const row = own(list, domain, false), source = row && await SITE.source(row.id!);
  if (!row) return { guessed, rows };
  const head = source ? headOf(source, SITE.receiver) : null;
  guessed.source = !!head?.from && onDomain(head.from.domain, [domain]);
  if (guessed.source) {
    guessed.arrived = !!head!.at;
    // Understood, but this site signs nothing: that says nothing about Gmail.
    if (head!.proof?.length !== 0) guessed.proof = !!head!.proof;
  }
  return { guessed, rows };
}
/** The only part that could change something in the mailbox, so it's a test of its own. First it fetches an unread message, and with its `id`, it says whether that one is still unread. */
async function unread(domain: string, box: number, id?: string): Promise<MailAnswer> {
  if (SITE.box() !== box) return { why: 'wrong_account' };
  const list = SITE.onResults() ? SITE.list() : null;
  if (id) { const row = list?.find((r) => r.id === id); return { guessed: row ? { unread: row.unread } : {} }; }
  const row = list && own(list, domain, true);
  return { rows: list?.length, ...(row && await SITE.source(row.id!) && { id: row.id! }) };
}

async function answer(q: MailAsk): Promise<MailAnswer> {
  if (location.origin !== `https://${SITE.host}`) return { why: 'not_mail' };
  try {
    switch (q.do) {
      case 'look': return await look(q.address);
      case 'take': return await take(q.wanted);
      case 'guess': return await guess(q.domain, q.box, q.finds);
      case 'unread': return await unread(q.domain, q.box, q.id);
      case 'reload': setTimeout(() => location.reload(), 50); return {};
    }
  } catch { return { why: 'unreadable' }; } // An error could quote the page.
}
declare global { var zephorgetMail: typeof answer | undefined }
globalThis.zephorgetMail ??= answer;
