/** What the dashboard and the browser extension say to each other. Used by both, so nothing here needs Node or a page. */

/** The public half of a key, which fixes the extension's id. The other half was never saved: nothing here has to be signed. */
export const EXTENSION_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA3KYbFzTIXEGsrRKkgFQR7DkDU5jakrqjbgm7GiPDVroxIUlthryk5v6VBOn4Y5j1gqroXitW81aLNrYqpOx5Avr036cdsL3Xt8pcIrNYNa4VC6QY5ukFCcvkpZaSUHRrfbPr+cNBOIfGPJNKHDdxfH8HSYaneTgnFQ90L+x4V4f03Kq/e1xuwdwaedvrJPuhwW4pHy1qlAMJjj4InBqJNu5RerzXDuCORnSK3P42GyiOeTes3cGh1s5czdWhOXqdat5iMgYtLkiiRCSlIpPRncX7MWASmygF6SUItdOjM0BrZEn/ZOCg5t3hNS3BEXG5EQrxjt3E6sgmAC6p7TI6yQIDAQAB';
export const EXTENSION_ID = 'ljkfebnbjblnigpdjgbfeacifbhheffn';
/** What the person can allow later, with a click on the extension's own page: their mail site. */
export const MAIL_PERMISSION = 'https://mail.google.com/*';

/** A site the extension was built with. It never takes a site list from the dashboard. */
export interface SiteInfo { name: string; domains: string[]; /** Where its emails come from. */ emails: string[] }

/** What goes in one control: text for a box, an option for a dropdown, true or false for a checkbox or choice. */
export interface Entry { control: number; value: string | boolean }

/** Everything the dashboard can ask for. Plain data only: no code, and nothing that says how to find things in a page. */
export type Command =
  | { do: 'open'; broker: string; url: string; tab?: number }
  | { do: 'read'; tab: number; part?: number }
  | { do: 'fill'; tab: number; values: Entry[] }
  | { do: 'press'; tab: number; control: number }
  | { do: 'back'; tab: number }
  | { do: 'wait'; tab: number; text?: string; seconds: number }
  | { do: 'close'; tab?: number }
  | { do: 'tabs' }
  /** The newest email of one site, for one person. `box` is the number in Gmail's own address, for people with several accounts. */
  | { do: 'mail'; broker: string; box: number; address: string; since: string }
  /** "Delete everything" was used: close the tabs and forget the pairing. */
  | { do: 'forget' };

export interface OwnTab { tab: number; broker: string }
/** `url` is missing when the tab went somewhere the extension may not look. */
export interface TabInfo extends OwnTab { url?: string; title?: string; from_user: boolean }
/** What isn't in the text: long pieces that were shortened, the end of a huge page, what only loads further down, rows that a list takes away again when they're out of view, or what the page is still working on. */
export type LeftOut = 'long_text' | 'rest' | 'further_down' | 'dropped' | 'unfinished';
/** `still`: looked at again later, and it's the same as before the press. `held`: the browser didn't send the form, because of `problems`. */
export type After = 'new' | 'changed' | 'same' | 'still' | 'held';
export interface PageInfo { tab: number; /** Read while the tab was behind another one, and nothing seemed to be missing. */ behind?: true; /** Different for every page that was loaded, and the same for as long as it stays. */ doc: string; url: string; title: string; text: string; part: number; parts: number; /** A robot check, still waiting or already done by the person. */ robot: 'waiting' | 'done' | null; /** The tab is behind others, so what only shows in front may be missing. */ hidden: boolean; /** Some of it is there, but doesn't show yet. */ faded: boolean; left_out: LeftOut[]; /** After a press or going back: whether this is another page, and if not, whether anything changed. */ after?: After; /** The next page hasn't come yet, so this is still the one from before. */ loading?: boolean; /** What was pressed opens a new window, and browsers block that. */ popup?: boolean; /** For `wait`: whether the text showed up. */ found?: boolean; /** What the page says is wrong with the form. */ problems?: string[] }
export interface Filled { control: number; label: string; holds: string | boolean; ok: boolean; problem?: string }
/** One email. `from` is the domain in From, and `proof` is the same one once the mail service confirmed it. `elsewhere`: it has links to other websites, which are left out. */
export interface MailInfo { from: string; proof: string; at: string; text: string; links: { link: number; label: string; url: string }[]; elsewhere: boolean }
export type Answer = { mail: MailInfo } | { page: PageInfo } | { filled: Filled[]; doc: string; url: string; /** A list of suggestions opened under the last box. */ list?: boolean } | { tabs: TabInfo[] } | { done: true };

/** The extension's half of one turn, inside a signed envelope. */
export interface FromExtension {
  hello?: { version: string; sites: string[]; /** The last command that reached it, noted before it was carried out. */ last: number };
  /** Its tabs, so both sides always agree on whose they are. */
  tabs: OwnTab[];
  result?: { id: number; answer: Answer } | { id: number; code: string; message: string; /** It had already started, so it may have happened. */ maybe?: boolean };
}
/** The dashboard's half. `company` gets what the agent reads, so the extension can name it. Empty when that isn't known. */
export interface FromDashboard { company: string; /** The person wants to see the agent's window. */ show?: true; command?: { id: number; command: Command } }

/** A signed message. `n` goes up by one each time, so an old one can't be sent again. */
export interface Envelope { n: number; body: string; mac: string }

/** A request is held this long when there is nothing to do. Browsers stop an extension's worker after 30 seconds of silence. */
export const HOLD_MS = 20_000;
/** The extension gives up on a page before the dashboard gives up on the extension. */
export const PAGE_MS = 30_000;
/** For everything that went wrong after it had started. */
export const UNSURE = 'It may have happened all the same. Don’t do it again before you have looked: use browser_read or browser_wait, or ask the user to look at the tab.';
/** The most one page part holds, in characters. */
export const PART_CHARS = 6000;

const bytes = (text: string) => new TextEncoder().encode(text);
export const toText = (data: Uint8Array) => btoa(String.fromCharCode(...data)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function fromText(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[\w-]+$/.test(text)) return null;
  try { return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)); } catch { return null; }
}
export const random = (size = 16) => crypto.getRandomValues(new Uint8Array(size));

const hmacKey = (secret: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
/** Mixes the secret with everything that was said, so the result only fits this one conversation. */
export const mix = async (secret: Uint8Array<ArrayBuffer>, parts: (string | number)[]) => new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), bytes(JSON.stringify(parts))));
/** Compares without giving away how much was right. */
export async function fits(secret: Uint8Array<ArrayBuffer>, parts: (string | number)[], proof: string): Promise<boolean> {
  const given = fromText(proof);
  return !!given && crypto.subtle.verify('HMAC', await hmacKey(secret), given, bytes(JSON.stringify(parts)));
}

/**
 * What each side signs to show it holds the secret. The port is in it, so a program in the middle can't pass answers along,
 * and so is who is speaking, so an answer can't be sent back to the one who gave it.
 */
export interface Meeting { how: 'pair' | 'connect'; port: number; /** One random piece from each side. */ extension: string; dashboard: string }
export const proofOf = (who: 'dashboard' | 'extension', m: Meeting) => [`zephorget ${who}`, m.how, m.port, m.extension, m.dashboard];
export const sessionOf = (m: Meeting) => ['zephorget session', m.how, m.port, m.extension, m.dashboard];
export const secretOf = (m: Meeting) => ['zephorget pairing', m.port, m.extension, m.dashboard];

/** The code the person copies: where the dashboard is, and 16 random bytes that work once. */
export const makeCode = (port: number, secret: Uint8Array) => toText(Uint8Array.from([port >> 8, port & 255, ...secret]));
export function readCode(code: string): { port: number; secret: Uint8Array<ArrayBuffer> } | null {
  const data = fromText(code.trim());
  return data?.length === 18 ? { port: data[0]! * 256 + data[1]!, secret: data.slice(2) } : null;
}
