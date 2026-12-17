/**
 * The daily reminder. It starts, looks for due checks, shows one notification and exits.
 * It reads site names and dates only: it has no access to the encryption key, so it could not read more.
 * This file is copied next to the data and must not import anything outside Node.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export function dueSites(dir: string, now = new Date()): string[] {
  const path = join(dir, 'zephorget.db');
  if (!existsSync(path)) return [];
  const db = new DatabaseSync(path, { readOnly: true, timeout: 10_000 });
  try {
    return db.prepare("SELECT DISTINCT broker_id FROM listings WHERE due_at <= ? AND phase <> 'opt_out' ORDER BY due_at").all(now.toISOString()).map((r) => r.broker_id as string);
  } finally {
    db.close();
  }
}

export function message(sites: string[], names: Record<string, string>): string | null {
  if (!sites.length) return null;
  const [first, second] = sites.map((id) => names[id] ?? id);
  const who = sites.length === 1 ? `${first} is` : sites.length === 2 ? `${first} and ${second} are` : `${first}, ${second} and ${sites.length - 2} more are`;
  return `${who} ready to check. Open Zephorget to see if you’re gone.`;
}

/** The text is passed as an argument, so it can never run as a script. */
export const notifyArgs = (text: string) => ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Zephorget"', '-e', 'end run', text];

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(self)) {
  const dir = dirname(self);
  const names = JSON.parse(readFileSync(join(dir, 'reminder-names.json'), 'utf8')) as Record<string, string>;
  const text = process.argv.includes('--test') ? 'This is what a reminder looks like. You’ll get one when a check is due.' : message(dueSites(dir), names);
  if (text && process.argv.includes('--print')) console.log(text);
  else if (text) execFileSync('/usr/bin/osascript', notifyArgs(text));
}
