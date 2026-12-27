import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RECIPE_YAML, tempDir } from './helpers/fixtures.ts';

const script = fileURLToPath(new URL('../scripts/website-changes.mjs', import.meta.url));

/** A small project with one broker. `change` edits it, and the check compares before and after. */
function check(t: TestContext, change: (write: (file: string, text: string) => void, dir: string) => void) {
  const dir = tempDir(t);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const write = (file: string, text: string) => { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), text); };
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'x', '--allow-empty'); return git('rev-parse', 'HEAD'); };
  git('init', '-q');
  write('brokers/fakebroker.yaml', RECIPE_YAML);
  const base = commit();
  change(write, dir);
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, base, commit()], { cwd: dir, encoding: 'utf8' });
  assert.equal(stderr, '');
  return { status, stdout };
}

test('P6-2 changes that touch no website pass', (t) => {
  const { status, stdout } = check(t, (write) => {
    write('brokers/fakebroker.yaml', `${RECIPE_YAML}\nnotes: A new note\n`);
    write('README.md', 'evil.test');
  });
  assert.equal(status, 0, stdout);
});

test('P6-2 a new allowed website is flagged, and so is one that is dropped', (t) => {
  const { status, stdout } = check(t, (write) => write('brokers/fakebroker.yaml', RECIPE_YAML.replace(/allowed_domains:.*/, 'allowed_domains: [evil.test]')));
  assert.equal(status, 1);
  assert.match(stdout, /allowed_domains adds "evil\.test"/);
  assert.match(stdout, /allowed_domains drops "fakebroker\.test"/);
});

test('P6-2 a new broker, a removed one and an unreadable one are flagged', (t) => {
  assert.match(check(t, (write) => write('brokers/other.yaml', RECIPE_YAML)).stdout, /other\.yaml": optout_url adds/);
  assert.match(check(t, (_, dir) => rmSync(join(dir, 'brokers/fakebroker.yaml'))).stdout, /allowed_domains drops/);
  const broken = check(t, (write) => write('brokers/fakebroker.yaml', 'a: [unclosed'));
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /can't be read/);
});

test('P6-2 changing the check itself is flagged', (t) => {
  const { status, stdout } = check(t, (write) => { write('.github/workflows/websites.yml', 'off'); write('src/core/recipe.ts', ''); write('src/core/hosts.ts', ''); });
  assert.equal(status, 1);
  assert.match(stdout, /websites\.yml": part of the safety checks/);
  assert.match(stdout, /recipe\.ts": part of the safety checks/);
  assert.match(stdout, /hosts\.ts": part of the safety checks/);
});

test('P6-2 text in a pull request cannot pass for a command in the log', (t) => {
  const { stdout } = check(t, (write) => write('brokers/fakebroker.yaml', RECIPE_YAML.replace(/allowed_domains:.*/, 'allowed_domains: ["a\\n::error::hello"]')));
  assert.ok(!/^\s*::/m.test(stdout), stdout);
});
