import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
