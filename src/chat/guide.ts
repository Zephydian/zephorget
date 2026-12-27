import { readFileSync } from 'node:fs';
import { BROWSER_RULES } from '../mcp/browser.ts';
import { MAIL_RULES } from '../mcp/mail.ts';

/** The same guide the plugin uses, without its header. It is written for an agent that brings its own browser. */
const GUIDE = readFileSync(new URL('../../skills/zephorget/SKILL.md', import.meta.url), 'utf8').replace(/^---[\s\S]*?---\s*/, '');

/** What works differently in Zephorget's own browser. These take the place of the guide's words, so the two never disagree. */
const BROWSER = `## The browser
${BROWSER_RULES}
- When an answer has held_back, the form wasn't sent. Correct what form_problems names, then press again.
- When it says pressed_already, don't look for a way around it. See whether the page shows that the form was sent. If you can't tell, ask the user.
- When a paid option is already ticked, untick it before you press anything.
- When it says the extension can't be used for a site, or that the user turned a site off, leave that site, go on with the next one and tell the user at the end. When it says the browser isn't connected or isn't answering, stop and tell them what it says.
- Close your tabs with browser_close.`;

const EMAIL = `## Emails from a site
${MAIL_RULES}
- Record \`waiting_for_email\` with \`record_submission\` as soon as the site says it sent an email, also when it sends a code in the middle of a form. Before that, Zephorget doesn't look for one. Keep the form open.
- If the next step in the recipe is an email link, call \`get_step_details\` for it, then \`get_confirmation_email\`. Go on with the step after it in the tab where the link opened.
- If the user has to open the email themselves, tell them which site it is from. They open its link, then press "Give this page to Zephorget" in the extension. After that it is in \`browser_tabs\`.`;

const CHECK = '- First call `get_confirmation_email` for the site\'s reply about the request. If it says the request was refused or can\'t be processed, for example because of the person\'s state, call `record_check` with `denied` and say why in the note. Don\'t search the site in that case. If there is none, don\'t wait for one: go on with the search.';

/** Swaps one part of the guide. A part that isn't there any more stops everything, because the agent would get two answers to one question. */
function swap(guide: string, part: RegExp, by: string): string {
  if (!part.test(guide)) throw new Error(`The agent guide has no part like ${part} any more`);
  return guide.replace(part, () => by);
}

const WITH_BROWSER = [
  [/^## Email links\n[\s\S]*?(?=^## )/m, `${BROWSER}\n\n${EMAIL}\n\n`],
  [/^- First look in the inbox .*$/m, CHECK],
] as const;

export const guideFor = (ownBrowser: boolean) => (ownBrowser ? WITH_BROWSER.reduce((guide, [part, by]) => swap(guide, part, by), GUIDE) : GUIDE);
