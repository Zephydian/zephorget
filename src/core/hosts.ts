/** Webmail sites. Where the person's inbox may be, and where none of the ordinary browser tools may ever go. */
export const WEBMAIL = ['mail.google.com', 'outlook.live.com', 'outlook.office.com', 'mail.yahoo.com', 'app.fastmail.com', 'mail.proton.me', 'www.icloud.com', 'mail.aol.com'] as const;

/** Exact host or a true subdomain. */
export const onDomain = (host: string, domains: readonly string[]) => domains.some((d) => host === d || host.endsWith(`.${d}`));

/** The one way a link from an email is written down: no line breaks, and nothing that looks like Zephorget's own [words]. */
export const written = (link: string) => new URL(link).href.replaceAll('[', '%5B').replaceAll(']', '%5D');
/** The longest address that can be opened. */
export const MOST_URL = 2000;

/** Exact host or a subdomain of an allowed domain, https only, and never a mailbox. Kept apart from the recipes, because the browser extension uses it too. */
export function hostAllowed(link: string, domains: readonly string[]): boolean {
  if (!URL.canParse(link)) return false;
  const u = new URL(link);
  return u.protocol === 'https:' && onDomain(u.hostname, domains) && !onDomain(u.hostname, WEBMAIL);
}
