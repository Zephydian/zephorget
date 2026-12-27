import { useEffect, useState, type ReactNode } from 'react';
import { api, type Broker, type Group, type Site, type View } from './api.ts';
import { Box, Icon, Logo, Name, Oops, Out, useAction, useAgent } from './parts.tsx';
import type { ScreenProps } from './screens.tsx';
import { brokerLine, date, day, note } from './words.ts';

/** Where the person stands with a site. The first three match the columns on Home. */
type Standing = Group | 'clear' | 'unknown';
const STANDINGS: [Standing, string, string][] = [
  ['listed', 'Still list you', 'These sites show your details, or might.'],
  ['leaving', 'Letting go', 'An opt-out is under way.'],
  ['unknown', 'Not known yet', 'Not searched yet, couldn’t be checked, or has no public search.'],
  ['clear', 'Don’t list you', 'Searched, and you weren’t there.'],
  ['gone', 'Gone', 'A later check found your listing gone.'],
];
type Tab = 'all' | 'you' | Standing;
const TABS: [Tab, string][] = [['all', 'All'], ['you', 'Needs you'], ...STANDINGS.map(([id, label]) => [id, label] as [Tab, string])];
const who = (agent: string) => [['anyone', 'All sites'], ['agent', `${agent} does it`], ['manual', 'By hand']] as const;
const START = { tab: 'all' as Tab, find: '', who: 'anyone', here: false };

function standing(b: Broker, groups: View['groups']): Standing {
  const among = (g: Group) => groups[g].some((s) => s.broker_id === b.id);
  for (const g of ['listed', 'leaving', 'gone'] as const) if (among(g)) return g;
  return b.lookup === 'search' && (b.search === 'not_listed' || b.search === 'listed') ? 'clear' : 'unknown';
}

/** Something only the person can do: decide on Review, step in, or send an opt-out by hand. */
const needsYou = (b: Broker, view: View) => b.listings.some((l) => l.status === 'needs_you' || view.review.some((r) => r.listing_id === l.listing_id)
  || (b.tier === 'manual' && ['found', 'not_removed', 'relisted'].includes(l.status)));

export function Brokers({ view, refresh, open }: ScreenProps & { open?: string }) {
  const agent = useAgent().name;
  const [filter, setFilter] = useState(START);
  const change = (next: Partial<typeof START>) => setFilter({ ...filter, ...next });
  // A link can lead to one site (#/brokers/radaris) or one tab (#/brokers/gone). Plain Brokers shows everything.
  useEffect(() => {
    if (!open) return setFilter(START);
    const tab = TABS.find(([id]) => id === open)?.[0];
    setFilter({ ...START, tab: tab ?? 'all' });
    if (tab) return;
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById(`site-${open}`) as HTMLDetailsElement | null;
      if (row) { row.open = true; row.scrollIntoView({ block: 'center' }); }
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const sites = view.brokers.map((b) => ({ b, at: standing(b, view.groups), you: needsYou(b, view) })).sort((a, b) => Number(b.you) - Number(a.you) || a.b.name.localeCompare(b.b.name));
  const find = filter.find.trim().toLowerCase();
  const pool = sites.filter(({ b }) => b.name.toLowerCase().includes(find) && (filter.who === 'anyone' || b.tier === filter.who) && (!filter.here || b.removes_here));
  const inTab = (tab: Tab) => pool.filter((s) => tab === 'all' || (tab === 'you' ? s.you : s.at === tab));
  const shown = inTab(filter.tab);
  const byAgent = view.brokers.filter((b) => b.tier === 'agent').length;
  const elsewhere = view.brokers.some((b) => !b.removes_here);
  const filtered = filter.tab !== 'all' || !!find || filter.who !== 'anyone' || filter.here;
  return (
    <div className="stack">
      <p className="lede">{agent} can handle {byAgent} of these {view.brokers.length} sites. For the rest, you get the link and the steps, and Zephorget keeps track.</p>
      {view.profile?.state === 'CA' && <Drop done={view.settings.drop_done === 'yes'} refresh={refresh} />}
      <section className="box filters" aria-label="Filters">
        <div className="tabs" role="group" aria-label="Show sites by where you stand">{TABS.map(([id, label]) => <button key={id} type="button" className={`at-${id}`} aria-pressed={filter.tab === id} onClick={() => change({ tab: id })}>{id !== 'all' && <Icon name={id} />}<span>{label}</span> <b className="num">{inTab(id).length}</b></button>)}</div>
        <div className="narrowing">
          <label className="find"><Icon name="search" /><input className="typed" type="search" aria-label="Find a site" placeholder="Find a site" value={filter.find} onChange={(e) => change({ find: e.target.value })} /></label>
          <div className="either" role="group" aria-label="Who does the opt-out">{who(agent).map(([id, label]) => <button key={id} type="button" aria-pressed={filter.who === id} onClick={() => change({ who: id })}>{label}</button>)}</div>
          {elsewhere && <label className="tick"><input type="checkbox" checked={filter.here} onChange={(e) => change({ here: e.target.checked })} />Hide “Not in your state”</label>}
          <p className="soft" role="status">{filtered ? `${shown.length} of ${sites.length} sites` : `${sites.length} sites`}{filtered && <> <button className="plain" type="button" onClick={() => setFilter(START)}>Clear filters</button></>}</p>
        </div>
      </section>
      {!shown.length && <Box><p className="pad soft">No sites match these filters.</p></Box>}
      {STANDINGS.map(([id, title, text]) => {
        const rows = shown.filter((s) => s.at === id);
        return rows.length > 0 && <section key={id} className={`box sites at-${id}`}><header><span className="sign"><Icon name={id} /></span><h2>{title} <span className="num soft">{rows.length}</span></h2><p>{text}</p></header>{rows.map(({ b, you }) => <BrokerRow key={b.id} b={b} you={you} decide={view.review.some((r) => b.listings.some((l) => l.listing_id === r.listing_id))} refresh={refresh} />)}</section>;
      })}
      <Box title="What the labels mean"><dl className="facts">{(['confirmed', 'tested', 'untested'] as const).map((k) => <Fact key={k} name={<span className={`badge ${k}`}>{BADGES[k][0]}</span>}>{badgeText(k, agent)}.</Fact>)}</dl></Box>
    </div>
  );
}

function Drop({ done, refresh }: { done: boolean; refresh: () => void }) {
  const { run, error } = useAction(refresh);
  return <Box title="California’s one-stop request"><div className="pad stack"><p className="lede">California has a free state service called DROP. One request asks hundreds of registered data brokers to delete your details. You send it yourself, because the state checks that you live there.</p>
    <div className="acts"><Out href="https://consumer.drop.privacy.ca.gov">Open DROP</Out><button className="btn calm" type="button" onClick={() => void run(() => api('settings', { drop_done: done ? 'no' : 'yes' }))}>{done ? 'Done. Undo' : 'I’ve sent it'}</button></div><Oops>{error}</Oops></div></Box>;
}

const STATES: Record<string, string> = { all: 'People in every state', privacy_law_states: 'Only people in states with a privacy law', unknown: 'The site doesn’t say which states' };

function BrokerRow({ b, you, decide, refresh }: { b: Broker; you: boolean; decide: boolean; refresh: () => void }) {
  const agent = useAgent().name;
  const { busy, error, run } = useAction(refresh);
  const [link, setLink] = useState('');
  const post = (path: string, body: unknown) => () => void run(() => api(path, body)).then((ok) => ok && setLink(''));
  const button = (text: string, path: string, body: unknown) => <button key={text} className="btn calm" type="button" disabled={busy} onClick={post(path, body)}>{text}</button>;
  const line = brokerLine(b);
  const byHand = b.tier === 'manual';
  const mine = b.listings.filter((l) => l.status !== 'not_me');
  const label = BADGES[b.badge][0], meaning = badgeText(b.badge, agent);
  const when = b.badge === 'confirmed' ? b.confirmed_on : b.badge === 'tested' ? b.accepted_on : null;
  const hand = <>
    <ol>{b.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
    <div className="acts"><Out href={b.search_url}>Search this site</Out><Out href={b.optout_url}>Open its opt-out page</Out></div>
  </>;
  return (
    <details className="broker" id={`site-${b.id}`}>
      <summary><Logo id={b.id} name={b.name} />
        <span className="who"><b><Name>{b.name}</Name></b><span className="soft">{line === 'Needs you' ? 'Stopped until you step in' : line}</span></span>
        <span className="tags">{you && <span className="badge you">Needs you</span>}{!b.removes_here && <span className="badge untested">Not in your state</span>}{byHand ? <span className="badge manual">{label}</span> : <span className={`badge ${b.badge}`}>{label}</span>}</span>
        <svg className="i turns" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg></summary>
      <div className="pad">
        {decide && <div className="part"><p>This one is waiting for your decision. Review shows exactly what the site would receive.</p><div className="acts"><button className="btn" type="button" onClick={() => { location.hash = '#/review'; }}>Open Review</button></div></div>}
        {!b.removes_here && <p className="flag">This site only removes listings for people in states with a privacy law, and yours doesn’t have one yet. Zephorget will offer it again if that changes.</p>}
        {b.stale && <p className="flag">These steps haven’t been tested in a while, so the site may have changed.</p>}
        {byHand && !b.link_checked && <p className="flag">This site blocks our link check, so its opt-out page may have moved. If the link doesn’t work, look for “opt out” or “do not sell” at the bottom of the site.</p>}
        {mine.length > 0 && <div className="part"><h3>Where you stand</h3>{mine.map((l) => <div key={l.listing_id} className="part">
          <p><b>{note(l)}.</b> {l.shown}{l.url && <> <Out href={l.url}>Open the listing</Out></>}{l.why && <><br /><span className="soft">{l.why}</span></>}</p>
          {handActions(l).length > 0 && <div className="acts">{handActions(l).map(([text, path, body]) => button(text, path, body))}</div>}
        </div>)}</div>}
        {byHand && <div className="part"><h3>How to opt out</h3>{hand}</div>}
        <div className="part"><h3>About this site</h3><dl className="facts">
          <Fact name="Who does it">{byHand ? 'You, by hand. Zephorget keeps track.' : `${agent}, after you approve it.`}</Fact>
          <Fact name="Who it removes">{STATES[b.states] ?? STATES.unknown}</Fact>
          {!byHand && <Fact name="Steps">{label}. {meaning}{when && `, ${date(when)}`}.</Fact>}
          <Fact name="Last search">{b.lookup === 'none' ? 'It has no public search' : b.searched_at ? day(b.searched_at).replace(/^[a-z]/, (c) => c.toUpperCase()) : 'Not searched yet'}</Fact>
          {b.notes && <Fact name="Good to know">{b.notes}</Fact>}
        </dl></div>
        {!byHand && <details className="more-steps"><summary>Do it by hand instead</summary><div className="part">{hand}</div></details>}
        <div className="part"><h3>Checked it yourself?</h3><div className="acts"><input className="typed" aria-label={`Link to your listing on ${b.name}`} placeholder="Link to your listing, if it has one" value={link} onChange={(e) => setLink(e.target.value)} />
          {button('It lists me', 'search', { broker_id: b.id, outcome: 'listed', ...(link.trim() && { url: link.trim() }) })}{button('It doesn’t list me', 'search', { broker_id: b.id, outcome: 'not_listed' })}</div></div>
        <Oops>{error}</Oops>
      </div>
    </details>
  );
}
const Fact = ({ name, children }: { name: ReactNode; children: ReactNode }) => <><dt>{name}</dt><dd>{children}</dd></>;

const BADGES = {
  confirmed: ['Confirmed', 'A real opt-out was accepted, and a later check found the listing gone'],
  tested: ['Tested', 'A real opt-out with these steps was accepted'],
  untested: ['Not tested yet', '{agent} has the steps, but no real opt-out has finished yet'],
  manual: ['By hand', 'Zephorget gives you the link and steps, and keeps track'],
} as const;
const badgeText = (badge: keyof typeof BADGES, agent: string) => BADGES[badge][1].replace('{agent}', agent);

function handActions(l: Site): [string, string, unknown][] {
  const id = { listing_id: l.listing_id };
  const canSend = ['found', 'not_removed', 'relisted', 'needs_you'].includes(l.status);
  const canCheck = ['submitted', 'not_removed', 'relisted', 'removed', 'couldnt_check'].includes(l.status);
  return [
    ...(canSend ? [['I sent the opt-out', 'resolve', { ...id, event: 'by_hand' }], [l.unsearched ? 'Don’t ask' : 'Not me', 'resolve', { ...id, event: 'dismiss' }]] as [string, string, unknown][] : []),
    ...(canCheck ? [['I’m gone', 'check', { ...id, seen: 'not_listed' }], ['I’m still there', 'check', { ...id, seen: 'listed' }]] as [string, string, unknown][] : []),
  ];
}
