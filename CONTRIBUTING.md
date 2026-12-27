# Contributing

Thanks for helping people disappear from places they never asked to be.

**Never put real personal details in an issue, pull request, test or screenshot.** No names, addresses, emails, phone numbers or listing links. The tests use a made-up person, Quillon Testerby, and so does `npm run demo`.

Found a security problem? Follow [SECURITY.md](SECURITY.md) instead.

## Setting up

You need Node.js 22.18 or newer, and Chrome or Brave for the browser tests. The extension test needs a Chromium that can load extensions, which `npx playwright-core install chromium --no-shell` downloads.

```sh
npm ci
npm run demo     # the dashboard with made-up data
npm run check    # everything the pull request checks run
```

To try a change without touching your own data, give it another folder: `ZEPHORGET_HOME=/path/to/a/folder node dist/cli.js`. It gets its own encryption key.

## Changing or adding a site

Each site is one file in [`brokers/`](brokers). `src/core/recipe.ts` describes every field, and the tests check every file.

- **Use the site's own pages.** `allowed_domains` and `email_domains` should hold only domains the site really uses.
- **Ask for as little as possible.** List only the details the form needs. Social Security numbers and ID are rejected.
- **`states`:** use `all` only when the site itself says anyone can be removed. If it doesn't say, use `unknown`.
- **Leave `accepted_on` and `confirmed_on` out.** The maintainer adds them after a real opt-out is accepted.
- In the pull request, say where you found the steps and when you checked them. If you tried them on your own listing, say what happened, without the details.

**The "No website changes to review" check goes red whenever a pull request changes which websites are trusted.** That's expected, even for a good change. It means the maintainer has to look at each one before merging.

## Pull requests

- Keep each one to a single topic, and branch from `main`.
- Name it `type(scope): what changes`, the way a person using Zephorget would notice it. The template lists the types and scopes.
- Fill in every section of the template. Add a test when you fix a bug or change how something works.
- For changes to the dashboard, add screenshots with demo data.

By contributing, you agree that your work is shared under the [MIT license](LICENSE).
