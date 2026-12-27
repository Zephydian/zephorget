/**
 * Everything Zephorget assumes about Gmail's web page, and nothing else. Google documents none of it. It comes from
 * open-source projects that read Gmail (gmail.js, InboxSDK and those named below) and from common knowledge. CONFIRMED means that it
 * held on one real account, on 2026-12-27. That says nothing about other accounts, languages or layouts, and Google can change it on
 * any day. When something isn't as described here, reading stops and the person is asked to look instead. They can test each line of
 * `GUESSES` on the extension's page for confirmation emails.
 *
 * Another mail site is another file like this one, with the same functions.
 */
import { MAIL_PERMISSION } from '../browser/protocol.ts';

export const GUESSES = {
  search: 'An address with #search/ in it opens the search results', // CONFIRMED. Common knowledge. from: and newer_than: are documented by Google.
  account: 'The page’s title or account button shows which account is open', // CONFIRMED. The button's label: common knowledge.
  rows: 'Results are rows that can be told apart from other things', // CONFIRMED. tr.zA: gmail.js, InboxSDK.
  senders: 'Every row holds its senders’ real addresses', // CONFIRMED. [email]: gmail.js, InboxSDK.
  ids: 'Every row holds the number of its newest message', // CONFIRMED. data-legacy-last-message-id: gmail-desktop, jarvis, jev-inbox. NOT TESTED YET: when that is a draft, the one before it is in data-legacy-last-non-draft-message-id (jarvis, Lumi).
  empty: 'A search that finds nothing shows a page without rows that stays still', // NOT TESTED YET. Many projects look for a notice in td.TC, but on the real account there was none. jarvis takes a still page without rows as an answer too.
  source: 'One message can be fetched as it was sent, without opening it', // CONFIRMED. The address, that it leads on to FILES, and the number that has to change: gmail.js.
  arrived: 'Gmail notes on top when it received the message', // CONFIRMED. Common knowledge about message sources.
  proof: 'Gmail notes who signed it, right below where it received it', // CONFIRMED. The same.
  unread: 'Fetching a message that way leaves it unread', // NOT TESTED YET. tr.zE is an unread row: common knowledge.
} as const;
export type Guess = keyof typeof GUESSES;

export interface Row { id: string | null; senders: string[]; unread: boolean }

/** Why a page without rows can't be taken as an empty list. */
export type NotEmpty = 'loading' | 'no_place' | 'rows' | 'blank' | 'moving';
/** What only a row has, or anything that calls itself one: then there is something that we can't read. */
const LIKE_ROWS = '[data-thread-id], [data-legacy-thread-id], [data-legacy-last-message-id], [email], [role="row"]';

const shows = (el: Element) => el.checkVisibility({ visibilityProperty: true });
const places = () => [...document.querySelectorAll<HTMLElement>('[role="main"]')].filter(shows);
const ADDRESS = /[^\s@<>()"',;:]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
/** Where Gmail sends the browser on to for the source of a message. It lets Gmail's own page read that, so it needs no permission. */
const FILES = 'https://mail-attachment.googleusercontent.com';
const inside = () => location.pathname.replace(/\/?$/, '/');

export const GMAIL = {
  name: 'Gmail', host: 'mail.google.com', permission: MAIL_PERMISSION,

  /** `search`: the results for messages from these domains, of the last so many days. No slashes, because Gmail reads them as the next part of the address. */
  results: (box: number, domains: string[], days: number) => `https://mail.google.com/mail/u/${box}/#search/${encodeURIComponent(`from:(${domains.join(' OR ')}) newer_than:${days}d`).replace(/%20/g, '+')}`,
  /** Which of the person's accounts the page is for, by its number. */
  box: () => Number(/\/u\/(\d+)\//.exec(inside())?.[1] ?? NaN),
  onResults: () => location.hash.startsWith('#search/'),

  /** `account`: every address found in the two places. The title is safe to use only because no message is ever opened: then it would hold the subject. */
  accounts(): string[] {
    const labels = [...document.querySelectorAll('header a[aria-label*="@"], [role="banner"] a[aria-label*="@"]')].map((a) => a.getAttribute('aria-label')!);
    return [...new Set([document.title, ...labels].flatMap((t) => t.match(ADDRESS) ?? []).map((a) => a.toLowerCase()))];
  },

  /**
   * `empty`: what keeps this page from being an empty list, as far as one look can tell. Gmail opens the place for a list before it
   * fills it, and marks that as busy meanwhile (Lumi), so the caller also has to see that it stays like this.
   */
  notEmpty(): NotEmpty | null {
    const main = places();
    if (document.readyState !== 'complete' || main.some((m) => m.getAttribute('aria-busy') === 'true')) return 'loading';
    if (!main.length) return 'no_place';
    if (main.some((m) => m.querySelector('tr.zA') || [...m.querySelectorAll(LIKE_ROWS)].some(shows))) return 'rows';
    return main.some((m) => m.innerText.trim()) ? null : 'blank';
  },
  /** Everything in the place for the list, only to tell whether it changes. */
  content: () => places().map((m) => `${m.querySelectorAll('*').length} ${m.innerText}`).join('\n'),

  /** `rows`, `senders` and `ids`: the list as it shows now, or null while there is none. Gmail keeps older lists in the page, hidden. */
  list(): Row[] | null {
    const rows = places().flatMap((m) => [...m.querySelectorAll('tr.zA')]).filter(shows);
    if (!rows.length) return GMAIL.notEmpty() ? null : [];
    return rows.map((row) => {
      const ids = [...row.querySelectorAll('[data-legacy-last-message-id]')].map((e) => e.getAttribute('data-legacy-last-non-draft-message-id') || e.getAttribute('data-legacy-last-message-id')!);
      return { id: new Set(ids).size === 1 && /^[0-9a-f]{10,20}$/.test(ids[0]!) ? ids[0]! : null, senders: [...row.querySelectorAll('[email]')].map((e) => e.getAttribute('email')!.toLowerCase()), unread: row.classList.contains('zE') };
    });
  },

  /** `source`: the message as it was sent, which Gmail also offers for downloading. Every byte becomes one character. */
  async source(id: string): Promise<string | null> {
    const answer = await fetch(`${location.origin}${inside()}?view=att&th=${id}&attid=0&disp=comp&safe=1&zw&cacheCounter=${Date.now()}`, { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
    if (!answer?.ok || ![location.origin, FILES].includes(new URL(answer.url).origin)) return null;
    const bytes = new Uint8Array(await answer.arrayBuffer());
    if (bytes.length > 3_000_000) return null;
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return text;
  },

  /** `arrived` and `proof`: who writes the notes about a message that came in, and what such a note starts with. */
  receiver: 'mx.google.com',
};
/** What a mail site's file has to offer. */
export type MailSite = typeof GMAIL;
