import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Refusal } from '../core/errors.ts';
import type { Recipe } from '../core/recipe.ts';

const LABEL = 'com.zephydian.zephorget.reminder';
const HOUR = 10;
type Run = (file: string, args: string[]) => Promise<unknown>;

/** Asks macOS to run the reminder once a day. Nothing stays running in between. */
export class Reminders {
  readonly supported: boolean;
  readonly #dir: string;
  readonly #agents: string;
  readonly #run: Run;

  constructor(dir: string, options: { agentsDir?: string; run?: Run; platform?: string } = {}) {
    this.#dir = dir;
    this.#agents = options.agentsDir ?? join(homedir(), 'Library', 'LaunchAgents');
    this.#run = options.run ?? promisify(execFile);
    this.supported = (options.platform ?? process.platform) === 'darwin';
  }

  get #plist() { return join(this.#agents, `${LABEL}.plist`); }
  get #script() { return join(this.#dir, 'reminder.mjs'); }
  get #domain() { return `gui/${process.getuid?.() ?? 501}`; }

  /** Safe to repeat. Also refreshes the paths after an update of Zephorget or Node. */
  async turnOn(recipes: ReadonlyMap<string, Recipe>) {
    if (!this.supported) throw new Refusal('mac_only', 'Reminders only work on a Mac for now');
    this.#writeScript(recipes);
    mkdirSync(this.#agents, { recursive: true });
    const escape = (text: string) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
    writeFileSync(this.#plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${[process.execPath, '--disable-warning=ExperimentalWarning', this.#script].map((a) => `<string>${escape(a)}</string>`).join('')}</array>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${HOUR}</integer><key>Minute</key><integer>0</integer></dict>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
`);
    await this.#unload();
    try {
      await this.#run('/bin/launchctl', ['bootstrap', this.#domain, this.#plist]);
    } catch {
      await this.turnOff();
      throw new Refusal('not_scheduled', 'macOS didn’t accept the reminder, so it’s still off');
    }
  }

  async turnOff() {
    if (!this.supported) return;
    await this.#unload();
    for (const file of [this.#plist, this.#script, join(this.#dir, 'reminder-names.json')]) rmSync(file, { force: true });
  }

  async test(recipes: ReadonlyMap<string, Recipe>) {
    if (!this.supported) throw new Refusal('mac_only', 'Reminders only work on a Mac for now');
    this.#writeScript(recipes);
    await this.#run(process.execPath, ['--disable-warning=ExperimentalWarning', this.#script, '--test']);
  }

  /** Copied next to the data, because a package run with npx can be cleaned up at any time. */
  #writeScript(recipes: ReadonlyMap<string, Recipe>) {
    copyFileSync(fileURLToPath(new URL(`./remind.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`, import.meta.url)), this.#script);
    writeFileSync(join(this.#dir, 'reminder-names.json'), JSON.stringify(Object.fromEntries([...recipes.values()].map((r) => [r.id, r.name]))));
  }

  async #unload() {
    await this.#run('/bin/launchctl', ['bootout', `${this.#domain}/${LABEL}`]).catch(() => { /* It wasn't loaded. */ });
  }
}
