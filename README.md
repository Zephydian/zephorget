<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Zephydian/zephorget/main/.github/images/wordmark-dark.png">
    <img src="https://raw.githubusercontent.com/Zephydian/zephorget/main/.github/images/wordmark-light.png" alt="Zephorget" width="380">
  </picture>
</h1>

**Make the internet forget you.** Free and open source.

People-search sites publish your name, age, address and phone number. Most of them have to be asked, one by one, to take you down. Zephorget gets your own Claude to do the asking, and you approve what each site is sent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Zephydian/zephorget/main/.github/images/home-dark.png">
  <img src="https://raw.githubusercontent.com/Zephydian/zephorget/main/.github/images/home-light.png" alt="The Home screen: what needs you, which sites still list you, which are letting go, and which are gone">
</picture>

<sub>The person and the progress in these pictures are made up.</sub>

## How it works

1. **Add your details.** They are saved encrypted on your computer.
2. **Ask Claude to find you.** It searches the sites in your own Chrome and saves what it finds.
3. **Approve.** You see exactly what each site would get. Claude can't approve anything for you.
4. **Claude sends the opt-outs.** If a form asks for something you didn't approve, it stops and asks. CAPTCHAs, phone calls and ID checks are left for you.
5. **It checks again later.** A site counts as gone only after a new search doesn't find you.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Zephydian/zephorget/main/.github/images/review-dark.png">
  <img src="https://raw.githubusercontent.com/Zephydian/zephorget/main/.github/images/review-light.png" alt="The Review screen: what a listing shows, why it matches, and every detail the site would get">
</picture>

## Get started

You need:

- A Mac. Windows and Linux haven't been tested.
- [Node.js](https://nodejs.org) 22.18 or newer.
- A paid Claude plan. An API key isn't enough, because Claude can't use your browser with one.
- [Claude Code](https://code.claude.com/docs), installed and signed in with that plan.
- Google Chrome with the [Claude in Chrome](https://code.claude.com/docs/en/chrome) extension, connected to the same account.

Then run this in Terminal:

```sh
npx zephorget@latest
```

The first time, it asks to install Zephorget: type `y` and press Return. The dashboard then opens in your browser. Your Mac may ask to let Node use your keychain, which is where the encryption key is kept. Fill in your profile, then choose **Talk to Claude** and ask it to find your listings.

Run the same command to open it again. It always gets the newest version, and your saved details stay where they are.

### As a Claude Code plugin

The dashboard's chat is the easiest way. If you'd rather work in Claude Code itself, open the dashboard once first, then run:

```sh
claude plugin marketplace add Zephydian/zephorget
claude plugin install zephorget@zephydian
```

You still approve everything in the dashboard. Claude Code can also run commands on your computer, so with the plugin, approvals protect against mistakes but aren't a complete wall. The dashboard's chat has no commands or file access.

## The sites

Zephorget knows 75 sites and services:

- **35 that Claude can opt you out of.** 28 of them have accepted a real opt-out. On a few of those, a person did some or all of the steps by hand. The other seven are new and marked untested: we checked their forms, but no opt-out has gone all the way through on them yet.
- **40 that you do by hand,** because they block automation or need something only you can do. Zephorget gives you the link and the steps, and keeps track.

**Where you live matters.** Of the 35, nine only remove people in states with a privacy law. Seventeen remove people in any state. The other nine don't say. Zephorget knows which is which and won't send your details to a site that will refuse you because of your state.

It's made for people in the United States.

## Your privacy

- **No Zephorget servers.** No account, no tracking and no analytics. The dashboard only answers to your own computer.
- **Encrypted on your computer.** That covers your profile, the listings found and the notes about them. The key stays in your computer's keychain.
- **Nothing is sent in an opt-out without your approval.** An approval covers one opt-out, for one listing, and lasts 7 days.
- **No Social Security numbers or ID.** Zephorget has no place to store them and won't accept opt-out steps that ask for them.
- **You can delete everything.** Settings has a button that removes your saved data and its key.

### What it can't promise

- **Claude sees what it works with.** That includes the details it uses, the pages it opens and any email it reads for you. These go to Anthropic through your own Claude account, under the terms of that account.
- **Searching shares the basics.** To find you, Claude types things like your name, city and state into the sites. This happens when you ask for a search, before any approval.
- **Reading email is optional.** Some sites send a link to confirm. Claude is told to open only that site's message, but that is an instruction, not a lock. You can choose to open those emails yourself in Settings. If you use Zephorget's own browser extension, it can't read any email until you turn that on in the extension. When Claude gets an email through it, the extension passes on only that site's message.
- **Some saved information isn't encrypted.** Site names, dates, progress and settings are readable to anyone who can open your files.
- **It can't protect a computer that is already infected.** Harmful software running under your account could reach your details.
- **Sites can list you again,** and opt-outs don't remove the public records they copy from. Zephorget shows you when it's time to check again, and on a Mac it can remind you.

Zephorget is for removing yourself. It holds one person's details, and Claude is told not to look up anyone else.

## For developers

```sh
git clone https://github.com/Zephydian/zephorget.git
cd zephorget
npm ci
npm run demo
```

The demo uses a made-up person. It contacts no people-search sites and doesn't use your Claude account. To run your own copy for real, use `npm run build` and then `node dist/cli.js`.

| Command | What it does |
| --- | --- |
| `npm run demo` | Opens the dashboard with made-up data |
| `npm run check` | Type checks, build, unit tests and browser tests |
| `npm run links` | Opens every opt-out link to see if it still works |

The steps for each site are plain text files in [`brokers/`](brokers). The browser tests need Chrome or Brave.

When you report a problem, please leave out your personal details and listing links. Issues here are public.

## License and credits

The code is under the [MIT license](LICENSE), © 2026 Zephydian.

Site names and logos belong to their owners. The logos in [`brokers/logos/`](brokers/logos) are the sites' own icons, are used only to identify them, and aren't covered by the MIT license. Zephorget isn't connected to those sites or to Anthropic.

The fonts are [Chakra Petch](https://github.com/cadsondemak/Chakra-Petch) and [IBM Plex Sans](https://github.com/IBM/plex), both under the SIL Open Font License.
