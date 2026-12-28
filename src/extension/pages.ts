/** The extension's two pages: connecting, and the small window behind its icon. They only show things and pass on clicks. */
import type { FromPage, Status, ToPage } from './worker.ts';

const $ = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as E | null;
const ask = (message: FromPage) => chrome.runtime.sendMessage(message) as Promise<ToPage>;
const show = (id: string, on: boolean) => { const el = $(id); if (el) el.hidden = !on; };
const say = (id: string, text: string) => { const el = $(id); if (el && el.textContent !== text) el.textContent = text; };
let declined = false, shown: Status | null = null;

function draw({ status: s, problem }: ToPage) {
  const agent = s.company || 'the AI company behind your agent';
  say('problem', problem ?? '');
  say('how', s.connected ? 'Connected to Zephorget' : s.paired ? 'Zephorget isn’t open' : 'Not connected yet');
  say('who', s.connected ? `What your agent reads on these sites goes to ${agent}, through Zephorget on this computer${s.port ? ` (127.0.0.1:${s.port})` : ''}.${s.broker ? ` It’s working on ${s.broker}.` : ''}`
    : s.paired ? 'Open it and this connects by itself. If it is open, connect again with a new code.' : 'Connect it to Zephorget first, so your AI agent can use this browser.');
  show('consent', !s.agreed && !declined); show('declined', !s.agreed && declined);
  show('code', s.agreed && !s.connected); show('ready', s.agreed && s.paired);
  show('give', s.connected && !!s.broker); say('open', s.connected ? 'Settings' : 'Connect');
  // Whether or not it's connected: what the browser allows stays until it's taken back.
  say('mail_says', s.mail ? 'This extension may use your Gmail to get confirmation emails.' : 'This extension can’t use your Gmail. You can let it get confirmation emails.');
  show('mail', s.mail || !!$('connect')); show('mail_off', s.mail);
  show('connect', true); show('popup', true);
}
const act = async (message: FromPage) => { const answer = await ask(message); shown = answer.status; draw(answer); return !answer.problem; };
const press = (id: string, work: () => unknown) => $(id)?.addEventListener('click', () => void work());

press('agree', async () => { await act({ do: 'agree' }); $('typed')?.focus(); });
press('later', async () => { declined = true; await act({ do: 'status' }); });
press('disconnect', () => act({ do: 'disconnect' }));
press('mail_off', () => act({ do: 'mail_off' }));
press('open', () => { open('connect.html'); close(); });
press('give', async () => { if (await act({ do: 'give' })) say('problem', 'Done. Tell your agent to carry on with it.'); });
$('code')?.querySelector('form')?.addEventListener('submit', (e) => { e.preventDefault(); const box = $<HTMLInputElement>('typed')!; void act({ do: 'pair', code: box.value }).then((ok) => { if (ok) box.value = ''; }); });

const names = Object.values(SITES).map((s) => s.name).sort((a, b) => a.localeCompare(b));
say('count', String(names.length));
$('sites')?.append(...names.map((name) => Object.assign(document.createElement('li'), { textContent: name })));
const look = async () => { const answer = await ask({ do: 'status' }); if (JSON.stringify(answer.status) !== JSON.stringify(shown)) { shown = answer.status; draw(answer); } };
void look();
setInterval(() => void look(), 1000);
