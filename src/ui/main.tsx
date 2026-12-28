import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, ApiError, greetExtension, tellBusy, type View } from './api.ts';
import { Brokers } from './brokers.tsx';
import { AgentTabs, ChatPanel, useChat } from './chat.tsx';
import { AgentContext, Hero, Icon, Logos, Wordmark, type IconName } from './parts.tsx';
import { ProfileScreen } from './profile.tsx';
import { Home, ReviewScreen } from './screens.tsx';
import { SettingsScreen } from './settings.tsx';
import { day } from './words.ts';

const SCREENS: [IconName, string][] = [['home', 'Home'], ['review', 'Review'], ['brokers', 'Brokers'], ['profile', 'Profile'], ['settings', 'Settings']];
const readRoute = () => { const [screen = '', detail] = location.hash.replace(/^#\/?/, '').split('/'); return { screen: (SCREENS.some(([id]) => id === screen) ? screen : 'home') as IconName, detail }; };

function App() {
  const [view, setView] = useState<View | null>(null);
  const [gate, setGate] = useState<{ title: string; text: string } | null>(null);
  const [route, setRoute] = useState(readRoute);
  const [talking, setTalking] = useState<boolean | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [extension, setExtension] = useState(false);
  const talk = useChat();

  /** Nothing is left to look at, and the last message has to stay. */
  const deleted = useRef(false);
  const refresh = useCallback(() => void (deleted.current ? new Promise<View>(() => {}) : api<View>('view')).then((v) => { setView((old) => (JSON.stringify(old) === JSON.stringify(v) ? old : v)); setGate(null); if (v.extension !== 'connected') void greetExtension().then(setExtension); }, (e: ApiError) => {
    if (deleted.current) return;
    if (e.status === 401) setGate({ title: 'This link has expired', text: 'Run “npx zephorget@latest” again to get a fresh one.' });
    else if (e.status === 0) setGate({ title: 'Zephorget has stopped', text: 'Run “npx zephorget@latest” again to pick up where you left off. Nothing was lost.' });
    else setGate({ title: 'Zephorget can’t open your data', text: e.message });
  }), []);
  // The agent writes to the same database, so look again every couple of seconds.
  useEffect(() => { refresh(); const t = setInterval(refresh, 2000); document.addEventListener('visibilitychange', refresh); return () => { clearInterval(t); document.removeEventListener('visibilitychange', refresh); }; }, [refresh]);
  useEffect(() => { const go = () => { setRoute(readRoute()); scrollTo(0, 0); }; addEventListener('hashchange', go); return () => removeEventListener('hashchange', go); }, []);
  const working = !!view?.agent_tabs;
  useEffect(() => (working ? tellBusy() : undefined), [working]);
  const theme = view?.settings.theme ?? 'system';
  useEffect(() => {
    const light = matchMedia('(prefers-color-scheme: light)');
    const apply = () => { document.documentElement.dataset.theme = theme === 'system' ? (light.matches ? 'light' : 'dark') : theme; };
    apply(); light.addEventListener('change', apply);
    return () => light.removeEventListener('change', apply);
  }, [theme]);
  const title = SCREENS.find(([id]) => id === route.screen)![1];
  useEffect(() => { document.title = `${title} - Zephorget`; }, [title]);

  if (gate) return <div className="gate"><Hero /><h1>{gate.title}</h1><p className="soft">{gate.text}</p></div>;
  if (!view || !talk.view) return <div className="gate" aria-busy="true"><p className="soft">Opening…</p></div>;

  // On smaller windows the chat covers the page, so it starts closed.
  const open = talking ?? (view.settings.chat === 'open' && innerWidth > 1600);
  const chatWidth = width ?? view.settings.chat_width;
  const setOpen = (next: boolean) => { setTalking(next); if (innerWidth > 1600) void api('settings', { chat: next ? 'open' : 'closed' }).catch(() => {}); };
  const resize = (w: number, done: boolean) => { setWidth(w); if (done) void api('settings', { chat_width: w }).catch(() => {}); };
  const ask = (text: string) => { setTalking(true); void talk.send(text).catch(() => {}); };
  const props = { view, refresh, ask };
  const searched = view.brokers.map((b) => b.searched_at).filter((d) => d !== null).sort().at(-1);
  return (
    <AgentContext value={talk.view.agent}><Logos value={view.logos}><div className={`shell ${open ? 'talk' : ''}`} style={{ '--chat': `${chatWidth}px` } as React.CSSProperties}>
      <div className="side">
        <a className="brand" href="#/"><Wordmark /></a>
        <nav aria-label="Main"><ul>{SCREENS.map(([id, label]) => <li key={id}><a href={`#/${id === 'home' ? '' : id}`} aria-current={route.screen === id ? 'page' : undefined}><Icon name={id} /><span>{label}</span>{id === 'review' && view.review.length > 0 && <b>{view.review.length}</b>}</a></li>)}</ul></nav>
        <p className="local">Your details are encrypted on this computer.</p>
      </div>
      <main><div className="page">
        <div className="top"><h1>{title}</h1>{route.screen === 'home' && searched && <p>Last search {day(searched)}</p>}<button className="btn talkto" type="button" onClick={() => { setOpen(true); setTimeout(() => document.getElementById('say')?.focus()); }}>Talk to {talk.view.agent.name}</button></div>
        {view.agent_tabs && !open && <AgentTabs />}
        {route.screen === 'home' && <Home {...props} />}
        {route.screen === 'review' && <ReviewScreen {...props} />}
        {route.screen === 'brokers' && <Brokers {...props} open={route.detail} />}
        {route.screen === 'profile' && <ProfileScreen {...props} open={route.detail} />}
        {route.screen === 'settings' && <SettingsScreen {...props} extension={extension} onDeleted={(forgotten) => {
          deleted.current = true;
          setGate({ title: 'Everything is deleted', text: `${forgotten ? '' : 'One thing is left: your browser didn’t say that everything is gone there, so its Zephorget extension may still remember this pairing, and may still be allowed to use Gmail if you turned that on. Click its icon and open Connect. Press Disconnect and “Turn off for Gmail” if you see them there, or remove the extension. '}You can close this page. Run “npx zephorget@latest” to start fresh.` });
        }} />}
      </div></main>
      {open && <ChatPanel talk={talk} view={talk.view} away={view.agent_tabs} width={chatWidth} onWidth={resize} onClose={() => setOpen(false)} />}
    </div></Logos></AgentContext>
  );
}

createRoot(document.getElementById('app')!).render(<App />);
