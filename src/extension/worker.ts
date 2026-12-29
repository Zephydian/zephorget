/**
 * The extension's background worker. It keeps one connection to the paired Zephorget on this computer, does the few things
 * in `Command`, and checks every one against its own list of sites. The browser may stop it at any time, so whatever has to last is saved.
 */
import {
  fits, HOLD_MS, mix, PAGE_MS, proofOf, random, readCode, secretOf, sessionOf, fromText, toText,
  type After, type Answer, type Command, type Entry, type Envelope, type Filled, type FromDashboard, type FromExtension, type Meeting, type PageInfo, type SiteInfo, type TabInfo,
} from '../browser/protocol.ts';
import { hostAllowed } from '../core/hosts.ts';
import { begin as note, checkMail, finished, mailOff, mailOn, readMail, shut, stopMail } from './mail.ts';
import { No } from './no.ts';
import type { Ask, Locked, PageAnswer, Request } from './page.ts';
import type { NotEmpty } from './gmail.ts';
import type { Guessed } from './mailbox.ts';
import { cut, plain } from './text.ts';

type Secret = Uint8Array<ArrayBuffer>;
interface Pressed extends Locked {
  /** What the page looked like before, or after the agent did something else that changed it. */ sum: string;
  /** The agent was told that something changed. */ changed?: boolean;
  /** The agent looked, and the page was different. As long as it's the same, nobody knows what the press did, so it stays locked. */ free?: boolean;
}
/** One of our tabs. `next` is its next control number: they are never used twice in a tab. */
interface Own {
  id: number; broker: string; next: number; from_user: boolean;
  /** The page that was there when an address was opened. It's never shown as if it were the new one. */ old?: string;
  /** What the agent saw last, in short. */ sum?: string;
  /** What was pressed on this page. */ pressed?: { doc: string; all: Pressed[] };
  /** The person is asked to do a robot check here. */ waiting?: boolean;
  /** The page that was shown because of its robot check. Once is enough: after that it's up to the person. */ shown?: string;
  /** The page whose first part was read in full view. Its other parts come from the same look. */ sure?: string;
}
interface State { port: number | null; tabs: Record<string, Own>; nextTab: number; /** The last command that arrived. */ last: number; /** The site the agent used last. */ broker: string | null; /** The group that marks the agent's tabs. */ group?: number; /** Their own window, when Zephorget's page isn't in this browser. */ window?: number; /** Saved, so it's undone if the browser stops us in the middle. */ moment?: Moment }
/** A tab that shows for a moment: in place of `front`, or in a small window. Where it came from, and since when. */
interface Moment { id: number; front?: number; windowId: number; index: number; from_user: boolean; at: number; /** The group the person had it in. */ group?: { id: number; title?: string; color: string }; /** The person asked to see it, so it stays. */ stays?: true }
/** What the extension's own pages show. */
export interface Status { agreed: boolean; paired: boolean; connected: boolean; company: string; broker: string | null; /** Which Zephorget, when more than one is open. */ port: number | null; /** It may use the person's mail, whether or not it's connected. */ mail: boolean }
export type FromPage = { do: 'status' } | { do: 'agree' } | { do: 'pair'; code: string } | { do: 'disconnect' } | { do: 'give' } | { do: 'mail_off' } | { do: 'mail_check'; box: number; domain: string; unread: boolean };
export type ToPage = { status: Status; problem?: string; /** What the person's own test of the mail site found. */ guessed?: Guessed; /** Why its search for nothing didn't look like that. */ odd?: NotEmpty };

const STILL_LOADING = () => new No('still_loading', 'The page you opened hasn’t come yet, so there is nothing to read. Use browser_wait, and don’t open it again.');
const MAX_TABS = 20;
/** How long things may take, in milliseconds. */
const TIME = {
  poll: 200, wait: 400, /** Before looking for the first time, so the page can start on it. */ start: 300,
  /** A page that doesn't answer at all. */ stuck: 8000,
  /** A page that shows it's working gets this long. Some do that forever. */ working: 8000,
  /** Some pages never stop moving. */ moving: 4000,
  /** Until a page has settled: usually, for a new address, after a press, and after something small. */ settle: 12_000, address: 22_000, next: 9000, small: 4000, scrolled: 2500, again: 5000,
  /** In front for a moment. */ front: 6000, robot: 5000, /** Waiting for the person to stop typing. */ free: 6000,
  /** What a press does: at most, and when nothing seems to happen. */ outcome: 15_000, nothing: 5000,
};
/** This many looks in a row without a change count as still. After scrolling the page may first have to ask for more. */
const STILL = { loaded: 2, scrolled: 5, loading: 12 };
/** Steps down one page, each time it's read. */
const MOST_STEPS = 40;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const LEFT = 'This tab went to a website that isn’t this broker’s own, so it can’t be read or used there. Open the right page again with browser_open, or close the tab.';

let state: State = { port: null, tabs: {}, nextTab: 1, last: 0, broker: null };
let company = '', connected = false;
/** The conversation we're in, for a question outside of its turns. */
let session: { id: string; secret: Secret } | null = null;
/** One attempt at a time for each place, so a page that never answers can't hold up the real one. */
const attempts = new Map<number, Promise<boolean>>();
/** Changes when the pairing is dropped or replaced, so an older conversation stops. */
let talk: object | null = null;

const save = () => chrome.storage.session.set({ state });
const started = (async () => {
  await Promise.all([chrome.storage.local, chrome.storage.session].map((s) => s.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })));
  state = { ...state, ...(await chrome.storage.session.get('state')).state as State | undefined };
  await afterStop().catch(() => {});
  await finish();
})();
const kept = async <T>(key: 'agreed' | 'secret' | 'company') => (await chrome.storage.local.get(key))[key] as T | undefined;

// ── Talking to Zephorget ──

async function post(port: number, what: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${port}/extension/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(what === 'turn' ? HOLD_MS + 10_000 : 5000) });
  const data = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new No(String(data.code), String(data.message));
  return data;
}

/** Both sides show they hold the secret, without sending it. Zephorget goes first, so a stranger learns nothing from us. */
async function meet(port: number, how: Meeting['how'], secretFor: () => Promise<Secret | null>) {
  const nonce = toText(random());
  const theirs = await post(port, 'open', { how, nonce });
  const meeting: Meeting = { how, port, extension: nonce, dashboard: String(theirs.nonce) };
  const secret = await secretFor() ?? random(32); // Nobody can match the second one.
  if (!await fits(secret, proofOf('dashboard', meeting), String(theirs.proof))) throw new No('not_zephorget', 'That isn’t the Zephorget this code came from.');
  const { session } = await post(port, 'prove', { opening: theirs.opening, proof: toText(await mix(secret, proofOf('extension', meeting))) });
  return { id: String(session), secret: await mix(secret, sessionOf(meeting)), pairing: await mix(secret, secretOf(meeting)) };
}

/**
 * Asks the same first question whether or not there is a pairing or a connection, so the other side can't tell which it is.
 * Only the place we were last connected to can say that the pairing is over.
 */
async function attempt(port: number): Promise<boolean> {
  const was = talk;
  try {
    const met = await meet(port, 'connect', async () => { const saved = connected || !await kept('agreed') ? null : await kept<string>('secret'); return saved ? fromText(saved) : null; });
    if (!connected) begin(port, met);
  } catch (error) {
    if (error instanceof No && error.code === 'not_paired' && port === state.port) await inTurn(async () => { if (port === state.port && talk === was) await endNow('pairing'); }).catch(() => {}); // Not one that was made in the meantime.
  }
  return connected;
}
function connect(port: number): Promise<boolean> {
  const now = attempts.get(port) ?? attempt(port).finally(() => attempts.delete(port));
  attempts.set(port, now);
  return now;
}

function begin(port: number, met: { id: string; secret: Secret }) {
  const mine = talk = {};
  session = met;
  connected = true;
  state.port = port;
  void save();
  // Wakes the worker up again if the browser stops it while Zephorget is open.
  void chrome.alarms.create('connect', { periodInMinutes: 0.5 });
  void converse(port, met, () => talk === mine).catch(() => {}).then(async () => {
    if (talk !== mine) return;
    connected = false;
    // A dropped connection is tried again at once. If Zephorget is gone, its page says hello next time.
    await sleep(300);
    for (let tries = 0; talk === mine && tries < 3; tries++) { if (await connect(port)) return; await sleep(500); }
    if (talk === mine) await gone();
  });
}

/** Zephorget was closed. Its tabs go too, except one where the person is in the middle of a robot check: that is left to them. */
async function gone() {
  state.port = null;
  await stopMail();
  await closeTabs((_, t) => !t.waiting);
  await Promise.all([save(), chrome.alarms.clear('connect')]);
}

/** One question at a time: hand in the last result, get the next command. */
async function converse(port: number, session: { id: string; secret: Secret }, current: () => boolean) {
  let said: Partial<FromExtension> = { hello: { version: chrome.runtime.getManifest().version, sites: Object.keys(SITES), last: state.last } };
  for (let n = 1; current(); n++) {
    const tabs = Object.entries(state.tabs).map(([tab, t]) => ({ tab: Number(tab), broker: t.broker }));
    // Zephorget takes no more than 100 KB at once, and would hang up on us.
    if (said.result && new TextEncoder().encode(JSON.stringify(JSON.stringify(said))).length > 90_000) said.result = { id: said.result.id, code: 'too_long', message: 'The answer from this page was too long to pass on.', maybe: true };
    const body = JSON.stringify({ ...said, tabs } satisfies FromExtension);
    const reply = await post(port, 'turn', { session: session.id, n, body, mac: toText(await mix(session.secret, ['extension', n, body])) }) as unknown as Envelope;
    if (reply.n !== n || !await fits(session.secret, ['dashboard', n, reply.body], reply.mac) || !current()) return;
    const { command, company: name, show: asked } = JSON.parse(reply.body) as FromDashboard;
    if (name !== company) { company = name; await chrome.storage.local.set({ company }); }
    if (asked) await toFront();
    said = {};
    if (command) { state.last = command.id; await save(); }
    if (command) said.result = await perform(command.command, () => wanted(port, session, command.id)).then((answer) => ({ id: command.id, answer }), (error: unknown) => ({ id: command.id, ...(error instanceof No ? { code: error.code, message: error.message, maybe: error.maybe } : { code: 'browser_error', message: 'The browser couldn’t finish that.', maybe: true }) }));
    await save(); // Also tells the browser that the worker is still busy.
    // Forget first and then say so, so that it's true.
    if (command?.command.do === 'forget') { await post(port, 'turn', await sign(session, n + 1, said)).catch(() => {}); return; }
  }
}
/** While an email is looked for, nothing else gets through to us. So we ask whether it's still wanted. Both sides sign, like everywhere else. */
async function wanted(port: number, { id, secret }: { id: string; secret: Secret }, job: number): Promise<boolean> {
  const nonce = toText(random()), { mac } = await post(port, 'wanted', { session: id, job, nonce, mac: toText(await mix(secret, ['wanted', job, nonce])) });
  return fits(secret, ['still wanted', job, nonce], String(mac));
}
async function sign({ id, secret }: { id: string; secret: Secret }, n: number, said: Partial<FromExtension>) {
  const body = JSON.stringify({ ...said, tabs: [] } satisfies FromExtension);
  return { session: id, n, body, mac: toText(await mix(secret, ['extension', n, body])) };
}

async function closeTabs(which: (number: number, tab: Own) => boolean = () => true) {
  for (const [number, t] of Object.entries(state.tabs)) {
    if (!which(Number(number), t)) continue;
    delete state.tabs[number];
    if (!t.from_user) await shut(t.id); // A page the person opened is theirs to close.
  }
}
/** One after the other, so that finishing an old one never meets a new pairing. */
let ending: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> { const mine = ending.then(work); ending = mine.catch(() => {}); return mine; };
type Ends = 'pairing' | 'consent';
/**
 * The pairing is over: takes back the permission for mail, and then forgets it. `consent`: that goes too. It's noted first, so
 * the next start finishes it if the browser stops us. When the browser keeps the permission, the rest is done all the same, and this fails.
 */
async function endNow(what: Ends) {
  talk = null; connected = false;
  await note('ending', what);
  const kept = await mailOff().then(() => null, (error: unknown) => ({ error }));
  await disconnect();
  if (what === 'consent') await chrome.storage.local.remove('agreed');
  await finished('ending');
  if (kept) throw kept.error;
}
/** What was noted and never got done. */
async function finishing() {
  const left = await chrome.storage.local.get(['ending', 'mail_off']);
  if (left.ending) await endNow(left.ending as Ends); else if (left.mail_off) await mailOff();
}
function finish(): Promise<void> { return inTurn(finishing).catch(() => {}); }
/** Forgets the pairing, and closes the agent's tabs with it. */
async function disconnect() {
  talk = null; connected = false; company = '';
  await stopMail();
  await chrome.storage.local.remove(['secret', 'company']);
  await closeTabs();
  state = { ...state, port: null, tabs: {}, broker: null };
  await Promise.all([save(), chrome.alarms.clear('connect')]);
}

// ── The tabs ──

function site(broker: string): SiteInfo {
  const found = Object.hasOwn(SITES, broker) ? SITES[broker] : undefined;
  if (!found) throw new No('extension_too_old', 'The browser extension doesn’t know this site yet. It needs an update first.');
  return found;
}
function own(tab: number): Own {
  const found = state.tabs[tab];
  if (!found) throw new No('unknown_tab', 'That tab isn’t one of yours, or it was closed. See browser_tabs.');
  return found;
}
/** Asks the page. The page checks for itself that it's on the right site. */
async function inPage(tab: Own, ask: Ask): Promise<PageAnswer & { doc: string }> {
  const domains = site(tab.broker).domains, acts = ['press', 'fill', 'back'].includes(ask.do);
  const now = await chrome.tabs.get(tab.id).catch(() => { throw new No('unknown_tab', 'That tab was closed.'); });
  if (now.discarded) throw new No('tab_asleep', 'The browser put this tab to sleep, so its page is gone. Open it again with browser_open.');
  if (now.pendingUrl && hostAllowed(now.pendingUrl, domains) && !(now.url && hostAllowed(now.url, domains))) throw STILL_LOADING();
  // The browser only tells us addresses of sites on our list, so an unknown one is never allowed.
  if (!now.url || !hostAllowed(now.url, domains)) throw new No('left_site', LEFT);
  const work = (async () => {
    const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, injectImmediately: true, files: ['page.js'] });
    const doc = frame!.documentId;
    if (doc === tab.old) {
      throw now.status === 'complete' && !now.pendingUrl ? new No('page_failed', 'That address didn’t open a page. The tab still shows what was there before, so that isn’t passed on. Open an address again with browser_open.')
        : STILL_LOADING();
    }
    // Only this very page, even if another one is taking its place right now.
    const [done] = await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [doc] }, injectImmediately: true, func: (q: Request) => globalThis.zephorgetPage?.(q), args: [{ ...ask, domains }] });
    return done?.result && { ...done.result, doc };
  })();
  const answer = await Promise.race([work, sleep(TIME.stuck).then(() => { throw new No('page_stuck', 'The page isn’t answering. It may be showing a message that only the user can close.', acts); })]);
  if (!answer) throw new No('page_changed', 'The page changed in the middle of that.', acts);
  if (answer.code) throw new No(answer.code, answer.message ?? '', answer.maybe || (answer.code === 'page_error' && acts));
  return answer;
}
const look = (tab: Own, text = false) => inPage(tab, { do: 'changes', text }).catch((error: unknown) => { if (error instanceof No && ['left_site', 'unknown_tab', 'tab_asleep'].includes(error.code)) throw error; return null; });
/** A finished page in a loading tab is the old one, about to be replaced. */
const leaving = (now: chrome.tabs.Tab, ready?: DocumentReadyState) => !!now.pendingUrl || (now.status === 'loading' && ready === 'complete');

/** Waits until the page has loaded and stopped changing, or long enough. */
async function settle(tab: Own, ms = TIME.settle, still = STILL.loaded) {
  const until = Date.now() + ms;
  let last = '', quiet = 0, loaded = 0;
  await sleep(TIME.start);
  while (Date.now() < until) {
    const now = await chrome.tabs.get(tab.id).catch(() => { throw new No('unknown_tab', 'That tab was closed.'); });
    const complete = now.status === 'complete' && !now.pendingUrl;
    if (complete && (!now.url || !hostAllowed(now.url, site(tab.broker).domains))) throw new No('left_site', LEFT);
    const { stamp = '', ready = 'loading', doc = '', spins = false } = await inPage(tab, { do: 'changes' }).catch((): Partial<PageAnswer & { doc: string }> => ({}));
    if (complete || (spins && ready !== 'loading')) loaded ||= Date.now();
    quiet = stamp && doc + stamp === last ? quiet + 1 : 0;
    last = doc + stamp;
    // A page that shows it's still working gets more time, but some do that forever.
    if (spins && Date.now() - loaded < TIME.working) { await sleep(TIME.poll); continue; }
    // Some pages never stop loading ads, and some never stop moving.
    if (quiet >= (complete && ready !== 'loading' ? still : ready === 'interactive' ? STILL.loading : Infinity)) return;
    if (loaded && Date.now() - loaded > TIME.moving) return;
    await sleep(TIME.poll);
  }
}

/** Waits for what a press or going back does: another page, something new on this one, or nothing for long enough. */
async function outcome(tab: Own, was: { doc: string; sum?: string }): Promise<After> {
  const start = Date.now(), past = (ms: number) => Date.now() - start > ms;
  let last = '', quiet = 0, after: After = 'same';
  await sleep(TIME.start);
  while (!past(TIME.outcome)) {
    const now = await chrome.tabs.get(tab.id).catch(() => { throw new No('unknown_tab', 'That tab was closed.'); });
    const seen = await look(tab);
    if (seen && seen.doc !== was.doc) { await settle(tab, TIME.next); return 'new'; }
    // Nothing to see, or another page on its way: that decides it, so wait for it.
    if (seen && !leaving(now, seen.ready)) {
      quiet = seen.stamp === last ? quiet + 1 : 0;
      last = seen.stamp!;
      if (quiet >= STILL.loaded || past(TIME.moving)) {
        const text = await look(tab, true);
        // No answer, or one from another page, says only that this one is being replaced. The next look shows by what.
        if (text?.doc === was.doc) {
          after = text.sum === was.sum ? 'same' : 'changed';
          if (after === 'changed' ? !seen.busy || past(TIME.working) : past(seen.busy ? TIME.working : TIME.nothing)) return after;
        }
      }
    }
    await sleep(TIME.poll);
  }
  return after;
}

/**
 * Once down and back up, for what only loads when it comes into view. A page that keeps growing gets further each time it's read.
 * Without the browser drawing it there is no point, so it stops there.
 */
async function scrollThrough(tab: Own) {
  for (let now = await inPage(tab, { do: 'scroll' }), i = 0; now.more && now.drawn && i < MOST_STEPS; i++) { await sleep(30); now = await inPage(tab, { do: 'scroll' }); }
  await sleep(150);
  await inPage(tab, { do: 'scroll', back: true });
}

async function page(number: number, extra: { part?: number; /** The agent asked to read it, so nothing may be missed. */ thorough?: boolean; found?: boolean; problems?: string[]; after?: After; /** The page that `after`, `problems` and `popup` are about. */ about?: string; popup?: boolean } = {}): Promise<Answer> {
  const tab = own(number);
  await show(tab);
  const read = () => inPage(tab, { do: 'read', next: tab.next, part: extra.part ?? 1 });
  const full = async () => {
    // Not while a list of suggestions is open, because scrolling can close it.
    const now = await inPage(tab, { do: 'changes', further: true });
    if (now.further && !now.hidden && !now.typing && (extra.part ?? 1) === 1) { await scrollThrough(tab); await settle(tab, TIME.scrolled, STILL.scrolled); }
    const { drawn } = await inPage(tab, { do: 'drawn' }), answer = await read();
    return { ...answer, hidden: answer.hidden || !drawn, behind: false };
  };
  const once = async () => (await isBehind(tab) ? readBehind(tab, read, full, !!extra.thorough) : full());
  const p = await once().catch(async (error: unknown) => {
    if (error instanceof No && error.code !== 'page_changed') throw error;
    // The page moved on while it was being read. Reading is harmless, so once more.
    await settle(tab, TIME.again);
    return once().catch((e: unknown) => { throw e instanceof No ? e : new No('page_failed', 'The page didn’t load. The site may be down, or it may be blocking the browser.'); });
  });
  const now = await chrome.tabs.get(tab.id).catch(() => null), seen = await look(tab);
  if (tab.pressed && tab.pressed.doc !== p.doc) delete tab.pressed;
  if ((extra.part ?? 1) === 1) tab.sure = p.behind ? undefined : p.doc;
  // The next page can still come after we decided that there was none. Then nothing about the old one is true for it.
  const { found, problems, after: did, popup } = extra.about && extra.about !== p.doc ? { ...extra, problems: undefined, after: 'new' as const, popup: false } : extra, here = !!tab.pressed;
  // Only waiting isn't enough to be sure. As long as it looks the way it did before the press, say so.
  const after = did ?? (tab.pressed?.all.at(-1)?.sum === p.sum ? 'still' : undefined), left_out = [...p.left_out!, ...(seen?.spins || seen?.ready === 'loading' ? ['unfinished' as const] : [])];
  // Only a page something was pressed on can be on its way out. Others may be loading ads.
  const loading = here && !!now && leaving(now, seen?.ready);
  Object.assign(tab, { next: p.next!, sum: p.sum, waiting: p.robot === 'waiting' });
  delete tab.old;
  await save();
  return { page: {
    tab: number, doc: p.doc, url: p.url, title: p.title!, text: p.text!, part: p.part!, parts: p.parts!, robot: p.robot!, hidden: !!p.hidden, faded: !!p.faded, left_out,
    ...(found !== undefined && { found }), ...(problems?.length && { problems }), ...(after && { after }), ...(loading && { loading }), ...(popup && { popup }), ...(p.behind && tab.sure !== p.doc && { behind: true as const }),
  } satisfies PageInfo };
}

type Read = PageAnswer & { doc: string; behind: boolean };
/** Zephorget's own page, if it's in this browser. */
async function home(): Promise<chrome.tabs.Tab | undefined> {
  const all = (await chrome.tabs.query({ url: 'http://127.0.0.1/*' })).filter((t) => t.url?.startsWith(`http://127.0.0.1:${state.port}/`));
  return all.find((t) => t.active) ?? all[0];
}
/** Another tab is in front of it. In a window of our own, `show` has already seen to that. */
const isBehind = async (tab: Own) => { const now = await chrome.tabs.get(tab.id).catch(() => null); return !!now && !now.active && (state.window === undefined || now.windowId !== state.window); };

/**
 * Most pages can be read without showing them. The rest come to the front for a moment: when something on them waits for being
 * seen, and when the agent wants to be sure.
 */
async function readBehind(tab: Own, read: () => Promise<PageAnswer & { doc: string }>, full: () => Promise<Read>, thorough: boolean): Promise<Read> {
  let p = await read();
  // Many robot checks clear by themselves.
  for (const until = Date.now() + TIME.robot; p.robot === 'waiting' && tab.shown !== p.doc && Date.now() < until;) { await sleep(TIME.wait); p = await read(); }
  const robot = p.robot === 'waiting' && tab.shown !== p.doc, left = p.left_out!.filter((x) => x !== 'further_down'), busy = (await look(tab))?.spins;
  if (!(thorough || robot || p.faded || busy || left.includes('dropped') || p.text!.trim().length < 15)) return { ...p, hidden: false, left_out: left, behind: true };
  if (robot) tab.shown = p.doc;
  return await inFront(tab, full) ?? { ...p, hidden: true, behind: false };
}
/** Whether the person has stopped typing and clicking in Zephorget. */
async function isFree(): Promise<boolean> {
  for (const until = Date.now() + TIME.free; ;) {
    if (await askHome('free').catch(() => false)) return true;
    if (Date.now() > until) return false;
    await sleep(1000);
  }
}
const frontOf = async (windowId: number) => (await chrome.tabs.query({ active: true, windowId }))[0];
/**
 * Shows the tab while `work` runs, and puts everything back. It takes Zephorget's place only when the person isn't busy there.
 * When they are, or are in a tab of their own, it gets a small window for that moment instead. Null when neither works.
 */
async function inFront<T>(tab: Own, work: () => Promise<T>): Promise<T | null> {
  const run = async () => { await sleep(300); await settle(tab, TIME.front); return work(); };
  const where = async () => { const now = await chrome.tabs.get(tab.id).catch(() => { throw new No('unknown_tab', 'That tab was closed.'); }); return { now, front: await frontOf(now.windowId!) }; };
  const first = await where(), zephorget = await home();
  if (first.now.active) return work();
  const free = first.front?.id !== undefined && first.front.id === zephorget?.id && await isFree();
  // The person may have gone somewhere in the meantime, also to this tab.
  const { now, front } = await where();
  if (now.active) return run();
  const mine: Moment = { id: tab.id, windowId: now.windowId!, index: now.index ?? -1, from_user: tab.from_user, at: Date.now() };
  if (tab.from_user && (now.groupId ?? -1) !== -1) mine.group = await chrome.tabGroups.get(now.groupId!).then(({ title, color }) => ({ id: now.groupId!, title, color }), () => undefined);
  const jump = free && front?.id === first.front!.id;
  if (jump) mine.front = front!.id!;
  state.moment = mine;
  await save();
  try {
    if (jump) {
      shielded = { tab, moment: mine };
      await inPage(tab, { do: 'shield', on: true });
      if (!mine.stays) await chrome.tabs.update(tab.id, { active: true });
    } else if (!await chrome.windows.create({ tabId: tab.id, focused: false }).catch(() => undefined)) return null;
    return await run();
  } finally {
    if (!mine.stays) await putBack(mine).catch(() => {});
    // They asked just as the small window was being made: it's where they expect it only now.
    else if (!jump && (await chrome.tabs.get(tab.id).catch(() => now)).windowId !== mine.windowId) { await moveBack(mine).catch(() => {}); await chrome.tabs.update(tab.id, { active: true }).catch(() => {}); }
    shielded = null;
    if (jump) await inPage(tab, { do: 'shield', on: false }).catch(() => {});
    delete state.moment;
    await save();
  }
}
/** The tab that is in Zephorget's place right now. When another page loads there, that one needs the shield too. */
let shielded: { tab: Own; moment: Moment } | null = null;
const shieldAgain = async ({ tab, moment }: NonNullable<typeof shielded>) => {
  await inPage(tab, { do: 'shield', on: true });
  if (shielded?.moment !== moment || moment.stays) await inPage(tab, { do: 'shield', on: false }); // It ended in the meantime.
};
chrome.tabs.onUpdated.addListener((id) => { if (shielded?.tab.id === id && !shielded.moment.stays) void shieldAgain(shielded).catch(() => {}); });
/** Ends a moment. A page that shows in Zephorget's place makes room for it again, unless the person went somewhere else. */
async function putBack(m: Moment) {
  if (m.front === undefined) return moveBack(m);
  const there = await chrome.tabs.get(m.id).then(() => true, () => false);
  // When the tab was closed, the browser picked what shows now, not the person.
  if (!there || (await frontOf(m.windowId))?.id === m.id) await chrome.tabs.update(m.front, { active: true });
}
async function moveBack(m: Moment) {
  await chrome.tabs.move(m.id, { windowId: m.windowId, index: m.index });
  if (!m.from_user) return mark(m.id, m.windowId);
  if (!m.group) return;
  const { id, title, color } = m.group;
  // A group ends when its last tab leaves it.
  await chrome.tabs.group({ tabIds: [m.id], groupId: id }).catch(async () => {
    const again = await chrome.tabs.group({ tabIds: [m.id], createProperties: { windowId: m.windowId } });
    await chrome.tabGroups.update(again, { ...(title && { title }), color });
  });
}
/** The browser stopped us during a moment. After a while the person may be using that page, and then it isn't taken away. */
async function afterStop() {
  const m = state.moment;
  if (!m) return;
  delete state.moment;
  await save();
  const tab = Object.values(state.tabs).find((t) => t.id === m.id);
  try { if (!m.stays) await undo(m); } finally { if (tab && m.front !== undefined) await inPage(tab, { do: 'shield', on: false }).catch(() => {}); }
}
async function undo(m: Moment) {
  if (m.front === undefined) {
    const now = await chrome.tabs.get(m.id);
    if (now.windowId !== m.windowId && !(await chrome.windows.get(now.windowId!)).focused) await moveBack(m);
  } else if (Date.now() - m.at < 25_000) await putBack(m);
}

/** The agent's tabs are next to Zephorget's, behind it. */
async function newTab(url: string): Promise<number> {
  const zephorget = await home();
  if (!zephorget) return apart(url);
  const { id } = await chrome.tabs.create({ windowId: zephorget.windowId, index: zephorget.index! + 1, url, active: false });
  await mark(id!, zephorget.windowId!).catch(() => {}); // Only looks: the work goes on without it.
  return id!;
}
/** In a window of their own, where they can be in front without taking the person's place. For mail, and when Zephorget's page is in another browser. */
async function apart(url: string): Promise<number> {
  const mine = state.window === undefined ? null : await chrome.windows.get(state.window).catch(() => null);
  let id: number | undefined;
  if (mine) ({ id } = await chrome.tabs.create({ windowId: mine.id, url, active: !mine.focused }));
  else {
    const made = await chrome.windows.create({ url, focused: false }).catch(() => undefined);
    state.window = made?.id;
    id = made?.tabs?.[0]?.id ?? (await chrome.tabs.create({ url, active: false })).id;
  }
  // One group is enough: next to Zephorget's page, or here when that is in another browser.
  if (state.window !== undefined && !await home()) await mark(id!, state.window).catch(() => {});
  return id!;
}
/** Puts the tab in the group with our name and color, so the person sees whose it is. */
async function mark(id: number, windowId: number) {
  const look = { title: 'Zephorget', color: 'purple' };
  // Also one from before the extension or the browser started again, which we no longer know by its number.
  const known = state.group !== undefined && await chrome.tabGroups.get(state.group).then((g) => g.windowId === windowId, () => false);
  const there = known ? state.group : (await chrome.tabGroups.query({ ...look, windowId }))[0]?.id;
  const group = await chrome.tabs.group({ tabIds: [id], ...(there !== undefined ? { groupId: there } : { createProperties: { windowId } }) });
  state.group = group;
  await chrome.tabGroups.update(group, look);
}
/** The person wants to see what the agent is doing: first a page that waits for them, then the newest. */
async function toFront() {
  const all = (await Promise.all(Object.values(state.tabs).map(async (t) => ({ t, now: await chrome.tabs.get(t.id).catch(() => null) })))).filter((x) => x.now);
  const pick = all.findLast((x) => x.t.waiting) ?? all.at(-1);
  const m = state.moment;
  if (m && pick?.t.id === m.id) {
    m.stays = true;
    await save();
    if (m.front === undefined) await moveBack(m).catch(() => {}); else await inPage(pick.t, { do: 'shield', on: false }).catch(() => {});
    pick.now = await chrome.tabs.get(m.id).catch(() => pick.now);
  }
  const id = pick?.now!.windowId ?? state.window;
  if (pick && !pick.now!.active) await chrome.tabs.update(pick.t.id, { active: true }).catch(() => {});
  if (id === undefined) return;
  const minimized = await chrome.windows.get(id).then((w) => w.state === 'minimized', () => false);
  await chrome.windows.update(id, { focused: true, ...(minimized && { state: 'normal' as const }) }).catch(() => {});
}
/**
 * A question to our Zephorget in the middle of something, and it signs its yes. `show`: its page says that the person wants to see
 * the agent's tab; is that so? `free`: may a tab come to the front now?
 */
async function askHome(what: 'show' | 'free'): Promise<boolean> {
  if (!session || state.port === null) return false;
  const nonce = toText(random()), { id, secret } = session;
  const { mac } = await post(state.port, what, { session: id, nonce, mac: toText(await mix(secret, [what, nonce])) });
  return fits(secret, [`yes, ${what}`, nonce], String(mac));
}
/** Puts a tab in front in the agent's window, unless the person is using that one right now. */
async function show(tab: Own) {
  const now = await chrome.tabs.get(tab.id).catch(() => null);
  if (!now || now.active || state.window === undefined || now.windowId !== state.window) return;
  if (await chrome.windows.get(state.window).then((w) => w.focused, () => true)) return;
  await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
  await sleep(300); // For what the page only draws in front.
}
/** The browser may put tabs to sleep to save memory, and everything typed there would be gone. */
const keepAwake = (id: number) => chrome.tabs.update(id, { autoDiscardable: false }).catch(() => {});
/** For everything that goes wrong once something has started. */
const begun = (error: unknown): never => { throw error instanceof No ? new No(error.code, error.message, true) : new No('browser_error', 'The browser couldn’t finish that.', true); };

async function perform(c: Command, still: () => Promise<boolean>): Promise<Answer> {
  if (c.do === 'open') {
    const { domains, name } = site(c.broker);
    if (!hostAllowed(c.url, domains)) throw new No('wrong_site', `The browser extension doesn’t know that address as ${name}’s own site, so it wasn’t opened.`);
    // People can turn a site off for an extension in their browser's settings. Sites added later are asked for by a click in our own page.
    if (!await chrome.permissions.contains({ origins: domains.map((d) => `https://*.${d}/*`) })) throw new No('site_off', `The user’s browser doesn’t let the Zephorget extension use ${name}. They can allow it in the extension’s settings, under site access.`);
    let number = c.tab;
    if (number !== undefined) {
      const tab = own(number), doc = (await look(tab).catch(() => null))?.doc, { url } = await chrome.tabs.get(tab.id);
      // An address that only differs after the # stays on the same page.
      const stays = url !== undefined && c.url.includes('#') && url.split('#')[0] === c.url.split('#')[0] && url !== c.url;
      tab.broker = c.broker;
      if (doc && !stays) tab.old = doc;
      if (!stays) delete tab.pressed;
      delete tab.sum;
      await save();
      await chrome.tabs.update(tab.id, { url: c.url }).catch(begun);
    } else {
      if (Object.keys(state.tabs).length >= MAX_TABS) throw new No('too_many_tabs', `You already have ${MAX_TABS} tabs open. Close some with browser_close, or open the page in one of them.`);
      number = state.nextTab++;
      state.tabs[number] = { id: await newTab(c.url), broker: c.broker, next: 1, from_user: false };
    }
    state.broker = c.broker;
    await save();
    await keepAwake(own(number).id);
    return settle(own(number), TIME.address).then(() => page(number)).catch(begun);
  }
  if (c.do === 'tabs') {
    const tabs = await Promise.all(Object.entries(state.tabs).map(async ([number, t]): Promise<TabInfo | null> => {
      const now = await chrome.tabs.get(t.id).catch(() => null);
      return now && { tab: Number(number), broker: t.broker, from_user: t.from_user, ...(now.url && hostAllowed(now.url, site(t.broker).domains) && { url: now.url.slice(0, 500), title: cut(plain(now.title ?? ''), 200) }) };
    }));
    return { tabs: tabs.filter((t) => t !== null) };
  }
  // The site counts as the one being worked on, so the person can hand over the page that its link opens.
  if (c.do === 'mail') { const from = site(c.broker); state.broker = c.broker; await save(); return readMail(c, from, apart, still); }
  if (c.do === 'forget') { await inTurn(() => endNow('pairing')); return { done: true }; }
  if (c.do === 'close') {
    await closeTabs((number) => c.tab === undefined || c.tab === number);
    await save();
    return { done: true };
  }
  const tab = own(c.tab);
  state.broker = tab.broker;
  switch (c.do) {
    case 'read': return page(c.tab, { part: c.part, thorough: (c.part ?? 1) === 1 }).then((answer) => looked(tab, answer));
    case 'fill': return fill(tab, c.values);
    case 'press': return press(tab, c);
    case 'back': {
      const was = await inPage(tab, { do: 'back' });
      dropFree(tab);
      return outcome(tab, was).then((after) => page(c.tab, { after, about: was.doc })).catch(begun);
    }
    case 'wait': {
      const until = Date.now() + Math.min(c.seconds * 1000, PAGE_MS - 10_000), first = tab.sum;
      await show(tab);
      let found = false;
      while (!found && Date.now() < until) {
        const now = await chrome.tabs.get(tab.id).catch(() => null), seen = await look(tab, !c.text);
        // What is on a page that is about to go doesn't count.
        const going = !!now && !!tab.pressed && tab.pressed.doc === seen?.doc && leaving(now, seen.ready);
        if (seen && !going) found = c.text ? !!(await inPage(tab, { do: 'has', text: c.text }).catch(() => null))?.has : seen.sum !== first;
        if (!found) await sleep(TIME.wait);
      }
      if (found) await settle(tab, TIME.small);
      return looked(tab, await page(c.tab, c.text ? { found } : {}));
    }
  }
}

// ── What was pressed, and may not be pressed again ──

/**
 * The agent has looked. What it pressed is free when the page isn't the way it was before. When it is, or is again, it's locked,
 * however often the agent looks. Another page ends all of this, so opening the address again always helps.
 */
async function looked(tab: Own, answer: Answer): Promise<Answer> {
  const waits = 'page' in answer && answer.page.loading;
  for (const p of waits ? [] : tab.pressed?.all ?? []) p.free = p.sum !== tab.sum;
  await save();
  return answer;
}
/** What is free is over once the agent does something else. Going back to how it was before is no reason to lock it then. */
function dropFree(tab: Own) { if (tab.pressed) tab.pressed.all = tab.pressed.all.filter((p) => !p.free); }

async function press(tab: Own, c: Command & { do: 'press' }): Promise<Answer> {
  await show(tab);
  const { doc, sum = '', look: looks = '' } = await inPage(tab, { do: 'changes', text: true, control: c.control });
  const before = tab.pressed, others = (before?.doc === doc ? before.all : []).filter((p) => !p.free), mine: Pressed = { control: c.control, look: looks, sum };
  // Saved first, because the browser may stop us in the middle of it.
  tab.pressed = { doc, all: [...others, mine] };
  await save();
  const was = await inPage(tab, { do: 'press', control: c.control, locked: others }).catch(async (error: unknown) => {
    if (error instanceof No && !error.maybe) { tab.pressed = before; await save(); }
    throw error;
  });
  return outcome(tab, was).then(async (after) => {
    if (was.held && after !== 'new') after = 'held';
    const answer = await page(c.tab, { problems: was.problems, after, about: was.doc, popup: was.popup && after === 'same' });
    // The page may only look different because of this one, so that says nothing about the others.
    for (const p of others) if (p.sum === sum) p.sum = tab.sum!;
    mine.changed = after === 'changed';
    if (after === 'held' && tab.pressed) tab.pressed.all = others;
    await save();
    return answer;
  }).catch(begun);
}

async function fill(tab: Own, values: Entry[]): Promise<Answer> {
  await show(tab);
  const { filled = [], url, doc, sum: before, wait = 200 } = await inPage(tab, { do: 'fill', values });
  // A list of suggestions often waits for being seen.
  if (wait > 200 && await isBehind(tab)) await inFront(tab, () => sleep(wait)); else await sleep(wait);
  const { list } = await inPage(tab, { do: 'leave' }).catch(begun);
  await sleep(150);
  const wrong = new Map(filled.filter((f) => !f.ok).map((f) => [f.control, f]));
  const after = await inPage(tab, { do: 'holds', values: values.filter((v) => !wrong.has(v.control)) }).catch(begun);
  const filledIn = tab.pressed && (await look(tab, true))?.sum;
  for (const p of tab.pressed?.all ?? []) {
    // On to the next step of the same page. Or nothing had changed yet, and then only what was typed now is new.
    if (p.changed) p.free = true; else if (p.sum === before && filledIn) p.sum = filledIn;
  }
  await save();
  const now = new Map<number, Filled>(after.filled!.map((f) => [f.control, f]));
  return { url, doc, filled: filled.map((f) => wrong.get(f.control) ?? now.get(f.control)!), ...(list && { list }) };
}

// ── The extension's own pages, and Zephorget's page ──

/** The page the person is looking at joins the agent's tabs: only by their click, and only on the site being worked on. */
async function give() {
  const [now] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!connected) throw new No('', 'Zephorget isn’t open. Open it first.');
  if (!state.broker) throw new No('', 'Your agent isn’t working on a site yet. Ask it to start on this one first.');
  const { name, domains } = site(state.broker);
  if (!now?.id || !now.url || !hostAllowed(now.url, domains)) throw new No('', `Your agent is working on ${name}, and this page isn’t on that site.`);
  if (!Object.values(state.tabs).some((t) => t.id === now.id)) state.tabs[state.nextTab++] = { id: now.id, broker: state.broker, next: 1, from_user: true };
  await keepAwake(now.id);
  await save();
}

async function pair(code: string) {
  if (!await kept('agreed')) throw new No('', 'Read and agree to the first step before connecting.');
  const read = readCode(code);
  if (!read) throw new No('', 'That doesn’t look like a code from Zephorget. Copy it again.');
  const met = await meet(read.port, 'pair', async () => read.secret).catch((error: unknown) => { throw error instanceof No ? error : new No('', 'Zephorget didn’t answer. Is it still open? Get a new code and try again.'); });
  await inTurn(disconnect);
  await chrome.storage.local.set({ secret: toText(met.pairing) });
  begin(read.port, met);
}

const status = async (): Promise<Status> => ({ agreed: !!await kept('agreed'), paired: !!await kept('secret'), connected, company: company || (await kept<string>('company') ?? ''), broker: state.broker && SITES[state.broker] ? SITES[state.broker]!.name : null, port: connected ? state.port : null, mail: await mailOn() });

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // Only our own pages. Scripts inside websites come with the website's address instead.
  if (sender.id !== chrome.runtime.id || sender.origin !== new URL(chrome.runtime.getURL('')).origin) return;
  const m = message as FromPage;
  void (async (): Promise<ToPage> => {
    await started;
    try {
      if (m.do === 'agree') await chrome.storage.local.set({ agreed: new Date().toISOString() });
      if (m.do === 'pair') await pair(m.code);
      if (m.do === 'mail_off') await mailOff();
      if (m.do === 'mail_check') return { ...await checkMail(m.box, m.domain, m.unread, apart), status: await status() };
      if (m.do === 'disconnect') await inTurn(() => endNow('consent'));
      if (m.do === 'give') await give();
      return { status: await status() };
    } catch (error) { return { status: await status(), problem: error instanceof No ? error.message : 'Something went wrong. Try again.' }; }
  })().then(reply);
  return true;
});

/**
 * A page on this computer says it may be Zephorget. It gets nothing but "I'm here", and one question back to where it came
 * from. Both are the same whether or not this is connected to a Zephorget, and only the right one gets any further.
 */
chrome.runtime.onMessageExternal.addListener((_, sender, reply) => {
  reply({ here: true });
  const port = /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(sender.origin ?? '')?.[1];
  if (port) void started.then(async () => { if (connected && Number(port) === state.port) { if (await askHome('show').catch(() => false)) await toFront(); } else await connect(Number(port)); });
});

const wake = () => void started.then(finish).then(() => { if (state.port && !connected) void connect(state.port).then((ok) => { if (!ok && state.port) void gone(); }); });
chrome.alarms.onAlarm.addListener(wake);
chrome.tabs.onRemoved.addListener((id) => void started.then(() => forgetTab(id)));
chrome.tabs.onReplaced.addListener((added, removed) => void started.then(() => { for (const t of Object.values(state.tabs)) if (t.id === removed) t.id = added; return save(); }));
function forgetTab(id: number) {
  for (const [number, t] of Object.entries(state.tabs)) if (t.id === id) delete state.tabs[number];
  return save();
}
wake();
