/** What is remembered about the page this runs in, for as long as that page lives. */
export const memory = {
  /** The number each control got, and the other way around. */
  numbers: new WeakMap<Element, number>(), controls: new Map<number, WeakRef<HTMLElement>>(),
  /** What each control said, and where it led, when the agent last saw it. */
  seenAs: new Map<number, string>(),
  highest: 0,
  /** Goes up with everything that changes on the page, and when that was last. */
  changes: 0, changedAt: -Infinity,
  /** What says that the page is working, since when it shows, and when its value last moved. */
  spinners: new WeakMap<Element, { since: number; value: string; moved: number }>(),
  /** Something was kept from going to another website, and the agent doesn't know yet. */
  stopped: false,
  /** When the agent last filled in or pressed something here. */
  acted: -Infinity,
  /** How far down each thing that scrolls was scrolled, for what only loads then. */
  reached: new WeakMap<Element, number>(),
  /** The lines each of those had first, and the ones that showed on the way down. */
  passed: new Map<Element, { first: Set<string>; passed: Set<string> }>(),
  /** What was pressed last. */
  pressed: null as Element | null,
  /** The box that was filled in last keeps the focus, because leaving it can close its list of suggestions. */
  typing: null as { el: HTMLElement; lists: number } | null,
};

/** Counts everything that changes, from now on. */
export function watch() {
  const attributeFilter = ['class', 'hidden', 'disabled', 'open'];
  new MutationObserver((all) => { memory.changes += all.length; memory.changedAt = performance.now(); })
    .observe(document, { subtree: true, childList: true, characterData: true, attributeFilter });
}

/** Why something wasn't done. The words are always ours, never the page's. `maybe`: it had started, so the page may have acted on it. */
export class No extends Error {
  readonly code: string;
  readonly maybe: boolean;
  constructor(code: string, message: string, maybe = false) { super(message); this.code = code; this.maybe = maybe; }
}
