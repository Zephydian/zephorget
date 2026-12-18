import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { FIELDS, isField, type Field } from './fields.ts';

const domain = z.string().regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'Use a plain lowercase domain, such as example.com');
const url = z.url({ protocol: /^https$/ });
const field = z.string().transform((name, ctx): Field => {
  if (isField(name)) return name;
  ctx.addIssue({ code: 'custom', message: `"${name}" is not a detail Zephorget will share. Allowed: ${FIELDS.join(', ')}` });
  return z.NEVER;
});

const stepSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_]*$/),
  /** form: fill in a page. email_link: open the broker's email. draft_email: the user sends an email. */
  kind: z.enum(['form', 'email_link', 'draft_email']),
  instructions: z.string().trim().min(1),
  required_fields: z.array(field).default([]),
  optional_fields: z.array(field).default([]),
  /** What the person certifies by completing this step. Shown to them before they approve. */
  attestation: z.string().trim().min(1).optional(),
  /** The link works once, so open it only when ready to finish. */
  single_use_link: z.boolean().default(false),
});

export const recipeSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
  tier: z.enum(['agent', 'manual']),
  search_url: url,
  /** "none": the site has no public search, so the person can only ask it to remove them anyway. */
  lookup: z.enum(['search', 'none']).default('search'),
  /** Extra help for finding the listing on this site. */
  search_tips: z.string().trim().min(1).optional(),
  optout_url: url,
  allowed_domains: z.array(domain).min(1),
  email_domains: z.array(domain).default([]),
  /** Sister sites removed by the same opt-out. */
  covers: z.array(z.string()).default([]),
  states: z.enum(['all', 'privacy_law_states', 'unknown']),
  processing_days: z.number().int().min(1).max(120).optional(),
  /** When these steps were last walked through on the real site. */
  last_tested: z.iso.date().nullable(),
  /** Tested: a real opt-out with these steps was accepted on this date. Needs a record in our own data (zephorget proof). */
  accepted_on: z.iso.date().nullable().default(null),
  /** Confirmed: a later check found that listing gone. */
  confirmed_on: z.iso.date().nullable().default(null),
  /** When the opt-out link last opened the right page. Null means someone has to check it by hand. */
  link_checked: z.iso.date().nullable().default(null),
  steps: z.array(stepSchema).min(1),
  notes: z.string().optional(),
}).superRefine((r, ctx) => {
  const fail = (path: PropertyKey[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  for (const key of ['search_url', 'optout_url'] as const) {
    if (!hostAllowed(r[key], r.allowed_domains)) fail([key], 'This address is not in allowed_domains');
  }
  if (r.tier === 'manual' && (r.accepted_on || r.confirmed_on)) fail(['accepted_on'], 'Only sites Claude opts out of are labelled Tested or Confirmed');
  if (r.confirmed_on && (!r.accepted_on || r.confirmed_on < r.accepted_on)) fail(['confirmed_on'], 'Confirmed needs an accepted opt-out first');
  if (r.accepted_on && (!r.last_tested || r.last_tested < r.accepted_on)) fail(['last_tested'], 'A tested site needs last_tested on or after accepted_on');
  const seen = new Set<string>();
  r.steps.forEach((s, i) => {
    if (seen.has(s.id)) fail(['steps', i, 'id'], `Duplicate step "${s.id}"`);
    seen.add(s.id);
    if (s.kind === 'email_link' && r.email_domains.length === 0) fail(['email_domains'], 'Needed when a step uses an email link');
    if (s.kind === 'email_link' && s.required_fields.length + s.optional_fields.length > 0) {
      fail(['steps', i], 'Opening an email link cannot ask for details. Add a form step after it');
    }
    for (const link of s.instructions.match(/\bhttps?:\/\/[^\s)"'<>]+/g) ?? []) {
      if (!hostAllowed(link, r.allowed_domains)) fail(['steps', i, 'instructions'], `Link outside allowed_domains: ${link}`);
    }
    if (/social security|\bssn\b|passport|driver'?s licen[cs]e/i.test(s.instructions)) {
      fail(['steps', i, 'instructions'], 'Recipes cannot ask for government ID or Social Security numbers');
    }
  });
});
export type Recipe = z.infer<typeof recipeSchema>;
export type Step = Recipe['steps'][number];

export type Badge = 'confirmed' | 'tested' | 'untested' | 'manual';
/** The label a site wears. Only recorded dates can earn one. */
export function badge(r: Pick<Recipe, 'tier' | 'accepted_on' | 'confirmed_on'>): Badge {
  if (r.tier === 'manual') return 'manual';
  return r.confirmed_on ? 'confirmed' : r.accepted_on ? 'tested' : 'untested';
}

/** Exact host or a subdomain of an allowed domain, https only. */
export function hostAllowed(link: string, domains: readonly string[]): boolean {
  if (!URL.canParse(link)) return false;
  const u = new URL(link);
  return u.protocol === 'https:' && domains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`));
}

export function parseRecipe(source: string, label = 'recipe'): Recipe {
  const result = recipeSchema.safeParse(parse(source));
  if (!result.success) throw new Error(`${label}: ${z.prettifyError(result.error)}`);
  return result.data;
}

export function loadRecipes(dir: string): Map<string, Recipe> {
  const recipes = new Map<string, Recipe>();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort()) {
    const recipe = parseRecipe(readFileSync(join(dir, file), 'utf8'), file);
    if (`${recipe.id}.yaml` !== file) throw new Error(`${file}: the file name must match the id "${recipe.id}"`);
    recipes.set(recipe.id, recipe);
  }
  return recipes;
}
