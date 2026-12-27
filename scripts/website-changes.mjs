/**
 * P6-2: lists every change to the websites and email senders Zephorget trusts, between two versions of the code.
 *   node scripts/website-changes.mjs <base> <head>
 * Fails when there is something to review. That doesn't mean the change is wrong, only that a person has to look.
 * It reads the new version as text with git, and never runs any of it.
 */
import { execFileSync } from 'node:child_process';
import { parse } from 'yaml';

const [base, head] = process.argv.slice(2);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const from = git('merge-base', base, head).trim();

const FIELDS = ['allowed_domains', 'email_domains', 'search_url', 'optout_url'];
/** The rules and this check itself. Changing them could let a website through. */
const GUARDS = ['.github/workflows', 'scripts/website-changes.mjs', 'src/core/recipe.ts', 'src/core/hosts.ts', 'src/extension', 'scripts/build-extension.ts'];

/** Quoted, so text from a pull request can't start a new line or pass for a command in the log. */
const quote = (value) => JSON.stringify(value);

function recipes(commit) {
  const files = git('ls-tree', '-r', '-z', '--name-only', commit, '--', 'brokers/').split('\0').filter((f) => /\.ya?ml$/.test(f));
  return new Map(files.map((file) => {
    let recipe = null;
    try { recipe = parse(git('show', `${commit}:${file}`)); } catch { /* Reported below. */ }
    if (typeof recipe !== 'object' || Array.isArray(recipe)) recipe = null;
    return [file, recipe];
  }));
}

const before = recipes(from), after = recipes(head);
const found = [];
for (const file of [...new Set([...before.keys(), ...after.keys()])].sort()) {
  if (after.has(file) && !after.get(file)) { found.push(`${quote(file)}: can't be read`); continue; }
  for (const field of FIELDS) {
    const list = (recipe) => [recipe?.[field] ?? []].flat().map(quote);
    const was = list(before.get(file)), is = list(after.get(file));
    for (const value of is.filter((v) => !was.includes(v))) found.push(`${quote(file)}: ${field} adds ${value}`);
    for (const value of was.filter((v) => !is.includes(v))) found.push(`${quote(file)}: ${field} drops ${value}`);
  }
}
for (const file of git('diff', '--name-only', '--no-renames', '-z', from, head, '--', ...GUARDS).split('\0').filter(Boolean)) found.push(`${quote(file)}: part of the safety checks`);

if (found.length) {
  console.log(`Look at these before merging. Is each website really the broker's own?\n\n${found.map((line) => `  ${line}`).join('\n')}`);
  process.exitCode = 1;
} else console.log('No changes to the websites Zephorget trusts.');
