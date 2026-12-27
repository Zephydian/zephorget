/** Exact host or a subdomain of an allowed domain, https only. Kept apart from the recipes, because the browser extension uses it too. */
export function hostAllowed(link: string, domains: readonly string[]): boolean {
  if (!URL.canParse(link)) return false;
  const u = new URL(link);
  return u.protocol === 'https:' && domains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`));
}
