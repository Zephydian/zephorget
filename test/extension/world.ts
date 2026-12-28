/** A made-up site, the real dashboard, the real extension in a real browser, and the real MCP server. Nothing leaves this computer. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { chromium, type Page } from 'playwright-core';
import { buildExtension } from '../../scripts/build-extension.ts';
import { EXTENSION_ID } from '../../src/browser/protocol.ts';
import type { AgentSetup, Driver, McpCommand } from '../../src/chat/driver.ts';
import { Owner } from '../../src/core/owner.ts';
import { openStore, setUp, type Clock } from '../../src/core/store.ts';
import { Reminders } from '../../src/remind/schedule.ts';
import { startDashboard } from '../../src/web/server.ts';
import { fileKeychain, PERSON } from '../helpers/fixtures.ts';
import { startSite, type SiteOptions } from '../live/site.ts';
import { formPages } from './forms.ts';

/** Chrome itself ignores --load-extension, so this needs the Chromium that Playwright downloads. */
export function testBrowser(): string {
  const folder = join(homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
  const inside = ['chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-linux/chrome', 'chrome-linux64/chrome'];
  const cached = existsSync(folder) ? readdirSync(folder).filter((f) => /^chromium-\d+$/.test(f)).sort().reverse().flatMap((f) => inside.map((i) => join(folder, f, i))) : [];
  const found = [process.env.TEST_EXTENSION_BROWSER, chromium.executablePath(), ...cached].find((p) => p && existsSync(p));
  if (!found) throw new Error('The extension test needs a Chromium that can load extensions. Run: npx playwright-core install chromium --no-shell');
  return found;
}

export async function startWorld({ headless = true, clock, agent: real, ...options }: SiteOptions & { headless?: boolean; clock?: Clock; /** A real agent for the chat, instead of one that does nothing. */ agent?: Driver } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'zephorget-extension-')), data = join(dir, 'data');
  const file = (name: string) => join(dir, name);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', file('key.pem'), '-out', file('cert.pem'), '-days', '2', '-subj', '/CN=peoplespotter.test'], { stdio: 'ignore' });
  const pages = await formPages();
  const site = await startSite({ ...options, more: (req, res) => !!options.more?.(req, res) || pages.more(req, res), at: { host: 'www.peoplespotter.test', key: readFileSync(file('key.pem'), 'utf8'), cert: readFileSync(file('cert.pem'), 'utf8') } });
  const { recipe } = site, recipes = new Map([[recipe.id, recipe], ['newcomer', { ...recipe, id: 'newcomer', name: 'Newcomer', allowed_domains: ['newcomer.test'], search_url: 'https://newcomer.test/', optout_url: 'https://newcomer.test/' }]]);
  await buildExtension([recipe], file('extension')); // Built before "Newcomer" was added.
  const keychain = fileKeychain(data);
  await setUp(data, keychain);
  const store = await openStore(data, keychain, clock);
  new Owner(store, recipes).saveProfile(PERSON);

  let setup: AgentSetup | null = null;
  /** The MCP server the way the chat starts it, except for the keychain and the list of sites. */
  const testServer = (env: Record<string, string> = {}): Required<McpCommand> => ({ command: process.execPath, args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../live/mcp.ts', import.meta.url))], env: { PATH: process.env.PATH!, LIVE_DIR: data, LIVE_RECIPE: JSON.stringify(recipe), ...(clock && { LIVE_DAYS: String(Math.round((clock().getTime() - Date.now()) / 86_400_000)) }), ...env } });
  const driver: Driver = { info: { name: 'Robin', app: 'Robin CLI', company: 'Example Inc', install: '', sign_in: '' }, start: (given, on) => { setup = given; if (real) return real.start({ ...given, mcp: testServer(given.mcp.env) }, on); return { send: () => on.state('idle'), stop() {} }; } };
  const dashboard = await startDashboard({ dir: data, keychain, recipes, clock, idleMs: 30 * 60_000, ownBrowser: true, chat: { driver }, reminders: new Reminders(data, { agentsDir: file('LaunchAgents'), run: async () => {}, platform: 'darwin' }) });
  const flags = [`--disable-extensions-except=${file('extension')}`, `--load-extension=${file('extension')}`, `--host-resolver-rules=MAP * 127.0.0.1:${site.port}, EXCLUDE 127.0.0.1`, '--ignore-certificate-errors'];
  const context = await chromium.launchPersistentContext(file('profile'), { executablePath: testBrowser(), headless, viewport: null, reducedMotion: 'reduce', ignoreDefaultArgs: ['--disable-popup-blocking'], args: flags });
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(dashboard.url);

  const clients: Client[] = [];
  async function agent(env: Record<string, string> = setup?.mcp.env ?? {}) {
    const client = new Client({ name: 'scripted agent', version: '0' });
    clients.push(client);
    await client.connect(new StdioClientTransport(testServer(env)));
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]!.text;
      return { error: result.isError === true, text, data: JSON.parse(text) };
    };
    return { client, call };
  }
  return {
    dir, data, site, pages, recipes, store, dashboard, context, page, agent, keychain, extension: (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`,
    setup: () => setup,
    door: () => ({ ZEPHORGET_BROWSER: join(data, `browser-${dashboard.port}.json`) }),
    /** The same browser again, with nobody attached to it. Playwright keeps workers awake and makes every tab look like it's in front. */
    async alone() {
      await context.close();
      const child = spawn(testBrowser(), ['--headless=new', `--user-data-dir=${file('profile')}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--password-store=basic', ...flags, dashboard.url], { stdio: 'ignore' });
      const closed = new Promise((r) => child.on('close', r));
      return async () => { child.kill(); await closed; };
    },
    async close() {
      await Promise.all(clients.map((c) => c.close().catch(() => {})));
      await dashboard.close(); await context.close(); store.close(); site.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
export type World = Awaited<ReturnType<typeof startWorld>>;

/** What the person does once: read, agree, copy the code from Settings and paste it. */
export async function pairByHand({ page, context, extension }: World): Promise<Page> {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Get a code' }).click();
  const code = await page.getByLabel('Code for the browser extension').inputValue();
  const own = await context.newPage();
  await own.goto(extension('connect.html'));
  await own.getByRole('button', { name: 'I agree' }).click();
  await own.getByLabel('Code from Zephorget').fill(code);
  await own.getByRole('button', { name: 'Connect', exact: true }).click();
  await own.getByRole('heading', { name: 'Connected to Zephorget' }).waitFor();
  return own;
}
/** The number of a control, by its name, from the page as the agent got it. */
export function numberOf(text: string, name: string): number {
  const line = [...text.matchAll(/\[(\d+)\]? \w+ "([^"]*)"/g)].find((m) => m[2]!.startsWith(name));
  if (!line) throw new Error(`No control called ${name} in:\n${text}`);
  return Number(line[1]);
}
export const HOME = 'https://www.peoplespotter.test';
export type Call = Awaited<ReturnType<World['agent']>>['call'];

/** Paired, with a chat that has started, so the agent was told how to reach the browser. */
export async function ready(t: TestContext, options: SiteOptions = {}) {
  const w = await startWorld(options);
  t.after(() => w.close());
  const own = await pairByHand(w);
  await w.page.evaluate(`fetch('/api/chat', { method: 'POST', headers: { Authorization: 'Bearer ' + sessionStorage.getItem('token') }, body: '{"text":"Go"}' })`);
  while (!w.setup()) await sleep(20);
  return { ...w, own };
}
/** Stops the extension's worker, as the browser may do at any time. */
export async function stopWorker({ context, page }: World) {
  const worker = context.serviceWorkers()[0]!;
  await worker.evaluate(() => { (globalThis as { old?: boolean }).old = true; });
  const cdp = await context.newCDPSession(page);
  const { targetInfos } = await cdp.send('Target.getTargets');
  await cdp.send('Target.closeTarget', { targetId: targetInfos.find((i) => i.type === 'service_worker')!.targetId });
  return async () => { for (const w of context.serviceWorkers()) if (await w.evaluate(() => !(globalThis as { old?: boolean }).old).catch(() => false)) return true; return false; };
}
export const fill = async (call: Call, tab: number, text: string, values: Record<string, string | boolean>) => {
  const r = await call('browser_fill', { tab, values: Object.entries(values).map(([name, value]) => ({ control: numberOf(text, name), value })) });
  assert.ok(!r.error, r.text);
  assert.ok(r.data.filled.every((f: { ok: boolean }) => f.ok), r.text);
  return r.data.filled as { label: string; holds: string | boolean }[];
};
export const press = (call: Call, tab: number, text: string, name: string) => call('browser_press', { tab, control: numberOf(text, name) });
export const approve = async (page: Page) => {
  await page.getByRole('navigation').getByRole('link', { name: 'Review' }).click();
  await page.getByRole('button', { name: /^Approve 1 opt-out/ }).click();
  await page.getByText('One opt-out is approved').waitFor();
};

/** Agreed already, so only the code is left. */
export async function pairAgain({ page, context, extension }: World) {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Get a code' }).click();
  const code = await page.getByLabel('Code for the browser extension').inputValue();
  const own = await context.newPage();
  await own.goto(extension('connect.html'));
  await own.getByLabel('Code from Zephorget').fill(code);
  await own.getByRole('button', { name: 'Connect', exact: true }).click();
  return own;
}

export type Reply = { text: string; error: boolean; data: any };
export const code = (r: Reply) => (r.error ? JSON.parse(r.text).refused as string : 'done');
/** One agent and one tab, opened on a page of the made-up site. */
export async function start(t: TestContext, options: SiteOptions = {}) {
  const w = await ready(t, options), { call } = await w.agent();
  let tab: number | undefined;
  return {
    w, call,
    async open(path: string) { const { data } = await call('browser_open', { broker_id: 'peoplespotter', url: `${HOME}${path}`, ...(tab && { tab }) }); tab = data.tab as number; return data as { tab: number; page_text: string; title: string; url: string }; },
    async read() { return (await call('browser_read', { tab: tab! })).data.page_text as string; },
    /** The page changes by itself, as the site's own script would do it. */
    change: (path: string, script: string) => w.context.pages().find((p) => new URL(p.url()).pathname === path)!.evaluate(script),
  };
}
