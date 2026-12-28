import { useState } from 'react';
import { api, type Settings, type View } from './api.ts';
import { Oops, useAction, useAgent } from './parts.tsx';
import { Pick, Row, Saved, Section, Switch } from './rows.tsx';
import type { ScreenProps } from './screens.tsx';

function Inbox({ saved, refresh }: { saved: string; refresh: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const { busy, error, run } = useAction(refresh);
  const agent = useAgent().name;
  const save = () => void run(() => api('settings', { inbox_url: text ?? '' })).then((ok) => { if (ok) { setText(null); setDone(true); } });
  if (text === null) return <Row title="Your inbox" saved={done} hint={<>{saved ? <><b>{saved.replace(/^https:\/\//, '')}</b><br />{agent} opens exactly this inbox.</> : `Not set. If you’re signed in to more than one, add its link so ${agent} opens the right one.`}</>}><button className="btn calm" type="button" onClick={() => { setText(saved); setDone(false); }}>{saved ? 'Change' : 'Add link'}</button></Row>;
  return (
    <form className="editor" onSubmit={(e) => { e.preventDefault(); save(); }} onKeyDown={(e) => { if (e.key === 'Escape') setText(null); }}>
      <label className="field"><span>Your inbox link</span><input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="mail.google.com/mail/u/0/" aria-invalid={!!error} maxLength={300} />
        <small className={error ? 'bad' : ''}>{error || 'Open your webmail and copy the link from the address bar.'}</small></label>
      <div className="acts"><button className="btn" type="submit" disabled={busy}>Save</button><button className="btn calm" type="button" onClick={() => setText(null)}>Cancel</button></div>
    </form>
  );
}

/** Only there once the browser has our extension. Pairing itself happens on the extension's own page. */
function Extension({ state, refresh }: { state: View['extension']; refresh: () => void }) {
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useAction(refresh);
  const get = () => void run(async () => { setCode((await api<{ code: string }>('extension/code', {})).code); setCopied(false); });
  if (state === 'connected' && code) setCode('');
  if (state === 'connected') return <Row title="Browser extension" hint="Connected." />;
  if (!code) return <Row title="Browser extension" hint={error || (state === 'elsewhere' ? 'Connected to another Zephorget that’s open, or not any more. Close the other one, or connect it again.' : state === 'paired' ? 'Not connected right now. If it stays like this, connect it again.' : 'Installed, but not connected yet.')}><button className="btn calm" type="button" disabled={busy} onClick={get}>Get a code</button></Row>;
  return (
    <div className="editor">
      <label className="field"><span>Code for the browser extension</span><input readOnly value={code} onFocus={(e) => e.target.select()} />
        <small>Click the Zephorget icon in your browser’s toolbar, press Connect and paste this there. It works once, for 10 minutes.</small></label>
      <div className="acts"><button className="btn" type="button" onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true), () => {})}>{copied ? 'Copied' : 'Copy code'}</button><button className="btn calm" type="button" onClick={() => setCode('')}>Cancel</button></div>
    </div>
  );
}

function DeleteAll({ onDeleted }: { onDeleted: (extensionForgotten: boolean) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const { busy, error, run } = useAction(() => {});
  const remove = () => void run(async () => onDeleted((await api<{ extension_forgotten: boolean }>('delete-everything', { confirm: 'delete everything' })).extension_forgotten));
  const hint = 'Removes your details, history and encryption key from this computer. It can’t be undone, and it doesn’t cancel opt-outs you’ve already sent.';
  if (typed === null) return <Row title="Delete everything" hint={hint}><button className="btn calm" type="button" onClick={() => setTyped('')}>Delete…</button></Row>;
  return (
    <form className="editor" onSubmit={(e) => { e.preventDefault(); remove(); }} onKeyDown={(e) => { if (e.key === 'Escape') setTyped(null); }}>
      <h3>Delete everything?</h3><p className="soft">{hint}</p>
      <label className="field"><span>Type “delete everything” to confirm</span><input autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
      <Oops>{error}</Oops>
      <div className="acts"><button className="btn" type="submit" disabled={busy || typed.trim().toLowerCase() !== 'delete everything'}>Delete everything</button><button className="btn calm" type="button" onClick={() => setTyped(null)}>Keep my data</button></div>
    </form>
  );
}

export function SettingsScreen({ view, refresh, extension, onDeleted }: ScreenProps & { extension: boolean; onDeleted: (extensionForgotten: boolean) => void }) {
  const { error, run } = useAction(refresh);
  const agent = useAgent().name;
  const [saved, setSaved] = useState('');
  const [shown, setShown] = useState(false);
  // Show the choice right away; go back if it couldn't be saved.
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const s = { ...view.settings, ...draft };
  const set = (change: Partial<Settings>) => { setDraft({ ...draft, ...change }); setSaved(''); void run(() => api('settings', change)).then((ok) => { if (ok) setSaved(Object.keys(change)[0]!); else setDraft({}); }); };
  return (
    <div className="sections">
      <Oops>{error}</Oops>
      <Section title="Opt-outs" text="Nothing is ever sent without your approval. Choose how hands-on you want to be.">
        <Row title="Approving" saved={saved === 'approval_mode'} hint={s.approval_mode === 'once_per_run' ? 'You see every listing and detail first, then approve them together.' : 'You approve each opt-out by itself. The next one waits until it’s finished.'}>
          <Pick name="approval_mode" label="Approving" value={s.approval_mode} options={[['once_per_run', 'Whole list at once'], ['every_submission', 'One at a time']]} onPick={(v) => set({ approval_mode: v })} /></Row>
        <Row title="Confirmation emails" saved={saved === 'email_method'} hint={s.email_method === 'webmail' ? `${agent} searches your webmail only for that site’s message, and opens links only to that site.${view.extension === 'none' ? '' : ' When it does this through Zephorget’s browser extension, it gets only that one message. That works only with Gmail, and only if you turned it on in the extension.'}` : `${agent} stops and tells you which email to look for.`}>
          <Pick name="email_method" label="Confirmation emails" value={s.email_method} options={[['webmail', `${agent} opens them`], ['self', 'I open them']]} onPick={(v) => set({ email_method: v })} /></Row>
        {s.email_method === 'webmail' && <Inbox saved={view.settings.inbox_url} refresh={refresh} />}
        {(extension || view.extension !== 'none') && <Extension state={view.extension} refresh={refresh} />}
      </Section>
      <Section title="Staying gone" text="Sites can list you again later, so Zephorget keeps checking.">
        <Row title="Check again every" saved={saved === 'recheck_days'} hint="How long to wait after a site lets you go.">
          <select className="typed" aria-label="Check again every" value={s.recheck_days} onChange={(e) => set({ recheck_days: Number(e.target.value) })}>{[...new Set([30, 60, 90, 180, s.recheck_days])].sort((a, b) => a - b).map((d) => <option key={d} value={d}>{d} days</option>)}</select></Row>
        {view.can_remind ? <>
          <Row title="Reminders" saved={saved === 'reminders'} hint="Once a day, your Mac runs a small check that reads only site names and dates, then stops. macOS may say a background item was added. That’s this."><Switch label="Remind me when a check is due" on={s.reminders === 'on'} onSwitch={(on) => set({ reminders: on ? 'on' : 'off' })} /></Row>
          <div className="row"><div><h3>Test reminder<Saved on={false} /></h3><p role="status">{shown ? 'Sent. It should appear in the corner of your screen.' : 'See what a reminder looks like.'}</p></div><div className="control"><button className="btn calm" type="button" onClick={() => void run(() => api('reminders/test', {})).then(setShown)}>Show me one</button></div></div>
        </> : <Row title="Reminders" hint="These only work on a Mac for now." />}
      </Section>
      <Section title="Look" text="Easy on the eyes, day or night.">
        <Row title="Theme" saved={saved === 'theme'}><Pick name="theme" label="Theme" value={s.theme} options={[['system', 'Match my computer'], ['dark', 'Dark'], ['light', 'Light']]} onPick={(v) => set({ theme: v })} /></Row>
      </Section>
      <Section title="Your data" text="It’s yours. See it, change it or remove it whenever you like.">
        <Row title="Where it’s kept" hint="Only on this computer. Your details are encrypted, and the key is in this computer’s keychain." />
        <Row title="Your details" hint="The details you’ve given Zephorget, and who gets to see them."><button className="btn calm" type="button" onClick={() => { location.hash = '#/profile'; }}>Open Profile</button></Row>
        <DeleteAll onDeleted={onDeleted} />
      </Section>
    </div>
  );
}
