import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { api, ApiError, type Profile, type View } from './api.ts';
import { Icon, Oops, useAction } from './parts.tsx';
import { Saved, Section } from './rows.tsx';
import type { ScreenProps } from './screens.tsx';
import { FIELD_NAMES } from './words.ts';

type Key = keyof Profile;
type Errors = Partial<Record<string, string>>;
type Part = 'name' | 'names' | 'birth' | 'address' | 'cities' | 'phone' | 'email' | 'emails';
/** Which row holds a detail, so a link such as #/profile/zip opens the right one. */
const HOME: Record<string, Part> = { first_name: 'name', middle_name: 'name', last_name: 'name', birth_year: 'birth', birth_date: 'birth', street: 'address', city: 'address', state: 'address', zip: 'address', phone: 'phone', email: 'email' };
const PROBLEMS: Errors = { zip: 'Use the five-digit ZIP code', email: 'Check this email address', birth_date: 'That day doesn’t exist', birth_year: 'Use four digits, such as 1971', other_emails: 'One of these isn’t an email address' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const STATES = 'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,DC District of Columbia,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,PA Pennsylvania,PR Puerto Rico,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming'.split(',').map((s) => [s.slice(0, 2), s.slice(3)] as const);

/* ---------- The questions, shared by the first visit and the edit forms ---------- */
interface Ask { p: Profile | null; errors: Errors }
function Text({ p, errors, k, label, auto, hint, needed, ...rest }: Ask & { k: Key; label: string; auto: string; hint?: string; needed?: boolean; type?: string; inputMode?: 'numeric' | 'tel'; maxLength?: number }) {
  return <label className="field"><span>{label}{!needed && <em> (optional)</em>}</span><input name={k} autoComplete={auto} required={needed} defaultValue={(p?.[k] as string) ?? ''} aria-invalid={!!errors[k]} maxLength={200} {...rest} />{errors[k] ? <small className="bad">{errors[k]}</small> : hint && <small>{hint}</small>}</label>;
}
const NameAsk = (a: Ask) => <div className="asking three"><Text {...a} k="first_name" label="First name" auto="given-name" needed /><Text {...a} k="middle_name" label="Middle name" auto="additional-name" /><Text {...a} k="last_name" label="Last name" auto="family-name" needed /></div>;
function PlaceAsk(a: Ask) {
  const saved = a.p?.state ?? '';
  return <label className="field"><span>State</span><select name="state" autoComplete="address-level1" required defaultValue={saved} aria-invalid={!!a.errors.state}><option value="">Choose a state</option>{saved && !STATES.some(([c]) => c === saved) && <option>{saved}</option>}{STATES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select>{a.errors.state && <small className="bad">{a.errors.state}</small>}</label>;
}
const CityAsk = (a: Ask) => <div className="asking"><Text {...a} k="city" label="City" auto="address-level2" needed /><PlaceAsk {...a} /></div>;
const AddressAsk = (a: Ask) => <><Text {...a} k="street" label="Street address" auto="street-address" /><div className="asking three"><Text {...a} k="city" label="City" auto="address-level2" needed /><PlaceAsk {...a} /><Text {...a} k="zip" label="ZIP code" auto="postal-code" inputMode="numeric" maxLength={5} /></div></>;
/** Three plain boxes instead of a calendar. Only the year is needed. */
function BirthAsk({ p, errors }: Ask) {
  const [, month = '', day = ''] = p?.birth_date?.split('-') ?? [];
  const bad = errors.birth_date ?? errors.birth_year;
  return (
    <fieldset className="birth"><legend>Birth date</legend>
      <label className="field"><span>Month</span><select name="month" autoComplete="bday-month" defaultValue={month}><option value="">Not given</option>{MONTHS.map((m, i) => <option key={m} value={String(i + 1).padStart(2, '0')}>{m}</option>)}</select></label>
      <label className="field"><span>Day</span><input name="day" autoComplete="bday-day" inputMode="numeric" maxLength={2} pattern="[0-9]{1,2}" title="One or two digits" defaultValue={day.replace(/^0/, '')} aria-invalid={!!errors.birth_date} /></label>
      <label className="field"><span>Year</span><input name="birth_year" autoComplete="bday-year" inputMode="numeric" maxLength={4} required defaultValue={p?.birth_year ?? ''} aria-invalid={!!errors.birth_year} /></label>
      <small className={bad ? 'bad' : ''} role={bad ? 'alert' : undefined}>{bad ?? 'Only the year is needed. It tells you apart from people with your name. A few sites ask for the full date.'}</small>
    </fieldset>
  );
}
const EmailAsk = (a: Ask) => <Text {...a} k="email" label="Email for opt-outs" auto="email" type="email" needed hint="Sites send their confirmation links here." />;
const PhoneAsk = (a: Ask) => <Text {...a} k="phone" label="Phone" auto="tel" type="tel" inputMode="tel" />;

/** Add and remove one at a time. A city can keep its comma: "Springfield, IL". */
function ListAsk({ p, errors, k, label, example }: Ask & { k: 'other_names' | 'past_cities' | 'other_emails'; label: string; example: string }) {
  const [items, setItems] = useState<string[]>(p?.[k] ?? []);
  const [text, setText] = useState('');
  const add = () => { const t = text.trim(); if (t) setItems([...items.filter((i) => i !== t), t]); setText(''); };
  return (
    <div className="field">
      {items.length > 0 && <ul className="chips">{items.map((i) => <li key={i}>{i}<button type="button" aria-label={`Remove ${i}`} onClick={() => setItems(items.filter((x) => x !== i))}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17" /></svg></button></li>)}</ul>}
      <input type="hidden" name={k} value={JSON.stringify(text.trim() ? [...items.filter((i) => i !== text.trim()), text.trim()] : items)} />
      <label htmlFor={`new-${k}`}><span>{label}</span></label>
      <div className="adding"><input id={`new-${k}`} type={k === 'other_emails' ? 'email' : 'text'} value={text} placeholder={example} maxLength={200} autoComplete="off" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && text.trim()) { e.preventDefault(); add(); } }} /><button className="btn calm" type="button" onClick={add}>Add</button></div>
      {errors[k] && <small className="bad">{errors[k]}</small>}
    </div>
  );
}

/** Turns a form into a full profile. Anything the form doesn't ask about stays as it was. */
function read(form: FormData, p: Profile | null): { body: Record<string, unknown>; errors: Errors } {
  const body: Record<string, unknown> = { ...p }, errors: Errors = {};
  for (const [k, raw] of form) {
    const v = String(raw).trim();
    if (['other_names', 'past_cities', 'other_emails'].includes(k)) body[k] = JSON.parse(v);
    else if (k !== 'month' && k !== 'day') { if (v) body[k] = v; else delete body[k]; }
  }
  if (form.has('month')) {
    const [month, day, year] = ['month', 'day', 'birth_year'].map((k) => String(form.get(k)).trim()) as [string, string, string];
    if (!/^(19|20)\d{2}$/.test(year) || Number(year) > new Date().getFullYear()) errors.birth_year = PROBLEMS.birth_year;
    else if (!month !== !day) errors.birth_date = 'Add both the month and the day, or leave both out';
    if (month && day) body.birth_date = `${year}-${month}-${day.padStart(2, '0')}`; else delete body.birth_date;
  }
  return { body, errors };
}

function useProfileForm(p: Profile | null, refresh: () => void, done: () => void) {
  const [errors, setErrors] = useState<Errors>({});
  const { busy, error, run } = useAction(refresh);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { body, errors: found } = read(new FormData(e.currentTarget), p);
    setErrors(found);
    if (Object.keys(found).length) return;
    void run(() => api('profile', body).catch((x: ApiError) => { setErrors(Object.fromEntries(Object.entries(x.fields ?? {}).map(([k, m]) => [k, PROBLEMS[k] ?? m]))); throw x; })).then((ok) => { if (ok) done(); });
  };
  return { errors, busy, error, submit };
}

/* ---------- The page ---------- */
const Promise3 = () => (
  <section className="box safe" aria-label="How your details are kept">
    <ul>
      <li><Icon name="lock" /><div><h3>Kept on this computer</h3><p>Encrypted, with the key in this computer’s keychain. Zephorget has no servers.</p></div></li>
      <li><Icon name="listed" /><div><h3>Claude sees the basics</h3><p>Your names, cities, state and birth year, to find you. Like any message to Claude, that goes to Anthropic.</p></div></li>
      <li><Icon name="send" /><div><h3>Sites get what you approve</h3><p>You see every detail on Review before it’s sent.</p></div></li>
    </ul>
    <p>Zephorget never asks for a Social Security number, an ID or your relatives’ names.</p>
  </section>
);

export function ProfileScreen({ view, refresh, ask, open }: ScreenProps & { open?: string }) {
  const [fresh, setFresh] = useState(false);
  if (!view.profile) return <div className="sections"><Promise3 /><Start refresh={refresh} done={() => setFresh(true)} /></div>;
  return <div className="sections">
    {fresh && <section className="box"><div className="pad acts"><p role="status">Saved. Claude has what it needs to look for you. You can add more below whenever you like.</p><button className="btn" type="button" onClick={() => { setFresh(false); ask('Find my listings'); }}>Find my listings</button></div></section>}
    <Promise3 />
    <Details view={view} p={view.profile} refresh={refresh} open={open} />
  </div>;
}

function Start({ refresh, done }: { refresh: () => void; done: () => void }) {
  const { errors, busy, error, submit } = useProfileForm(null, refresh, done);
  const a = { p: null, errors };
  return (
    <form onSubmit={submit} className="sections">
      <Section title="Who to look for" text="Just enough to find you and tell you apart from people with the same name."><div className="editor"><NameAsk {...a} /><BirthAsk {...a} /></div></Section>
      <Section title="Where you live" text="Sites list people by city. Your street address can wait until a site needs it."><div className="editor"><CityAsk {...a} /></div></Section>
      <Section title="How sites reach you" text="It’s only given to a site when you approve an opt-out."><div className="editor"><EmailAsk {...a} /></div></Section>
      <Oops>{Object.keys(errors).length ? '' : error}</Oops>
      <div className="acts"><button className="btn" type="submit" disabled={busy}>Save details</button><span className="soft">You can change or delete this at any time.</span></div>
    </form>
  );
}

function Details({ view, p, refresh, open }: { view: View; p: Profile; refresh: () => void; open?: string }) {
  const [editing, setEditing] = useState<Part | null>(null);
  const [saved, setSaved] = useState<Part | null>(null);
  useEffect(() => { const part = open && HOME[open]; if (part) { setEditing(part); requestAnimationFrame(() => document.getElementById(`part-${part}`)?.scrollIntoView({ block: 'center' })); } }, [open]);
  const close = (part: Part, ok: boolean) => { setEditing(null); setSaved(ok ? part : null); setTimeout(() => document.getElementById(`edit-${part}`)?.focus()); };
  /** Sites on Review that can't be approved until a detail is added. */
  const waiting = (keys: string[]) => view.review.flatMap((r) => {
    const gaps = [...new Set(r.steps.flatMap((s) => s.details.filter((d) => !d.value && keys.includes(d.field)).map((d) => FIELD_NAMES[d.field]!.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()))))];
    return gaps.length ? [`${r.broker} is waiting for your ${gaps.join(' and ')}.`] : [];
  });
  const approved = view.brokers.some((b) => b.listings.some((l) => l.approved));
  const claude = view.brokers.filter((b) => b.tier === 'agent');
  const asked = (key: string) => { const n = claude.filter((b) => (b.asks as string[]).includes(key)).length; return n ? `${n === claude.length ? 'All' : `${n} of the`} ${claude.length} sites Claude handles may ask for it.` : ''; };
  const row = (part: Part, title: string, value: ReactNode, sees: 'claude' | 'you' | 'both', why: string, form: (a: Ask) => ReactNode, more: { hidden?: ReactNode; keys?: string[] } = {}) => (
    <Detail key={part} part={part} title={title} value={value} sees={sees} why={why} form={form} hidden={more.hidden} waiting={waiting(more.keys ?? [])} warn={approved && !!more.keys} p={p} refresh={refresh}
      editing={editing === part} blocked={editing !== null && editing !== part} saved={saved === part} onEdit={() => { setSaved(null); setEditing(part); }} onClose={(ok) => close(part, ok)} />
  );
  const list = (items: string[]) => items.length > 0 && <ul className="chips">{items.map((i) => <li key={i}>{i}</li>)}</ul>;
  const place = `${p.city}, ${p.state}${p.zip ? ` ${p.zip}` : ''}`;
  const birthday = p.birth_date && new Date(`${p.birth_date}T12:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  return <>
    <Section title="About you" text="Used to find your listings and tell you apart from people with the same name.">
      {row('name', 'Name', [p.first_name, p.middle_name, p.last_name].filter(Boolean).join(' '), 'claude', '', (a) => <NameAsk {...a} />, { keys: ['first_name', 'middle_name', 'last_name'] })}
      {row('names', 'Other names', list(p.other_names), 'claude', 'A maiden name or nickname can turn up listings you’d miss.', (a) => <ListAsk {...a} k="other_names" label="Add a name" example="Maiden name or nickname" />)}
      {row('birth', 'Birth date', birthday || p.birth_year, 'both', p.birth_date ? 'Claude sees only the year while searching.' : `Only the year, so far. ${asked('birth_date')}`, (a) => <BirthAsk {...a} />, { hidden: birthday && `•••• ••, ${p.birth_year}`, keys: ['birth_date'] })}
    </Section>
    <Section title="Where you’ve lived" text="Sites list people by city, and old addresses stay up for years.">
      {row('address', 'Address', <>{p.street && <>{p.street}<br /></>}{place}</>, 'both', p.street ? 'Claude sees only the city and state while searching.' : `No street address yet. ${asked('street')}`, (a) => <AddressAsk {...a} />, { hidden: p.street && <>•••••••••<br />{place}</>, keys: ['street', 'city', 'state', 'zip'] })}
      {row('cities', 'Past cities', list(p.past_cities), 'claude', 'Old listings often show a city you’ve left.', (a) => <ListAsk {...a} k="past_cities" label="Add a city" example="Springfield, IL" />)}
    </Section>
    <Section title="How sites reach you" text="Only given to a site as part of an opt-out you approve.">
      {row('email', 'Email', p.email, 'you', 'Sites send their confirmation links here.', (a) => <EmailAsk {...a} />, { keys: ['email'] })}
      {row('phone', 'Phone', p.phone, 'you', p.phone ? '' : asked('phone'), (a) => <PhoneAsk {...a} />, { hidden: p.phone && `••• ••${p.phone.replace(/\D/g, '').slice(-2)}`, keys: ['phone'] })}
      {/* Nothing uses these yet, so they're only shown to someone who already added some and may want to remove them. */}
      {p.other_emails.length > 0 && row('emails', 'Other emails', list(p.other_emails), 'you', 'Nothing uses these yet. You can remove them.', (a) => <ListAsk {...a} k="other_emails" label="Add an email" example="name@example.com" />)}
    </Section>
  </>;
}

const SEES = { claude: ['listed', 'Claude uses this to search'], you: ['lock', 'Private until you approve'], both: ['lock', 'Partly private until you approve'] } as const;

function Detail({ part, title, value, hidden, sees, why, waiting, warn, form, p, refresh, editing, blocked, saved, onEdit, onClose }: {
  part: Part; title: string; value: ReactNode; hidden?: ReactNode; sees: keyof typeof SEES; why: string; waiting: string[]; /** Changing this can undo an approval. */ warn: boolean; form: (a: Ask) => ReactNode; p: Profile; refresh: () => void;
  editing: boolean; blocked: boolean; saved: boolean; onEdit: () => void; onClose: (saved: boolean) => void;
}) {
  const [show, setShow] = useState(false);
  const [icon, text] = SEES[sees];
  if (editing) return <div id={`part-${part}`}><Editor title={title} titled={!['birth', 'email', 'phone'].includes(part)} warn={warn} form={form} p={p} refresh={refresh} onClose={onClose} /></div>;
  return (
    <div className="row detail" id={`part-${part}`}>
      <h3>{title}<Saved on={saved} /></h3>
      <div className="value">
        {value ? <div>{hidden && !show ? hidden : value}{hidden && <> <button className="plain" type="button" aria-label={`${show ? 'Hide' : 'Show'} ${title.toLowerCase()}`} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button></>}</div> : <div className="soft">Not added</div>}
        {waiting.map((w) => <p key={w} className="flag">{w}</p>)}
        {why && <p>{why}</p>}
        <p className="sees"><Icon name={icon} />{text}</p>
      </div>
      <div className="control"><button className="btn calm" type="button" id={`edit-${part}`} aria-label={`${value ? 'Edit' : 'Add'} ${title.toLowerCase()}`} disabled={blocked} onClick={onEdit}>{value ? 'Edit' : 'Add'}</button></div>
    </div>
  );
}

function Editor({ title, titled, warn, form, p, refresh, onClose }: { title: string; /** False when the question already carries the title. */ titled: boolean; warn: boolean; form: (a: Ask) => ReactNode; p: Profile; refresh: () => void; onClose: (saved: boolean) => void }) {
  // What was saved when editing began, so a background update can't change the form under the person.
  const [start] = useState(p);
  const { errors, busy, error, submit } = useProfileForm(start, refresh, () => onClose(true));
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => box.current!.querySelector<HTMLElement>('input:not([type=hidden]), select')?.focus({ preventScroll: true }), []);
  const keys = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(false); };
  return (
    <form className="editor" ref={box} onSubmit={submit} onKeyDown={keys} aria-label={title}>
      {titled && <h3>{title}</h3>}
      {form({ p: start, errors })}
      <Oops>{Object.keys(errors).length ? '' : error}</Oops>
      <div className="acts"><button className="btn" type="submit" disabled={busy}>Save</button><button className="btn calm" type="button" onClick={() => onClose(false)}>Cancel</button>{warn && <span className="soft">An opt-out you’ve approved needs approving again if it uses something you change.</span>}</div>
    </form>
  );
}
