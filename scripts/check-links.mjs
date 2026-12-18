/**
 * P5-2: opens every site's opt-out link and says whether the right page came back.
 *   npm run links            report only
 *   npm run links -- --write record today's date for links that worked, and clear it for links that broke
 * Many sites block scripts. Those are reported as "blocked" or "unclear" and left alone: someone checks them by hand in a browser.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';

const dir = new URL('../brokers/', import.meta.url);
const write = process.argv.includes('--write');
const today = new Date().toISOString().slice(0, 10);
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const WORDS = /opt.?out|remov|suppress|unlist|do not sell|privacy (request|rights|choices)|delete/i;
const BOT = /captcha|cf-chl|just a moment|access denied|attention required|verify you are human|security check/i;

async function check(recipe) {
  try {
    const res = await fetch(recipe.optout_url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, signal: AbortSignal.timeout(20_000) });
    const body = await res.text();
    const host = new URL(res.url).hostname;
    if (!recipe.allowed_domains.some((d) => host === d || host.endsWith(`.${d}`))) return ['broken', `went to ${host}`];
    if ([401, 403, 405, 429, 503].includes(res.status) || (res.status >= 400 && BOT.test(body))) return ['blocked', `status ${res.status}`];
    if (res.status >= 400) return ['broken', `status ${res.status}`];
    // Some pages build their text in the browser, so missing words only mean someone should look.
    if (!WORDS.test(body)) return ['unclear', 'no opt-out words in the raw page'];
    return ['ok', ''];
  } catch (error) {
    const code = error.cause?.code ?? error.name;
    return [code === 'ENOTFOUND' ? 'broken' : 'unclear', code];
  }
}

const files = readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort();
const results = await Promise.all(files.map(async (file) => {
  const text = readFileSync(new URL(file, dir), 'utf8');
  const recipe = parse(text);
  const [result, why] = await check(recipe);
  let next = text;
  if (write && result === 'ok') next = text.replace(/^link_checked: .*$/m, `link_checked: '${today}'`);
  if (write && result === 'broken') next = text.replace(/^link_checked: .*$/m, 'link_checked: null');
  if (next !== text) writeFileSync(new URL(file, dir), next);
  return [recipe.id, result, why];
}));
for (const [id, result, why] of results) console.log(`${result.padEnd(8)}${id}${why ? `  (${why})` : ''}`);
const broken = results.filter((r) => r[1] === 'broken').length;
console.log(`\n${results.filter((r) => r[1] === 'ok').length} ok, ${results.filter((r) => r[1] === 'blocked' || r[1] === 'unclear').length} to check by hand, ${broken} broken`);
process.exitCode = broken ? 1 : 0;
