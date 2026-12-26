import { createContext, useContext, useState, type ReactNode } from 'react';
import type { AgentInfo } from './api.ts';

const ICONS = {
  home: 'M3 11 12 4l9 7M5.5 9.5V20h13V9.5', review: 'M4 4h16v16H4ZM8 12l3 3 5-6', brokers: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  profile: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20c1-4 4-5.5 7.5-5.5s6.5 1.5 7.5 5.5', settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  lock: 'M6 11h12v9H6ZM8.5 11V8a3.5 3.5 0 0 1 7 0v3', send: 'M4 12 20 4l-5 16-3.5-6.5ZM11.5 13.5 20 4',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM16 16l4.5 4.5',
  // Where the person stands with a site. Each has its own shape, so color is never the only clue.
  you: 'M5 21V4h13l-3 4.5 3 4.5H5', listed: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', leaving: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.5 2',
  unknown: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8M12 16.5h.01', gone: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8 12.2l2.8 2.8L16 9.5',
  clear: 'M4 4l16 16M9.5 5.8A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.9 3.6M6.5 7.3A16 16 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.6-1.3M9.9 9.9a3 3 0 0 0 4.2 4.2',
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

/** The agent behind the chat, for sentences that name it. */
export const AgentContext = createContext<AgentInfo | null>(null);
export const useAgent = () => useContext(AgentContext)!;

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
