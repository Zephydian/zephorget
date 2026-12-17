import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { api, type ChatState, type ChatTask, type ChatView } from './api.ts';
import { useAction, Oops } from './parts.tsx';

const STATES: Record<ChatState, string> = {
  off: 'Ready', starting: 'Starting Claude Code', working: 'Working', idle: 'Ready', no_claude: 'Claude Code isn’t installed', not_signed_in: 'Claude Code isn’t signed in', failed: 'Claude Code stopped',
};
const HELP: Partial<Record<ChatState, string>> = {
  no_claude: 'Install Claude Code to use the chat, then send your message again. You can still do everything by hand on the Brokers screen.',
  not_signed_in: 'Open a terminal, run “claude” and sign in. Then send your message again.',
  failed: 'Send your message again to start a new conversation.',
};
export const MIN = 340;
export const widest = () => Math.max(MIN, Math.min(1000, Math.round(innerWidth * (innerWidth > 1600 ? 0.5 : 0.8))));

export interface Talk { view: ChatView; send: (text: string) => Promise<unknown>; refresh: () => void }

/** Asks often while Claude is busy and rarely otherwise. */
export function useChat(): Talk {
  const [view, setView] = useState<ChatView>({ state: 'off', messages: [] });
  const refresh = () => void api<ChatView>('chat').then(setView, () => {});
  const busy = view.state === 'working' || view.state === 'starting';
  useEffect(() => { refresh(); const t = setInterval(refresh, busy ? 600 : 4000); return () => clearInterval(t); }, [busy]);
  return { view, refresh, send: async (text) => { await api('chat', { text }); refresh(); } };
}

export function ChatPanel({ talk, width, onWidth, onClose }: { talk: Talk; width: number; onWidth: (w: number, done: boolean) => void; onClose: () => void }) {
  const { state, messages } = talk.view;
  const [text, setText] = useState('');
  const list = useRef<HTMLOListElement>(null);
  const { error, run } = useAction(() => {});
  const busy = state === 'working' || state === 'starting';
  // Only the newest reply can still be waiting on the person.
  const latest = busy || messages.at(-1)?.from === 'you' ? undefined : messages.findLast((m) => m.from === 'claude')?.id;
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [messages.length, busy]);
  const send = (t: string) => { if (t.trim()) void run(() => talk.send(t.trim())).then((ok) => ok && setText('')); };
  return (
    <aside className={`agent ${busy || state === 'idle' ? '' : 'off'}`} aria-label="Chat with Claude">
      <Edge width={width} onWidth={onWidth} />
      <header><div><h2>Claude</h2><p role="status">{STATES[state]}</p></div>
        {busy && <button className="x" type="button" onClick={() => void run(() => api('chat/stop', {})).then(talk.refresh)}>Stop</button>}
        <button className="x" type="button" onClick={onClose}>Close</button>
      </header>
      <ol className="msgs" ref={list} aria-live="polite">
        {!messages.length && <li className="hello"><b>What should we do first?</b>I can find your listings, send the opt-outs you approve, and check that you’re gone.</li>}
        {messages.map((m) => <li key={m.id} className={m.from}>{m.from === 'claude' ? <>{m.text && <p>{rich(m.text)}</p>}{m.tasks && <Tasks tasks={m.tasks} now={m.id === latest} done={() => send('Done. Please continue.')} />}</> : m.text}</li>)}
        {busy && <li className="busy">Working</li>}
        {HELP[state] && <li className="did">{HELP[state]}</li>}
      </ol>
      {!busy && <div className="asks">{(messages.length ? ['What’s next?', 'Continue'] : ['Find my listings', 'What can you do?']).map((t) => <button key={t} type="button" onClick={() => send(t)}>{t}</button>)}</div>}
      <Oops>{error}</Oops>
      <form className="say" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <input id="say" aria-label="Message Claude" placeholder="Ask or tell Claude something" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn" type="submit">Send</button>
      </form>
      <small>Runs your own Claude Code, so messages go to Anthropic. It can’t approve anything from here.</small>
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
function Tasks({ tasks, now, done }: { tasks: ChatTask[]; now: boolean; done: () => void }) {
  return (
    <section className={`turn ${now ? 'now' : ''}`} aria-label="Your turn">
      <h3>{now ? 'Your turn' : 'Was your turn'}</h3>
      <ul>{tasks.map((t) => <li key={t.where + t.text}><span>{t.text}</span>{now && (t.where === 'browser'
        ? <button className="btn" type="button" onClick={done}>{GO.browser}</button>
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
