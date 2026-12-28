/** Builds Zephorget's browser extension: the sites it may use come from the recipes, and are fixed here. */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { EXTENSION_KEY, MAIL_PERMISSION, type SiteInfo } from '../src/browser/protocol.ts';
import { loadRecipes, type Recipe } from '../src/core/recipe.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

/**
 * Sites an installed extension doesn't have yet would switch it off until the person agrees again, so sites added after the first
 * release go here by id. The extension's own page can then ask for them with a click.
 */
const LATER: string[] = [];
const addresses = (sites: SiteInfo[]) => [...new Set(sites.flatMap((s) => s.domains))].sort().map((d) => `https://*.${d}/*`);

export function manifest(sites: Record<string, SiteInfo>, version: string) {
  const later = addresses(LATER.flatMap((id) => sites[id] ?? []));
  return {
    manifest_version: 3, name: 'Zephorget', version, description: 'Lets your own AI agent find and remove your listings on people-search sites, with your approval.',
    key: EXTENSION_KEY, minimum_chrome_version: '120', icons: { 128: 'icon.png' },
    // The groups are for marking the agent's tabs. Chrome shows no extra warning for any of these.
    permissions: ['scripting', 'storage', 'alarms', 'tabGroups'],
    // The last one is Zephorget itself, on this computer.
    host_permissions: [...addresses(Object.entries(sites).filter(([id]) => !LATER.includes(id)).map(([, s]) => s)), 'http://127.0.0.1/*'],
    // Mail is off until the person turns it on, on the extension's own page.
    optional_host_permissions: [...later, MAIL_PERMISSION],
    background: { service_worker: 'worker.js' },
    action: { default_popup: 'popup.html', default_title: 'Zephorget' }, options_ui: { page: 'connect.html', open_in_tab: true },
    // Zephorget's page may say that it's open. See onMessageExternal in worker.ts for how little that does.
    externally_connectable: { matches: ['http://127.0.0.1/*'] },
    content_security_policy: { extension_pages: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src http://127.0.0.1:*; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" },
  };
}

/** Places that many people or companies share. The extension would be let into all of it, such as someone's mail. */
const SHARED = [
  'google.com', 'gmail.com', 'googleapis.com', 'googleusercontent.com', 'withgoogle.com', 'forms.gle', 'youtube.com', 'blogspot.com', 'web.app', 'firebaseapp.com', 'appspot.com', 'run.app',
  'microsoft.com', 'microsoftonline.com', 'live.com', 'outlook.com', 'office.com', 'office365.com', 'sharepoint.com', 'azurewebsites.net', 'windows.net', 'azureedge.net', 'bing.com',
  'apple.com', 'icloud.com', 'yahoo.com', 'aol.com', 'proton.me', 'protonmail.com', 'zoho.com', 'gmx.com', 'mail.com', 'fastmail.com',
  'facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'linkedin.com', 'reddit.com', 'tiktok.com', 'amazon.com', 'paypal.com', 'stripe.com',
  'amazonaws.com', 'cloudfront.net', 'cloudflare.com', 'workers.dev', 'pages.dev', 'github.com', 'github.io', 'gitlab.io', 'netlify.app', 'vercel.app', 'herokuapp.com', 'onrender.com', 'fly.dev',
  'wordpress.com', 'wixsite.com', 'squarespace.com', 'weebly.com', 'myshopify.com', 'notion.site', 'zendesk.com', 'freshdesk.com', 'hubspot.com', 'hsforms.com', 'salesforce.com', 'force.com', 'atlassian.net',
  // Mail that companies let others send for them, and mailboxes anyone can have: a note about them says nothing about the site.
  'sendgrid.net', 'sendgrid.com', 'mailgun.org', 'mailgun.net', 'mailgun.com', 'amazonses.com', 'mandrillapp.com', 'mailchimp.com', 'mailchimpapp.net', 'mcsv.net', 'mcdlv.net', 'rsgsv.net', 'sparkpostmail.com', 'sparkpost.com', 'postmarkapp.com', 'mtasv.net', 'mailjet.com', 'mjt.lu',
  'sendinblue.com', 'brevo.com', 'brevosend.com', 'constantcontact.com', 'ccsend.com', 'klaviyo.com', 'klaviyomail.com', 'exacttarget.com', 'mktomail.com', 'mktdns.com', 'createsend.com', 'cmail19.com', 'cmail20.com', 'customer.io', 'customeriomail.com', 'intercom.io', 'intercom-mail.com', 'hubspotemail.net', 'hubspotstarter.net',
  'helpscout.net', 'freshemail.io', 'freshdesk.io', 'mailerlite.com', 'mlsend.com', 'elasticemail.com', 'smtp2go.com', 'socketlabs.com', 'resend.dev', 'resend.com', 'pphosted.com', 'mimecast.com', 'messagelabs.com', 'onmicrosoft.com', 'googlegroups.com', 'gmx.net', 'gmx.de', 'web.de',
  'googlemail.com', 'hotmail.com', 'msn.com', 'ymail.com', 'rocketmail.com', 'me.com', 'mac.com', 'pm.me', 'tutanota.com', 'yandex.com', 'yandex.ru', 'mail.ru', 'qq.com', '163.com', 'hey.com',
  'onetrust.com', 'trustarc.com', 'typeform.com', 'jotform.com', 'formstack.com', 'surveymonkey.com', 'wufoo.com', 'airtable.com', 'dropbox.com', 'docusign.net', 'docusign.com',
];
/** Sites whose opt-out form is on such a shared place. The extension leaves them alone until it can be let into only their form. */
export const LEFT_OUT = ['claritas', 'liveramp'];
export function sitesFrom(recipes: Iterable<Recipe>): Record<string, SiteInfo> {
  const sites = [...recipes].filter((r) => r.tier === 'agent' && !LEFT_OUT.includes(r.id));
  for (const { id, allowed_domains, email_domains } of sites) for (const domain of [...allowed_domains, ...email_domains]) {
    // A domain covers everything below it, so "com" or "co.uk" is worse still.
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) || /^(com?|net|org|gov|edu|ac)\.[a-z]{2}$/.test(domain) || SHARED.some((s) => domain === s || domain.endsWith(`.${s}`))) throw new Error(`${id}: ${domain} isn’t the broker’s own site, so the extension can’t be allowed into it`);
  }
  return Object.fromEntries(sites.map((r) => [r.id, { name: r.name, domains: r.allowed_domains, emails: r.email_domains }]));
}

export async function buildExtension(recipes: Iterable<Recipe>, out: string) {
  const sites = sitesFrom(recipes);
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await build({ entryPoints: ['worker', 'page', 'pages', 'mailbox', 'emails'].map((f) => join(root, `src/extension/${f}.ts`)), bundle: true, format: 'iife', target: 'chrome120', outdir: out, define: { SITES: JSON.stringify(sites) }, logLevel: 'warning' });
  for (const file of ['connect.html', 'popup.html', 'emails.html', 'pages.css']) cpSync(join(root, 'src/extension', file), join(out, file));
  cpSync(join(root, '.claude-plugin/icon.png'), join(out, 'icon.png'));
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest(sites, version), null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildExtension(loadRecipes(join(root, 'brokers')).values(), join(root, 'dist/extension'));
