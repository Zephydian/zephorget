/** Stands in for Claude Code in tests and the demo. Speaks the same stream-json, does nothing real. */
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (process.env.FAKE_CLAUDE === 'signed-out') {
  console.log(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in. Please run /login' }));
  process.exit(1);
}
const out = (m: unknown) => console.log(JSON.stringify(m));
const say = (text: string) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const use = (name: string, input: unknown = {}) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slow = Number(process.env.FAKE_CLAUDE_MS ?? 50);

for await (const line of createInterface({ input: process.stdin })) {
  const text = JSON.parse(line).message.content as string;
  out({ type: 'system', subtype: 'init', tools: process.argv });
  await wait(slow);
  if (text === 'crash') process.exit(3);
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${text}\n`);
  if (/chat is ending/.test(text)) {
    use('mcp__claude-in-chrome__tabs_close_mcp', { tabId: 1 });
    say('Closed.');
    out({ type: 'result', is_error: false, result: '' });
    continue;
  }
  if (/args/.test(text)) say(JSON.stringify(process.argv.slice(2)));
  else if (/approve/i.test(text) && !/I’ve approved/.test(text)) say('I can’t approve anything, but you can on **Review**.\n\n[[review: Approve 3 listings]]');
  else if (/find|next|continue|check|send/i.test(text)) {
    use('mcp__zephorget__get_pending_actions');
    await wait(slow);
    use('mcp__claude-in-chrome__navigate', { url: 'https://www.radaris.example/?name=secret' });
    await wait(slow);
    say('I found 4 listings. Three look like you.\n\n[[review: Check 4 listings]]\n[[browser: Solve the CAPTCHA on Spokeo]]');
  } else say('I find your listings, send the opt-outs you approve, and check that you’re gone.');
  out({ type: 'result', is_error: false, result: '' });
}
