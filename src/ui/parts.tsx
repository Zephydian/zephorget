import { createContext, useContext, useState, type ReactNode } from 'react';

const ICONS = {
  home: 'M3 11 12 4l9 7M5.5 9.5V20h13V9.5', review: 'M4 4h16v16H4ZM8 12l3 3 5-6', brokers: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  profile: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20c1-4 4-5.5 7.5-5.5s6.5 1.5 7.5 5.5', settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
};
export type IconName = keyof typeof ICONS;
export const Icon = ({ name }: { name: IconName }) => <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[name]} /></svg>;

/** The logo: a rock eraser rubbing out a pixel face. Only for 64px and up. */
export const Mark = ({ className }: { className?: string }) => <svg className={className} aria-hidden="true"><use href="#s-mark" /></svg>;
/** The name as live text, so it uses our font and the eraser always sits on the last letter. */
export const Wordmark = () => (
  <span className="wordmark" role="img" aria-label="Zephorget"><b>zeph</b>{[...'orget'].map((c, i) => <i key={i} style={{ opacity: [1, 0.82, 0.64, 0.5, 0.38][i] }}>{c}</i>)}<svg aria-hidden="true"><use href="#s-rubbing" /></svg></span>
);
export const Hero = () => <div className="hero"><Wordmark /><p>Make the internet forget you.</p><small>Free and open source.</small></div>;

/** A site's own logo, or its first letter when there isn't one. */
export const Logos = createContext<string[]>([]);
export const Logo = ({ id, name }: { id: string; name: string }) => <span className="logo">{useContext(Logos).includes(id) ? <img src={`/logos/${id}.png`} alt="" /> : name[0]}</span>;

/** Site names break between words, never inside one. */
export const Name = ({ children }: { children: string }) => <>{children.split(/(?<=[a-z])(?=[A-Z])/).map((w, i) => <span key={i}>{i > 0 && <wbr />}{w}</span>)}</>;

export const Box = ({ title, className = '', children, action }: { title?: string; className?: string; children: ReactNode; action?: ReactNode }) => (
  <section className={`box ${className}`}>{title && <header><h2>{title}</h2>{action}</header>}{children}</section>
);
export const Out = ({ href, children }: { href: string; children: ReactNode }) => <a className="link" href={href} target="_blank" rel="noreferrer noopener">{children}</a>;

/** Runs an action, shows its error in plain words, and stops double clicks. */
export function useAction(after: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await work(); after(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  return { busy, error, run };
}
export const Oops = ({ children }: { children: string }) => (children ? <p className="oops" role="alert">{children}</p> : null);
