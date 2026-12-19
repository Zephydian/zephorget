import { useState, type ReactNode } from 'react';
import { api, type Broker, type Review, type SiteName, type View } from './api.ts';
import { Box, Hero, Icon, Logo, Mark, Oops, Out, useAction, type IconName } from './parts.tsx';
import { Wipe } from './wipe.tsx';
import { date, EVENT_GROUP, eventLine, FIELD_NAMES, moment, names, recent, until } from './words.ts';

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
      <Box title="Coming up" className="c6"><ul className="feed">
        {view.next.slice(0, 5).map((n) => <Line key={n.at + n.kind} sites={n.sites} href={n.kind === 'confirm' ? 'leaving' : 'gone'} group={n.kind === 'confirm' ? 'leaving' : 'gone'} text={n.kind === 'confirm' ? 'See if you’re gone' : 'Make sure you’re still gone'}><b>{until(n.at)}</b><time>{date(n.at)}</time></Line>)}
        {!view.next.length && <li className="empty">Checks are scheduled after your first opt-out</li>}
      </ul></Box>
      <Box title="Recent activity" className="c6"><ul className="feed">
        {recent(view.log).slice(0, 5).map((e) => <Line key={e.at + e.kind} sites={e.sites} href="" group={EVENT_GROUP[e.kind] ?? 'unknown'} text={eventLine(e.kind, e.sites.length > 1)}><time>{moment(e.at)}</time></Line>)}
        {!view.log.length && <li className="empty">Everything that happens shows up here</li>}
      </ul></Box>
    </div>
  );
}

/** One line about one or more sites: logos, what it is, and when. Leads to the site, or to its group on Brokers. */
function Line({ sites, href, group, text, children }: { sites: SiteName[]; href: string; group: IconName; text: string; children: ReactNode }) {
  return (
    <li><a href={`#/brokers/${sites.length === 1 ? sites[0]!.id : href}`}>
      {sites.length === 1 ? <Logo {...sites[0]!} /> : <span className="several">{sites.slice(0, 4).map((s) => <Logo key={s.id} {...s} />)}</span>}
      <span className="about"><b>{names(sites.map((s) => s.name))}</b><span className={`at-${group}`}><Icon name={group} />{text}</span></span>
      <span className="when">{children}</span>
    </a></li>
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
        {[...details].map(([f, v]) => <Pair key={f} name={FIELD_NAMES[f]! + (extra.includes(f) ? ' (new)' : '')}>{v ?? <a className="link" href={`#/profile/${f}`}>Add this to your profile</a>}</Pair>)}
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
