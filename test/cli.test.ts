import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('the command line shows no Node warnings', () => {
  const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  const { stderr, stdout, status } = spawnSync(process.execPath, [cli, 'help'], { encoding: 'utf8' });
  assert.match(stderr, /^Usage: zephorget/);
  assert.ok(!/warning/i.test(stderr));
  assert.equal(stdout, '');
  assert.equal(status, 1);
});

test('the package, its lock file and the plugin say the same version', () => {
  const read = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')) as { version: string };
  const { version } = read('package.json');
  assert.equal(read('package-lock.json').version, version);
  assert.equal(read('.claude-plugin/plugin.json').version, version);
});
