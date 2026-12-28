import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { api, showAgent, type AgentInfo, type ChatState, type ChatTask, type ChatView } from './api.ts';
import { useAction, useAgent, Oops } from './parts.tsx';

const states = ({ app }: AgentInfo): Record<ChatState, string> => ({
  off: 'Ready', starting: `Starting ${app}`, working: 'Working', idle: 'Ready', no_agent: `${app} isn’t installed`, not_signed_in: `${app} isn’t signed in`, blocked: `${app} can’t be used yet`, failed: `${app} stopped`,
});
const help = ({ install, sign_in }: AgentInfo): Partial<Record<ChatState, string>> => ({
  no_agent: `${install}, then send your message again. You can still do everything by hand on the Brokers screen.`,
  not_signed_in: `${sign_in}. Then send your message again.`,
  failed: 'Send your message again to start a new conversation.',
});
export const MIN = 340;
export const widest = () => Math.max(MIN, Math.min(1000, Math.round(innerWidth * (innerWidth > 1600 ? 0.5 : 0.8))));

export interface Talk { view: ChatView | null; send: (text: string) => Promise<unknown>; refresh: () => void }

/** Asks often while the agent is busy or nothing has loaded yet, and rarely otherwise. */
export function useChat(): Talk {
  const [view, setView] = useState<ChatView | null>(null);
  const refresh = () => void api<ChatView>('chat').then(setView, () => {});
  const often = !view || view.state === 'working' || view.state === 'starting';
  useEffect(() => { refresh(); const t = setInterval(refresh, often ? 600 : 4000); return () => clearInterval(t); }, [often]);
  return { view, refresh, send: async (text) => { await api('chat', { text }); refresh(); } };
}

/** Where the agent's pages are, and the way there. */
export function AgentTabs() {
  const { error, run } = useAction(() => {});
  return <div className="away" role="status"><p>{error || <><b>Your agent works in the purple “Zephorget” tabs.</b> One may come to the front for a few seconds.</>}</p><button className="btn calm" type="button" onClick={() => void run(showAgent)}>Show tab</button></div>;
}

export function ChatPanel({ talk, view, away, width, onWidth, onClose }: { talk: Talk; view: ChatView; away: boolean; width: number; onWidth: (w: number, done: boolean) => void; onClose: () => void }) {
  const { state, messages } = view;
  const agent = useAgent();
  const hint = help(agent)[state];
  const [text, setText] = useState('');
  const list = useRef<HTMLOListElement>(null);
  const { error, run } = useAction(() => {});
  const busy = state === 'working' || state === 'starting';
  // Only the newest reply can still be waiting on the person.
  const latest = busy || messages.at(-1)?.from === 'you' ? undefined : messages.findLast((m) => m.from === 'agent')?.id;
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [messages.length, busy]);
  const send = (t: string) => { if (t.trim()) void run(() => talk.send(t.trim())).then((ok) => ok && setText('')); };
  return (
    <aside className={`agent ${busy || state === 'idle' ? '' : 'off'}`} aria-label={`Chat with ${agent.name}`}>
      <Edge width={width} onWidth={onWidth} />
      <header><div><h2>{agent.name}</h2><p role="status">{states(agent)[state]}</p></div>
        {busy && <button className="x" type="button" onClick={() => void run(() => api('chat/stop', {})).then(talk.refresh)}>Stop</button>}
        <button className="x" type="button" onClick={onClose}>Close</button>
      </header>
      {away && <AgentTabs />}
      <ol className="msgs" ref={list} aria-live="polite">
        {!messages.length && <li className="hello"><b>What should we do first?</b>I can find your listings, send the opt-outs you approve, and check that you’re gone.</li>}
        {messages.map((m) => <li key={m.id} className={m.from === 'agent' ? 'reply' : m.from}>{m.from === 'agent' ? <>{m.text && <p>{rich(m.text)}</p>}{m.tasks && <Tasks tasks={m.tasks} now={m.id === latest} away={away} done={() => send('Done. Please continue.')} />}</> : m.text}</li>)}
        {busy && <li className="busy">Working</li>}
        {hint && <li className="did">{hint}</li>}
      </ol>
      {!busy && <div className="asks">{(messages.length ? ['What’s next?', 'Continue'] : ['Find my listings', 'What can you do?']).map((t) => <button key={t} type="button" onClick={() => send(t)}>{t}</button>)}</div>}
      <Oops>{error}</Oops>
      <form className="say" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <input id="say" aria-label={`Message ${agent.name}`} placeholder={`Ask or tell ${agent.name} something`} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn" type="submit">Send</button>
      </form>
      <small>Runs your own {agent.app}, so messages go to {agent.company}. It can’t approve anything from here.</small>
    </aside>
  );
}

/** Bold text, with the dashboard's own screens turned into links. */
const rich = (text: string) => text.split(/\*\*(.+?)\*\*|\b(?<=(?:open|in|on|to|under|check|see|your) (?:the )?)(Review|Brokers|Profile|Settings)\b/gi).map((part, i) => {
  if (!part || i % 3 === 0) return part;
  const screen = /^(review|brokers|profile|settings)$/i.exec(part)?.[1];
  if (screen && /^[A-Z]/.test(part)) return <a key={i} className="link" href={`#/${screen.toLowerCase()}`}>{part}</a>;
  return i % 3 === 1 ? <strong key={i}>{part}</strong> : part;
});

const GO: Record<ChatTask['where'], string> = { review: 'Open Review', brokers: 'Open Brokers', profile: 'Open Profile', settings: 'Open Settings', browser: 'I’ve done it' };
function Tasks({ tasks, now, away, done }: { tasks: ChatTask[]; now: boolean; away: boolean; done: () => void }) {
  return (
    <section className={`turn ${now ? 'now' : ''}`} aria-label="Your turn">
      <h3>{now ? 'Your turn' : 'Was your turn'}</h3>
      <ul>{tasks.map((t) => <li key={t.where + t.text}><span>{t.text}</span>{now && (t.where === 'browser'
        ? <div className="acts">{away && <button className="btn" type="button" onClick={() => void showAgent().catch(() => {})}>Show page</button>}<button className="btn" type="button" onClick={done}>{GO.browser}</button></div>
        : <button className="btn" type="button" onClick={() => { location.hash = `#/${t.where}`; }}>{GO[t.where]}</button>)}</li>)}</ul>
    </section>
  );
}

function Edge({ width, onWidth }: { width: number; onWidth: (w: number, done: boolean) => void }) {
  const fit = (w: number) => Math.round(Math.min(widest(), Math.max(MIN, w)));
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const edge = e.currentTarget, start = e.clientX, first = width;
    edge.setPointerCapture(e.pointerId);
    document.body.classList.add('dragging');
    let last = first;
    edge.onpointermove = (m) => onWidth((last = fit(first + start - m.clientX)), false);
    edge.onpointerup = edge.onpointercancel = () => { edge.onpointermove = edge.onpointerup = edge.onpointercancel = null; document.body.classList.remove('dragging'); onWidth(last, true); };
  };
  const keys = (e: KeyboardEvent) => {
    const next = { ArrowLeft: width + 32, ArrowRight: width - 32, Home: MIN, End: widest() }[e.key];
    if (next !== undefined) { e.preventDefault(); onWidth(fit(next), true); }
  };
  return <div className="edge" role="separator" aria-orientation="vertical" aria-label="Resize the chat" tabIndex={0} aria-valuenow={width} aria-valuemin={MIN} aria-valuemax={widest()} onPointerDown={drag} onKeyDown={keys} onDoubleClick={() => onWidth(fit(500), true)} />;
}
