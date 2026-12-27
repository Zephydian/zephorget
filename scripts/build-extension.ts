/** Builds Zephorget's browser extension: the sites it may use come from the recipes, and are fixed here. */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { EXTENSION_KEY, type SiteInfo } from '../src/browser/protocol.ts';
import { loadRecipes, type Recipe } from '../src/core/recipe.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

/**
 * Sites an installed extension doesn't have yet would switch it off until the person agrees again, so sites added after the first
 * release go here by id. The extension's own page can then ask for them with a click. Webmail would go in the same list of the manifest.
 */
const LATER: string[] = [];
const addresses = (sites: SiteInfo[]) => [...new Set(sites.flatMap((s) => s.domains))].sort().map((d) => `https://*.${d}/*`);

export function manifest(sites: Record<string, SiteInfo>, version: string) {
  const later = addresses(LATER.flatMap((id) => sites[id] ?? []));
  return {
    manifest_version: 3, name: 'Zephorget', version, description: 'Lets your own AI agent find and remove your listings on people-search sites, with your approval.',
    key: EXTENSION_KEY, minimum_chrome_version: '120', icons: { 128: 'icon.png' },
    permissions: ['scripting', 'storage', 'alarms'],
    // The last one is Zephorget itself, on this computer.
    host_permissions: [...addresses(Object.entries(sites).filter(([id]) => !LATER.includes(id)).map(([, s]) => s)), 'http://127.0.0.1/*'],
    ...(later.length && { optional_host_permissions: later }),
    background: { service_worker: 'worker.js' },
    action: { default_popup: 'popup.html', default_title: 'Zephorget' }, options_ui: { page: 'connect.html', open_in_tab: true },
    // Zephorget's page may say that it's open. See onMessageExternal in worker.ts for how little that does.
    externally_connectable: { matches: ['http://127.0.0.1/*'] },
    content_security_policy: { extension_pages: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src http://127.0.0.1:*; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
  };
}

export const sitesFrom = (recipes: Iterable<Recipe>): Record<string, SiteInfo> => Object.fromEntries([...recipes].filter((r) => r.tier === 'agent').map((r) => [r.id, { name: r.name, domains: r.allowed_domains }]));

export async function buildExtension(recipes: Iterable<Recipe>, out: string) {
  const sites = sitesFrom(recipes);
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await build({ entryPoints: ['worker', 'page', 'pages'].map((f) => join(root, `src/extension/${f}.ts`)), bundle: true, format: 'iife', target: 'chrome120', outdir: out, define: { SITES: JSON.stringify(sites) }, logLevel: 'warning' });
  for (const file of ['connect.html', 'popup.html', 'pages.css']) cpSync(join(root, 'src/extension', file), join(out, file));
  cpSync(join(root, '.claude-plugin/icon.png'), join(out, 'icon.png'));
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest(sites, version), null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildExtension(loadRecipes(join(root, 'brokers')).values(), join(root, 'dist/extension'));
