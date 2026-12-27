/** One paired browser with a made-up Gmail, a listing that waits for its email, and what the person does to turn this on. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { EXTENSION_ID } from '../../src/browser/protocol.ts';
import { Agent } from '../../src/core/agent.ts';
import { Owner } from '../../src/core/owner.ts';
import { PERSON } from '../helpers/fixtures.ts';
import { fakeGmail, type Mail } from './gmail.ts';
import { HOME, ready, type Reply, type World } from './world.ts';

export const SITE = 'www.peoplespotter.test', TRACKER = 'click.tracker.test', GOOGLE = 'https://mail.google.com/*';
export const SECRETS = ['Your test results are ready', 'clinic@private.test', 'private.test', 'Aunt', 'aunt@family.test', 'Dinner on Sunday', PERSON.email];

/** Waits for the state itself, because a slow computer takes longer for every step. */
export async function until(is: () => unknown, what: string, ms = 60_000) { for (const end = Date.now() + ms; !await is();) { assert.ok(Date.now() < end, `still not: ${what}`); await sleep(100); } }
/** Runs in the extension's worker, the newest one if the browser stopped another. */
export const inWorker = <T>({ context }: Pick<World, 'context'>, script: string) => context.serviceWorkers().at(-1)!.evaluate(script) as Promise<T>;
/** What the extension has saved, by name. */
export const saved = (w: Pick<World, 'context'>) => inWorker<string[]>(w, 'chrome.storage.local.get().then((all) => Object.keys(all).sort())').catch(() => ['no worker']);
export const mayUseGmail = (w: Pick<World, 'context'>) => inWorker<boolean>(w, `chrome.permissions.contains({ origins: ['${GOOGLE}'] })`);

/** What the person does on the extension's page. A test can't press the browser's own question, so that part is allowed beforehand. */
export async function turnOn({ context, extension }: World) {
  const settings = await context.newPage(), own = await context.newPage();
  await settings.goto('chrome://extensions/');
  const set = (what: 'add' | 'remove') => settings.evaluate(`chrome.developerPrivate.${what}HostPermission('${EXTENSION_ID}', '${GOOGLE}')`);
  await own.goto(extension('emails.html'));
  await own.getByText('It’s off.').waitFor();
  await set('add');
  await own.getByRole('button', { name: 'Turn on for Gmail' }).click();
  await own.getByText('It’s on.').waitFor();
  return { own, /** In the browser's own settings, as the person could. */ withdraw: () => set('remove'), allow: () => set('add') };
}

export async function mailWorld(t: TestContext) {
  const gmail = fakeGmail([PERSON.email, 'someone.else@example.com']);
  const w = await ready(t, { more: gmail.more }), { call } = await w.agent(), agent = new Agent(w.store, w.recipes), owner = new Owner(w.store, w.recipes);
  const answers: string[] = [];
  const id = agent.recordSearch('peoplespotter', 'listed', [{ shown: 'Quillon Testerby, 55', reason: 'Same', match: 'strong' }])[0]!.listing_id;
  const get = async (): Promise<Reply> => { const r = await call('get_confirmation_email', { listing_id: id }); answers.push(r.text); return r; };
  const mailTabs = () => w.context.pages().filter((p) => /google\.com/.test(p.url())).length;
  const began = Date.now();
  const genuine = (more: Partial<Mail> = {}): Mail => ({ name: 'PeopleSpotter', from: `noreply@${SITE}`, at: Date.now() + 5000, signed: SITE, mailed: SITE, subject: 'Finish your request', html: `<p>Hello, use this link.</p><a href="${HOME}/opt-out/finish?ticket=t1">Finish my request</a>`, ...more });
  const others = () => { gmail.put({ name: 'Clinic', from: 'clinic@private.test', at: Date.now() + 9000, subject: 'Your test results are ready' }); gmail.put({ name: `Aunt ${SITE}`, from: 'aunt@family.test', at: Date.now() + 9000, subject: 'Dinner on Sunday' }); };
  const fresh = (...mails: Mail[]) => { gmail.empty(); others(); return mails.map((m) => gmail.put(m)); };

  /** The request is sent, and its email is expected. */
  const wait = () => { owner.approve([id]); agent.getStepDetails(id, 'request'); agent.recordSubmission(id, 'waiting_for_email', 'Sent'); };
  /** Nothing about the mailbox in answers, activity, storage or files. */
  const noLeaks = async () => {
    for (const text of answers) for (const secret of SECRETS) assert.ok(!text.includes(secret), `${secret} in ${text}`);
    const kept = await w.context.serviceWorkers()[0]!.evaluate(async () => { const { storage } = (globalThis as unknown as { chrome: { storage: Record<'local' | 'session', { get(): Promise<object> }> } }).chrome; return JSON.stringify([await storage.local.get(), await storage.session.get()]); });
    const files = readdirSync(w.data, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), 'latin1')).join('\n');
    const chat = await w.page.evaluate(`fetch('/api/chat', { headers: { Authorization: 'Bearer ' + sessionStorage.getItem('token') } }).then((r) => r.text())`) as string;
    for (const secret of [...SECRETS, `noreply@${SITE}`, 'ticket=t1', 'use this link', 'evil.test']) for (const [where, text] of Object.entries({ kept, files, chat })) assert.ok(!text.includes(secret), `${secret} in ${where}`);
  };
  return { w, gmail, call, agent, owner, answers, id, get, mailTabs, began, genuine, fresh, wait, noLeaks };
}
