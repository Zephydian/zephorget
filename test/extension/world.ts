/** A made-up site, the real dashboard, the real extension in a real browser, and the real MCP server. Nothing leaves this computer. */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { chromium, type Page } from 'playwright-core';
import { buildExtension } from '../../scripts/build-extension.ts';
import { EXTENSION_ID } from '../../src/browser/protocol.ts';
import type { AgentSetup, Driver } from '../../src/chat/driver.ts';
import { Owner } from '../../src/core/owner.ts';
import { openStore, setUp } from '../../src/core/store.ts';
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

export async function startWorld({ headless = true, ...options }: SiteOptions & { headless?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'zephorget-extension-')), data = join(dir, 'data');
  const file = (name: string) => join(dir, name);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', file('key.pem'), '-out', file('cert.pem'), '-days', '2', '-subj', '/CN=peoplespotter.test'], { stdio: 'ignore' });
  const pages = await formPages();
  const site = await startSite({ ...options, more: pages.more, at: { host: 'www.peoplespotter.test', key: readFileSync(file('key.pem'), 'utf8'), cert: readFileSync(file('cert.pem'), 'utf8') } });
  const { recipe } = site, recipes = new Map([[recipe.id, recipe], ['newcomer', { ...recipe, id: 'newcomer', name: 'Newcomer', allowed_domains: ['newcomer.test'], search_url: 'https://newcomer.test/', optout_url: 'https://newcomer.test/' }]]);
  await buildExtension([recipe], file('extension')); // Built before "Newcomer" was added.
  const keychain = fileKeychain(data);
  await setUp(data, keychain);
  const store = await openStore(data, keychain);
  new Owner(store, recipes).saveProfile(PERSON);

  let setup: AgentSetup | null = null;
  const driver: Driver = { info: { name: 'Robin', app: 'Robin CLI', company: 'Example Inc', install: '', sign_in: '' }, start: (given, on) => { setup = given; return { send: () => on.state('idle'), stop() {} }; } };
  const dashboard = await startDashboard({ dir: data, keychain, recipes, idleMs: 30 * 60_000, ownBrowser: true, chat: { driver }, reminders: new Reminders(data, { agentsDir: file('LaunchAgents'), run: async () => {}, platform: 'darwin' }) });
  const flags = [`--disable-extensions-except=${file('extension')}`, `--load-extension=${file('extension')}`, `--host-resolver-rules=MAP * 127.0.0.1:${site.port}, EXCLUDE 127.0.0.1`, '--ignore-certificate-errors'];
  const context = await chromium.launchPersistentContext(file('profile'), { executablePath: testBrowser(), headless, viewport: null, reducedMotion: 'reduce', ignoreDefaultArgs: ['--disable-popup-blocking'], args: flags });
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(dashboard.url);

  const clients: Client[] = [];
  /** Starts the MCP server the way the chat told its agent to, except for the keychain. */
  async function agent(env: Record<string, string> = setup?.mcp.env ?? {}) {
    const client = new Client({ name: 'scripted agent', version: '0' });
    clients.push(client);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['--disable-warning=ExperimentalWarning', fileURLToPath(new URL('../live/mcp.ts', import.meta.url))], env: { PATH: process.env.PATH!, LIVE_DIR: data, LIVE_RECIPE: JSON.stringify(recipe), ...env } }));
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
  const line = [...text.matchAll(/\[(\d+)\] \w+ "([^"]*)"/g)].find((m) => m[2]!.startsWith(name));
  if (!line) throw new Error(`No control called ${name} in:\n${text}`);
  return Number(line[1]);
}
