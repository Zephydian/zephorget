/** A made-up Gmail for the tests, built only from what src/extension/gmail.ts assumes. It shows that the code does what it says, not that the real Gmail looks like this. */
import type { RequestListener } from 'node:http';

export interface Mail {
  name?: string; from: string; to?: string; /** When Gmail got it. */ at: number; subject?: string; html?: string; text?: string;
  signed?: string; mailed?: string; /** Gmail's own verdict on From. */ dmarc?: 'pass' | 'fail' | 'none'; /** Whom it says it's for, when that isn't the account it arrived in. */ wroteTo?: string; /** Lines a sender could add by itself. */ extra?: string[]; /** Messages with the same one share a row. */ thread?: string; read?: boolean; /** Lines above Gmail's own. */ top?: string[]; /** Written by the person, so it never arrived. A draft wasn't even sent. */ sent?: boolean; draft?: boolean;
}
interface Kept extends Mail { id: string; to: string }

const stamp = (at: number) => new Date(at).toUTCString().replace('GMT', '+0000');
/** The message as Gmail hands it out: its own notes on top, then what the sender wrote. */
export function sourceOf({ name = 'Somebody', from, to = '', at, subject = 'Hello', html, text = 'Hello', signed, mailed, dmarc, wroteTo = to, extra = [], top = [], sent, draft }: Mail): string {
  const body = html === undefined ? ['Content-Type: text/plain; charset=utf-8', '', text]
    : ['Content-Type: multipart/alternative; boundary="=_a.b"', '', '--=_a.b', 'Content-Type: text/plain; charset=utf-8', '', text, '--=_a.b', 'Content-Type: text/html; charset="utf-8"', 'Content-Transfer-Encoding: base64', '', Buffer.from(html).toString('base64').replace(/(.{76})/g, '$1\r\n'), '--=_a.b--', ''];
  if (sent || draft) return ['MIME-Version: 1.0', `Date: ${stamp(at)}`, `From: Quillon <${from}>`, `To: <${wroteTo}>`, `Subject: Re: ${subject}`, ...body].join('\r\n');
  return [
    ...top, `Delivered-To: ${to}`, `Received: by 2002:a05:6402:1111 with SMTP id x1csp1;`, `        ${stamp(at)}`, `X-Received: by 2002:a05:6402:2222 with SMTP id y2; ${stamp(at)}`, 'ARC-Seal: i=1; a=rsa-sha256; d=google.com', `Return-Path: <bounce@${mailed ?? 'nowhere.test'}>`,
    `Received: from out.nowhere.test (out.nowhere.test. [192.0.2.1])`, `        by mx.google.com with ESMTPS id z3 for <${to}>`, `        (version=TLS1_3 cipher=TLS_AES_128 bits=128/128);`, `        ${stamp(at)}`,
    `Received-SPF: ${mailed ? 'pass' : 'neutral'} (google.com: 192.0.2.1 is written about)`, 'Authentication-Results: mx.google.com;', `       ${signed ? `dkim=pass header.i=@${signed} header.s=s1 header.b=AbC;` : 'dkim=neutral (no signature);'}`, `       spf=${mailed ? `pass (google.com: domain of bounce@${mailed} designates 192.0.2.1 as permitted sender) smtp.mailfrom="bounce+x=y@${mailed}"` : 'neutral (google.com: no idea)'}${dmarc ? `;` : ''}`, ...(dmarc ? [`       dmarc=${dmarc} (p=REJECT sp=REJECT dis=NONE) header.from=${from.split('@')[1]}`] : []),
    ...extra, `From: ${/[^\w ]/.test(name) ? `"${name}"` : name} <${from}>`, `To: Quillon <${wroteTo}>`, `Subject: ${subject}`, 'Date: Tue, 01 Jan 2030 00:00:00 +0000', 'MIME-Version: 1.0', ...body,
  ].join('\r\n');
}

export function fakeGmail(accounts: string[]) {
  const mails = new Map<string, Kept>(), asked: { method: string; path: string }[] = [];
  let next = 0x18c0000000000000n;
  const gmail = {
    asked, accounts, /** What is wrong with the page, if anything. */ broken: '' as '' | 'signed_out' | 'no_ids' | 'nothing_shows' | 'no_account' | 'no_source' | 'no_senders' | 'slow' | 'leads_away' | 'two_accounts' | 'inbox_only' | 'other_box' | 'late' | 'busy' | 'blank' | 'odd_rows' | 'moving' | 'only_hidden' | 'left',
    /** How long the slow one takes. */ hold: 3000,
    /** How often the slow one got to answer after all. */ late: 0,
    fetched: [] as string[], onSource: null as (() => void) | null,
    put(mail: Mail) { const id = (next++).toString(16); mails.set(id, { to: accounts[0]!, ...mail, id }); return id; },
    ids: () => mails.keys(),
    /** Everything was read. */ read() { for (const m of mails.values()) m.read = true; },
    empty() { mails.clear(); gmail.fetched.length = 0; asked.length = 0; gmail.broken = ''; gmail.hold = 3000; gmail.late = 0; },
    more: ((req, res) => {
      const host = req.headers.host ?? '', url = new URL(req.url!, `https://${host}`), at = /^\/mail\/u\/(\d+)\/$/.exec(url.pathname);
      // Like the real one, it sends the browser on to another host for the source of a message.
      const file = host === 'mail-attachment.googleusercontent.com' || host === 'files.evil.test' ? mails.get(url.searchParams.get('th')!) : undefined;
      if (file) { const answer = () => res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': host.endsWith('evil.test') ? '*' : 'https://mail.google.com' }).end(sourceOf(file)); if (gmail.broken === 'slow') setTimeout(() => { gmail.late++; answer(); }, gmail.hold).unref(); else answer(); return true; }
      if (!/(^|\.)google\.com$/.test(host)) return false;
      if (host === 'mail.google.com') asked.push({ method: req.method!, path: url.pathname + url.search });
      const send = (type: string, body: string, status = 200) => { res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` }).end(body); return true; };
      if (host !== 'mail.google.com') return send('text/html', '<title>Sign in</title><h1>Sign in</h1>');
      if (gmail.broken === 'signed_out' || !at) { res.writeHead(302, { Location: 'https://accounts.google.com/signin' }).end(); return true; }
      if (gmail.broken === 'other_box' && at[1] !== '0') { res.writeHead(302, { Location: '/mail/u/0/' }).end(); return true; }
      const account = accounts[Number(at[1])] ?? accounts[0]!;
      if (url.searchParams.get('view') === 'att') {
        const mail = mails.get(url.searchParams.get('th')!);
        gmail.fetched.push(url.searchParams.get('th')!);
        gmail.onSource?.();
        if (!mail || gmail.broken === 'no_source') return send('text/html', 'Not here', 404);
        res.writeHead(302, { Location: `https://${gmail.broken === 'leads_away' ? 'files.evil.test' : 'mail-attachment.googleusercontent.com'}/attachment?th=${mail.id}` }).end();
        return true;
      }
      if (url.searchParams.has('q')) {
        const q = url.searchParams.get('q')!, sites = /from:\(([^)]*)\)/.exec(q)?.[1]!.split(' OR ') ?? [], days = Number(/newer_than:(\d+)d/.exec(q)?.[1] ?? 0);
        const threads = new Map<string, Kept[]>();
        for (const m of [...mails.values()].filter((m) => m.to === account).sort((a, b) => a.at - b.at)) { const key = m.thread ?? m.id; threads.set(key, [...threads.get(key) ?? [], m]); }
        // Like the real one, it also finds names and longer domains with those words in them. The order isn't by date.
        const found = [...threads.values()].filter((t) => gmail.broken === 'inbox_only' || t.some((m) => sites.some((s) => `${m.name} ${m.from}`.includes(s)) && m.at > Date.now() - days * 86_400_000));
        return send('application/json', JSON.stringify(found.map((t) => ({ id: t.at(-1)!.id, before: t.findLast((m) => !m.draft)?.id, unread: !t.at(-1)!.read, subject: t[0]!.subject ?? 'Hello', senders: t.map((m) => ({ name: m.name ?? 'Somebody', email: m.from })) }))));
      }
      // The real one is strict about what scripts may put in the page. It mustn't stand in our way.
      res.setHeader('Content-Security-Policy', "require-trusted-types-for 'script'; style-src 'none'");
      return send('text/html', `<!doctype html><title>Gmail</title><header role="banner"><a href="https://accounts.google.com/SignOutOptions" id="who">Account</a></header><div id="views"></div><script>
        const row = (m) => { const tr = document.createElement('tr'); tr.className = 'zA ' + (m.unread ? 'zE' : 'yO'); const who = tr.insertCell(), what = tr.insertCell();
          if (${gmail.broken !== 'no_senders'}) for (const s of m.senders) { const e = document.createElement('span'); e.setAttribute('email', s.email); e.setAttribute('name', s.name); e.textContent = s.name; who.append(e, ' '); }
          const w = document.createElement('span'); w.dataset.threadId = '#thread-f:1'; w.dataset.legacyThreadId = m.id; if (${gmail.broken !== 'no_ids'}) w.dataset.legacyLastMessageId = m.id; if (m.before && m.before !== m.id) w.dataset.legacyLastNonDraftMessageId = m.before; w.textContent = m.subject; what.append(w); return tr; };
        const view = (rows, hidden) => { const main = document.createElement('div'); main.setAttribute('role', 'main'); main.style.display = hidden ? 'none' : ''; const table = document.createElement('table'), body = document.createElement('tbody'); table.append(body); main.append(table);
          if (rows.length) body.append(...rows.map(row)); else if (${gmail.broken !== 'blank'}) { const none = document.createElement('div'); none.textContent = 'Nothing matched'; main.append(none); }
          if (${gmail.broken !== 'blank'}) { const foot = document.createElement('div'); foot.textContent = '1 GB used'; main.append(foot); }
          if (${gmail.broken === 'busy'}) main.setAttribute('aria-busy', 'true');
          if (${gmail.broken === 'moving'}) setInterval(() => { main.lastChild.textContent += '.'; }, 500);
          if (${gmail.broken === 'odd_rows'}) for (const tr of main.querySelectorAll('tr')) tr.className = 'other';
          return main; };
        const draw = async () => { if (${gmail.broken === 'nothing_shows'} || !location.hash.startsWith('#search/')) return;
          const q = decodeURIComponent(location.hash.slice(8).replace(/\\+/g, ' ')), found = await fetch('?q=' + encodeURIComponent(q)).then((r) => r.json());
          // Older lists stay in the page, hidden, and so do rows of the one that shows.
          const old = { id: 'abcdef0123456789', unread: true, subject: 'Your test results are ready', senders: [{ name: 'Clinic', email: 'clinic@private.test' }, { name: 'Site', email: 'old@www.peoplespotter.test' }] }, now = view(found);
          if (found.length && ${gmail.broken !== 'odd_rows'}) { const gone = row(old); gone.style.display = 'none'; now.querySelector('tbody').prepend(gone); }
          // It opens the place for a list before it fills it.
          if (${gmail.broken === 'late'}) { views.replaceChildren(view([old], true), view([])); setTimeout(() => views.replaceChildren(view([old], true), now), 4000); }
          else views.replaceChildren(view([old], true), ...(${gmail.broken === 'only_hidden'} ? [] : [now]));
          if (${gmail.broken === 'left'}) history.replaceState(null, '', '#inbox');
          if (${gmail.broken !== 'no_account'}) { document.title = 'Search results - ${account} - Gmail'; who.setAttribute('aria-label', 'Google Account: Quillon (${gmail.broken === 'two_accounts' ? 'second@example.com' : account})'); } };
        setTimeout(draw, 300); addEventListener('hashchange', draw);</script>`);
    }) as (...args: Parameters<RequestListener>) => boolean,
  };
  return gmail;
}
