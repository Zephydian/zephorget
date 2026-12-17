/** Stands in for Claude Code in tests and the demo. Speaks the same stream-json, does nothing real. */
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
  if (/args/.test(text)) say(JSON.stringify(process.argv.slice(2)));
  else if (/approve/i.test(text) && !/I’ve approved/.test(text)) say('I can’t approve anything. Open **Review** to see what each site would get, then approve it there.');
  else if (/find|next|continue|check|send/i.test(text)) {
    use('mcp__zephorget__get_pending_actions');
    await wait(slow);
    use('mcp__claude-in-chrome__navigate', { url: 'https://www.radaris.example/?name=secret' });
    await wait(slow);
    say('Three new listings look like you, and one on Whitepages might be someone else. They’re waiting in **Review**.');
  } else say('I find your listings, send the opt-outs you approve, and check later that you’re gone. Nothing goes out until you approve it.');
  out({ type: 'result', is_error: false, result: '' });
}
