/** Reads one email from its source: who really sent it, when it arrived, and the part with its text. Nothing here needs a page. */
import { onDomain } from '../core/hosts.ts';

type Header = [name: string, value: string];
/** More than any real message has on top. Longer ones aren't looked at, so nobody can keep the page busy with them. */
const MOST_HEAD = 200_000, MOST_VALUE = 10_000;

/** `odd`: something on top isn't a proper line, such as a second sender written in a way that is easy to miss. */
function split(source: string): { headers: Header[]; body: string; odd: boolean } {
  const top = source.slice(0, MOST_HEAD), at = /\r?\n\r?\n/.exec(top);
  if (!at && source.length > MOST_HEAD) return { headers: [], body: '', odd: true };
  const lines = (at ? top.slice(0, at.index) : source).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).filter(Boolean).map((line) => /^([!-9;-~]+)[ \t]*:[ \t]*(.*)$/.exec(line));
  return { headers: lines.flatMap((m): Header[] => (m ? [[m[1]!.toLowerCase(), m[2]!.trim()]] : [])), body: at ? source.slice(at.index + at[0].length) : '', odd: lines.includes(null) };
}
const all = (headers: Header[], name: string) => headers.filter(([n]) => n === name).map(([, v]) => v);

/**
 * One of the service's own notes without the remarks in brackets and without quotes. A sender picks some of the words in there,
 * so anything that could be read in two ways makes it null: quotes in a remark, or brackets and spaces in quotes.
 */
function bare(text: string): string | null {
  if (text.length > MOST_VALUE) return null;
  let out = '', deep = 0, quoted = false;
  for (const c of text) {
    if (c === '\\' || (c === '"' && deep) || (quoted && /[\s();,<>]/.test(c))) return null;
    if (c === '"') quoted = !quoted;
    else if (c === '(') { deep++; out += ' '; }
    else if (c === ')') { if (!deep--) return null; }
    else if (!deep) out += c;
  }
  return deep || quoted ? null : out;
}
const ADDRESS = /^[^\s@<>"(),;:]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/;
/** The one real address in a From line. The name in front of it is up to the sender, so it's never looked at. */
export function senderOf(from: string): { address: string; domain: string } | null {
  if (from.length > MOST_VALUE) return null;
  const text = from.replace(/"(?:[^"\\]|\\.)*"/g, ' ').replace(/\([^()]*\)/g, ' ').trim().toLowerCase();
  const address = /[<>]/.test(text) ? /^[^<>,"()]*<([^<>]*)>$/.exec(text)?.[1]?.trim() : text, m = ADDRESS.exec(address ?? '');
  return m ? { address: address!, domain: m[1]! } : null;
}

/** Whether two addresses are the same mailbox. Gmail ignores dots, and everything after a plus. */
export function sameBox(a: string, b: string): boolean {
  const box = (address: string) => { const [name = '', site = ''] = address.trim().toLowerCase().split('@'), g = /^(gmail|googlemail)\.com$/.test(site), short = name.replace(/\+.*$/, ''); return `${g ? short.replace(/\./g, '') : short}@${g ? 'gmail.com' : site}`; };
  return box(a) === box(b);
}

/** The service passing it on to itself, and the service getting it from outside. */
const INSIDE = /^by\s+[0-9a-f.:]+\s+with\s+SMTP\s+id\s/i;
const arrival = (receiver: string) => new RegExp(`^from\\s+\\S+\\s+by\\s+${receiver.replaceAll('.', '\\.')}\\s+with\\s+E?SMTPS?\\s+id\\s`, 'i');
/** One belongs to the other: the same domain, or a part of it. */
const related = (a: string, b: string) => onDomain(a, [b]) || onDomain(b, [a]);

/**
 * The domain in From, if the mail service itself found that the message really comes from there: by its own verdict (dmarc), or by
 * a signature that belongs to that domain. Being allowed to send it (spf) isn't enough, because that says nothing about From.
 * Empty when it found neither. Null when its notes aren't as we know them, so nothing can be said.
 *
 * A sender can put such notes in too. Only those of the last arrival count: the first one there is, right below the line that
 * says that the service got it from outside. Any other server above that means that it came in some other way.
 */
function provenBy(headers: Header[], receiver: string, from: string): string[] | null {
  const got = headers.findIndex(([n, v]) => n === 'received' && !INSIDE.test(bare(v) ?? '')), at = headers.findIndex(([n]) => n === 'authentication-results');
  if (got < 0 || at < got || !arrival(receiver).test(bare(headers[got]![1]) ?? '')) return null;
  // Above it is only what the service adds, never something of the sender's.
  if (headers.slice(0, got).some(([n]) => !/^(delivered-to|received|return-path|x-.*|arc-.*)$/.test(n)) || headers.slice(got + 1, at).some(([n]) => n !== 'received-spf')) return null;
  const [who, ...rest] = (bare(headers[at]![1]) ?? '').toLowerCase().split(';').map((r) => r.trim());
  if (who !== receiver || !rest.length) return null;
  const results: { how: string; result: string; more: Map<string, string> }[] = [];
  for (const r of rest) {
    const m = /^([a-z0-9-]+)=([a-z]+)((?:\s+[a-z]+(?:\.[a-z-]+)?=\S*)*)$/.exec(r), more = (m?.[3]!.trim().split(/\s+/) ?? []).filter(Boolean).map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)] as const);
    if (!m || new Map(more).size < more.length) return null;
    results.push({ how: m[1]!, result: m[2]!, more: new Map(more) });
  }
  const dmarc = results.filter((r) => r.how === 'dmarc');
  if (dmarc.length > 1 || results.filter((r) => r.how === 'spf').length > 1) return null;
  const backs = (domain = '') => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) && related(domain, from);
  const passed = dmarc[0]?.result === 'pass' ? backs(dmarc[0].more.get('header.from'))
    : dmarc[0]?.result !== 'fail' && results.some((r) => r.how === 'dkim' && r.result === 'pass' && backs((r.more.get('header.i') ?? r.more.get('header.d'))?.split('@').at(-1)));
  return passed ? [from] : [];
}

export interface Head {
  from: ReturnType<typeof senderOf>; /** The only one it's written to. */ to: string | null; proof: string[] | null;
  /** When the mail service got it, never what the sender says. */ at: number;
  /** It never arrived: something the person wrote. Then this is their own date, or the end of time. */ sent?: number;
}
export function headOf(source: string, receiver: string): Head {
  const { headers, odd } = split(source), only = (name: string) => { const found = all(headers, name); return found.length === 1 ? senderOf(found[0]!) : null; };
  const from = only('from'), received = all(headers, 'received');
  return {
    from, to: only('to')?.address ?? null, at: Date.parse(received[0]?.split(';').at(-1)?.trim() ?? ''), proof: odd || !from ? null : provenBy(headers, receiver, from.domain),
    ...(!odd && headers.length > 0 && !received.length && { sent: Date.parse(all(headers, 'date')[0] ?? '') || Infinity }),
  };
}

/** The text of the message in the form it's best read in. */
export function pick(source: string, depth = 0): { html: boolean; text: string } | null {
  const { headers, body } = split(source), type = all(headers, 'content-type')[0] ?? 'text/plain', kind = type.split(';')[0]!.trim().toLowerCase();
  const setting = (name: string) => { const m = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^\\s;]+))`, 'i').exec(type); return m?.[1] ?? m?.[2]; };
  if (kind.startsWith('multipart/')) {
    const line = setting('boundary');
    if (!line || depth > 5) return null;
    // Every second piece says whether the message ends there. Mail programs show nothing of what comes after that.
    const pieces = `\n${body}`.split(new RegExp(`\\n--${line.replace(/[^\w]/g, '\\$&')}(?:(--)|[ \\t]*\\r?(?=\\n|$))`)), end = pieces.findIndex((p, i) => i % 2 === 1 && p);
    const parts = pieces.slice(1, end < 0 ? undefined : end).filter((_, i) => i % 2 === 1).flatMap((p) => pick(p, depth + 1) ?? []);
    return parts.find((p) => p.html) ?? parts[0] ?? null;
  }
  // Something with a name is a file, also when it's meant to be shown in between.
  const place = all(headers, 'content-disposition')[0] ?? '';
  if (!['text/html', 'text/plain'].includes(kind) || /^attachment/i.test(place) || /;\s*(file)?name\*?(\d+\*?)?\s*=/i.test(`${place};${type}`)) return null;
  const how = (all(headers, 'content-transfer-encoding')[0] ?? '').toLowerCase();
  let raw = body;
  if (how === 'base64') try { raw = atob(body.replace(/[^A-Za-z0-9+/]/g, '')); } catch { return null; }
  if (how === 'quoted-printable') raw = body.replace(/(?<![ \t])[ \t]+$/gm, '').replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  let decoder = new TextDecoder();
  try { decoder = new TextDecoder(setting('charset') ?? 'utf-8'); } catch { /* A name nobody knows. */ }
  return { html: kind === 'text/html', text: decoder.decode(bytes) };
}
