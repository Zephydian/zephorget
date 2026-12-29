/**
 * The worker's side of confirmation emails. The tab with the person's mail is never one of the agent's: it has no number,
 * only this file knows about it, and it closes when the email was found, when it wasn't, and when the person or Zephorget says stop.
 */
import type { Answer, Command, SiteInfo } from '../browser/protocol.ts';
import { GMAIL, type MailSite, type NotEmpty } from './gmail.ts';
import type { Guessed, MailAnswer, MailAsk, Why } from './mailbox.ts';
import { No } from './no.ts';
import { siteOf } from './text.ts';

const SITE: MailSite = GMAIL;
const LOOK_MS = 20_000, STILL_MS = 6000, TAKE_MS = 9000, ASK_MS = 700, DAY = 86_400_000;
const ORIGINS = { origins: [SITE.permission] };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const ASK = 'Ask the user to look for the email themselves, press its button, and then press “Give this page to Zephorget” in their browser.';
const OFF = () => new No('mail_off', `The user hasn’t turned on confirmation emails in the Zephorget extension, or turned them off again. Only they can turn them on: with the Zephorget button in their browser, under Settings, “Confirmation emails”. Or they can open the email themselves.`);
const SIGN_IN = () => new No('mail_sign_in', `${SITE.name} didn’t open. The user may have to sign in to it in this browser. ${ASK}`);
const LATER = 'That isn’t certain, and it says nothing about the request, so don’t record it as refused or finished because of this. It can take a few minutes. If it takes longer, ask the user to look themselves, also in spam.';
const WHY: Record<Why, (site: string) => string> = {
  not_mail: () => `${SITE.name} opened another page. ${ASK}`,
  wrong_account: () => `The ${SITE.name} account that opened isn’t for the email address in the user’s profile, so nothing was looked for in it. If they have several accounts, they can add the link of the right one in Zephorget’s Settings. Or they open the email themselves.`,
  unreadable: () => `${SITE.name}’s page looks different from what Zephorget knows, so nothing was read from it. ${ASK}`,
  not_seen: (site) => `No email from ${site} was seen in the inbox yet. ${LATER}`,
  nothing: (site) => `No new email from ${site} was seen since the request. ${LATER}`,
  unproven: (site) => `There is an email that says it’s from ${site}, but ${SITE.name}’s notes about it don’t confirm that. It may be fake, so nothing from it is passed on. Tell the user to be careful with it.`,
  unclear: (site) => `It isn’t clear which email from ${site} is the right one. ${ASK}`,
  other_address: (site) => `The newest email from ${site} was written to another address than the one in the user’s profile. ${ASK}`,
};
/** The dashboard and the agent hear these words, and never anything from the page. */
const refuse = (why: Why, site: string) => new No(`mail_${why}`, WHY[why](site));

type NewTab = (url: string) => Promise<number>;
let running: { stop(why: No): void } | null = null;

export const mailOn = () => chrome.permissions.contains(ORIGINS);
/**
 * Closes one of our tabs. The browser saves every group, and when one closes together with its window, its button stays in the
 * bookmarks bar for good. Not when the group was empty by then.
 */
export async function shut(id: number) {
  await chrome.tabs.ungroup(id).catch(() => {});
  await chrome.tabs.remove(id).catch(() => {});
}
/** Closes a mail tab, also one that was left behind when the browser stopped the worker. */
async function closeTab() {
  const { mailTab } = await chrome.storage.session.get('mailTab');
  await chrome.storage.session.remove('mailTab');
  if (typeof mailTab === 'number') await shut(mailTab);
}
const STOPPED = () => new No('mail_stopped', 'That was stopped, and nothing was passed on.');
export async function stopMail(why = STOPPED()) { running?.stop(why); await closeTab(); }
/** What has to be finished, also when the browser stops the worker in the middle of it. The alarm starts it again. */
export type Unfinished = 'ending' | 'mail_off';
export async function begin(what: Unfinished, how: string) { await chrome.storage.local.set({ [what]: how }); await chrome.alarms.create('finish', { periodInMinutes: 0.5 }); }
export async function finished(what: Unfinished) {
  await chrome.storage.local.remove(what);
  if (!Object.keys(await chrome.storage.local.get(['ending', 'mail_off'])).length) await chrome.alarms.clear('finish');
}
/** Gives the browser's permission back too. Until the browser has really taken it, that stays noted, and no mail is read. */
export async function mailOff() {
  await begin('mail_off', 'yes');
  await stopMail(OFF());
  await chrome.permissions.remove(ORIGINS).catch(() => {});
  if (await mailOn()) throw new No('mail_still_on', `Your browser didn’t take back the permission for ${SITE.name}. Zephorget won’t use it, and tries again by itself. Look here again later, or remove the extension to be sure.`);
  await finished('mail_off');
}
/** Whether mail may be read: the browser allows it, and nobody has said stop. */
const allowed = async () => await mailOn() && !('mail_off' in await chrome.storage.local.get('mail_off'));
chrome.permissions.onRemoved.addListener(({ origins = [] }) => { if (origins.includes(SITE.permission)) void stopMail(OFF()); });
void closeTab();

/** Asks the mail page, after making sure that it is one and that the person still allows it. Null while it's still on its way. */
async function inMail(tabId: number, ask: MailAsk): Promise<MailAnswer | null> {
  if (!await allowed()) throw OFF();
  const now = await chrome.tabs.get(tabId).catch(() => { throw new No('mail_stopped', 'The tab with the user’s email was closed, so nothing was passed on.'); });
  // The browser only tells us addresses we may use, so sign-in pages have none.
  const there = !!now.url && URL.canParse(now.url) && new URL(now.url).origin === `https://${SITE.host}`;
  if (!there) { if (now.status === 'complete' && !now.pendingUrl) throw SIGN_IN(); return null; }
  try {
    const [frame] = await chrome.scripting.executeScript({ target: { tabId }, injectImmediately: true, files: ['mailbox.js'] });
    const [done] = await chrome.scripting.executeScript({ target: { tabId, documentIds: [frame!.documentId] }, injectImmediately: true, func: (q: MailAsk) => globalThis.zephorgetMail?.(q), args: [ask] });
    return done?.result ?? null;
  } catch { return null; } // The page is just being replaced.
}

/** Opens the mail site in a tab of its own, lets `work` use it, and closes it whatever happens. `wanted` is asked before that and all the time, and only a clear yes counts. */
async function visit<T>(url: string, newTab: NewTab, work: (tabId: number) => Promise<T>, wanted?: () => Promise<boolean>): Promise<T> {
  if (running) throw new No('mail_busy', 'Zephorget is already looking for an email. Try again in a moment.');
  let stopped = false, fail = (_: No) => {};
  const stop = new Promise<never>((_, no) => { fail = no; });
  stop.catch(() => {});
  const mine = running = { stop: (why: No) => { stopped = true; fail(why); } }, still = async () => !wanted || await wanted().catch(() => false);
  // From here on nobody else gets in, and it can be stopped.
  const all = async () => {
    if (!await allowed()) throw OFF();
    if (!await still()) throw STOPPED();
    void (async () => { while (wanted && running === mine && !stopped) { await sleep(ASK_MS); if (running === mine && !await still()) mine.stop(STOPPED()); } })();
    await closeTab();
    if (stopped) throw STOPPED();
    const tabId = await newTab(url);
    if (!stopped) await chrome.storage.session.set({ mailTab: tabId });
    // Stopped while it was opening: by its number, because the noted one can be somebody else's by now.
    if (stopped) { await shut(tabId); throw STOPPED(); }
    return work(tabId);
  };
  try { return await Promise.race([stop, all()]); } finally { try { await closeTab(); } finally { running = null; } }
}

/** Whether a list has settled: rows when they are the same twice in a row, and no rows only when nothing at all changes for a while. */
function settling(): (seen: MailAnswer | null) => boolean {
  let last: string | undefined, since = 0;
  return (seen) => {
    const same = seen?.stamp !== undefined && seen.stamp === last;
    if (!same) [last, since] = [seen?.stamp, Date.now()];
    return same && (!seen.empty || Date.now() - since >= STILL_MS);
  };
}

export async function readMail(c: Extract<Command, { do: 'mail' }>, { name, domains, emails }: SiteInfo, newTab: NewTab, wanted: () => Promise<boolean>): Promise<Answer> {
  if (!emails.length) throw new No('extension_too_old', 'The browser extension doesn’t know where this site’s emails come from. It needs an update first.');
  // Whole days, and one more for the difference in time zones. The exact moment is checked on the message itself.
  const days = Math.max(1, Math.ceil((Date.now() - Date.parse(c.since)) / DAY)) + 1;
  const mail = await visit(SITE.results(c.box, emails, days), newTab, async (tabId) => {
    const still = settling(), start = Date.now();
    let settled = false, seen: MailAnswer | null = null;
    // An empty page that came late gets the time to show that it stays like that.
    while (!settled && Date.now() - start < LOOK_MS + (seen?.empty ? STILL_MS : 0)) {
      seen = await inMail(tabId, { do: 'look', address: c.address });
      if (seen?.why) throw refuse(seen.why, name);
      settled = still(seen);
      if (!settled) await sleep(700);
    }
    if (!settled) throw refuse('unreadable', name);
    if (seen?.empty) throw refuse('not_seen', name);
    const got = await Promise.race([inMail(tabId, { do: 'take', wanted: { address: c.address, emails, domains, since: c.since } }), sleep(TAKE_MS).then(() => null)]);
    if (!got?.mail) throw refuse(got?.why ?? 'unreadable', name);
    return got.mail;
  }, wanted);
  if (!await allowed()) throw OFF();
  return { mail };
}

/** The check fetches an email, so not one from somebody the person knows. */
const ANYONE = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|pm|gmx|mail|fastmail|zoho|yandex)\.([a-z]{2,3}|com?\.[a-z]{2})$/;

/**
 * The person's own test, from the extension's page. It says which assumptions about the mail site hold, and nothing about what is
 * in there. `unread`: only the one that fetches an unread message, and could make it look read. The rest never does that.
 */
export async function checkMail(box: number, typed: string, unread: boolean, newTab: NewTab): Promise<{ guessed: Guessed; odd?: NotEmpty }> {
  const domain = siteOf(typed);
  if (!domain) throw new No('', 'Enter the site as example.com, or an address it writes from, such as news@example.com.');
  if (ANYONE.test(domain)) throw new No('', 'Anyone can have an address there. Choose a company or a site that emails you.');
  if (!Number.isInteger(box) || box < 0 || box > 99) throw new No('', 'The account number is a whole number, such as 0.');
  const until = async (tabId: number, ask: MailAsk, good: (a: MailAnswer) => boolean) => {
    let seen: MailAnswer = {};
    for (const end = Date.now() + 18_000; Date.now() < end;) {
      seen = await inMail(tabId, ask) ?? seen;
      if (seen.why === 'wrong_account') throw new No('mail_wrong_account', '');
      if (good(seen)) break;
      await sleep(700);
    }
    return seen;
  };
  const plainly = (error: unknown): never => {
    const code = error instanceof No ? error.code : '';
    throw new No('', code === 'mail_sign_in' ? `${SITE.name} didn’t open. Sign in to it in this browser first.` : code === 'mail_wrong_account' ? `${SITE.name} opened, but not account number ${box}. Check the number.` : code === 'mail_busy' ? 'Zephorget is already looking for an email. Try again in a moment.' : 'The check was stopped before it was done. Try again.');
  };
  const search = SITE.results(box, [domain], 365);
  if (unread) return visit(search, newTab, async (tabId) => {
    await sleep(3000);
    const { id } = await until(tabId, { do: 'unread', domain, box }, (a) => !!a.rows);
    if (!id) return { guessed: {} };
    await inMail(tabId, { do: 'reload' });
    await sleep(3000);
    return { guessed: (await until(tabId, { do: 'unread', domain, box, id }, (a) => a.guessed?.unread !== undefined)).guessed ?? {} };
  }).catch(plainly);
  const enough = settling(), still = settling();
  let quiet = false;
  const { search: found, ...first } = await visit(search, newTab, async (tabId) => { await sleep(3000); return (await until(tabId, { do: 'guess', domain, box, finds: true }, (a) => !!a.guessed?.rows || (!!a.empty && enough(a)))).guessed ?? {}; }).catch(plainly);
  const none = await visit(SITE.results(box, ['nobody.invalid'], 2), newTab, (tabId) => until(tabId, { do: 'guess', domain, box, finds: false }, (a) => (quiet = still(a)))).catch(plainly);
  const empty = quiet && !!none.empty;
  // A plain inbox shows the same whatever is looked for.
  return { guessed: { ...first, empty, ...(found === false || none.rows ? { search: false } : found && none.rows === 0 && { search: true }) }, ...(!empty && { odd: none.odd ?? (none.rows ? 'rows' : 'moving') }) };
}
