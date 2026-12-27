/** What is remembered about the page this runs in, for as long as that page lives. */
export const memory = {
  /** The number each control got, and the other way around. */
  numbers: new WeakMap<Element, number>(), controls: new Map<number, WeakRef<HTMLElement>>(),
  /** What each control said, and where it led, when the agent last saw it. */
  seenAs: new Map<number, string>(),
  highest: 0,
  /** Goes up with everything that changes on the page. */
  changes: 0,
  /** Something was kept from going to another website, and the agent doesn't know yet. */
  stopped: false,
  /** How far down the page was scrolled, for what only loads then. */
  reached: 0,
  /** What was pressed last. */
  pressed: null as Element | null,
  /** The box that was filled in last keeps the focus, because leaving it can close its list of suggestions. */
  typing: null as { el: HTMLElement; lists: number } | null,
};

/** Counts everything that changes, from now on. */
export function watch() {
  const attributeFilter = ['class', 'hidden', 'disabled', 'open'];
  new MutationObserver((all) => { memory.changes += all.length; })
    .observe(document, { subtree: true, childList: true, characterData: true, attributeFilter });
}

/** Nothing was done, and why. The words are always ours, never the page's. */
export class No extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
