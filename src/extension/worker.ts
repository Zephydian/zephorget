/**
 * The extension's background worker. It keeps one connection to the paired Zephorget on this computer, does the few things
 * in `Command`, and checks every one against its own list of sites. The browser may stop it at any time, so whatever has to last is saved.
 */
import {
  fits, HOLD_MS, mix, PAGE_MS, proofOf, random, readCode, secretOf, sessionOf, fromText, toText,
  type Answer, type Command, type Entry, type Envelope, type Filled, type FromDashboard, type FromExtension, type Meeting, type PageInfo, type SiteInfo, type TabInfo,
} from '../browser/protocol.ts';
import { hostAllowed } from '../core/hosts.ts';
import type { Ask, PageAnswer, Request } from './page.ts';

type Secret = Uint8Array<ArrayBuffer>;
/** One of our tabs. `next` is its next control number: they are never used twice in a tab. */
interface Own { id: number; broker: string; next: number; from_user: boolean }
interface State { port: number | null; tabs: Record<string, Own>; nextTab: number; /** The last command that arrived. */ last: number; /** The site the agent used last. */ broker: string | null }
/** What the extension's own pages show. */
export interface Status { agreed: boolean; paired: boolean; connected: boolean; company: string; broker: string | null }
export type FromPage = { do: 'status' } | { do: 'agree' } | { do: 'pair'; code: string } | { do: 'disconnect' } | { do: 'give' };
export type ToPage = { status: Status; problem?: string };

class No extends Error { readonly code: string; constructor(code: string, message: string) { super(message); this.code = code; } }
const MAX_TABS = 20;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const LEFT = 'This tab went to a website that isn’t this broker’s own, so it can’t be read or used there. Open the right page again with browser_open, or close the tab.';
const UNSURE = 'so it may or may not have happened. Read the page before you do anything else.';

let state: State = { port: null, tabs: {}, nextTab: 1, last: 0, broker: null };
let company = '', connected = false;
/** One attempt at a time for each place, so a page that never answers can't hold up the real one. */
const attempts = new Map<number, Promise<boolean>>();
/** Changes when the pairing is dropped or replaced, so an older conversation stops. */
let talk: object | null = null;

const save = () => chrome.storage.session.set({ state });
const started = (async () => {
  await Promise.all([chrome.storage.local, chrome.storage.session].map((s) => s.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })));
  state = { ...state, ...(await chrome.storage.session.get('state')).state as State | undefined };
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
  try {
    const met = await meet(port, 'connect', async () => { const saved = connected || !await kept('agreed') ? null : await kept<string>('secret'); return saved ? fromText(saved) : null; });
    if (!connected) begin(port, met);
  } catch (error) {
    if (error instanceof No && error.code === 'not_paired' && port === state.port) await disconnect();
  }
  return connected;
}
function connect(port: number): Promise<boolean> {
  const now = attempts.get(port) ?? attempt(port).finally(() => attempts.delete(port));
  attempts.set(port, now);
  return now;
}

function begin(port: number, session: { id: string; secret: Secret }) {
  const mine = talk = {};
  connected = true;
  state.port = port;
  void save();
  // Wakes the worker up again if the browser stops it while Zephorget is open.
  void chrome.alarms.create('connect', { periodInMinutes: 0.5 });
  void converse(port, session, () => talk === mine).catch(() => {}).then(async () => {
    if (talk !== mine) return;
    connected = false;
    // A dropped connection is tried again at once. If Zephorget is gone, its page says hello next time.
    await sleep(300);
    if (talk === mine && !await connect(port) && talk === mine) { state.port = null; await save(); await chrome.alarms.clear('connect'); }
  });
}

/** One question at a time: hand in the last result, get the next command. */
async function converse(port: number, session: { id: string; secret: Secret }, current: () => boolean) {
  let said: Partial<FromExtension> = { hello: { version: chrome.runtime.getManifest().version, sites: Object.keys(SITES), last: state.last } };
  for (let n = 1; current(); n++) {
    const tabs = Object.entries(state.tabs).map(([tab, t]) => ({ tab: Number(tab), broker: t.broker }));
    // Zephorget takes no more than 100 KB at once, and would hang up on us.
    if (said.result && new TextEncoder().encode(JSON.stringify(JSON.stringify(said))).length > 90_000) said.result = { id: said.result.id, code: 'too_long', message: `The answer from this page was too long to pass on, ${UNSURE}` };
    const body = JSON.stringify({ ...said, tabs } satisfies FromExtension);
    const reply = await post(port, 'turn', { session: session.id, n, body, mac: toText(await mix(session.secret, ['extension', n, body])) }) as unknown as Envelope;
    if (reply.n !== n || !await fits(session.secret, ['dashboard', n, reply.body], reply.mac) || !current()) return;
    const { command, company: name } = JSON.parse(reply.body) as FromDashboard;
    if (name !== company) { company = name; await chrome.storage.local.set({ company }); }
    said = {};
    if (command) { state.last = command.id; await save(); }
    if (command) said.result = await perform(command.command).then((answer) => ({ id: command.id, answer }), (error: unknown) => ({ id: command.id, ...(error instanceof No ? { code: error.code, message: error.message } : { code: 'browser_error', message: `The browser couldn’t finish that, ${UNSURE}` }) }));
    await save(); // Also tells the browser that the worker is still busy.
    // Forget first and then say so, so that it's true.
    if (command?.command.do === 'forget') { await disconnect(); await post(port, 'turn', await sign(session, n + 1, said)).catch(() => {}); return; }
  }
}
async function sign({ id, secret }: { id: string; secret: Secret }, n: number, said: Partial<FromExtension>) {
  const body = JSON.stringify({ ...said, tabs: [] } satisfies FromExtension);
  return { session: id, n, body, mac: toText(await mix(secret, ['extension', n, body])) };
}

async function closeTabs(which: (number: number) => boolean = () => true) {
  for (const [number, t] of Object.entries(state.tabs)) {
    if (!which(Number(number))) continue;
    delete state.tabs[number];
    if (!t.from_user) await chrome.tabs.remove(t.id).catch(() => {}); // A page the person opened is theirs to close.
  }
}
/** Forgets the pairing, and closes the agent's tabs with it. */
async function disconnect() {
  talk = null; connected = false; company = '';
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
async function inPage(tab: Own, ask: Ask): Promise<PageAnswer> {
  const domains = site(tab.broker).domains, where = { target: { tabId: tab.id }, injectImmediately: true };
  const { url } = await chrome.tabs.get(tab.id).catch(() => { throw new No('unknown_tab', 'That tab was closed.'); });
  // The browser only tells us addresses of sites on our list, so an unknown one is never allowed.
  if (!url || !hostAllowed(url, domains)) throw new No('left_site', LEFT);
  const work = (async () => {
    await chrome.scripting.executeScript({ ...where, files: ['page.js'] });
    return (await chrome.scripting.executeScript({ ...where, func: (q: Request) => globalThis.zephorgetPage?.(q), args: [{ ...ask, domains }] }))[0]?.result;
  })();
  const answer = await Promise.race([work, sleep(8000).then(() => { throw new No('page_stuck', `The page isn’t answering, ${UNSURE} It may be showing a message that only the user can close.`); })]);
  if (!answer) throw new No('page_changed', `The page changed in the middle of that, ${UNSURE}`);
  if (answer.code) throw new No(answer.code, answer.message ?? '');
  return answer;
}

/** Waits until the page has loaded and stopped changing, or long enough. */
async function settle(tab: Own, ms = 12_000) {
  const until = Date.now() + ms;
  let last = '', quiet = 0, loaded = 0;
  await sleep(300);
  while (Date.now() < until) {
    const now = await chrome.tabs.get(tab.id).catch(() => { throw new No('unknown_tab', 'That tab was closed.'); });
    const complete = now.status === 'complete' && !now.pendingUrl;
    if (complete && (!now.url || !hostAllowed(now.url, site(tab.broker).domains))) throw new No('left_site', LEFT);
    const { stamp = '', ready = 'loading' } = await inPage(tab, { do: 'changes' }).catch((): Partial<PageAnswer> => ({}));
    if (complete) loaded ||= Date.now();
    quiet = stamp && stamp === last ? quiet + 1 : 0;
    last = stamp;
    // Some pages never stop loading ads, and some never stop moving. A finished page in a loading tab is the old one, about to be replaced.
    if (quiet >= (complete && ready !== 'loading' ? 2 : ready === 'interactive' ? 12 : Infinity)) return;
    if (loaded && Date.now() - loaded > 4000) return;
    await sleep(200);
  }
}

async function page(number: number, extra: { part?: number; found?: boolean; problems?: string[] } = {}): Promise<Answer> {
  const tab = own(number);
  const read = () => inPage(tab, { do: 'read', next: tab.next, part: extra.part ?? 1 });
  const p = await read().catch(async (error: unknown) => {
    if (error instanceof No && error.code !== 'page_changed') throw error;
    // The page moved on while it was being read. Reading is harmless, so once more.
    await settle(tab, 5000);
    return read().catch((e: unknown) => { throw e instanceof No ? e : new No('page_failed', 'The page didn’t load. The site may be down, or it may be blocking the browser.'); });
  });
  tab.next = p.next!;
  await save();
  if (p.stopped) throw new No('wrong_site', 'The page tried to send a form to another website, so that was stopped.');
  const { found, problems } = extra;
  return { page: { tab: number, url: p.url, title: p.title!, text: p.text!, part: p.part!, parts: p.parts!, robot: p.robot!, faded: !!p.faded, ...(found !== undefined && { found }), ...(problems?.length && { problems }) } satisfies PageInfo };
}

async function perform(c: Command): Promise<Answer> {
  if (c.do === 'open') {
    const { domains, name } = site(c.broker);
    if (!hostAllowed(c.url, domains)) throw new No('wrong_site', `The browser extension doesn’t know that address as ${name}’s own site, so it wasn’t opened.`);
    // People can turn a site off for an extension in their browser's settings. Sites added later are asked for by a click in our own page.
    if (!await chrome.permissions.contains({ origins: domains.map((d) => `https://*.${d}/*`) })) throw new No('site_off', `The user’s browser doesn’t let the Zephorget extension use ${name}. They can allow it in the extension’s settings, under site access.`);
    let number = c.tab;
    if (number !== undefined) {
      const tab = own(number);
      tab.broker = c.broker;
      await save();
      await chrome.tabs.update(tab.id, { url: c.url });
    } else {
      if (Object.keys(state.tabs).length >= MAX_TABS) throw new No('too_many_tabs', `You already have ${MAX_TABS} tabs open. Close some with browser_close, or open the page in one of them.`);
      number = state.nextTab++;
      const { id } = await chrome.tabs.create({ url: c.url, active: false });
      state.tabs[number] = { id: id!, broker: c.broker, next: 1, from_user: false };
    }
    state.broker = c.broker;
    await save();
    await settle(own(number));
    return page(number);
  }
  if (c.do === 'tabs') {
    const tabs = await Promise.all(Object.entries(state.tabs).map(async ([number, t]): Promise<TabInfo | null> => {
      const now = await chrome.tabs.get(t.id).catch(() => null);
      return now && { tab: Number(number), broker: t.broker, from_user: t.from_user, ...(now.url && hostAllowed(now.url, site(t.broker).domains) && { url: now.url.slice(0, 500), title: now.title?.slice(0, 200) }) };
    }));
    return { tabs: tabs.filter((t) => t !== null) };
  }
  if (c.do === 'close' || c.do === 'forget') {
    await closeTabs((number) => c.do === 'forget' || c.tab === undefined || c.tab === number);
    await save();
    return { done: true };
  }
  const tab = own(c.tab);
  state.broker = tab.broker;
  switch (c.do) {
    case 'read': return page(c.tab, { part: c.part });
    case 'fill': return fill(tab, c.values);
    case 'press': {
      const { problems } = await inPage(tab, { do: 'press', control: c.control });
      await settle(tab);
      return page(c.tab, { problems });
    }
    case 'back': {
      await inPage(tab, { do: 'back' });
      await settle(tab);
      return page(c.tab);
    }
    case 'wait': {
      const until = Date.now() + Math.min(c.seconds * 1000, PAGE_MS - 10_000);
      const look = () => inPage(tab, c.text ? { do: 'has', text: c.text } : { do: 'changes' }).catch((e: unknown) => { if (e instanceof No && ['left_site', 'unknown_tab'].includes(e.code)) throw e; return null; });
      const first = (await look())?.stamp;
      let found = false;
      while (!found && Date.now() < until) {
        const now = await look();
        found = c.text ? !!now?.has : !!now && now.stamp !== first;
        if (!found) await sleep(300);
      }
      if (found) await settle(tab, 4000);
      return page(c.tab, c.text ? { found } : {});
    }
  }
}

async function fill(tab: Own, values: Entry[]): Promise<Answer> {
  const { filled = [], url } = await inPage(tab, { do: 'fill', values });
  await sleep(200);
  const wrong = new Map(filled.filter((f) => !f.ok).map((f) => [f.control, f]));
  const after = await inPage(tab, { do: 'holds', values: values.filter((v) => !wrong.has(v.control)) });
  const now = new Map<number, Filled>(after.filled!.map((f) => [f.control, f]));
  return { url, filled: filled.map((f) => wrong.get(f.control) ?? now.get(f.control)!) };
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
  await save();
}

async function pair(code: string) {
  if (!await kept('agreed')) throw new No('', 'Read and agree to the first step before connecting.');
  const read = readCode(code);
  if (!read) throw new No('', 'That doesn’t look like a code from Zephorget. Copy it again.');
  const met = await meet(read.port, 'pair', async () => read.secret).catch((error: unknown) => { throw error instanceof No ? error : new No('', 'Zephorget didn’t answer. Is it still open? Get a new code and try again.'); });
  await disconnect();
  await chrome.storage.local.set({ secret: toText(met.pairing) });
  begin(read.port, met);
}

const status = async (): Promise<Status> => ({ agreed: !!await kept('agreed'), paired: !!await kept('secret'), connected, company: company || (await kept<string>('company') ?? ''), broker: state.broker && SITES[state.broker] ? SITES[state.broker]!.name : null });

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // Only our own pages. Scripts inside websites come with the website's address instead.
  if (sender.id !== chrome.runtime.id || sender.origin !== new URL(chrome.runtime.getURL('')).origin) return;
  const m = message as FromPage;
  void (async (): Promise<ToPage> => {
    await started;
    try {
      if (m.do === 'agree') await chrome.storage.local.set({ agreed: new Date().toISOString() });
      if (m.do === 'pair') await pair(m.code);
      if (m.do === 'disconnect') { await disconnect(); await chrome.storage.local.remove('agreed'); }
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
  if (port) void started.then(() => connect(Number(port)));
});

const wake = () => void started.then(() => { if (state.port && !connected) void connect(state.port).then((ok) => { if (!ok) void chrome.alarms.clear('connect'); }); });
chrome.alarms.onAlarm.addListener(wake);
chrome.tabs.onRemoved.addListener((id) => void started.then(() => forgetTab(id)));
chrome.tabs.onReplaced.addListener((added, removed) => void started.then(() => { for (const t of Object.values(state.tabs)) if (t.id === removed) t.id = added; return save(); }));
function forgetTab(id: number) {
  for (const [number, t] of Object.entries(state.tabs)) if (t.id === id) delete state.tabs[number];
  return save();
}
wake();
