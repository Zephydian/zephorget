import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Group, Site, View } from './api.ts';
import { Logo, Mark, Name } from './parts.tsx';
import { note } from './words.ts';

const ROOM = 5;
const TITLES: Record<Group, string> = { listed: 'Still list you', leaving: 'Letting go', gone: 'Gone' };
const NONE: Record<Group, string> = { listed: 'No listings right now', leaving: 'Nothing in progress', gone: 'None yet' };
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

/** Where you stand with each site. Names fade as sites let go, like the letters in the wordmark. */
export function Wipe({ groups }: { groups: View['groups'] }) {
  const total = groups.listed.length + groups.leaving.length + groups.gone.length;
  const box = useRef<HTMLElement>(null);
  useErasing(groups, box);
  return (
    <section className="box wipe c12" ref={box}>
      <Mark />
      <h2>{total ? <><b>{groups.gone.length}</b> of {total} {total === 1 ? 'site has' : 'sites have'} let you go</> : 'Ready when you are'}</h2>
      {total === 0 ? <p className="first">Every site that lists you will show up here. As they let you go, their names fade out.</p> : (
        <div className="zones">{(['listed', 'leaving', 'gone'] as const).map((kind) => <Zone key={kind} kind={kind} sites={groups[kind]} />)}</div>
      )}
    </section>
  );
}

function Zone({ kind, sites }: { kind: Group; sites: Site[] }) {
  const shown = sites.slice(0, sites.length > ROOM ? ROOM - 1 : ROOM);
  return (
    <div className={`zone ${kind}`}>
      <h3><b className="num">{sites.length}</b><span className={`pill ${kind}`}>{TITLES[kind]}</span></h3>
      <ul>
        {shown.map((s) => (
          <li key={s.listing_id} data-site={s.listing_id}>
            <a className="craft" href={`#/brokers/${s.broker_id}`}>
              <span className="mark"><Logo id={s.broker_id} name={s.name} /></span>
              <span><b><Name>{s.name}</Name></b><small>{note(s)}</small></span>
            </a>
          </li>
        ))}
        {sites.length > ROOM && <li><a className="more" href={`#/brokers/${kind}`}>Show all {sites.length}</a></li>}
        {!sites.length && <li className="none">{NONE[kind]}</li>}
      </ul>
    </div>
  );
}

/** When a removal is confirmed, the eraser rubs across the site's row once. Everything else just updates. */
function useErasing(groups: View['groups'], box: RefObject<HTMLElement | null>) {
  const before = useRef<{ gone: Set<string>; others: Set<string> } | null>(null);
  useLayoutEffect(() => {
    const ids = (sites: Site[]) => new Set(sites.map((s) => s.listing_id));
    const last = before.current;
    before.current = { gone: ids(groups.gone), others: ids([...groups.listed, ...groups.leaving]) };
    const erased = last && groups.gone.find((s) => !last.gone.has(s.listing_id) && last.others.has(s.listing_id));
    const row = erased && box.current!.querySelector<HTMLElement>(`[data-site="${erased.listing_id}"]`);
    if (!row || reduced.matches) return;
    // The row as it was, laid over the finished one and wiped away under the eraser.
    const old = document.createElement('div');
    old.className = 'before';
    old.inert = true;
    old.append(row.querySelector('.craft')!.cloneNode(true));
    const eraser = document.createElement('div');
    eraser.className = 'rubber';
    eraser.innerHTML = '<svg aria-hidden="true"><use href="#s-eraser" /></svg>';
    const crumbs = [0.15, 0.34, 0.5, 0.68, 0.86].map((at) => { const c = document.createElement('i'); c.className = 'crumb'; c.style.left = `${at * 100}%`; return { c, at }; });
    row.append(old, eraser, ...crumbs.map(({ c }) => c));
    const timing = { duration: 1000, delay: 250, easing: 'cubic-bezier(.45, 0, .25, 1)', fill: 'both' } as const;
    const moves = [
      old.animate([{ clipPath: 'inset(0 0 0 0)' }, { clipPath: 'inset(0 0 0 100%)' }], timing),
      eraser.animate([{ left: '0%' }, { left: '100%' }], timing),
      eraser.animate([{ opacity: 0 }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], { duration: 1500, fill: 'both' }),
      ...crumbs.map(({ c, at }, i) => c.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translate(${-6 - i * 2}px, ${26 + (i % 3) * 8}px) rotate(${50 + i * 25}deg)` }], { duration: 650, delay: 300 + at * 1000, easing: 'cubic-bezier(.4, 0, .9, .6)' })),
    ];
    const clear = () => { for (const m of moves) m.cancel(); for (const el of [old, eraser, ...crumbs.map(({ c }) => c)]) el.remove(); };
    const done = setTimeout(clear, 2000);
    return () => { clearTimeout(done); clear(); };
  }, [JSON.stringify([groups.listed, groups.leaving, groups.gone].map((g) => g.map((s) => s.listing_id)))]);
}
