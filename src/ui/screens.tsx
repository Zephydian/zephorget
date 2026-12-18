import { useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, type Broker, type Profile, type Review, type Settings, type Site, type View } from './api.ts';
import { Box, Hero, Logo, Mark, Name, Oops, Out, useAction } from './parts.tsx';
import { Wipe } from './wipe.tsx';
import { brokerLine, date, day, EVENTS, FIELD_NAMES, moment, note } from './words.ts';

export interface ScreenProps { view: View; refresh: () => void; ask: (text: string) => void }
const COUNT = ['', 'One thing needs you', 'Two things need you', 'Three things need you'];

/* ---------- Home ---------- */
interface Task { title: string; text: string; button: string; href?: string; say?: string }

function tasks({ profile, review, needs, due, brokers }: View): Task[] {
  if (!profile) return [
    { title: 'Add your details', text: 'Name, city, birth year and an email. Nothing goes to any site until you approve it.', button: 'Add details', href: '#/profile' },
    { title: 'Find your listings', text: 'Ask Claude in the chat, or check the sites yourself.', button: 'See all sites', href: '#/brokers' },
  ];
  const list: Task[] = [];
  const asking = review.filter((r) => r.needs);
  const fresh = review.filter((r) => !r.needs && !r.unsearched);
  const unsearched = review.filter((r) => !r.needs && r.unsearched);
  const sure = fresh.filter((r) => r.ticked).length;
  if (fresh.length) list.push({ title: `Review ${fresh.length} ${fresh.length === 1 ? 'listing' : 'listings'}`, text: sure === fresh.length ? (sure === 1 ? 'It looks like you' : 'They all look like you') : `${sure} ${sure === 1 ? 'looks' : 'look'} like you, ${fresh.length - sure} might be someone else`, button: 'Review listings', href: '#/review' });
  if (unsearched.length) list.push({ title: unsearched.length === 1 ? `${unsearched[0]!.broker} can’t look you up` : `${unsearched.length} sites can’t look you up`, text: 'Decide whether to ask them to remove you anyway', button: 'Decide', href: '#/review' });
  for (const r of asking.filter((x) => x.needs!.fields.length && !x.needs!.manual)) list.push({ title: `${r.broker} wants your ${r.needs!.fields.map((f) => FIELD_NAMES[f]!.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())).join(' and ')}`, text: 'You hadn’t approved that, so Claude stopped', button: 'Decide', href: '#/review' });
  for (const s of needs.filter((n) => !asking.some((r) => r.listing_id === n.listing_id && !r.needs!.manual && r.needs!.fields.length))) list.push({ title: `${s.name} needs you`, text: s.why ?? 'Claude stopped here', button: 'See what’s needed', href: `#/brokers/${s.broker_id}` });
  if (due.length) list.push({ title: `${due.length} ${due.length === 1 ? 'check is' : 'checks are'} due`, text: 'See whether these sites let you go', button: 'Ask Claude to check', say: 'Please do the checks that are due.' });
  if (brokers.every((b) => b.search === 'not_started')) list.push({ title: 'Find your listings', text: 'Claude searches each site and shows you what it finds', button: 'Find my listings', say: 'Find my listings' });
  return list;
}

export function Home({ view, ask }: ScreenProps) {
  const list = tasks(view);
  const shown = list.slice(0, 3);
  return (
    <div className="grid">
      {!view.profile && <div className="c12"><Hero /></div>}
      <div className={`needs c12 ${list.length ? 'on' : ''}`}>
        <section className="box">
          {list.length ? <>
            <header><h2>{view.profile ? COUNT[list.length] ?? `${list.length} things need you` : 'Get started'}</h2>{list.length > 3 && <a href="#/brokers" style={{ color: '#fff' }}>See all</a>}</header>
            <ul className="rows todo">{shown.map((t, i) => (
              <li key={t.title}><h3>{t.title}</h3><p>{t.text}</p>
                <button className={i ? 'btn' : 'btn go'} type="button" onClick={() => (t.say ? ask(t.say) : location.assign(t.href!))}>{t.button}</button></li>
            ))}</ul>
          </> : <div className="rest"><Mark /><div><strong>Nothing needs you</strong><p>{view.next[0] ? `You can close this. The next check is ${date(view.next[0].at)}.` : 'You can close this.'}</p></div></div>}
        </section>
      </div>
      <Wipe groups={view.groups} />
      <Box title="Coming up" className="c5"><ol className="rows next">
        {view.next.slice(0, 5).map((n) => <li key={n.at + n.kind}><time>{date(n.at)}</time><b>{n.names.length > 1 ? `${n.names.length} sites` : n.names[0]}</b><span>{n.kind === 'confirm' ? 'See if you’re gone' : 'Make sure you’re still gone'}</span></li>)}
        {!view.next.length && <li className="empty">Checks are scheduled after your first opt-out</li>}
      </ol></Box>
      <Box title="Recent activity" className="c7"><ol className="rows log">
        {view.log.slice(0, 6).map((e, i) => <li key={e.at + i}><time>{moment(e.at)}</time><span><b>{e.name}</b> {EVENTS[e.kind] ?? e.kind}</span></li>)}
        {!view.log.length && <li className="empty">Everything that happens shows up here</li>}
      </ol></Box>
    </div>
  );
}

/* ---------- Review and approve ---------- */
const blocked = (r: Review) => r.needs?.manual ? 'It asked for something Zephorget never shares. Finish this one by hand from Brokers.' : '';
const missing = (r: Review) => [...new Set(r.steps.flatMap((s) => s.details.filter((d) => !d.value).map((d) => FIELD_NAMES[d.field]!)))];

export function ReviewScreen({ view, refresh, ask }: ScreenProps) {
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [approved, setApproved] = useState(0);
  const { busy, error, run } = useAction(refresh);
  const single = view.settings.approval_mode === 'every_submission';
  const ready = (r: Review) => !blocked(r) && !missing(r).length;
  const on = (r: Review) => ready(r) && (ticks[r.listing_id] ?? (r.ticked && !single));
  const chosen = view.review.filter(on);
  const approve = (ids: string[]) => void run(() => api('approve', { listing_ids: ids })).then((ok) => { if (ok) { setApproved(ids.length); setTicks({}); } });
  if (!view.profile) return <Empty title="Nothing to review yet" text="Add your details first, so you can see exactly what each site would receive."><a className="btn go-link" href="#/profile">Add details</a></Empty>;
  return (
    <div className="stack narrow">
      {approved > 0 && <Box><div className="pad acts"><p>{approved === 1 ? 'One opt-out is' : `${approved} opt-outs are`} approved. Claude can send {approved === 1 ? 'it' : 'them'} now.</p><button className="btn" type="button" onClick={() => { setApproved(0); ask('I’ve approved some opt-outs. Please send them.'); }}>Ask Claude to start</button></div></Box>}
      {!view.review.length ? !approved && <Empty title="Nothing to review" text="When a site lists you, you’ll see it here before anything is sent." /> : <>
        <p className="lede" style={{ margin: 0 }}>This is everything each site would receive. Nothing is sent until you approve it. An approval works once and lasts 7 days.</p>
        {view.review.map((r) => <ReviewItem key={r.listing_id} r={r} broker={view.brokers.find((b) => b.listings.some((l) => l.listing_id === r.listing_id))!} on={on(r)} ready={ready(r)} single={single} busy={busy}
          onTick={(v) => setTicks({ ...ticks, [r.listing_id]: v })} onApprove={() => approve([r.listing_id])} onDismiss={() => void run(() => api('resolve', { listing_id: r.listing_id, event: 'dismiss' }))} />)}
        <Oops>{error}</Oops>
        {!single && <div className="bottom"><button className="btn" type="button" disabled={busy || !chosen.length} onClick={() => approve(chosen.map((r) => r.listing_id))}>{chosen.length ? `Approve ${chosen.length} ${chosen.length === 1 ? 'opt-out' : 'opt-outs'}` : 'Tick a listing to approve it'}</button><span className="soft">By approving, you agree to the statements shown for {chosen.length === 1 ? 'this site' : 'these sites'}.</span></div>}
      </>}
    </div>
  );
}

function ReviewItem({ r, broker, on, ready, single, busy, onTick, onApprove, onDismiss }: { r: Review; broker: Broker; on: boolean; ready: boolean; single: boolean; busy: boolean; onTick: (v: boolean) => void; onApprove: () => void; onDismiss: () => void }) {
  const details = new Map(r.steps.flatMap((s) => s.details.map((d) => [d.field, d.value] as const)));
  const promises = [...new Set(r.steps.flatMap((s) => s.attestation ?? []))];
  const extra = r.needs?.fields ?? [];
  const gaps = missing(r);
  const link = broker.listings.find((l) => l.listing_id === r.listing_id)?.url;
  return (
    <Box>
      <div className="pick">
        {single ? <span /> : <input type="checkbox" id={r.listing_id} checked={on} disabled={!ready} onChange={(e) => onTick(e.target.checked)} />}
        <Logo id={broker.id} name={broker.name} />
        <label htmlFor={single ? undefined : r.listing_id}><h2>{r.broker}</h2>{r.unsearched ? <span className="soft">Can’t look you up. Ask anyway?</span> : <span className={r.match === 'strong' ? 'soft' : 'flag'}>{r.match === 'strong' ? 'Looks like you' : 'Might be someone else'}</span>}</label>
        <button className="btn calm" type="button" disabled={busy} onClick={onDismiss}>{r.unsearched ? 'Don’t ask' : 'Not me'}</button>
      </div>
      <dl className="facts">
        <dt>{r.unsearched ? 'About this site' : 'What it shows'}</dt><dd>{r.shown}{link && <> <Out href={link}>Open the listing</Out></>}</dd>
        {r.unsearched ? <><dt>If you ask</dt><dd>The site gets the details below even if it never had a record of you.</dd></> : <><dt>Why it’s a match</dt><dd>{r.reason}</dd></>}
        {r.needs?.note && <><dt>What happened</dt><dd>{r.needs.note}</dd></>}
      </dl>
      <dl className="facts" aria-label={`What ${r.broker} would receive`}>
        {[...details].map(([f, v]) => <Pair key={f} name={FIELD_NAMES[f]! + (extra.includes(f) ? ' (new)' : '')}>{v ?? <a className="link" href="#/profile">Add this to your profile</a>}</Pair>)}
      </dl>
      <dl className="facts"><dt>You confirm that</dt><dd>{promises.map((p) => <p key={p}>{p}</p>)}</dd></dl>
      {(blocked(r) || gaps.length > 0 || single) && <div className="pad acts">
        {blocked(r) ? <p>{blocked(r)}</p> : gaps.length ? <p>Can’t be approved until your profile has: {gaps.join(', ').toLowerCase()}.</p> : <button className="btn" type="button" disabled={busy} onClick={onApprove}>Approve this opt-out</button>}
      </div>}
    </Box>
  );
}
const Pair = ({ name, children }: { name: string; children: ReactNode }) => <><dt>{name}</dt><dd>{children}</dd></>;
const Empty = ({ title, text, children }: { title: string; text: string; children?: ReactNode }) => <Box className="narrow"><div className="rest"><Mark /><div><strong>{title}</strong><p>{text}</p>{children && <div className="acts" style={{ marginTop: '1rem' }}>{children}</div>}</div></div></Box>;

/* ---------- Brokers ---------- */
export function Brokers({ view, refresh, open }: ScreenProps & { open?: string }) {
  // Sites with no public search can't say whether they list you, so they aren't counted.
  const has = (f: (b: Broker) => boolean) => view.brokers.filter((b) => b.lookup === 'search' && f(b)).length;
  const tally = [['List you, or did', has((b) => b.listings.some((l) => l.status !== 'not_me'))], ['Don’t list you', has((b) => b.search !== 'not_started' && b.search !== 'couldnt_check' && !b.listings.some((l) => l.status !== 'not_me'))], ['Couldn’t check', has((b) => b.search === 'couldnt_check' && !b.listings.length)], ['Not searched yet', has((b) => b.search === 'not_started')]] as const;
  return (
    <div className="stack">
      <Box title="Searches"><div className="pad">
        <div className="bar" aria-hidden="true">{tally.map(([t, n], i) => n > 0 && <i key={t} className={`k${i}`} style={{ flex: n }} />)}</div>
        <ul className="tally">{tally.map(([t, n], i) => <li key={t}><i className={`k${i}`} /><b className="num">{n}</b>{t}</li>)}</ul>
      </div></Box>
      {view.profile?.state === 'CA' && <Drop done={view.settings.drop_done === 'yes'} refresh={refresh} />}
      <Box title="Claude does these"><Legend />{view.brokers.filter((b) => b.tier === 'agent').map((b) => <BrokerRow key={b.id} b={b} refresh={refresh} open={b.id === open} />)}</Box>
      {view.brokers.some((b) => b.tier === 'manual') && <Box title="You do these by hand">{view.brokers.filter((b) => b.tier === 'manual').map((b) => <BrokerRow key={b.id} b={b} refresh={refresh} open={b.id === open} />)}</Box>}
    </div>
  );
}

function Drop({ done, refresh }: { done: boolean; refresh: () => void }) {
  const { run, error } = useAction(refresh);
  return <Box title="California’s one-stop request"><div className="pad stack"><p className="soft" style={{ maxWidth: '62ch' }}>California has a free state service called DROP. One request asks hundreds of registered data brokers to delete your details. You send it yourself, because the state checks that you live there.</p>
    <div className="acts"><Out href="https://consumer.drop.privacy.ca.gov">Open DROP</Out><button className="btn calm" type="button" onClick={() => void run(() => api('settings', { drop_done: done ? 'no' : 'yes' }))}>{done ? 'Done. Undo' : 'I’ve sent it'}</button></div><Oops>{error}</Oops></div></Box>;
}

function BrokerRow({ b, refresh, open }: { b: Broker; refresh: () => void; open: boolean }) {
  const { busy, error, run } = useAction(refresh);
  const [link, setLink] = useState('');
  const post = (path: string, body: unknown) => () => void run(() => api(path, body)).then((ok) => ok && setLink(''));
  const button = (text: string, path: string, body: unknown, calm = true) => <button key={text} className={calm ? 'btn calm' : 'btn'} type="button" disabled={busy} onClick={post(path, body)}>{text}</button>;
  return (
    <details className="broker" open={open || undefined} ref={(n) => { if (open && n && !n.dataset.seen) { n.dataset.seen = '1'; n.scrollIntoView({ block: 'center' }); } }}>
      <summary><Logo id={b.id} name={b.name} /><span><b><Name>{b.name}</Name></b><span className="soft">{brokerLine(b)}</span></span><Badge b={b} /></summary>
      <div className="pad">
        {b.stale && <p className="flag">These steps haven’t been tested in a while, so the site may have changed.</p>}
        {!b.removes_here && <p className="flag">This site only removes listings for people in states with a privacy law, and yours doesn’t have one yet. Zephorget will offer it again if that changes.</p>}
        {b.tier === 'manual' && !b.link_checked && <p className="flag">This site blocks our link check, so its opt-out page may have moved. If the link doesn’t work, look for “opt out” or “do not sell” at the bottom of the site.</p>}
        {b.listings.filter((l) => l.status !== 'not_me').map((l) => <div key={l.listing_id} className="stack" style={{ gap: '.75rem' }}>
          <p><b>{note(l)}.</b> {l.shown}{l.url && <> <Out href={l.url}>Open the listing</Out></>}{l.why && <><br /><span className="soft">{l.why}</span></>}</p>
          <div className="acts">{handActions(l).map(([text, path, body]) => button(text, path, body))}</div>
        </div>)}
        <p className="soft">{b.searched_at ? `Last searched ${day(b.searched_at)}.` : 'Not searched yet.'} {b.notes}</p>
        <div className="acts"><Out href={b.search_url}>Search this site</Out><Out href={b.optout_url}>Open its opt-out page</Out></div>
        <div className="acts"><input className="typed" style={{ maxWidth: '26rem' }} aria-label={`Link to your listing on ${b.name}`} placeholder="Link to your listing, if it has one" value={link} onChange={(e) => setLink(e.target.value)} />
          {button('It lists me', 'search', { broker_id: b.id, outcome: 'listed', ...(link.trim() && { url: link.trim() }) })}{button('It doesn’t list me', 'search', { broker_id: b.id, outcome: 'not_listed' })}</div>
        <Oops>{error}</Oops>
        <div><h3 style={{ marginBottom: '.5rem' }}>How to opt out by hand</h3><ol>{b.steps.map((s, i) => <li key={i}>{s}</li>)}</ol></div>
      </div>
    </details>
  );
}

const BADGES = {
  confirmed: ['Confirmed', 'A real opt-out was accepted, and a later check found the listing gone'],
  tested: ['Tested', 'A real opt-out with these steps was accepted'],
  untested: ['Not tested yet', 'Claude has the steps, but no real opt-out has finished yet'],
  manual: ['By hand', 'Zephorget gives you the link and steps, and keeps track'],
} as const;

function Badge({ b }: { b: Broker }) {
  const [text, why] = BADGES[b.badge];
  const when = b.badge === 'confirmed' ? b.confirmed_on : b.badge === 'tested' ? b.accepted_on : null;
  const only = b.states === 'privacy_law_states' && b.badge !== 'manual' ? ' · privacy-law states' : '';
  return <span className={`badge ${b.badge}`} title={when ? `${why}, ${date(when)}.` : `${why}.`}>{text}{only}</span>;
}

function Legend() {
  return <dl className="legend">{(['confirmed', 'tested', 'untested'] as const).map((k) => <div key={k}><dt><span className={`badge ${k}`}>{BADGES[k][0]}</span></dt><dd>{BADGES[k][1]}.</dd></div>)}</dl>;
}

function handActions(l: Site): [string, string, unknown][] {
  const id = { listing_id: l.listing_id };
  const canSend = ['found', 'not_removed', 'relisted', 'needs_you'].includes(l.status);
  const canCheck = ['submitted', 'not_removed', 'relisted', 'removed', 'couldnt_check'].includes(l.status);
  return [
    ...(canSend ? [['I sent the opt-out', 'resolve', { ...id, event: 'by_hand' }], ['Not me', 'resolve', { ...id, event: 'dismiss' }]] as [string, string, unknown][] : []),
    ...(canCheck ? [['I’m gone', 'check', { ...id, seen: 'not_listed' }], ['I’m still there', 'check', { ...id, seen: 'listed' }]] as [string, string, unknown][] : []),
  ];
}

/* ---------- Profile ---------- */
const FIELDS: [keyof Profile, string, string, string?][] = [
  ['first_name', 'First name', 'given-name'], ['last_name', 'Last name', 'family-name'], ['city', 'City', 'address-level2'], ['state', 'State', 'address-level1', 'Two letters, such as IL'],
  ['birth_year', 'Birth year', 'bday-year', 'Tells you apart from people with your name'], ['email', 'Email for opt-outs', 'email', 'Sites send their confirmation links here'],
];
const OPTIONAL: [keyof Profile, string, string, string?][] = [
  ['middle_name', 'Middle name', 'additional-name'], ['street', 'Street address', 'address-line1', 'Many opt-out forms ask for it'], ['zip', 'ZIP code', 'postal-code'], ['phone', 'Phone', 'tel'],
  ['birth_date', 'Full birth date', 'bday', 'Only needed by a few sites'],
];
const LISTS: [keyof Profile, string, string][] = [['other_names', 'Other names you’ve used', 'Maiden names or nicknames, separated by commas'], ['past_cities', 'Cities you’ve lived in', 'Separated by commas'], ['other_emails', 'Other emails', 'Separated by commas']];

export function ProfileScreen({ view, refresh }: ScreenProps) {
  const p = view.profile;
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction(refresh);
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget), body: Record<string, unknown> = {};
    for (const [k] of [...FIELDS, ...OPTIONAL]) { const v = String(form.get(k) ?? '').trim(); if (v) body[k] = k === 'state' ? v.toUpperCase() : v; }
    for (const [k] of LISTS) body[k] = String(form.get(k) ?? '').split(',').map((v) => v.trim()).filter(Boolean);
    setErrors({}); setSaved(false);
    void run(() => api('profile', body).catch((x: ApiError) => { setErrors(x.fields); throw x; })).then((ok) => setSaved(ok));
  };
  const field = ([k, label, auto, hint]: (typeof FIELDS)[number], required: boolean) => <label className="field" key={k}><span>{label}</span>
    <input name={k} type={k === 'birth_date' ? 'date' : k === 'email' ? 'email' : 'text'} autoComplete={auto} required={required} defaultValue={(p?.[k] as string) ?? ''} aria-invalid={!!errors[k]} maxLength={200} />
    {errors[k] ? <small className="bad">{errors[k]}</small> : hint && <small>{hint}</small>}</label>;
  return (
    <form className="stack narrow" onSubmit={save}>
      <p className="lede" style={{ margin: 0 }}>Everything here is encrypted on this computer. Claude sees your name, city and birth year to find your listings. It gets anything else only for an opt-out you approve.</p>
      <Box title="The basics"><div className="pad form">{FIELDS.map((f) => field(f, true))}</div></Box>
      <Box title="Optional"><div className="pad form">{OPTIONAL.map((f) => field(f, false))}
        {LISTS.map(([k, label, hint]) => <label className="field wide" key={k}><span>{label}</span><input name={k} defaultValue={((p?.[k] as string[]) ?? []).join(', ')} /><small className={errors[k] ? 'bad' : ''}>{errors[k] ?? hint}</small></label>)}
        <p className="wide soft">Zephorget never asks for a Social Security number, an ID or your relatives’ names.</p></div></Box>
      <Oops>{error}</Oops>
      <div className="bottom"><button className="btn" type="submit" disabled={busy}>Save details</button>{saved && <span role="status">Saved. {p && 'Anything you had approved needs approving again.'}</span>}</div>
    </form>
  );
}

/* ---------- Settings ---------- */
function Inbox({ saved, refresh }: { saved: string; refresh: () => void }) {
  const [text, setText] = useState(saved);
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction(refresh);
  const save = () => { setDone(false); void run(() => api('settings', { inbox_url: text })).then((ok) => setDone(ok)); };
  return <div className="form" style={{ marginTop: '1.25rem' }}><label className="field wide"><span>Your inbox link</span>
    <input value={text} onChange={(e) => { setText(e.target.value); setDone(false); }} placeholder="mail.google.com/mail/u/0/" aria-invalid={!!error} maxLength={300} />
    <small className={error ? 'bad' : ''}>{error || 'Copy it from your webmail’s address bar. Claude opens exactly this inbox, which matters if you’re signed in to more than one.'}</small></label>
    <div className="acts"><button className="btn calm" type="button" disabled={busy || text.trim() === saved} onClick={save}>Save link</button>{done && <span role="status">Saved.</span>}</div></div>;
}

export function SettingsScreen({ view, refresh, onDeleted }: ScreenProps & { onDeleted: () => void }) {
  const { error, run } = useAction(refresh);
  const [typed, setTyped] = useState('');
  // Show the choice right away; go back if it couldn't be saved.
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const settings = { ...view.settings, ...draft };
  const set = (change: Partial<Settings>) => { setDraft({ ...draft, ...change }); void run(() => api('settings', change)).then((ok) => { if (!ok) setDraft({}); }); };
  const choices = (name: 'approval_mode' | 'email_method' | 'theme', options: [string, string, string?][]) => options.map(([value, label, hint]) => (
    <label className="choice" key={value}><input type="radio" name={name} checked={settings[name] === value} onChange={() => set({ [name]: value })} /><span>{label}</span>{hint && <small>{hint}</small>}</label>));
  return (
    <div className="stack narrow">
      <Oops>{error}</Oops>
      <Box title="Approvals"><div className="pad">{choices('approval_mode', [['once_per_run', 'Approve a whole list at once', 'You see every listing and detail first, then approve together.'], ['every_submission', 'Approve one opt-out at a time', 'The next one waits until the current one is finished.']])}</div></Box>
      <Box title="Confirmation emails"><div className="pad">{choices('email_method', [['webmail', 'Claude opens the links', 'It searches your webmail only for that site’s message, and opens links only to that site.'], ['self', 'I’ll open the links myself', 'Claude stops and tells you which email to look for.']])}
        {settings.email_method === 'webmail' && <Inbox saved={view.settings.inbox_url} refresh={refresh} />}</div></Box>
      <Box title="Checking again"><div className="pad form"><label className="field"><span>Check that I’m still gone every</span><select value={settings.recheck_days} onChange={(e) => set({ recheck_days: Number(e.target.value) })}>{[30, 60, 90, 180].map((d) => <option key={d} value={d}>{d} days</option>)}</select><small>Sites can list you again later.</small></label></div></Box>
      <Box title="Reminders"><div className="pad stack">{view.can_remind ? <>
        <div><label className="choice"><input type="checkbox" checked={settings.reminders === 'on'} onChange={(e) => set({ reminders: e.target.checked ? 'on' : 'off' })} /><span>Remind me when a check is due</span><small>Once a day, your Mac runs a small check that reads only site names and dates, then stops. macOS may tell you that a background item was added. That’s this.</small></label></div>
        <div className="acts"><button className="btn calm" type="button" onClick={() => void run(() => api('reminders/test', {}))}>Show me a test reminder</button></div></> : <p className="soft">Reminders only work on a Mac for now.</p>}</div></Box>
      <Box title="Look"><div className="pad">{choices('theme', [['system', 'Match my computer'], ['dark', 'Dark'], ['light', 'Light']])}</div></Box>
      <Box title="Delete everything"><div className="pad stack"><p className="soft">Removes your details, history and encryption key from this computer. This can’t be undone, and it doesn’t cancel opt-outs you’ve already sent.</p>
        <div className="acts"><input className="typed" style={{ maxWidth: '18rem' }} aria-label="Type delete everything to confirm" placeholder="Type: delete everything" value={typed} onChange={(e) => setTyped(e.target.value)} />
          <button className="btn" type="button" disabled={typed.trim().toLowerCase() !== 'delete everything'} onClick={() => void api('delete-everything', { confirm: 'delete everything' }).then(onDeleted)}>Delete everything</button></div></div></Box>
    </div>
  );
}
