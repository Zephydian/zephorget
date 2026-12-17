import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { Group, Site, View } from './api.ts';
import { Logo, Name } from './parts.tsx';
import { note } from './words.ts';

const ROOM = 5;
const TITLES: Record<Group, string> = { listed: 'Still list you', leaving: 'Letting go', gone: 'Gone' };
const NONE: Record<Group, string> = { listed: 'No listings right now', leaving: 'Nothing in progress', gone: 'None yet' };
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

/** Where you stand with each site: parked, climbing, or a star. */
export function Sky({ groups }: { groups: View['groups'] }) {
  const total = groups.listed.length + groups.leaving.length + groups.gone.length;
  const warp = useRef(0);
  const box = useRef<HTMLElement>(null);
  useDeparture(groups, box, warp);
  return (
    <section className="box sky c12" ref={box}>
      <Runway warp={warp} quiet={total > 0} />
      <h2>{total ? <><b>{groups.gone.length}</b> of {total} {total === 1 ? 'site has' : 'sites have'} let you go</> : 'Ready when you are'}</h2>
      {total === 0 ? <p className="first">Every site that lists you will show up here. The goal is a sky full of stars.</p> : (
        <div className="zones">{(['listed', 'leaving', 'gone'] as const).map((kind) => <Zone key={kind} kind={kind} sites={groups[kind]} />)}</div>
      )}
    </section>
  );
}

function Zone({ kind, sites }: { kind: Group; sites: Site[] }) {
  const shown = sites.slice(0, sites.length > ROOM ? ROOM - 1 : ROOM);
  return (
    <div className={`zone ${kind}`}>
      <h3><b className="num">{sites.length}</b>{TITLES[kind]}</h3>
      <ul>
        {shown.map((s) => (
          <li key={s.listing_id} data-site={s.listing_id}>
            <a className="craft" href={`#/brokers/${s.broker_id}`}>
              <span className="mark"><Logo id={s.broker_id} name={s.name} />{kind === 'gone' && <i className="star" />}</span>
              <span><b><Name>{s.name}</Name></b><small>{note(s)}</small></span>
            </a>
          </li>
        ))}
        {sites.length > ROOM && <li><a className="more" href="#/brokers">Show all {sites.length}</a></li>}
        {!sites.length && <li className="none">{NONE[kind]}</li>}
      </ul>
    </div>
  );
}

/** When a removal is confirmed, the logo flies up and becomes a star. One gesture; everything else just updates. */
function useDeparture(groups: View['groups'], box: RefObject<HTMLElement | null>, warp: RefObject<number>) {
  const before = useRef<{ gone: Set<string>; spots: Map<string, DOMRect> } | null>(null);
  useLayoutEffect(() => {
    const root = box.current!;
    const find = (id: string) => root.querySelector<HTMLElement>(`[data-site="${id}"]`);
    const last = before.current;
    const arrived = last && groups.gone.find((s) => !last.gone.has(s.listing_id) && last.spots.has(s.listing_id));
    const spots = new Map([...groups.listed, ...groups.leaving].flatMap((s) => { const el = find(s.listing_id)?.querySelector('.logo'); return el ? [[s.listing_id, el.getBoundingClientRect()] as const] : []; }));
    before.current = { gone: new Set(groups.gone.map((s) => s.listing_id)), spots };
    const row = arrived && find(arrived.listing_id);
    if (!row || reduced.matches) return;
    const a = last.spots.get(arrived.listing_id)!;
    const star = row.querySelector<HTMLElement>('.star')!;
    const b = star.getBoundingClientRect();
    const ghost = document.createElement('span');
    ghost.className = 'fly';
    ghost.append(row.querySelector('.logo')!.cloneNode(true));
    document.body.append(ghost);
    const to = (x: number, y: number, k: number, r = 0) => `translate(${x - 20}px, ${y - 20}px) rotate(${r}deg) scale(${k})`;
    const [x0, y0, x1, y1] = [a.left + a.width / 2, a.top + a.height / 2, b.left + b.width / 2, b.top + b.height / 2];
    warp.current = 1;
    row.style.opacity = '0';
    const flight = ghost.animate([
      { transform: to(x0, y0, 1) }, { transform: to(x0 - 10, y0 + 10, 1.12), offset: 0.22, easing: 'cubic-bezier(.6, 0, .2, 1)' },
      { transform: to((x0 + x1) / 2, Math.min(y0, y1) - 12, 0.9, 12), offset: 0.68 }, { transform: to(x1, y1, 0.12, 24) },
    ], { duration: 1100 });
    const land = () => { ghost.remove(); row.style.opacity = ''; };
    flight.onfinish = () => { land(); star.animate([{ transform: 'scale(3.6)', background: '#fff' }, { transform: 'scale(1)' }], { duration: 600, easing: 'cubic-bezier(.16, 1, .3, 1)' }); };
    return () => { flight.cancel(); land(); };
  }, [JSON.stringify([groups.listed, groups.leaving, groups.gone].map((g) => g.map((s) => s.listing_id)))]);
}

/** The starfield runway from zephydian.com, quieter. Still with Reduce Motion, and paused when hidden. */
function Runway({ warp, quiet }: { warp: RefObject<number>; quiet: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = canvas.current!;
    const g = cv.getContext('2d')!;
    let [W, H, seed, frame] = [0, 0, 11, 0];
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const stars = Array.from({ length: 90 }, () => ({ x: random(), y: random(), r: random() * 1.1 + 0.4, v: random() * 0.6 + 0.4 }));
    const paint = () => {
      const w = warp.current;
      const horizon = H - 112, middle = W / 2, header = Math.min(150, H * 0.3);
      g.fillStyle = '#0E0B14'; g.fillRect(0, 0, W, H);
      const dusk = g.createLinearGradient(0, horizon - 120, 0, horizon);
      dusk.addColorStop(0, 'rgba(76,58,122,0)'); dusk.addColorStop(1, 'rgba(76,58,122,.5)');
      g.fillStyle = dusk; g.fillRect(0, horizon - 120, W, 120);
      const step = reduced.matches ? 0 : 0.00005 + w * 0.011;
      for (const s of stars) {
        s.x = (s.x - step * s.v + 1) % 1; s.y = (s.y + step * s.v * 0.9) % 1;
        const x = s.x * W, y = s.y * horizon;
        const dim = !quiet || y < header ? 1 : 0.3 + Math.min(w, 0.7); // Dimmer behind the names.
        g.strokeStyle = g.fillStyle = `rgba(196,181,253,${(0.25 + s.v * 0.4) * dim})`;
        g.beginPath();
        if (w > 0.05) { g.lineWidth = s.r; g.moveTo(x, y); g.lineTo(x + w * 60 * s.v, y - w * 54 * s.v); g.stroke(); } else { g.arc(x, y, s.r, 0, 7); g.fill(); }
      }
      g.lineWidth = 1;
      const line = (color: string, x0: number, y0: number, x1: number, y1: number) => { g.strokeStyle = color; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
      for (let i = -24; i <= 24; i++) line('rgba(109,80,180,.38)', middle, horizon, middle + i * W * 0.075, H + 20);
      for (let i = 1; i < 9; i++) { const d = i / 8, y = horizon + (H - horizon) * d * d; line(`rgba(109,80,180,${0.14 + d * 0.36})`, 0, y, W, y); }
      line('rgba(167,139,250,.85)', 0, horizon + 0.5, W, horizon + 0.5);
      warp.current = w * 0.95;
    };
    const loop = () => { paint(); frame = reduced.matches || document.hidden ? 0 : requestAnimationFrame(loop); };
    const wake = () => { if (!frame) loop(); };
    const size = new ResizeObserver(() => {
      const d = Math.min(devicePixelRatio || 1, 2);
      W = cv.clientWidth; H = cv.clientHeight; cv.width = W * d; cv.height = H * d;
      g.setTransform(d, 0, 0, d, 0, 0); paint(); wake();
    });
    size.observe(cv);
    document.addEventListener('visibilitychange', wake);
    return () => { size.disconnect(); document.removeEventListener('visibilitychange', wake); cancelAnimationFrame(frame); };
  }, [quiet]);
  return <canvas ref={canvas} aria-hidden="true" />;
}
