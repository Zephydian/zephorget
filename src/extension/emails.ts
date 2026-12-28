/** The extension's page for confirmation emails: turning them on and off, and testing what Zephorget assumes about the mail site. */
import { GMAIL, GUESSES, type Guess, type NotEmpty } from './gmail.ts';
import type { FromPage, ToPage } from './worker.ts';

const $ = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as E;
const ask = (message: FromPage) => chrome.runtime.sendMessage(message) as Promise<ToPage>;
const say = (id: string, text: string) => { if ($(id).textContent !== text) $(id).textContent = text; };
const mail = { origins: [GMAIL.permission] };

async function draw() {
  const [{ status }, on] = await Promise.all([ask({ do: 'status' }), chrome.permissions.contains(mail)]);
  say('company', status.company && `, ${status.company}`);
  say('state', !on ? 'It’s off.' : status.paired ? 'It’s on.' : 'It’s on. Your agent can’t use it until you connect the extension to Zephorget.');
  $('on').hidden = on; $('off').hidden = $('test').hidden = !on; $('emails').hidden = false;
}
// Straight from the click, because the browser asks the person only then.
$('on').addEventListener('click', () => void chrome.permissions.request(mail).then((yes) => { say('problem', yes ? '' : 'Your browser didn’t allow it, so it stays off.'); return draw(); }));
$('off').addEventListener('click', () => void ask({ do: 'mail_off' }).then(({ problem }) => { say('problem', problem ?? ''); clear(); return draw(); }));
const CHECKS = ['main', 'unread'] as const;
const clear = () => CHECKS.forEach((c) => { say(`${c}_problem`, ''); say(`${c}_says`, ''); $(`${c}_results`).replaceChildren(); });
/** For finding out what is different, without a word from the page. */
const ODD: Record<NotEmpty, string> = { loading: 'it kept loading', no_place: 'there was no place for results', rows: 'something that may be a row was there', blank: 'the place for results stayed blank', moving: 'it kept changing' };
const value = (id: string) => $<HTMLInputElement>(id).value.trim().toLowerCase();
$('box').addEventListener('input', () => say('which', value('box') || '0'));
$('test').querySelector('form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  const buttons = $('test').querySelectorAll('button'), unread = e.submitter?.id === 'unread', check = unread ? 'unread' : 'main', box = Number(value('box'));
  buttons.forEach((b) => { b.disabled = true; });
  clear(); say(`${check}_says`, 'Checking. This can take a minute.');
  void ask({ do: 'mail_check', box, domain: value('domain'), unread }).then(({ guessed, odd, problem }) => {
    // Next to the button that was pressed, because the top of the page may be out of sight.
    say(`${check}_problem`, problem ?? '');
    say(`${check}_says`, guessed ? `Checked in account number ${box}. “Not tested” means that no fitting email was found, or that the site doesn’t sign its emails. Try another site then.` : '');
    const asked = (Object.keys(GUESSES) as Guess[]).filter((g) => (g === 'unread') === unread);
    if (guessed) $(`${check}_results`).append(...asked.map((g) => Object.assign(document.createElement('li'), { textContent: `${guessed[g] === undefined ? 'Not tested' : guessed[g] ? 'Yes' : 'NO'}: ${GUESSES[g]}${g === 'empty' && odd ? ` (${ODD[odd]})` : ''}` })));
  }).finally(() => buttons.forEach((b) => { b.disabled = false; }));
});
void draw();
setInterval(() => void draw(), 1000);
