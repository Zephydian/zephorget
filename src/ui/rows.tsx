import type { ReactNode } from 'react';

/** A settings section: what it's about on the left, its rows on the right. */
export const Section = ({ title, text, children }: { title: string; text: string; children: ReactNode }) => (
  <section className="section"><div><h2>{title}</h2><p>{text}</p></div><div className="box">{children}</div></section>
);

/** One setting: its name and what it does, then the control. */
export const Row = ({ title, hint, saved, children }: { title: string; hint?: ReactNode; saved?: boolean; children?: ReactNode }) => (
  <div className="row"><div><h3>{title}<Saved on={!!saved} /></h3>{hint && <p>{hint}</p>}</div>{children && <div className="control">{children}</div>}</div>
);
export const Saved = ({ on }: { on: boolean }) => <span className="saved" role="status">{on && 'Saved'}</span>;

/** A few choices side by side. Real radio buttons, so arrow keys work. */
export function Pick<T extends string>({ name, label, value, options, onPick }: { name: string; label: string; value: T; options: readonly (readonly [T, string])[]; onPick: (v: T) => void }) {
  return <div className="either" role="radiogroup" aria-label={label}>{options.map(([id, text]) => <label key={id}><input type="radio" name={name} checked={value === id} onChange={() => onPick(id)} /><span>{text}</span></label>)}</div>;
}
export const Switch = ({ label, on, onSwitch }: { label: string; on: boolean; onSwitch: (on: boolean) => void }) => <input className="switch" type="checkbox" role="switch" aria-label={label} checked={on} onChange={(e) => onSwitch(e.target.checked)} />;
