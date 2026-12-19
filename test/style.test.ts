/** The parts of the UI guide a script can check: one spacing scale, one type scale, two fonts, colors only from tokens. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync('src/ui/app.css', 'utf8');
const rules = css.slice(css.indexOf('* { box-sizing')).replace(/\/\*[\s\S]*?\*\//g, '');
const found = (pattern: RegExp) => [...rules.matchAll(pattern)].map((m) => m[0]);

test('spacing comes from the scale', () => {
  // Inside calc(), a size such as a logo's width may be added to the scale. The wordmark is drawn in em.
  const spacing = found(/(?<![\w-])(?:padding|margin|gap|row-gap|column-gap)(?:-[a-z]+)*:[^;}]+/g);
  assert.ok(spacing.length > 100, 'the search itself works');
  assert.deepEqual(spacing.filter((d) => /\d(?:rem|px)/.test(d.replace(/calc\((?:[^()]|\([^()]*\))*\)/g, ''))), []);
});
test('font sizes come from the scale, in two fonts', () => {
  // The hero is the one size outside it.
  assert.deepEqual(found(/font(?:-size)?:[^;}]*\d(?:rem|px)[^;}]*/g).filter((d) => !d.includes('clamp(3rem')), []);
  assert.deepEqual([...new Set(css.match(/(?<=font-family: )"[^"]+"/g))], ['"Chakra Petch"', '"IBM Plex Sans"']);
});
test('colors come from tokens, and pages carry no styling of their own', () => {
  assert.deepEqual(found(/#[0-9a-f]{3,8}\b|rgba?\(/gi), []);
  // The chat's width and the wordmark's fading letters are values, not styling.
  const inline = readdirSync('src/ui').filter((f) => f.endsWith('.tsx')).flatMap((f) => readFileSync(`src/ui/${f}`, 'utf8').match(/style=\{\{[^}]*\}/g) ?? []).filter((s) => !/--chat|opacity/.test(s));
  assert.deepEqual(inline, []);
});
