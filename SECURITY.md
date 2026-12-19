# Security

Zephorget handles personal details, so please report problems privately first.

## How to report

Use [Report a vulnerability](https://github.com/Zephydian/zephorget/security/advisories/new) on GitHub. Only the maintainers can see it. Please don't open a public issue.

Say what happens, how to make it happen and which version or commit you used. **Leave out real personal details and listing links.** Made-up ones are fine, and `npm run demo` gives you a made-up person to test with.

Only the newest version gets fixes.

## What counts

For example, a way to:

- get details out of Zephorget, or to a site, without the person's approval
- open the dashboard or its data from another website or computer
- read saved details without the key
- make a site's steps lead to a website that isn't the broker's
- get Claude to approve something, or to follow instructions hidden in a page or an email

## Known limits

These are by design, and the [README](README.md#what-it-cant-promise) explains them:

- Site names, dates, progress and settings are saved without encryption.
- Software already running under your account can reach what you can reach.
- With the Claude Code plugin, Claude can also run commands on your computer. There, approvals protect against mistakes, not against every attack. The chat in the dashboard has no commands or file access.
- The rules for reading email are instructions to Claude, not a lock.

If you find a way around one of these that does more harm than described, please report it.
